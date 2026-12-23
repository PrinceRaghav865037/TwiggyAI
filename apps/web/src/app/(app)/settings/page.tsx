"use client";
import { useState } from "react";
import { Button, Card, ErrorNote } from "@/components/ui";
import { API_URL, api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { errMsg } from "@/lib/cart";

export default function SettingsPage() {
  const { signOut } = useAuth();
  const [token, setToken] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const mcp = `${API_URL}/mcp`;
  async function make() { setErr(null); try { setToken((await api.createMcpToken("settings-page")).token); } catch (e) { setErr(errMsg(e)); } }
  const config = JSON.stringify({ mcpServers: { "twiggy-genie": { type: "http", url: mcp, headers: { Authorization: `Bearer ${token ?? "<your-token>"}` } } } }, null, 2);

  return (
    <div className="mx-auto max-w-xl space-y-6 p-4 sm:p-6">
      <h1 className="text-2xl font-extrabold">Settings</h1>
      <Card className="space-y-3 p-5">
        <h2 className="font-bold">Use Twiggy from another AI assistant</h2>
        <p className="text-sm text-stone-600">Genie's tools are a standard MCP server, so Claude, ChatGPT or any MCP client can order for you with the same diet, allergy and confirmation safeguards.</p>
        <p className="text-sm">Endpoint: <code className="rounded bg-stone-100 px-1.5 py-0.5">{mcp}</code></p>
        {err && <ErrorNote>{err}</ErrorNote>}
        <Button variant="outline" onClick={() => void make()}>Generate MCP token</Button>
        {token && <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">Copy this now. It is shown only once and acts as you.</p>}
        <pre className="overflow-x-auto rounded-xl bg-stone-900 p-3 text-xs text-stone-100" data-testid="mcp-config">{config}</pre>
      </Card>
      <Card className="p-5"><h2 className="font-bold">Session</h2><Button variant="danger" className="mt-3" onClick={() => void signOut()}>Log out</Button></Card>
    </div>
  );
}
