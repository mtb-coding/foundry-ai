import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  GITHUB_RELEASES_API_URL,
  UPDATER_SCRIPT_NAME,
  createReleasesRouter,
  resolveTrustedUpdaterScript,
  type UpdaterLaunchSpec,
} from './releases';
import type { FetchWithBoundedTimeout } from './voice';

const TEST_TOKEN = 'test-foundry-token-releases-123';

function makeRequireToken() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const provided = (req.header('x-foundry-token') || '').trim();
    if (provided !== TEST_TOKEN) {
      res.status(401).json({ error: 'Unauthorized: missing or invalid X-Foundry-Token.' });
      return;
    }
    next();
  };
}

interface StartedServer {
  baseUrl: string;
  close: () => Promise<void>;
}

async function startTestApp(router: express.Router): Promise<StartedServer> {
  const app = express();
  app.use(router);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral port');
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe('GET /api/app/releases', () => {
  it('rejects requests without X-Foundry-Token', async () => {
    const mockFetch: FetchWithBoundedTimeout = async () => {
      throw new Error('Should not call upstream without auth');
    };
    const srv = await startTestApp(
      createReleasesRouter({
        requireFoundryToken: makeRequireToken(),
        fetchWithBoundedTimeout: mockFetch,
        currentVersion: '1.20.2',
      })
    );
    try {
      const resp = await fetch(`${srv.baseUrl}/api/app/releases`);
      assert.equal(resp.status, 401);
    } finally {
      await srv.close();
    }
  });

  it('fetches mtb-coding/foundry-ai releases, filters drafts, detects updates, and caches', async () => {
    let fetchCount = 0;
    let seenUrl = '';
    let seenAuth = '';
    let fakeNow = 1_700_000_000_000;

    const mockFetch: FetchWithBoundedTimeout = async (url, init) => {
      fetchCount += 1;
      seenUrl = url;
      const headers = init.headers as Record<string, string>;
      seenAuth = headers.Authorization || '';
      const body = JSON.stringify([
        {
          id: 100,
          tag_name: 'v1.22.0',
          name: 'Draft release',
          draft: true,
          prerelease: false,
          html_url: 'https://github.com/mtb-coding/foundry-ai/releases/tag/v1.22.0',
          body: 'Should be filtered out',
        },
        {
          id: 99,
          tag_name: 'v1.21.0',
          name: 'Version & Changelog',
          draft: false,
          prerelease: false,
          published_at: '2026-12-23T08:00:00Z',
          html_url: 'https://github.com/mtb-coding/foundry-ai/releases/tag/v1.21.0',
          body: '- Added sidebar version check',
        },
        {
          id: 98,
          tag_name: 'v1.20.2',
          name: 'v1.20.2',
          draft: false,
          prerelease: false,
          published_at: '2026-12-23T03:53:33Z',
          html_url: 'https://malicious.example/phish',
          body: '- Node server startup',
        },
      ]);
      return {
        upstream: new Response(body, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
        clear: () => {},
        abort: () => {},
      };
    };

    const srv = await startTestApp(
      createReleasesRouter({
        requireFoundryToken: makeRequireToken(),
        fetchWithBoundedTimeout: mockFetch,
        currentVersion: '1.20.2',
        env: { GITHUB_TOKEN: 'ghp_test_token' },
        cacheTtlMs: 60_000,
        now: () => fakeNow,
      })
    );

    try {
      const resp1 = await fetch(`${srv.baseUrl}/api/app/releases`, {
        headers: { 'X-Foundry-Token': TEST_TOKEN },
      });
      assert.equal(resp1.status, 200);
      const data1 = await resp1.json();
      assert.equal(seenUrl, GITHUB_RELEASES_API_URL);
      assert.equal(seenAuth, 'Bearer ghp_test_token');
      assert.equal(data1.ok, true);
      assert.equal(data1.repo, 'mtb-coding/foundry-ai');
      assert.equal(data1.currentVersion, '1.20.2');
      assert.equal(data1.latestVersion, 'v1.21.0');
      assert.equal(data1.updateAvailable, true);
      assert.equal(data1.cached, false);
      assert.equal(data1.releases.length, 2);
      assert.equal(
        data1.releases[1].htmlUrl,
        'https://github.com/mtb-coding/foundry-ai/releases'
      );

      // Second request within TTL returns cached payload without another upstream call
      fakeNow += 10_000;
      const resp2 = await fetch(`${srv.baseUrl}/api/app/releases`, {
        headers: { 'X-Foundry-Token': TEST_TOKEN },
      });
      const data2 = await resp2.json();
      assert.equal(data2.cached, true);
      assert.equal(fetchCount, 1);

      // ?force=1 bypasses cache
      const resp3 = await fetch(`${srv.baseUrl}/api/app/releases?force=1`, {
        headers: { 'X-Foundry-Token': TEST_TOKEN },
      });
      const data3 = await resp3.json();
      assert.equal(data3.cached, false);
      assert.equal(fetchCount, 2);
    } finally {
      await srv.close();
    }
  });

  it('returns structured ok:false without throwing 502 on rate-limit or size overflow', async () => {
    const mockRateLimit: FetchWithBoundedTimeout = async () => ({
      upstream: new Response('rate limited', { status: 403 }),
      clear: () => {},
      abort: () => {},
    });

    const srv1 = await startTestApp(
      createReleasesRouter({
        requireFoundryToken: makeRequireToken(),
        fetchWithBoundedTimeout: mockRateLimit,
        currentVersion: '1.20.2',
      })
    );
    try {
      const resp = await fetch(`${srv1.baseUrl}/api/app/releases`, {
        headers: { 'X-Foundry-Token': TEST_TOKEN },
      });
      assert.equal(resp.status, 200);
      const data = await resp.json();
      assert.equal(data.ok, false);
      assert.match(data.error, /rate limit/i);
      assert.deepEqual(data.releases, []);
    } finally {
      await srv1.close();
    }

    const mockOversize: FetchWithBoundedTimeout = async () => ({
      upstream: new Response('x'.repeat(200), {
        status: 200,
        headers: { 'content-length': '200' },
      }),
      clear: () => {},
      abort: () => {},
    });

    const srv2 = await startTestApp(
      createReleasesRouter({
        requireFoundryToken: makeRequireToken(),
        fetchWithBoundedTimeout: mockOversize,
        currentVersion: '1.20.2',
        maxResponseBytes: 64,
      })
    );
    try {
      const resp = await fetch(`${srv2.baseUrl}/api/app/releases`, {
        headers: { 'X-Foundry-Token': TEST_TOKEN },
      });
      assert.equal(resp.status, 200);
      const data = await resp.json();
      assert.equal(data.ok, false);
      assert.match(data.error, /size limit/i);
    } finally {
      await srv2.close();
    }
  });
});

describe('POST /api/app/update & update.bat', () => {
  const noopFetch: FetchWithBoundedTimeout = async () => {
    throw new Error('Should not call GitHub releases API on POST /api/app/update');
  };

  it('rejects unauthenticated requests with 401 and non-Windows hosts with 400', async () => {
    const srv = await startTestApp(
      createReleasesRouter({
        requireFoundryToken: makeRequireToken(),
        fetchWithBoundedTimeout: noopFetch,
        currentVersion: '1.21.0',
        appRoot: process.cwd(),
        platform: 'linux',
      })
    );
    try {
      const unauth = await fetch(`${srv.baseUrl}/api/app/update`, { method: 'POST' });
      assert.equal(unauth.status, 401);

      const nonWin = await fetch(`${srv.baseUrl}/api/app/update`, {
        method: 'POST',
        headers: { 'X-Foundry-Token': TEST_TOKEN },
      });
      assert.equal(nonWin.status, 400);
      const body = await nonWin.json();
      assert.equal(body.ok, false);
      assert.equal(body.supported, false);
      assert.equal(body.scriptName, UPDATER_SCRIPT_NAME);
      assert.match(body.error, /Windows/i);
    } finally {
      await srv.close();
    }
  });

  it('launches update.bat on Windows with verified path, triggers shutdown, and blocks duplicate runs', async () => {
    const launchedSpecs: UpdaterLaunchSpec[] = [];
    let shutdownCalls = 0;

    const srv = await startTestApp(
      createReleasesRouter({
        requireFoundryToken: makeRequireToken(),
        fetchWithBoundedTimeout: noopFetch,
        currentVersion: '1.21.0',
        appRoot: process.cwd(),
        platform: 'win32',
        serverPid: 43210,
        launchUpdater: (spec) => {
          launchedSpecs.push(spec);
        },
        onShutdownForUpdate: () => {
          shutdownCalls += 1;
        },
      })
    );

    try {
      const resp1 = await fetch(`${srv.baseUrl}/api/app/update`, {
        method: 'POST',
        headers: {
          'X-Foundry-Token': TEST_TOKEN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ malicious: '& calc.exe' }),
      });
      assert.equal(resp1.status, 200);
      const body1 = await resp1.json();
      assert.equal(body1.ok, true);
      assert.equal(body1.launched, true);
      assert.equal(body1.supported, true);
      assert.equal(body1.scriptName, 'update.bat');
      assert.equal(launchedSpecs.length, 1);
      assert.equal(launchedSpecs[0].appRoot, path.resolve(process.cwd()));
      assert.equal(launchedSpecs[0].scriptPath, path.resolve(process.cwd(), 'update.bat'));
      assert.equal(launchedSpecs[0].waitPid, 43210);
      assert.equal(shutdownCalls, 1);

      // Concurrent second click returns 409 without spawning another updater
      const resp2 = await fetch(`${srv.baseUrl}/api/app/update`, {
        method: 'POST',
        headers: { 'X-Foundry-Token': TEST_TOKEN },
      });
      assert.equal(resp2.status, 409);
      assert.equal(launchedSpecs.length, 1);
    } finally {
      await srv.close();
    }
  });

  it('resolves update.bat safely and verifies script targets mtb-coding/foundry-ai and preserves user data', () => {
    const scriptPath = resolveTrustedUpdaterScript(process.cwd());
    assert.ok(scriptPath, 'Expected update.bat to exist in app root');
    assert.equal(path.basename(scriptPath), 'update.bat');

    const content = fs.readFileSync(scriptPath, 'utf8');
    assert.match(content, /set "REPO=mtb-coding\/foundry-ai"/);
    assert.match(content, /https:\/\/api\.github\.com\/repos\/%REPO%\/releases\/latest/);
    assert.match(content, /--wait-pid/);
    assert.match(content, /--restart/);
    assert.match(content, /foundry-updater-runner-/);
    assert.match(content, /DEP_HASH_BEFORE/);
    assert.match(content, /DEP_HASH_AFTER/);
    assert.match(content, /robocopy .*\/XD \.git node_modules dist \.foundry/);
    assert.match(content, /\/XF \.env \.env\.local/);
    assert.doesNotMatch(content, /microsoft\/foundry/i);
  });

  it('executes update.bat embedded Node helper cleanly for meta and hash modes without cmd.exe escaping hazards', async () => {
    const os = await import('os');
    const { execFileSync } = await import('child_process');
    const scriptPath = resolveTrustedUpdaterScript(process.cwd());
    assert.ok(scriptPath);
    const content = fs.readFileSync(scriptPath, 'utf8');

    const helperMatch = content.match(/set "NODE_RUN_HELPER=([^"]+)"/);
    assert.ok(helperMatch, 'Expected NODE_RUN_HELPER bootstrap in update.bat');
    const helperCode = helperMatch[1];

    // Ensure the bootstrap one-liner has zero characters that Windows cmd.exe / EnableDelayedExpansion mangles
    for (const bad of ['!', '^', '%', '&', '|', '<', '>', '\\"']) {
      assert.equal(helperCode.includes(bad), false, `NODE_RUN_HELPER must not contain "${bad}"`);
    }
    assert.equal(content.includes('node -e "const fs=require(\'fs\'),crypto='), false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-updater-test-'));
    try {
      const crlfScriptPath = path.join(tmpDir, 'update-crlf.bat');
      fs.writeFileSync(crlfScriptPath, content.replace(/\r?\n/g, '\r\n'), 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '1.22.0' }), 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'release.json'), JSON.stringify({ tag_name: 'v1.23.0' }), 'utf8');

      for (const candidateBat of [scriptPath, crlfScriptPath]) {
        const metaOut = path.join(tmpDir, 'meta.cmd');
        const hashOut = path.join(tmpDir, 'dep-hash.txt');

        execFileSync(process.execPath, ['-e', helperCode, candidateBat, 'meta', path.join(tmpDir, 'release.json'), metaOut], {
          cwd: tmpDir,
        });
        const metaText = fs.readFileSync(metaOut, 'utf8');
        assert.match(metaText, /set "CURRENT_VER=1\.22\.0"/);
        assert.match(metaText, /set "LATEST_TAG=v1\.23\.0"/);
        assert.match(metaText, /set "LATEST_VER=1\.23\.0"/);
        assert.match(metaText, /set "IS_NEWER=1"/);
        const beforeMatch = metaText.match(/set "DEP_HASH_BEFORE=([0-9a-f]{64})"/);
        assert.ok(beforeMatch, 'Expected 64-char SHA-256 DEP_HASH_BEFORE');

        execFileSync(process.execPath, ['-e', helperCode, candidateBat, 'hash', hashOut], {
          cwd: tmpDir,
        });
        assert.equal(fs.readFileSync(hashOut, 'utf8').trim(), beforeMatch[1]);
      }

      // Reject unsafe tag_name values (e.g., batch injection attempts)
      const badRel = path.join(tmpDir, 'bad-release.json');
      fs.writeFileSync(badRel, JSON.stringify({ tag_name: 'v1.23.0"&calc' }), 'utf8');
      assert.throws(() => {
        execFileSync(process.execPath, ['-e', helperCode, scriptPath, 'meta', badRel, path.join(tmpDir, 'bad.cmd')], {
          cwd: tmpDir,
          stdio: 'pipe',
        });
      });

      // Same version produces IS_NEWER=0
      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '1.23.0' }), 'utf8');
      const sameMeta = path.join(tmpDir, 'same-meta.cmd');
      execFileSync(process.execPath, ['-e', helperCode, scriptPath, 'meta', path.join(tmpDir, 'release.json'), sameMeta], {
        cwd: tmpDir,
      });
      assert.match(fs.readFileSync(sameMeta, 'utf8'), /set "IS_NEWER=0"/);

      // sync-manifest records release files, removes stale upstream files, and preserves user/secret files
      const srcV1 = path.join(tmpDir, 'src-v1');
      const srcV2 = path.join(tmpDir, 'src-v2');
      const targetApp = path.join(tmpDir, 'target-app');
      const manifestPath = path.join(targetApp, '.foundry', 'updater-manifest.json');
      fs.mkdirSync(path.join(srcV1, 'src'), { recursive: true });
      fs.mkdirSync(path.join(srcV2, 'src'), { recursive: true });
      fs.mkdirSync(path.join(targetApp, 'src'), { recursive: true });
      fs.writeFileSync(path.join(srcV1, 'src', 'keep.ts'), 'export const k = 1;', 'utf8');
      fs.writeFileSync(path.join(srcV1, 'src', 'old.ts'), 'export const o = 1;', 'utf8');
      fs.writeFileSync(path.join(srcV2, 'src', 'keep.ts'), 'export const k = 2;', 'utf8');
      fs.writeFileSync(path.join(targetApp, 'src', 'keep.ts'), 'export const k = 2;', 'utf8');
      fs.writeFileSync(path.join(targetApp, 'src', 'old.ts'), 'export const o = 1;', 'utf8');
      fs.writeFileSync(path.join(targetApp, 'src', 'my-custom-helper.ts'), 'export const u = 1;', 'utf8');
      fs.writeFileSync(path.join(targetApp, '.env'), 'SECRET=keep', 'utf8');
      fs.writeFileSync(path.join(targetApp, 'local.db'), 'sqlite', 'utf8');

      execFileSync(process.execPath, ['-e', helperCode, scriptPath, 'sync-manifest', srcV1, targetApp, manifestPath], {
        cwd: tmpDir,
      });
      // Inject a malicious traversal/protected entry into the old manifest to prove pruning ignores it
      const hackedManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      hackedManifest.files.push('.env', 'local.db', '../package.json');
      fs.writeFileSync(manifestPath, JSON.stringify(hackedManifest), 'utf8');

      execFileSync(process.execPath, ['-e', helperCode, scriptPath, 'sync-manifest', srcV2, targetApp, manifestPath], {
        cwd: tmpDir,
      });
      assert.equal(fs.existsSync(path.join(targetApp, 'src', 'old.ts')), false, 'stale shipped file should be pruned');
      assert.equal(fs.existsSync(path.join(targetApp, 'src', 'keep.ts')), true, 'current shipped file must stay');
      assert.equal(fs.existsSync(path.join(targetApp, 'src', 'my-custom-helper.ts')), true, 'user-added file must stay');
      assert.equal(fs.existsSync(path.join(targetApp, '.env')), true, '.env must never be pruned');
      assert.equal(fs.existsSync(path.join(targetApp, 'local.db')), true, 'local.db must never be pruned');
      assert.equal(fs.existsSync(path.join(tmpDir, 'package.json')), true, 'parent path must never be pruned');

      // Verify hardened batch safeguards are present
      assert.match(content, /setlocal DisableDelayedExpansion/);
      assert.match(content, /git status --porcelain --untracked-files=no/);
      assert.doesNotMatch(content, /git stash push -u/);
      assert.match(content, /git stash pop/);
      assert.match(content, /taskkill \/PID !WAIT_PID! \/T \/F/);
      assert.match(content, /node_modules\\\.bin\\vite\.cmd/);
      assert.match(content, /detached HEAD/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('prunes moved and deleted files without prior manifest, handles git manifests, guards case-only renames, and matches live repo', async () => {
    const os = await import('os');
    const { execFileSync } = await import('child_process');
    const scriptPath = resolveTrustedUpdaterScript(process.cwd());
    assert.ok(scriptPath);
    const content = fs.readFileSync(scriptPath, 'utf8');

    const helperMatch = content.match(/set "NODE_RUN_HELPER=([^"]+)"/);
    assert.ok(helperMatch, 'Expected NODE_RUN_HELPER bootstrap in update.bat');
    const helperCode = helperMatch[1];

    // Batch orchestration assertions for immediate incoming helper + fallback + git sync + up-to-date prune
    assert.match(content, /SYNC_HELPER_BAT/);
    assert.match(content, /prev-tree\.json/);
    assert.match(content, /prune-retired/);
    assert.match(content, /write-git-manifest/);

    // Live repository invariant: every retired path is gone and its relocated destination exists
    const relocMatch = content.match(/const RETIRED_RELOCATIONS = \[([\s\S]*?)\];/);
    assert.ok(relocMatch, 'Expected RETIRED_RELOCATIONS list in update.bat');
    const pairs = Array.from(relocMatch[1].matchAll(/\[\s*'([^']+)'\s*,\s*'([^']+)'\s*\]/g)).map(
      (m) => [m[1], m[2]] as const
    );
    assert.equal(pairs.length, 42, 'Expected 42 relocated entries (40 backend + 2 legacy Python)');
    for (const [oldRel, newRel] of pairs) {
      assert.equal(
        fs.existsSync(path.join(process.cwd(), oldRel)),
        false,
        `Expected old relocated path to be absent: ${oldRel}`
      );
      assert.equal(
        fs.existsSync(path.join(process.cwd(), newRel)),
        true,
        `Expected new relocated destination to exist: ${newRel}`
      );
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-updater-reloc-'));
    try {
      // 1. First-time ZIP update WITHOUT an existing manifest cleans RETIRED_RELOCATIONS when new files exist
      const srcReloc = path.join(tmpDir, 'src-reloc');
      const targetReloc = path.join(tmpDir, 'target-reloc');
      const manifestReloc = path.join(targetReloc, '.foundry', 'updater-manifest.json');
      const relocatedSamples: ReadonlyArray<readonly [string, string]> = [
        ['server.ts', 'server/index.ts'],
        ['sqliteStore.ts', 'server/lib/sqliteStore.ts'],
        ['serverReleasesRoute.ts', 'server/routes/releases.ts'],
        ['backend.py', 'archive/legacy-python-backend/backend.py'],
      ];
      for (const [oldRel, newRel] of relocatedSamples) {
        fs.mkdirSync(path.dirname(path.join(srcReloc, newRel)), { recursive: true });
        fs.mkdirSync(path.dirname(path.join(targetReloc, newRel)), { recursive: true });
        fs.writeFileSync(path.join(srcReloc, newRel), '// new', 'utf8');
        fs.writeFileSync(path.join(targetReloc, newRel), '// new', 'utf8');
        fs.writeFileSync(path.join(targetReloc, oldRel), '// old', 'utf8');
      }
      fs.writeFileSync(path.join(targetReloc, 'my-notes.md'), 'keep', 'utf8');
      fs.writeFileSync(path.join(targetReloc, '.env'), 'SECRET=1', 'utf8');
      fs.writeFileSync(path.join(targetReloc, 'local.db'), 'db', 'utf8');

      const missingPrevTree = path.join(tmpDir, 'missing-prev-tree.json');
      execFileSync(
        process.execPath,
        ['-e', helperCode, scriptPath, 'sync-manifest', srcReloc, targetReloc, manifestReloc, missingPrevTree],
        { cwd: tmpDir }
      );
      for (const [oldRel, newRel] of relocatedSamples) {
        assert.equal(fs.existsSync(path.join(targetReloc, oldRel)), false, `${oldRel} should be removed`);
        assert.equal(fs.existsSync(path.join(targetReloc, newRel)), true, `${newRel} must remain`);
      }
      assert.equal(fs.existsSync(path.join(targetReloc, 'my-notes.md')), true);
      assert.equal(fs.existsSync(path.join(targetReloc, '.env')), true);
      assert.equal(fs.existsSync(path.join(targetReloc, 'local.db')), true);

      // 2. First-time ZIP update WITHOUT manifest uses prev-tree.json to prune arbitrary deleted files & empty parents
      const srcTree = path.join(tmpDir, 'src-tree');
      const targetTree = path.join(tmpDir, 'target-tree');
      const manifestTree = path.join(targetTree, '.foundry', 'updater-manifest.json');
      const prevTreeFile = path.join(tmpDir, 'prev-tree.json');
      fs.mkdirSync(path.join(srcTree, 'src'), { recursive: true });
      fs.mkdirSync(path.join(targetTree, 'src'), { recursive: true });
      fs.mkdirSync(path.join(targetTree, 'legacy', 'nested'), { recursive: true });
      fs.writeFileSync(path.join(srcTree, 'src', 'keep.ts'), 'k', 'utf8');
      fs.writeFileSync(path.join(targetTree, 'src', 'keep.ts'), 'k', 'utf8');
      fs.writeFileSync(path.join(targetTree, 'legacy', 'nested', 'removed.ts'), 'old', 'utf8');
      fs.writeFileSync(path.join(targetTree, '.env'), 'SECRET=2', 'utf8');
      fs.writeFileSync(path.join(targetTree, 'user-extra.txt'), 'keep', 'utf8');
      fs.writeFileSync(
        prevTreeFile,
        JSON.stringify({
          tree: [
            { path: 'src/keep.ts', type: 'blob' },
            { path: 'legacy/nested/removed.ts', type: 'blob' },
            { path: 'legacy/nested', type: 'tree' },
            { path: '.env', type: 'blob' },
          ],
        }),
        'utf8'
      );
      execFileSync(
        process.execPath,
        ['-e', helperCode, scriptPath, 'sync-manifest', srcTree, targetTree, manifestTree, prevTreeFile],
        { cwd: tmpDir }
      );
      assert.equal(fs.existsSync(path.join(targetTree, 'legacy', 'nested', 'removed.ts')), false);
      assert.equal(fs.existsSync(path.join(targetTree, 'legacy')), false, 'empty parent dir should be pruned');
      assert.equal(fs.existsSync(path.join(targetTree, 'src', 'keep.ts')), true);
      assert.equal(fs.existsSync(path.join(targetTree, '.env')), true);
      assert.equal(fs.existsSync(path.join(targetTree, 'user-extra.txt')), true);

      // 3. prune-retired removes oldRel only when newRel exists
      const targetPrune = path.join(tmpDir, 'target-prune');
      fs.mkdirSync(path.join(targetPrune, 'server'), { recursive: true });
      fs.writeFileSync(path.join(targetPrune, 'server', 'index.ts'), '// new', 'utf8');
      fs.writeFileSync(path.join(targetPrune, 'server.ts'), '// old', 'utf8');
      // Destination missing for sqliteStore.ts -> old file must stay untouched
      fs.writeFileSync(path.join(targetPrune, 'sqliteStore.ts'), '// keep-until-moved', 'utf8');
      execFileSync(process.execPath, ['-e', helperCode, scriptPath, 'prune-retired', targetPrune], {
        cwd: tmpDir,
      });
      assert.equal(fs.existsSync(path.join(targetPrune, 'server.ts')), false);
      assert.equal(fs.existsSync(path.join(targetPrune, 'sqliteStore.ts')), true);

      // 4. write-git-manifest parses NUL-separated git ls-files -z output and filters protected entries
      const gitListFile = path.join(tmpDir, 'git-files.txt');
      const gitManifestOut = path.join(tmpDir, 'git-manifest.json');
      fs.writeFileSync(
        gitListFile,
        ['src/a.ts', 'server/index.ts', 'src/a.ts', '.env', '.env.example', '.foundry/data.db', 'notes.log', ''].join('\0'),
        'utf8'
      );
      execFileSync(
        process.execPath,
        ['-e', helperCode, scriptPath, 'write-git-manifest', gitListFile, gitManifestOut],
        { cwd: tmpDir }
      );
      const gitManifest = JSON.parse(fs.readFileSync(gitManifestOut, 'utf8'));
      assert.deepEqual(gitManifest.files, ['.env.example', 'server/index.ts', 'src/a.ts']);

      // 5. Case-insensitive rename guard prevents deleting a file on Windows case-only renames
      const srcCase = path.join(tmpDir, 'src-case');
      const targetCase = path.join(tmpDir, 'target-case');
      const manifestCase = path.join(targetCase, '.foundry', 'updater-manifest.json');
      fs.mkdirSync(path.join(srcCase, 'src'), { recursive: true });
      fs.mkdirSync(path.join(targetCase, 'src'), { recursive: true });
      fs.mkdirSync(path.dirname(manifestCase), { recursive: true });
      fs.writeFileSync(path.join(srcCase, 'src', 'foo.ts'), 'export const x = 1;', 'utf8');
      fs.writeFileSync(path.join(targetCase, 'src', 'Foo.ts'), 'export const x = 1;', 'utf8');
      fs.writeFileSync(manifestCase, JSON.stringify({ files: ['src/Foo.ts'] }), 'utf8');
      execFileSync(
        process.execPath,
        ['-e', helperCode, scriptPath, 'sync-manifest', srcCase, targetCase, manifestCase, missingPrevTree, '--case-insensitive'],
        { cwd: tmpDir }
      );
      assert.equal(fs.existsSync(path.join(targetCase, 'src', 'Foo.ts')), true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

