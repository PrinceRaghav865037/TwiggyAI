"use client";
import { useEffect, useState } from "react";

/** How a pending request feels to the user: `normal` straight away, then friendlier messages if it drags on. */
export type PendingStage = "normal" | "slow" | "slower";

/** Delays are exported so tests (and the copy in AuthForm) stay in step with them. */
export const SLOW_AFTER_MS = 3_000;
export const SLOWER_AFTER_MS = 10_000;

/**
 * Tracks how long a request has genuinely been pending. While `pending` is true it escalates
 * normal -> slow (3 s) -> slower (10 s); the moment `pending` goes false (success OR error) the timers
 * are cleared and the stage resets, so a fast request never shows a "slow" message.
 */
export function usePendingStage(pending: boolean): PendingStage {
  const [stage, setStage] = useState<PendingStage>("normal");
  useEffect(() => {
    setStage("normal");
    if (!pending) return;
    const t1 = setTimeout(() => setStage("slow"), SLOW_AFTER_MS);
    const t2 = setTimeout(() => setStage("slower"), SLOWER_AFTER_MS);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [pending]);
  return stage;
}
