// Streamable HTTP endpoint at exactly /mcp.
// Stateless: each request authenticates, builds a user-scoped McpServer, handles
// the JSON-RPC message, and tears down. No session state => nothing to hijack,
// and it scales horizontally on Render.

import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { RequestHandler } from "express";
import { AppError } from "../errors.js";
import { authenticate, bearerFrom } from "../services/auth.js";
import { buildMcpServer } from "./server.js";

export const mcpHandler: RequestHandler = async (req, res) => {
  // 1) Authenticate BEFORE touching the protocol. 401 for missing/invalid/expired/revoked.
  let user;
  try {
    user = await authenticate(bearerFrom(req.headers.authorization));
  } catch (e) {
    if (e instanceof AppError) {
      res.status(401).setHeader("WWW-Authenticate", 'Bearer realm="twiggy-mcp"').json({ jsonrpc: "2.0", error: { code: -32001, message: e.message }, id: null });
      return;
    }
    throw e;
  }

  // 2) Stateless mode supports only POST (no server-initiated SSE stream / session delete).
  if (req.method !== "POST") {
    res.status(405).setHeader("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed: use POST (stateless Streamable HTTP)" }, id: null });
    return;
  }

  const server = buildMcpServer(user);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => { void transport.close(); void server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error("mcp error:", (e as Error)?.message);
    if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
  }
};
