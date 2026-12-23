import { createApp } from "./app.js";
import { config } from "./config.js";
import { startSimulator } from "./services/orders.js";

// Production misconfiguration is silent otherwise (the web app would just be blocked by CORS), so say it in the log. Names only, never values.
if (process.env.NODE_ENV === "production") {
  if (!process.env.DATABASE_URL) console.error("[config] DATABASE_URL is not set: every database request will fail.");
  if (!process.env.CORS_ORIGINS) console.warn("[config] CORS_ORIGINS is not set: only http://localhost:3000 may call /api from a browser.");
  if (!config.llm.apiKey) console.warn("[config] LLM_API_KEY is not set: POST /api/agent/chat will answer 503 (the REST API and /mcp are unaffected).");
}

const app = createApp();
app.listen(config.port, () => {
  console.log(`Twiggy API listening on :${config.port}  (REST /api, MCP /mcp)`);
  startSimulator();
});
