"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/lib/auth";
import { errMsg } from "@/lib/cart";
import { Button, ErrorNote, Logo } from "./ui";
import { inputCls, ProfileFields, type ProfileValue } from "./ProfileFields";

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const { user, signIn, signUp } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [profile, setProfile] = useState<ProfileValue>({ city: "Bengaluru", diet: "veg", allergens: [], budget: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (user) router.replace("/explore"); }, [user, router]);

  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      if (mode === "login") await signIn(email, password);
      else await signUp({ email, password, name, city: profile.city, diet: profile.diet, allergens: profile.allergens, defaultBudget: profile.budget ? Number(profile.budget) : null });
    } catch (err) { setError(errMsg(err)); setBusy(false); }
  }

  return (
    <div className="grid min-h-screen place-items-center bg-gradient-to-br from-brand-50 via-white to-brand-100 p-4">
      <form onSubmit={submit} className="pop w-full max-w-md space-y-4 rounded-3xl border border-stone-200 bg-white p-6 shadow-lg sm:p-8">
        <Logo className="text-xl" />
        <div>
          <h1 className="text-2xl font-extrabold">{mode === "login" ? "Welcome back" : "Create your account"}</h1>
          <p className="text-sm text-stone-600">{mode === "login" ? "Log in to order with Genie." : "Tell us how you eat. Genie will respect it on every order."}</p>
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        {mode === "register" && <label className="block text-sm font-medium">Name<input required className={`${inputCls} mt-1`} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>}
        <label className="block text-sm font-medium">Email<input required type="email" className={`${inputCls} mt-1`} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></label>
        <label className="block text-sm font-medium">Password{mode === "register" && <span className="font-normal text-stone-500"> (8+ characters)</span>}
          <input required type="password" minLength={mode === "register" ? 8 : 1} className={`${inputCls} mt-1`} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === "login" ? "current-password" : "new-password"} />
        </label>
        {mode === "register" && <ProfileFields value={profile} onChange={setProfile} />}
        <Button type="submit" className="w-full" disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Log in" : "Create account"}</Button>
        <p className="text-center text-sm text-stone-600">
          {mode === "login" ? <>New here? <Link className="font-semibold text-brand-700" href="/register">Create an account</Link></> : <>Already have an account? <Link className="font-semibold text-brand-700" href="/login">Log in</Link></>}
        </p>
      </form>
    </div>
  );
}
