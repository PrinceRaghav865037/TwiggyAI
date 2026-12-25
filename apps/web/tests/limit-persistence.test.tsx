// The limit a customer stated in chat survives a page reload, per user, and never leaks to another account.
// The profile budget stays the fallback whenever nothing valid is stored.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CartPanel } from "@/components/CartPanel";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useCart } from "@/lib/cart";
import type { AgentEvent } from "@/lib/chat";
import { Genie } from "@/components/Genie";
import { limitStore } from "@/lib/limitStore";
import * as stream from "@/lib/stream";
import { CART, PREVIEW, renderApp, USER } from "./helpers";

const KEY = (id: string) => `twiggy.limit.${id}`;
const LIMIT_CART = { ...CART, budget: { budget: 250, over_budget: false, over_by: 0, high_value: false, source: "stated" as const } };

const base = () => {
  vi.spyOn(api, "me").mockResolvedValue({ user: { ...USER, defaultBudget: 400 } });
  return vi.spyOn(api, "cart").mockImplementation(async (limit?: number | null) => (limit ? LIMIT_CART : { ...CART, budget: { ...CART.budget, budget: 400 } }));
};

/** Buttons that drive the cart/auth context the way the real UI does. */
function Probe() {
  const { add, clear } = useCart();
  const { signOut, setUser, user } = useAuth();
  return (
    <div>
      <span data-testid="who">{user?.id ?? "nobody"}</span>
      <button onClick={() => void add("D0002")}>probe-add</button>
      <button onClick={() => void clear()}>probe-clear</button>
      <button onClick={() => void signOut()}>probe-logout</button>
      <button onClick={() => user && setUser({ ...user, id: "u2" })}>probe-switch-user</button>
    </div>
  );
}

beforeEach(() => { window.localStorage.clear(); });

describe("limitStore", () => {
  it("stores, reads and clears one limit per user", () => {
    limitStore.set("a", 250); limitStore.set("b", 100);
    expect(limitStore.get("a")).toBe(250);
    expect(limitStore.get("b")).toBe(100);
    limitStore.clear("a");
    expect(limitStore.get("a")).toBeNull();
    expect(limitStore.get("b")).toBe(100);           // another user's value is untouched
    expect(limitStore.get("nobody")).toBeNull();
  });
  it.each(["", "abc", "-5", "0", "NaN", "Infinity", "1000001", "1e9", "{\"a\":1}"])("ignores a corrupt stored value %j", (raw) => {
    window.localStorage.setItem(KEY("a"), raw);
    expect(limitStore.get("a")).toBeNull();
  });
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1_000_001])("refuses to store %s", (n) => {
    limitStore.set("a", n);
    expect(window.localStorage.getItem(KEY("a"))).toBeNull();
  });
});

describe("a stored limit is restored for the signed-in user and used everywhere", () => {
  it("first cart fetch already carries it, and the panel shows the stricter limit (not the ₹400 profile budget)", async () => {
    window.localStorage.setItem(KEY("u1"), "250");
    const cart = base();
    renderApp(<CartPanel />);
    expect(await screen.findByText("Within your ₹250 limit for this order")).toBeInTheDocument();
    expect(cart).toHaveBeenNthCalledWith(1, 250);      // never fetched without it first
    expect(screen.queryByText(/₹400/)).not.toBeInTheDocument();
  });

  it("quantity change, remove, add, clear and Preview all send the restored limit", async () => {
    window.localStorage.setItem(KEY("u1"), "250");
    base();
    const setQty = vi.spyOn(api, "setQuantity").mockResolvedValue(LIMIT_CART);
    const remove = vi.spyOn(api, "removeItem").mockResolvedValue({ ...LIMIT_CART, items: [], item_count: 0 });
    const add = vi.spyOn(api, "addToCart").mockResolvedValue(LIMIT_CART);
    const clearCart = vi.spyOn(api, "clearCart").mockResolvedValue({ ...LIMIT_CART, items: [], item_count: 0 });
    const preview = vi.spyOn(api, "previewOrder").mockResolvedValue(PREVIEW);
    renderApp(<><Probe /><CartPanel /></>);

    await userEvent.click(await screen.findByLabelText("Increase Paneer Tikka"));
    expect(setQty).toHaveBeenCalledWith("D0001", 2, 250);

    await userEvent.click(screen.getByText("probe-add"));
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ dish_id: "D0002", max_total: 250 }));

    await userEvent.click(screen.getByText("probe-clear"));
    expect(clearCart).toHaveBeenCalledWith(250);

    // The mocked GET /cart still lists the item, so Remove is available: it must carry the restored limit too.
    await userEvent.click(await screen.findByLabelText("Remove Paneer Tikka"));
    expect(remove).toHaveBeenCalledWith("D0001", 250);

    vi.spyOn(api, "cart").mockResolvedValue(LIMIT_CART);
    await userEvent.click(await screen.findByText("Preview order"));
    await screen.findByText("Confirm & place order");
    expect(preview).toHaveBeenCalledWith(250, false);
  });
});

describe("the profile budget stays the fallback", () => {
  it("nothing stored -> no limit anywhere, profile budget shown", async () => {
    const cart = base();
    renderApp(<CartPanel />);
    expect(await screen.findByText("Within your ₹400 budget")).toBeInTheDocument();
    expect(cart).toHaveBeenNthCalledWith(1, null);
  });
  it("a corrupt stored value is ignored", async () => {
    window.localStorage.setItem(KEY("u1"), "-250");
    const cart = base();
    renderApp(<CartPanel />);
    expect(await screen.findByText("Within your ₹400 budget")).toBeInTheDocument();
    expect(cart).toHaveBeenNthCalledWith(1, null);
  });
});

describe("one user's limit is never used for another", () => {
  it("another account's stored limit is not applied, and is left untouched", async () => {
    window.localStorage.setItem(KEY("someone-else"), "100");
    const cart = base();
    renderApp(<CartPanel />);
    expect(await screen.findByText("Within your ₹400 budget")).toBeInTheDocument();
    expect(cart).not.toHaveBeenCalledWith(100);
    expect(window.localStorage.getItem(KEY("someone-else"))).toBe("100");
  });

  it("switching the signed-in user in the same page drops the previous user's limit", async () => {
    window.localStorage.setItem(KEY("u1"), "250");
    const cart = base();
    renderApp(<><Probe /><CartPanel /></>);
    await screen.findByText("Within your ₹250 limit for this order");
    await userEvent.click(screen.getByText("probe-switch-user"));
    await waitFor(() => expect(screen.getByTestId("who")).toHaveTextContent("u2"));
    await waitFor(() => expect(cart).toHaveBeenLastCalledWith(null));       // u2 has no limit of their own
    expect(await screen.findByText("Within your ₹400 budget")).toBeInTheDocument();
    expect(window.localStorage.getItem(KEY("u1"))).toBe("250");               // u1's value is not touched or moved
    expect(window.localStorage.getItem(KEY("u2"))).toBeNull();
  });
});

describe("logout clears the stored limit", () => {
  it("removes this user's key (and only theirs)", async () => {
    window.localStorage.setItem(KEY("u1"), "250");
    window.localStorage.setItem(KEY("u9"), "300");
    base();
    const logout = vi.spyOn(api, "logout").mockResolvedValue({ ok: true });
    renderApp(<><Probe /><CartPanel /></>);
    await screen.findByText("Within your ₹250 limit for this order");
    await userEvent.click(screen.getByText("probe-logout"));
    await waitFor(() => expect(logout).toHaveBeenCalled());
    await waitFor(() => expect(window.localStorage.getItem(KEY("u1"))).toBeNull());
    expect(window.localStorage.getItem(KEY("u9"))).toBe("300");
  });
});

describe("the limit is remembered as the conversation states it", () => {
  const withStream = (events: AgentEvent[]) => {
    vi.spyOn(stream, "streamChat").mockImplementation(async (_m, onEvent) => { for (const e of events) onEvent(e); });
  };
  const say = async (t: string) => { await userEvent.type(await screen.findByLabelText("Message Genie"), t); await userEvent.click(screen.getByLabelText("Send")); };
  const done = (limit: number | null): AgentEvent => ({ type: "done", messages: [{ role: "assistant", content: [{ type: "text", text: "ok" }] }], stated_limit: limit });

  it("a limit the agent reports is stored for this user", async () => {
    const cart = base();
    withStream([{ type: "text", text: "ok" }, done(300)]);
    renderApp(<Genie />);
    await say("budget 300");
    await waitFor(() => expect(window.localStorage.getItem(KEY("u1"))).toBe("300"));
    await waitFor(() => expect(cart).toHaveBeenLastCalledWith(300));
  });

  it("a later turn whose conversation has NO stated limit (stated_limit null) does not wipe a restored one", async () => {
    window.localStorage.setItem(KEY("u1"), "250");
    const cart = base();
    withStream([{ type: "text", text: "ok" }, done(null)]);
    renderApp(<Genie />);
    await say("something spicy");
    await waitFor(() => expect(cart.mock.calls.length).toBeGreaterThan(1));
    expect(cart).toHaveBeenLastCalledWith(250);
    expect(window.localStorage.getItem(KEY("u1"))).toBe("250");
  });

  it("a newer limit replaces the stored one", async () => {
    window.localStorage.setItem(KEY("u1"), "250");
    base();
    withStream([{ type: "text", text: "ok" }, done(180)]);
    renderApp(<Genie />);
    await say("actually under 180");
    await waitFor(() => expect(window.localStorage.getItem(KEY("u1"))).toBe("180"));
  });
});

describe("remove and clear requests carry the limit only when there is one", () => {
  it("DELETE /api/cart/items/:id and DELETE /api/cart add ?max_total=<limit> (reporting only; never blocks)", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify(CART), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await api.removeItem("D0001", 250); await api.removeItem("D0001"); await api.clearCart(250); await api.clearCart(null);
    vi.unstubAllGlobals();
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls[0]).toMatch(/\/api\/cart\/items\/D0001\?max_total=250$/);
    expect(urls[1]).toMatch(/\/api\/cart\/items\/D0001$/);
    expect(urls[2]).toMatch(/\/api\/cart\?max_total=250$/);
    expect(urls[3]).toMatch(/\/api\/cart$/);
    expect(fetchMock.mock.calls.every((c) => (c[1] as RequestInit).method === "DELETE")).toBe(true);
  });
});
