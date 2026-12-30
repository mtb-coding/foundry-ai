import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'os';
import { TerminalManager } from './terminalManager';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

test('TerminalManager starts persistent interactive shell, accepts stdin, streams output, and closes cleanly', async () => {
  const manager = new TerminalManager();
  try {
    const summary = manager.startSession({
      name: 'Interactive Node',
      command: 'node -e "process.stdin.setEncoding(\'utf8\'); console.log(\'READY\'); process.stdin.on(\'data\', d => { console.log(\'ECHO:\' + d.trim()); if (d.trim() === \'bye\') process.exit(0); });"',
      cwd: os.tmpdir(),
      usePty: false,
    });

    assert.equal(summary.status, 'running');
    assert.ok(summary.id.startsWith('term-'));

    // Wait for READY banner
    let readySeen = false;
    let offset = 0;
    for (let i = 0; i < 30; i++) {
      await sleep(50);
      const read = manager.readSession(summary.id, { sinceOffset: offset });
      if (read && read.output.includes('READY')) {
        readySeen = true;
        offset = read.nextOffset;
        break;
      }
    }
    assert.equal(readySeen, true);

    // Send interactive input
    const writeRes = manager.writeInput(summary.id, 'hello-foundry\n');
    assert.equal(writeRes.ok, true);

    let echoSeen = false;
    for (let i = 0; i < 30; i++) {
      await sleep(50);
      const read = manager.readSession(summary.id, { sinceOffset: offset });
      if (read && read.output.includes('ECHO:hello-foundry')) {
        echoSeen = true;
        offset = read.nextOffset;
        break;
      }
    }
    assert.equal(echoSeen, true);

    // Exit cleanly via stdin command
    manager.writeInput(summary.id, 'bye\n');
    let exited = false;
    for (let i = 0; i < 30; i++) {
      await sleep(50);
      const latest = manager.getSessionSummary(summary.id);
      if (latest?.status === 'exited') {
        exited = true;
        assert.equal(latest.exitCode, 0);
        break;
      }
    }
    assert.equal(exited, true);
  } finally {
    manager.closeAll();
  }
});

test('TerminalManager supports PTY execution and SIGINT interruption', async () => {
  const manager = new TerminalManager();
  try {
    const summary = manager.startSession({
      name: 'Sleep Worker',
      command: 'echo "STARTED_PTY"; sleep 30',
      cwd: os.tmpdir(),
      usePty: true,
    });

    let sawBanner = false;
    for (let i = 0; i < 30; i++) {
      await sleep(60);
      const read = manager.readSession(summary.id);
      if (read?.output.includes('STARTED_PTY')) {
        sawBanner = true;
        break;
      }
    }
    assert.equal(sawBanner, true);

    const sigRes = manager.signalSession(summary.id, 'SIGINT');
    assert.equal(sigRes.ok, true);

    const closed = manager.closeSession(summary.id);
    assert.equal(closed, true);
    assert.equal(manager.listSessions().length, 0);
  } finally {
    manager.closeAll();
  }
});
