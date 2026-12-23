import { spawn, spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildSafeSubprocessEnv } from './localSecurity';
import { killChildTree } from './terminalManager';
import { validatePublicFetchUrl, type LookupAllFn } from './webTools';
import { resolveProgramSpawn } from './windowsCommand';

export interface BrowserInspectAction {
  type: 'click' | 'fill' | 'press' | 'wait';
  selector?: string;
  value?: string;
  key?: string;
  ms?: number;
}

export interface BrowserInspectRequest {
  url: string;
  viewport?: { width: number; height: number };
  waitMs?: number;
  actions?: BrowserInspectAction[];
  captureScreenshot?: boolean;
  blockedServerPort: number;
}

export interface BrowserInspectResult {
  ok: boolean;
  url: string;
  title?: string;
  viewport: { width: number; height: number };
  consoleErrors: string[];
  consoleWarnings: string[];
  failedRequests: string[];
  domSummary: string;
  screenshotBase64?: string;
  durationMs: number;
  error?: string;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

let playwrightCliAvailableCache: boolean | null = null;

export function isBrowserInspectorAvailable(forceRefresh = false): boolean {
  if (playwrightCliAvailableCache !== null && !forceRefresh) {
    return playwrightCliAvailableCache;
  }
  try {
    const env = buildSafeSubprocessEnv();
    const program = resolveProgramSpawn('playwright-cli', ['--version'], env);
    const res = spawnSync(program.executable, program.args, {
      env,
      stdio: 'ignore',
      timeout: 3000,
      windowsHide: true,
      windowsVerbatimArguments: program.windowsVerbatimArguments,
    });
    playwrightCliAvailableCache = res.status === 0;
  } catch {
    playwrightCliAvailableCache = false;
  }
  return playwrightCliAvailableCache;
}

/**
 * Validates a target URL for headless browser verification:
 * - Allows non-Foundry localhost dev server ports (so the agent can verify its own local app)
 * - Explicitly blocks Foundry's own server port to prevent reading FOUNDRY_TOKEN or /api/*
 * - For non-loopback hosts, enforces full public-IP DNS verification via validatePublicFetchUrl
 */
export async function validateInspectTargetUrl(
  rawUrl: string,
  blockedServerPort: number,
  lookupFn?: LookupAllFn
): Promise<{ ok: true; url: string; isLocalDev: boolean } | { ok: false; error: string }> {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'A target http:// or https:// URL is required.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format. Must start with http:// or https://.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// URLs can be inspected.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URLs with embedded credentials are not allowed.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (LOOPBACK_HOSTS.has(host)) {
    const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    if (port === blockedServerPort) {
      return {
        ok: false,
        error: `Inspecting Foundry's own server port (${blockedServerPort}) is blocked for security.`,
      };
    }
    if (port < 1024 || port > 65535) {
      return {
        ok: false,
        error: 'Localhost browser inspection is restricted to unprivileged dev ports (1024-65535).',
      };
    }
    return { ok: true, url: parsed.toString(), isLocalDev: true };
  }

  const publicCheck = await validatePublicFetchUrl(parsed.toString(), lookupFn);
  if (!publicCheck.ok) {
    return { ok: false, error: publicCheck.error };
  }
  return { ok: true, url: publicCheck.url.toString(), isLocalDev: false };
}

/**
 * Synchronous runtime check used to guard headless Chromium redirects and subresources
 * against navigating to Foundry's own server port, file:// URLs, or cloud metadata/private endpoints.
 */
export function isBlockedBrowserSubrequestUrl(rawUrl: string, blockedServerPort: number): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return true;
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto === 'about:' || proto === 'data:' || proto === 'blob:') {
    return false;
  }
  if (proto !== 'http:' && proto !== 'https:') {
    return true;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const port = Number(parsed.port || (proto === 'https:' ? 443 : 80));

  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host === '::' ||
    /^127\./.test(host) ||
    host.endsWith('.localhost')
  ) {
    if (port === blockedServerPort || port < 1024 || port > 65535) {
      return true;
    }
    return false;
  }

  if (
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === '169.254.169.254' ||
    host === '100.100.100.200' ||
    /^169\.254\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^fe80:/i.test(host) ||
    /^f[cd][0-9a-f]{2}:/i.test(host)
  ) {
    return true;
  }
  return false;
}

function runPlaywrightCli(
  args: string[],
  timeoutMs = 22_000
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const env = buildSafeSubprocessEnv();
    const program = resolveProgramSpawn('playwright-cli', args, env);
    const child = spawn(program.executable, program.args, {
      env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: program.windowsVerbatimArguments,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };

    const timer = setTimeout(() => {
      killChildTree(child, 'SIGTERM');
      finish(124);
    }, timeoutMs);

    child.stdout?.on('data', (buf: Buffer | string) => {
      if (stdout.length < 256 * 1024) stdout += buf.toString();
    });
    child.stderr?.on('data', (buf: Buffer | string) => {
      if (stderr.length < 64 * 1024) stderr += buf.toString();
    });
    child.on('error', (err) => {
      stderr += err.message;
      finish(1);
    });
    child.on('close', (code) => finish(typeof code === 'number' ? code : 1));
  });
}

function clampViewport(vp?: { width: number; height: number }): { width: number; height: number } {
  const width = Math.max(320, Math.min(1920, Math.round(Number(vp?.width || 1280))));
  const height = Math.max(480, Math.min(1200, Math.round(Number(vp?.height || 800))));
  return { width, height };
}

export function sanitizeInspectActions(rawActions: unknown): BrowserInspectAction[] {
  if (!Array.isArray(rawActions)) return [];
  const out: BrowserInspectAction[] = [];
  for (const item of rawActions.slice(0, 8)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const type = String(rec.type || '').trim();
    if (type === 'click' && typeof rec.selector === 'string' && rec.selector.trim()) {
      out.push({ type: 'click', selector: rec.selector.trim().slice(0, 160) });
    } else if (
      type === 'fill' &&
      typeof rec.selector === 'string' &&
      rec.selector.trim() &&
      typeof rec.value === 'string'
    ) {
      out.push({
        type: 'fill',
        selector: rec.selector.trim().slice(0, 160),
        value: rec.value.slice(0, 400),
      });
    } else if (type === 'press' && typeof rec.key === 'string' && rec.key.trim()) {
      out.push({ type: 'press', key: rec.key.trim().slice(0, 40) });
    } else if (type === 'wait') {
      const ms = Math.max(50, Math.min(5000, Math.round(Number(rec.ms || 500))));
      out.push({ type: 'wait', ms });
    }
  }
  return out;
}

/**
 * Opens a URL in an isolated headless Chromium session via `playwright-cli`,
 * executes optional declarative interactions, captures console/network errors,
 * a compact DOM text summary, and an optional PNG screenshot (base64), and closes cleanly.
 */
export async function inspectWebPage(req: BrowserInspectRequest): Promise<BrowserInspectResult> {
  const startedAt = Date.now();
  const viewport = clampViewport(req.viewport);

  const check = await validateInspectTargetUrl(req.url, req.blockedServerPort);
  if (!check.ok) {
    return {
      ok: false,
      url: req.url,
      viewport,
      consoleErrors: [],
      consoleWarnings: [],
      failedRequests: [],
      domSummary: '',
      durationMs: Date.now() - startedAt,
      error: check.error,
    };
  }

  if (!isBrowserInspectorAvailable()) {
    return {
      ok: false,
      url: check.url,
      viewport,
      consoleErrors: [],
      consoleWarnings: [],
      failedRequests: [],
      domSummary: '',
      durationMs: Date.now() - startedAt,
      error: 'Headless browser inspection requires playwright-cli on the host.',
    };
  }

  const sessionName = `insp-${crypto.randomBytes(4).toString('hex')}`;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-inspect-'));
  const screenshotPath = path.join(tempDir, 'capture.png');
  const waitMs = Math.max(100, Math.min(6000, Math.round(Number(req.waitMs ?? 800))));
  const actions = sanitizeInspectActions(req.actions);
  const captureScreenshot = req.captureScreenshot !== false;
  const isWindows = process.platform === 'win32';
  const open = (browser: string) =>
    runPlaywrightCli([`-s=${sessionName}`, 'open', `--browser=${browser}`, 'about:blank']);

  try {
    let openRes = await open('chromium');
    // Chromium is a separate download, but Windows always has Edge.
    if (openRes.code !== 0 && isWindows) openRes = await open('msedge');
    if (openRes.code !== 0) {
      return {
        ok: false,
        url: check.url,
        viewport,
        consoleErrors: [],
        consoleWarnings: [],
        failedRequests: [],
        domSummary: '',
        durationMs: Date.now() - startedAt,
        error: openRes.stderr.trim() || 'Unable to launch headless browser session.',
      };
    }

    const scriptConfig = JSON.stringify({
      url: check.url,
      viewport,
      waitMs,
      actions,
      captureScreenshot,
      screenshotPath,
      blockedServerPort: req.blockedServerPort,
    });

    const script = `async (page) => {
      const cfg = ${scriptConfig};
      const consoleErrors = [];
      const consoleWarnings = [];
      const failedRequests = [];
      const isBlockedSubrequest = (rawUrl) => {
        try {
          const parsed = new URL(rawUrl);
          const proto = parsed.protocol.toLowerCase();
          if (proto === "about:" || proto === "data:" || proto === "blob:") return false;
          if (proto !== "http:" && proto !== "https:") return true;
          const host = parsed.hostname.toLowerCase().replace(/^\\[|\\]$/g, "");
          const port = Number(parsed.port || (proto === "https:" ? 443 : 80));
          if (host === "localhost" || host === "::1" || host === "0.0.0.0" || host === "::" || /^127\\./.test(host) || host.endsWith(".localhost")) {
            return port === cfg.blockedServerPort || port < 1024 || port > 65535;
          }
          if (
            host === "metadata.google.internal" ||
            host === "metadata.goog" ||
            host === "169.254.169.254" ||
            host === "100.100.100.200" ||
            /^169\\.254\\./.test(host) ||
            /^10\\./.test(host) ||
            /^192\\.168\\./.test(host) ||
            /^172\\.(1[6-9]|2\\d|3[01])\\./.test(host) ||
            /^fe80:/i.test(host) ||
            /^f[cd][0-9a-f]{2}:/i.test(host)
          ) {
            return true;
          }
          return false;
        } catch {
          return true;
        }
      };
      await page.route("**/*", (route) => {
        const reqUrl = route.request().url();
        if (isBlockedSubrequest(reqUrl)) {
          failedRequests.push("BLOCKED " + reqUrl);
          return route.abort("blockedbyclient");
        }
        return route.continue();
      });
      await page.setViewportSize(cfg.viewport);
      page.on("pageerror", (err) => consoleErrors.push(String(err.message || err).slice(0, 300)));
      page.on("console", (msg) => {
        const text = String(msg.text() || "").slice(0, 300);
        if (msg.type() === "error") consoleErrors.push(text);
        else if (msg.type() === "warning") consoleWarnings.push(text);
      });
      page.on("response", (res) => {
        if (res.status() >= 400) {
          failedRequests.push(res.status() + " " + res.url());
        }
      });
      await page.goto(cfg.url, { waitUntil: "domcontentloaded", timeout: 15000 });
      await page.waitForTimeout(cfg.waitMs);
      for (const act of cfg.actions) {
        if (act.type === "click") await page.locator(act.selector).first().click({ timeout: 5000 });
        else if (act.type === "fill") await page.locator(act.selector).first().fill(act.value, { timeout: 5000 });
        else if (act.type === "press") await page.keyboard.press(act.key);
        else if (act.type === "wait") await page.waitForTimeout(act.ms);
      }
      const info = await page.evaluate(() => {
        const title = document.title || "";
        const headings = Array.from(document.querySelectorAll("h1,h2,h3"))
          .slice(0, 12)
          .map((el) => el.tagName + ": " + (el.textContent || "").trim().slice(0, 100));
        const buttons = Array.from(document.querySelectorAll("button, a[href], input, select"))
          .slice(0, 24)
          .map((el) => {
            const label = el.getAttribute("aria-label") || (el.textContent || "").trim() || el.getAttribute("placeholder") || el.tagName;
            return el.tagName.toLowerCase() + "[" + label.replace(/\\s+/g, " ").slice(0, 60) + "]";
          });
        const bodyText = (document.body?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 1800);
        return { title, headings, buttons, bodyText };
      });
      if (cfg.captureScreenshot) {
        await page.screenshot({ path: cfg.screenshotPath, timeout: 15000 });
      }
      return JSON.stringify({
        title: info.title,
        headings: info.headings,
        buttons: info.buttons,
        bodyText: info.bodyText,
        consoleErrors: consoleErrors.slice(0, 25),
        consoleWarnings: consoleWarnings.slice(0, 15),
        failedRequests: failedRequests.slice(0, 20),
      });
    }`;

    let scriptArg = script;
    if (isWindows) {
      // An npm launcher can't pass on line breaks or long arguments. Elsewhere the script stays an
      // argument, because playwright-cli versions before 0.1.2 can't read it from a file.
      const scriptPath = path.join(tempDir, 'inspect.js');
      fs.writeFileSync(scriptPath, script);
      scriptArg = `--filename=${scriptPath}`;
    }
    const runRes = await runPlaywrightCli([`-s=${sessionName}`, 'run-code', scriptArg], 28_000);
    if (runRes.code !== 0) {
      return {
        ok: false,
        url: check.url,
        viewport,
        consoleErrors: [],
        consoleWarnings: [],
        failedRequests: [],
        domSummary: '',
        durationMs: Date.now() - startedAt,
        error: (runRes.stderr || runRes.stdout || 'Browser inspection failed').trim().slice(0, 500),
      };
    }

    // Extract JSON payload returned by playwright-cli run-code (either quoted string or raw JSON)
    let parsed: {
      title?: string;
      headings?: string[];
      buttons?: string[];
      bodyText?: string;
      consoleErrors?: string[];
      consoleWarnings?: string[];
      failedRequests?: string[];
    } = {};

    const resultMarkerIdx = runRes.stdout.indexOf('### Result');
    const candidateRegion =
      resultMarkerIdx !== -1 ? runRes.stdout.slice(resultMarkerIdx + 10) : runRes.stdout;
    const jsonLine = candidateRegion
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.startsWith('"{') || l.startsWith('{'));
    if (jsonLine) {
      try {
        const first = JSON.parse(jsonLine);
        parsed = typeof first === 'string' ? JSON.parse(first) : first;
      } catch {
        // fallback to empty summary
      }
    }

    let screenshotBase64: string | undefined;
    if (captureScreenshot && fs.existsSync(screenshotPath)) {
      const buf = fs.readFileSync(screenshotPath);
      if (buf.length > 0 && buf.length <= 4 * 1024 * 1024) {
        screenshotBase64 = buf.toString('base64');
      }
    }

    const summaryParts: string[] = [];
    if (parsed.title) summaryParts.push(`Title: ${parsed.title}`);
    if (parsed.headings && parsed.headings.length > 0) {
      summaryParts.push(`Headings: ${parsed.headings.join(' | ')}`);
    }
    if (parsed.buttons && parsed.buttons.length > 0) {
      summaryParts.push(`Interactive controls: ${parsed.buttons.join(', ')}`);
    }
    if (parsed.bodyText) {
      summaryParts.push(`Visible text:\n${parsed.bodyText}`);
    }

    return {
      ok: true,
      url: check.url,
      title: parsed.title || '',
      viewport,
      consoleErrors: parsed.consoleErrors || [],
      consoleWarnings: parsed.consoleWarnings || [],
      failedRequests: parsed.failedRequests || [],
      domSummary: summaryParts.join('\n\n') || '(Empty page)',
      screenshotBase64,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    await runPlaywrightCli([`-s=${sessionName}`, 'close'], 5000).catch(() => {});
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
  }
}
