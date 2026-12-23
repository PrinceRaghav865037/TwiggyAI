import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CartPanel } from "@/components/CartPanel";
import { api, ApiError } from "@/lib/api";
import { CART, PREVIEW, push, renderApp, USER, budget } from "./helpers";

const base = () => { vi.spyOn(api, "me").mockResolvedValue({ user: USER }); vi.spyOn(api, "cart").mockResolvedValue(CART); };

describe("CartPanel", () => {
  it("shows items, the price breakdown and the total", async () => {
    base(); renderApp(<CartPanel />);
    expect(await screen.findByText("Paneer Tikka")).toBeInTheDocument();
    expect(screen.getByText("Delivery fee")).toBeInTheDocument();
    expect(screen.getByTestId("cart-total")).toHaveTextContent("₹235");
    expect(screen.getByText(/Within your ₹300 budget/)).toBeInTheDocument();
  });

  it("shows an empty state", async () => {
    vi.spyOn(api, "me").mockResolvedValue({ user: USER });
    vi.spyOn(api, "cart").mockResolvedValue({ ...CART, items: [], item_count: 0, restaurant: null });
    renderApp(<CartPanel />);
    expect(await screen.findByText("Your cart is empty")).toBeInTheDocument();
    expect(screen.queryByText("Preview order")).not.toBeInTheDocument();
  });

  it("updates quantity and removes items through the API", async () => {
    base();
    const setQty = vi.spyOn(api, "setQuantity").mockResolvedValue({ ...CART, items: [{ ...CART.items[0]!, quantity: 2, line_total: 400 }] });
    const remove = vi.spyOn(api, "removeItem").mockResolvedValue({ ...CART, items: [], item_count: 0 });
    renderApp(<CartPanel />);
    await userEvent.click(await screen.findByLabelText("Increase Paneer Tikka"));
    expect(setQty).toHaveBeenCalledWith("D0001", 2);
    expect(await screen.findByLabelText("Quantity of Paneer Tikka")).toHaveTextContent("2");
    await userEvent.click(screen.getByLabelText("Remove Paneer Tikka"));
    expect(remove).toHaveBeenCalledWith("D0001");
  });

  it("flags over-budget carts and surfaces backend problems verbatim", async () => {
    vi.spyOn(api, "me").mockResolvedValue({ user: USER });
    vi.spyOn(api, "cart").mockResolvedValue({ ...CART, budget: { ...budget, over_budget: true, over_by: 40 }, problems: [{ dish_id: null, code: "RESTAURANT_CLOSED", message: "Spice Route is closed right now" }] });
    renderApp(<CartPanel />);
    expect(await screen.findByText(/₹40 over your ₹300 budget/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Spice Route is closed right now");
    expect(screen.getByText("Preview order")).toBeDisabled(); // a cart with problems can't be previewed
  });

  it("shows the guardrail message when the backend refuses a change", async () => {
    base();
    vi.spyOn(api, "setQuantity").mockRejectedValue(new ApiError(422, "GUARDRAIL_VIOLATION", "Contains peanut, which is in your allergy list"));
    renderApp(<CartPanel />);
    await userEvent.click(await screen.findByLabelText("Increase Paneer Tikka"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Contains peanut");
  });
});

describe("Checkout: preview then explicit confirmation", () => {
  const open = async () => { renderApp(<CartPanel />); await userEvent.click(await screen.findByText("Preview order")); };

  it("fetches a preview and places the order ONLY after the user clicks confirm, using the server's confirmation id", async () => {
    base();
    const preview = vi.spyOn(api, "previewOrder").mockResolvedValue(PREVIEW);
    const place = vi.spyOn(api, "placeOrder").mockResolvedValue({ order_id: "ORD-1" } as never);
    await open();
    expect(await screen.findByText("Confirm your order")).toBeInTheDocument();
    expect(preview).toHaveBeenCalledTimes(1);
    expect(place).not.toHaveBeenCalled();                       // previewing never orders
    await userEvent.click(screen.getByText("Confirm & place order"));
    expect(place).toHaveBeenCalledWith({ confirmation_id: "cnf_abc", acknowledge_high_value: false, acknowledge_over_budget: false });
    await waitFor(() => expect(push).toHaveBeenCalledWith("/orders?focus=ORD-1"));
  });

  it("requires the ₹2,000 acknowledgement before the confirm button works", async () => {
    base();
    vi.spyOn(api, "previewOrder").mockResolvedValue({ ...PREVIEW, requires_high_value_ack: true, totals: { subtotal: 2100, delivery_fee: 25, tax: 105, total: 2230 } });
    const place = vi.spyOn(api, "placeOrder").mockResolvedValue({ order_id: "ORD-2" } as never);
    await open();
    const confirm = await screen.findByText("Confirm & place order");
    expect(confirm).toBeDisabled();
    await userEvent.click(screen.getByLabelText(/above ₹2,000/));
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    expect(place).toHaveBeenCalledWith(expect.objectContaining({ confirmation_id: "cnf_abc", acknowledge_high_value: true }));
  });

  it("requires the over-budget acknowledgement too", async () => {
    base();
    vi.spyOn(api, "previewOrder").mockResolvedValue({ ...PREVIEW, requires_over_budget_ack: true, budget: { ...budget, over_budget: true, over_by: 40 } });
    await open();
    expect(await screen.findByText("Confirm & place order")).toBeDisabled();
    await userEvent.click(screen.getByLabelText(/over my budget/));
    expect(screen.getByText("Confirm & place order")).toBeEnabled();
  });

  it("shows the server's rejection and stays on the page when placing fails (e.g. expired id)", async () => {
    base();
    vi.spyOn(api, "previewOrder").mockResolvedValue(PREVIEW);
    vi.spyOn(api, "placeOrder").mockRejectedValue(new ApiError(409, "CONFIRMATION_INVALID", "This confirmation has expired. Preview your order again."));
    await open();
    await userEvent.click(await screen.findByText("Confirm & place order"));
    expect(await screen.findByRole("alert")).toHaveTextContent("expired");
    expect(push).not.toHaveBeenCalled();
  });

  it("surfaces a refused preview (e.g. allergen found at the last check)", async () => {
    base();
    vi.spyOn(api, "previewOrder").mockRejectedValue(new ApiError(422, "GUARDRAIL_VIOLATION", "Paneer Tikka contains peanut"));
    await open();
    expect(await screen.findByRole("alert")).toHaveTextContent("contains peanut");
    expect(screen.getByText("Confirm & place order")).toBeDisabled();
  });
});
