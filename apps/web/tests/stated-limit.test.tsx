// "I said ₹250 but the cart showed my ₹400 profile budget": the web side of the fix.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CartPanel } from "@/components/CartPanel";
import { Genie } from "@/components/Genie";
import { api } from "@/lib/api";
import type { AgentEvent } from "@/lib/chat";
import * as stream from "@/lib/stream";
import { CART, renderApp, USER } from "./helpers";

const statedCart = (over = false) => ({ ...CART, budget: { budget: 250, over_budget: over, over_by: over ? 11 : 0, high_value: false, source: "stated" as const } });

describe("cart panel shows the limit that actually applies", () => {
  it("a stated limit is labelled as the limit for this order, not as the profile budget", async () => {
    vi.spyOn(api, "me").mockResolvedValue({ user: { ...USER, defaultBudget: 400 } });
    vi.spyOn(api, "cart").mockResolvedValue(statedCart());
    renderApp(<CartPanel />);
    expect(await screen.findByText("Within your ₹250 limit for this order")).toBeInTheDocument();
    expect(screen.queryByText(/₹400/)).not.toBeInTheDocument();
  });
  it("over the stated limit is flagged in words", async () => {
    vi.spyOn(api, "me").mockResolvedValue({ user: USER });
    vi.spyOn(api, "cart").mockResolvedValue(statedCart(true));
    renderApp(<CartPanel />);
    expect(await screen.findByText("₹11 over your ₹250 limit for this order")).toBeInTheDocument();
  });
  it("the plain profile budget wording is unchanged", async () => {
    vi.spyOn(api, "me").mockResolvedValue({ user: USER });
    vi.spyOn(api, "cart").mockResolvedValue(CART);
    renderApp(<CartPanel />);
    expect(await screen.findByText(/Within your ₹300 budget/)).toBeInTheDocument();
  });
});

describe("the limit stated in chat is used when the cart is refreshed", () => {
  it("refreshes the cart with the limit from the agent (tool call and done event)", async () => {
    vi.spyOn(api, "me").mockResolvedValue({ user: USER });
    const cart = vi.spyOn(api, "cart").mockResolvedValue(statedCart());
    vi.spyOn(stream, "streamChat").mockImplementation(async (_m, onEvent) => {
      const events: AgentEvent[] = [
        { type: "tool_call", id: "t1", name: "add_to_cart", input: { dish_id: "D0001", max_total: 250 }, stated_limit: 250 },
        { type: "tool_result", id: "t1", name: "add_to_cart", ok: true, data: statedCart() },
        { type: "text", text: "Added." },
        { type: "done", messages: [{ role: "assistant", content: [{ type: "text", text: "Added." }] }], stated_limit: 250 },
      ];
      for (const e of events) onEvent(e);
    });
    renderApp(<Genie />);
    await userEvent.type(await screen.findByLabelText("Message Genie"), "Add Idli Sambar");
    await userEvent.click(screen.getByLabelText("Send"));
    await waitFor(() => expect(cart).toHaveBeenCalledWith(250));
    expect(cart).toHaveBeenCalledWith(null); // before the customer stated any limit the cart is fetched with none
  });

  it("api.cart sends max_total as a query parameter only when there is a limit", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify(CART), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await api.cart(250); await api.cart(null); await api.cart();
    vi.unstubAllGlobals();
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/api\/cart\?max_total=250$/);
    expect(String(fetchMock.mock.calls[1]![0])).toMatch(/\/api\/cart$/);
    expect(String(fetchMock.mock.calls[2]![0])).toMatch(/\/api\/cart$/);
  });
});
