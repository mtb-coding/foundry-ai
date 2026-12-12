/**
 * Lightweight, zero-dependency, XSS-safe syntax highlighter for chat code fences.
 * Produces line-aligned token arrays so code blocks highlight identically with
 * line numbers ON or OFF and word wrap ON or OFF.
 */

export type SyntaxTokenKind =
  | 'plain'
  | 'keyword'
  | 'string'
  | 'number'
  | 'comment'
  | 'type'
  | 'function'
  | 'property'
  | 'operator'
  | 'tag'
  | 'attr'
  | 'regex'
  | 'diff_add'
  | 'diff_del'
  | 'diff_hunk';

export interface SyntaxToken {
  kind: SyntaxTokenKind;
  text: string;
}

export type HighlightLanguage =
  | 'js'
  | 'python'
  | 'json'
  | 'bash'
  | 'html'
  | 'css'
  | 'sql'
  | 'rust'
  | 'go'
  | 'clike'
  | 'yaml'
  | 'diff'
  | 'plain';

export function normalizeHighlightLanguage(raw?: string): HighlightLanguage {
  const clean = (raw || '').trim().toLowerCase();
  if (!clean) return 'plain';
  if (['js', 'jsx', 'ts', 'tsx', 'javascript', 'typescript', 'mjs', 'cjs'].includes(clean)) {
    return 'js';
  }
  if (['py', 'python', 'pyi'].includes(clean)) return 'python';
  if (['json', 'jsonc', 'json5'].includes(clean)) return 'json';
  if (['sh', 'bash', 'zsh', 'shell', 'fish', 'console'].includes(clean)) return 'bash';
  if (['html', 'htm', 'xml', 'svg', 'xhtml'].includes(clean)) return 'html';
  if (['css', 'scss', 'sass', 'less'].includes(clean)) return 'css';
  if (['sql', 'postgres', 'postgresql', 'sqlite', 'mysql'].includes(clean)) return 'sql';
  if (['rs', 'rust'].includes(clean)) return 'rust';
  if (['go', 'golang'].includes(clean)) return 'go';
  if (['c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'java', 'cs', 'csharp', 'kt', 'kotlin', 'swift'].includes(clean)) {
    return 'clike';
  }
  if (['yaml', 'yml', 'toml'].includes(clean)) return 'yaml';
  if (['diff', 'patch'].includes(clean)) return 'diff';
  return 'plain';
}

const JS_KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'debugger', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends',
  'false', 'finally', 'for', 'from', 'function', 'if', 'implements', 'import',
  'in', 'instanceof', 'interface', 'let', 'new', 'null', 'of', 'private',
  'protected', 'public', 'readonly', 'return', 'static', 'super', 'switch',
  'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void',
  'while', 'with', 'yield', 'satisfies', 'keyof', 'infer', 'declare', 'namespace',
]);

const PYTHON_KEYWORDS = new Set([
  'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def',
  'del', 'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global',
  'if', 'import', 'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass',
  'raise', 'return', 'True', 'try', 'while', 'with', 'yield', 'match', 'case',
]);

const RUST_KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else',
  'enum', 'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop',
  'match', 'mod', 'move', 'mut', 'pub', 'ref', 'return', 'self', 'Self', 'static',
  'struct', 'super', 'trait', 'true', 'type', 'unsafe', 'use', 'where', 'while',
]);

const GO_KEYWORDS = new Set([
  'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else',
  'fallthrough', 'false', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface',
  'iota', 'map', 'nil', 'package', 'range', 'return', 'select', 'struct', 'switch',
  'true', 'type', 'var',
]);

const CLIKE_KEYWORDS = new Set([
  'abstract', 'auto', 'bool', 'break', 'case', 'catch', 'char', 'class', 'const',
  'constexpr', 'continue', 'default', 'delete', 'do', 'double', 'else', 'enum',
  'explicit', 'extern', 'false', 'final', 'float', 'for', 'if', 'implements',
  'import', 'in', 'inline', 'int', 'interface', 'long', 'namespace', 'new', 'null',
  'nullptr', 'override', 'package', 'private', 'protected', 'public', 'return',
  'short', 'signed', 'sizeof', 'static', 'struct', 'super', 'switch', 'template',
  'this', 'throw', 'true', 'try', 'typedef', 'typename', 'unsigned', 'using',
  'var', 'virtual', 'void', 'volatile', 'while',
]);

const BASH_KEYWORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until',
  'case', 'esac', 'function', 'return', 'local', 'export', 'unset', 'readonly',
  'set', 'trap', 'exit', 'true', 'false', 'sudo', 'cd', 'echo', 'printf',
]);

const SQL_KEYWORDS = new Set([
  'select', 'from', 'where', 'insert', 'into', 'values', 'update', 'set', 'delete',
  'create', 'table', 'alter', 'drop', 'index', 'view', 'join', 'inner', 'left',
  'right', 'outer', 'full', 'on', 'group', 'by', 'order', 'asc', 'desc', 'limit',
  'offset', 'having', 'as', 'and', 'or', 'not', 'null', 'is', 'in', 'exists',
  'between', 'like', 'distinct', 'union', 'all', 'case', 'when', 'then', 'else',
  'end', 'primary', 'key', 'foreign', 'references', 'unique', 'default', 'begin',
  'commit', 'rollback', 'returning', 'with', 'conflict', 'do', 'nothing',
]);

function getKeywordsForLang(lang: HighlightLanguage): ReadonlySet<string> | null {
  switch (lang) {
    case 'js':
      return JS_KEYWORDS;
    case 'python':
      return PYTHON_KEYWORDS;
    case 'rust':
      return RUST_KEYWORDS;
    case 'go':
      return GO_KEYWORDS;
    case 'clike':
      return CLIKE_KEYWORDS;
    case 'bash':
      return BASH_KEYWORDS;
    case 'sql':
      return SQL_KEYWORDS;
    default:
      return null;
  }
}

interface TokenizerState {
  inBlockComment: boolean;
  inHtmlComment: boolean;
  inTemplateString: boolean;
  inTripleQuote: '"""' | "'''" | null;
  inJsxOpenTag: boolean;
  jsxBraceDepth: number;
}

const REGEX_PREV_KEYWORDS = new Set([
  'return', 'case', 'throw', 'typeof', 'void', 'in', 'of', 'yield', 'await',
  'delete', 'else', 'do', 'new', 'export', 'default',
]);

function canStartJsRegex(prev: { kind: SyntaxTokenKind; text: string } | null): boolean {
  if (!prev) return true;
  if (prev.kind === 'keyword') return REGEX_PREV_KEYWORDS.has(prev.text);
  if (prev.kind === 'plain' || prev.kind === 'operator') {
    const trimmed = prev.text.trimEnd();
    if (!trimmed) return true;
    if (trimmed.endsWith('++') || trimmed.endsWith('--')) return false;
    const lastCh = trimmed[trimmed.length - 1];
    return '=(,:;[!&|?{}+-*%^~<>'.includes(lastCh);
  }
  return false;
}

function canStartJsxTag(prev: { kind: SyntaxTokenKind; text: string } | null): boolean {
  if (!prev) return true;
  if (prev.kind === 'tag') return true;
  if (prev.kind === 'keyword') return REGEX_PREV_KEYWORDS.has(prev.text);
  if (prev.kind === 'plain' || prev.kind === 'operator') {
    const trimmed = prev.text.trimEnd();
    if (!trimmed) return true;
    const lastCh = trimmed[trimmed.length - 1];
    return '=(,:;[!&|?{}>'.includes(lastCh);
  }
  return false;
}

function pushToken(tokens: SyntaxToken[], kind: SyntaxTokenKind, text: string): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
  } else {
    tokens.push({ kind, text });
  }
}

function tokenizeDiffLine(line: string): SyntaxToken[] {
  if (line.startsWith('@@')) return [{ kind: 'diff_hunk', text: line }];
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')) {
    return [{ kind: 'keyword', text: line }];
  }
  if (line.startsWith('+')) return [{ kind: 'diff_add', text: line }];
  if (line.startsWith('-')) return [{ kind: 'diff_del', text: line }];
  return [{ kind: 'plain', text: line }];
}

function tokenizeJsonLine(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let i = 0;
  while (i < line.length) {
    const rest = line.slice(i);
    if (rest.startsWith('//')) {
      pushToken(tokens, 'comment', rest);
      break;
    }
    if (line[i] === '"') {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === '"') {
          j += 1;
          break;
        }
        j += 1;
      }
      const str = line.slice(i, j);
      const after = line.slice(j).trimStart();
      pushToken(tokens, after.startsWith(':') ? 'property' : 'string', str);
      i = j;
      continue;
    }
    const numMatch = rest.match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (numMatch && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))) {
      pushToken(tokens, 'number', numMatch[0]);
      i += numMatch[0].length;
      continue;
    }
    const litMatch = rest.match(/^(?:true|false|null)\b/);
    if (litMatch) {
      pushToken(tokens, 'keyword', litMatch[0]);
      i += litMatch[0].length;
      continue;
    }
    pushToken(tokens, 'plain', line[i]);
    i += 1;
  }
  return tokens;
}

function tokenizeHtmlLine(line: string, state: TokenizerState): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let i = 0;
  while (i < line.length) {
    if (state.inHtmlComment) {
      const end = line.indexOf('-->', i);
      if (end === -1) {
        pushToken(tokens, 'comment', line.slice(i));
        break;
      }
      pushToken(tokens, 'comment', line.slice(i, end + 3));
      state.inHtmlComment = false;
      i = end + 3;
      continue;
    }
    if (line.startsWith('<!--', i)) {
      state.inHtmlComment = true;
      continue;
    }
    if (line[i] === '<') {
      const tagMatch = line.slice(i).match(/^<\/?[A-Za-z][\w:-]*/);
      if (tagMatch) {
        pushToken(tokens, 'tag', tagMatch[0]);
        i += tagMatch[0].length;
        // Tokenize attributes inside the tag until '>'
        while (i < line.length && line[i] !== '>') {
          const rem = line.slice(i);
          if (rem.startsWith('/>')) {
            pushToken(tokens, 'tag', '/>');
            i += 2;
            break;
          }
          const ws = rem.match(/^\s+/);
          if (ws) {
            pushToken(tokens, 'plain', ws[0]);
            i += ws[0].length;
            continue;
          }
          const str = rem.match(/^(?:"[^"]*"|'[^']*')/);
          if (str) {
            pushToken(tokens, 'string', str[0]);
            i += str[0].length;
            continue;
          }
          const attr = rem.match(/^[A-Za-z_:][\w:.-]*/);
          if (attr) {
            pushToken(tokens, 'attr', attr[0]);
            i += attr[0].length;
            continue;
          }
          pushToken(tokens, 'plain', line[i]);
          i += 1;
        }
        if (i < line.length && line[i] === '>') {
          pushToken(tokens, 'tag', '>');
          i += 1;
        }
        continue;
      }
    }
    pushToken(tokens, 'plain', line[i]);
    i += 1;
  }
  return tokens;
}

function tokenizeYamlLine(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#')) {
    return [{ kind: 'comment', text: line }];
  }
  const keyMatch = line.match(/^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+)(\s*:)(.*)$/);
  if (keyMatch) {
    pushToken(tokens, 'plain', keyMatch[1]);
    pushToken(tokens, 'property', keyMatch[2]);
    pushToken(tokens, 'operator', keyMatch[3]);
    const rest = keyMatch[4];
    if (rest) {
      const commentIdx = rest.indexOf(' #');
      const valPart = commentIdx >= 0 ? rest.slice(0, commentIdx) : rest;
      const commentPart = commentIdx >= 0 ? rest.slice(commentIdx) : '';
      const valTrim = valPart.trim();
      if (/^(?:true|false|null|~)$/i.test(valTrim)) {
        pushToken(tokens, 'keyword', valPart);
      } else if (/^-?\d+(?:\.\d+)?$/.test(valTrim)) {
        pushToken(tokens, 'number', valPart);
      } else if (/^["'].*["']$/.test(valTrim)) {
        pushToken(tokens, 'string', valPart);
      } else {
        pushToken(tokens, 'plain', valPart);
      }
      if (commentPart) pushToken(tokens, 'comment', commentPart);
    }
    return tokens;
  }
  return [{ kind: 'plain', text: line }];
}

function tokenizeCodeGenericLine(
  line: string,
  lang: HighlightLanguage,
  state: TokenizerState
): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  const keywords = getKeywordsForLang(lang);
  const supportsHashComment = lang === 'python' || lang === 'bash';
  const supportsSlashComment =
    lang === 'js' || lang === 'rust' || lang === 'go' || lang === 'clike' || lang === 'css';
  const supportsDashComment = lang === 'sql';
  const supportsBacktickString = lang === 'js' || lang === 'go' || lang === 'bash';
  const caseInsensitiveKw = lang === 'sql';

  let lastSig: { kind: SyntaxTokenKind; text: string } | null = null;
  const emit = (kind: SyntaxTokenKind, text: string) => {
    pushToken(tokens, kind, text);
    if (kind !== 'comment' && text.trim()) {
      lastSig = { kind, text };
    }
  };

  let i = 0;
  while (i < line.length) {
    // 1. Continuation of multiline block comment
    if (state.inBlockComment) {
      const end = line.indexOf('*/', i);
      if (end === -1) {
        emit('comment', line.slice(i));
        break;
      }
      emit('comment', line.slice(i, end + 2));
      state.inBlockComment = false;
      i = end + 2;
      continue;
    }

    // 2. Continuation of Python triple-quoted string
    if (state.inTripleQuote) {
      const delim = state.inTripleQuote;
      const end = line.indexOf(delim, i);
      if (end === -1) {
        emit('string', line.slice(i));
        break;
      }
      emit('string', line.slice(i, end + 3));
      state.inTripleQuote = null;
      i = end + 3;
      continue;
    }

    // 3. Continuation of multiline template string
    if (state.inTemplateString) {
      let j = i;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === '`') {
          j += 1;
          state.inTemplateString = false;
          break;
        }
        j += 1;
      }
      emit('string', line.slice(i, j));
      i = j;
      continue;
    }

    const ch = line[i];
    const next = line[i + 1];

    // 4. Inside a JSX/TSX opening tag header (outside `{...}` attribute expressions)
    if (lang === 'js' && state.inJsxOpenTag && state.jsxBraceDepth === 0) {
      if (ch === '/' && next === '>') {
        emit('tag', '/>');
        state.inJsxOpenTag = false;
        i += 2;
        continue;
      }
      if (ch === '>') {
        emit('tag', '>');
        state.inJsxOpenTag = false;
        i += 1;
        continue;
      }
      if (ch === '{') {
        state.jsxBraceDepth = 1;
        emit('plain', '{');
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        let j = i + 1;
        while (j < line.length) {
          if (line[j] === '\\') {
            j += 2;
            continue;
          }
          if (line[j] === ch) {
            j += 1;
            break;
          }
          j += 1;
        }
        emit('string', line.slice(i, j));
        i = j;
        continue;
      }
      const attrMatch = line.slice(i).match(/^[A-Za-z_:][\w:.-]*/);
      if (attrMatch) {
        emit('attr', attrMatch[0]);
        i += attrMatch[0].length;
        continue;
      }
      emit('plain', ch);
      i += 1;
      continue;
    }

    // Comments
    if (supportsSlashComment && ch === '/' && next === '/') {
      emit('comment', line.slice(i));
      break;
    }
    if (supportsSlashComment && ch === '/' && next === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end === -1) {
        emit('comment', line.slice(i));
        state.inBlockComment = true;
        break;
      }
      emit('comment', line.slice(i, end + 2));
      i = end + 2;
      continue;
    }
    if (supportsHashComment && ch === '#') {
      emit('comment', line.slice(i));
      break;
    }
    if (supportsDashComment && ch === '-' && next === '-') {
      emit('comment', line.slice(i));
      break;
    }

    // JS/TS regex literals (/pattern/flags) — strictly guarded so division `a / b / c` never triggers
    if (lang === 'js' && ch === '/' && next !== '/' && next !== '*' && canStartJsRegex(lastSig)) {
      let j = i + 1;
      let inCharClass = false;
      let closed = false;
      while (j < line.length) {
        const c = line[j];
        if (c === '\\') {
          j += 2;
          continue;
        }
        if (c === '[') {
          inCharClass = true;
        } else if (c === ']') {
          inCharClass = false;
        } else if (c === '/' && !inCharClass) {
          j += 1;
          closed = true;
          break;
        }
        j += 1;
      }
      if (closed && j > i + 2) {
        const flagMatch = line.slice(j).match(/^[dgimsuvy]*/);
        const flagLen = flagMatch ? flagMatch[0].length : 0;
        emit('regex', line.slice(i, j + flagLen));
        i = j + flagLen;
        continue;
      }
    }

    // JSX/TSX tags (closing `</Tag>`, fragments `<>`/`</>`, and opening `<Tag ...>`)
    if (lang === 'js' && ch === '<') {
      const closeTag = line.slice(i).match(/^<\/(?:[A-Za-z][\w.-]*)?\s*>/);
      if (closeTag) {
        emit('tag', closeTag[0]);
        i += closeTag[0].length;
        continue;
      }
      if (canStartJsxTag(lastSig)) {
        if (next === '>') {
          emit('tag', '<>');
          i += 2;
          continue;
        }
        const openTag = line.slice(i).match(/^<([A-Za-z][\w.-]*)(?=[\s/>]|$)/);
        if (openTag) {
          emit('tag', openTag[0]);
          state.inJsxOpenTag = true;
          state.jsxBraceDepth = 0;
          i += openTag[0].length;
          continue;
        }
      }
    }

    // Track brace nesting inside JSX `{...}` attribute expressions
    if (lang === 'js' && state.inJsxOpenTag && state.jsxBraceDepth > 0) {
      if (ch === '{') {
        state.jsxBraceDepth += 1;
        emit('plain', '{');
        i += 1;
        continue;
      }
      if (ch === '}') {
        state.jsxBraceDepth -= 1;
        emit('plain', '}');
        i += 1;
        continue;
      }
    }

    // Python triple quotes
    if (lang === 'python' && (line.startsWith('"""', i) || line.startsWith("'''", i))) {
      const delim = line.slice(i, i + 3) as '"""' | "'''";
      const end = line.indexOf(delim, i + 3);
      if (end === -1) {
        emit('string', line.slice(i));
        state.inTripleQuote = delim;
        break;
      }
      emit('string', line.slice(i, end + 3));
      i = end + 3;
      continue;
    }

    // Strings ('...', "...", `...`)
    if (ch === '"' || ch === "'" || (supportsBacktickString && ch === '`')) {
      const quote = ch;
      let j = i + 1;
      let closed = false;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j += 1;
          closed = true;
          break;
        }
        j += 1;
      }
      emit('string', line.slice(i, j));
      if (!closed && quote === '`') {
        state.inTemplateString = true;
      }
      i = j;
      continue;
    }

    // CSS property / hex colors
    if (lang === 'css') {
      const hex = line.slice(i).match(/^#[0-9a-fA-F]{3,8}\b/);
      if (hex) {
        emit('number', hex[0]);
        i += hex[0].length;
        continue;
      }
      const atRule = line.slice(i).match(/^@[a-zA-Z-]+/);
      if (atRule) {
        emit('keyword', atRule[0]);
        i += atRule[0].length;
        continue;
      }
      const propMatch = line.slice(i).match(/^([a-zA-Z-]+)(?=\s*:)/);
      if (propMatch && (i === 0 || /[\s{;]/.test(line[i - 1]))) {
        emit('property', propMatch[1]);
        i += propMatch[1].length;
        continue;
      }
    }

    // Bash variables ($FOO / ${FOO})
    if (lang === 'bash' && ch === '$') {
      const varMatch = line.slice(i).match(/^\$(?:\{[^}]+\}|[A-Za-z_]\w*|[0-9@#?$!*])/);
      if (varMatch) {
        emit('property', varMatch[0]);
        i += varMatch[0].length;
        continue;
      }
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))) {
      const numMatch = line
        .slice(i)
        .match(/^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)(?:px|rem|em|%|vh|vw|ms|s|n)?/);
      if (numMatch) {
        emit('number', numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    // Identifiers, keywords, types, function calls
    if (/[A-Za-z_$]/.test(ch)) {
      const idMatch = line.slice(i).match(/^[A-Za-z_$][A-Za-z0-9_$]*/);
      if (idMatch) {
        const word = idMatch[0];
        const lookup = caseInsensitiveKw ? word.toLowerCase() : word;
        const afterWord = line.slice(i + word.length);
        if (keywords?.has(lookup)) {
          emit('keyword', word);
        } else if (/^\s*\(/.test(afterWord)) {
          emit('function', word);
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && /[a-z]/.test(word)) {
          emit('type', word);
        } else {
          emit('plain', word);
        }
        i += word.length;
        continue;
      }
    }

    emit('plain', ch);
    i += 1;
  }

  return tokens;
}

/**
 * Highlights a full code block into an array of per-line token arrays while
 * preserving multiline comment/string state across lines.
 */
export function highlightCodeLines(code: string, rawLanguage?: string): SyntaxToken[][] {
  const lang = normalizeHighlightLanguage(rawLanguage);
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  if (lang === 'plain') {
    return lines.map((line) => (line ? [{ kind: 'plain', text: line }] : []));
  }

  const state: TokenizerState = {
    inBlockComment: false,
    inHtmlComment: false,
    inTemplateString: false,
    inTripleQuote: null,
    inJsxOpenTag: false,
    jsxBraceDepth: 0,
  };

  return lines.map((line) => {
    if (!line) return [];
    if (lang === 'diff') return tokenizeDiffLine(line);
    if (lang === 'json') return tokenizeJsonLine(line);
    if (lang === 'html') return tokenizeHtmlLine(line, state);
    if (lang === 'yaml') return tokenizeYamlLine(line);
    return tokenizeCodeGenericLine(line, lang, state);
  });
}

/**
 * Tailwind color classes for each syntax token kind, balanced for high contrast
 * in both light and dark modes.
 */
export const SYNTAX_TOKEN_CLASS: Record<SyntaxTokenKind, string> = {
  plain: '',
  keyword: 'text-violet-600 dark:text-violet-400',
  string: 'text-emerald-700 dark:text-emerald-400',
  number: 'text-amber-700 dark:text-amber-300',
  comment: 'text-zinc-400 dark:text-zinc-500 italic',
  type: 'text-sky-700 dark:text-sky-300',
  function: 'text-blue-600 dark:text-blue-400',
  property: 'text-cyan-700 dark:text-cyan-300',
  operator: 'text-zinc-500 dark:text-zinc-400',
  tag: 'text-rose-600 dark:text-rose-400',
  attr: 'text-amber-700 dark:text-amber-300',
  regex: 'text-orange-600 dark:text-orange-300',
  diff_add: 'text-emerald-700 dark:text-emerald-400',
  diff_del: 'text-red-600 dark:text-red-400',
  diff_hunk: 'text-blue-600 dark:text-blue-400',
};
