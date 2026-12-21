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
    baseUrl: process.env.LLM_BASE_URL ?? "https://openrouter.ai/api/v1",
    apiKey: process.env.LLM_API_KEY ?? "",
    model: process.env.LLM_MODEL ?? "google/gemini-2.0-flash-001",
    priceInPerM: num(process.env.LLM_PRICE_IN_PER_M, 0),
    priceOutPerM: num(process.env.LLM_PRICE_OUT_PER_M, 0),
  },
};
