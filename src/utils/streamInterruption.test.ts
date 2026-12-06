import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyOllamaDoneReason,
  classifyStreamError,
  createMaxAgentStepsInterruption,
  extractCleanErrorMessage,
} from './streamInterruption';

test('extractCleanErrorMessage unwraps nested JSON error strings cleanly', () => {
  assert.equal(extractCleanErrorMessage('{"error":"model \\"foo\\" not found"}'), 'model "foo" not found');
  assert.equal(extractCleanErrorMessage('{"message":"gateway timeout"}'), 'gateway timeout');
  assert.equal(extractCleanErrorMessage('Plain failure'), 'Plain failure');
});

test('classifyOllamaDoneReason detects premature EOF, token limit, unload, and normal stop', () => {
  assert.equal(classifyOllamaDoneReason({ receivedDone: true, doneReason: 'stop' }), undefined);
  assert.equal(classifyOllamaDoneReason({ receivedDone: true, doneReason: 'tool_calls' }), undefined);
  assert.equal(classifyOllamaDoneReason({ receivedDone: true }), undefined);

  const eof = classifyOllamaDoneReason({ receivedDone: false });
  assert.equal(eof?.kind, 'connection_closed');
  assert.match(eof?.reason || '', /connection closed before Ollama signaled completion/i);

  const length = classifyOllamaDoneReason({ receivedDone: true, doneReason: 'length', maxTokens: 4096 });
  assert.equal(length?.kind, 'length');
  assert.match(length?.reason || '', /4,096/);

  const unload = classifyOllamaDoneReason({ receivedDone: true, doneReason: 'unload' });
  assert.equal(unload?.kind, 'unloaded');
  assert.match(unload?.reason || '', /unloaded the model/i);

  const custom = classifyOllamaDoneReason({ receivedDone: true, doneReason: 'context_overflow' });
  assert.equal(custom?.kind, 'server_error');
  assert.match(custom?.reason || '', /context_overflow/);
});

test('classifyStreamError classifies manual stop, network drops, timeouts, and server errors', () => {
  const stopped = classifyStreamError(new DOMException('Aborted', 'AbortError'), {
    userStopped: true,
    hadPartialOutput: true,
  });
  assert.equal(stopped.kind, 'stopped');
  assert.match(stopped.reason, /stopped manually/i);

  const dropped = classifyStreamError(new TypeError('Failed to fetch'), {
    hadPartialOutput: true,
  });
  assert.equal(dropped.kind, 'network_error');
  assert.match(dropped.title, /connection lost/i);
  assert.match(dropped.reason, /lost while streaming/i);

  const timedOut = classifyStreamError(new Error('504 Gateway Timeout'), {
    hadPartialOutput: true,
  });
  assert.equal(timedOut.kind, 'network_error');
  assert.match(timedOut.title, /timed out/i);

  const serverErr = classifyStreamError(new Error('{"error":"CUDA out of memory"}'), {
    hadPartialOutput: true,
  });
  assert.equal(serverErr.kind, 'server_error');
  assert.equal(serverErr.title, 'Output stream interrupted');
  assert.equal(serverErr.reason, 'CUDA out of memory');
});

test('createMaxAgentStepsInterruption explains step limit cutoff', () => {
  const info = createMaxAgentStepsInterruption(6);
  assert.equal(info.kind, 'max_steps');
  assert.match(info.reason, /6 tool-calling rounds/i);
});
