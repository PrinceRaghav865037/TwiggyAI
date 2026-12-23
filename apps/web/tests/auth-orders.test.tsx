import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AuthForm } from "@/components/AuthForm";
import { OrderCard } from "@/components/OrderCard";
import { api, ApiError, tokenStore } from "@/lib/api";
import { AuthProvider } from "@/lib/auth";
import type { Order } from "@/lib/types";
import { totals, USER } from "./helpers";

const order = (status: Order["status"], cancellable = false): Order => ({
  order_id: "ORD-9", status, restaurant: { id: "R1", name: "Spice Route" }, items: [{ dish_id: "D1", name: "Paneer Tikka", unit_price: 200, quantity: 2 }], totals: totals(400),
  delivery_address: "Centre of Pune", placed_at: new Date().toISOString(), eta_minutes: 30, eta_remaining_minutes: 22, cancellable, cancel_reason: null,
  timeline: [{ status: "PLACED", reached_at: new Date().toISOString() }, { status: "ACCEPTED", reached_at: status === "PLACED" ? null : new Date().toISOString() }],
});

describe("AuthForm", () => {
  it("logs in, stores the token, and shows the backend's message on failure", async () => {
    const login = vi.spyOn(api, "login").mockRejectedValueOnce(new ApiError(401, "UNAUTHENTICATED", "Invalid email or password"));
    render(<AuthProvider><AuthForm mode="login" /></AuthProvider>);
    await userEvent.type(screen.getByLabelText("Email"), "a@b.co"); await userEvent.type(screen.getByLabelText("Password"), "wrongpass");
    await userEvent.click(screen.getByText("Log in"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid email or password");
    login.mockResolvedValueOnce({ user: USER, token: "tok_123" });
    await userEvent.click(screen.getByText("Log in"));
    await waitFor(() => expect(tokenStore.get()).toBe("tok_123"));
  });

  it("registers with diet, allergies, city and budget from the form", async () => {
    const reg = vi.spyOn(api, "register").mockResolvedValue({ user: USER, token: "t" });
    render(<AuthProvider><AuthForm mode="register" /></AuthProvider>);
    await userEvent.type(screen.getByLabelText("Name"), "Asha");
    await userEvent.type(screen.getByLabelText("Email"), "asha@x.in"); await userEvent.type(screen.getByLabelText(/Password/), "supersecret1");
    await userEvent.selectOptions(screen.getByLabelText("City"), "Pune");
    await userEvent.click(screen.getByLabelText(/Jain/)); await userEvent.click(screen.getByLabelText("peanut")); await userEvent.click(screen.getByLabelText("shellfish"));
    await userEvent.type(screen.getByLabelText(/Default budget/), "450");
    await userEvent.click(screen.getByText("Create account"));
    expect(reg).toHaveBeenCalledWith({ email: "asha@x.in", password: "supersecret1", name: "Asha", city: "Pune", diet: "jain", allergens: ["peanut", "shellfish"], defaultBudget: 450 });
  });
});

describe("OrderCard (tracking + cancellation)", () => {
  it("renders the lifecycle timeline with the current step", () => {
    render(<OrderCard order={order("PREPARING")} onChange={() => {}} />);
    const steps = screen.getAllByRole("listitem");
    expect(steps).toHaveLength(5);
    expect(steps[2]).toHaveAttribute("aria-current", "step");
    expect(screen.getAllByText("Preparing").length).toBeGreaterThan(0);
    expect(screen.getByText(/arriving in about 22 min/)).toBeInTheDocument();
    expect(screen.getByText(/too late to cancel/)).toBeInTheDocument();
    expect(screen.queryByText("Cancel order")).not.toBeInTheDocument();
  });

  it("cancels via the API while cancellable", async () => {
    vi.stubGlobal("confirm", vi.fn(() => true));
    const cancel = vi.spyOn(api, "cancelOrder").mockResolvedValue({ ...order("CANCELLED"), cancel_reason: "Cancelled by customer" });
    const onChange = vi.fn();
    render(<OrderCard order={order("PLACED", true)} onChange={onChange} />);
    await userEvent.click(screen.getByText("Cancel order"));
    expect(cancel).toHaveBeenCalledWith("ORD-9", "Cancelled by customer");
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ status: "CANCELLED" })));
  });

  it("shows the backend's reason when cancellation is refused", async () => {
    vi.stubGlobal("confirm", vi.fn(() => true));
    vi.spyOn(api, "cancelOrder").mockRejectedValue(new ApiError(409, "NOT_CANCELLABLE", "Too late: already preparing"));
    render(<OrderCard order={order("ACCEPTED", true)} onChange={() => {}} />);
    await userEvent.click(screen.getByText("Cancel order"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Too late");
  });

  it("shows cancelled orders as cancelled, without a timeline", () => {
    render(<OrderCard order={{ ...order("CANCELLED"), cancel_reason: "Cancelled by customer" }} onChange={() => {}} />);
    expect(screen.getByText(/Cancelled: Cancelled by customer/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Order progress")).not.toBeInTheDocument();
  });
});
