"use client";
import { useState } from "react";
import { api } from "@/lib/api";
import { errMsg } from "@/lib/cart";
import { LIFECYCLE, rupees, type Order } from "@/lib/types";
import { Badge, Button, Card, ErrorNote, cx } from "./ui";

const STEP: Record<string, string> = { PLACED: "Order placed", ACCEPTED: "Restaurant accepted", PREPARING: "Preparing", OUT_FOR_DELIVERY: "Out for delivery", DELIVERED: "Delivered", CANCELLED: "Cancelled" };

export function OrderCard({ order, onChange, highlight }: { order: Order; onChange: (o: Order) => void; highlight?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cancelled = order.status === "CANCELLED";
  const reached = new Map(order.timeline.map((t) => [t.status, t.reached_at]));
  const idx = LIFECYCLE.indexOf(order.status);

  async function cancel() {
    if (!window.confirm("Cancel this order?")) return;
    setBusy(true); setErr(null);
    try { onChange(await api.cancelOrder(order.order_id, "Cancelled by customer")); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }

  return (
    <Card className={cx("p-4", highlight && "ring-2 ring-brand-400")}>
      <div className="flex flex-wrap items-start justify-between gap-2" data-testid="order-card" data-status={order.status}>
        <div>
          <p className="font-bold">{order.restaurant.name}</p>
          <p className="font-mono text-xs text-stone-500">{order.order_id}</p>
        </div>
        <Badge tone={cancelled ? "red" : order.status === "DELIVERED" ? "green" : "orange"}>{STEP[order.status]}</Badge>
      </div>
      <p className="mt-2 text-sm text-stone-600">{order.items.map((i) => `${i.quantity}× ${i.name}`).join(", ")}</p>
      <p className="mt-1 text-sm"><b>{rupees(order.totals.total)}</b>{!cancelled && order.status !== "DELIVERED" && <span className="text-stone-500"> · arriving in about {order.eta_remaining_minutes} min</span>}</p>

      {cancelled ? (
        <p className="mt-3 text-sm text-red-700">Cancelled{order.cancel_reason ? `: ${order.cancel_reason}` : ""}.</p>
      ) : (
        <ol className="mt-4 space-y-0" aria-label="Order progress">
          {LIFECYCLE.map((s, i) => {
            const done = i <= idx;
            const at = reached.get(s);
            return (
              <li key={s} className="flex gap-3" aria-current={i === idx ? "step" : undefined}>
                <div className="flex flex-col items-center">
                  <span className={cx("grid h-5 w-5 place-items-center rounded-full text-[10px] font-bold", done ? "bg-brand-500 text-white" : "bg-stone-200 text-stone-400")}>{done ? "✓" : ""}</span>
                  {i < LIFECYCLE.length - 1 && <span className={cx("h-6 w-0.5", i < idx ? "bg-brand-500" : "bg-stone-200")} />}
                </div>
                <div className="-mt-0.5 pb-3 text-sm"><p className={cx(done ? "font-semibold" : "text-stone-400")}>{STEP[s]}</p>{at && <p className="text-xs text-stone-500">{new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p>}</div>
              </li>
            );
          })}
        </ol>
      )}
      <p className="text-xs text-stone-500">Delivering to {order.delivery_address}</p>
      {err && <div className="mt-2"><ErrorNote>{err}</ErrorNote></div>}
      {order.cancellable && <Button variant="outline" size="sm" className="mt-3" disabled={busy} onClick={() => void cancel()}>Cancel order</Button>}
      {!order.cancellable && !cancelled && order.status !== "DELIVERED" && <p className="mt-2 text-xs text-stone-500">It's too late to cancel. The kitchen has started preparing.</p>}
    </Card>
  );
}
