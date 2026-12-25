"use client";
import { useState } from "react";
import { useCart } from "@/lib/cart";
import { rupees } from "@/lib/types";
import { Button, ErrorNote, Icon, ICONS, VegMark, cx } from "./ui";
import { CheckoutModal } from "./CheckoutModal";

export function CartPanel({ className }: { className?: string }) {
  const { cart, error, busy, setQty, remove, clear } = useCart();
  const [checkout, setCheckout] = useState(false);
  const empty = !cart || cart.items.length === 0;
  const blocked = !!cart?.problems.length;

  return (
    <aside className={cx("flex h-full flex-col bg-white", className)} aria-label="Your cart">
      <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3">
        <h2 className="flex items-center gap-2 font-bold"><Icon d={ICONS.cart} /> Your cart</h2>
        {!empty && <button onClick={() => void clear()} disabled={busy} className="text-xs font-medium text-stone-500 hover:text-red-600">Clear</button>}
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        {error && <ErrorNote>{error}</ErrorNote>}
        {empty ? (
          <div className="grid h-full place-items-center text-center text-sm text-stone-500">
            <div><p className="text-3xl" aria-hidden>🛒</p><p className="mt-2 font-medium text-stone-700">Your cart is empty</p><p>Ask Genie for something tasty, or browse a menu.</p></div>
          </div>
        ) : (
          <>
            <p className="mb-3 text-sm text-stone-500">From <span className="font-semibold text-stone-800">{cart!.restaurant?.name}</span></p>
            <ul className="space-y-3">
              {cart!.items.map((it) => (
                <li key={it.dish_id} className="flex items-start gap-2" data-testid="cart-item">
                  <span className="mt-1"><VegMark type={it.veg_type} /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{it.name}</p>
                    <p className="text-xs text-stone-500">{rupees(it.unit_price)} each</p>
                  </div>
                  <div className="flex items-center rounded-lg border border-stone-200">
                    <button aria-label={`Decrease ${it.name}`} className="px-2 py-1 hover:bg-stone-100" disabled={busy} onClick={() => void setQty(it.dish_id, it.quantity - 1)}>−</button>
                    <span className="w-6 text-center text-sm font-semibold" aria-label={`Quantity of ${it.name}`}>{it.quantity}</span>
                    <button aria-label={`Increase ${it.name}`} className="px-2 py-1 hover:bg-stone-100" disabled={busy} onClick={() => void setQty(it.dish_id, it.quantity + 1)}>+</button>
                  </div>
                  <p className="w-14 text-right text-sm font-semibold">{rupees(it.line_total)}</p>
                  <button aria-label={`Remove ${it.name}`} className="p-1 text-stone-400 hover:text-red-600" disabled={busy} onClick={() => void remove(it.dish_id)}><Icon d={ICONS.trash} className="h-4 w-4" /></button>
                </li>
              ))}
            </ul>

            {cart!.problems.map((p, i) => <div key={i} className="mt-3"><ErrorNote>{p.message}</ErrorNote></div>)}
          </>
        )}
      </div>

      {!empty && (
        <div className="space-y-2 border-t border-stone-200 px-4 py-3 text-sm">
          <Row label="Item total" value={cart!.totals.subtotal} />
          <Row label="Delivery fee" value={cart!.totals.delivery_fee} />
          <Row label="Taxes (GST 5%)" value={cart!.totals.tax} />
          <div className="flex justify-between border-t border-dashed border-stone-300 pt-2 text-base font-bold"><span>To pay</span><span data-testid="cart-total">{rupees(cart!.totals.total)}</span></div>
          {cart!.budget.budget != null && (
            <p className={cx("text-xs", cart!.budget.over_budget ? "font-semibold text-red-700" : "text-stone-500")}>
              {(() => { const b = cart!.budget; const what = b.source === "stated" ? "limit for this order" : "budget"; return b.over_budget ? `₹${b.over_by} over your ₹${b.budget} ${what}` : `Within your ₹${b.budget} ${what}`; })()}
            </p>
          )}
          {cart!.budget.high_value && <p className="text-xs font-semibold text-amber-700">Orders above ₹2,000 need an extra confirmation.</p>}
          <Button className="w-full" disabled={busy || blocked} onClick={() => setCheckout(true)}>Preview order</Button>
        </div>
      )}
      {checkout && <CheckoutModal onClose={() => setCheckout(false)} />}
    </aside>
  );
}

const Row = ({ label, value }: { label: string; value: number }) => <div className="flex justify-between text-stone-600"><span>{label}</span><span>{rupees(value)}</span></div>;
