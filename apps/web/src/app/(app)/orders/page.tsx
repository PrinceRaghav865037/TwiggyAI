"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { OrderCard } from "@/components/OrderCard";
import { Button, ErrorNote, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { errMsg } from "@/lib/cart";
import type { Order } from "@/lib/types";

// Active orders. The server derives status from elapsed time, so polling shows live progress.
function Active() {
  const focus = useSearchParams().get("focus");
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { orders: list } = await api.orders(true);
      setOrders(await Promise.all(list.map((o) => api.order(o.order_id))));
      setError(null);
    } catch (e) { setError(errMsg(e)); }
  }, []);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 5000); return () => clearInterval(t); }, [load]);

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4 sm:p-6">
      <h1 className="text-2xl font-extrabold">My Orders</h1>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!orders && !error && <Spinner label="Loading orders" />}
      {orders?.length === 0 && <div className="rounded-2xl border border-dashed border-stone-300 p-8 text-center text-stone-600"><p>No active orders.</p><Link href="/explore"><Button className="mt-3">Order something</Button></Link></div>}
      {orders?.map((o) => <OrderCard key={o.order_id} order={o} highlight={o.order_id === focus} onChange={(n) => setOrders((cur) => cur?.map((x) => (x.order_id === n.order_id ? n : x)) ?? null)} />)}
    </div>
  );
}
export default function OrdersPage() { return <Suspense fallback={<Spinner />}><Active /></Suspense>; }
