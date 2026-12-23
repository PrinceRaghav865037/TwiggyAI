"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useAuth } from "@/lib/auth";
import { CartProvider, useCart } from "@/lib/cart";
import { GenieProvider } from "@/lib/genie";
import { CartPanel } from "./CartPanel";
import { Icon, ICONS, Logo, Spinner, cx } from "./ui";

const NAV = [
  { href: "/explore", label: "Explore", icon: ICONS.explore },
  { href: "/orders", label: "My Orders", icon: ICONS.orders },
  { href: "/history", label: "Order History", icon: ICONS.history },
  { href: "/profile", label: "Profile", icon: ICONS.profile },
  { href: "/settings", label: "Settings", icon: ICONS.settings },
];

export function AppShell({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  useEffect(() => { if (!loading && !user) router.replace("/login"); }, [loading, user, router]);
  if (loading || !user) return <div className="grid min-h-screen place-items-center"><Spinner label="Loading" /></div>;
  return <CartProvider><GenieProvider><Frame>{children}</Frame></GenieProvider></CartProvider>;
}

function Frame({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { user, signOut } = useAuth();
  const { cart, open, setOpen } = useCart();
  const [nav, setNav] = useState(false);
  const count = cart?.items.reduce((n, i) => n + i.quantity, 0) ?? 0;
  useEffect(() => setNav(false), [path]);

  const Nav = (
    <nav className="flex h-full flex-col" aria-label="Main">
      <div className="px-4 py-5"><Logo className="text-lg" /></div>
      <ul className="flex-1 space-y-1 px-3">
        {NAV.map((n) => {
          const on = path === n.href || path.startsWith(n.href + "/") || (n.href === "/explore" && path.startsWith("/restaurants"));
          return (
            <li key={n.href}>
              <Link href={n.href} aria-current={on ? "page" : undefined} className={cx("flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition", on ? "bg-brand-50 text-brand-700" : "text-stone-600 hover:bg-stone-100")}>
                <Icon d={n.icon} /> {n.label}
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="border-t border-stone-200 p-4 text-sm">
        <p className="truncate font-semibold">{user!.name}</p>
        <p className="truncate text-xs text-stone-500">{user!.city} · {user!.diet}</p>
        <button onClick={() => void signOut()} className="mt-2 text-xs font-semibold text-stone-500 hover:text-red-600">Log out</button>
      </div>
    </nav>
  );

  return (
    <div className="flex h-screen overflow-hidden">
      <div className="hidden w-60 shrink-0 border-r border-stone-200 bg-white lg:block">{Nav}</div>
      {nav && (
        <div className="fixed inset-0 z-40 flex lg:hidden"><div className="pop w-64 bg-white shadow-xl">{Nav}</div><button aria-label="Close menu" className="flex-1 bg-black/40" onClick={() => setNav(false)} /></div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b border-stone-200 bg-white px-4 py-2.5 lg:hidden">
          <button aria-label="Open menu" onClick={() => setNav(true)} className="rounded-lg p-1.5 hover:bg-stone-100"><Icon d={ICONS.menu} /></button>
          <Logo />
          <button aria-label={`Open cart, ${count} items`} onClick={() => setOpen(true)} className="relative rounded-lg p-1.5 hover:bg-stone-100">
            <Icon d={ICONS.cart} />
            {count > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-brand-500 px-1 text-[10px] font-bold text-white">{count}</span>}
          </button>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
      </div>
      <div className="hidden w-80 shrink-0 border-l border-stone-200 xl:block"><CartPanel /></div>
      {open && (
        <div className="fixed inset-0 z-40 flex justify-end xl:hidden"><button aria-label="Close cart" className="flex-1 bg-black/40" onClick={() => setOpen(false)} /><div className="pop w-full max-w-sm shadow-xl"><CartPanel /></div></div>
      )}
    </div>
  );
}
