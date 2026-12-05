import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as LucideIcons from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { transform } from 'sucrase';
import { install, defineConfig } from '@twind/core';
import presetTailwind from '@twind/preset-tailwind';

// Install runtime Tailwind CSS compiler with Tailwind v3.3+/v4 950 shades & 16-col grid
install(
  defineConfig({
    presets: [presetTailwind()],
    darkMode: 'class',
    ignorelist: [/^lucide/, /^animate-/],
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
  'motion/react': { motion, AnimatePresence },
  'framer-motion': { motion, AnimatePresence },
};

function customRequire(specifier: string): unknown {
  if (specifier in moduleRegistry) {
    return moduleRegistry[specifier];
  }
  throw new Error(`Unsupported import in sandbox: "${specifier}"`);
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

function compileAndRenderReact(code: string) {
  try {
    const transformed = transform(code, {
      transforms: ['typescript', 'jsx', 'imports'],
    });

    const exportsObj: Record<string, unknown> = {};
    const moduleObj = { exports: exportsObj };

    const fn = new Function(
      'require',
      'module',
      'exports',
      'React',
      `${transformed.code}\nreturn module.exports.default || exports.default || (typeof App !== 'undefined' ? App : null);`
    );

    const Component = fn(customRequire, moduleObj, exportsObj, React);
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

window.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'RENDER_ARTIFACT') return;
  const { artifactType, content } = data as { artifactType: string; content: string };

  if (artifactType === 'react') {
    compileAndRenderReact(content);
  }
});

postToParent({ type: 'PREVIEW_READY' });
