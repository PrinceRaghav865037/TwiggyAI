// The customer said "₹250" in chat. The UI's OWN buttons (+/−, Preview order, add) must honour it too, and the
// cart must keep showing the limit that applies after every change. The server stays authoritative for all of it.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { CartPanel } from "@/components/CartPanel";
import { api, ApiError } from "@/lib/api";
import { useCart } from "@/lib/cart";
import { CART, PREVIEW, renderApp, USER } from "./helpers";

const LIMIT_CART = { ...CART, budget: { budget: 250, over_budget: false, over_by: 0, high_value: false, source: "stated" as const } };

/** Stands in for "the agent reported the customer's limit": sets it exactly as GenieProvider does. */
function WithLimit({ n, children }: { n: number; children: ReactNode }) {
  const { setLimit } = useCart();
  useEffect(() => { setLimit(n); }, [n, setLimit]);
  return <>{children}</>;
}
const base = () => {
  vi.spyOn(api, "me").mockResolvedValue({ user: { ...USER, defaultBudget: 400 } });
  // GET /cart carries the limit, so it reports the stricter budget.
  return vi.spyOn(api, "cart").mockImplementation(async (limit?: number | null) => (limit ? LIMIT_CART : { ...CART, budget: { ...CART.budget, budget: 400 } }));
};

describe("+/− buttons honour the stated limit and the cart keeps showing it", () => {
  it("sends the limit with the quantity change, then re-fetches with it (a REST response alone would fall back to ₹400)", async () => {
    const cart = base();
    // The REST response has NO stated limit in it (profile budget only), as a server without the limit would return.
    const setQty = vi.spyOn(api, "setQuantity").mockResolvedValue({ ...CART, budget: { ...CART.budget, budget: 400 } });
    renderApp(<WithLimit n={250}><CartPanel /></WithLimit>);
    expect(await screen.findByText("Within your ₹250 limit for this order")).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Increase Paneer Tikka"));
    expect(setQty).toHaveBeenCalledWith("D0001", 2, 250);
    expect(cart).toHaveBeenLastCalledWith(250);
    expect(await screen.findByText("Within your ₹250 limit for this order")).toBeInTheDocument();
    expect(screen.queryByText(/₹400/)).not.toBeInTheDocument();
  });

  it("removing an item also re-fetches with the limit", async () => {
    const cart = base();
    vi.spyOn(api, "removeItem").mockResolvedValue({ ...CART, items: [], item_count: 0 });
    renderApp(<WithLimit n={250}><CartPanel /></WithLimit>);
    await userEvent.click(await screen.findByLabelText("Remove Paneer Tikka"));
    expect(cart).toHaveBeenLastCalledWith(250);
  });

  it("the server's refusal of an increase over the limit is shown and the cart is not changed", async () => {
    base();
    vi.spyOn(api, "setQuantity").mockRejectedValue(new ApiError(422, "BUDGET_EXCEEDED", "over the customer's limit of ₹250"));
    renderApp(<WithLimit n={250}><CartPanel /></WithLimit>);
    await userEvent.click(await screen.findByLabelText("Increase Paneer Tikka"));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByLabelText("Quantity of Paneer Tikka")).toHaveTextContent("1");
  });

  it("without a stated limit nothing changes: the plain two-argument call and the profile budget", async () => {
    base();
    const setQty = vi.spyOn(api, "setQuantity").mockResolvedValue({ ...CART, budget: { ...CART.budget, budget: 400 } });
    renderApp(<CartPanel />);
    await userEvent.click(await screen.findByLabelText("Increase Paneer Tikka"));
    expect(setQty).toHaveBeenCalledWith("D0001", 2);
    expect(await screen.findByText("Within your ₹400 budget")).toBeInTheDocument();
  });
});

describe("adding from the UI carries the limit", () => {
  it("add() sends max_total only when a limit is set", async () => {
    base();
    const add = vi.spyOn(api, "addToCart").mockResolvedValue(LIMIT_CART);
    function Adder() { const { add: a } = useCart(); return <button onClick={() => void a("D0002")}>add</button>; }
    renderApp(<WithLimit n={250}><Adder /></WithLimit>);
    await userEvent.click(await screen.findByText("add"));
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ dish_id: "D0002", max_total: 250 }));
  });
  it("no limit -> no max_total in the request", async () => {
    base();
    const add = vi.spyOn(api, "addToCart").mockResolvedValue(CART);
    function Adder() { const { add: a } = useCart(); return <button onClick={() => void a("D0002")}>add</button>; }
    renderApp(<Adder />);
    await userEvent.click(await screen.findByText("add"));
    expect(add.mock.calls[0]![0]).not.toHaveProperty("max_total");
  });
});

describe("Preview order carries the limit", () => {
  const open = async (n?: number) => {
    renderApp(n ? <WithLimit n={n}><CartPanel /></WithLimit> : <CartPanel />);
    await userEvent.click(await screen.findByText("Preview order"));
  };

  it("sends max_total with the preview request", async () => {
    base();
    const preview = vi.spyOn(api, "previewOrder").mockResolvedValue(PREVIEW);
    await open(250);
    await screen.findByText("Confirm & place order");
    expect(preview).toHaveBeenCalledWith(250, false);
  });

  it("with no stated limit the preview request has no limit", async () => {
    base();
    const preview = vi.spyOn(api, "previewOrder").mockResolvedValue(PREVIEW);
    await open();
    await screen.findByText("Confirm & place order");
    expect(preview).toHaveBeenCalledWith(null, false);
  });

  it("refused over the limit: a friendly note (not the backend's text) and an explicit button, no confirmation yet", async () => {
    base();
    const preview = vi.spyOn(api, "previewOrder").mockRejectedValue(new ApiError(422, "BUDGET_EXCEEDED", "The order total is ₹300 ... Swap to cheaper dishes ... Ask the user"));
    await open(250);
    expect(await screen.findByText("This order is over the ₹250 limit you set, including delivery and taxes. Remove something, or choose to go over it.")).toBeInTheDocument();
    expect(screen.queryByText(/Ask the user/)).not.toBeInTheDocument();
    expect(screen.queryByText("Confirm & place order")).toBeDisabled();
    expect(preview).toHaveBeenCalledTimes(1);
  });

  it("choosing to go over asks the server with allow_over_budget, and placing then STILL needs the over-budget acknowledgement", async () => {
    base();
    const preview = vi.spyOn(api, "previewOrder")
      .mockRejectedValueOnce(new ApiError(422, "BUDGET_EXCEEDED", "over"))
      .mockResolvedValueOnce({ ...PREVIEW, requires_over_budget_ack: true, budget: { budget: 250, over_budget: true, over_by: 50, high_value: false, source: "stated" as const } });
    const place = vi.spyOn(api, "placeOrder");
    await open(250);
    await userEvent.click(await screen.findByText("Go over my ₹250 limit and preview anyway"));
    expect(preview).toHaveBeenLastCalledWith(250, true);
    const confirm = await screen.findByText("Confirm & place order");
    // The acknowledgement says plainly that the order is over the limit THEY set, and by how much.
    expect(screen.getByText("This order is ₹50 over the ₹250 limit I set (including delivery and taxes). Place it anyway.")).toBeInTheDocument();
    expect(confirm).toBeDisabled();                         // blocked until the customer ticks the acknowledgement
    await userEvent.click(screen.getByRole("checkbox"));
    expect(confirm).toBeEnabled();
    expect(place).not.toHaveBeenCalled();                   // nothing is ordered by any of the above
  });

  it("with NO stated limit a refusal is just shown: there is no override button", async () => {
    base();
    vi.spyOn(api, "previewOrder").mockRejectedValue(new ApiError(422, "BUDGET_EXCEEDED", "over your budget"));
    await open();
    expect(await screen.findByRole("alert")).toHaveTextContent("over your budget");
    expect(screen.queryByText(/preview anyway/)).not.toBeInTheDocument();
  });
});
