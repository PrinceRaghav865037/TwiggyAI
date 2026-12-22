// The agent is a REAL MCP client of our own /mcp endpoint, authenticated with the
// calling user's bearer token. So the agent can do exactly what an external client
// (Claude Desktop) can do with that token: nothing more, no direct DB/service access.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { LlmTool } from "./llm/types.js";

export interface McpConn {
  tools(): Promise<LlmTool[]>;
  call(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }>;
  close(): Promise<void>;
}

export async function connectMcp(baseUrl: string, token: string): Promise<McpConn> {
  const client = new Client({ name: "twiggy-genie-agent", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", baseUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return {
    async tools() {
      const { tools } = await client.listTools();
      return tools.map((t) => {
        const { $schema: _s, ...schema } = t.inputSchema as Record<string, unknown>; // providers reject $schema
        return { name: t.name, description: t.description ?? t.name, input_schema: { type: "object", ...schema } };
      });
    },
    async call(name, args) {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content?: Array<{ type: string; text?: string }> };
      const text = r.content?.find((c) => c.type === "text")?.text ?? "{}";
      return { isError: !!r.isError, text };
    },
    close: () => client.close(),
  };
}
