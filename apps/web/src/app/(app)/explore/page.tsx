"use client";
import { useEffect, useState, type FormEvent } from "react";
import { RestaurantHeader } from "@/components/Cards";
import { Genie } from "@/components/Genie";
import { inputCls } from "@/components/ProfileFields";
import { Button, Card, ErrorNote, Icon, ICONS, Spinner, cx } from "@/components/ui";
import Link from "next/link";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { errMsg } from "@/lib/cart";
import { CITIES, rupees, type RestaurantHit } from "@/lib/types";

export default function Explore() {
  const { user } = useAuth();
  const [q, setQ] = useState(""), [cuisine, setCuisine] = useState(""), [maxPrice, setMaxPrice] = useState(""), [minRating, setMinRating] = useState(""), [maxEta, setMaxEta] = useState("");
  const [vegOnly, setVegOnly] = useState(false);
  const [city, setCity] = useState(user?.city ?? "Bengaluru");
  const [rows, setRows] = useState<RestaurantHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function search(e?: FormEvent) {
    e?.preventDefault(); setBusy(true); setError(null);
    try {
      const r = await api.restaurants({ city, query: q, cuisine, max_price: maxPrice, min_rating: minRating, max_eta_minutes: maxEta, veg_only: vegOnly || undefined, limit: 12 });
      setRows(r.restaurants);
    } catch (err) { setError(errMsg(err)); } finally { setBusy(false); }
  }
  useEffect(() => { void search(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
      <div className="rounded-3xl bg-gradient-to-r from-brand-500 to-brand-400 p-6 text-white shadow-sm">
        <h1 className="text-2xl font-extrabold sm:text-3xl">Hi {user?.name.split(" ")[0]}, what are you craving?</h1>
        <p className="mt-1 text-white/90">Just ask. Genie finds it, checks it against your diet and allergies, and asks before ordering.</p>
      </div>

      <Genie className="h-[28rem]" />

      <section aria-label="Find food">
        <h2 className="mb-2 text-lg font-bold">Browse restaurants</h2>
        <form onSubmit={search} className="grid gap-2 sm:grid-cols-6">
          <div className="relative sm:col-span-3"><Icon d={ICONS.search} className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-stone-400" /><input aria-label="Search food" className={cx(inputCls, "pl-9")} placeholder="Dish or restaurant, e.g. biryani" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <select aria-label="City" className={cx(inputCls, "sm:col-span-1")} value={city} onChange={(e) => setCity(e.target.value)}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select>
          <input aria-label="Cuisine" className={cx(inputCls, "sm:col-span-2")} placeholder="Cuisine" value={cuisine} onChange={(e) => setCuisine(e.target.value)} />
          <input aria-label="Max dish price" inputMode="numeric" className={inputCls} placeholder="Max ₹/dish" value={maxPrice} onChange={(e) => setMaxPrice(e.target.value.replace(/\D/g, ""))} />
          <select aria-label="Minimum rating" className={inputCls} value={minRating} onChange={(e) => setMinRating(e.target.value)}><option value="">Any rating</option><option value="3.5">3.5+</option><option value="4">4.0+</option><option value="4.5">4.5+</option></select>
          <select aria-label="Maximum delivery time" className={inputCls} value={maxEta} onChange={(e) => setMaxEta(e.target.value)}><option value="">Any ETA</option><option value="30">≤ 30 min</option><option value="45">≤ 45 min</option><option value="60">≤ 60 min</option></select>
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={vegOnly} onChange={(e) => setVegOnly(e.target.checked)} /> Veg only</label>
          <Button type="submit" disabled={busy} className="sm:col-span-1">Search</Button>
        </form>
        <p className="mt-2 text-xs text-stone-500">Results already exclude dishes that don't fit your {user?.diet} diet{user?.allergens.length ? ` and ${user.allergens.join(", ")} allergies` : ""}.</p>

        <div className="mt-3 space-y-3">
          {error && <ErrorNote>{error}</ErrorNote>}
          {busy && !rows && <Spinner label="Searching" />}
          {rows?.length === 0 && <p className="text-stone-600">No restaurants match those filters. Try loosening one.</p>}
          {rows?.map((r) => (
            <Card key={r.id} className="p-4">
              <RestaurantHeader r={r} eta={r.eta_minutes} />
              <p className="mt-2 text-sm text-stone-600">{r.top_dishes.slice(0, 3).map((d) => `${d.name} (${rupees(d.price)})`).join(" · ")}</p>
              <Link href={`/restaurants/${r.id}`} className="mt-2 inline-block text-sm font-semibold text-brand-700">View menu →</Link>
            </Card>
          ))}
        </div>
      </section>
    </div>
  );
}
