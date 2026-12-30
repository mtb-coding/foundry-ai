import test from 'node:test';
import assert from 'node:assert/strict';
import {
  convertAnthropicResponseToOpenAi,
  convertAnthropicSseEventToOpenAiChunks,
  convertGeminiChunkToOpenAiSse,
  convertOpenAiRequestToAnthropic,
  convertOpenAiRequestToGemini,
  createAnthropicStreamBridgeState,
  createGeminiStreamBridgeState,
  getCloudProviderApiKey,
  isEnvKeyConfigured,
  isValidCloudModelId,
  listCloudProviderStatuses,
  parseBase64DataUrl,
  sanitizeCloudErrorMessage,
} from './cloudProviders';
import { buildSafeSubprocessEnv, normalizeSafeCloudBase } from './localSecurity';

test('isEnvKeyConfigured rejects empty and placeholder values, accepts real keys', () => {
  assert.equal(isEnvKeyConfigured('GEMINI_API_KEY', {}), false);
  assert.equal(isEnvKeyConfigured('GEMINI_API_KEY', { GEMINI_API_KEY: '   ' }), false);
  assert.equal(isEnvKeyConfigured('GEMINI_API_KEY', { GEMINI_API_KEY: 'MY_GEMINI_API_KEY' }), false);
  assert.equal(isEnvKeyConfigured('GEMINI_API_KEY', { GEMINI_API_KEY: 'YOUR_API_KEY' }), false);
  assert.equal(isEnvKeyConfigured('GEMINI_API_KEY', { GEMINI_API_KEY: 'test-key-123' }), true);
});

test('listCloudProviderStatuses exposes only boolean configured status and never secret values', () => {
  const fakeEnv = {
    GEMINI_API_KEY: 'secret-gemini-value',
    ANTHROPIC_API_KEY: 'secret-anthropic-value',
    OPENAI_API_KEY: '',
  };
  const statuses = listCloudProviderStatuses(fakeEnv);
  const serialized = JSON.stringify(statuses);
  assert.ok(!serialized.includes('secret-gemini-value'));
  assert.ok(!serialized.includes('secret-anthropic-value'));

  const gemini = statuses.find((s) => s.id === 'gemini');
  const anthropic = statuses.find((s) => s.id === 'anthropic');
  const openai = statuses.find((s) => s.id === 'openai');
  assert.equal(gemini?.configured, true);
  assert.equal(anthropic?.configured, true);
  assert.equal(openai?.configured, false);
  assert.equal(getCloudProviderApiKey('gemini', fakeEnv), 'secret-gemini-value');
  assert.equal(getCloudProviderApiKey('openai', fakeEnv), null);
});

test('normalizeSafeCloudBase enforces HTTPS and blocks loopback, private, and metadata hosts', () => {
  assert.equal(normalizeSafeCloudBase('https://api.example.com/v1/'), 'https://api.example.com/v1');
  assert.equal(normalizeSafeCloudBase('http://api.example.com/v1'), null);
  assert.equal(normalizeSafeCloudBase('https://127.0.0.1:8443/v1'), null);
  assert.equal(normalizeSafeCloudBase('https://localhost/v1'), null);
  assert.equal(normalizeSafeCloudBase('https://169.254.169.254/latest'), null);
  assert.equal(normalizeSafeCloudBase('https://10.0.0.1/v1'), null);
  assert.equal(normalizeSafeCloudBase('https://192.168.1.5/v1'), null);
  assert.equal(normalizeSafeCloudBase('https://172.16.0.9/v1'), null);
});

test('buildSafeSubprocessEnv strips all cloud provider API keys and prefixes', () => {
  const clean = buildSafeSubprocessEnv({
    PATH: '/usr/bin',
    GEMINI_API_KEY: 'g',
    OPENAI_API_KEY: 'o',
    ANTHROPIC_API_KEY: 'a',
    OPENROUTER_API_KEY: 'or',
    GROQ_API_KEY: 'gr',
    DEEPSEEK_API_KEY: 'ds',
    MISTRAL_API_KEY: 'm',
    XAI_API_KEY: 'x',
    TOGETHER_API_KEY: 't',
    CUSTOM_CLOUD_API_KEY: 'cc',
    CUSTOM_CLOUD_BASE_URL: 'https://example.com',
    OPENAI_COMPAT_API_KEY: 'oc',
  });
  assert.equal(clean.PATH, '/usr/bin');
  assert.equal(clean.GEMINI_API_KEY, undefined);
  assert.equal(clean.ANTHROPIC_API_KEY, undefined);
  assert.equal(clean.OPENROUTER_API_KEY, undefined);
  assert.equal(clean.CUSTOM_CLOUD_BASE_URL, undefined);
  assert.equal(clean.OPENAI_COMPAT_API_KEY, undefined);
});

test('convertOpenAiRequestToAnthropic converts system, images, tools, tool_calls, and merges consecutive user messages', () => {
  const payload = convertOpenAiRequestToAnthropic({
    model: 'claude-sonnet-4-5',
    stream: true,
    max_tokens: 4096,
    think: true,
    max_thinking_tokens: 1500,
    messages: [
      { role: 'system', content: 'Be precise.' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Inspect this image' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
        ],
      },
      {
        role: 'assistant',
        content: 'Checking file',
        tool_calls: [
          { id: 'call_1', function: { name: 'read_file', arguments: '{"path":"src/App.tsx"}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'call_1', content: 'file body' },
      { role: 'user', content: 'Thanks!' },
    ],
    tools: [
      {
        type: 'function',
        function: {
          name: 'read_file',
          description: 'Read a file',
          parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        },
      },
    ],
  });

  assert.equal(payload.system, 'Be precise.');
  assert.equal(payload.thinking?.type, 'enabled');
  assert.equal(payload.thinking?.budget_tokens, 1500);
  assert.equal(payload.temperature, undefined);
  assert.equal(payload.tools?.length, 1);
  assert.equal(payload.tools?.[0].name, 'read_file');
  // tool_result and trailing user message should merge into a single user turn
  assert.equal(payload.messages.length, 3);
  assert.equal(payload.messages[0].role, 'user');
  assert.equal(payload.messages[0].content[1].type, 'image');
  assert.equal(payload.messages[1].role, 'assistant');
  assert.equal(payload.messages[1].content[1].type, 'tool_use');
  assert.equal(payload.messages[2].role, 'user');
  assert.equal(payload.messages[2].content[0].type, 'tool_result');
  assert.equal(payload.messages[2].content[1].type, 'text');
});

test('convertAnthropicSseEventToOpenAiChunks streams thinking, text, tool calls, and usage', () => {
  const state = createAnthropicStreamBridgeState();
  convertAnthropicSseEventToOpenAiChunks(
    { type: 'message_start', message: { usage: { input_tokens: 42 } } },
    state
  );
  const thinkChunks = convertAnthropicSseEventToOpenAiChunks(
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Plan...' } },
    state
  );
  assert.equal(
    ((thinkChunks[0].choices as Array<Record<string, unknown>>)[0].delta as Record<string, unknown>)
      .reasoning_content,
    'Plan...'
  );

  const toolStart = convertAnthropicSseEventToOpenAiChunks(
    {
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'tool_use', id: 'toolu_1', name: 'search_files' },
    },
    state
  );
  const toolDelta = convertAnthropicSseEventToOpenAiChunks(
    {
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json: '{"q":"cloud"}' },
    },
    state
  );
  assert.equal(toolStart.length, 1);
  assert.equal(toolDelta.length, 1);

  const endChunks = convertAnthropicSseEventToOpenAiChunks(
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 18 } },
    state
  );
  assert.equal((endChunks[0].usage as Record<string, unknown>).prompt_tokens, 42);
  assert.equal((endChunks[0].usage as Record<string, unknown>).completion_tokens, 18);
  assert.equal(
    (endChunks[0].choices as Array<Record<string, unknown>>)[0].finish_reason,
    'tool_calls'
  );
});

test('convertAnthropicResponseToOpenAi maps non-streaming text and tool blocks', () => {
  const mapped = convertAnthropicResponseToOpenAi({
    content: [{ type: 'text', text: 'Cloud summary' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 10, output_tokens: 5 },
  });
  const choice = (mapped.choices as Array<Record<string, unknown>>)[0];
  assert.equal((choice.message as Record<string, unknown>).content, 'Cloud summary');
  assert.equal(choice.finish_reason, 'stop');
});

test('convertOpenAiRequestToGemini maps systemInstruction, vision inlineData, functionDeclarations, and tool responses', () => {
  const prepared = convertOpenAiRequestToGemini({
    model: 'gemini-4-hydrogen',
    think: true,
    messages: [
      { role: 'system', content: 'System rules' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is in this screenshot?' },
          { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,BBBB' } },
        ],
      },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'c1', function: { name: 'list_files', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'index.ts' },
    ],
    tools: [
      {
        type: 'function',
        function: {
          name: 'list_files',
          description: 'List workspace files',
          parameters: { type: 'object', properties: { dir: { type: 'string' } } },
        },
      },
    ],
  });

  assert.equal(prepared.model, 'gemini-4-hydrogen');
  assert.equal(prepared.isGemini4Series, true);
  assert.equal(prepared.systemInstruction, 'System rules');
  assert.equal(prepared.functionDeclarations?.length, 1);
  assert.equal(prepared.functionDeclarations?.[0].parameters?.type, 'OBJECT');
  assert.equal(prepared.contents.length, 3);
  assert.equal(
    ((prepared.contents[0].parts[1].inlineData as Record<string, unknown>).mimeType),
    'image/jpeg'
  );
  assert.equal(
    ((prepared.contents[2].parts[0].functionResponse as Record<string, unknown>).name),
    'list_files'
  );
});

test('convertGeminiChunkToOpenAiSse maps thought parts, text parts, functionCalls, and usage', () => {
  const state = createGeminiStreamBridgeState();
  const out = convertGeminiChunkToOpenAiSse(
    {
      candidates: [
        {
          content: {
            parts: [
              { text: 'Thinking step', thought: true },
              { text: 'Answer text' },
              { functionCall: { id: 'fc_1', name: 'read_file', args: { path: 'a.ts' } } },
            ],
          },
          finishReason: 'STOP',
        },
      ],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 25 },
    },
    state
  );
  assert.ok(out);
  const choice = (out!.choices as Array<Record<string, unknown>>)[0];
  const delta = choice.delta as Record<string, unknown>;
  assert.equal(delta.reasoning_content, 'Thinking step');
  assert.equal(delta.content, 'Answer text');
  assert.equal((delta.tool_calls as Array<unknown>).length, 1);
  assert.equal(choice.finish_reason, 'tool_calls');
  assert.equal((out!.usage as Record<string, unknown>).prompt_tokens, 100);
});

test('parseBase64DataUrl parses valid data URLs and rejects invalid inputs', () => {
  assert.deepEqual(parseBase64DataUrl('data:image/webp;base64,XYZ'), {
    mimeType: 'image/webp',
    data: 'XYZ',
  });
  assert.equal(parseBase64DataUrl('https://example.com/a.png'), null);
});

test('isValidCloudModelId accepts valid cloud models and blocks traversal or malformed strings', () => {
  assert.equal(isValidCloudModelId('gemini-4-hydrogen'), true);
  assert.equal(isValidCloudModelId('openai/gpt-4.1'), true);
  assert.equal(isValidCloudModelId('meta-llama/Llama-3.3-70B-Instruct-Turbo'), true);
  assert.equal(isValidCloudModelId('../secret'), false);
  assert.equal(isValidCloudModelId('gpt-4?key=1'), false);
  assert.equal(isValidCloudModelId('model name with spaces'), false);
  assert.equal(isValidCloudModelId(''), false);
});

test('sanitizeCloudErrorMessage redacts exact keys and common token formats', () => {
  const secret = 'my-super-secret-cloud-key-999';
  const cleaned = sanitizeCloudErrorMessage(
    `Upstream failed with Authorization: Bearer ${secret} and AIzaSyD1234567890abcdefghijk`,
    secret
  );
  assert.ok(!cleaned.includes(secret));
  assert.ok(!cleaned.includes('AIzaSyD1234567890abcdefghijk'));
  assert.ok(cleaned.includes('[REDACTED]'));
});

test('normalizeSafeCloudBase blocks CGNAT, .internal, multicast, and IPv4-mapped IPv6 hex addresses', () => {
  assert.equal(normalizeSafeCloudBase('https://100.64.0.1/v1'), null);
  assert.equal(normalizeSafeCloudBase('https://service.internal/v1'), null);
  assert.equal(normalizeSafeCloudBase('https://224.0.0.1/v1'), null);
  assert.equal(normalizeSafeCloudBase('https://[::ffff:7f00:1]/v1'), null);
  assert.equal(normalizeSafeCloudBase('https://[::ffff:a00:1]/v1'), null);
});

test('Gemini thoughtSignature round-trips through SSE conversion and union schema types normalize cleanly', () => {
  const state = createGeminiStreamBridgeState();
  const sse = convertGeminiChunkToOpenAiSse(
    {
      candidates: [
        {
          content: {
            parts: [
              {
                functionCall: { id: 'fc_sig', name: 'read_file', args: { path: 'app.ts' } },
                thoughtSignature: 'sig_abc123',
              },
            ],
          },
          finishReason: 'STOP',
        },
      ],
    },
    state
  );
  const emittedTc = (
    ((sse!.choices as Array<Record<string, unknown>>)[0].delta as Record<string, unknown>)
      .tool_calls as Array<Record<string, unknown>>
  )[0];
  assert.equal(emittedTc.thought_signature, 'sig_abc123');

  const prepared = convertOpenAiRequestToGemini({
    model: 'gemini-4-hydrogen',
    messages: [
      { role: 'user', content: 'Inspect app.ts' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'fc_sig',
            thought_signature: 'sig_abc123',
            function: { name: 'read_file', arguments: '{"path":"app.ts"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'fc_sig', content: 'export const ok = true;' },
    ],
    tools: [
      {
        type: 'function',
        function: {
          name: 'read_file',
          parameters: {
            type: 'object',
            properties: {
              path: { type: ['string', 'null'] },
            },
          },
        },
      },
    ],
  });

  assert.equal(prepared.contents[1].parts[0].thoughtSignature, 'sig_abc123');
  const props = prepared.functionDeclarations?.[0].parameters?.properties as Record<
    string,
    Record<string, unknown>
  >;
  assert.equal(props.path.type, 'STRING');
});

