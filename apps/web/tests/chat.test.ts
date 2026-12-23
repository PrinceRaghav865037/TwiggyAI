import { describe, expect, it } from "vitest";
import { applyEvent, failTurn, initialChat, pendingPreview, requestMessages, startTurn, type AgentEvent, type ChatItem, type ChatState } from "@/lib/chat";

const run = (s: ChatState, evs: AgentEvent[]) => evs.reduce(applyEvent, s);
const future = () => new Date(Date.now() + 300_000).toISOString();
const preview = (expires = future()) => ({ confirmation_id: "cnf_x", expires_at: expires, expires_in_seconds: 300, restaurant: { id: "R1", name: "R", city: "Pune" }, items: [], totals: { subtotal: 1, delivery_fee: 0, tax: 0, total: 1 }, eta_minutes: 20, delivery_address: "x", requires_high_value_ack: false, requires_over_budget_ack: false, budget: { budget: null, over_budget: false, over_by: 0, high_value: false }, warnings: [], next_step: "" });

describe("chat state machine", () => {
  it("streams text into one assistant bubble", () => {
    const s = run(startTurn(initialChat, "hi"), [{ type: "text", text: "Hel" }, { type: "text", text: "lo" }]);
    expect(s.items.map((i) => i.kind)).toEqual(["user", "assistant"]);
    expect((s.items[1] as any).text).toBe("Hello");
    expect(s.busy).toBe(true);
  });

  it("shows a tool row between text segments and tracks its status", () => {
    let s = run(startTurn(initialChat, "find"), [{ type: "text", text: "Searching." }, { type: "tool_call", id: "t1", name: "search_restaurants", input: { query: "biryani" } }]);
    const tool = () => s.items.find((i) => i.kind === "tool") as Extract<ChatItem, { kind: "tool" }>;
    expect(tool().status).toBe("running");
    s = run(s, [{ type: "tool_result", id: "t1", name: "search_restaurants", ok: true, data: { count: 1 } }, { type: "text", text: "Found one." }]);
    expect(tool().status).toBe("ok");
    expect(s.items.map((i) => i.kind)).toEqual(["user", "assistant", "tool", "assistant"]);
  });

  it("marks guardrail refusals and gate blocks distinctly", () => {
    let s = run(startTurn(initialChat, "x"), [{ type: "tool_call", id: "a", name: "add_to_cart", input: {} }, { type: "tool_result", id: "a", name: "add_to_cart", ok: false, code: "GUARDRAIL_VIOLATION", data: {} }]);
    expect((s.items.find((i) => i.kind === "tool") as any).status).toBe("error");
    s = run(startTurn(initialChat, "x"), [{ type: "tool_call", id: "b", name: "place_order", input: {} }, { type: "tool_result", id: "b", name: "place_order", ok: false, blocked: true, data: {} }]);
    expect((s.items.find((i) => i.kind === "tool") as any).status).toBe("blocked");
  });

  it("commits history on done, so the next request resends the whole transcript", () => {
    const s = run(startTurn(initialChat, "hi"), [{ type: "text", text: "yo" }, { type: "done", messages: [{ role: "assistant", content: [{ type: "text", text: "yo" }] }] }]);
    expect(s.busy).toBe(false);
    expect(s.history).toEqual([{ role: "user", content: "hi" }, { role: "assistant", content: [{ type: "text", text: "yo" }] }]);
    expect(requestMessages(s, "more").at(-1)).toEqual({ role: "user", content: "more" });
    expect(requestMessages(s, "more")).toHaveLength(3);
  });

  it("does NOT commit a failed turn to history and drops empty bubbles", () => {
    const s = failTurn(startTurn(initialChat, "hi"), "boom");
    expect(s.history).toEqual([]);
    expect(s.busy).toBe(false);
    expect(s.items.map((i) => i.kind)).toEqual(["user", "error"]);
  });

  it("an error event keeps the partial answer and shows the message", () => {
    const s = run(startTurn(initialChat, "hi"), [{ type: "text", text: "part" }, { type: "error", code: "rate_limited", message: "Slow down", retry_after_seconds: 5 }]);
    expect(s.items.map((i) => i.kind)).toEqual(["user", "assistant", "error"]);
    expect((s.items[2] as any).retryAfter).toBe(5);
  });
});

describe("pendingPreview (when the confirm card may show)", () => {
  const tool = (name: string, data: unknown, status: "ok" | "error" = "ok"): ChatItem => ({ kind: "tool", id: name + Math.random(), name, input: {}, status, data });
  it("is offered after a fresh preview", () => expect(pendingPreview([tool("preview_order", preview())])?.confirmation_id).toBe("cnf_x"));
  it("is withdrawn once the cart changes again", () => expect(pendingPreview([tool("preview_order", preview()), tool("add_to_cart", {})])).toBeNull());
  it("is withdrawn once an order is placed", () => expect(pendingPreview([tool("preview_order", preview()), tool("place_order", {})])).toBeNull());
  it("is not offered when the preview has expired", () => expect(pendingPreview([tool("preview_order", preview(new Date(Date.now() - 1000).toISOString()))])).toBeNull());
  it("is not offered when preview_order was refused", () => expect(pendingPreview([tool("preview_order", {}, "error")])).toBeNull());
  it("a refused add_to_cart still requires a fresh preview (safe default)", () => {
    // a refused add leaves the cart untouched, but the safe default is still to require a new preview
    expect(pendingPreview([tool("preview_order", preview()), tool("add_to_cart", {}, "error")])).toBeNull();
  });
});
