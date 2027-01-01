import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STANDARD_STARTING_FEN,
  applyChessMoves,
  buildChessboardFromToolArgs,
  computeMaterialBalance,
  detectPositionStatus,
  parseArrows,
  parseFen,
  parseHighlights,
  parseLastMove,
  renderChessboardAscii,
  renderChessboardSvg,
  serializeFen,
} from './chessboard';
import {
  collectUnlockedDeferredToolsFromMessages,
  executeWorkspaceTool,
  filterActiveAgentTools,
  runLiveOllamaAgentLoop,
} from './agentRunner';
import { isParallelReadOnlyTool } from './toolExecutionPlanner';
import { buildAgentActivityTimeline } from './agentActivityTimeline';
import { formatConversationAsMarkdown } from './conversationExport';
import type { ChatMessage, InferenceSettings, StudioSession } from '../types/harness';

test('parseFen accepts starting, full 6-field, and tolerant piece-only FENs and rejects malformed ones', () => {
  const start = parseFen(STANDARD_STARTING_FEN);
  assert.equal(start.ok, true);
  if (start.ok) {
    assert.equal(serializeFen(start.state), STANDARD_STARTING_FEN);
    assert.equal(computeMaterialBalance(start.state.board), 0);
  }

  // Piece-only FEN infers turn=w and sensible castling rights
  const partial = parseFen('r3k2r/8/8/8/8/8/8/R3K2R');
  assert.equal(partial.ok, true);
  if (partial.ok) {
    assert.equal(partial.state.turn, 'w');
    assert.deepEqual(partial.state.castling, { K: true, Q: true, k: true, q: true });
    assert.equal(partial.state.fullmove, 1);
  }

  assert.equal(parseFen('8/8/8/8/8/8/8').ok, false, 'wrong rank count');
  assert.equal(parseFen('8/8/8/8/8/8/8/7').ok, false, 'wrong square sum');
  assert.equal(parseFen('8/8/8/8/8/8/8/7X').ok, false, 'invalid piece character');
  assert.equal(parseFen('8/8/8/8/8/8/8/8 x').ok, false, 'invalid side to move');
});

test('SAN replay handles Ruy Lopez, captures, castling, en passant, promotion, and disambiguation', () => {
  const start = parseFen(STANDARD_STARTING_FEN);
  assert.equal(start.ok, true);
  if (!start.ok) return;

  // Ruy Lopez opening
  const ruy = applyChessMoves(start.state, '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O');
  assert.equal(ruy.ok, true);
  if (ruy.ok) {
    assert.equal(ruy.result.history.length, 10); // ply 0 + 9 plies
    assert.equal(ruy.result.lastMove?.from, 'e1');
    assert.equal(ruy.result.lastMove?.to, 'g1');
    assert.equal(ruy.result.finalState.board[7][6], 'K');
    assert.equal(ruy.result.finalState.board[7][5], 'R');
    assert.match(ruy.result.pgn || '', /1\. e4 e5 2\. Nf3 Nc6 3\. Bb5 a6 4\. Ba4 Nf6 5\. O-O/);
  }

  // En passant capture + pawn capture
  const ep = applyChessMoves(start.state, '1. e4 d5 2. e5 f5 3. exf6');
  assert.equal(ep.ok, true);
  if (ep.ok) {
    // Black pawn on f5 must be removed by en passant
    assert.equal(ep.result.finalState.board[3][5], null);
    // White pawn lands on f6
    assert.equal(ep.result.finalState.board[2][5], 'P');
    assert.equal(ep.result.history[5].san, 'exf6');
  }

  // Queenside castling (O-O-O): d7 pawn blocks White's d1 rook from attacking d8
  const qCastlePos = parseFen('r3k2r/3p4/8/8/8/8/8/R3K2R w KQkq - 0 1');
  assert.equal(qCastlePos.ok, true);
  if (qCastlePos.ok) {
    const qc = applyChessMoves(qCastlePos.state, 'O-O-O O-O-O');
    assert.equal(qc.ok, true);
    if (qc.ok) {
      assert.equal(qc.result.finalState.board[7][2], 'K');
      assert.equal(qc.result.finalState.board[7][3], 'R');
      assert.equal(qc.result.finalState.board[0][2], 'k');
      assert.equal(qc.result.finalState.board[0][3], 'r');
    }
  }

  // Without a d-file blocker, White's d1 rook attacks d8 so Black cannot castle O-O-O
  const openDFile = parseFen('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  assert.equal(openDFile.ok, true);
  if (openDFile.ok) {
    const rejected = applyChessMoves(openDFile.state, 'O-O-O O-O-O');
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.match(rejected.error, /ply 2/i);
  }

  // File & rank disambiguation (Nbd2 and R1e2)
  const knightPos = parseFen('4k3/8/8/8/8/8/8/1N3N1K w - - 0 1');
  assert.equal(knightPos.ok, true);
  if (knightPos.ok) {
    const nb = applyChessMoves(knightPos.state, 'Nbd2');
    assert.equal(nb.ok, true);
    if (nb.ok) {
      assert.equal(nb.result.history[1].san, 'Nbd2');
      assert.equal(nb.result.finalState.board[6][3], 'N');
    }
  }

  const rookPos = parseFen('6k1/8/8/8/4R3/8/8/4R2K w - - 0 1');
  assert.equal(rookPos.ok, true);
  if (rookPos.ok) {
    const re = applyChessMoves(rookPos.state, 'R1e2');
    assert.equal(re.ok, true);
    if (re.ok) {
      assert.equal(re.result.history[1].san, 'R1e2');
      assert.equal(re.result.finalState.board[6][4], 'R');
    }
  }

  // Pawn promotion
  const promoPos = parseFen('7k/4P3/8/8/8/8/8/4K3 w - - 0 1');
  assert.equal(promoPos.ok, true);
  if (promoPos.ok) {
    const pr = applyChessMoves(promoPos.state, 'e8=Q+');
    assert.equal(pr.ok, true);
    if (pr.ok) {
      assert.equal(pr.result.finalState.board[0][4], 'Q');
      assert.equal(pr.result.history[1].san, 'e8=Q+');
      assert.equal(computeMaterialBalance(pr.result.finalState.board), 9);
    }
  }
});

test('Scholar mate, stalemate, and full PGN with headers/comments/variations/results work cleanly', () => {
  const start = parseFen(STANDARD_STARTING_FEN);
  assert.equal(start.ok, true);
  if (!start.ok) return;

  const fullPgn = [
    '[Event "Casual"]',
    '[White "Alice"]',
    '[Black "Bob"]',
    '',
    '1. e4 e5 {Open game} 2. Qh5 (2. Nf3 Nc6) 2... Nc6 3. Bc4 Nf6?? $4 4. Qxf7# 1-0',
  ].join('\n');

  const mate = applyChessMoves(start.state, fullPgn);
  assert.equal(mate.ok, true);
  if (mate.ok) {
    const status = detectPositionStatus(mate.result.finalState);
    assert.equal(status.isCheckmate, true);
    assert.equal(status.statusLabel, 'Checkmate · White wins');
    assert.equal(status.inCheckSquare, 'e8');
    assert.equal(mate.result.history[mate.result.history.length - 1].san, 'Qxf7#');
  }

  // Classic stalemate position: Black to move with king on h8 trapped by Q on g6 and K on f7
  const staleFen = parseFen('7k/5K2/6Q1/8/8/8/8/8 b - - 0 1');
  assert.equal(staleFen.ok, true);
  if (staleFen.ok) {
    const status = detectPositionStatus(staleFen.state);
    assert.equal(status.isStalemate, true);
    assert.equal(status.statusLabel, 'Stalemate · Draw');
  }
});

test('UCI replay and FEN + moves combined work, and illegal moves fail with clear errors', () => {
  const start = parseFen(STANDARD_STARTING_FEN);
  assert.equal(start.ok, true);
  if (!start.ok) return;

  const uci = applyChessMoves(start.state, 'e2e4 e7e5 g1f3 b8c6');
  assert.equal(uci.ok, true);
  if (uci.ok) {
    assert.equal(uci.result.pgn, '1. e4 e5 2. Nf3 Nc6');
    assert.equal(uci.result.history[4].uci, 'b8c6');
  }

  // Cannot castle through attacked square f1
  const attackedCastle = parseFen('4k3/8/8/8/2b5/8/8/4K2R w K - 0 1');
  assert.equal(attackedCastle.ok, true);
  if (attackedCastle.ok) {
    const res = applyChessMoves(attackedCastle.state, 'O-O');
    assert.equal(res.ok, false);
    if (!res.ok) assert.match(res.error, /ply 1/i);
  }

  // Pinned rook cannot leave king in check
  const pinned = parseFen('4k3/8/8/8/8/8/4R3/4K3 w - - 0 1');
  assert.equal(pinned.ok, true);
  if (pinned.ok) {
    const addBlackRook = parseFen('4r2k/8/8/8/8/8/4R3/4K3 w - - 0 1');
    assert.equal(addBlackRook.ok, true);
    if (addBlackRook.ok) {
      const illegal = applyChessMoves(addBlackRook.state, 'Ra2');
      assert.equal(illegal.ok, false);
      if (!illegal.ok) assert.match(illegal.error, /Illegal move/i);
    }
  }
});

test('annotations parse cleanly and SVG/ASCII exporters render valid output', () => {
  assert.deepEqual(parseLastMove('e2-e4'), { from: 'e2', to: 'e4' });
  assert.deepEqual(parseLastMove('e2e4'), { from: 'e2', to: 'e4' });
  assert.deepEqual(parseArrows(['e2e4', 'g1f3:green', { from: 'd2', to: 'd4', color: 'blue' }]), [
    { from: 'e2', to: 'e4', color: 'amber' },
    { from: 'g1', to: 'f3', color: 'green' },
    { from: 'd2', to: 'd4', color: 'blue' },
  ]);
  assert.deepEqual(parseHighlights(['e4', 'f7:red', { square: 'd5', color: 'green' }]), [
    { square: 'e4', color: 'amber' },
    { square: 'f7', color: 'red' },
    { square: 'd5', color: 'green' },
  ]);

  const built = buildChessboardFromToolArgs({
    title: "Scholar's Mate",
    moves: '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#',
    arrows: ['f7e8:red'],
    highlights: ['f7:red'],
    orientation: 'black',
    theme: 'emerald',
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;

  const svg = renderChessboardSvg(built.data);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 480 480"/);
  assert.match(svg, /<polygon points=/, 'should render arrowhead polygon');
  assert.match(svg, /url\(#cb-check\)/, 'should render check halo');
  assert.equal((svg.match(/fill="#eeeed2"|fill="#769656"|fill="#f6f67e"|fill="#baca44"/g) || []).length, 64);

  // Flipped orientation puts rank 1 at the top and files h..a at bottom
  const asciiBlack = renderChessboardAscii(built.data.fen, 'black');
  assert.match(asciiBlack, /^1  /);
  assert.match(asciiBlack, /h g f e d c b a$/);
});

test('render_chessboard tool integrates with load_tool gating, executeWorkspaceTool, planner, timeline, and export', async () => {
  for (const opts of [
    {},
    { workspaceToolsEnabled: false },
    { workspaceToolsEnabled: true },
    { workspaceReadOnly: true },
    { workspaceAccessDisabled: true },
  ]) {
    const defaultNames = filterActiveAgentTools(opts).map((t) => t.function.name);
    assert.equal(defaultNames.includes('load_tool'), true);
    assert.equal(defaultNames.includes('render_chessboard'), false);

    const unlockedNames = filterActiveAgentTools({
      ...opts,
      unlockedDeferredTools: ['render_chessboard'],
    }).map((t) => t.function.name);
    assert.equal(unlockedNames.includes('render_chessboard'), true);
  }
  assert.equal(isParallelReadOnlyTool('load_tool'), true);
  assert.equal(isParallelReadOnlyTool('render_chessboard'), true);

  // load_tool wildcard lists without unlocking
  const wildcardUnlocked: string[] = [];
  const listRes = await executeWorkspaceTool(
    'load_tool',
    { name: '*' },
    {
      files: {},
      artifactVersions: {},
      onUpsertFile: () => {},
      onUnlockDeferredTool: (name) => wildcardUnlocked.push(name),
    }
  );
  assert.equal(listRes.status, 'completed');
  assert.match(listRes.output, /render_chessboard/);
  assert.deepEqual(wildcardUnlocked, []);

  // load_tool accepts exact name or unique semantic fragment
  for (const query of ['render_chessboard', 'chess']) {
    const unlocked: string[] = [];
    const loadRes = await executeWorkspaceTool(
      'load_tool',
      { name: query },
      {
        files: {},
        artifactVersions: {},
        onUpsertFile: () => {},
        onUnlockDeferredTool: (name) => unlocked.push(name),
      }
    );
    assert.equal(loadRes.status, 'completed');
    assert.deepEqual(unlocked, ['render_chessboard']);
    assert.match(loadRes.output, /\bfen\b/);
    assert.match(loadRes.output, /\bmoves\b/);
  }

  // Unknown optional tool returns error
  const missingLoadRes = await executeWorkspaceTool(
    'load_tool',
    { name: 'unknown_widget' },
    { files: {}, artifactVersions: {}, onUpsertFile: () => {} }
  );
  assert.equal(missingLoadRes.status, 'error');
  assert.match(missingLoadRes.output, /Optional tool not found/i);

  const okRes = await executeWorkspaceTool(
    'render_chessboard',
    {
      title: 'Italian Game',
      moves: '1. e4 e5 2. Nf3 Nc6 3. Bc4',
      arrows: ['c4f7:green'],
      caption: 'Pressuring f7 early.',
    },
    { files: {}, artifactVersions: {}, onUpsertFile: () => {} }
  );
  assert.equal(okRes.status, 'completed');
  assert.ok(okRes.chessboard);
  assert.equal(okRes.chessboard.title, 'Italian Game');
  assert.equal(okRes.chessboard.history?.length, 6);

  const errRes = await executeWorkspaceTool(
    'render_chessboard',
    { moves: '1. e4 e5 2. Kf8' },
    { files: {}, artifactVersions: {}, onUpsertFile: () => {} }
  );
  assert.equal(errRes.status, 'error');
  assert.match(errRes.output, /Could not render chessboard/i);

  const timeline = buildAgentActivityTimeline({
    steps: [
      {
        id: 'load-1',
        name: 'load_tool',
        arguments: { name: 'render_chessboard' },
        status: 'completed',
        output: 'Unlocked optional tool: render_chessboard.',
      },
      {
        id: 'cb-1',
        name: 'render_chessboard',
        arguments: { title: 'Italian Game' },
        status: 'completed',
        output: okRes.output,
        chessboard: okRes.chessboard,
      },
    ],
  });
  const stepEntries = timeline.filter((e) => e.kind === 'step');
  assert.equal(stepEntries.length, 2);
  assert.equal(stepEntries[0].label, 'Loaded tool');
  assert.equal(stepEntries[0].detail, 'render_chessboard');
  assert.equal(stepEntries[1].label, 'Rendered chessboard');
  assert.equal(stepEntries[1].detail, 'Italian Game');

  // Sticky unlock detector reads completed load_tool and render_chessboard steps, ignores wildcard & unrelated
  assert.deepEqual(
    collectUnlockedDeferredToolsFromMessages([
      {
        id: 'u1',
        role: 'user',
        content: 'test',
        createdAt: 1,
      },
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        createdAt: 2,
        agentSteps: [
          {
            id: 's0',
            name: 'load_tool',
            arguments: { name: '*' },
            status: 'completed',
          },
          {
            id: 's1',
            name: 'get_current_time',
            arguments: {},
            status: 'completed',
          },
          {
            id: 's2',
            name: 'load_tool',
            arguments: { name: 'chessboard' },
            status: 'completed',
          },
        ],
      },
    ]),
    ['render_chessboard']
  );

  assert.deepEqual(
    collectUnlockedDeferredToolsFromMessages([
      {
        id: 'a2',
        role: 'assistant',
        content: '',
        createdAt: 3,
        agentSteps: [
          {
            id: 's3',
            name: 'render_chessboard',
            arguments: { moves: '1. e4' },
            status: 'completed',
          },
        ],
      },
    ]),
    ['render_chessboard']
  );

  const session: StudioSession = {
    id: 's1',
    title: 'Chess Study',
    updatedAt: 1,
    messages: [
      {
        id: 'm1',
        role: 'assistant',
        content: 'Here is the Italian Game.',
        createdAt: 1,
        agentSteps: [
          {
            id: 'cb-1',
            name: 'render_chessboard',
            arguments: { title: 'Italian Game' },
            status: 'completed',
            chessboard: okRes.chessboard,
          },
        ],
      },
    ],
    files: {},
    artifactVersions: {},
    model: 'qwen3:8b',
  };
  const md = formatConversationAsMarkdown(session);
  assert.match(md, /### Italian Game/);
  assert.match(md, /```text\n8  r \. b q k b n r/);
  assert.match(md, /FEN: `/);
  assert.match(md, /PGN: `1\. e4 e5 2\. Nf3 Nc6 3\. Bc4`/);
});

const TEST_LOOP_SETTINGS: InferenceSettings = {
  endpoint: 'http://127.0.0.1:11434',
  transport: 'proxy',
  demoMode: false,
  agentMode: true,
  maxAgentSteps: 6,
  requirePatchApproval: false,
  requireCommandApproval: true,
  requireDeleteApproval: true,
  autoVerifyEnabled: false,
  autoVerifyCommand: 'npm test',
  autoVerifyMaxRetries: 2,
  temperature: 0.4,
  topP: 0.9,
  topK: 40,
  numCtx: 32768,
  maxTokens: 4096,
  systemPreset: 'standard',
  customSystemPrompt: '',
  autoApplyFiles: true,
  autoOpenArtifact: true,
  embeddingModel: '',
  ragEnabled: false,
  ragTopK: 4,
  autoCompact: false,
  compactThresholdRatio: 0.72,
  memoryEnabled: false,
  webToolsEnabled: false,
  thinkEnabled: false,
  maxThinkingTokens: 0,
};

test('runLiveOllamaAgentLoop unlocks render_chessboard on demand mid-turn and keeps it sticky across follow-ups', async () => {
  const firstTurnToolSnapshots: string[][] = [];
  let turn1Round = 0;

  const firstHistory: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'Show me 1. e4 e5', createdAt: 1 },
  ];

  const firstResult = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: firstHistory,
    settings: TEST_LOOP_SETTINGS,
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async ({ tools }) => {
      firstTurnToolSnapshots.push(
        (tools || []).map((t) => (t as { function: { name: string } }).function.name)
      );
      turn1Round += 1;
      if (turn1Round === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [{ function: { name: 'load_tool', arguments: { name: 'render_chessboard' } } }],
          stats: {},
        };
      }
      if (turn1Round === 2) {
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              function: {
                name: 'render_chessboard',
                arguments: { moves: '1. e4 e5', title: 'King Pawn' },
              },
            },
          ],
          stats: {},
        };
      }
      return { text: 'Rendered the King Pawn opening.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  assert.equal(firstTurnToolSnapshots[0].includes('load_tool'), true);
  assert.equal(firstTurnToolSnapshots[0].includes('render_chessboard'), false);
  assert.equal(firstTurnToolSnapshots[1].includes('render_chessboard'), true);

  const boardStep = firstResult.steps.find((s) => s.name === 'render_chessboard');
  assert.ok(boardStep);
  assert.equal(boardStep.status, 'completed');
  assert.ok(boardStep.chessboard);
  assert.equal(boardStep.chessboard.title, 'King Pawn');

  // Follow-up turn starts with render_chessboard already unlocked in round 1
  const followUpToolSnapshots: string[][] = [];
  const followUpHistory: ChatMessage[] = [
    ...firstHistory,
    {
      id: 'a1',
      role: 'assistant',
      content: firstResult.text,
      createdAt: 2,
      agentSteps: firstResult.steps,
    },
    { id: 'u2', role: 'user', content: 'Now play 2. Nf3', createdAt: 3 },
  ];

  await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: followUpHistory,
    settings: TEST_LOOP_SETTINGS,
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async ({ tools }) => {
      followUpToolSnapshots.push(
        (tools || []).map((t) => (t as { function: { name: string } }).function.name)
      );
      return { text: 'Follow-up ready.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  assert.equal(followUpToolSnapshots[0].includes('render_chessboard'), true);
});

test('runLiveOllamaAgentLoop auto-unlocks render_chessboard when called directly before load_tool', async () => {
  const toolSnapshots: string[][] = [];
  let round = 0;

  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u1', role: 'user', content: '1. d4 d5', createdAt: 1 }],
    settings: TEST_LOOP_SETTINGS,
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async ({ tools }) => {
      toolSnapshots.push(
        (tools || []).map((t) => (t as { function: { name: string } }).function.name)
      );
      round += 1;
      if (round === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              function: {
                name: 'render_chessboard',
                arguments: { moves: '1. d4 d5' },
              },
            },
          ],
          stats: {},
        };
      }
      return { text: 'Done.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  assert.equal(toolSnapshots[0].includes('render_chessboard'), false);
  assert.equal(toolSnapshots[1].includes('render_chessboard'), true);

  const boardStep = result.steps.find((s) => s.name === 'render_chessboard');
  assert.ok(boardStep);
  assert.equal(boardStep.status, 'completed');
  assert.ok(boardStep.chessboard);
  assert.equal(boardStep.chessboard.history?.length, 3);
});
