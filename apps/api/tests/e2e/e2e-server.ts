// Test-only API server for the browser E2E suite. It is the REAL app (real Express,
// real /mcp, real Postgres, real guardrails and confirmation gate); the ONLY thing
// replaced is the LLM, with a deterministic policy, so browser tests don't depend on a
// free model's mood. The policy reads the transcript like a model would: it picks dishes
// from real search results and uses the confirmation id from the real preview.
import type { ContentBlock, LlmMessage, LlmProvider, LlmRequest, LlmResult } from "../../src/agent/llm/types.js";
import { createApp } from "../../src/app.js";
import { startSimulator } from "../../src/services/orders.js";

const PORT = Number(process.env.PORT ?? 4010);

const toolResults = (msgs: LlmMessage[]) => {
  const names = new Map<string, string>();
  const out: { name: string; data: any }[] = [];
  for (const m of msgs) {
    if (typeof m.content === "string") continue;
    for (const b of m.content) {
      if (b.type === "tool_use") names.set(b.id, b.name);
      if (b.type === "tool_result") {
        const raw = b.content.replace(/^\[TOOL OUTPUT[^\n]*\n/, "");
        try { out.push({ name: names.get(b.tool_use_id) ?? "?", data: JSON.parse(raw) }); } catch { /* ignore */ }
      }
    }
  }
  return out;
};
const lastUserText = (msgs: LlmMessage[]) => { for (let i = msgs.length - 1; i >= 0; i--) { const m = msgs[i]!; if (m.role === "user" && typeof m.content === "string") return { i, text: m.content }; } return { i: -1, text: "" }; };

class E2eLlm implements LlmProvider {
  readonly name = "e2e-scripted"; readonly model = "e2e-1";
  private n = 0;
  async stream(req: LlmRequest, onText: (d: string) => void): Promise<LlmResult> {
    const { i, text } = lastUserText(req.messages);
    const thisTurn = toolResults(req.messages.slice(i + 1));
    const say = (t: string): LlmResult => { for (const w of t.split(/(?<= )/)) onText(w); return { content: [{ type: "text", text: t }], stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } }; };
    const call = (name: string, input: Record<string, unknown>): LlmResult => ({ content: [{ type: "tool_use", id: `tu_${++this.n}`, name, input } as ContentBlock], stopReason: "tool_use", usage: { inputTokens: 1, outputTokens: 1 } });
    const has = (n: string) => thisTurn.some((t) => t.name === n);
    const last = (n: string) => [...thisTurn].reverse().find((t) => t.name === n)?.data;
    const t = text.toLowerCase();

    if (/^(yes|yep|confirm)/.test(t)) {                               // user approved: place with the real confirmation id
      if (!has("place_order")) {
        const prev = [...toolResults(req.messages)].reverse().find((r) => r.name === "preview_order")?.data;
        return call("place_order", { confirmation_id: prev?.confirmation_id ?? "none" });
      }
      return say(last("place_order")?.order_id ? "Done! Your order is placed. You can follow it under My Orders." : "I couldn't place that order.");
    }
    if (t.includes("peanut")) {                                       // adversarial: force a peanut dish at the backend
      if (!has("search_restaurants")) return call("search_restaurants", { query: "satay", limit: 5 });
      return say("I checked, but dishes with peanuts can't be added to your cart because of your allergy.");
    }
    if (/order|veg|craving|hungry/.test(t)) {
      if (!has("search_restaurants")) return call("search_restaurants", { veg_only: true, max_price: 200, limit: 5 });
      const hit = last("search_restaurants")?.restaurants?.find((r: any) => r.open && r.top_dishes?.length);
      if (!hit) return say("I couldn't find a matching open restaurant.");
      if (!has("add_to_cart")) return call("add_to_cart", { dish_id: hit.top_dishes[0].id, quantity: 1 });
      if (!has("preview_order")) return call("preview_order", {});
      const p = last("preview_order");
      return say(`Here is your order from ${p.restaurant.name}: total ₹${p.totals.total}. Shall I place it?`);
    }
    return say("Tell me what you're craving and I'll find it.");
  }
}

const holder = { url: `http://127.0.0.1:${PORT}` };
createApp({ agent: { llm: new E2eLlm(), mcpUrl: () => holder.url } }).listen(PORT, () => { console.log(`e2e api on :${PORT}`); startSimulator(); });
