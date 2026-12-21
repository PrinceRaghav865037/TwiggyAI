import cors from "cors";
import express from "express";
import { config } from "./config.js";
import { errorHandler } from "./http/middleware.js";
import { mcpHandler } from "./mcp/http.js";
import { apiRouter } from "./routes/api.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1); // Render/Vercel sit behind a proxy

  // /mcp is bearer-only (no cookies), so any origin may call it (MCP Inspector, hosted agents).
  app.use("/mcp", cors({ origin: true, exposedHeaders: ["Mcp-Session-Id"], allowedHeaders: ["Content-Type", "Authorization", "Mcp-Session-Id", "Mcp-Protocol-Version", "Accept"] }));
  app.use("/api", cors({ origin: config.corsOrigins.includes("*") ? true : config.corsOrigins }));
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", (_req, res) => res.json({ ok: true, service: "twiggy-api" }));
  app.use("/api", apiRouter());
  app.all("/mcp", mcpHandler);

  app.use((_req, res) => res.status(404).json({ error: { code: "NOT_FOUND", message: "Not found" } }));
  app.use(errorHandler);
  return app;
}
