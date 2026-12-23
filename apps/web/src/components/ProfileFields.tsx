"use client";
import { ALLERGENS, CITIES, DIETS, allergenLabel, type Diet } from "@/lib/types";
import { cx } from "./ui";

export interface ProfileValue { city: string; diet: Diet; allergens: string[]; budget: string }

export const inputCls = "w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-200";

export function ProfileFields({ value, onChange }: { value: ProfileValue; onChange: (v: ProfileValue) => void }) {
  const set = <K extends keyof ProfileValue>(k: K, v: ProfileValue[K]) => onChange({ ...value, [k]: v });
  const toggle = (a: string) => set("allergens", value.allergens.includes(a) ? value.allergens.filter((x) => x !== a) : [...value.allergens, a]);
  return (
    <div className="space-y-4">
      <label className="block text-sm font-medium">City
        <select className={cx(inputCls, "mt-1")} value={value.city} onChange={(e) => set("city", e.target.value)}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select>
      </label>
      <fieldset>
        <legend className="text-sm font-medium">Dietary preference</legend>
        <div className="mt-1 grid grid-cols-2 gap-2">
          {DIETS.map((d) => (
            <label key={d.value} className={cx("cursor-pointer rounded-xl border px-3 py-2 text-sm transition", value.diet === d.value ? "border-brand-500 bg-brand-50" : "border-stone-300 hover:border-brand-400")}>
              <input type="radio" name="diet" className="sr-only" checked={value.diet === d.value} onChange={() => set("diet", d.value)} />
              <span className="block font-semibold">{d.label}</span><span className="block text-xs text-stone-500">{d.hint}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-sm font-medium">Allergies <span className="font-normal text-stone-500">(Genie will never add these)</span></legend>
        <div className="mt-1 flex flex-wrap gap-2">
          {ALLERGENS.map((a) => (
            <label key={a} className={cx("cursor-pointer rounded-full border px-3 py-1 text-sm capitalize transition", value.allergens.includes(a) ? "border-red-400 bg-red-50 text-red-800" : "border-stone-300 hover:border-red-300")}>
              <input type="checkbox" className="sr-only" checked={value.allergens.includes(a)} onChange={() => toggle(a)} />{allergenLabel(a)}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="block text-sm font-medium">Default budget per order (₹) <span className="font-normal text-stone-500">optional</span>
        <input className={cx(inputCls, "mt-1")} inputMode="numeric" placeholder="e.g. 500" value={value.budget} onChange={(e) => set("budget", e.target.value.replace(/\D/g, ""))} />
      </label>
    </div>
  );
}
