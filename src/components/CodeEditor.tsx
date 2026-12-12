import React, { useEffect, useRef } from 'react';
import { EditorView, basicSetup } from 'codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { syntaxHighlighting } from '@codemirror/language';
import { oneDarkHighlightStyle } from '@codemirror/theme-one-dark';

const obsidianDarkTheme = EditorView.theme(
  {
    '&': {
      color: '#E4E4E7',
      backgroundColor: '#0E0E11',
    },
    '.cm-scroller': {
      backgroundColor: '#0E0E11',
    },
    '.cm-content': {
      caretColor: '#F4F4F5',
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: '#F4F4F5',
    },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
      {
        backgroundColor: 'rgba(255, 255, 255, 0.14)',
      },
    '.cm-panels': {
      backgroundColor: '#141418',
      color: '#E4E4E7',
    },
    '.cm-panels.cm-panels-top': {
      borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
    },
    '.cm-panels.cm-panels-bottom': {
      borderTop: '1px solid rgba(255, 255, 255, 0.08)',
    },
    '.cm-searchMatch': {
      backgroundColor: 'rgba(255, 255, 255, 0.12)',
      outline: '1px solid rgba(255, 255, 255, 0.25)',
    },
    '.cm-searchMatch.cm-searchMatch-selected': {
      backgroundColor: 'rgba(255, 255, 255, 0.24)',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(255, 255, 255, 0.03)',
    },
    '.cm-selectionMatch': {
      backgroundColor: 'rgba(255, 255, 255, 0.09)',
    },
    '&.cm-focused .cm-matchingBracket, &.cm-focused .cm-nonmatchingBracket': {
      backgroundColor: 'rgba(255, 255, 255, 0.14)',
    },
    '.cm-gutters': {
      backgroundColor: '#0E0E11',
      color: '#52525B',
      border: 'none',
      borderRight: '1px solid rgba(255, 255, 255, 0.06)',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(255, 255, 255, 0.04)',
      color: '#A1A1AA',
    },
    '.cm-foldPlaceholder': {
      backgroundColor: '#18181B',
      border: '1px solid rgba(255, 255, 255, 0.1)',
      color: '#A1A1AA',
    },
    '.cm-tooltip': {
      border: '1px solid rgba(255, 255, 255, 0.1)',
      backgroundColor: '#18181B',
      color: '#E4E4E7',
    },
    '.cm-tooltip .cm-tooltip-arrow:before': {
      borderTopColor: 'transparent',
      borderBottomColor: 'transparent',
    },
    '.cm-tooltip .cm-tooltip-arrow:after': {
      borderTopColor: '#18181B',
      borderBottomColor: '#18181B',
    },
    '.cm-tooltip-autocomplete': {
      '& > ul > li[aria-selected]': {
        backgroundColor: '#27272A',
        color: '#FAFAFA',
      },
    },
  },
  { dark: true }
);

export interface CodeEditorSelection {
  from: number;
  to: number;
  startLine: number;
  endLine: number;
  text: string;
}

interface CodeEditorProps {
  value: string;
  language?: string;
  filePath?: string;
  theme?: 'dark' | 'light';
  readOnly?: boolean;
  onChange?: (nextValue: string) => void;
  onSelectionChange?: (selection: CodeEditorSelection | null) => void;
  onQuickEditShortcut?: () => void;
  ariaLabel?: string;
}

function getLanguageExtension(language?: string, filePath?: string) {
  const hint = (language || filePath?.split('.').pop() || '').toLowerCase();
  if (hint === 'ts' || hint === 'typescript') {
    return javascript({ typescript: true, jsx: false });
  }
  if (hint === 'tsx') {
    return javascript({ typescript: true, jsx: true });
  }
  if (hint === 'jsx') {
    return javascript({ typescript: false, jsx: true });
  }
  if (hint === 'js' || hint === 'javascript' || hint === 'mjs') {
    return javascript({ typescript: false, jsx: true });
  }
  if (hint === 'py' || hint === 'py3' || hint === 'python' || hint === 'python3' || hint === 'pyw' || hint === 'pyi') {
    return python();
  }
  if (hint === 'html' || hint === 'htm' || hint === 'svg' || hint === 'xml') {
    return html();
  }
  if (hint === 'css' || hint === 'scss') {
    return css();
  }
  if (hint === 'json') {
    return json();
  }
  if (hint === 'md' || hint === 'markdown') {
    return markdown();
  }
  return javascript({ typescript: true, jsx: true });
}

export const CodeEditor: React.FC<CodeEditorProps> = ({
  value,
  language,
  filePath,
  theme = 'dark',
  readOnly = false,
  onChange,
  onSelectionChange,
  onQuickEditShortcut,
  ariaLabel,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const onQuickEditShortcutRef = useRef(onQuickEditShortcut);
  onQuickEditShortcutRef.current = onQuickEditShortcut;

  const latestValueRef = useRef(value);
  latestValueRef.current = value;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const extensions = [
      basicSetup,
      getLanguageExtension(language, filePath),
      EditorView.lineWrapping,
      EditorView.editable.of(!readOnly),
      EditorView.theme({
        '&': {
          height: '100%',
          fontSize: '12.5px',
          fontFamily:
            'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
        },
        '.cm-scroller': {
          overflow: 'auto',
          lineHeight: '1.6',
          paddingTop: '8px',
          paddingBottom: '12px',
        },
        '.cm-content': {
          minHeight: '100%',
        },
        '&.cm-focused': {
          outline: 'none',
        },
      }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && onChangeRef.current) {
          onChangeRef.current(update.state.doc.toString());
        }
        if ((update.selectionSet || update.docChanged) && onSelectionChangeRef.current) {
          const range = update.state.selection.main;
          if (range.empty) {
            onSelectionChangeRef.current(null);
          } else {
            const text = update.state.doc.sliceString(range.from, range.to);
            if (text.trim().length < 2) {
              onSelectionChangeRef.current(null);
            } else {
              const startLine = update.state.doc.lineAt(range.from).number;
              const endOffset = range.to > range.from ? range.to - 1 : range.to;
              const endLine = update.state.doc.lineAt(endOffset).number;
              onSelectionChangeRef.current({
                from: range.from,
                to: range.to,
                startLine,
                endLine,
                text,
              });
            }
          }
        }
      }),
      EditorView.domEventHandlers({
        keydown: (event, view) => {
          if (
            (event.metaKey || event.ctrlKey) &&
            event.key.toLowerCase() === 'k' &&
            !view.state.selection.main.empty &&
            onQuickEditShortcutRef.current
          ) {
            event.preventDefault();
            event.stopPropagation();
            onQuickEditShortcutRef.current();
            return true;
          }
          return false;
        },
      }),
    ];

    if (theme === 'dark') {
      extensions.push(obsidianDarkTheme, syntaxHighlighting(oneDarkHighlightStyle));
    }

    const view = new EditorView({
      doc: latestValueRef.current,
      extensions,
      parent: host,
    });

    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [language, filePath, theme, readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  return (
    <div
      ref={hostRef}
      aria-label={ariaLabel}
      className="h-full w-full overflow-hidden bg-white dark:bg-[#0E0E11]"
    />
  );
};
