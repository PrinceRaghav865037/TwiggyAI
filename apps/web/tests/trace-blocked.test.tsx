// A step can be "blocked" for two unrelated reasons. These tests pin the wording for each so they can never be confused:
//   * the in-code confirmation gate holds an action until the customer says OK  -> "needs your OK" + the safety sentence
//   * Genie itself stopped searching because it had searched enough              -> "stopped searching" + a search sentence
// They assert the rendered text exactly; the backend's own wording must never appear.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ToolTrace } from "@/components/ToolTrace";
import { applyEvent, initialChat, startTurn, type ChatItem } from "@/lib/chat";
import { ERROR_TEXT, isSearchLimit, summarizeTool } from "@/lib/toolSummary";

type Tool = Extract<ChatItem, { kind: "tool" }>;
const tool = (over: Partial<Tool>): Tool => ({ kind: "tool", id: "t1", name: "search_restaurants", input: { query: "paneer" }, status: "blocked", ...over });
const backendLookupText = { error: { code: "LOOKUP_LIMIT_REACHED", message: "You have searched enough. Choose the best option you already found (add it and preview), or tell the customer nothing matched and ask ONE question." } };
const lines = (c: HTMLElement) => [...c.querySelectorAll("li")].map((li) => li.textContent);

const SEARCH_REACHED = "Genie stopped searching and will pick the best option it found.";
const SEARCH_AFTER_REFUSAL = "Genie stopped searching and will explain what it found.";
const HELD_BACK = "Held back for your safety: Genie needs your clear OK before doing this.";

describe("search-limit blocks", () => {
  it("LOOKUP_LIMIT_REACHED: its own badge, collapsed and expanded text", async () => {
    const { container } = render(<ToolTrace tool={tool({ code: "LOOKUP_LIMIT_REACHED", data: backendLookupText })} />);
    expect(container.textContent).toBe("⚙️Searching restaurantsstopped searching");
    await userEvent.click(screen.getByRole("button"));
    expect(lines(container)).toEqual([SEARCH_REACHED]);
  });

  it("LOOKUP_LIMIT_AFTER_REFUSAL: the search-after-a-refusal sentence", async () => {
    const { container } = render(<ToolTrace tool={tool({ name: "get_menu", code: "LOOKUP_LIMIT_AFTER_REFUSAL", data: { error: { code: "LOOKUP_LIMIT_AFTER_REFUSAL", message: "Stop searching. Explain to the customer why the dish was refused, then ask what they would like instead." } } })} />);
    expect(container.textContent).toBe("⚙️Reading the menustopped searching");
    await userEvent.click(screen.getByRole("button"));
    expect(lines(container)).toEqual([SEARCH_AFTER_REFUSAL]);
  });

  it("is recognised from the data when the event carried no separate code", async () => {
    const { container } = render(<ToolTrace tool={tool({ data: backendLookupText })} />);
    expect(container.textContent).toContain("stopped searching");
    await userEvent.click(screen.getByRole("button"));
    expect(lines(container)).toEqual([SEARCH_REACHED]);
  });

  it("an unknown LOOKUP_LIMIT_* code still reads as a search stop, never as a safety hold", async () => {
    const { container } = render(<ToolTrace tool={tool({ code: "LOOKUP_LIMIT_SOMETHING_NEW" })} />);
    expect(container.textContent).toContain("stopped searching");
    await userEvent.click(screen.getByRole("button"));
    expect(lines(container)).toEqual([SEARCH_REACHED]);
  });

  it("never shows safety wording, the OK badge or the backend's own text", async () => {
    const { container } = render(<ToolTrace tool={tool({ code: "LOOKUP_LIMIT_REACHED", data: backendLookupText })} />);
    await userEvent.click(screen.getByRole("button"));
    expect(container.textContent).not.toMatch(/Held back|safety|needs your OK|clear OK|ONE question|tell the customer|add it and preview/i);
  });
});

describe("confirmation-gate blocks keep their safety wording", () => {
  it("CONFIRMATION_REQUIRED: the OK badge and the safety sentence", async () => {
    const { container } = render(<ToolTrace tool={tool({ name: "place_order", code: "CONFIRMATION_REQUIRED", data: { error: { code: "CONFIRMATION_REQUIRED", message: "No order preview exists yet. Call preview_order..." } } })} />);
    expect(container.textContent).toBe("⚙️Placing your orderneeds your OK");
    await userEvent.click(screen.getByRole("button"));
    expect(lines(container)).toEqual([HELD_BACK]);
    expect(container.textContent).not.toMatch(/preview_order|Call /);
  });

  it.each([undefined, "SOMETHING_ELSE", "BUDGET_EXCEEDED"])("a blocked step with code %s is still treated as a confirmation hold", async (code) => {
    const { container } = render(<ToolTrace tool={tool({ name: "place_order", code })} />);
    expect(container.textContent).toContain("needs your OK");
    await userEvent.click(screen.getByRole("button"));
    expect(lines(container)).toEqual([HELD_BACK]);
  });
});

describe("isSearchLimit", () => {
  it("is true only for a BLOCKED step with a LOOKUP_LIMIT_ code", () => {
    expect(isSearchLimit(tool({ code: "LOOKUP_LIMIT_REACHED" }))).toBe(true);
    expect(isSearchLimit(tool({ code: "LOOKUP_LIMIT_AFTER_REFUSAL" }))).toBe(true);
    expect(isSearchLimit(tool({ code: "CONFIRMATION_REQUIRED" }))).toBe(false);
    expect(isSearchLimit(tool({ code: undefined }))).toBe(false);
    expect(isSearchLimit(tool({ status: "error", code: "LOOKUP_LIMIT_REACHED" }))).toBe(false);
    expect(isSearchLimit(tool({ status: "ok", code: "LOOKUP_LIMIT_REACHED" }))).toBe(false);
    expect(isSearchLimit(tool({ status: "running" }))).toBe(false);
  });
  it("a refused (not blocked) step keeps its normal badge and the fixed sentence for its code", async () => {
    const { container } = render(<ToolTrace tool={tool({ status: "error", code: "LOOKUP_LIMIT_REACHED" })} />);
    expect(container.textContent).toContain("couldn't do that");
    expect(summarizeTool(tool({ status: "error", code: "LOOKUP_LIMIT_REACHED" }))).toEqual([ERROR_TEXT.LOOKUP_LIMIT_REACHED]);
  });
});

describe("the real event shape reaches the right wording", () => {
  // The server marks BOTH kinds of stop with blocked:true; only the code tells them apart.
  const trace = (code: string) => {
    let s = startTurn(initialChat, "find paneer");
    s = applyEvent(s, { type: "tool_call", id: "c1", name: "search_restaurants", input: { query: "paneer" } });
    s = applyEvent(s, { type: "tool_result", id: "c1", name: "search_restaurants", ok: false, code, data: { error: { code, message: "backend words" } }, blocked: true });
    return s.items.find((i): i is Tool => i.kind === "tool")!;
  };
  it("lookup cap -> stopped searching", () => {
    const t = trace("LOOKUP_LIMIT_REACHED");
    expect(t.status).toBe("blocked");
    expect(isSearchLimit(t)).toBe(true);
    expect(summarizeTool(t)).toEqual([SEARCH_REACHED]);
  });
  it("confirmation gate -> needs your OK", () => {
    const t = trace("CONFIRMATION_REQUIRED");
    expect(isSearchLimit(t)).toBe(false);
    expect(summarizeTool(t)).toEqual([HELD_BACK]);
  });
});

describe("the fixed sentences are the ones documented", () => {
  it("search sentences are plain and mention neither safety nor tools", () => {
    expect(ERROR_TEXT.LOOKUP_LIMIT_REACHED).toBe(SEARCH_REACHED);
    expect(ERROR_TEXT.LOOKUP_LIMIT_AFTER_REFUSAL).toBe(SEARCH_AFTER_REFUSAL);
  });
});
