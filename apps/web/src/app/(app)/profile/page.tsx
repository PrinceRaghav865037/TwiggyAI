"use client";
import { useEffect, useState, type FormEvent } from "react";
import { inputCls, ProfileFields, type ProfileValue } from "@/components/ProfileFields";
import { Button, Card, ErrorNote } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { errMsg } from "@/lib/cart";
import type { Address } from "@/lib/types";

export default function ProfilePage() {
  const { user, setUser } = useAuth();
  const [v, setV] = useState<ProfileValue>({ city: user?.city ?? "Bengaluru", diet: user?.diet ?? "veg", allergens: user?.allergens ?? [], budget: user?.defaultBudget ? String(user.defaultBudget) : "" });
  const [name, setName] = useState(user?.name ?? "");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [addrs, setAddrs] = useState<Address[]>([]);
  const [label, setLabel] = useState("Home"), [line1, setLine1] = useState("");

  useEffect(() => { api.addresses().then((r) => setAddrs(r.addresses)).catch(() => {}); }, []);

  async function save(e: FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null);
    try {
      const r = await api.updateProfile({ name, city: v.city, diet: v.diet, allergens: v.allergens, budget: v.budget ? Number(v.budget) : null });
      setUser(r.user); setMsg({ ok: true, text: "Saved. Genie and the cart will use this from now on." });
    } catch (err) { setMsg({ ok: false, text: errMsg(err) }); } finally { setBusy(false); }
  }
  async function addAddress(e: FormEvent) {
    e.preventDefault();
    try { const r = await api.addAddress({ label, line1, city: v.city, isDefault: addrs.length === 0 }); setAddrs((a) => [...a, r.address]); setLine1(""); setMsg(null); }
    catch (err) { setMsg({ ok: false, text: errMsg(err) }); }
  }

  return (
    <div className="mx-auto max-w-xl space-y-6 p-4 sm:p-6">
      <h1 className="text-2xl font-extrabold">Profile</h1>
      <Card className="p-5">
        <form onSubmit={save} className="space-y-4">
          <label className="block text-sm font-medium">Name<input className={`${inputCls} mt-1`} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <p className="text-sm text-stone-500">{user?.email}</p>
          <ProfileFields value={v} onChange={setV} />
          {msg && (msg.ok ? <p role="status" className="rounded-xl bg-green-50 px-3 py-2 text-sm text-green-800">{msg.text}</p> : <ErrorNote>{msg.text}</ErrorNote>)}
          <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save changes"}</Button>
        </form>
      </Card>
      <Card className="p-5">
        <h2 className="font-bold">Delivery addresses</h2>
        <ul className="mt-2 space-y-2 text-sm">
          {addrs.map((a) => (
            <li key={a.id} className="flex items-center justify-between rounded-xl bg-stone-50 px-3 py-2"><span><b>{a.label}</b> · {a.line1}, {a.city}{a.isDefault && " (default)"}</span>
              <button className="text-xs text-red-600" onClick={() => void api.deleteAddress(a.id).then(() => setAddrs((x) => x.filter((y) => y.id !== a.id)))}>Remove</button></li>
          ))}
          {addrs.length === 0 && <li className="text-stone-500">No saved address. Orders go to the centre of {v.city}.</li>}
        </ul>
        <form onSubmit={addAddress} className="mt-3 flex flex-wrap gap-2">
          <input aria-label="Address label" className={`${inputCls} w-24`} value={label} onChange={(e) => setLabel(e.target.value)} />
          <input aria-label="Address line" required minLength={3} className={`${inputCls} min-w-0 flex-1`} placeholder="Street, area" value={line1} onChange={(e) => setLine1(e.target.value)} />
          <Button type="submit" variant="outline">Add</Button>
        </form>
      </Card>
    </div>
  );
}
