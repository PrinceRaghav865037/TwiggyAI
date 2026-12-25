"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/lib/auth";
import { errMsg } from "@/lib/cart";
import { usePendingStage, type PendingStage } from "@/lib/usePendingStage";
import { Button, ErrorNote, Logo } from "./ui";
import { inputCls, ProfileFields, type ProfileValue } from "./ProfileFields";

// Friendly progress copy. Deliberately free of technical wording: the user only needs to know we're working on it.
const PENDING_COPY: Record<PendingStage, string> = {
  normal: "Signing you in...",
  slow: "Waking up your food assistant...",
  slower: "Still getting things ready. Thanks for your patience!",
};

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const { user, signIn, signUp } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [profile, setProfile] = useState<ProfileValue>({ city: "Bengaluru", diet: "veg", allergens: [], budget: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false); // synchronous guard: state updates are async, so a fast double-submit could slip through
  const stage = usePendingStage(busy);
  useEffect(() => { if (user) router.replace("/explore"); }, [user, router]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError(null);
    try {
      if (mode === "login") await signIn(email, password);
      else await signUp({ email, password, name, city: profile.city, diet: profile.diet, allergens: profile.allergens, defaultBudget: profile.budget ? Number(profile.budget) : null });
    } catch (err) { setError(errMsg(err)); setBusy(false); submitting.current = false; }
  }

  return (
    <div className="grid min-h-screen place-items-center bg-gradient-to-br from-brand-50 via-white to-brand-100 p-4">
      <form onSubmit={submit} aria-busy={busy} className="pop w-full max-w-md space-y-4 rounded-3xl border border-stone-200 bg-white p-6 shadow-lg sm:p-8">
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
        <Button type="submit" className="w-full" disabled={busy}>
          {busy && <span aria-hidden="true" className="mr-2 inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white align-[-2px] motion-reduce:animate-none" />}
          {busy ? "Please wait…" : mode === "login" ? "Log in" : "Create account"}
        </Button>
        {/* Rendered only while the request is genuinely pending; polite so screen readers announce each stage change. */}
        {busy && (
          <div role="status" aria-live="polite" className="rounded-xl bg-brand-50 px-3 py-2 text-center text-sm text-stone-700">
            <p className="font-semibold text-brand-700">{PENDING_COPY[stage]}</p>
            <p className="text-xs text-stone-500">This may take a few moments. Your personalized food experience is almost ready.</p>
          </div>
        )}
        <p className="text-center text-sm text-stone-600">
          {mode === "login" ? <>New here? <Link className="font-semibold text-brand-700" href="/register">Create an account</Link></> : <>Already have an account? <Link className="font-semibold text-brand-700" href="/login">Log in</Link></>}
        </p>
      </form>
    </div>
  );
}
