import test from 'node:test';
import assert from 'node:assert/strict';
import type { InferenceSettings, ModelThinkingCapability } from '../types/harness';
import {
  evaluateAutoThinkPreGate,
  evaluateHeuristicAutoThinking,
  formatThinkingDecisionLabel,
  resetAutoThinkProbeCacheForTests,
  resolveAutoThinkingAsync,
} from './autoThinking';
import {
  NO_THINKING_CAPABILITY,
  TOGGLE_THINKING_CAPABILITY,
  resolveModelThinkingCapability,
} from './thinkingLevels';
import type { OllamaCachePrefix } from './ollamaClient';

const CLAUDE_CAP: ModelThinkingCapability = resolveModelThinkingCapability({
  model: 'claude-sonnet-4',
});
const GEMINI3_CAP: ModelThinkingCapability = resolveModelThinkingCapability({
  model: 'gemini-3-pro',
});
const GPT_OSS_CAP: ModelThinkingCapability = resolveModelThinkingCapability({
  model: 'gpt-oss:20b',
});
const GROK_MINI_CAP: ModelThinkingCapability = resolveModelThinkingCapability({
  model: 'grok-3-mini',
});

function makeSettings(overrides: Partial<InferenceSettings> = {}): InferenceSettings {
  return {
    endpoint: 'http://127.0.0.1:11434',
    transport: 'proxy',
    provider: 'ollama',
    demoMode: false,
    agentMode: true,
    maxAgentSteps: 0,
    requirePatchApproval: false,
    requireCommandApproval: true,
    requireDeleteApproval: true,
    autoVerifyEnabled: false,
    autoVerifyCommand: '',
    autoVerifyMaxRetries: 2,
    temperature: 0.7,
    topP: 0.9,
    topK: 40,
    numCtx: 8192,
    maxTokens: 2048,
    systemPreset: 'standard',
    customSystemPrompt: '',
    autoApplyFiles: true,
    autoOpenArtifact: true,
    embeddingModel: '',
    ragEnabled: false,
    ragTopK: 4,
    autoCompact: true,
    compactThresholdRatio: 0.85,
    memoryEnabled: true,
    webToolsEnabled: true,
    thinkEnabled: true,
    thinkingLevel: 'medium',
    autoThink: true,
    autoThinkClassifier: 'auto',
    autoThinkSensitivity: 'balanced',
    maxThinkingTokens: 4096,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('mode=none returns unapplied no-op and makes zero network calls', async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    throw new Error('should not fetch');
  };

  assert.deepEqual(
    evaluateAutoThinkPreGate({ promptText: 'Prove Riemann hypothesis', capability: NO_THINKING_CAPABILITY }),
    { applied: false, thinkEnabled: false, level: 'off' }
  );
  assert.deepEqual(
    evaluateHeuristicAutoThinking({ promptText: 'Debug race condition', capability: NO_THINKING_CAPABILITY }),
    { applied: false, thinkEnabled: false, level: 'off' }
  );
  const asyncRes = await resolveAutoThinkingAsync({
    promptText: 'Debug race condition',
    capability: NO_THINKING_CAPABILITY,
    model: 'llama3.3:70b',
    settings: makeSettings(),
    fetchImpl,
  });
  assert.deepEqual(asyncRes, { applied: false, thinkEnabled: false, level: 'off' });
  assert.equal(calls, 0);
});

test('Stage 0 pre-gate resolves explicit cues, modes, and trivial pleasantries with zero fetch calls', async () => {
  resetAutoThinkProbeCacheForTests();
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    throw new Error('should not fetch');
  };
  const settings = makeSettings();

  const deepClaude = await resolveAutoThinkingAsync({
    promptText: 'Please solve this step by step',
    capability: CLAUDE_CAP,
    model: 'claude-sonnet-4',
    settings,
    fetchImpl,
  });
  assert.equal(deepClaude.applied, true);
  assert.equal(deepClaude.thinkEnabled, true);
  assert.equal(deepClaude.level, 'high');
  assert.equal(deepClaude.decision?.source, 'explicit_override');

  const deepToggle = await resolveAutoThinkingAsync({
    promptText: 'Think carefully about this',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'qwen3:8b',
    settings,
    fetchImpl,
  });
  assert.equal(deepToggle.thinkEnabled, true);
  assert.equal(deepToggle.level, 'medium');

  const fastClaude = await resolveAutoThinkingAsync({
    promptText: 'Quick answer: what port does Postgres use?',
    capability: CLAUDE_CAP,
    model: 'claude-sonnet-4',
    settings,
    fetchImpl,
  });
  assert.equal(fastClaude.thinkEnabled, false);
  assert.equal(fastClaude.level, 'off');
  assert.equal(fastClaude.decision?.source, 'explicit_override');

  const tldrGemini = await resolveAutoThinkingAsync({
    promptText: 'tldr of TCP handshake',
    capability: GEMINI3_CAP,
    model: 'gemini-3-pro',
    settings,
    fetchImpl,
  });
  assert.equal(tldrGemini.thinkEnabled, true);
  assert.equal(tldrGemini.level, 'minimal');

  const research = await resolveAutoThinkingAsync({
    promptText: 'Overview of WebGPU',
    capability: CLAUDE_CAP,
    model: 'claude-sonnet-4',
    deepResearchMode: true,
    settings,
    fetchImpl,
  });
  assert.equal(research.level, 'high');
  assert.equal(research.decision?.source, 'mode_floor');

  const planToggle = await resolveAutoThinkingAsync({
    promptText: 'Outline a roadmap',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'qwen3:8b',
    planMode: true,
    settings,
    fetchImpl,
  });
  assert.equal(planToggle.thinkEnabled, true);
  assert.equal(planToggle.decision?.source, 'mode_floor');

  for (const greeting of ['hi', 'thanks!', 'ok', 'Good morning']) {
    const res = await resolveAutoThinkingAsync({
      promptText: greeting,
      capability: TOGGLE_THINKING_CAPABILITY,
      model: 'qwen3:8b',
      settings,
      fetchImpl,
    });
    assert.equal(res.thinkEnabled, false, `expected off for "${greeting}"`);
    assert.equal(res.level, 'off');
    assert.equal(res.decision?.source, 'fast_path');
  }

  // Pleasantry with an attachment should NOT short-circuit to trivial fast path
  assert.equal(
    evaluateAutoThinkPreGate({
      promptText: 'thanks',
      attachmentsCount: 1,
      capability: TOGGLE_THINKING_CAPABILITY,
    }),
    null
  );
  assert.equal(calls, 0);
});

test('multi-level capability mapping handles Claude, Gemini 3/GPT-5, gpt-oss, and Grok 3 Mini', () => {
  // Simple factual lookup (~score 2)
  const lookupPrompt = 'What is the capital of France?';
  assert.equal(evaluateHeuristicAutoThinking({ promptText: lookupPrompt, capability: CLAUDE_CAP }).level, 'off');
  assert.equal(evaluateHeuristicAutoThinking({ promptText: lookupPrompt, capability: GEMINI3_CAP }).level, 'minimal');
  assert.equal(evaluateHeuristicAutoThinking({ promptText: lookupPrompt, capability: GPT_OSS_CAP }).level, 'low');
  assert.equal(evaluateHeuristicAutoThinking({ promptText: lookupPrompt, capability: GROK_MINI_CAP }).level, 'low');
  assert.equal(
    evaluateHeuristicAutoThinking({ promptText: lookupPrompt, capability: TOGGLE_THINKING_CAPABILITY }).thinkEnabled,
    false
  );

  // Mid-low analytical prompt (~score 38)
  const comparePrompt = 'Compare solar and wind energy trade-offs';
  assert.equal(evaluateHeuristicAutoThinking({ promptText: comparePrompt, capability: CLAUDE_CAP }).level, 'low');
  assert.equal(evaluateHeuristicAutoThinking({ promptText: comparePrompt, capability: GEMINI3_CAP }).level, 'low');
  assert.equal(evaluateHeuristicAutoThinking({ promptText: comparePrompt, capability: GPT_OSS_CAP }).level, 'medium');
  assert.equal(evaluateHeuristicAutoThinking({ promptText: comparePrompt, capability: GROK_MINI_CAP }).level, 'low');
  assert.equal(
    evaluateHeuristicAutoThinking({ promptText: comparePrompt, capability: TOGGLE_THINKING_CAPABILITY }).thinkEnabled,
    true
  );

  // Coding/debug prompt (~score 48)
  const debugPrompt = 'Fix this TypeError in src/app.ts';
  assert.equal(evaluateHeuristicAutoThinking({ promptText: debugPrompt, capability: CLAUDE_CAP }).level, 'medium');
  assert.equal(evaluateHeuristicAutoThinking({ promptText: debugPrompt, capability: GEMINI3_CAP }).level, 'medium');
  assert.equal(evaluateHeuristicAutoThinking({ promptText: debugPrompt, capability: GPT_OSS_CAP }).level, 'medium');
  assert.equal(evaluateHeuristicAutoThinking({ promptText: debugPrompt, capability: GROK_MINI_CAP }).level, 'low');

  // Hard math + systems prompt (>=68)
  const hardPrompt = 'Prove linearizability for this consensus deadlock and analyze its time complexity.';
  assert.equal(evaluateHeuristicAutoThinking({ promptText: hardPrompt, capability: CLAUDE_CAP }).level, 'high');
  assert.equal(evaluateHeuristicAutoThinking({ promptText: hardPrompt, capability: GEMINI3_CAP }).level, 'high');
  assert.equal(evaluateHeuristicAutoThinking({ promptText: hardPrompt, capability: GPT_OSS_CAP }).level, 'high');
  assert.equal(evaluateHeuristicAutoThinking({ promptText: hardPrompt, capability: GROK_MINI_CAP }).level, 'high');
  assert.equal(
    evaluateHeuristicAutoThinking({ promptText: hardPrompt, capability: TOGGLE_THINKING_CAPABILITY }).thinkEnabled,
    true
  );
});

test('turn context: follow-ups, attachments, voice cap, regenerate modifiers, and sensitivity', () => {
  // Short technical follow-ups protected when prior context exists
  const whyRes = evaluateHeuristicAutoThinking({
    promptText: 'why?',
    previousAssistantText: 'I replaced the mutex with an atomic CAS loop.',
    capability: TOGGLE_THINKING_CAPABILITY,
  });
  assert.equal(whyRes.thinkEnabled, true);

  const bigORes = evaluateHeuristicAutoThinking({
    promptText: 'make it O(n)',
    previousAssistantText: 'Here is a nested loop implementation.',
    capability: TOGGLE_THINKING_CAPABILITY,
  });
  assert.equal(bigORes.thinkEnabled, true);

  // Code/doc attachment raises complexity score
  const attachRes = evaluateHeuristicAutoThinking({
    promptText: 'Review this',
    attachmentsCount: 1,
    hasCodeOrDocAttachments: true,
    capability: CLAUDE_CAP,
  });
  assert.equal(attachRes.thinkEnabled, true);
  assert.ok(attachRes.level === 'low' || attachRes.level === 'medium');

  // Voice mode caps latency on moderate prompts
  const voiceDebug = evaluateHeuristicAutoThinking({
    promptText: 'Fix this TypeError in src/app.ts',
    voiceMode: true,
    capability: CLAUDE_CAP,
  });
  assert.equal(voiceDebug.level, 'low');
  assert.equal(voiceDebug.decision?.source, 'voice_cap');

  const voiceToggle = evaluateHeuristicAutoThinking({
    promptText: 'Compare solar and wind energy trade-offs',
    voiceMode: true,
    capability: TOGGLE_THINKING_CAPABILITY,
  });
  assert.equal(voiceToggle.thinkEnabled, false);
  assert.equal(voiceToggle.decision?.source, 'voice_cap');

  // Regenerate modifiers shift effort bucket
  const basePrompt = 'Compare solar and wind energy trade-offs';
  const detailed = evaluateHeuristicAutoThinking({
    promptText: basePrompt,
    regenerateModifier: 'more_detailed',
    capability: CLAUDE_CAP,
  });
  const shorter = evaluateHeuristicAutoThinking({
    promptText: basePrompt,
    regenerateModifier: 'shorter',
    capability: CLAUDE_CAP,
  });
  const simpler = evaluateHeuristicAutoThinking({
    promptText: basePrompt,
    regenerateModifier: 'simpler',
    capability: CLAUDE_CAP,
  });
  assert.equal(detailed.level, 'medium');
  assert.equal(shorter.level, 'low');
  assert.equal(simpler.level, 'low');

  // Sensitivity bias shifts threshold
  const conservative = evaluateHeuristicAutoThinking({
    promptText: basePrompt,
    sensitivity: 'conservative',
    capability: TOGGLE_THINKING_CAPABILITY,
  });
  const thorough = evaluateHeuristicAutoThinking({
    promptText: basePrompt,
    sensitivity: 'thorough',
    capability: TOGGLE_THINKING_CAPABILITY,
  });
  assert.equal(conservative.thinkEnabled, false);
  assert.equal(thorough.thinkEnabled, true);
  assert.ok((thorough.decision?.score ?? 0) > (conservative.decision?.score ?? 0));
});

test('Ollama active-model micro-probe sends think:false, reuses KV cache prefix, and matches num_ctx', async () => {
  resetAutoThinkProbeCacheForTests();
  const capturedBodies: Array<Record<string, unknown>> = [];
  const capturedUrls: string[] = [];

  const fetchImpl: typeof fetch = async (url, init) => {
    capturedUrls.push(String(url));
    capturedBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
    return jsonResponse({
      message: {
        content: '1',
      },
    });
  };

  const cachePrefix: OllamaCachePrefix = {
    wireMessages: [
      { role: 'system', content: 'You are a helpful coding assistant.' },
      { role: 'user', content: 'Let us work on a puzzle.' },
      { role: 'assistant', content: 'Sure, send it over!' },
    ],
    tools: [{ type: 'function', function: { name: 'run_python' } }],
  };

  const res = await resolveAutoThinkingAsync({
    promptText: 'A bat and ball cost $1.10 total; bat costs $1 more than ball. How much is the ball?',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'qwen3:8b',
    settings: makeSettings({ numCtx: 16384 }),
    cachePrefix,
    fetchImpl,
  });

  assert.equal(capturedUrls.length, 1);
  assert.equal(capturedUrls[0], '/api/ollama/chat');
  const body = capturedBodies[0];
  assert.equal(body.think, false);
  assert.equal(body.stream, false);
  assert.equal((body.options as Record<string, unknown>).num_ctx, 16384);
  assert.equal((body.options as Record<string, unknown>).num_predict, 4);
  assert.deepEqual(body.tools, cachePrefix.tools);
  const sentMessages = body.messages as Array<{ role: string; content: string }>;
  assert.equal(sentMessages.length, 4);
  assert.deepEqual(sentMessages.slice(0, 3), cachePrefix.wireMessages);
  assert.match(sentMessages[3].content, /INTERNAL ROUTER/);
  assert.deepEqual(body.format, { type: 'integer', enum: [0, 1] });

  assert.equal(res.applied, true);
  assert.equal(res.thinkEnabled, true);
  assert.equal(res.level, 'medium');
  assert.equal(res.decision?.source, 'active_model');
  assert.equal(res.decision?.reason, 'AI complexity check');

  // Legacy JSON output still parses cleanly and preserves reason
  const legacyRes = await resolveAutoThinkingAsync({
    promptText: 'How many r letters appear in strawberry?',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'qwen3:8b',
    settings: makeSettings(),
    fetchImpl: async () =>
      jsonResponse({
        message: { content: '{"think":true,"reason":"character counting trap"}' },
      }),
  });
  assert.equal(legacyRes.thinkEnabled, true);
  assert.equal(legacyRes.decision?.reason, 'character counting trap');

  // Multi-level digit indices map cleanly onto capability.levels
  let levelSchema: unknown;
  const multiRes = await resolveAutoThinkingAsync({
    promptText: 'Compare monolith vs microservices for a 5-person startup',
    capability: CLAUDE_CAP,
    model: 'claude-sonnet-4',
    settings: makeSettings(),
    fetchImpl: async (_url, init) => {
      const parsed = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      levelSchema = parsed.format;
      return jsonResponse({ message: { content: '3' } });
    },
  });
  assert.deepEqual(levelSchema, { type: 'integer', enum: [0, 1, 2, 3] });
  assert.equal(multiRes.level, 'high');
  assert.equal(multiRes.decision?.source, 'active_model');
});

test('probeIgnoresDisableModels guard skips repeated probes when model ignores think:false', async () => {
  resetAutoThinkProbeCacheForTests();
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    return jsonResponse({
      message: {
        content: '',
        thinking: 'Let me think about how to classify this...',
      },
    });
  };
  const settings = makeSettings();

  const first = await resolveAutoThinkingAsync({
    promptText: 'Debug my async cache dropping writes',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'stubborn-r1:14b',
    settings,
    fetchImpl,
  });
  assert.equal(calls, 1);
  assert.equal(first.decision?.source, 'heuristic');

  const second = await resolveAutoThinkingAsync({
    promptText: 'Compare React and Vue trade-offs',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'stubborn-r1:14b',
    settings,
    fetchImpl,
  });
  assert.equal(calls, 1, 'should not probe stubborn model a second time');
  assert.equal(second.decision?.source, 'heuristic');

  // Unclosed <think> inside content also triggers the guard
  const third = await resolveAutoThinkingAsync({
    promptText: 'Compare Svelte and Solid trade-offs',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'unclosed-think:7b',
    settings,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ message: { content: '<think>still thinking without closing' } });
    },
  });
  assert.equal(calls, 2);
  assert.equal(third.decision?.source, 'heuristic');

  await resolveAutoThinkingAsync({
    promptText: 'Compare Svelte and Solid trade-offs',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'unclosed-think:7b',
    settings,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ message: { content: '{"think":false}' } });
    },
  });
  assert.equal(calls, 2, 'should remember unclosed <think> model too');
});

test('low-minimum canDisable=false models skip active-model probe and fall back to heuristics', async () => {
  resetAutoThinkProbeCacheForTests();
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    throw new Error('should not probe gpt-oss');
  };

  const res = await resolveAutoThinkingAsync({
    promptText: 'Fix this TypeError in src/app.ts',
    capability: GPT_OSS_CAP,
    model: 'gpt-oss:20b',
    settings: makeSettings(),
    fetchImpl,
  });
  assert.equal(calls, 0);
  assert.equal(res.level, 'medium');
  assert.equal(res.decision?.source, 'heuristic');
});

test('Decision Model paths: Ollama System One, Gemini Decisions, lightweight chat, and error/timeout fallback', async () => {
  resetAutoThinkProbeCacheForTests();

  // 1) Ollama System One via proxy (/api/ollama/systemone)
  let seenUrl = '';
  let seenBody: Record<string, unknown> = {};
  const sysOneRes = await resolveAutoThinkingAsync({
    promptText: 'Design a zero-downtime Postgres migration',
    capability: GPT_OSS_CAP,
    model: 'gpt-oss:20b',
    settings: makeSettings({
      transport: 'proxy',
      modelRouting: { decisionModel: 'ollama:d3:4b' },
    }),
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      return jsonResponse({
        answers: {
          route_lane: {
            type: 'choice',
            choice: 'high',
            probabilities: { low: 0.05, medium: 0.25, high: 0.7 },
          },
        },
      });
    },
  });
  assert.equal(seenUrl, '/api/ollama/systemone');
  assert.equal(seenBody.model, 'd3:4b');
  assert.equal(sysOneRes.level, 'high');
  assert.equal(sysOneRes.decision?.source, 'decision_model');
  assert.match(sysOneRes.decision?.reason || '', /70%/);

  // 2) Ollama System One direct (/v1/systemone)
  await resolveAutoThinkingAsync({
    promptText: 'Design a zero-downtime Postgres migration',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'qwen3:8b',
    settings: makeSettings({
      transport: 'direct',
      endpoint: 'http://127.0.0.1:11434/',
      modelRouting: { decisionModel: 'ollama:d3:2b' },
    }),
    fetchImpl: async (url) => {
      seenUrl = String(url);
      return jsonResponse({
        answers: {
          route_lane: {
            type: 'choice',
            choice: 'on',
            probabilities: { off: 0.1, on: 0.9 },
          },
        },
      });
    },
  });
  assert.equal(seenUrl, 'http://127.0.0.1:11434/v1/systemone');

  // 3) Gemini Decisions API (/api/routing/decide)
  const geminiRes = await resolveAutoThinkingAsync({
    promptText: 'Explain CSS grid vs flexbox',
    capability: CLAUDE_CAP,
    model: 'claude-sonnet-4',
    settings: makeSettings({
      modelRouting: { decisionModel: 'gemini-decision-2' },
    }),
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      return jsonResponse({
        ok: true,
        probabilities: { off: 0.1, low: 0.65, medium: 0.2, high: 0.05 },
      });
    },
  });
  assert.equal(seenUrl, '/api/routing/decide');
  assert.equal(seenBody.decisionModel, 'gemini-decision-2');
  assert.equal(geminiRes.level, 'low');
  assert.equal(geminiRes.decision?.source, 'decision_model');

  // 4) Lightweight Ollama decision chat model
  const lightRes = await resolveAutoThinkingAsync({
    promptText: 'Refactor auth middleware cleanly',
    capability: GEMINI3_CAP,
    model: 'gemini-3-pro',
    settings: makeSettings({
      modelRouting: { decisionModel: 'ollama:router-tiny:1b' },
    }),
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      return jsonResponse({ message: { content: '{"level":"medium","reason":"multi-file refactor"}' } });
    },
  });
  assert.equal(seenUrl, '/api/ollama/chat');
  assert.equal(seenBody.model, 'router-tiny:1b');
  assert.equal(seenBody.think, false);
  assert.equal(lightRes.level, 'medium');
  assert.equal(lightRes.decision?.source, 'decision_model');
  assert.equal(lightRes.decision?.reason, 'multi-file refactor');

  // 5) Error fallback
  const errFallback = await resolveAutoThinkingAsync({
    promptText: 'Fix this TypeError in src/app.ts',
    capability: CLAUDE_CAP,
    model: 'claude-sonnet-4',
    settings: makeSettings({
      modelRouting: { decisionModel: 'gemini-decision-2' },
    }),
    fetchImpl: async () => jsonResponse({ error: 'boom' }, 500),
  });
  assert.equal(errFallback.level, 'medium');
  assert.equal(errFallback.decision?.source, 'heuristic');

  // 6) Timeout fallback
  const timeoutFallback = await resolveAutoThinkingAsync({
    promptText: 'Fix this TypeError in src/app.ts',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'qwen3:8b',
    settings: makeSettings(),
    timeoutMs: 25,
    fetchImpl: async (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
  });
  assert.equal(timeoutFallback.thinkEnabled, true);
  assert.equal(timeoutFallback.decision?.source, 'heuristic');

  // 7) Demo Mode and heuristic classifierMode skip network calls
  let extraCalls = 0;
  const noFetch: typeof fetch = async () => {
    extraCalls += 1;
    throw new Error('should not fetch');
  };
  await resolveAutoThinkingAsync({
    promptText: 'Fix this TypeError in src/app.ts',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'qwen3:8b',
    settings: makeSettings({ demoMode: true }),
    fetchImpl: noFetch,
  });
  await resolveAutoThinkingAsync({
    promptText: 'Fix this TypeError in src/app.ts',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'qwen3:8b',
    settings: makeSettings({ autoThinkClassifier: 'heuristic' }),
    fetchImpl: noFetch,
  });
  assert.equal(extraCalls, 0);
});

test('formatThinkingDecisionLabel renders concise toggle and effort labels', () => {
  assert.equal(
    formatThinkingDecisionLabel({ capabilityMode: 'toggle', thinkEnabled: true, level: 'medium' }),
    'Auto · Think'
  );
  assert.equal(
    formatThinkingDecisionLabel({ capabilityMode: 'toggle', thinkEnabled: false, level: 'off' }),
    'Auto · Direct'
  );
  assert.equal(
    formatThinkingDecisionLabel({ capabilityMode: 'levels', thinkEnabled: true, level: 'high' }),
    'Auto · High'
  );
  assert.equal(
    formatThinkingDecisionLabel({ capabilityMode: 'levels', thinkEnabled: true, level: 'medium' }),
    'Auto · Med'
  );
  assert.equal(
    formatThinkingDecisionLabel({ capabilityMode: 'levels', thinkEnabled: true, level: 'low' }),
    'Auto · Low'
  );
  assert.equal(
    formatThinkingDecisionLabel({ capabilityMode: 'levels', thinkEnabled: true, level: 'minimal' }),
    'Auto · Min'
  );
  assert.equal(
    formatThinkingDecisionLabel({ capabilityMode: 'levels', thinkEnabled: false, level: 'off' }),
    'Auto · Direct'
  );
});

test('confidence band fast-skips obvious extremes while keeping tricky prompts in AI band', async () => {
  resetAutoThinkProbeCacheForTests();
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    return jsonResponse({ message: { content: '1' } });
  };

  // Clear simple lookup -> 0 calls
  const low = await resolveAutoThinkingAsync({
    promptText: 'What is the capital of France?',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'qwen3:8b',
    settings: makeSettings(),
    fetchImpl,
  });
  assert.equal(low.thinkEnabled, false);
  assert.equal(low.decision?.source, 'fast_path');
  assert.equal(low.decision?.latencyMs, 0);
  assert.equal(calls, 0);

  // Clear high-complexity prompt -> 0 calls
  const high = await resolveAutoThinkingAsync({
    promptText: 'Prove linearizability for this consensus deadlock and analyze its time complexity.',
    capability: CLAUDE_CAP,
    model: 'claude-sonnet-4',
    settings: makeSettings(),
    fetchImpl,
  });
  assert.equal(high.level, 'high');
  assert.equal(high.decision?.source, 'fast_path');
  assert.equal(high.decision?.latencyMs, 0);
  assert.equal(calls, 0);

  // Tricky prompts stay inside the AI band and invoke the classifier
  for (const tricky of [
    'A bat and ball cost $1.10; bat costs $1 more than ball. Ball cost?',
    "How many r's are in strawberry?",
    '9.11 vs 9.9',
  ]) {
    const prevCalls: number = calls;
    const res = await resolveAutoThinkingAsync({
      promptText: tricky,
      capability: TOGGLE_THINKING_CAPABILITY,
      model: 'qwen3:8b',
      settings: makeSettings(),
      fetchImpl,
    });
    assert.equal(calls, prevCalls + 1, `expected AI probe for "${tricky}"`);
    assert.equal(res.thinkEnabled, true);
    assert.equal(res.decision?.source, 'active_model');
  }
});

test('merged System One probabilities resolve toggle and multi-level models with zero extra calls', async () => {
  resetAutoThinkProbeCacheForTests();
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    throw new Error('should not fetch');
  };

  const toggleBalanced = await resolveAutoThinkingAsync({
    promptText: 'Compare solar and wind energy trade-offs',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'qwen3:8b',
    settings: makeSettings({ autoThinkSensitivity: 'balanced' }),
    precomputedThinkingProbabilities: { off: 0.2, low: 0.4, medium: 0.3, high: 0.1 }, // pThink = 0.54
    fetchImpl,
  });
  assert.equal(toggleBalanced.thinkEnabled, true);
  assert.equal(toggleBalanced.decision?.source, 'decision_model');
  assert.equal(toggleBalanced.decision?.latencyMs, 0);

  const toggleConservative = await resolveAutoThinkingAsync({
    promptText: 'Compare solar and wind energy trade-offs',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'qwen3:8b',
    settings: makeSettings({ autoThinkSensitivity: 'conservative' }),
    precomputedThinkingProbabilities: { off: 0.2, low: 0.4, medium: 0.3, high: 0.1 }, // 0.54 < 0.58
    fetchImpl,
  });
  assert.equal(toggleConservative.thinkEnabled, false);
  assert.equal(toggleConservative.decision?.source, 'decision_model');

  const levelsHigh = await resolveAutoThinkingAsync({
    promptText: 'Design a distributed lock',
    capability: CLAUDE_CAP,
    model: 'claude-sonnet-4',
    settings: makeSettings(),
    precomputedThinkingProbabilities: { off: 0, low: 0.05, medium: 0.15, high: 0.8 },
    fetchImpl,
  });
  assert.equal(levelsHigh.level, 'high');
  assert.equal(levelsHigh.decision?.source, 'decision_model');
  assert.equal(levelsHigh.decision?.latencyMs, 0);
  assert.equal(calls, 0);
});

test('cloud fast-sibling probing targets cheap siblings and remembers unavailable siblings', async () => {
  resetAutoThinkProbeCacheForTests();
  const seenBodies: Array<Record<string, unknown>> = [];
  const makeCloudFetch = (replyText: string): typeof fetch => async (_url, init) => {
    seenBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
    return jsonResponse({ choices: [{ message: { content: replyText } }] });
  };

  // Gemini 4 Hydrogen -> gemini-3.5-flash-lite
  const gemRes = await resolveAutoThinkingAsync({
    promptText: 'How many r letters are in strawberry?',
    capability: resolveModelThinkingCapability({ model: 'gemini-4-hydrogen' }),
    model: 'gemini-4-hydrogen',
    settings: makeSettings({ provider: 'cloud', cloudProvider: 'gemini' }),
    fetchImpl: makeCloudFetch('2'),
  });
  assert.equal(seenBodies[0].model, 'gemini-3.5-flash-lite');
  assert.equal(seenBodies[0].max_tokens, 8);
  assert.equal(seenBodies[0].thinking_level, 'off');
  assert.equal(gemRes.level, 'high');
  assert.equal(gemRes.decision?.source, 'active_model');

  // Anthropic Opus 4.1 -> claude-3-5-haiku-latest
  const claudeRes = await resolveAutoThinkingAsync({
    promptText: '9.11 vs 9.9 which is bigger?',
    capability: CLAUDE_CAP,
    model: 'claude-opus-4-1',
    settings: makeSettings({ provider: 'cloud', cloudProvider: 'anthropic' }),
    fetchImpl: makeCloudFetch('1'),
  });
  assert.equal(seenBodies[1].model, 'claude-3-5-haiku-latest');
  assert.equal(seenBodies[1].max_tokens, 8);
  assert.equal(seenBodies[1].thinking_level, 'off');
  assert.equal(claudeRes.level, 'low');

  // OpenAI o4-mini -> gpt-4.1-mini; if sibling fails with 404, remember failure and skip on next turn
  const o4Calls: string[] = [];
  const failingO4Fetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    o4Calls.push(String(body.model));
    return jsonResponse({ error: 'model not found' }, 404);
  };
  const firstO4 = await resolveAutoThinkingAsync({
    promptText: 'How many r letters are in strawberry?',
    capability: resolveModelThinkingCapability({ model: 'o4-mini' }),
    model: 'o4-mini',
    settings: makeSettings({ provider: 'cloud', cloudProvider: 'openai' }),
    fetchImpl: failingO4Fetch,
  });
  assert.deepEqual(o4Calls, ['gpt-4.1-mini']);
  assert.equal(firstO4.decision?.source, 'heuristic');

  // Subsequent turn skips unavailable gpt-4.1-mini (and o4-mini itself isn't disableable)
  await resolveAutoThinkingAsync({
    promptText: 'Compare monolith vs microservices',
    capability: resolveModelThinkingCapability({ model: 'o4-mini' }),
    model: 'o4-mini',
    settings: makeSettings({ provider: 'cloud', cloudProvider: 'openai' }),
    fetchImpl: failingO4Fetch,
  });
  assert.deepEqual(o4Calls, ['gpt-4.1-mini']);

  // Disableable model falls back to active model when fast sibling returns empty
  const fallbackModels: string[] = [];
  const fallbackRes = await resolveAutoThinkingAsync({
    promptText: 'Compare monolith vs microservices',
    capability: CLAUDE_CAP,
    model: 'claude-sonnet-4',
    settings: makeSettings({ provider: 'cloud', cloudProvider: 'anthropic' }),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      fallbackModels.push(String(body.model));
      if (body.model === 'claude-3-5-haiku-latest') {
        return jsonResponse({ choices: [{ message: { content: '' } }] });
      }
      return jsonResponse({ choices: [{ message: { content: '2' } }] });
    },
  });
  assert.deepEqual(fallbackModels, ['claude-3-5-haiku-latest', 'claude-sonnet-4']);
  assert.equal(fallbackRes.level, 'medium');
  assert.equal(fallbackRes.decision?.source, 'active_model');
});

test('LRU cache reuses identical AI classification with zero extra requests and latencyMs=0', async () => {
  resetAutoThinkProbeCacheForTests();
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    return jsonResponse({ message: { content: '1' } });
  };

  const first = await resolveAutoThinkingAsync({
    promptText: 'How many r letters are in strawberry?',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'qwen3:8b',
    settings: makeSettings(),
    fetchImpl,
  });
  const second = await resolveAutoThinkingAsync({
    promptText: 'How many r letters are in strawberry?',
    capability: TOGGLE_THINKING_CAPABILITY,
    model: 'qwen3:8b',
    settings: makeSettings(),
    fetchImpl,
  });

  assert.equal(calls, 1);
  assert.equal(first.thinkEnabled, true);
  assert.equal(second.thinkEnabled, true);
  assert.equal(second.decision?.source, 'active_model');
  assert.equal(second.decision?.latencyMs, 0);
});

