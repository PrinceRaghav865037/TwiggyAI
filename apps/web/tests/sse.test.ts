import { describe, expect, it } from "vitest";
import { readSse } from "@/lib/sse";

const stream = (chunks: string[]) => new ReadableStream<Uint8Array>({ start(c) { const e = new TextEncoder(); chunks.forEach((x) => c.enqueue(e.encode(x))); c.close(); } });
const collect = async (chunks: string[]) => { const out = []; for await (const e of readSse(stream(chunks))) out.push(e); return out; };

describe("readSse", () => {
  it("parses events and ignores keep-alive comments", async () => {
    const r = await collect([": ping\n\n", 'event: text\ndata: {"a":1}\n\n', 'event: done\ndata: {}\n\n']);
    expect(r).toEqual([{ event: "text", data: '{"a":1}' }, { event: "done", data: "{}" }]);
  });
  it("reassembles an event split across network chunks, even mid-UTF-8", async () => {
    const full = new TextEncoder().encode('event: text\ndata: {"t":"₹300"}\n\n');
    const cut = 22; // lands inside the 3-byte ₹
    const s = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(full.slice(0, cut)); c.enqueue(full.slice(cut)); c.close(); } });
    const out = []; for await (const e of readSse(s)) out.push(e);
    expect(out).toEqual([{ event: "text", data: '{"t":"₹300"}' }]);
  });
  it("handles CRLF and multi-line data", async () => {
    expect(await collect(["event: x\r\ndata: a\r\ndata: b\r\n\r\n"])).toEqual([{ event: "x", data: "a\nb" }]);
  });
  it("flushes a final event with no trailing blank line", async () => {
    expect(await collect(["event: done\ndata: {}"])).toEqual([{ event: "done", data: "{}" }]);
  });
});
