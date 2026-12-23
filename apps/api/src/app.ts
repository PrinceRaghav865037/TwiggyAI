import cors from "cors";
import express from "express";
import { config } from "./config.js";
import { errorHandler } from "./http/middleware.js";
import { mcpHandler } from "./mcp/http.js";
import type { AgentDeps } from "./routes/agent.js";
import { apiRouter } from "./routes/api.js";

export function createApp(opts: { agent?: AgentDeps } = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy); // hosting platforms put a load balancer in front; see TRUST_PROXY in config.ts

  // /mcp is bearer-only (no cookies), so any origin may call it (MCP Inspector, hosted agents).
  app.use("/mcp", cors({ origin: true, exposedHeaders: ["Mcp-Session-Id"], allowedHeaders: ["Content-Type", "Authorization", "Mcp-Session-Id", "Mcp-Protocol-Version", "Accept"] }));
  app.use("/api", cors({ origin: config.corsOrigins.includes("*") ? true : config.corsOrigins }));
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", (_req, res) => res.json({ ok: true, service: "twiggy-api" }));
  app.use("/api", apiRouter(opts.agent));
  app.all("/mcp", mcpHandler);

  app.use((_req, res) => res.status(404).json({ error: { code: "NOT_FOUND", message: "Not found" } }));
  app.use(errorHandler);
  return app;
}
