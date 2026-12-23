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
} from './serverReleasesRoute';
import type { FetchWithBoundedTimeout } from './serverVoiceRoutes';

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
});
