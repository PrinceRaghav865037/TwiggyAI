"use client";
import { useEffect, useState } from "react";
import { OrderCard } from "@/components/OrderCard";
import { Badge, Card, ErrorNote, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { errMsg } from "@/lib/cart";
import { rupees, type Order, type OrderSummary } from "@/lib/types";

export default function HistoryPage() {
  const [rows, setRows] = useState<OrderSummary[] | null>(null);
  const [open, setOpen] = useState<Order | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.orders().then((r) => setRows(r.orders)).catch((e) => setError(errMsg(e))); }, []);
  const show = (id: string) => api.order(id).then(setOpen).catch((e) => setError(errMsg(e)));

  return (
    <div className="mx-auto max-w-2xl space-y-3 p-4 sm:p-6">
      <h1 className="text-2xl font-extrabold">Order History</h1>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!rows && !error && <Spinner />}
      {rows?.length === 0 && <p className="text-stone-600">You haven't ordered yet.</p>}
      {rows?.map((o) => (
        <button key={o.order_id} onClick={() => void show(o.order_id)} className="block w-full text-left">
          <Card className="p-4 transition hover:border-brand-400">
            <div className="flex justify-between gap-2"><b>{o.restaurant}</b><Badge tone={o.status === "CANCELLED" ? "red" : o.status === "DELIVERED" ? "green" : "orange"}>{o.status.replaceAll("_", " ").toLowerCase()}</Badge></div>
            <p className="text-sm text-stone-600">{o.item_summary}</p>
            <p className="text-xs text-stone-500">{new Date(o.placed_at).toLocaleString()} · {rupees(o.total)}</p>
          </Card>
        </button>
      ))}
      {open && <div className="pt-2"><OrderCard order={open} onChange={setOpen} /></div>}
    </div>
  );
}
