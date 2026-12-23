import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSandboxedSpawnSpec } from './commandSandbox';
import { McpClientManager } from './mcpBridge';
import { resolveProgramSpawn } from './windowsCommand';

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

test('programs installed by npm start on Windows with their arguments intact', windowsOnly, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry shim & test-'));
  try {
    fs.writeFileSync(path.join(dir, 'show.js'), 'console.log(JSON.stringify(process.argv.slice(2)))');
    fs.writeFileSync(path.join(dir, 'show-args.cmd'), '@echo off\r\nnode "%~dp0\\show.js" %*\r\n');
    const args = ['two words', 'a"b', 'x&echo pwned', '%PATH%', '^caret!', 'C:\\dir\\', '', '(1|2) > f'];
    const env = { ...process.env, PATH: `${dir};${process.env.PATH}` };
    const program = resolveProgramSpawn('show-args', args, env);
    const { stdout } = spawnSync(program.executable, program.args, {
      env,
      windowsVerbatimArguments: program.windowsVerbatimArguments,
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(stdout), args);
    assert.deepEqual(resolveProgramSpawn('node', ['-v'], process.env), {
      executable: 'node',
      args: ['-v'],
      windowsVerbatimArguments: false,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an MCP server behind an npm launcher connects, and closing it ends the server', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-mcp-'));
  const pidFile = path.join(dir, 'pid');
  const serverFile = path.join(dir, 'server.cjs');
  fs.writeFileSync(
    serverFile,
    `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setInterval(() => {}, 1000);
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'tools/list' ? { tools: [{ name: 'hello', inputSchema: { type: 'object' } }] } : { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'test', version: '1' } };
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
});`
  );
  fs.writeFileSync(path.join(dir, 'my-mcp.cmd'), `@echo off\r\nnode "%~dp0\\server.cjs" %*\r\n`);
  fs.writeFileSync(path.join(dir, 'my-mcp'), `#!/bin/sh\nexec node "${serverFile}" "$@"\n`, { mode: 0o755 });
  const isRunning = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  const manager = new McpClientManager();
  try {
    const tools = await manager.listToolsForServer({
      id: 'test',
      name: 'test',
      transport: 'stdio',
      enabled: true,
      command: 'my-mcp',
      args: ['--root', 'two words'],
      env: { PATH: `${dir}${path.delimiter}${process.env.PATH}` },
    });
    assert.deepEqual(tools.map((tool) => tool.originalName), ['hello']);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.equal(isRunning(pid), true);
    manager.disconnectAll();
    for (let i = 0; i < 50 && isRunning(pid); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(isRunning(pid), false);
  } finally {
    manager.disconnectAll();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
