// Remembers the spending limit a customer stated in chat ("budget ₹250 including delivery") across page reloads.
// One key PER USER, so one person's limit can never be read by another account in the same browser, and it is removed on
// logout. It is only a convenience for the UI: the server applies a limit only when the request carries it, and the profile
// budget is always the fallback when nothing is stored.

const PREFIX = "twiggy.limit.";
const valid = (n: number) => Number.isFinite(n) && n > 0 && n <= 1_000_000;
const key = (userId: string) => `${PREFIX}${userId}`;
const store = (): Storage | null => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } };

export const limitStore = {
  get(userId: string): number | null {
    try {
      const raw = store()?.getItem(key(userId));
      if (!raw) return null;
      const n = Number(raw);
      return valid(n) ? n : null; // a tampered or corrupt value is ignored, never trusted
    } catch { return null; }
  },
  set(userId: string, n: number): void { try { if (valid(n)) store()?.setItem(key(userId), String(n)); } catch { /* storage full or blocked: the limit simply isn't remembered */ } },
  clear(userId: string): void { try { store()?.removeItem(key(userId)); } catch { /* ignore */ } },
};
