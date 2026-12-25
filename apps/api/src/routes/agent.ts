// POST /api/agent/chat  (Server-Sent Events). Auth + per-user isolation come from
// requireAuth; the SAME bearer token is used for the agent's MCP connection.

import type { RequestHandler } from "express";
import { runAgent, type AgentEvent } from "../agent/agent.js";
import { prepareHistory, restoredLimitFromRaw, statedLimitFromRaw } from "../agent/history.js";
import { createProvider, LlmError, type LlmProvider } from "../agent/llm/index.js";
import { connectMcp } from "../agent/mcpClient.js";
import { config } from "../config.js";
import { AppError } from "../errors.js";
import { me } from "../http/middleware.js";

/** Injectable for tests: a scripted LLM and the loopback MCP url. Production uses config. */
export interface AgentDeps { llm?: LlmProvider; mcpUrl?: () => string }

// Whole-request ceiling. Reasoning models over a remote DB can need >2 minutes for multi-step orders.
const TOTAL_TIMEOUT_MS = 180_000;

export const agentChat = (deps: AgentDeps = {}): RequestHandler => async (req, res) => {
  const user = me(req);
  const history = prepareHistory(req.body, config.agent.maxHistoryMessages); // 400 before any streaming starts
  const baseLimit = statedLimitFromRaw(req.body); // the customer's limit from the FULL transcript, before trimming
  const restoredLimit = restoredLimitFromRaw(req.body); // a tighten-only hint: the limit the web app remembered from an earlier visit

  let llm: LlmProvider;
  try { llm = deps.llm ?? createProvider(); }
  catch (e) {
    if (e instanceof LlmError) throw new AppError("SERVICE_UNAVAILABLE", e.message); // 503 JSON, before streaming starts
    throw e;
  }

  res.status(200).set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  const send = (e: AgentEvent) => { if (!res.writableEnded) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`); };

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TOTAL_TIMEOUT_MS);
  const ping = setInterval(() => { if (!res.writableEnded) res.write(": ping\n\n"); }, 15_000);
  res.on("close", () => { if (!res.writableEnded) ac.abort(); });

  let mcp;
  try {
    mcp = await connectMcp(deps.mcpUrl?.() ?? config.agent.mcpUrl, req.bearer!);
    await runAgent({ llm, mcp, user }, history, send, { maxSteps: config.agent.maxSteps, maxTokens: config.llm.maxTokens, signal: ac.signal, baseLimit, restoredLimit });
  } catch (e) {
    console.error("[agent] setup failed:", (e as Error)?.message);
    send({ type: "error", code: "internal", message: "The assistant is unavailable right now." });
  } finally {
    clearTimeout(timer); clearInterval(ping);
    await mcp?.close().catch(() => {});
    if (!res.writableEnded) res.end();
  }
};
