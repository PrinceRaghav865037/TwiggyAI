// The tool trace is what a customer sees while Genie works. These tests assert the ACTUAL rendered output (exact text),
// not just "does not contain X": nothing from the backend's own wording may reach the screen.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ToolTrace } from "@/components/ToolTrace";
import type { ChatItem } from "@/lib/chat";
import { ERROR_TEXT, summarizeTool, TOOL_TITLE } from "@/lib/toolSummary";

type Tool = Extract<ChatItem, { kind: "tool" }>;
const tool = (over: Partial<Tool>): Tool => ({ kind: "tool", id: "t1", name: "add_to_cart", input: { dish_id: "D0123", quantity: 1, max_total: 250 }, status: "ok", ...over });
const lines = (c: HTMLElement) => [...c.querySelectorAll("li")].map((li) => li.textContent);

const CART = { cart_id: "ckx1234567890abcdefghijkl", version: 3, item_count: 2, totals: { subtotal: 200, delivery_fee: 25, tax: 10, total: 235 },
  items: [{ dish_id: "D0123", name: "Idli Sambar" }], budget: { budget: 250, over_budget: false, over_by: 0, high_value: false, source: "stated" } };
const PREVIEW = { confirmation_id: "cnf_SECRETTOKEN123", expires_in_seconds: 300, totals: { total: 235 }, eta_minutes: 31 };

// Words and shapes that belong to the backend/model, never to a customer's screen.
const INTERNAL = /preview_order|place_order|add_to_cart|view_cart|get_menu|search_restaurants|track_order|cancel_order|acknowledge_|allow_over|replace_cart|max_total|dish_id|cart_id|confirmation_id|cnf_|SECRETTOKEN|D0123|R017|ckx1234567890|Ask the user|[{}"]|[A-Z]{2,}_[A-Z_]{2,}/;

describe("success states render short plain sentences", () => {
  it("collapsed: exactly the friendly title and status", () => {
    const { container } = render(<ToolTrace tool={tool({ data: CART })} />);
    expect(container.textContent).toBe("⚙️Adding to cartdone");
  });

  it("add_to_cart expanded: exactly two readable lines, no JSON element", async () => {
    const { container } = render(<ToolTrace tool={tool({ data: CART })} />);
    await userEvent.click(screen.getByRole("button"));
    expect(lines(container)).toEqual(["2 items in your cart, total ₹235 including delivery and taxes.", "Within your limit for this order of ₹250."]);
    expect(container.querySelector("pre, code")).toBeNull();
    expect(container.textContent).not.toMatch(INTERNAL);
  });

  it("preview expanded: summary, delivery time and the 'nothing is ordered' reassurance, token never shown", async () => {
    const { container } = render(<ToolTrace tool={tool({ name: "preview_order", data: PREVIEW })} />);
    await userEvent.click(screen.getByRole("button"));
    expect(lines(container)).toEqual(["Order summary ready: ₹235 including delivery and taxes.", "Estimated delivery in about 31 min.", "Nothing is ordered until you confirm."]);
    expect(container.textContent).not.toMatch(INTERNAL);
  });

  it("an over-limit cart says so in words", () => {
    const over = { ...CART, budget: { budget: 250, over_budget: true, over_by: 11, high_value: false, source: "stated" } };
    expect(summarizeTool(tool({ data: over }))).toContain("₹11 over your limit for this order of ₹250.");
  });

  it("every tool has a friendly title that contains no tool name", () => {
    for (const [name, title] of Object.entries(TOOL_TITLE)) {
      const { container, unmount } = render(<ToolTrace tool={tool({ name, data: undefined, status: "running" })} />);
      expect(container.textContent).toBe(`⚙️${title}in progress`);
      expect(title).not.toMatch(/_/);
      unmount();
    }
  });
});

describe("running", () => {
  it("shows only 'in progress': nothing to expand, no placeholder, no JSON", () => {
    const { container } = render(<ToolTrace tool={tool({ status: "running", data: undefined })} />);
    expect(container.textContent).toBe("⚙️Adding to cartin progress");
    expect(screen.getByRole("button")).not.toHaveAttribute("aria-expanded");
    expect(container.querySelector("li, pre")).toBeNull();
  });
});

describe("refused steps never show the backend's own wording", () => {
  // Real backend messages are written for the model: tool names, parameters, ids and instructions.
  const HOSTILE = "Invalid confirmation id cnf_SECRETTOKEN123. Call preview_order first, then retry place_order with acknowledge_over_budget=true. Ask the user before exceeding it. Dish D0123 from restaurant R017 {\"dish_id\":\"D0123\"}";

  it.each(Object.keys(ERROR_TEXT))("%s -> its fixed sentence, exactly", async (code) => {
    const { container } = render(<ToolTrace tool={tool({ status: "error", code, data: { error: { code, message: HOSTILE } } })} />);
    expect(screen.getByText("couldn't do that")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button"));
    expect(lines(container)).toEqual([ERROR_TEXT[code]]);
    expect(container.textContent).not.toMatch(INTERNAL);
  });

  it("an unknown code, a missing code, no data and prototype-like codes all get the same safe generic sentence", async () => {
    const GENERIC = "That wasn't possible right now. Genie will suggest another option.";
    for (const t of [
      tool({ status: "error", code: "SOMETHING_NEW", data: { error: { code: "SOMETHING_NEW", message: HOSTILE } } }),
      tool({ status: "error", data: { error: { message: HOSTILE } } }),
      tool({ status: "error", data: null }),
      tool({ status: "error", data: "raw string " + HOSTILE }),
      tool({ status: "error", code: "constructor", data: { error: { code: "constructor", message: HOSTILE } } }),
      tool({ status: "error", code: "__proto__", data: { error: { code: "__proto__", message: HOSTILE } } }),
      tool({ status: "error", code: "toString", data: { error: { code: "toString", message: HOSTILE } } }),
    ]) {
      const { container, unmount } = render(<ToolTrace tool={t} />);
      await userEvent.click(screen.getByRole("button"));
      expect(lines(container)).toEqual([GENERIC]);
      expect(container.textContent).not.toMatch(INTERNAL);
      unmount();
    }
  });

  it("blocked by the safety gate: asks for the customer's OK, whatever the backend said", async () => {
    const { container } = render(<ToolTrace tool={tool({ name: "place_order", status: "blocked", code: "CONFIRMATION_REQUIRED", data: { error: { code: "CONFIRMATION_REQUIRED", message: HOSTILE } } })} />);
    expect(screen.getByText("needs your OK")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button"));
    expect(lines(container)).toEqual(["Held back for your safety: Genie needs your clear OK before doing this."]);
    expect(container.textContent).not.toMatch(INTERNAL);
  });

  it("every fixed sentence is itself free of internals", () => {
    for (const [code, text] of Object.entries(ERROR_TEXT)) expect(text, code).not.toMatch(INTERNAL);
  });

  it("covers EVERY error code the backend can raise (read from apps/api/src/errors.ts)", () => {
    const src = readFileSync(resolve(__dirname, "../../api/src/errors.ts"), "utf8");
    const block = src.slice(src.indexOf("export type ErrorCode"), src.indexOf(";", src.indexOf("export type ErrorCode")));
    const codes = [...block.matchAll(/\|\s*"([A-Z_]+)"/g)].map((m) => m[1]!);
    expect(codes.length).toBeGreaterThan(10);
    for (const c of codes) expect(Object.keys(ERROR_TEXT), `no friendly text for ${c}`).toContain(c);
  });
});

describe("attributes used by tests and tooling are kept", () => {
  it("data-testid / data-tool / data-status", () => {
    render(<ToolTrace tool={tool({ name: "search_restaurants", status: "ok", data: { count: 3, restaurants: [] } })} />);
    const t = screen.getByTestId("tool-trace");
    expect(t).toHaveAttribute("data-tool", "search_restaurants");
    expect(t).toHaveAttribute("data-status", "ok");
  });
});
