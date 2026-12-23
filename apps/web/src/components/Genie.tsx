"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/lib/auth";
import { asMenu, asOrder, asPreview, asSearch, pendingPreview, type ChatItem } from "@/lib/chat";
import { useGenie } from "@/lib/genie";
import { rupees } from "@/lib/types";
import { DishRow, RestaurantHeader } from "./Cards";
import { ToolTrace } from "./ToolTrace";
import { Button, Card, ErrorNote, Icon, ICONS, cx } from "./ui";

export const SUGGESTIONS = [
  "Something spicy and vegetarian under ₹300",
  "Order a biryani that arrives in 30 minutes",
  "Light dinner for two, no peanuts",
  "Best-rated dessert near me",
];

export function Genie({ className }: { className?: string }) {
  const { user } = useAuth();
  const { chat, send, stop, retry, reset } = useGenie();
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [chat.items]);
  const preview = pendingPreview(chat.items);

  function submit(e?: FormEvent) { e?.preventDefault(); if (!text.trim() || chat.busy) return; void send(text); setText(""); }

  return (
    <section aria-label="Genie assistant" className={cx("flex flex-col overflow-hidden rounded-3xl border border-stone-200 bg-white shadow-sm", className)}>
      <div className="flex items-center justify-between border-b border-stone-100 px-4 py-3">
        <div><h2 className="font-bold">Ask Genie</h2><p className="text-xs text-stone-500">Respecting your {user?.diet} diet{user?.allergens.length ? ` and ${user.allergens.join(", ")} allergy` : ""}</p></div>
        {chat.items.length > 0 && <button onClick={reset} className="text-xs font-medium text-stone-500 hover:text-brand-700">New chat</button>}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
        {chat.items.length === 0 && (
          <div className="py-4">
            <p className="text-sm text-stone-600">Tell me what you're craving. I'll search, check your diet and allergies, fill the cart and ask before ordering.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {SUGGESTIONS.map((s) => <button key={s} onClick={() => void send(s)} className="rounded-full border border-brand-200 bg-brand-50 px-3 py-1.5 text-sm text-brand-700 transition hover:bg-brand-100">{s}</button>)}
            </div>
          </div>
        )}
        {chat.items.map((it) => <Item key={it.id} it={it} onRetry={retry} />)}
        {chat.busy && chat.items[chat.items.length - 1]?.kind !== "assistant" && <Typing />}
        {preview && !chat.busy && <ConfirmCard onSend={(t) => void send(t)} high={preview.requires_high_value_ack} over={preview.requires_over_budget_ack} total={preview.totals.total} />}
        <div ref={end} />
      </div>

      <form onSubmit={submit} className="flex items-end gap-2 border-t border-stone-100 p-3">
        <textarea aria-label="Message Genie" rows={1} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. a paneer dish under ₹250, medium spicy"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }}
          className="max-h-32 min-h-[44px] flex-1 resize-none rounded-xl border border-stone-300 px-3 py-2.5 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-200" />
        {chat.busy
          ? <Button type="button" variant="outline" onClick={stop}>Stop</Button>
          : <Button type="submit" disabled={!text.trim()} aria-label="Send"><Icon d={ICONS.send} className="h-4 w-4" /></Button>}
      </form>
    </section>
  );
}

const Typing = () => <div className="flex gap-1 px-1 py-2" role="status" aria-label="Genie is thinking">{[0, 1, 2].map((i) => <span key={i} className="dot h-2 w-2 rounded-full bg-brand-400" />)}</div>;

function Item({ it, onRetry }: { it: ChatItem; onRetry: () => void }) {
  if (it.kind === "user") return <div className="flex justify-end"><p className="pop max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-brand-500 px-4 py-2.5 text-sm text-white">{it.text}</p></div>;
  if (it.kind === "assistant") {
    if (!it.text && !it.streaming) return null;
    return <div className="flex"><p data-testid="genie-message" className="pop max-w-[90%] whitespace-pre-wrap rounded-2xl rounded-bl-md bg-stone-100 px-4 py-2.5 text-sm text-stone-800">{it.text || "…"}{it.streaming && it.text && <span className="ml-0.5 inline-block h-3 w-1 animate-pulse bg-stone-400 align-middle" />}</p></div>;
  }
  if (it.kind === "error") return <div className="space-y-2"><ErrorNote>{it.message}{it.retryAfter ? ` Try again in ${it.retryAfter}s.` : ""}</ErrorNote>{it.code !== "aborted" && <Button size="sm" variant="outline" onClick={onRetry}>Retry</Button>}</div>;

  const search = asSearch(it), menu = asMenu(it), preview = asPreview(it), order = asOrder(it);
  return (
    <div>
      <ToolTrace tool={it} />
      {search && search.restaurants.slice(0, 3).map((r) => (
        <Card key={r.id} className="mt-2 p-3"><RestaurantHeader r={r} eta={r.eta_minutes} /><ul className="mt-1 divide-y divide-stone-100">{r.top_dishes.slice(0, 3).map((d) => <DishRow key={d.id} dish={d} restaurantId={r.id} compact />)}</ul></Card>
      ))}
      {menu && <Card className="mt-2 p-3"><RestaurantHeader r={menu.restaurant} /><ul className="mt-1 divide-y divide-stone-100">{menu.dishes.slice(0, 5).map((d) => <DishRow key={d.id} dish={d} restaurantId={menu.restaurant.id} compact />)}</ul></Card>}
      {preview && (
        <Card className="mt-2 border-brand-200 bg-brand-50 p-3 text-sm" >
          <p className="font-bold">Order preview · {preview.restaurant.name}</p>
          <ul className="my-1">{preview.items.map((i) => <li key={i.dish_id} className="flex justify-between"><span>{i.quantity} × {i.name}</span><span>{rupees(i.line_total)}</span></li>)}</ul>
          <p className="flex justify-between border-t border-brand-200 pt-1 font-bold"><span>Total (incl. delivery &amp; tax)</span><span>{rupees(preview.totals.total)}</span></p>
          <p className="text-xs text-stone-600">Arrives in about {preview.eta_minutes} min</p>
        </Card>
      )}
      {order && <Card className="mt-2 border-green-200 bg-green-50 p-3 text-sm"><p className="font-bold">Order placed ✓ <span className="font-mono text-xs">{order.order_id}</span></p><p>Status: {order.status.replaceAll("_", " ").toLowerCase()} · {rupees(order.totals.total)}</p></Card>}
    </div>
  );
}

/** Appears only after a fresh preview. Clicking sends the user's own explicit "yes" through the chat;
 *  the backend gate + confirmation id still decide whether the order can really be placed. */
function ConfirmCard({ onSend, high, over, total }: { onSend: (t: string) => void; high: boolean; over: boolean; total: number }) {
  return (
    <Card className="border-brand-300 p-3" >
      <p className="text-sm font-semibold">Ready to order for {rupees(total)}?</p>
      {(high || over) && <p className="mt-1 text-xs text-amber-800">{high ? "This is above ₹2,000. " : ""}{over ? "This is over your budget. " : ""}Confirming means you accept that.</p>}
      <div className="mt-2 flex gap-2">
        <Button size="sm" onClick={() => onSend(high || over ? "Yes, I confirm the higher amount. Place my order." : "Yes, place my order.")}>Yes, place my order</Button>
        <Button size="sm" variant="outline" onClick={() => onSend("Wait, I want to change something.")}>Change something</Button>
      </div>
    </Card>
  );
}
