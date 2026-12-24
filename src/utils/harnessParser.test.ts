import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHarnessSystemPrompt,
  buildHarnessTurnContext,
  estimateTokens,
  extractThinking,
  formatSystemPromptDateTime,
  getExtensionForArtifact,
  inferLanguageFromPath,
  isPythonLanguage,
  parseAssistantResponse,
} from './harnessParser';

test('extractThinking separates closed and streaming think blocks', () => {
  const closed = extractThinking('<think>Planning layout</think>\nHere is your component.');
  assert.equal(closed.thinking, 'Planning layout');
  assert.equal(closed.isThinking, false);
  assert.equal(closed.body, 'Here is your component.');

  const streaming = extractThinking('<think>Still reasoning about props');
  assert.equal(streaming.thinking, 'Still reasoning about props');
  assert.equal(streaming.isThinking, true);
  assert.equal(streaming.body, '');
});

test('parseAssistantResponse extracts artifacts, foundry_file tags, and annotated fences', () => {
  const raw = `<think>Design a clean counter</think>
I built the counter app and saved the helper utility.

<artifact id="counter-ui" type="react" title="Counter App" language="tsx">
export default function App() { return <div>Hi</div>; }
</artifact>

<foundry_file path="src/utils/math.ts">
export const add = (a: number, b: number) => a + b;
</foundry_file>

\`\`\`css:src/styles.css
body { margin: 0; }
\`\`\``;

  const parsed = parseAssistantResponse(raw);
  assert.equal(parsed.thinking, 'Design a clean counter');
  assert.equal(parsed.isThinking, false);
  assert.equal(parsed.artifacts.length, 1);
  assert.equal(parsed.artifacts[0].id, 'counter-ui');
  assert.equal(parsed.artifacts[0].type, 'react');
  assert.equal(parsed.artifacts[0].title, 'Counter App');
  assert.equal(parsed.artifacts[0].isStreaming, false);

  assert.equal(parsed.files.length, 2);
  assert.equal(parsed.files[0].path, 'src/utils/math.ts');
  assert.equal(parsed.files[0].language, 'typescript');
  assert.equal(parsed.files[1].path, 'src/styles.css');
  assert.equal(parsed.files[1].language, 'css');
});

test('parseAssistantResponse extracts files from preceding-line hints and first-line comments', () => {
  const raw = `Here are the files:

**src/server.py**
\`\`\`python
print("ok")
\`\`\`

\`\`\`ts
// src/utils/greet.ts
export const greet = () => "hi";
\`\`\``;

  const parsed = parseAssistantResponse(raw);
  assert.equal(parsed.files.length, 2);
  assert.equal(parsed.files[0].path, 'src/server.py');
  assert.equal(parsed.files[0].content, 'print("ok")');
  assert.equal(parsed.files[1].path, 'src/utils/greet.ts');
  assert.equal(parsed.files[1].content, 'export const greet = () => "hi";');
});

test('parseAssistantResponse extracts foundry_patch search/replace hunks', () => {
  const raw = `Updating counter:\n<foundry_patch path="src/App.tsx">\n<<<<<<< SEARCH\nconst x = 1;\n=======\nconst x = 2;\n>>>>>>> REPLACE\n</foundry_patch>`;
  const parsed = parseAssistantResponse(raw);
  assert.equal(parsed.patches.length, 1);
  assert.equal(parsed.patches[0].path, 'src/App.tsx');
  assert.equal(parsed.patches[0].hunks.length, 1);
  assert.equal(parsed.patches[0].hunks[0].replace, 'const x = 2;');
});

test('parseAssistantResponse marks unclosed streaming artifact as isStreaming=true', () => {
  const partial = `Building it now.\n<artifact id="live" type="html" title="Live Page">\n<div>Hello`;
  const parsed = parseAssistantResponse(partial);
  assert.equal(parsed.artifacts.length, 1);
  assert.equal(parsed.artifacts[0].isStreaming, true);
  assert.equal(parsed.artifacts[0].type, 'html');
  assert.match(parsed.artifacts[0].content, /<div>Hello/);
});

test('inferLanguageFromPath and estimateTokens behave deterministically', () => {
  assert.equal(inferLanguageFromPath('src/App.tsx'), 'tsx');
  assert.equal(inferLanguageFromPath('data/metrics.json'), 'json');
  assert.equal(estimateTokens(''), 0);
  assert.ok(estimateTokens('hello world test string') > 3);
});

test('buildHarnessSystemPrompt keeps workspace files out of static prompt while including embedding tool, memories, and compaction summary cleanly', () => {
  const prompt = buildHarnessSystemPrompt(
    'standard',
    '',
    {
      'src/App.tsx': {
        path: 'src/App.tsx',
        content: 'export default function App() {}',
        language: 'tsx',
        updatedAt: 1,
        createdBy: 'user',
      },
    },
    true,
    {
      activeEmbeddingModel: 'nomic-embed-text:latest',
      sessionId: 'sess-1',
      memoryEnabled: true,
      memories: [
        {
          id: 'mem-1',
          scope: 'global',
          title: 'Style Guide',
          content: 'Use strict TypeScript types.',
          createdAt: 1,
          updatedAt: 2,
          source: 'user',
        },
      ],
      compactedSummary: 'User set up Vite + Tailwind project.',
    }
  );
  assert.doesNotMatch(prompt, /src\/App\.tsx/);
  assert.match(prompt, /get_current_time/);
  assert.match(prompt, /list_files/);
  assert.match(prompt, /<artifact/);
  assert.match(prompt, /<foundry_file/);
  assert.match(prompt, /semantic_search \(embedding model: nomic-embed-text:latest\)/);
  assert.match(prompt, /<persistent_memory>/);
  assert.match(prompt, /Style Guide/);
  assert.match(prompt, /<compacted_history_summary>/);
  assert.doesNotMatch(prompt, /vibe-code/i);
});

test('extractThinking at end of stream keeps unclosed think body for artifact parsing', () => {
  const raw = 'Intro\n<think>Planning the script\n<artifact id="hello" type="code" title="Hello" language="python">\nprint("hi")';
  const streaming = extractThinking(raw);
  assert.equal(streaming.isThinking, true);
  assert.equal(streaming.body, 'Intro');
  assert.match(streaming.thinking || '', /Planning the script/);

  const finished = extractThinking(raw, { isFinal: true });
  assert.equal(finished.isThinking, false);
  assert.match(finished.thinking || '', /Planning the script/);
  assert.match(finished.body, /print\("hi"\)/);
  assert.match(finished.body, /<artifact/);
});

test('parseAssistantResponse on a finished unclosed think extracts artifacts and clears isStreaming', () => {
  const raw = `<think>I will write a small script
<artifact id="hello-py" type="code" title="Hello" language="python">
print("hello")
`;
  const streaming = parseAssistantResponse(raw);
  assert.equal(streaming.isThinking, true);
  assert.equal(streaming.artifacts.length, 0);

  const finished = parseAssistantResponse(raw, { isFinal: true });
  assert.equal(finished.isThinking, false);
  assert.match(finished.thinking || '', /small script/);
  assert.equal(finished.artifacts.length, 1);
  assert.equal(finished.artifacts[0].id, 'hello-py');
  assert.equal(finished.artifacts[0].isStreaming, false);
  assert.match(finished.artifacts[0].content, /print\("hello"\)/);
});
test('system prompt describes automatic semantic search even when agent tools are off', () => {
  const withoutAgent = buildHarnessSystemPrompt('standard', '', {}, false, {
    activeEmbeddingModel: 'nomic-embed-text:latest',
  });
  assert.match(withoutAgent, /Semantic search is enabled \(embedding model: nomic-embed-text:latest\)/);
  assert.match(withoutAgent, /<workspace_rag_context>/);
  assert.match(withoutAgent, /Treat those snippets as your search results/);
  assert.doesNotMatch(withoutAgent, /Agent Tools Enabled/);
  assert.doesNotMatch(withoutAgent, /You can also call the semantic_search tool/);

  const withAgent = buildHarnessSystemPrompt('standard', '', {}, true, {
    activeEmbeddingModel: 'nomic-embed-text:latest',
  });
  assert.match(withAgent, /Semantic search is enabled/);
  assert.match(withAgent, /You can also call the semantic_search tool/);
  assert.match(withAgent, /Agent Tools Enabled/);
  assert.match(withAgent, /delete_file/);
  assert.match(withAgent, /Use delete_file to remove a file inside the workspace/);
});


test('system prompt overflow notes differ between chat and Agent mode', () => {
  const memories = Array.from({ length: 40 }, (_, i) => ({
    id: `mem-${i}`,
    scope: 'global' as const,
    title: `Note ${i}`,
    content: `Stored memory ${i} is padded so the collection exceeds the prompt budget. `.repeat(3),
    createdAt: 1000 - i,
    updatedAt: 1000 - i,
    source: 'user' as const,
  }));
  const chat = buildHarnessSystemPrompt('standard', '', {}, false, {
    memories,
    sessionId: 'sess-1',
    memoryEnabled: true,
  });
  const agent = buildHarnessSystemPrompt('standard', '', {}, true, {
    memories,
    sessionId: 'sess-1',
    memoryEnabled: true,
  });
  assert.match(chat, /\d+ more saved memories not shown.\n<\/persistent_memory>/);
  assert.doesNotMatch(chat, /memory_read to search them/);
  assert.match(agent, /\d+ more saved memories not shown. Use memory_read to search them.\n<\/persistent_memory>/);
});

test('system prompt memory block is unchanged when memories fit', () => {
  const memories = [
    {
      id: 'mem-1',
      scope: 'global' as const,
      title: 'Style Guide',
      content: 'Use strict TypeScript types.',
      createdAt: 1,
      updatedAt: 2,
      source: 'user' as const,
    },
  ];
  const prompt = buildHarnessSystemPrompt('standard', '', {}, false, {
    memories,
    sessionId: 'sess-1',
    memoryEnabled: true,
  });
  assert.match(
    prompt,
    /<persistent_memory>\nSaved user & project memory across sessions:\n- \[global\] \*\*Style Guide\*\* \(id: mem-1\): Use strict TypeScript types.\n<\/persistent_memory>/
  );
  assert.doesNotMatch(prompt, /more saved memories/);
});

test('parseAssistantResponse extracts completed and streaming foundry_memory blocks', () => {
  const raw = `I will remember that.

<foundry_memory title="Package Manager" scope="global">
Always use pnpm instead of npm.
</foundry_memory>

<foundry_memory title="Current Refactor" scope="session">
Keep API routes under /api/v2.
</foundry_memory>`;

  const parsed = parseAssistantResponse(raw);
  assert.equal(parsed.memories.length, 2);
  assert.deepEqual(parsed.memories[0], {
    title: 'Package Manager',
    scope: 'global',
    content: 'Always use pnpm instead of npm.',
    isStreaming: false,
  });
  assert.deepEqual(parsed.memories[1], {
    title: 'Current Refactor',
    scope: 'session',
    content: 'Keep API routes under /api/v2.',
    isStreaming: false,
  });
  assert.equal(parsed.segments.filter((s) => s.kind === 'memory').length, 2);

  const partial = `Saving...\n<foundry_memory title="Default Scope">\nPrefer strict mode`;
  const streaming = parseAssistantResponse(partial);
  assert.equal(streaming.memories.length, 1);
  assert.equal(streaming.memories[0].scope, 'global');
  assert.equal(streaming.memories[0].isStreaming, true);

  const finalized = parseAssistantResponse(partial, { isFinal: true });
  assert.equal(finalized.memories[0].isStreaming, false);
});

test('buildHarnessSystemPrompt layers custom instructions on top of built-in tools, memory, and context', () => {
  const prompt = buildHarnessSystemPrompt(
    'custom',
    'Respond in concise bullet points and prefer Rust examples.',
    {
      'src/main.rs': {
        path: 'src/main.rs',
        content: 'fn main() {}',
        language: 'rust',
        updatedAt: 1,
        createdBy: 'user',
      },
    },
    true,
    {
      activeEmbeddingModel: 'nomic-embed-text:latest',
      sessionId: 'sess-custom',
      memoryEnabled: true,
      memories: [
        {
          id: 'mem-1',
          scope: 'global',
          title: 'Package Manager',
          content: 'Always use pnpm.',
          createdAt: 1,
          updatedAt: 2,
          source: 'user',
        },
      ],
      compactedSummary: 'Initialized Cargo workspace.',
    }
  );

  assert.match(prompt, /<custom_instructions>/);
  assert.match(prompt, /Respond in concise bullet points and prefer Rust examples\./);
  assert.match(prompt, /<artifact/);
  assert.match(prompt, /<foundry_file/);
  assert.match(prompt, /<foundry_patch/);
  assert.match(prompt, /<foundry_memory/);
  assert.match(prompt, /Agent Tools Enabled:/);
  assert.match(prompt, /semantic_search \(embedding model: nomic-embed-text:latest\)/);
  assert.match(prompt, /<persistent_memory>/);
  assert.match(prompt, /Always use pnpm\./);
  assert.match(prompt, /<compacted_history_summary>/);
  assert.match(prompt, /Initialized Cargo workspace\./);
  assert.doesNotMatch(prompt, /src\/main\.rs/);
});

test('buildHarnessSystemPrompt includes foundry_memory syntax when Agent Mode is off and omits it when memory is disabled', () => {
  const chatWithMemory = buildHarnessSystemPrompt('standard', '', {}, false, {
    memoryEnabled: true,
  });
  assert.match(chatWithMemory, /<foundry_memory title="Short Title" scope="global">/);

  const chatWithoutMemory = buildHarnessSystemPrompt('standard', '', {}, false, {
    memoryEnabled: false,
  });
  assert.doesNotMatch(chatWithoutMemory, /<foundry_memory/);
});

test('buildHarnessSystemPrompt includes web_search, fetch_url, get_current_time, and compact_context in Agent Mode and omits dynamic date/time', () => {
  const agentWithWeb = buildHarnessSystemPrompt('standard', '', {}, true, {
    webToolsEnabled: true,
    compactionToolEnabled: true,
  });
  assert.match(agentWithWeb, /\bget_current_time\b/);
  assert.match(agentWithWeb, /web_search/);
  assert.match(agentWithWeb, /search_images/);
  assert.match(agentWithWeb, /fetch_url/);
  assert.match(agentWithWeb, /compact_context/);
  assert.match(agentWithWeb, /!\[descriptive alt\]\(exact_image_url\)/);

  const agentWithoutWeb = buildHarnessSystemPrompt('standard', '', {}, true, {
    webToolsEnabled: false,
    compactionToolEnabled: true,
  });
  assert.doesNotMatch(agentWithoutWeb, /\bweb_search\b/);
  assert.doesNotMatch(agentWithoutWeb, /\bsearch_images\b/);
  assert.doesNotMatch(agentWithoutWeb, /\bfetch_url\b/);
  assert.match(agentWithoutWeb, /\bcompact_context\b/);
  assert.doesNotMatch(agentWithWeb, /Current date and time:/);
  assert.match(agentWithWeb, /topic="news"/);
  assert.match(agentWithWeb, /type="document"/);
});

test('parseAssistantResponse normalizes document and pdf artifact tags to type=document', () => {
  const raw = `<artifact id="q4-report" type="document" title="Q4 Report" language="markdown">
# Q4 Report
Summary body.
</artifact>

<artifact id="invoice-pdf" type="pdf" title="Invoice">
# Invoice
</artifact>`;

  const parsed = parseAssistantResponse(raw);
  assert.equal(parsed.artifacts.length, 2);
  assert.equal(parsed.artifacts[0].type, 'document');
  assert.equal(parsed.artifacts[0].title, 'Q4 Report');
  assert.equal(parsed.artifacts[1].type, 'document');
});

test('parseAssistantResponse normalizes latex/tex artifacts and system prompt recommends LaTeX for PDFs', () => {
  const raw = `<artifact id="paper-1" type="latex" title="Research Paper" language="latex">
\\documentclass{article}
\\begin{document}Hello\\end{document}
</artifact>
<artifact id="cv-1" type="tex" title="Resume">
\\documentclass{article}
\\begin{document}CV\\end{document}
</artifact>`;

  const parsed = parseAssistantResponse(raw);
  assert.equal(parsed.artifacts.length, 2);
  assert.equal(parsed.artifacts[0].type, 'latex');
  assert.equal(parsed.artifacts[0].language, 'latex');
  assert.equal(parsed.artifacts[1].type, 'latex');
  assert.equal(parsed.artifacts[1].language, 'latex');
  assert.equal(inferLanguageFromPath('paper.tex'), 'latex');

  const prompt = buildHarnessSystemPrompt('standard', '', {}, false);
  assert.match(prompt, /type="latex" language="latex"/);
  assert.match(prompt, /\\documentclass/);
});

test('system prompt documents extended search_code options for all models and gates find_files to routines', () => {
  const chatPrompt = buildHarnessSystemPrompt('standard', '', {}, true);
  assert.match(chatPrompt, /search_code \(supports query\/regex, path_filter, case_sensitive, and max_results\)/);
  assert.doesNotMatch(chatPrompt, /\bfind_files\b/);

  const routinePrompt = buildHarnessSystemPrompt('standard', '', {}, true, {
    findFilesToolEnabled: true,
    workspaceReadOnly: true,
  });
  assert.match(routinePrompt, /\bfind_files\b/);
  assert.match(routinePrompt, /search_code \(supports query\/regex, path_filter, case_sensitive, and max_results\)/);
});

test('session artifacts are kept out of static system prompt and included in Chat Mode turn context only', () => {
  const artifactVersions = {
    'sprint-board': [
      {
        version: 2,
        timestamp: 2000,
        messageId: 'm2',
        source: 'model' as const,
        artifact: {
          id: 'sprint-board',
          title: 'Sprint Kanban Board',
          type: 'react' as const,
          language: 'tsx',
          content: '/** Drag-and-drop sprint task board. */\nexport default function Board() { return null; }',
          isStreaming: false,
        },
      },
    ],
  };

  // Static system prompt never embeds <session_artifacts>
  const agentSystem = buildHarnessSystemPrompt('standard', '', {}, true, { artifactVersions });
  assert.doesNotMatch(agentSystem, /<session_artifacts>/);

  // Agent Mode turn context omits <session_artifacts> (model uses read_artifact tool)
  const agentTurn = buildHarnessTurnContext({}, true, { artifactVersions });
  assert.equal(agentTurn, '');

  // Chat Mode (no tools) turn context includes <session_artifacts> unless isolated
  const chatTurn = buildHarnessTurnContext({}, false, { artifactVersions });
  assert.match(chatTurn, /<session_artifacts>/);
  assert.match(
    chatTurn,
    /"Sprint Kanban Board" \(id: sprint-board, type: react, v2, 2 lines\): Drag-and-drop sprint task board\./
  );

  const isolatedChatTurn = buildHarnessTurnContext({}, false, {
    artifactVersions,
    workspaceAccessDisabled: true,
  });
  assert.doesNotMatch(isolatedChatTurn, /<session_artifacts>/);
});

test('parseAssistantResponse extracts surgical artifact patches via <foundry_patch artifact="..."> and <artifact_patch>', () => {
  const raw = `Updating the Kanban header:
<foundry_patch artifact="sprint-kanban">
<<<<<<< SEARCH
<h1>Sprint Board</h1>
=======
<h1>Q4 Sprint Board</h1>
>>>>>>> REPLACE
</foundry_patch>

<artifact_patch id="mermaid-arch">
<<<<<<< SEARCH
A --> B
=======
A --> C
>>>>>>> REPLACE
</artifact_patch>`;

  const parsed = parseAssistantResponse(raw, { isFinal: true });
  assert.equal(parsed.patches.length, 2);
  assert.equal(parsed.patches[0].targetType, 'artifact');
  assert.equal(parsed.patches[0].artifactId, 'sprint-kanban');
  assert.equal(parsed.patches[0].path, 'sprint-kanban');
  assert.equal(parsed.patches[0].hunks.length, 1);
  assert.equal(parsed.patches[0].hunks[0].replace, '<h1>Q4 Sprint Board</h1>');

  assert.equal(parsed.patches[1].targetType, 'artifact');
  assert.equal(parsed.patches[1].artifactId, 'mermaid-arch');
  assert.equal(parsed.patches[1].hunks[0].replace, 'A --> C');

  const prompt = buildHarnessSystemPrompt('standard', '', {}, true);
  assert.match(prompt, /read_artifact/);
  assert.match(prompt, /patch_artifact/);
  assert.match(prompt, /<foundry_patch artifact="existing-artifact-id">/);
});

test('buildHarnessSystemPrompt is byte-identical across dynamic timestamps, files, artifacts, invoked skills, and overflow memory rankings', () => {
  const sampleDate1 = new Date(2026, 11, 6, 14, 4, 1);
  const sampleDate2 = new Date(2026, 11, 8, 23, 59, 59);
  const formatted = formatSystemPromptDateTime(sampleDate1);
  assert.match(formatted, /^Sunday, 2026-12-06 14:04:01 \(UTC[+-]\d{2}:\d{2}/);

  const skills = [
    {
      id: 'sk-1',
      slug: 'code-review',
      name: 'Code Review',
      description: 'Review code carefully.',
      instructions: 'Check bugs and security.',
      enabled: true,
      alwaysActive: false,
      source: 'builtin' as const,
      createdAt: 1,
      updatedAt: 1,
    },
  ];
  const memories = Array.from({ length: 30 }, (_, i) => ({
    id: `mem-${i}`,
    scope: 'global' as const,
    title: `Rule ${i}`,
    content: `Important project rule number ${i} with enough detail to exceed prompt budget. `.repeat(3),
    createdAt: 1000 - i,
    updatedAt: 1000 - i,
    source: 'user' as const,
  }));

  const prompt1 = buildHarnessSystemPrompt(
    'standard',
    '',
    {},
    true,
    {
      now: sampleDate1,
      skills,
      invokedSkillIds: [],
      memories,
      sessionId: 's1',
      rankedMemories: memories,
      relevantMemoryIds: ['mem-28'],
    }
  );
  const prompt2 = buildHarnessSystemPrompt(
    'standard',
    '',
    {
      'src/App.tsx': {
        path: 'src/App.tsx',
        content: 'export default function App() {}',
        language: 'tsx',
        updatedAt: 10,
        createdBy: 'model',
      },
    },
    true,
    {
      now: sampleDate2,
      skills,
      invokedSkillIds: ['sk-1'],
      memories,
      sessionId: 's1',
      rankedMemories: [...memories].reverse(),
      relevantMemoryIds: ['mem-29'],
      workspaceScopeNote: 'Routine scope note',
    }
  );

  assert.equal(prompt1, prompt2);
  assert.doesNotMatch(prompt1, /Current date and time:/);

  // Per-turn dynamic data moves to buildHarnessTurnContext
  const chatTurn = buildHarnessTurnContext(
    {
      'src/App.tsx': {
        path: 'src/App.tsx',
        content: 'export default function App() {}',
        language: 'tsx',
        updatedAt: 10,
        createdBy: 'model',
      },
    },
    false,
    { now: sampleDate1, skills, invokedSkillIds: ['sk-1'], memories, sessionId: 's1', rankedMemories: [...memories].reverse(), relevantMemoryIds: ['mem-29'] },
    '<workspace_rag_context>hit</workspace_rag_context>'
  );
  assert.ok(chatTurn.includes(`Current date and time: ${formatted}.`));
  assert.match(chatTurn, /src\/App\.tsx/);
  assert.match(chatTurn, /<invoked_skills>/);
  assert.match(chatTurn, /<relevant_memories>/);
  assert.match(chatTurn, /<workspace_rag_context>hit<\/workspace_rag_context>/);
});

test('Python3 artifacts, untyped Python artifacts, and .py/.pyw/.pyi files normalize cleanly to python and .py', () => {
  assert.equal(isPythonLanguage('python3'), true);
  assert.equal(isPythonLanguage('py3'), true);
  assert.equal(inferLanguageFromPath('scripts/app.py'), 'python');
  assert.equal(inferLanguageFromPath('scripts/gui.pyw'), 'python');
  assert.equal(inferLanguageFromPath('types/mod.pyi'), 'python');

  const raw = `
<artifact id="scraper" type="python3" title="Web Scraper">
import urllib.request

def fetch(url: str) -> str:
    return url
</artifact>

<artifact id="auto-py" title="Untyped Python Script">
#!/usr/bin/env python3
def greet(name: str) -> str:
    return f"Hello, {name}!"

if __name__ == "__main__":
    print(greet("Foundry"))
</artifact>

<artifact id="mistyped-py" type="react" language="python3" title="CLI Tool">
def run():
    return 42
</artifact>

<foundry_file path="tools/worker.pyw" language="python3">
def work():
    pass
</foundry_file>

\`\`\`python3:scripts/etl.py
def run_etl():
    return True
\`\`\`
`;

  const parsed = parseAssistantResponse(raw, { isFinal: true });
  assert.equal(parsed.artifacts.length, 3);
  for (const art of parsed.artifacts) {
    assert.equal(art.type, 'code');
    assert.equal(art.language, 'python');
    assert.equal(getExtensionForArtifact(art), 'py');
  }

  assert.equal(parsed.files.length, 2);
  assert.equal(parsed.files[0].path, 'tools/worker.pyw');
  assert.equal(parsed.files[0].language, 'python');
  assert.equal(parsed.files[1].path, 'scripts/etl.py');
  assert.equal(parsed.files[1].language, 'python');
});

test('buildHarnessSystemPrompt grounds enabled capabilities, encourages proactive tool use, and hides disabled write/verify affordances', () => {
  const full = buildHarnessSystemPrompt('standard', '', {}, true, {
    webToolsEnabled: true,
    visionSupported: true,
    readImageToolEnabled: false,
    autoVerifyEnabled: true,
    mcpToolNames: ['mcp__github__list_issues'],
  });
  assert.match(full, /never claim you lack a capability that is enabled/i);
  assert.match(full, /Use tools proactively/i);
  assert.match(full, /code_intel \(repo_map, diagnostics, definition, references\)/);
  assert.match(full, /run_command, long-lived\/interactive shells via terminal, and verify live web UIs via inspect_browser/);
  assert.match(full, /screenshots/);
  assert.match(full, /Auto-Verify/);
  assert.match(full, /Python runs live in Studio/);
  assert.match(full, /compiles to real PDF/);
  assert.match(full, /mcp__\* tools connect to live external MCP servers/);
  assert.match(full, /Vision is enabled: attached images and inspect_browser screenshots are visible directly/);
  assert.match(full, /\bwrite_artifact\b/);
  assert.match(full, /ALWAYS call write_artifact \(never write_file\)/);
  assert.doesNotMatch(full, /\bread_image\b/);

  const readOnly = buildHarnessSystemPrompt('standard', '', {}, true, {
    workspaceReadOnly: true,
    autoVerifyEnabled: false,
    visionSupported: false,
  });
  assert.doesNotMatch(readOnly, /<foundry_file path=/);
  assert.doesNotMatch(readOnly, /<foundry_patch path=/);
  assert.doesNotMatch(readOnly, /\bwrite_artifact\b/);
  assert.doesNotMatch(readOnly, /Auto-Verify/);
  assert.match(readOnly, /Workspace is READ-ONLY/);

  const disabled = buildHarnessSystemPrompt('standard', '', {}, true, {
    workspaceAccessDisabled: true,
  });
  assert.doesNotMatch(disabled, /<foundry_file path=/);
  assert.doesNotMatch(disabled, /<foundry_patch path=/);
  assert.doesNotMatch(disabled, /\bwrite_artifact\b/);
  assert.match(disabled, /Workspace access is disabled for this run/);
});

test('buildHarnessSystemPrompt reports cached Python packages without churn and omits run_python when disabled', () => {
  const withLibs = buildHarnessSystemPrompt('standard', '', {}, true, {
    pythonToolEnabled: true,
    pythonPackages: ['numpy', 'sympy', 'matplotlib'],
  });
  assert.match(withLibs, /\brun_python\b/);
  assert.match(withLibs, /\(stdlib; libs: numpy, sympy, matplotlib\)/);

  const stdlibOnly = buildHarnessSystemPrompt('standard', '', {}, true, {
    pythonToolEnabled: true,
    pythonPackages: [],
  });
  assert.match(stdlibOnly, /\brun_python\b/);
  assert.match(stdlibOnly, /\(stdlib only\)/);

  const unknown = buildHarnessSystemPrompt('standard', '', {}, true, {
    pythonToolEnabled: true,
    pythonPackages: undefined,
  });
  assert.match(unknown, /\brun_python\b/);
  assert.doesNotMatch(unknown, /stdlib;/);
  assert.doesNotMatch(unknown, /\(stdlib only\)/);

  const disabled = buildHarnessSystemPrompt('standard', '', {}, true, {
    pythonToolEnabled: false,
    pythonPackages: ['numpy'],
  });
  assert.doesNotMatch(disabled, /\brun_python\b/);
  assert.doesNotMatch(disabled, /stdlib; libs:/);
});
