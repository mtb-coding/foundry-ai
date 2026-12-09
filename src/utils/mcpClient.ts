import type { McpServerConfig, McpToolDescriptor } from '../types/harness';
import type { ToolSchemaDefinition } from './contextBudget';
import { foundryAuthHeaders } from './foundryAuth';

export interface McpServerDiscoveryResult {
  serverId: string;
  serverName: string;
  ok: boolean;
  tools: McpToolDescriptor[];
  error?: string;
}

/**
 * Converts a discovered MCP tool descriptor into the OpenAI/Ollama tool schema format
 * used by `runLiveOllamaAgentLoop` and `validateToolCallArguments`.
 */
export function mcpToolToSchemaDefinition(tool: McpToolDescriptor): ToolSchemaDefinition {
  const properties: Record<
    string,
    { type?: string; enum?: readonly unknown[]; description?: string; items?: Record<string, unknown> }
  > = {};

  const rawProps = tool.inputSchema?.properties || {};
  for (const [key, val] of Object.entries(rawProps)) {
    if (!val || typeof val !== 'object') continue;
    const rec = val as Record<string, unknown>;
    properties[key] = {
      type: typeof rec.type === 'string' ? rec.type : 'string',
      ...(typeof rec.description === 'string' ? { description: rec.description.slice(0, 180) } : {}),
      ...(Array.isArray(rec.enum) ? { enum: rec.enum } : {}),
      ...(rec.items && typeof rec.items === 'object'
        ? { items: rec.items as Record<string, unknown> }
        : {}),
    };
  }

  return {
    type: 'function',
    function: {
      name: tool.namespacedName,
      description: `[MCP: ${tool.serverName}] ${tool.description}`,
      parameters: {
        type: 'object',
        properties,
        required: Array.isArray(tool.inputSchema?.required) ? tool.inputSchema.required : [],
      },
    },
  };
}

export async function discoverMcpTools(
  servers: McpServerConfig[]
): Promise<{
  tools: McpToolDescriptor[];
  results: McpServerDiscoveryResult[];
}> {
  const enabled = servers.filter((s) => s.enabled);
  if (enabled.length === 0) {
    return { tools: [], results: [] };
  }

  try {
    const res = await fetch('/api/mcp/tools', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...foundryAuthHeaders(),
      },
      body: JSON.stringify({ servers: enabled }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      return {
        tools: [],
        results: enabled.map((s) => ({
          serverId: s.id,
          serverName: s.name,
          ok: false,
          tools: [],
          error: errText,
        })),
      };
    }
    const data = (await res.json()) as {
      ok?: boolean;
      tools?: McpToolDescriptor[];
      results?: McpServerDiscoveryResult[];
    };
    return {
      tools: Array.isArray(data.tools) ? data.tools : [],
      results: Array.isArray(data.results) ? data.results : [],
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to reach Foundry MCP bridge';
    return {
      tools: [],
      results: enabled.map((s) => ({
        serverId: s.id,
        serverName: s.name,
        ok: false,
        tools: [],
        error: msg,
      })),
    };
  }
}

export async function testMcpServerConnection(
  server: McpServerConfig
): Promise<McpServerDiscoveryResult> {
  try {
    const res = await fetch('/api/mcp/test', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...foundryAuthHeaders(),
      },
      body: JSON.stringify({ server }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      tools?: McpToolDescriptor[];
      error?: string;
    };
    return {
      serverId: server.id,
      serverName: server.name,
      ok: Boolean(res.ok && data.ok),
      tools: Array.isArray(data.tools) ? data.tools : [],
      error: data.error,
    };
  } catch (err) {
    return {
      serverId: server.id,
      serverName: server.name,
      ok: false,
      tools: [],
      error: err instanceof Error ? err.message : 'Connection failed',
    };
  }
}

export async function invokeMcpTool(params: {
  server: McpServerConfig;
  toolName: string;
  args: Record<string, unknown>;
}): Promise<{ ok: boolean; output: string; error?: string }> {
  try {
    const res = await fetch('/api/mcp/call', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...foundryAuthHeaders(),
      },
      body: JSON.stringify({
        server: params.server,
        toolName: params.toolName,
        arguments: params.args,
      }),
    });
    const data = (await res.json()) as { ok?: boolean; output?: string; error?: string };
    return {
      ok: Boolean(res.ok && data.ok),
      output: data.output || data.error || 'MCP call failed',
      error: data.error,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'MCP tool invocation failed';
    return { ok: false, output: `MCP error: ${msg}`, error: msg };
  }
}
