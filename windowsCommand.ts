import fs from 'fs';
import path from 'path';

/** cmd.exe replaces these when it runs each command, after it has split up the command line. */
const MARKERS = { _lf: '\n', _ex: '!', _ct: '^' };

/**
 * Splits a script into lines. Line breaks inside quotes belong to an argument, so they become
 * `!_lf!`. The quotes are read as programs read them (`\"` is a literal quote) or, if that leaves
 * one open as in `cd "C:\dir\"`, as cmd.exe reads them.
 */
function splitScript(script: string): string[] {
  const scan = (isEscapable: boolean): string[] | null => {
    const lines = [''];
    let inArgument = false;
    let inCmdQuotes = false;
    for (let i = 0; i < script.length; i++) {
      const char = script[i];
      let text = char;
      if (char === '"') {
        inCmdQuotes = !inCmdQuotes;
        if (!isEscapable || script[i - 1] !== '\\') inArgument = !inArgument;
      } else if (char === '\n') {
        if (!inArgument) {
          lines.push('');
          inCmdQuotes = false;
          continue;
        }
        text = '!_lf!';
      } else if (char === '!') {
        text = '!_ex!';
      } else if (char === '^' && inCmdQuotes) {
        text = '!_ct!';
      } else if (char === '^' && script[i + 1] === '\n') {
        i += 1;
        continue;
      }
      lines[lines.length - 1] += text;
    }
    return inArgument ? null : lines;
  };
  return scan(true) ?? scan(false) ?? script.replace(/!/g, '!_ex!').split('\n');
}

function countOpenBlocks(line: string): number {
  const code = line.replace(/"[^"]*"|\^./g, '');
  return code.split('(').length - code.split(')').length;
}

/**
 * Turns a multi-line script into one command line, because cmd.exe ignores everything after the
 * first line. A temporary batch file would not work: it treats `%` differently, and it ends after
 * the first `npm` or `npx`.
 */
export function buildCmdScript(script: string): { command: string; env: NodeJS.ProcessEnv } {
  const lines = splitScript(script.replace(/\r\n?/g, '\n'))
    .map((line) => line.trim())
    .filter((line) => line && !/^(?:@?rem(?:\s|$)|::|#)/i.test(line));
  if (lines.some((line) => /^@?(?:goto\b|setlocal\b|:\w)/i.test(line))) {
    return {
      command: 'echo goto, labels and setlocal only work in a .cmd file. Save the script as one and run that.>&2&exit 1',
      env: {},
    };
  }

  let command = '@echo off';
  // cmd.exe expands %NAME% before anything runs, but these change while the script runs.
  const changing = new Set(['errorlevel', 'cd']);
  const openGroups: number[] = [];
  let depth = 0;
  for (const line of lines) {
    const current = line.replace(/%(\w+)%/g, (whole, name: string) =>
      changing.has(name.toLowerCase()) ? `!${name}!` : whole
    );
    for (const [, name] of line.matchAll(/\bset\s+(?:\/[ap]\s+)?"?(\w+)\s*=/gi)) {
      changing.add(name.toLowerCase());
    }

    const isContinued =
      /(?:&&|\|\|?)$/.test(command) ||
      (openGroups.length > 0 && (command.endsWith('(') || line.startsWith(')')));
    command += isContinued ? ' ' : '&';
    // Without the parentheses, `if` and `for` would also apply to all the lines after them.
    if (/^@?(?:(?:if|for)\b|\()/i.test(line)) {
      openGroups.push(depth);
      command += '(';
    }
    command += current;
    if (openGroups.length > 0) depth += countOpenBlocks(line);
    while (openGroups.length > 0 && depth <= openGroups[openGroups.length - 1]) {
      command += ')';
      openGroups.pop();
    }
  }
  return { command, env: MARKERS };
}

export interface ProgramSpawn {
  executable: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}

/** The .cmd or .bat file that Windows would run for a command, or null if it is a normal program. */
function findBatchFile(command: string, env: NodeJS.ProcessEnv): string | null {
  const read = (name: string) =>
    env[Object.keys(env).sort().find((key) => key.toUpperCase() === name) ?? ''] ?? '';
  const extensions = path.extname(command)
    ? ['']
    : (read('PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';');
  const folders = /[\\/]/.test(command) ? [''] : read('PATH').split(';').filter(Boolean);
  for (const folder of folders) {
    for (const extension of extensions) {
      const file = path.resolve(folder.replace(/"/g, ''), command + extension);
      if (fs.existsSync(file)) return /\.(?:cmd|bat)$/i.test(file) ? file : null;
    }
  }
  return null;
}

/** Quotes an argument for a program, then protects it from cmd.exe, which reads it twice for a batch file. */
function escapeBatchArgument(arg: string): string {
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
  const escape = (text: string) => text.replace(/[()\][%!^"`<>&|;, *?]/g, '^$&');
  return escape(escape(quoted));
}

/**
 * How to start a program without a shell. On Windows, `npx` and other tools installed by npm are
 * batch files, which only cmd.exe can run.
 */
export function resolveProgramSpawn(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv
): ProgramSpawn {
  const batchFile = process.platform === 'win32' ? findBatchFile(command, env) : null;
  if (!batchFile) return { executable: command, args, windowsVerbatimArguments: false };
  const line = [`"${batchFile}"`, ...args.map(escapeBatchArgument)].join(' ');
  return { executable: 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true };
}
