import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { buildSandboxedSpawnSpec } from './commandSandbox';

const windowsOnly = { skip: process.platform !== 'win32' };

function run(lines: string[]) {
  const spec = buildSandboxedSpawnSpec(lines.join('\n'), os.tmpdir());
  const result = spawnSync(spec.executable, spec.args, {
    cwd: os.tmpdir(),
    env: spec.env,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
    encoding: 'utf8',
  });
  return {
    status: result.status,
    lines: result.stdout.split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean),
    stderr: result.stderr.trim(),
  };
}

test('every line of a multi-line command runs, on every platform', () => {
  assert.deepEqual(run(['echo one', '', '# a comment', 'echo two', 'node -p "1 + 2"']).lines, ['one', 'two', '3']);
  assert.equal(run(['echo one', 'node -e "process.exit(3)"']).status, 3);
  assert.equal(run(['node -e "process.exit(3)"', 'echo one']).status, 0);
  assert.deepEqual(run(['echo one &&', 'echo two']).lines, ['one', 'two']);
});

test('line breaks and special characters inside quotes reach the program', () => {
  assert.deepEqual(run(['node -e "', 'const a = 1;', 'console.log(a);', 'console.log(a + 1);', '"', 'echo done']).lines, [
    '1',
    '2',
    'done',
  ]);
  assert.deepEqual(run(['node -p "JSON.stringify(process.argv.slice(1))" "title', '', '100% done (a & b)" two', 'echo done']).lines, [
    '["title\\n\\n100% done (a & b)","two"]',
    'done',
  ]);
});

test('Windows scripts keep the meaning of each line', windowsOnly, () => {
  assert.deepEqual(run(['node -p "!false + \' a^b\'"', 'echo hi! a ^& b']).lines, ['true a^b', 'hi! a & b']);
  assert.deepEqual(run(['set NAME=first', 'echo %NAME%', 'if 1==1 set NAME=second', 'echo %NAME%']).lines, ['first', 'second']);
  assert.deepEqual(run(['node -e "process.exit(4)"', 'echo code %ERRORLEVEL%']).lines, ['code 4']);
  assert.deepEqual(run(['cd "C:\\Windows\\"', 'echo %CD%']).lines, ['C:\\Windows']);
  assert.deepEqual(run(['rem note', ':: note', 'echo a)', 'node -p "\'%h %d\'"']).lines, ['a)', '%h %d']);
  assert.deepEqual(run(['if exist nothing-here echo no', 'for %i in (a b) do echo %i', 'echo end']).lines, ['a', 'b', 'end']);
  assert.deepEqual(
    run(['if exist nothing-here (', '  echo no', ') else (', '  if 1==2 echo no', '  echo yes', '  echo also', ')', 'echo end']).lines,
    ['yes', 'also', 'end']
  );
  assert.deepEqual(run(['echo one ^', 'two', 'echo three']).lines, ['one two', 'three']);
  assert.match(run(['npm --version', 'echo after']).lines.join(' '), /^\d+\.\d+\.\d+ after$/);
});

test('a script that needs a batch file explains that instead of running partly', windowsOnly, () => {
  const result = run(['echo one', 'goto end', ':end', 'echo two']);
  assert.deepEqual([result.status, result.lines], [1, []]);
  assert.match(result.stderr, /\.cmd file/);
});
