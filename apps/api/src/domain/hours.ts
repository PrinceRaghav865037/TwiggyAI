// Restaurant availability.
//
// The dataset README is explicit: `is_open: false` restaurants must not take orders.
// `open_hours` is also present. Enforcing wall-clock hours would make automated
// tests fail depending on the hour they run, so it is OPT-IN (ENFORCE_OPEN_HOURS=true).
// The `is_open` flag is ALWAYS enforced.

const IST_OFFSET_MIN = 330;

export function parseHours(h: string): { open: number; close: number } | null {
  const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(h.trim());
  if (!m) return null;
  return { open: Number(m[1]) * 60 + Number(m[2]), close: Number(m[3]) * 60 + Number(m[4]) };
}

/** Minutes since midnight in IST for a given instant. */
export function istMinutes(now: Date): number {
  const utcMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  return (utcMin + IST_OFFSET_MIN) % 1440;
}

/** Handles overnight windows such as 18:00-02:00. */
export function withinHours(openHours: string, now: Date): boolean {
  const p = parseHours(openHours);
  if (!p) return false;
  const t = istMinutes(now);
  return p.open <= p.close ? t >= p.open && t < p.close : t >= p.open || t < p.close;
}

export interface OpenState {
  open: boolean;
  reason?: "CLOSED_FLAG" | "OUTSIDE_HOURS";
}

export function restaurantOpenState(
  r: { isOpen: boolean; openHours: string },
  now: Date,
  enforceHours: boolean,
): OpenState {
  if (!r.isOpen) return { open: false, reason: "CLOSED_FLAG" };
  if (enforceHours && !withinHours(r.openHours, now)) return { open: false, reason: "OUTSIDE_HOURS" };
  return { open: true };
}
