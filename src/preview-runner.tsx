import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as LucideIcons from 'lucide-react';
import * as Recharts from 'recharts';
import { motion, AnimatePresence } from 'motion/react';
import { transform } from 'sucrase';
import { install, defineConfig } from '@twind/core';
import presetTailwind from '@twind/preset-tailwind';

// Install runtime Tailwind CSS compiler with Tailwind v3.3+/v4 950 shades & 16-col grid
install(
  defineConfig({
    presets: [presetTailwind()],
    darkMode: 'class',
    ignorelist: [/^lucide/, /^animate-/, /^recharts-/, /^[xy]Axis$/],
    theme: {
      extend: {
        colors: {
          slate: { 950: '#020617' },
          gray: { 950: '#030712' },
          zinc: { 950: '#09090b' },
          neutral: { 950: '#0a0a0a' },
          stone: { 950: '#0c0a09' },
          blue: { 950: '#172554' },
          indigo: { 950: '#1e1b4b' },
          emerald: { 950: '#022c22' },
          red: { 950: '#450a0a' },
          amber: { 950: '#451a03' },
        },
        gridTemplateColumns: {
          16: 'repeat(16, minmax(0, 1fr))',
        },
      },
    },
  })
);

const postToParent = (payload: Record<string, unknown>) => {
  window.parent.postMessage({ source: 'foundry-sandbox', ...payload }, '*');
};

// Proxy Lucide icons so unknown icon names from smaller local models fall back gracefully
const safeLucide = new Proxy(LucideIcons as Record<string, unknown>, {
  get(target, prop: string) {
    if (prop in target) return target[prop];
    if (prop === '__esModule') return true;
    return LucideIcons.Square;
  },
});

const moduleRegistry: Record<string, unknown> = {
  react: React,
  'react/jsx-runtime': React,
  'react-dom': { createRoot },
  'react-dom/client': { createRoot },
  'lucide-react': safeLucide,
  recharts: Recharts,
  'motion/react': { motion, AnimatePresence },
  'framer-motion': { motion, AnimatePresence },
};

function normalizeRelPath(parts: string[]): string {
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function buildCandidates(base: string): string[] {
  const clean = base.replace(/^\/+/, '');
  return [
    clean,
    `${clean}.ts`,
    `${clean}.tsx`,
    `${clean}.js`,
    `${clean}.jsx`,
    `${clean}.json`,
    `${clean}.css`,
    `${clean}/index.ts`,
    `${clean}/index.tsx`,
    `${clean}/index.js`,
    `${clean}/index.jsx`,
  ];
}

function resolveWorkspaceModulePath(
  importerPath: string,
  specifier: string,
  workspaceFiles: Record<string, string>
): string | null {
  const candidatesToCheck: string[] = [];

  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const importerDir = importerPath.includes('/')
      ? importerPath.slice(0, importerPath.lastIndexOf('/'))
      : '';
    const joined = normalizeRelPath([
      ...importerDir.split('/').filter(Boolean),
      ...specifier.split('/'),
    ]);
    candidatesToCheck.push(...buildCandidates(joined));

    // Also try without leading "src/" if the user saved files at workspace root
    if (joined.startsWith('src/')) {
      candidatesToCheck.push(...buildCandidates(joined.slice(4)));
    } else {
      candidatesToCheck.push(...buildCandidates(`src/${joined}`));
    }
  } else if (specifier.startsWith('@/')) {
    const sub = specifier.slice(2);
    candidatesToCheck.push(...buildCandidates(`src/${sub}`), ...buildCandidates(sub));
  } else if (specifier.startsWith('/')) {
    const sub = specifier.slice(1);
    candidatesToCheck.push(...buildCandidates(sub));
  } else {
    candidatesToCheck.push(...buildCandidates(specifier));
  }

  for (const candidate of candidatesToCheck) {
    if (candidate in workspaceFiles) {
      return candidate;
    }
  }
  return null;
}

function loadWorkspaceModule(
  resolvedPath: string,
  workspaceFiles: Record<string, string>,
  cache: Map<string, { exports: unknown }>
): unknown {
  const cached = cache.get(resolvedPath);
  if (cached) return cached.exports;

  const source = workspaceFiles[resolvedPath];
  if (source === undefined) {
    throw new Error(`Workspace file not found: "${resolvedPath}"`);
  }

  if (resolvedPath.endsWith('.json')) {
    const parsed = JSON.parse(source);
    cache.set(resolvedPath, { exports: parsed });
    return parsed;
  }

  if (resolvedPath.endsWith('.css')) {
    const styleEl = document.createElement('style');
    styleEl.setAttribute('data-foundry-module', resolvedPath);
    styleEl.textContent = source;
    document.head.appendChild(styleEl);
    const empty = {};
    cache.set(resolvedPath, { exports: empty });
    return empty;
  }

  const moduleObj: { exports: Record<string, unknown> } = { exports: {} };
  cache.set(resolvedPath, moduleObj);

  const transformed = transform(source, {
    transforms: ['typescript', 'jsx', 'imports'],
  });

  const localRequire = (spec: string) =>
    customRequire(spec, resolvedPath, workspaceFiles, cache);

  const fn = new Function(
    'require',
    'module',
    'exports',
    'React',
    transformed.code
  );
  fn(localRequire, moduleObj, moduleObj.exports, React);
  return moduleObj.exports;
}

function customRequire(
  specifier: string,
  importerPath: string,
  workspaceFiles: Record<string, string>,
  cache: Map<string, { exports: unknown }>
): unknown {
  if (specifier in moduleRegistry) {
    return moduleRegistry[specifier];
  }

  const resolved = resolveWorkspaceModulePath(importerPath, specifier, workspaceFiles);
  if (resolved) {
    return loadWorkspaceModule(resolved, workspaceFiles, cache);
  }

  throw new Error(`Unsupported or unresolved import in sandbox: "${specifier}"`);
}

class PreviewErrorBoundary extends React.Component<
  { children: React.ReactNode; onError: (msg: string) => void },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode; onError: (msg: string) => void }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    this.props.onError(error.message || 'React runtime error');
  }

  render() {
    if (this.state.error) {
      return (
        <div className="p-6 bg-red-950/30 border border-red-500/30 rounded-xl m-4 text-red-200 font-mono text-xs space-y-2">
          <div className="font-semibold text-red-300">Runtime Render Error</div>
          <pre className="whitespace-pre-wrap">{this.state.error.message}</pre>
        </div>
      );
    }
    return this.props.children;
  }
}

let root: Root | null = null;

function getRoot(): Root {
  if (!root) {
    const el = document.getElementById('sandbox-root')!;
    root = createRoot(el);
  }
  return root;
}

function compileAndRenderReact(code: string, rawWorkspaceFiles?: Record<string, string>) {
  try {
    // Clean previously injected CSS module styles
    document.querySelectorAll('style[data-foundry-module]').forEach((el) => el.remove());

    const normalizedFiles: Record<string, string> = {};
    if (rawWorkspaceFiles) {
      for (const [k, v] of Object.entries(rawWorkspaceFiles)) {
        normalizedFiles[k.replace(/^\/+/, '')] = v;
      }
    }

    const moduleCache = new Map<string, { exports: unknown }>();
    const transformed = transform(code, {
      transforms: ['typescript', 'jsx', 'imports'],
    });

    const exportsObj: Record<string, unknown> = {};
    const moduleObj = { exports: exportsObj };
    const entryRequire = (specifier: string) =>
      customRequire(specifier, 'src/App.tsx', normalizedFiles, moduleCache);

    const fn = new Function(
      'require',
      'module',
      'exports',
      'React',
      `${transformed.code}\nreturn module.exports.default || exports.default || (typeof App !== 'undefined' ? App : null);`
    );

    const Component = fn(entryRequire, moduleObj, exportsObj, React);
    if (typeof Component !== 'function') {
      throw new Error('Artifact must export a default React component (e.g. export default function App() { ... }).');
    }

    getRoot().render(
      <PreviewErrorBoundary
        onError={(msg) => postToParent({ type: 'PREVIEW_ERROR', message: msg })}
      >
        <Component />
      </PreviewErrorBoundary>
    );
    postToParent({ type: 'PREVIEW_OK' });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    postToParent({ type: 'PREVIEW_ERROR', message: msg });
    getRoot().render(
      <div className="p-6 bg-red-950/30 border border-red-500/30 rounded-xl m-4 text-red-200 font-mono text-xs space-y-2">
        <div className="font-semibold text-red-300">Compile / Execution Error</div>
        <pre className="whitespace-pre-wrap">{msg}</pre>
      </div>
    );
  }
}

(['log', 'warn', 'error'] as const).forEach((level) => {
  const original = console[level];
  console[level] = (...args: unknown[]) => {
    original.apply(console, args);
    try {
      const formatted = args
        .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
        .join(' ');
      postToParent({ type: 'PREVIEW_CONSOLE', level, message: formatted });
    } catch {
      // ignore serialization failure
    }
  };
});

window.addEventListener('error', (event) => {
  postToParent({ type: 'PREVIEW_ERROR', message: event.message || 'Uncaught runtime error' });
});

// Prevent unhandled native form submissions from reloading /preview.html and wiping the app
document.addEventListener('submit', (event) => {
  if (!event.defaultPrevented) {
    event.preventDefault();
  }
});

window.addEventListener('message', (event) => {
  if (event.source !== window.parent) return;
  const data = event.data;
  if (!data || data.type !== 'RENDER_ARTIFACT') return;
  const { artifactType, content, workspaceFiles } = data as {
    artifactType: string;
    content: string;
    workspaceFiles?: Record<string, string>;
  };

  if (artifactType === 'react') {
    compileAndRenderReact(content, workspaceFiles);
  }
});

postToParent({ type: 'PREVIEW_READY' });
