// Integration-test helpers. Everything here is REAL: real HTTP server, real MCP
// SDK client, real Postgres. Test users are created through the public
// /api/eval/token endpoint and removed afterwards.

import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { LlmProvider } from "../../src/agent/llm/types.js";
import { createApp } from "../../src/app.js";
import { getPrisma } from "../../src/db.js";
import type { Prisma } from "../../src/generated/prisma/client.js";

export const prisma = () => getPrisma();

export interface TestServer { url: string; close(): Promise<void> }
export async function startServer(opts: { llm?: LlmProvider } = {}): Promise<TestServer> {
  const holder = { url: "" };
  // The agent's loopback MCP url points at THIS ephemeral server (known only after listen()).
  const app = createApp({ agent: { llm: opts.llm, mcpUrl: () => holder.url } });
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const { port } = server.address() as AddressInfo;
  holder.url = `http://127.0.0.1:${port}`;
  return { url: holder.url, close: () => new Promise((r) => server.close(() => r())) };
}

export async function api(base: string, path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
    headers: { "content-type": "application/json", ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-json */ }
  return { status: res.status, json, headers: res.headers };
}

export interface Profile { diet: string; allergens?: string[]; city: string; budget?: number }
export async function evalToken(base: string, p: Profile): Promise<string> {
  const r = await api(base, "/api/eval/token", { body: { diet: p.diet, allergens: p.allergens ?? [], city: p.city, budget: p.budget } });
  if (r.status !== 200) throw new Error(`eval token failed: ${r.status} ${JSON.stringify(r.json)}`);
  return r.json.token;
}

export interface ToolResult { isError: boolean; data: any }
export interface McpSession { call(name: string, args?: Record<string, unknown>): Promise<ToolResult>; client: Client; close(): Promise<void> }
export async function mcp(base: string, token: string): Promise<McpSession> {
  const client = new Client({ name: "twiggy-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return {
    client,
    close: () => client.close(),
    async call(name, args = {}) {
      const r: any = await client.callTool({ name, arguments: args });
      const text = r.content?.[0]?.text;
      if (r.isError) { let e: any; try { e = JSON.parse(text).error; } catch { e = { code: "RAW", message: text }; } return { isError: true, data: e }; }
      return { isError: false, data: r.structuredContent };
    },
  };
}

/**
 * Pick a REAL dish from the seeded DB (no hardcoded ids). If no dish matches within
 * the requested city (e.g. no shellfish dish at an open Bengaluru restaurant), widen
 * to any city: cross-city carts are allowed by design, only the guardrails matter.
 */
export async function findDish(where: Prisma.DishWhereInput, opts: { open?: boolean } = {}) {
  const open = opts.open ?? true;
  const base = (restaurant: Prisma.RestaurantWhereInput): Prisma.DishWhereInput => ({ available: true, ...where, restaurant });
  const { restaurant: r, ...rest } = where as { restaurant?: Prisma.RestaurantWhereInput };
  const withCity = { isOpen: open, ...(r ?? {}) };
  const found = await prisma().dish.findFirst({ where: { available: true, ...rest, restaurant: withCity }, include: { restaurant: true }, orderBy: { id: "asc" } });
  if (found) return found;
  void base;
  const { city: _city, ...noCity } = withCity as Prisma.RestaurantWhereInput & { city?: string };
  return prisma().dish.findFirstOrThrow({ where: { available: true, ...rest, restaurant: { ...noCity, isOpen: open } }, include: { restaurant: true }, orderBy: { id: "asc" } });
}

/** Remove every user created through /api/eval/token (and their orders) plus test-registered users. */
export async function cleanupTestUsers() {
  const p = prisma();
  const users = await p.user.findMany({ where: { OR: [{ isEval: true }, { email: { endsWith: "@twiggy-test.local" } }] }, select: { id: true } });
  const ids = users.map((u) => u.id);
  if (!ids.length) return;
  await p.order.deleteMany({ where: { userId: { in: ids } } }); // OrderItem/OrderEvent cascade
  await p.user.deleteMany({ where: { id: { in: ids } } }); // tokens, cart, confirmations, addresses cascade
}
