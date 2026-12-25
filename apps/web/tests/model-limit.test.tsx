// The web app remembers a spending limit only from the trusted `stated_limit` fields (a tool call's `stated_limit`, or the
// done event's `stated_limit`), which the server sets from the customer's own words. A max_total inside a tool call's
// arguments may be the model's own guess, so it is never read: it must not be applied, stored or sent back as a hint.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Genie } from "@/components/Genie";
import { api } from "@/lib/api";
import type { AgentEvent } from "@/lib/chat";
import * as stream from "@/lib/stream";
import { CART, renderApp, USER } from "./helpers";

const KEY = "twiggy.limit.u1";
const done = (limit: number | null): AgentEvent => ({ type: "done", messages: [{ role: "assistant", content: [{ type: "text", text: "ok" }] }], stated_limit: limit });
const call = (input: Record<string, unknown>, stated?: number): AgentEvent => ({ type: "tool_call", id: "t1", name: "add_to_cart", input, ...(stated !== undefined ? { stated_limit: stated } : {}) });
const result: AgentEvent = { type: "tool_result", id: "t1", name: "add_to_cart", ok: true, data: CART };

function setup(turns: AgentEvent[][]) {
  vi.spyOn(api, "me").mockResolvedValue({ user: { ...USER, defaultBudget: 400 } });
  const cart = vi.spyOn(api, "cart").mockResolvedValue(CART);
  let n = 0;
  const chat = vi.spyOn(stream, "streamChat").mockImplementation(async (_m, onEvent) => { for (const e of turns[Math.min(n++, turns.length - 1)]!) onEvent(e); });
  return { cart, chat };
}
const say = async (t: string) => { await userEvent.type(await screen.findByLabelText("Message Genie"), t); await userEvent.click(screen.getByLabelText("Send")); };
const everCartLimits = (cart: { mock: { calls: unknown[][] } }): unknown[] => cart.mock.calls.map((c) => c[0]);

beforeEach(() => { window.localStorage.clear(); });

describe("a max_total the model put in a tool call is never the customer's limit", () => {
  it("not applied: the cart is never fetched with it, and the profile budget stays in force", async () => {
    const { cart, chat } = setup([[call({ dish_id: "D0001", max_total: 100 }), result, { type: "text", text: "Added." }, done(null)]]);
    renderApp(<Genie />);
    await say("add idli sambar");
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(cart.mock.calls.length).toBeGreaterThan(1)); // refreshed after the cart tool
    expect(everCartLimits(cart)).not.toContain(100);
    expect(everCartLimits(cart).every((l) => l === null)).toBe(true);
  });

  it("not stored, and not sent back to the server as the hint on the next message", async () => {
    const { chat } = setup([[call({ dish_id: "D0001", max_total: 100 }), result, done(null)], [done(null)]]);
    renderApp(<Genie />);
    await say("add idli sambar");
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    expect(window.localStorage.getItem(KEY)).toBeNull();
    await say("and a dessert");
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    expect(chat.mock.calls.map((c) => c[3])).toEqual([null, null]);
  });

  it.each([5000, "250", -1, 0, null, { n: 1 }, [250]])("a model value %j in the arguments is ignored too", async (v) => {
    const { chat } = setup([[call({ dish_id: "D0001", max_total: v }), result, done(null)]]);
    renderApp(<Genie />);
    await say("add idli sambar");
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(window.localStorage.getItem(KEY)).toBeNull());
  });

  it("a model guess after a REAL limit does not replace it", async () => {
    const { chat } = setup([[call({ dish_id: "D0001", max_total: 250 }, 250), result, done(250)], [call({ dish_id: "D0002", max_total: 100 }), result, done(null)], [done(null)]]);
    renderApp(<Genie />);
    await say("add idli sambar under 250");
    await waitFor(() => expect(window.localStorage.getItem(KEY)).toBe("250"));
    await say("add a lassi");
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    expect(window.localStorage.getItem(KEY)).toBe("250");
    await say("thanks");
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(3));
    expect(chat.mock.calls.map((c) => c[3])).toEqual([null, 250, 250]);
  });

  it("a restored limit survives a model guess and the guess is never sent as the hint", async () => {
    window.localStorage.setItem(KEY, "250");
    const { chat } = setup([[call({ dish_id: "D0001", max_total: 100 }), result, done(null)], [done(null)]]);
    renderApp(<Genie />);
    await say("add idli sambar");
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    await say("one more");
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    expect(window.localStorage.getItem(KEY)).toBe("250");
    expect(chat.mock.calls.map((c) => c[3])).toEqual([250, 250]);
  });
});

describe("the customer's own limit IS applied and remembered, from the trusted field", () => {
  it("a tool call's stated_limit is applied at once, mid-turn, and stored", async () => {
    const { cart } = setup([[call({ dish_id: "D0001", max_total: 250 }, 250), result, done(null)]]);
    renderApp(<Genie />);
    await say("idli sambar under 250");
    await waitFor(() => expect(cart).toHaveBeenCalledWith(250));
    expect(window.localStorage.getItem(KEY)).toBe("250");
  });

  it("the done event's stated_limit is stored", async () => {
    setup([[{ type: "text", text: "ok" }, done(300)]]);
    renderApp(<Genie />);
    await say("budget 300");
    await waitFor(() => expect(window.localStorage.getItem(KEY)).toBe("300"));
  });

  it("a non-numeric or missing stated_limit stores nothing", async () => {
    const { chat } = setup([[{ type: "tool_call", id: "t1", name: "add_to_cart", input: { dish_id: "D0001" }, stated_limit: "250" as unknown as number }, result, done(null)]]);
    renderApp(<Genie />);
    await say("add idli sambar");
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1)); // the mocked stream delivers its events synchronously inside this call
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });
});
