// The chat route reads the optional `restored_limit` of the request body and hands it to the agent as a tighten-only hint.
// No database, no sockets: the MCP connection is a stand-in and the request/response objects are minimal fakes.
import { describe, expect, it, vi } from "vitest";
import { A, FakeMcp, ScriptedLlm, U } from "./fakes.js";

const holder = vi.hoisted(() => ({ mcp: null as unknown }));
vi.mock("../../src/agent/mcpClient.js", () => ({ connectMcp: async () => holder.mcp }));

import { agentChat } from "../../src/routes/agent.js";

const user = { id: "u1", email: "x@y.z", name: "N", city: "Bengaluru", diet: "veg", allergens: [] as string[], defaultBudget: 400 };

async function chat(body: unknown, steps?: ConstructorParameters<typeof ScriptedLlm>[0]) {
  const mcp = new FakeMcp(() => ({ data: { items: [] } }));
  holder.mcp = mcp;
  const llm = new ScriptedLlm(steps ?? [() => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D0001" } }] }), () => ({ text: "ok" })]);
  const written: string[] = [];
  const res: any = {
    writableEnded: false,
    status() { return res; }, set() { return res; }, flushHeaders() {}, on() {},
    write(s: string) { written.push(s); return true; },
    end() { res.writableEnded = true; },
  };
  const req: any = { body, user, bearer: "test-token" };
  await agentChat({ llm, mcpUrl: () => "http://unused.invalid/mcp" })(req, res, () => {});
  const done = written.map((w) => /^event: done\ndata: (.*)\n\n$/s.exec(w)?.[1]).filter(Boolean).map((j) => JSON.parse(j!)).at(-1);
  return { mcp, done, written };
}

describe("POST /api/agent/chat and restored_limit", () => {
  it("a valid hint below the profile budget is applied to the agent's cart calls and reported back", async () => {
    const { mcp, done } = await chat({ messages: [U("add idli sambar")], restored_limit: 250 });
    expect(mcp.calls[0]!.args.max_total).toBe(250);
    expect(done.stated_limit).toBe(250);
  });
  it("a forged hint above the profile budget changes nothing", async () => {
    const { mcp, done } = await chat({ messages: [U("add idli sambar")], restored_limit: 5000 });
    expect(mcp.calls[0]!.args.max_total).toBeUndefined();
    expect(done.stated_limit).toBeNull();
  });
  it.each(["250", -1, 0, null, { n: 1 }, 1e12])("an invalid hint (%j) is ignored, the chat still works", async (v) => {
    const { mcp, done } = await chat({ messages: [U("add idli sambar")], restored_limit: v });
    expect(mcp.calls[0]!.args.max_total).toBeUndefined();
    expect(done).toBeTruthy();
  });
  it("without the field the behaviour is unchanged", async () => {
    const { mcp, done } = await chat({ messages: [U("add idli sambar")] });
    expect(mcp.calls[0]!.args.max_total).toBeUndefined();
    expect(done.stated_limit).toBeNull();
  });
  it("the customer's own tighter statement wins over the hint, and the hint wins over a looser statement", async () => {
    expect((await chat({ messages: [U("under 180")], restored_limit: 250 })).mcp.calls[0]!.args.max_total).toBe(180);
    expect((await chat({ messages: [U("my budget is 300")], restored_limit: 250 })).mcp.calls[0]!.args.max_total).toBe(250);
  });
  it("a limit stated early in a long chat and a hint together: the smaller applies", async () => {
    const early = [U("budget 300"), A("ok")];
    const { mcp } = await chat({ messages: [...early, U("add idli sambar")], restored_limit: 200 });
    expect(mcp.calls[0]!.args.max_total).toBe(200);
  });
});
