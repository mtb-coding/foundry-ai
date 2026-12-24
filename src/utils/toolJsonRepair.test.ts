import test from 'node:test';
import assert from 'node:assert/strict';
import { coerceToolArguments, parseToolJsonTolerantly } from './toolJsonRepair';
import { normalizeNativeToolCall, parseXmlToolCalls } from './agentRunner';

test('parseToolJsonTolerantly uses fast path for valid JSON', () => {
  const res = parseToolJsonTolerantly('{"name":"run_python","arguments":{"code":"print(1)"}}');
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.repaired, false);
    assert.deepEqual(res.value, { name: 'run_python', arguments: { code: 'print(1)' } });
  }
});

test('parseToolJsonTolerantly repairs raw newlines, invalid regex/LaTeX escapes, trailing commas, and fences', () => {
  const multilinePython = [
    '```json',
    '{',
    '  "name": "run_python",',
    '  "arguments": {',
    '    "code": "import re',
    'nums = re.findall(\'\\d+\', \'a1b23\')',
    'print(nums)",',
    '    "timeout_sec": 10,',
    '  },',
    '}',
    '```',
  ].join('\n');

  const res = parseToolJsonTolerantly(multilinePython);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.repaired, true);
    const obj = res.value as { name: string; arguments: { code: string; timeout_sec: number } };
    assert.equal(obj.name, 'run_python');
    assert.equal(obj.arguments.timeout_sec, 10);
    assert.match(obj.arguments.code, /import re\nnums = re\.findall\('\\d\+'/);
  }
});

test('parseToolJsonTolerantly repairs Python literals and single-quoted payloads without mutating string contents', () => {
  const pyLiterals = '{"flag": True, "off": False, "empty": None, "text": "True False None"}';
  const res1 = parseToolJsonTolerantly(pyLiterals);
  assert.equal(res1.ok, true);
  if (res1.ok) {
    assert.deepEqual(res1.value, {
      flag: true,
      off: false,
      empty: null,
      text: 'True False None',
    });
  }

  const singleQuoted = "{'name': 'web_search', 'arguments': {'query': 'Foundry local AI', 'max_results': 5,}}";
  const res2 = parseToolJsonTolerantly(singleQuoted);
  assert.equal(res2.ok, true);
  if (res2.ok) {
    assert.deepEqual(res2.value, {
      name: 'web_search',
      arguments: { query: 'Foundry local AI', max_results: 5 },
    });
  }
});

test('parseToolJsonTolerantly rejects genuinely broken or truncated JSON', () => {
  assert.equal(parseToolJsonTolerantly('').ok, false);
  assert.equal(parseToolJsonTolerantly('{broken: [').ok, false);
  assert.equal(parseToolJsonTolerantly('just plain prose with no json').ok, false);
});

test('parseXmlToolCalls and normalizeNativeToolCall recover small-model malformed JSON and stringified arguments', () => {
  const xmlWithRawNewlinesAndTrailingComma = `<tool_call>
{
  "name": "run_python",
  "arguments": {
    "code": "x = 7
print(x * x)",
  },
}
</tool_call>`;

  const parsedXml = parseXmlToolCalls(xmlWithRawNewlinesAndTrailingComma);
  assert.equal(parsedXml.length, 1);
  assert.equal(parsedXml[0].parseError, undefined);
  assert.equal(parsedXml[0].name, 'run_python');
  assert.equal(parsedXml[0].arguments.code, 'x = 7\nprint(x * x)');

  const xmlWithStringifiedArgs = `<tool_call>{"name": "run_python", "arguments": "{\\"code\\": \\"print(42)\\"}"}</tool_call>`;
  const parsedDouble = parseXmlToolCalls(xmlWithStringifiedArgs);
  assert.equal(parsedDouble.length, 1);
  assert.equal(parsedDouble[0].parseError, undefined);
  assert.equal(parsedDouble[0].arguments.code, 'print(42)');

  const nativeWithTrailingComma = normalizeNativeToolCall({
    id: 'call-1',
    function: {
      name: 'run_python',
      arguments: '{"code": "import math\nprint(math.sqrt(160))",}',
    },
  });
  assert.equal(nativeWithTrailingComma.parseError, undefined);
  assert.equal(nativeWithTrailingComma.arguments.code, 'import math\nprint(math.sqrt(160))');

  const invalidArgs = coerceToolArguments('[1, 2, 3]');
  assert.equal(invalidArgs.ok, false);
});
