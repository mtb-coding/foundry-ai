/**
 * Tolerant JSON repair for tool-call payloads emitted by small local models.
 *
 * Strictly preserves valid JSON via the fast path and only repairs common, unambiguous
 * formatting errors when standard `JSON.parse` fails:
 * - Markdown code fence wrappers (```json ... ```)
 * - Unescaped literal newlines, tabs, or invalid backslash escapes (e.g., `\d`, `\s`, `\frac`)
 *   inside JSON string values
 * - Trailing commas before `}` or `]`
 * - Python boolean/null literals (`True`, `False`, `None`) outside strings
 * - Single-quoted JSON objects/keys (`{'name': 'run_python', ...}`)
 * - Double-encoded stringified `arguments` objects
 */

export type TolerantJsonParseResult =
  | { ok: true; value: unknown; repaired: boolean }
  | { ok: false; error: string };

export type ToolArgumentsCoercionResult =
  | { ok: true; arguments: Record<string, unknown>; repaired: boolean }
  | { ok: false; error: string };

function isHexDigit(ch: string | undefined): boolean {
  return Boolean(ch && /^[0-9a-fA-F]$/.test(ch));
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/^```(?:json|javascript|js|python|py)?\s*\n?([\s\S]*?)\n?```$/i);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

/**
 * Extracts the outermost balanced `{ ... }` substring while respecting quoted strings and escapes.
 */
function extractBalancedObject(raw: string): string | null {
  const start = raw.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString: '"' | "'" | null = null;
  let escaped = false;

  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === inString) {
        inString = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return raw.slice(start, i + 1);
      }
    }
  }
  return null;
}

/**
 * Repairs unescaped control characters (`\n`, `\r`, `\t`) and invalid backslash escapes
 * (such as Python regex `\d` or LaTeX `\theta`) inside double-quoted JSON strings.
 */
function repairDoubleQuotedStrings(input: string): string {
  let out = '';
  let inString = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (!inString) {
      if (ch === '"') {
        inString = true;
      }
      out += ch;
      continue;
    }

    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }

    if (ch === '\\') {
      const next = input[i + 1];
      if (next === undefined) {
        out += '\\\\';
        continue;
      }
      if (
        next === '"' ||
        next === '\\' ||
        next === '/' ||
        next === 'b' ||
        next === 'f' ||
        next === 'n' ||
        next === 'r' ||
        next === 't'
      ) {
        out += '\\' + next;
        i += 1;
        continue;
      }
      if (
        next === 'u' &&
        isHexDigit(input[i + 2]) &&
        isHexDigit(input[i + 3]) &&
        isHexDigit(input[i + 4]) &&
        isHexDigit(input[i + 5])
      ) {
        out += input.slice(i, i + 6);
        i += 5;
        continue;
      }
      // Invalid escape (e.g., \d, \s, \., \frac): double the backslash so it becomes literal.
      out += '\\\\';
      continue;
    }

    if (ch === '\n') {
      out += '\\n';
      continue;
    }
    if (ch === '\r') {
      out += '\\r';
      continue;
    }
    if (ch === '\t') {
      out += '\\t';
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code < 0x20) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
      continue;
    }

    out += ch;
  }

  return out;
}

/**
 * Removes trailing commas before `}` or `]` and replaces Python `True`/`False`/`None`
 * literals when outside of JSON strings.
 */
function repairStructuralTokens(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ',') {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j])) j += 1;
      if (input[j] === '}' || input[j] === ']') {
        // Drop trailing comma
        continue;
      }
      out += ch;
      continue;
    }

    // Replace standalone Python literals True / False / None outside strings
    if (
      (ch === 'T' || ch === 'F' || ch === 'N') &&
      (i === 0 || !/[A-Za-z0-9_$]/.test(input[i - 1]))
    ) {
      if (input.startsWith('True', i) && !/[A-Za-z0-9_$]/.test(input[i + 4] || '')) {
        out += 'true';
        i += 3;
        continue;
      }
      if (input.startsWith('False', i) && !/[A-Za-z0-9_$]/.test(input[i + 5] || '')) {
        out += 'false';
        i += 4;
        continue;
      }
      if (input.startsWith('None', i) && !/[A-Za-z0-9_$]/.test(input[i + 4] || '')) {
        out += 'null';
        i += 3;
        continue;
      }
    }

    out += ch;
  }

  return out;
}

/**
 * Converts single-quoted JSON strings (`'key': 'val'`) into double-quoted JSON strings,
 * preserving existing double-quoted strings.
 */
function convertSingleQuotedStrings(input: string): string {
  let out = '';
  let inDouble = false;
  let inSingle = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (inDouble) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }

    if (inSingle) {
      if (escaped) {
        escaped = false;
        if (ch === "'") {
          out += "'";
        } else {
          out += '\\' + ch;
        }
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === "'") {
        inSingle = false;
        out += '"';
        continue;
      }
      if (ch === '"') {
        out += '\\"';
        continue;
      }
      out += ch;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      out += ch;
    } else if (ch === "'") {
      inSingle = true;
      out += '"';
    } else {
      out += ch;
    }
  }

  return out;
}

function tryJsonParse(candidate: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(candidate) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Malformed JSON',
    };
  }
}

export function parseToolJsonTolerantly(raw: string): TolerantJsonParseResult {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Empty JSON payload' };
  }

  // Fast path: already valid JSON
  const direct = tryJsonParse(trimmed);
  if (direct.ok) {
    return { ok: true, value: direct.value, repaired: false };
  }

  const baseCandidates: string[] = [];
  const unfenced = stripCodeFences(trimmed);
  baseCandidates.push(unfenced);
  const extracted = extractBalancedObject(unfenced);
  if (extracted && extracted !== unfenced) {
    baseCandidates.push(extracted);
  }

  for (const candidate of baseCandidates) {
    // Pass 1: fence/wrapper strip only
    if (candidate !== trimmed) {
      const p1 = tryJsonParse(candidate);
      if (p1.ok) return { ok: true, value: p1.value, repaired: true };
    }

    // Pass 2: string control chars + invalid escapes + trailing commas + Python literals
    const repaired = repairStructuralTokens(repairDoubleQuotedStrings(candidate));
    const p2 = tryJsonParse(repaired);
    if (p2.ok) return { ok: true, value: p2.value, repaired: true };

    // Pass 3: single-quoted keys/strings -> double-quoted + string/structural repair
    if (candidate.includes("'")) {
      const singleFixed = repairStructuralTokens(
        repairDoubleQuotedStrings(convertSingleQuotedStrings(candidate))
      );
      const p3 = tryJsonParse(singleFixed);
      if (p3.ok) return { ok: true, value: p3.value, repaired: true };
    }
  }

  return { ok: false, error: direct.error };
}

/**
 * Normalizes a tool's `arguments` field into a plain object, tolerantly repairing
 * stringified or slightly malformed JSON emitted by smaller models.
 */
export function coerceToolArguments(rawArgs: unknown): ToolArgumentsCoercionResult {
  if (rawArgs === undefined || rawArgs === null) {
    return { ok: true, arguments: {}, repaired: false };
  }
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (!trimmed) {
      return { ok: true, arguments: {}, repaired: false };
    }
    const parsed = parseToolJsonTolerantly(trimmed);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    if (parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
      return {
        ok: true,
        arguments: parsed.value as Record<string, unknown>,
        repaired: parsed.repaired,
      };
    }
    return {
      ok: false,
      error: `Expected JSON object for tool arguments, got ${
        Array.isArray(parsed.value) ? 'array' : typeof parsed.value
      }`,
    };
  }
  if (typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    return { ok: true, arguments: rawArgs as Record<string, unknown>, repaired: false };
  }
  return {
    ok: false,
    error: '"arguments" must be a JSON object',
  };
}
