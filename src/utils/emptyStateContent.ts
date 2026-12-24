export interface EmptyStateCard {
  title: string;
  subtitle: string;
  prompt: string;
}

export interface EmptyStateContent {
  eyebrow: string;
  headline: string;
  description: string;
  cards: EmptyStateCard[];
  gridCols: 2 | 3;
}

export interface EmptyStateOptions {
  agentMode: boolean;
  planMode: boolean;
  deepResearchMode: boolean;
  workspaceToolsEnabled: boolean;
}

/**
 * Returns calm, context-aware empty-state welcome copy and starter prompts.
 * Fresh chats without bound workspace folders default to Everyday Mode with 4 approachable starters,
 * while Developer Mode, Plan Mode, and Deep Research keep their focused workflows.
 */
export function getEmptyStateContent(opts: EmptyStateOptions): EmptyStateContent {
  if (opts.deepResearchMode) {
    return {
      eyebrow: 'Deep Research',
      headline: 'What should we investigate?',
      description:
        'Runs parallel web searches, reads primary sources, and synthesizes a structured report with inline citations.',
      gridCols: 3,
      cards: [
        {
          title: 'Hybrid OLTP + OLAP Engines',
          subtitle: 'Compare DuckDB, SQLite, and Postgres analytics patterns with benchmarks',
          prompt:
            'Research hybrid OLTP + OLAP local architectures comparing SQLite, DuckDB, and Postgres for desktop apps with tradeoffs and citations.',
        },
        {
          title: 'Local LLM Runtimes 2026',
          subtitle: 'Ollama vs llama.cpp vs WebGPU memory, quantization, and throughput',
          prompt:
            'Compare Ollama, llama.cpp, and WebGPU local inference engines across quantization quality, memory overhead, and tool-calling reliability.',
        },
        {
          title: 'MCP Server Sandboxing',
          subtitle: 'Security boundaries, least-privilege tool policies, and audit trails',
          prompt:
            'Research best practices for sandboxing Model Context Protocol (MCP) servers, command approvals, and prompt-injection defense.',
        },
      ],
    };
  }

  if (opts.planMode) {
    return {
      eyebrow: 'Plan Mode · Read-Only',
      headline: 'What shall we design first?',
      description:
        'Explores safely without modifying files, then delivers an editable plan for your approval before execution.',
      gridCols: 3,
      cards: [
        {
          title: 'Auth & RBAC Architecture',
          subtitle: 'Map roles, session storage, and route guards before writing code',
          prompt:
            'Explore the current workspace and draft an implementation plan for role-based access control and audit logging.',
        },
        {
          title: 'Zero-Downtime Migration',
          subtitle: 'Sequence schema changes, dual-writes, and safe rollback steps',
          prompt:
            'Create a step-by-step migration plan for moving client state to a versioned SQLite schema with rollback checkpoints.',
        },
        {
          title: 'Performance Refactor Plan',
          subtitle: 'Identify render bottlenecks and stage incremental optimizations',
          prompt:
            'Inspect the project structure and propose a prioritized refactoring plan to reduce bundle size and re-renders.',
        },
      ],
    };
  }

  // Calm Everyday Mode (default for fresh chats with no bound folder)
  if (!opts.workspaceToolsEnabled) {
    return {
      eyebrow: 'Everyday Mode · Local',
      headline: 'How can I help today?',
      description:
        'Ask anything, analyze spreadsheets, plot charts in Python, search the web, or draft documents locally.',
      gridCols: 2,
      cards: [
        {
          title: 'Math & Charting',
          subtitle: 'Run Python calculations and render clean charts directly in chat',
          prompt:
            'Use Python to compute compound growth of $10,000 over 20 years at 5%, 7%, and 9% annual return, and plot a clean comparison chart.',
        },
        {
          title: 'Analyze a Dataset',
          subtitle: 'Drop a CSV or JSON file to inspect tables, outliers, and trends',
          prompt:
            'Create a sample quarterly sales CSV in Python, analyze growth rates and regional share, and give me a summary table plus a chart.',
        },
        {
          title: 'Research & Compare',
          subtitle: 'Gather up-to-date tradeoffs and synthesize clear takeaways',
          prompt:
            'Compare heat pumps vs. high-efficiency gas furnaces for a cold climate: upfront costs, operating efficiency, and key tradeoffs.',
        },
        {
          title: 'Write & Refine',
          subtitle: 'Draft, structure, or tighten emails, briefs, and technical notes',
          prompt:
            'Help me draft a concise, executive-ready project status update covering milestones shipped, one timeline risk, and next week’s priorities.',
        },
      ],
    };
  }

  if (opts.agentMode) {
    return {
      eyebrow: 'Agent Mode · Developer',
      headline: 'What are we building today?',
      description:
        'Autonomous local harness for workspace inspection, surgical code edits, verification commands, and live React artifacts.',
      gridCols: 3,
      cards: [
        {
          title: 'Audit Workspace & Fix Issues',
          subtitle: 'Inspect files, run tests, diagnose regressions, and patch cleanly',
          prompt: 'find something useful to do and do it',
        },
        {
          title: 'Clarify Scope First',
          subtitle: 'Ask quick structured questions before scaffolding a feature',
          prompt: 'Use your ask user tool to ask me a few questions before we start building.',
        },
        {
          title: 'Sprint Kanban Board',
          subtitle: 'Multi-file React + TypeScript board with live workspace preview',
          prompt:
            'Build an interactive Sprint Kanban Board app in React with columns, task creation, and search.',
        },
      ],
    };
  }

  return {
    eyebrow: 'Studio Chat · Developer',
    headline: 'What are we creating today?',
    description:
      'Local Ollama studio for live React artifacts, interactive audio/SVG tools, diagrams, and grounded conversations.',
    gridCols: 3,
    cards: [
      {
        title: 'Sprint Kanban Board',
        subtitle: 'Multi-file React + TypeScript board with live workspace imports',
        prompt:
          'Build an interactive Sprint Kanban Board app in React with columns, task creation, and search.',
      },
      {
        title: '16-Step Audio Sequencer',
        subtitle: 'Web Audio drum & bass matrix with live BPM tempo control',
        prompt:
          'Create a 16-step Web Audio synthesizer and drum sequencer with live BPM control.',
      },
      {
        title: 'Architecture Diagram',
        subtitle: 'Live Mermaid flowchart rendered straight to SVG in Studio',
        prompt:
          'Create a Mermaid architecture diagram showing the local Ollama harness and surgical patch loop.',
      },
    ],
  };
}
