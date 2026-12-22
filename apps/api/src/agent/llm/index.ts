import { config } from "../../config.js";
import { AnthropicProvider } from "./anthropic.js";
import { OpenAiCompatProvider } from "./openai-compat.js";
import { LlmError, type LlmProvider } from "./types.js";

export * from "./types.js";

export interface LlmConfig { provider: string; apiKey: string; baseUrl: string; model: string; timeoutMs: number; maxRetries: number }

/** Provider factory. To add Gemini/OpenRouter: implement LlmProvider and add a case. */
export function createProvider(c: LlmConfig = config.llm): LlmProvider {
  if (!c.apiKey) throw new LlmError("not_configured", "The AI provider is not configured (missing LLM_API_KEY).");
  switch (c.provider) {
    case "freemodel":
    case "anthropic":
      return new AnthropicProvider({ name: c.provider, apiKey: c.apiKey, baseUrl: c.baseUrl, model: c.model, timeoutMs: c.timeoutMs, maxRetries: c.maxRetries });
    // OpenAI Chat Completions wire format. Examples (set LLM_BASE_URL + LLM_MODEL accordingly):
    //   gemini     https://generativelanguage.googleapis.com/v1beta/openai   gemini-2.0-flash
    //   openrouter https://openrouter.ai/api/v1                             google/gemini-2.0-flash-001
    //   nvidia     https://integrate.api.nvidia.com/v1                        nvidia/nemotron-3.5-lightning-30b-a3b
    case "nvidia":
      // Guard against sending another provider's credential here by mistake (e.g. a stale
      // FreeModel key left in .env). NVIDIA API keys start with "nvapi-"; for a different
      // key format use LLM_PROVIDER=openai-compatible instead.
      if (!c.apiKey.startsWith("nvapi-")) throw new LlmError("not_configured", 'LLM_API_KEY does not look like an NVIDIA key (expected "nvapi-…"). Not sending it to NVIDIA.');
    // falls through
    case "openai-compatible":
    case "openai":
    case "gemini":
    case "openrouter":
      return new OpenAiCompatProvider({ name: c.provider, apiKey: c.apiKey, baseUrl: c.baseUrl, model: c.model, timeoutMs: c.timeoutMs, maxRetries: c.maxRetries });
    default:
      throw new LlmError("not_configured", `Unsupported LLM_PROVIDER "${c.provider}". Supported: freemodel, anthropic, nvidia, openai-compatible (gemini, openrouter, openai).`);
  }
}
