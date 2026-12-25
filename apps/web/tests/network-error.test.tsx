import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthForm } from "@/components/AuthForm";
import { ApiError, NETWORK_ERROR_MESSAGE, request, tokenStore } from "@/lib/api";
import { AuthProvider } from "@/lib/auth";
import { streamChat } from "@/lib/stream";

const EXACT = "We couldn't connect right now. Please check your connection and try again.";
const SECRET_TOKEN = "twg_ses_SECRET-TOKEN-VALUE";
const SECRET_PASSWORD = "hunter2-very-secret";

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { warn = vi.spyOn(console, "warn").mockImplementation(() => {}); tokenStore.set(SECRET_TOKEN); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); tokenStore.clear(); });

const offline = () => vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

describe("network failure message", () => {
  it("uses the exact friendly text, with no technical wording", () => {
    expect(NETWORK_ERROR_MESSAGE).toBe(EXACT);
    expect(NETWORK_ERROR_MESSAGE).not.toMatch(/server|api|render|netlify|supabase|http|fetch/i);
    expect(NETWORK_ERROR_MESSAGE).toBe(NETWORK_ERROR_MESSAGE.trim()); // no leading/trailing space
  });

  it("request() rejects with a NETWORK ApiError carrying the friendly text", async () => {
    offline();
    const err = await request("/api/auth/login", { body: { email: "a@b.co", password: SECRET_PASSWORD }, token: null }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: "NETWORK", message: EXACT });
  });

  it("streamChat() uses the same message for the chat connection", async () => {
    offline();
    await expect(streamChat([{ role: "user", content: "hi" }], () => {})).rejects.toMatchObject({ status: 0, code: "NETWORK", message: EXACT });
  });

  it("keeps technical detail in the developer console only, without secrets", async () => {
    offline();
    await request("/api/auth/login", { body: { email: "a@b.co", password: SECRET_PASSWORD }, query: { q: "private-search" } }).catch(() => {});
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("POST /api/auth/login");
    expect(logged).toContain("Failed to fetch");
    expect(logged).not.toContain(SECRET_TOKEN);
    expect(logged).not.toContain(SECRET_PASSWORD);
    expect(logged).not.toContain("private-search"); // query string is not logged
  });

  it("does not turn HTTP error responses into the network message (existing handling preserved)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Invalid email or password" } }), { status: 401 })));
    await expect(request("/api/auth/login", { body: {}, token: null })).rejects.toMatchObject({ status: 401, code: "UNAUTHENTICATED", message: "Invalid email or password" });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe.each(["login", "register"] as const)("%s form when the network is down", (mode) => {
  it("shows the friendly message in the alert and lets the user retry", async () => {
    offline();
    tokenStore.clear(); // signed-out visitor: AuthProvider makes no session-restore call on mount
    render(<AuthProvider><AuthForm mode={mode} /></AuthProvider>);
    const set = (l: string | RegExp, v: string) => fireEvent.change(screen.getByLabelText(l), { target: { value: v } });
    if (mode === "register") set("Name", "Asha");
    set("Email", "asha@x.in"); set(/Password/, SECRET_PASSWORD);
    await act(async () => { fireEvent.submit(screen.getByRole("button", { name: mode === "login" ? "Log in" : "Create account" }).closest("form")!); });
    expect(await screen.findByRole("alert")).toHaveTextContent(EXACT);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: mode === "login" ? "Log in" : "Create account" })).toBeEnabled();
    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(1); // the real api.ts path ran, once
  });
});
