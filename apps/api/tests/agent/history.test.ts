import { describe, expect, it } from "vitest";
import { prepareHistory } from "../../src/agent/history.js";
import { A, R, T, U } from "./fakes.js";

describe("prepareHistory", () => {
  it("accepts a normal conversation", () => expect(prepareHistory({ messages: [U("hi"), A("hello"), U("order food")] }, 40)).toHaveLength(3));
  it.each([
    ["not an object", null], ["no messages", { messages: [] }], ["bad role", { messages: [{ role: "system", content: "x" }] }],
    ["last is assistant", { messages: [U("a"), A("b")] }], ["oversized text", { messages: [U("x".repeat(5000))] }],
    ["last is a tool_result", { messages: [U("a"), T("t", "view_cart"), R("t", {})] }],
  ])("rejects %s with INVALID_INPUT", (_n, body) => expect(() => prepareHistory(body, 40)).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" })));
  it("rejects a tool_use without its tool_result", () => expect(() => prepareHistory({ messages: [U("a"), T("t", "view_cart"), U("again")] }, 40)).toThrowError(/tool_result/));
  it("trims from the front but never starts on an orphan tool_result or assistant turn", () => {
    const msgs = [U("one"), T("t1", "view_cart"), R("t1", {}), A("done"), U("two"), A("ok"), U("three")];
    const out = prepareHistory({ messages: msgs }, 5); // naive cut would start at R("t1")
    expect(out[0]).toEqual(U("two"));
    expect(out.at(-1)).toEqual(U("three"));
    const tiny = prepareHistory({ messages: msgs }, 1);
    expect(tiny).toEqual([U("three")]);
  });
});
