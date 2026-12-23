import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FOUNDRY_GITHUB_REPO,
  FOUNDRY_RELEASES_URL,
  compareSemver,
  formatVersionTag,
  isNewerVersion,
  isSafeGitHubReleaseUrl,
  isSameVersion,
  normalizeGitHubRelease,
  parseSemver,
  pickLatestRelease,
} from './appVersion';

describe('appVersion SemVer utilities', () => {
  it('parses standard, v-prefixed, short, and prerelease versions', () => {
    assert.deepEqual(parseSemver('v1.20.2'), {
      major: 1,
      minor: 20,
      patch: 2,
      prerelease: [],
    });
    assert.deepEqual(parseSemver('1.20'), {
      major: 1,
      minor: 20,
      patch: 0,
      prerelease: [],
    });
    assert.deepEqual(parseSemver('v2.0.0-beta.1+build.9'), {
      major: 2,
      minor: 0,
      patch: 0,
      prerelease: ['beta', '1'],
    });
    assert.equal(parseSemver('not-a-version'), null);
    assert.equal(parseSemver(''), null);
  });

  it('compares SemVer precedence including prereleases', () => {
    assert.equal(compareSemver('v1.21.0', '1.20.2'), 1);
    assert.equal(compareSemver('v1.20.2', '1.20.2'), 0);
    assert.equal(compareSemver('v1.19.9', 'v1.20.0'), -1);
    assert.equal(compareSemver('v1.21.0', 'v1.21.0-rc.1'), 1);
    assert.equal(compareSemver('v1.21.0-beta.2', 'v1.21.0-beta.10'), -1);
    assert.equal(compareSemver('invalid', '1.0.0'), null);
  });

  it('detects newer and same versions reliably', () => {
    assert.equal(isNewerVersion('v1.21.0', '1.20.2'), true);
    assert.equal(isNewerVersion('v1.20.2', '1.20.2'), false);
    assert.equal(isNewerVersion('v1.20.1', '1.20.2'), false);
    assert.equal(isNewerVersion(null, '1.20.2'), false);

    assert.equal(isSameVersion('v1.20.2', '1.20.2'), true);
    assert.equal(isSameVersion('v1.20.2', 'v1.20.1'), false);
    assert.equal(formatVersionTag('1.20.2'), 'v1.20.2');
    assert.equal(formatVersionTag('V1.20.2'), 'v1.20.2');
  });
});

describe('GitHub release URL validation and normalization', () => {
  it('accepts only https://github.com/mtb-coding/foundry-ai/releases URLs', () => {
    assert.equal(
      isSafeGitHubReleaseUrl('https://github.com/mtb-coding/foundry-ai/releases/tag/v1.20.2'),
      true
    );
    assert.equal(isSafeGitHubReleaseUrl(FOUNDRY_RELEASES_URL), true);

    assert.equal(
      isSafeGitHubReleaseUrl('http://github.com/mtb-coding/foundry-ai/releases/tag/v1.20.2'),
      false
    );
    assert.equal(
      isSafeGitHubReleaseUrl('https://github.com/microsoft/foundry/releases/tag/v1.0.0'),
      false
    );
    assert.equal(isSafeGitHubReleaseUrl('javascript:alert(1)'), false);
    assert.equal(isSafeGitHubReleaseUrl('https://evil.example/mtb-coding/foundry-ai/releases'), false);
  });

  it('filters drafts, strips unsafe URLs, and normalizes fields', () => {
    assert.equal(
      normalizeGitHubRelease({ id: 1, tag_name: 'v1.21.0', draft: true }),
      null
    );

    const normalized = normalizeGitHubRelease({
      id: 42,
      tag_name: 'v1.20.2',
      name: 'v1.20.2',
      body: '- Switch `start.bat` to Node\r\n- Archive legacy backend',
      html_url: 'https://evil.example/phish',
      published_at: '2026-12-23T03:53:33Z',
      prerelease: false,
    });

    assert.ok(normalized);
    assert.equal(normalized.tagName, 'v1.20.2');
    assert.equal(normalized.htmlUrl, `https://github.com/${FOUNDRY_GITHUB_REPO}/releases`);
    assert.equal(normalized.body, '- Switch `start.bat` to Node\n- Archive legacy backend');
    assert.equal(normalized.prerelease, false);
  });

  it('prefers newest stable release over prereleases in pickLatestRelease', () => {
    const releases = [
      normalizeGitHubRelease({
        id: 1,
        tag_name: 'v1.22.0-beta.1',
        prerelease: true,
        html_url: 'https://github.com/mtb-coding/foundry-ai/releases/tag/v1.22.0-beta.1',
      })!,
      normalizeGitHubRelease({
        id: 2,
        tag_name: 'v1.20.2',
        prerelease: false,
        html_url: 'https://github.com/mtb-coding/foundry-ai/releases/tag/v1.20.2',
      })!,
      normalizeGitHubRelease({
        id: 3,
        tag_name: 'v1.21.0',
        prerelease: false,
        html_url: 'https://github.com/mtb-coding/foundry-ai/releases/tag/v1.21.0',
      })!,
    ];

    const latest = pickLatestRelease(releases);
    assert.equal(latest?.tagName, 'v1.21.0');
  });
});
