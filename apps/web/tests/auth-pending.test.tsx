import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthForm } from "@/components/AuthForm";
import { api, ApiError, NETWORK_ERROR_MESSAGE } from "@/lib/api";
import { AuthProvider } from "@/lib/auth";
import { usePendingStage } from "@/lib/usePendingStage";
import { USER } from "./helpers";

const FIRST = "Signing you in...";
const SLOW = "Waking up your food assistant...";
const SLOWER = "Still getting things ready. Thanks for your patience!";
const SUPPORT = "This may take a few moments. Your personalized food experience is almost ready.";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

/** Fills the (login or register) form with fireEvent so fake timers stay in control, then submits. */
function fill(mode: "login" | "register") {
  const set = (label: string | RegExp, v: string) => fireEvent.change(screen.getByLabelText(label), { target: { value: v } });
  if (mode === "register") set("Name", "Asha");
  set("Email", "asha@x.in");
  set(/Password/, "supersecret1");
}
const submit = () => fireEvent.submit(screen.getByRole("button", { name: /Please wait|Log in|Create account/ }).closest("form")!);
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

describe("usePendingStage", () => {
  it("escalates normal -> slow (3 s) -> slower (10 s) only while pending, and resets after", () => {
    const { result, rerender } = renderHook(({ p }) => usePendingStage(p), { initialProps: { p: false } });
    expect(result.current).toBe("normal");
    rerender({ p: true });
    expect(result.current).toBe("normal");
    act(() => { vi.advanceTimersByTime(2_999); }); expect(result.current).toBe("normal");
    act(() => { vi.advanceTimersByTime(1); }); expect(result.current).toBe("slow");
    act(() => { vi.advanceTimersByTime(6_999); }); expect(result.current).toBe("slow");
    act(() => { vi.advanceTimersByTime(1); }); expect(result.current).toBe("slower");
    rerender({ p: false });
    expect(result.current).toBe("normal");
  });
  it("never reaches slow when the request finishes quickly", () => {
    const { result, rerender } = renderHook(({ p }) => usePendingStage(p), { initialProps: { p: true } });
    act(() => { vi.advanceTimersByTime(1_500); });
    rerender({ p: false });
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(result.current).toBe("normal");
  });
});

describe.each(["login", "register"] as const)("AuthForm %s pending experience", (mode) => {
  const spy = () => (mode === "login" ? vi.spyOn(api, "login") : vi.spyOn(api, "register"));
  const mount = () => render(<AuthProvider><AuthForm mode={mode} /></AuthProvider>);

  it("shows nothing before submit, the friendly message at once, then escalates at 3 s and 10 s", async () => {
    spy().mockReturnValue(new Promise(() => {})); // genuinely pending
    mount(); fill(mode);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    submit();
    expect(screen.getByRole("status")).toHaveTextContent(FIRST);
    expect(screen.getByRole("status")).toHaveTextContent(SUPPORT);
    expect(screen.queryByText(SLOW)).not.toBeInTheDocument();
    await tick(2_900); expect(screen.getByRole("status")).toHaveTextContent(FIRST);
    await tick(100); expect(screen.getByRole("status")).toHaveTextContent(SLOW);
    await tick(6_900); expect(screen.getByRole("status")).toHaveTextContent(SLOW);
    await tick(100); expect(screen.getByRole("status")).toHaveTextContent(SLOWER);
    expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
  });

  it("never shows cold-start copy for a fast failure, keeps the error alert and re-enables the form", async () => {
    spy().mockRejectedValue(new ApiError(401, "UNAUTHENTICATED", "Invalid email or password"));
    mount(); fill(mode); submit();
    await tick(50);
    expect(screen.queryByText(SLOW)).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid email or password");
    expect(screen.getByRole("button", { name: mode === "login" ? "Log in" : "Create account" })).toBeEnabled();
    await tick(20_000);
    expect(screen.queryByText(SLOW)).not.toBeInTheDocument();
  });

  it("clears the status and shows the error when a slow request finally fails", async () => {
    let reject!: (e: unknown) => void;
    spy().mockReturnValue(new Promise((_, r) => { reject = r; }));
    mount(); fill(mode); submit();
    await tick(4_000); expect(screen.getByRole("status")).toHaveTextContent(SLOW);
    await act(async () => { reject(new ApiError(0, "NETWORK", NETWORK_ERROR_MESSAGE)); });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("We couldn't connect right now. Please check your connection and try again.");
  });

  it("blocks duplicate submissions while pending, and allows a retry after a failure", async () => {
    const s = spy(); s.mockReturnValue(new Promise(() => {}));
    mount(); fill(mode);
    submit(); submit(); submit();
    expect(s).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Please wait…" })).toBeDisabled();
  });

  it("allows another attempt after a failure (guard is released)", async () => {
    const s = spy(); s.mockRejectedValueOnce(new ApiError(401, "UNAUTHENTICATED", "Invalid email or password"));
    mount(); fill(mode); submit(); await tick(10);
    s.mockResolvedValueOnce({ user: USER, token: "t" });
    submit(); await tick(10);
    expect(s).toHaveBeenCalledTimes(2);
  });

  it("uses no infrastructure wording anywhere in the pending copy", async () => {
    spy().mockReturnValue(new Promise(() => {}));
    mount(); fill(mode); submit(); await tick(11_000);
    expect(screen.getByRole("status").textContent).not.toMatch(/render|server|api|backend|cold|netlify|supabase|instance/i);
  });
});
