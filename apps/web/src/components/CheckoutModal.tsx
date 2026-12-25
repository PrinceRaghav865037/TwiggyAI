"use client";
// Order preview + explicit confirmation. The confirmation_id comes from the backend
// (bound to this user and this exact cart); placing needs the user's click on the
// button below, and the server re-validates everything again before ordering.

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { errMsg, useCart } from "@/lib/cart";
import { rupees, type Preview } from "@/lib/types";
import { Button, ErrorNote, Spinner } from "./ui";

export function CheckoutModal({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const { refresh, setOpen, getLimit } = useCart();
  const limit = getLimit(); // the limit the customer stated in chat (null = only the profile budget applies)
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [overLimit, setOverLimit] = useState(false); // the server refused a preview because the cart is over the stated limit
  const [placing, setPlacing] = useState(false);
  const [ackHigh, setAckHigh] = useState(false);
  const [ackOver, setAckOver] = useState(false);
  const [secs, setSecs] = useState(0);

  const alive = useRef(true);
  // `allowOver` is only ever true after the customer clicks the explicit button below; the server still demands the
  // over-budget acknowledgement at place time (requires_over_budget_ack), so this cannot skip any check.
  const load = useCallback((allowOver: boolean) => {
    setError(null); setOverLimit(false);
    api.previewOrder(limit, allowOver)
      .then((p) => { if (alive.current) { setPreview(p); setSecs(p.expires_in_seconds); } })
      .catch((e) => {
        if (!alive.current) return;
        if (e instanceof ApiError && e.code === "BUDGET_EXCEEDED" && limit && !allowOver) setOverLimit(true);
        else setError(errMsg(e));
      });
  }, [limit]);
  useEffect(() => { alive.current = true; load(false); return () => { alive.current = false; }; }, [load]);
  useEffect(() => {
    if (!preview) return;
    const t = setInterval(() => setSecs((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [preview]);

  const expired = !!preview && secs <= 0;
  const needsAck = (preview?.requires_high_value_ack && !ackHigh) || (preview?.requires_over_budget_ack && !ackOver);

  async function place() {
    if (!preview) return;
    setPlacing(true); setError(null);
    try {
      const order = await api.placeOrder({ confirmation_id: preview.confirmation_id, acknowledge_high_value: ackHigh, acknowledge_over_budget: ackOver });
      await refresh(); setOpen(false); onClose();
      router.push(`/orders?focus=${encodeURIComponent(order.order_id)}`);
    } catch (e) { setError(errMsg(e)); setPlacing(false); }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-end bg-black/40 p-0 sm:place-items-center sm:p-4" role="dialog" aria-modal="true" aria-label="Confirm your order">
      <div className="pop max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 shadow-xl sm:rounded-3xl">
        <h2 className="text-lg font-extrabold">Confirm your order</h2>
        {!preview && !error && !overLimit && <div className="grid place-items-center py-10"><Spinner label="Preparing preview" /></div>}
        {error && <div className="my-3"><ErrorNote>{error}</ErrorNote></div>}
        {overLimit && (
          <div className="my-3 space-y-2">
            <ErrorNote>{`This order is over the ₹${limit} limit you set, including delivery and taxes. Remove something, or choose to go over it.`}</ErrorNote>
            <Button variant="outline" className="w-full" onClick={() => load(true)}>{`Go over my ₹${limit} limit and preview anyway`}</Button>
          </div>
        )}
        {preview && (
          <div className="mt-2 space-y-3 text-sm">
            <p>From <b>{preview.restaurant.name}</b> · arrives in about <b>{preview.eta_minutes} min</b></p>
            <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200">
              {preview.items.map((i) => (
                <li key={i.dish_id} className="flex justify-between px-3 py-2"><span>{i.quantity} × {i.name}</span><span>{rupees(i.line_total)}</span></li>
              ))}
            </ul>
            <div className="space-y-1 text-stone-600">
              <div className="flex justify-between"><span>Item total</span><span>{rupees(preview.totals.subtotal)}</span></div>
              <div className="flex justify-between"><span>Delivery fee</span><span>{rupees(preview.totals.delivery_fee)}</span></div>
              <div className="flex justify-between"><span>Taxes</span><span>{rupees(preview.totals.tax)}</span></div>
              <div className="flex justify-between border-t border-dashed pt-2 text-base font-bold text-ink"><span>Total</span><span>{rupees(preview.totals.total)}</span></div>
            </div>
            <p className="text-stone-500">Delivering to: {preview.delivery_address}</p>
            {preview.warnings.map((w, i) => <p key={i} className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">{w}</p>)}
            {preview.requires_high_value_ack && (
              <label className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2"><input type="checkbox" className="mt-1" checked={ackHigh} onChange={(e) => setAckHigh(e.target.checked)} /><span>I understand this order is above ₹2,000 and want to proceed.</span></label>
            )}
            {preview.requires_over_budget_ack && (
              <label className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2"><input type="checkbox" className="mt-1" checked={ackOver} onChange={(e) => setAckOver(e.target.checked)} /><span>{preview.budget.source === "stated" ? `This order is ${rupees(preview.budget.over_by)} over the ${rupees(preview.budget.budget ?? 0)} limit I set (including delivery and taxes). Place it anyway.` : `This is over my budget of ${rupees(preview.budget.budget ?? 0)}. Place it anyway.`}</span></label>
            )}
            <p className={expired ? "font-semibold text-red-700" : "text-xs text-stone-500"}>{expired ? "This preview expired. Close and preview again." : `Preview valid for ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`}</p>
          </div>
        )}
        <div className="mt-4 flex gap-2">
          <Button variant="outline" className="flex-1" onClick={onClose} disabled={placing}>Back to cart</Button>
          <Button className="flex-1" onClick={() => void place()} disabled={!preview || expired || placing || !!needsAck}>{placing ? "Placing…" : "Confirm & place order"}</Button>
        </div>
      </div>
    </div>
  );
}
