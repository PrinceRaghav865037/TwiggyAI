// Deployment-facing configuration: CORS origins, trusted proxy, health check.
// No database is touched (health, preflight and rate-limit paths never reach Prisma).
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

process.env.CORS_ORIGINS = "https://genie.example.app/, https://other.example.app";
process.env.TRUST_PROXY = "1";

const { parseOrigins, parseTrustProxy } = await import("../src/config.js");
const { createApp } = await import("../src/app.js");

describe("parseOrigins", () => {
  it("trims whitespace and trailing slashes, which a browser Origin header never has", () => {
    expect(parseOrigins(" https://a.app/ , https://b.app// ,")).toEqual(["https://a.app", "https://b.app"]);
  });
  it("defaults to the local web app only", () => {
    expect(parseOrigins(undefined)).toEqual(["http://localhost:3000"]);
  });
});

describe("parseTrustProxy", () => {
  it("defaults to one hop, accepts a number, and 'false' disables it", () => {
    expect(parseTrustProxy(undefined)).toBe(1);
    expect(parseTrustProxy("")).toBe(1);
    expect(parseTrustProxy("2")).toBe(2);
    expect(parseTrustProxy("false")).toBe(false);
    expect(parseTrustProxy("garbage")).toBe(1);
  });
});

describe("HTTP behaviour a deployment depends on", () => {
  let base = "";
  let close: () => void = () => {};
  beforeAll(async () => {
    const server = createApp().listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  it("/health answers 200 without authentication (Render health check)", async () => {
    const r = await fetch(`${base}/health`);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true });
  });

  it("allows the configured web origin (trailing slash in the env var tolerated) and no other", async () => {
    const allowed = await fetch(`${base}/api/restaurants`, { method: "OPTIONS", headers: { Origin: "https://genie.example.app", "Access-Control-Request-Method": "GET" } });
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://genie.example.app");
    const denied = await fetch(`${base}/api/restaurants`, { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "GET" } });
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("answers the browser preflight for the streaming chat call (POST + Authorization + JSON)", async () => {
    const r = await fetch(`${base}/api/agent/chat`, {
      method: "OPTIONS",
      headers: { Origin: "https://genie.example.app", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type" },
    });
    expect(r.status).toBeLessThan(300);
    expect(r.headers.get("access-control-allow-origin")).toBe("https://genie.example.app");
    expect(r.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("authorization");
  });

  it("/mcp is reachable from any origin (bearer auth is the protection) and still refuses without a token", async () => {
    const pre = await fetch(`${base}/mcp`, { method: "OPTIONS", headers: { Origin: "https://anything.example", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type" } });
    expect(pre.headers.get("access-control-allow-origin")).toBe("https://anything.example");
    const r = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toBeTruthy();
  });

  it("trust proxy is applied from TRUST_PROXY (so req.ip, and the rate limiter, see the real client behind the platform proxy)", () => {
    expect(createApp().get("trust proxy")).toBe(1);
  });
});
