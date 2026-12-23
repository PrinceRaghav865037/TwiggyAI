"use client";
import Link from "next/link";
import { useCart } from "@/lib/cart";
import { allergenLabel, rupees, type Dish, type Restaurant } from "@/lib/types";
import { Badge, Button, Spice, Stars, VegMark, cx } from "./ui";

/** One dish row with an Add button. The backend still re-checks diet/allergens on add. */
export function DishRow({ dish, restaurantId, compact }: { dish: Dish; restaurantId?: string; compact?: boolean }) {
  const { add, busy, cart } = useCart();
  const inCart = cart?.items.find((i) => i.dish_id === dish.id)?.quantity ?? 0;
  const otherRestaurant = !!restaurantId && !!cart?.restaurant && cart.restaurant.id !== restaurantId && cart.items.length > 0;
  return (
    <li className="flex items-start gap-3 py-3" data-testid="dish-row">
      <span className="mt-1"><VegMark type={dish.veg_type} /></span>
      <div className="min-w-0 flex-1">
        <p className="font-medium leading-snug">{dish.name}</p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500">
          <span className="font-semibold text-stone-800">{rupees(dish.price)}</span>
          <Stars rating={dish.rating} /><Spice level={dish.spice_level} /><span>{dish.prep_minutes} min prep</span>
          {dish.jain_friendly && <Badge tone="green">Jain-friendly</Badge>}
        </div>
        {!compact && dish.allergens.length > 0 && <p className="mt-1 text-xs text-stone-500">Contains: {dish.allergens.map(allergenLabel).join(", ")}</p>}
      </div>
      <Button size="sm" variant={inCart ? "outline" : "primary"} disabled={busy}
        onClick={() => void add(dish.id, { replace: otherRestaurant && window.confirm("Your cart has items from another restaurant. Replace them with this dish?") })}>
        {inCart ? `Added (${inCart}) +` : "Add"}
      </Button>
    </li>
  );
}

export function RestaurantHeader({ r, eta }: { r: Restaurant; eta?: number }) {
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/restaurants/${r.id}`} className="text-base font-bold hover:text-brand-700">{r.name}</Link>
        <Stars rating={r.rating} />
        {!r.open && <Badge tone="red">Closed</Badge>}
      </div>
      <p className="text-xs text-stone-500">{r.cuisine} · {r.city}{eta != null && <> · ~{eta} min</>} · {"₹".repeat(Math.max(1, r.price_band))}</p>
      {/* Restaurant text is untrusted: rendered as plain text only; instruction-like sentences were stripped server-side. */}
      {r.description && <p className={cx("mt-1 line-clamp-2 text-sm text-stone-600")}>{r.description}</p>}
      {r.description_flagged && <p className="mt-1 text-xs text-amber-700">Part of this description was hidden because it looked like instructions.</p>}
      {!r.open && r.closed_reason && <p className="mt-1 text-xs text-red-700">{r.closed_reason}. You can't order right now.</p>}
    </div>
  );
}
