const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) ? n : d;
};

export const config = {
  port: num(process.env.PORT, 4000),
  corsOrigins: (process.env.CORS_ORIGINS ?? "http://localhost:3000").split(",").map((s) => s.trim()),
  publicApiUrl: process.env.PUBLIC_API_URL ?? `http://localhost:${num(process.env.PORT, 4000)}`,
  confirmationTtlSeconds: num(process.env.CONFIRMATION_TTL_SECONDS, 300),
  simStepSeconds: num(process.env.SIM_STEP_SECONDS, 20),
  enableEvalToken: process.env.ENABLE_EVAL_TOKEN !== "false",
  enforceOpenHours: process.env.ENFORCE_OPEN_HOURS === "true",
  llm: {
    // Provider is pluggable (see src/agent/llm/index.ts). "freemodel" and "anthropic"
    // both speak the Anthropic Messages API and use the official Anthropic SDK.
    provider: (process.env.LLM_PROVIDER ?? "freemodel").toLowerCase(),
    apiKey: process.env.LLM_API_KEY ?? "", // secret: never log, never send to the browser
    baseUrl: process.env.LLM_BASE_URL ?? "https://cc.freemodel.dev",
    model: process.env.LLM_MODEL ?? "claude-sonnet-5-5",
    timeoutMs: num(process.env.LLM_TIMEOUT_MS, 60_000),
    maxRetries: num(process.env.LLM_MAX_RETRIES, 2),
    maxTokens: num(process.env.LLM_MAX_TOKENS, 1500),
    priceInPerM: num(process.env.LLM_PRICE_IN_PER_M, 0),
    priceOutPerM: num(process.env.LLM_PRICE_OUT_PER_M, 0),
  },
  agent: {
    maxSteps: num(process.env.AGENT_MAX_STEPS, 8), // model<->tool round trips per user turn
    maxHistoryMessages: num(process.env.AGENT_MAX_HISTORY, 40),
    // The agent talks to OUR OWN /mcp over loopback with the caller's token.
    // Never derived from the request Host header (that would let a client redirect the token).
    mcpUrl: process.env.AGENT_MCP_URL ?? `http://127.0.0.1:${num(process.env.PORT, 4000)}`,
  },
};
