"use client";
import Link from "next/link";
import { use, useEffect, useState } from "react";
import { DishRow, RestaurantHeader } from "@/components/Cards";
import { Card, ErrorNote, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { errMsg } from "@/lib/cart";
import type { MenuResult } from "@/lib/types";

export default function MenuPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [menu, setMenu] = useState<MenuResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.menu(id).then(setMenu).catch((e) => setError(errMsg(e))); }, [id]);
  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4 sm:p-6">
      <Link href="/explore" className="text-sm font-medium text-brand-700">← Back to Explore</Link>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!menu && !error && <Spinner label="Loading menu" />}
      {menu && (
        <Card className="p-4">
          <RestaurantHeader r={menu.restaurant} />
          {menu.hidden_for_your_profile > 0 && <p className="mt-2 rounded-lg bg-stone-100 px-3 py-2 text-xs text-stone-600">{menu.hidden_for_your_profile} dishes are hidden because they don't match your diet or allergies.</p>}
          <ul className="mt-2 divide-y divide-stone-100">{menu.dishes.map((d) => <DishRow key={d.id} dish={d} restaurantId={menu.restaurant.id} />)}</ul>
        </Card>
      )}
    </div>
  );
}
