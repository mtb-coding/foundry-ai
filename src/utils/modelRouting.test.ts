import test from 'node:test';
import assert from 'node:assert/strict';
import type { OllamaModelInfo } from '../types/harness';
import {
  buildLocalRoutingCandidates,
  buildOllamaDecisionRequestPayload,
  buildOllamaSystemOneRequestPayload,
  evaluateHeuristicRouting,
  evaluateRoutingDecision,
  formatOllamaDecisionModelId,
  isLikelyLocalDecisionModel,
  isOllamaSystemOneDecisionModel,
  parseDecisionModelSpec,
  parseOllamaDecisionResponse,
  parseOllamaSystemOneResponse,
  parseParameterBillions,
  resolveRoutedModel,
} from './modelRouting';

const SAMPLE_MODELS: OllamaModelInfo[] = [
  {
    name: 'llama3.3:70b',
    sizeBytes: 42e9,
    parameterSize: '70B',
    quantization: 'Q4_K_M',
    family: 'llama',
  },
  {
    name: 'qwen2.5-coder:32b',
    sizeBytes: 19e9,
    parameterSize: '32B',
    quantization: 'Q4_K_M',
    family: 'qwen2',
  },
  {
    name: 'deepseek-r1:14b',
    sizeBytes: 9e9,
    parameterSize: '14B',
    quantization: 'Q4_K_M',
    family: 'qwen2',
    isReasoning: true,
  },
  {
    name: 'gemma3:12b',
    sizeBytes: 7.5e9,
    parameterSize: '12B',
    quantization: 'Q4_K_M',
    family: 'gemma3',
    isVision: true,
  },
  {
    name: 'llama3.2:3b',
    sizeBytes: 2e9,
    parameterSize: '3B',
    quantization: 'Q4_K_M',
    family: 'llama',
  },
];

const ROUTING_SETTINGS = {
  provider: 'ollama' as const,
  modelRouting: {
    enabled: true,
    decisionModel: 'gemini-decision-2' as const,
    fastModel: 'llama3.2:3b',
    codingModel: 'qwen2.5-coder:32b',
    reasoningModel: 'deepseek-r1:14b',
    visionModel: 'gemma3:12b',
    confidenceThreshold: 0.55,
    tieMargin: 0.12,
    ambiguityPolicy: 'ask_user' as const,
  },
};

test('parseParameterBillions parses B and M suffixes from metadata or model slugs', () => {
  assert.equal(parseParameterBillions('32B', ''), 32);
  assert.equal(parseParameterBillions('', 'deepseek-r1:14.8b'), 14.8);
  assert.equal(parseParameterBillions('500M', ''), 0.5);
  assert.equal(parseParameterBillions('', 'custom-model'), 0);
});

test('resolveRoutedModel supports reasoning lane in addition to fast, coding, and vision', () => {
  const res = resolveRoutedModel({
    task: 'reasoning',
    activeModel: 'llama3.3:70b',
    settings: ROUTING_SETTINGS,
    availableModels: SAMPLE_MODELS,
  });
  assert.equal(res.routed, true);
  assert.equal(res.model, 'deepseek-r1:14b');
});

test('buildLocalRoutingCandidates omits vision on text-only turns and includes general fallback', () => {
  const textOnly = buildLocalRoutingCandidates({
    activeModel: 'llama3.3:70b',
    settings: ROUTING_SETTINGS,
    availableModels: SAMPLE_MODELS,
    hasImages: false,
  });
  assert.deepEqual(
    textOnly.map((c) => c.key),
    ['coding', 'reasoning', 'fast', 'general']
  );

  const withImages = buildLocalRoutingCandidates({
    activeModel: 'llama3.3:70b',
    settings: ROUTING_SETTINGS,
    availableModels: SAMPLE_MODELS,
    hasImages: true,
  });
  assert.deepEqual(
    withImages.map((c) => c.key),
    ['coding', 'reasoning', 'vision', 'fast', 'general']
  );
});

test('evaluateRoutingDecision routes cleanly when one specialist clearly wins', () => {
  const candidates = buildLocalRoutingCandidates({
    activeModel: 'llama3.3:70b',
    settings: ROUTING_SETTINGS,
    availableModels: SAMPLE_MODELS,
    hasImages: false,
  });

  const outcome = evaluateRoutingDecision({
    probabilities: { coding: 0.86, reasoning: 0.08, fast: 0.02, general: 0.04 },
    needsSpecialistProbability: 0.94,
    candidates,
    activeModel: 'llama3.3:70b',
    confidenceThreshold: 0.55,
    tieMargin: 0.12,
    ambiguityPolicy: 'ask_user',
    decisionModel: 'gemini-decision-2',
  });

  assert.equal(outcome.status, 'routed');
  assert.equal(outcome.routed, true);
  assert.equal(outcome.isAmbiguous, false);
  assert.equal(outcome.selectedModel, 'qwen2.5-coder:32b');
  assert.equal(outcome.selectedTask, 'coding');
});

test('evaluateRoutingDecision detects exact 2-way tie and asks user without alphabetical bias', () => {
  const candidates = buildLocalRoutingCandidates({
    activeModel: 'llama3.3:70b',
    settings: ROUTING_SETTINGS,
    availableModels: SAMPLE_MODELS,
    hasImages: false,
  });

  const outcome = evaluateRoutingDecision({
    probabilities: { coding: 0.47, reasoning: 0.47, fast: 0.02, general: 0.04 },
    needsSpecialistProbability: 0.91,
    candidates,
    activeModel: 'llama3.3:70b',
    confidenceThreshold: 0.55,
    tieMargin: 0.12,
    ambiguityPolicy: 'ask_user',
    decisionModel: 'gemini-decision-2',
  });

  assert.equal(outcome.status, 'needs_disambiguation');
  assert.equal(outcome.isAmbiguous, true);
  assert.equal(outcome.ambiguityKind, 'exact_tie');
  assert.equal(outcome.tiedContenders.length, 2);
  assert.deepEqual(
    outcome.tiedContenders.map((c) => c.task).sort(),
    ['coding', 'reasoning']
  );
});

test('evaluateRoutingDecision handles close-margin ambiguity across all 3 policies cleanly', () => {
  const candidates = buildLocalRoutingCandidates({
    activeModel: 'llama3.3:70b',
    settings: ROUTING_SETTINGS,
    availableModels: SAMPLE_MODELS,
    hasImages: false,
  });

  // Margin is 0.06 (< tieMargin 0.12)
  const probs = { reasoning: 0.48, coding: 0.42, fast: 0.05, general: 0.05 };

  const askOutcome = evaluateRoutingDecision({
    probabilities: probs,
    candidates,
    activeModel: 'llama3.3:70b',
    confidenceThreshold: 0.55,
    tieMargin: 0.12,
    ambiguityPolicy: 'ask_user',
    decisionModel: 'gemini-decision-2',
  });
  assert.equal(askOutcome.status, 'needs_disambiguation');
  assert.equal(askOutcome.ambiguityKind, 'close_margin');
  assert.equal(askOutcome.tiedContenders.length, 2);

  const fallbackOutcome = evaluateRoutingDecision({
    probabilities: probs,
    candidates,
    activeModel: 'llama3.3:70b',
    confidenceThreshold: 0.55,
    tieMargin: 0.12,
    ambiguityPolicy: 'fallback_active',
    decisionModel: 'gemini-decision-2',
  });
  assert.equal(fallbackOutcome.status, 'ambiguous_resolved');
  assert.equal(fallbackOutcome.selectedModel, 'llama3.3:70b');
  assert.equal(fallbackOutcome.routed, false);

  const strongerOutcome = evaluateRoutingDecision({
    probabilities: probs,
    candidates,
    activeModel: 'llama3.3:70b',
    confidenceThreshold: 0.55,
    tieMargin: 0.12,
    ambiguityPolicy: 'prefer_stronger',
    decisionModel: 'gemini-decision-2',
  });
  assert.equal(strongerOutcome.status, 'ambiguous_resolved');
  // qwen2.5-coder:32b (32B) beats deepseek-r1:14b (14B) deterministically by model capacity
  assert.equal(strongerOutcome.selectedModel, 'qwen2.5-coder:32b');
  assert.equal(strongerOutcome.routed, true);
});

test('evaluateRoutingDecision collapses two lanes mapped to the same local model without false ambiguity', () => {
  const sharedSettings = {
    provider: 'ollama' as const,
    modelRouting: {
      enabled: true,
      codingModel: 'qwen2.5-coder:32b',
      reasoningModel: 'qwen2.5-coder:32b',
      fastModel: 'llama3.2:3b',
      ambiguityPolicy: 'ask_user' as const,
    },
  };
  const candidates = buildLocalRoutingCandidates({
    activeModel: 'llama3.3:70b',
    settings: sharedSettings,
    availableModels: SAMPLE_MODELS,
    hasImages: false,
  });

  const outcome = evaluateRoutingDecision({
    probabilities: { coding: 0.45, reasoning: 0.45, fast: 0.05, general: 0.05 },
    candidates,
    activeModel: 'llama3.3:70b',
    decisionModel: 'gemini-decision-2',
  });

  // 0.45 + 0.45 = 0.90 combined probability for qwen2.5-coder:32b -> clear confident route!
  assert.equal(outcome.status, 'routed');
  assert.equal(outcome.isAmbiguous, false);
  assert.equal(outcome.selectedModel, 'qwen2.5-coder:32b');
});

test('evaluateHeuristicRouting handles clear prompts and detects mixed coding+reasoning ties cleanly', () => {
  const heuristicSettings = {
    provider: 'ollama' as const,
    modelRouting: {
      ...ROUTING_SETTINGS.modelRouting,
      decisionModel: '' as const,
    },
  };

  const pureCode = evaluateHeuristicRouting({
    promptText: 'Refactor src/App.tsx to fix the React useEffect stale closure bug and add unit tests',
    hasImages: false,
    activeModel: 'llama3.3:70b',
    settings: heuristicSettings,
    availableModels: SAMPLE_MODELS,
  });
  assert.equal(pureCode.status, 'routed');
  assert.equal(pureCode.selectedModel, 'qwen2.5-coder:32b');

  const pureQuick = evaluateHeuristicRouting({
    promptText: 'Translate good morning into Japanese',
    hasImages: false,
    activeModel: 'llama3.3:70b',
    settings: heuristicSettings,
    availableModels: SAMPLE_MODELS,
  });
  assert.equal(pureQuick.status, 'routed');
  assert.equal(pureQuick.selectedModel, 'llama3.2:3b');

  const tiedMixed = evaluateHeuristicRouting({
    promptText:
      'Debug this TypeScript concurrency race condition in queue.ts and formally prove its asymptotic time complexity and linearizability trade-offs',
    hasImages: false,
    activeModel: 'llama3.3:70b',
    settings: heuristicSettings,
    availableModels: SAMPLE_MODELS,
  });
  assert.equal(tiedMixed.status, 'needs_disambiguation');
  assert.equal(tiedMixed.isAmbiguous, true);
  assert.deepEqual(
    tiedMixed.tiedContenders.map((c) => c.task).sort(),
    ['coding', 'reasoning']
  );
});

test('parseDecisionModelSpec and isLikelyLocalDecisionModel classify heuristics, local Ollama, and cloud models', () => {
  assert.deepEqual(parseDecisionModelSpec(''), {
    kind: 'heuristic',
    model: '',
    displayLabel: 'Local heuristics',
  });
  assert.deepEqual(parseDecisionModelSpec(formatOllamaDecisionModelId('arch-router:1.5b')), {
    kind: 'ollama',
    model: 'arch-router:1.5b',
    displayLabel: 'arch-router:1.5b (Ollama)',
  });
  assert.deepEqual(parseDecisionModelSpec('qwen2.5:1.5b'), {
    kind: 'ollama',
    model: 'qwen2.5:1.5b',
    displayLabel: 'qwen2.5:1.5b (Ollama)',
  });
  assert.deepEqual(parseDecisionModelSpec('gemini-decision-2'), {
    kind: 'gemini',
    model: 'gemini-decision-2',
    displayLabel: 'gemini-decision-2',
  });

  assert.equal(isLikelyLocalDecisionModel({ name: 'arch-router:1.5b', parameterSize: '1.5B' }), 'dedicated');
  assert.equal(isLikelyLocalDecisionModel({ name: 'functiongemma:latest', parameterSize: '270M' }), 'dedicated');
  assert.equal(isLikelyLocalDecisionModel({ name: 'llama3.2:3b', parameterSize: '3B' }), 'lightweight');
  assert.equal(isLikelyLocalDecisionModel({ name: 'llama3.3:70b', parameterSize: '70B' }), null);
});

test('buildOllamaDecisionRequestPayload builds strict JSON schema and only sends think:false for thinking models', () => {
  const candidates = buildLocalRoutingCandidates({
    activeModel: 'llama3.3:70b',
    settings: ROUTING_SETTINGS,
    availableModels: SAMPLE_MODELS,
    hasImages: false,
  });

  const nonThinkingPayload = buildOllamaDecisionRequestPayload({
    model: 'arch-router:1.5b',
    promptText: 'Fix TypeScript bug',
    candidates,
  });
  assert.equal(nonThinkingPayload.model, 'arch-router:1.5b');
  assert.equal(nonThinkingPayload.stream, false);
  assert.equal('think' in nonThinkingPayload, false);
  assert.equal(typeof nonThinkingPayload.format, 'object');

  const thinkingPayload = buildOllamaDecisionRequestPayload({
    model: 'deepseek-r1:14b',
    promptText: 'Fix TypeScript bug',
    candidates,
  });
  assert.equal(thinkingPayload.think, false);
});

test('parseOllamaDecisionResponse handles structured scores, 0-100 percentages, ties, logprobs, and bare router keys', () => {
  const keys = ['coding', 'reasoning', 'fast', 'general'];

  // 1. Structured JSON with exact tie
  const tiedScores = parseOllamaDecisionResponse(
    JSON.stringify({
      scores: { coding: 0.45, reasoning: 0.45, fast: 0.05, general: 0.05 },
      needs_specialist: 0.92,
    }),
    keys
  );
  assert.equal(tiedScores.ok, true);
  if (tiedScores.ok) {
    assert.ok(Math.abs(tiedScores.probabilities.coding - 0.45) < 1e-6);
    assert.ok(Math.abs(tiedScores.probabilities.reasoning - 0.45) < 1e-6);
    assert.equal(tiedScores.needsSpecialistProbability, 0.92);
  }

  // 2. Flat 0-100 percentage map wrapped in <think> + code fence
  const fencedFlat = parseOllamaDecisionResponse(
    '<think>Analyzing...</think>\n```json\n{"coding": 80, "reasoning": 10, "fast": 5, "general": 5}\n```',
    keys
  );
  assert.equal(fencedFlat.ok, true);
  if (fencedFlat.ok) {
    assert.ok(Math.abs(fencedFlat.probabilities.coding - 0.8) < 1e-6);
  }

  // 3. Explicit multi-choice tie from custom router model
  const explicitTie = parseOllamaDecisionResponse(
    JSON.stringify({ choices: ['coding', 'reasoning'] }),
    keys
  );
  assert.equal(explicitTie.ok, true);
  if (explicitTie.ok) {
    assert.equal(explicitTie.probabilities.coding, 0.5);
    assert.equal(explicitTie.probabilities.reasoning, 0.5);
  }

  // 4. Single choice with real logprobs calibration
  const withLogprobs = parseOllamaDecisionResponse(
    'coding',
    keys,
    [
      {
        token: 'coding',
        logprob: Math.log(0.49),
        top_logprobs: [
          { token: 'coding', logprob: Math.log(0.49) },
          { token: 'reasoning', logprob: Math.log(0.48) },
          { token: 'general', logprob: Math.log(0.03) },
        ],
      },
    ]
  );
  assert.equal(withLogprobs.ok, true);
  if (withLogprobs.ok) {
    assert.ok(Math.abs(withLogprobs.probabilities.coding - 0.49) < 1e-6);
    assert.ok(Math.abs(withLogprobs.probabilities.reasoning - 0.48) < 1e-6);
  }

  // 5. Bare dual-key router text triggers tie
  const bareTie = parseOllamaDecisionResponse('tie: coding / reasoning', keys);
  assert.equal(bareTie.ok, true);
  if (bareTie.ok) {
    assert.equal(bareTie.probabilities.coding, 0.5);
    assert.equal(bareTie.probabilities.reasoning, 0.5);
  }

  // 6. Unrecognized garbage is rejected cleanly instead of fabricating scores
  const invalid = parseOllamaDecisionResponse('Sorry, I cannot help with that request today.', keys);
  assert.equal(invalid.ok, false);
});

test('Ollama native d3:2b System One decision models build /v1/systemone payloads and preserve ties cleanly', () => {
  assert.equal(isOllamaSystemOneDecisionModel('d3:2b'), true);
  assert.equal(isOllamaSystemOneDecisionModel('d3:4b'), true);
  assert.equal(isOllamaSystemOneDecisionModel('d3'), true);
  assert.equal(isOllamaSystemOneDecisionModel('qwen2.5:1.5b'), false);
  assert.equal(isLikelyLocalDecisionModel({ name: 'd3:2b', parameterSize: '2B' }), 'systemone');

  const candidates = buildLocalRoutingCandidates({
    activeModel: 'llama3.3:70b',
    settings: ROUTING_SETTINGS,
    availableModels: SAMPLE_MODELS,
    hasImages: true,
  });

  const payload = buildOllamaSystemOneRequestPayload({
    model: 'd3:2b',
    promptText: 'Debug queue.ts and prove complexity',
    hasImages: true,
    imagePreviews: [{ base64: 'data:image/png;base64,AAAA', mimeType: 'image/png' }],
    candidates,
  });
  assert.equal(payload.model, 'd3:2b');
  assert.deepEqual(payload.images, ['AAAA']);
  assert.equal((payload.questions as Record<string, { type: string }>).route_lane.type, 'choice');
  assert.equal((payload.questions as Record<string, { type: string }>).needs_specialist.type, 'noul');

  // Simulated d3:2b System One response with a near-tie between coding & reasoning
  const parsed = parseOllamaSystemOneResponse(
    {
      model: 'd3:2b',
      answers: {
        route_lane: {
          type: 'choice',
          choice: 'coding',
          probabilities: { coding: 0.47, reasoning: 0.46, vision: 0.03, fast: 0.02, general: 0.02 },
          confidence: 0.48,
        },
        needs_specialist: {
          type: 'noul',
          noul: 0.94,
        },
      },
    },
    candidates.map((c) => c.key)
  );
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.needsSpecialistProbability, 0.94);
    const outcome = evaluateRoutingDecision({
      probabilities: parsed.probabilities,
      confidence: parsed.confidence,
      needsSpecialistProbability: parsed.needsSpecialistProbability,
      candidates,
      activeModel: 'llama3.3:70b',
      ambiguityPolicy: 'ask_user',
      decisionModel: 'ollama:d3:2b',
    });
    assert.equal(outcome.status, 'needs_disambiguation');
    assert.equal(outcome.ambiguityKind, 'exact_tie');
    assert.deepEqual(
      outcome.tiedContenders.map((c) => c.task).sort(),
      ['coding', 'reasoning']
    );
  }
});

test('Ollama System One supports optional merged thinking_depth question and response parsing', () => {
  const candidates = buildLocalRoutingCandidates({
    activeModel: 'llama3.3:70b',
    settings: {
      provider: 'ollama',
      modelRouting: {
        enabled: true,
        decisionModel: 'ollama:d3:4b',
        codingModel: 'qwen2.5-coder:32b',
      },
    },
  });

  const withoutDepth = buildOllamaSystemOneRequestPayload({
    model: 'd3:4b',
    promptText: 'Compare sorting algorithms',
    candidates,
  });
  assert.equal('thinking_depth' in (withoutDepth.questions as Record<string, unknown>), false);

  const withDepth = buildOllamaSystemOneRequestPayload({
    model: 'd3:4b',
    promptText: 'Compare sorting algorithms',
    candidates,
    includeThinkingDepth: true,
  });
  const depthQuestion = (withDepth.questions as Record<string, { type: string; criteria: Record<string, string> }>).thinking_depth;
  assert.equal(depthQuestion.type, 'choice');
  assert.deepEqual(Object.keys(depthQuestion.criteria).sort(), ['high', 'low', 'medium', 'off']);

  const parsedMap = parseOllamaSystemOneResponse(
    {
      answers: {
        route_lane: { type: 'choice', probabilities: { coding: 0.8, general: 0.2 } },
        thinking_depth: {
          type: 'choice',
          probabilities: { off: 0.1, low: 0.2, medium: 0.5, high: 0.2 },
        },
      },
    },
    candidates.map((c) => c.key)
  );
  assert.equal(parsedMap.ok, true);
  if (parsedMap.ok) {
    assert.ok(parsedMap.thinkingDepthProbabilities);
    assert.equal(parsedMap.thinkingDepthProbabilities.medium, 0.5);
    assert.equal(parsedMap.thinkingDepthProbabilities.high, 0.2);
  }

  const parsedChoice = parseOllamaSystemOneResponse(
    {
      answers: {
        route_lane: { type: 'choice', choice: 'coding', confidence: 0.9 },
        thinking_depth: { type: 'choice', choice: 'high', confidence: 0.7 },
      },
    },
    candidates.map((c) => c.key)
  );
  assert.equal(parsedChoice.ok, true);
  if (parsedChoice.ok) {
    assert.ok(parsedChoice.thinkingDepthProbabilities);
    assert.ok(Math.abs(parsedChoice.thinkingDepthProbabilities.high - 0.7) < 1e-6);
    assert.ok(Math.abs(parsedChoice.thinkingDepthProbabilities.low - 0.1) < 1e-6);
  }
});
