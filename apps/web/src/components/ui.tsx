"use client";
import type { ButtonHTMLAttributes, ReactNode } from "react";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-2 font-extrabold tracking-tight", className)}>
      <span className="grid h-8 w-8 place-items-center rounded-xl bg-brand-500 text-white shadow-sm" aria-hidden>
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor"><path d="M12 2l1.8 5.2L19 9l-5.2 1.8L12 16l-1.8-5.2L5 9l5.2-1.8L12 2zm7 11l.9 2.6L22.5 16.5l-2.6.9L19 20l-.9-2.6-2.6-.9 2.6-.9L19 13z" /></svg>
      </span>
      <span>Twiggy <span className="text-brand-600">Genie</span></span>
    </span>
  );
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "outline" | "danger"; size?: "sm" | "md" };
export function Button({ variant = "primary", size = "md", className, ...p }: BtnProps) {
  const v = {
    primary: "bg-brand-500 text-white hover:bg-brand-600 disabled:bg-brand-200",
    outline: "border border-stone-300 bg-white text-stone-800 hover:border-brand-400 hover:text-brand-700 disabled:opacity-50",
    ghost: "text-stone-700 hover:bg-stone-100 disabled:opacity-50",
    danger: "bg-red-600 text-white hover:bg-red-700 disabled:opacity-50",
  }[variant];
  return <button {...p} className={cx("inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition active:scale-[.98] disabled:cursor-not-allowed", size === "sm" ? "px-3 py-1.5 text-sm" : "px-4 py-2.5 text-sm", v, className)} />;
}

export const Card = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cx("rounded-2xl border border-stone-200 bg-white shadow-sm", className)}>{children}</div>
);

export function Badge({ children, tone = "stone" }: { children: ReactNode; tone?: "stone" | "green" | "red" | "orange" | "amber" }) {
  const t = { stone: "bg-stone-100 text-stone-700", green: "bg-green-100 text-green-800", red: "bg-red-100 text-red-800", orange: "bg-brand-100 text-brand-700", amber: "bg-amber-100 text-amber-800" }[tone];
  return <span className={cx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", t)}>{children}</span>;
}

export function Spinner({ label }: { label?: string }) {
  return <span role="status" aria-label={label ?? "Loading"} className="inline-block h-5 w-5 animate-spin rounded-full border-2 border-brand-200 border-t-brand-500" />;
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{children}</div>;
}

/** Veg / egg / non-veg marker, India's standard FSSAI convention (square with a dot). */
export function VegMark({ type }: { type: "veg" | "egg" | "nonveg" | string }) {
  const c = type === "veg" ? "border-green-600 text-green-600" : type === "egg" ? "border-amber-500 text-amber-500" : "border-red-600 text-red-600";
  return <span title={type === "nonveg" ? "Non-vegetarian" : type === "egg" ? "Contains egg" : "Vegetarian"} className={cx("inline-grid h-4 w-4 shrink-0 place-items-center rounded-[3px] border-2", c)}><span className="h-1.5 w-1.5 rounded-full bg-current" /></span>;
}

export const Spice = ({ level }: { level: number }) => (
  <span title={`Spice level ${level}/5`} aria-label={`Spice level ${level} of 5`} className="inline-flex gap-px text-xs">
    {Array.from({ length: 5 }, (_, i) => <span key={i} className={i < level ? "text-red-500" : "text-stone-300"}>●</span>)}
  </span>
);

export const Stars = ({ rating }: { rating: number }) => <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-green-700" aria-label={`Rated ${rating} out of 5`}>★ {rating.toFixed(1)}</span>;

export const Icon = ({ d, className }: { d: string; className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={cx("h-5 w-5", className)} aria-hidden><path d={d} /></svg>
);
export const ICONS = {
  explore: "M12 21a9 9 0 100-18 9 9 0 000 18zM15.5 8.5l-2 5-5 2 2-5 5-2z",
  orders: "M6 2l-2 4v14a2 2 0 002 2h12a2 2 0 002-2V6l-2-4H6zM4 6h16M16 10a4 4 0 01-8 0",
  history: "M3 12a9 9 0 109-9 9.7 9.7 0 00-6.7 2.7L3 8M3 3v5h5M12 7v5l3 2",
  profile: "M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2M12 11a4 4 0 100-8 4 4 0 000 8z",
  settings: "M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z",
  cart: "M6 6h15l-1.5 9h-12L6 6zm0 0L5 3H2M9 20a1 1 0 100-2 1 1 0 000 2zm9 0a1 1 0 100-2 1 1 0 000 2z",
  send: "M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z",
  search: "M21 21l-4.3-4.3M17 10a7 7 0 11-14 0 7 7 0 0114 0z",
  menu: "M3 6h18M3 12h18M3 18h18",
  close: "M18 6L6 18M6 6l12 12",
  trash: "M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6",
};
