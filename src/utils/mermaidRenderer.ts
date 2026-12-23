import { sanitizeMermaidSvg } from './renderableTypes';

export interface MermaidRenderResult {
  ok: true;
  svg: string;
  repaired: boolean;
}

export interface MermaidRenderError {
  ok: false;
  error: string;
}

export type SafeMermaidOutcome = MermaidRenderResult | MermaidRenderError;

const FLOWCHART_HEADER_RE = /^\s*(?:flowchart|graph)\b/i;

/**
 * Checks whether a Mermaid diagram is a flowchart/graph where unquoted brackets
 * containing parentheses or math expressions commonly trigger Mermaid parse errors.
 */
function isFlowchartDiagram(source: string): boolean {
  const lines = source.split(/\r?\n/);
  let inFrontmatter = false;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (i === 0 && trimmed === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === '---') inFrontmatter = false;
      continue;
    }
    if (trimmed.startsWith('%%')) continue;
    return FLOWCHART_HEADER_RE.test(trimmed);
  }
  return false;
}

function escapeMermaidQuotedLabel(inner: string): string {
  return inner.replace(/"/g, '#quot;').trim();
}

/**
 * Quotes unquoted flowchart `[...]` and `{...}` node labels that contain characters
 * Mermaid v11/v12 misinterprets as shape syntax (e.g. `E[x = y^(1/y)]` or `C[Yes: e^(1/e)]`).
 * Returns null if no changes were made.
 */
export function repairCommonMermaidSyntax(source: string): string | null {
  const trimmed = source.trim();
  if (!trimmed || !isFlowchartDiagram(trimmed)) return null;

  const lines = trimmed.split(/\r?\n/);
  let changed = false;

  const repairedLines = lines.map((line) => {
    const t = line.trim();
    if (
      !t ||
      t.startsWith('%%') ||
      /^(?:flowchart|graph|subgraph|end|style|classDef|class|linkStyle|click|direction)\b/i.test(t)
    ) {
      return line;
    }

    // 1. Quote unquoted square-bracket node labels containing problematic chars:
    //    Matches `NodeId[label]` while avoiding `[[subroutine]]`, `[(db)]`, `[/trap/]`, `[\trap\]`, `["already quoted"]`.
    let next = line.replace(
      /(\b[A-Za-z_][A-Za-z0-9_-]*)\[(?!\[|\(|\/|\\|"|`)([^\[\]\n]+)\]/g,
      (full, id: string, label: string) => {
        if (!/[(){}:;<>^=,/]/.test(label)) return full;
        changed = true;
        return `${id}["${escapeMermaidQuotedLabel(label)}"]`;
      }
    );

    // 2. Quote unquoted curly-brace decision labels containing parentheses or special punctuation:
    //    Matches `NodeId{label}` while avoiding `{{hexagon}}` and `{"already quoted"}`.
    next = next.replace(
      /(\b[A-Za-z_][A-Za-z0-9_-]*)\{(?!\{|"|`)([^{}\n]+)\}/g,
      (full, id: string, label: string) => {
        if (!/[()[\]:;<>^=,/]/.test(label)) return full;
        changed = true;
        return `${id}{"${escapeMermaidQuotedLabel(label)}"}`;
      }
    );

    return next;
  });

  if (!changed) return null;
  return repairedLines.join('\n');
}

function removeOrphanMermaidNodes(renderId: string): void {
  if (typeof document === 'undefined') return;
  const ids = [renderId, `d${renderId}`];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el) el.remove();
  }
  // Defense-in-depth: remove any error-bomb SVG Mermaid may have injected as a direct child of body
  if (document.body) {
    for (const child of Array.from(document.body.children)) {
      if (
        child.id &&
        (child.id === renderId || child.id === `d${renderId}`)
      ) {
        child.remove();
        continue;
      }
      if (
        child.tagName.toLowerCase() === 'svg' &&
        child.getAttribute('aria-roledescription') === 'error'
      ) {
        child.remove();
      } else if (
        child.querySelector?.('svg[aria-roledescription="error"]') &&
        child.id?.startsWith('d')
      ) {
        child.remove();
      }
    }
  }
}

let mermaidRenderQueue: Promise<void> = Promise.resolve();

function enqueueMermaidTask<T>(task: () => Promise<T>): Promise<T> {
  const run = mermaidRenderQueue.then(task, task);
  mermaidRenderQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function tryParseAndRender(
  source: string,
  theme: 'dark' | 'light',
  idPrefix: string
): Promise<string> {
  const { default: mermaid } = await import('mermaid');
  mermaid.initialize({
    startOnLoad: false,
    theme: theme === 'dark' ? 'dark' : 'default',
    securityLevel: 'strict',
    suppressErrorRendering: true,
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    fontFamily: 'ui-sans-serif, system-ui, sans-serif',
  });

  // Validate syntax BEFORE calling mermaid.render so invalid diagrams never paint error SVGs
  await mermaid.parse(source, { suppressErrors: false });

  const renderId = `${idPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  let sandbox: HTMLDivElement | null = null;

  try {
    if (typeof document !== 'undefined' && document.body) {
      sandbox = document.createElement('div');
      sandbox.setAttribute('aria-hidden', 'true');
      sandbox.style.position = 'fixed';
      sandbox.style.left = '-99999px';
      sandbox.style.top = '0';
      sandbox.style.width = '1200px';
      sandbox.style.opacity = '0';
      sandbox.style.pointerEvents = 'none';
      document.body.appendChild(sandbox);
    }

    const result = sandbox
      ? await mermaid.render(renderId, source, sandbox)
      : await mermaid.render(renderId, source);

    if (
      !result?.svg ||
      result.svg.includes('aria-roledescription="error"') ||
      result.svg.includes('Syntax error in text')
    ) {
      throw new Error('Invalid Mermaid diagram syntax.');
    }

    return sanitizeMermaidSvg(result.svg);
  } finally {
    sandbox?.remove();
    removeOrphanMermaidNodes(renderId);
  }
}

/**
 * Safely renders Mermaid source to a sanitized SVG without ever leaking Mermaid's
 * bomb error SVGs into `document.body`. If raw syntax fails to parse, retries once
 * with conservative flowchart label quoting (e.g. `E[x = y^(1/y)]` -> `E["x = y^(1/y)"]`).
 */
export function renderMermaidSafe(params: {
  code: string;
  theme: 'dark' | 'light';
  idPrefix?: string;
}): Promise<SafeMermaidOutcome> {
  const source = params.code.trim();
  const idPrefix = params.idPrefix || 'foundry-mmd';

  if (!source) {
    return Promise.resolve({ ok: false, error: 'Empty Mermaid diagram.' });
  }

  return enqueueMermaidTask(async () => {
    try {
      const svg = await tryParseAndRender(source, params.theme, idPrefix);
      return { ok: true, svg, repaired: false };
    } catch (primaryErr) {
      const repairedSource = repairCommonMermaidSyntax(source);
      if (repairedSource && repairedSource !== source) {
        try {
          const svg = await tryParseAndRender(repairedSource, params.theme, idPrefix);
          return { ok: true, svg, repaired: true };
        } catch {
          // Fall through to report the original syntax error cleanly
        }
      }
      const message =
        primaryErr instanceof Error && primaryErr.message
          ? primaryErr.message
          : 'Invalid Mermaid diagram syntax';
      return { ok: false, error: message };
    }
  });
}
