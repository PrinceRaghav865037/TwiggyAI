"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useAuth } from "@/lib/auth";
import { Spinner } from "@/components/ui";

export default function Home() {
  const { user, loading } = useAuth();
  const router = useRouter();
  useEffect(() => { if (!loading) router.replace(user ? "/explore" : "/login"); }, [user, loading, router]);
  return <div className="grid min-h-screen place-items-center"><Spinner label="Loading Twiggy Genie" /></div>;
}
