// The limit remembered in this browser must reach the chat endpoint, so the agent enforces it after a page reload.
// The server treats it as a hint that can only tighten; these tests cover the web app's side: what is sent, and when.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Genie } from "@/components/Genie";
import { api, ApiError } from "@/lib/api";
import type { AgentEvent } from "@/lib/chat";
import { useGenie } from "@/lib/genie";
import * as stream from "@/lib/stream";
import { CART, renderApp, USER } from "./helpers";

const KEY = (id: string) => `twiggy.limit.${id}`;
const done = (limit: number | null): AgentEvent => ({ type: "done", messages: [{ role: "assistant", content: [{ type: "text", text: "ok" }] }], stated_limit: limit });

function base() {
  vi.spyOn(api, "me").mockResolvedValue({ user: { ...USER, defaultBudget: 400 } });
  vi.spyOn(api, "cart").mockResolvedValue(CART);
}
const say = async (t: string) => { await userEvent.type(await screen.findByLabelText("Message Genie"), t); await userEvent.click(screen.getByLabelText("Send")); };
const lastCall = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.at(-1) as unknown[];
const hintOf = (spy: ReturnType<typeof vi.spyOn>) => lastCall(spy)[3];

function NewChat() { const { reset } = useGenie(); return <button onClick={reset}>probe-new-chat</button>; }

beforeEach(() => { window.localStorage.clear(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("streamChat puts the limit in the request body only when there is one", () => {
  async function bodyFor(limit?: number | null) {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: "X", message: "m" } }), { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(stream.streamChat([{ role: "user", content: "hi" }], () => {}, undefined, limit)).rejects.toBeInstanceOf(ApiError);
    return JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
  }
  it("sends restored_limit when a limit is given", async () => expect(await bodyFor(250)).toEqual({ messages: [{ role: "user", content: "hi" }], restored_limit: 250 }));
  it.each([null, undefined, 0])("leaves the body exactly as before when the limit is %s", async (l) => expect(await bodyFor(l)).toEqual({ messages: [{ role: "user", content: "hi" }] }));
});

describe("Genie sends the remembered limit with every message", () => {
  it("after a reload (limit in storage, empty chat) the very first message already carries it", async () => {
    window.localStorage.setItem(KEY("u1"), "250");
    base();
    const spy = vi.spyOn(stream, "streamChat").mockImplementation(async (_m, onEvent) => { onEvent(done(null)); });
    renderApp(<Genie />);
    await say("add idli sambar");
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(hintOf(spy)).toBe(250);
  });

  it("nothing stored -> nothing sent", async () => {
    base();
    const spy = vi.spyOn(stream, "streamChat").mockImplementation(async (_m, onEvent) => { onEvent(done(null)); });
    renderApp(<Genie />);
    await say("add idli sambar");
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(hintOf(spy)).toBeNull();
  });

  it("another account's stored limit is never sent", async () => {
    window.localStorage.setItem(KEY("someone-else"), "100");
    base();
    const spy = vi.spyOn(stream, "streamChat").mockImplementation(async (_m, onEvent) => { onEvent(done(null)); });
    renderApp(<Genie />);
    await say("add idli sambar");
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(hintOf(spy)).toBeNull();
  });

  it.each(["-250", "0", "abc", "1000001"])("a corrupt stored value (%s) is never sent", async (raw) => {
    window.localStorage.setItem(KEY("u1"), raw);
    base();
    const spy = vi.spyOn(stream, "streamChat").mockImplementation(async (_m, onEvent) => { onEvent(done(null)); });
    renderApp(<Genie />);
    await say("add idli sambar");
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(hintOf(spy)).toBeNull();
  });

  it("a later turn that states no limit keeps sending the remembered one", async () => {
    window.localStorage.setItem(KEY("u1"), "250");
    base();
    const spy = vi.spyOn(stream, "streamChat").mockImplementation(async (_m, onEvent) => { onEvent(done(null)); });
    renderApp(<Genie />);
    await say("something spicy");
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    await say("and a dessert");
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(spy.mock.calls.map((c) => c[3])).toEqual([250, 250]);
  });

  it("a limit the agent reports becomes the one sent next", async () => {
    window.localStorage.setItem(KEY("u1"), "250");
    base();
    const spy = vi.spyOn(stream, "streamChat").mockImplementation(async (_m, onEvent) => { onEvent(done(180)); });
    renderApp(<Genie />);
    await say("keep it under 180");
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(window.localStorage.getItem(KEY("u1"))).toBe("180"));
    await say("one more thing");
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(spy.mock.calls.map((c) => c[3])).toEqual([250, 180]);
  });

  it("starting a new chat forgets the limit, so the next message carries none", async () => {
    window.localStorage.setItem(KEY("u1"), "250");
    base();
    const spy = vi.spyOn(stream, "streamChat").mockImplementation(async (_m, onEvent) => { onEvent(done(null)); });
    renderApp(<><NewChat /><Genie /></>);
    await say("first");
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByText("probe-new-chat"));
    expect(window.localStorage.getItem(KEY("u1"))).toBeNull();
    await say("second");
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(spy.mock.calls.map((c) => c[3])).toEqual([250, null]);
  });
});
