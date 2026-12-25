// REST API. Thin: parse -> call service with req.user -> JSON. All business
// rules live in services/ (shared with the MCP tools).

import { Router } from "express";
import { config } from "../config.js";
import { AppError } from "../errors.js";
import * as auth from "../services/auth.js";
import * as profile from "../services/profile.js";
import * as catalogue from "../services/catalogue.js";
import * as cart from "../services/cart.js";
import * as orders from "../services/orders.js";
import { coerceQuery, errorBody, me, rateLimit, requireAuth } from "../http/middleware.js";
import { agentChat, type AgentDeps } from "./agent.js";

export function apiRouter(agent: AgentDeps = {}): Router {
  const r = Router();

  // ---------------- public ----------------
  r.post("/auth/register", async (req, res) => res.status(201).json(await auth.register(req.body)));
  r.post("/auth/login", async (req, res) => res.json(await auth.login(req.body)));

  // Challenge contract: POST /api/eval/token {diet, allergens, city, budget} -> {token}
  r.post("/eval/token", rateLimit(300, 60_000), async (req, res) => {
    if (!config.enableEvalToken) throw new AppError("NOT_FOUND", "Not found");
    res.json(await auth.createEvalUser(req.body ?? {}));
  });

  // ---------------- everything below needs a bearer token ----------------
  r.use(requireAuth);

  r.post("/auth/logout", async (req, res) => { await auth.logout(req.bearer!); res.json({ ok: true }); });
  r.get("/me", (req, res) => res.json({ user: me(req) }));
  r.patch("/me", async (req, res) => res.json({ user: await profile.updateProfile(me(req), req.body) }));
  r.post("/me/mcp-token", async (req, res) => res.status(201).json(await auth.createMcpToken(me(req).id, String(req.body?.label ?? "mcp-client").slice(0, 60))));
  r.get("/me/addresses", async (req, res) => res.json({ addresses: await profile.listAddresses(me(req)) }));
  r.post("/me/addresses", async (req, res) => res.status(201).json({ address: await profile.addAddress(me(req), req.body) }));
  r.delete("/me/addresses/:id", async (req, res) => { await profile.deleteAddress(me(req), String(req.params.id)); res.json({ ok: true }); });

  r.get("/restaurants", async (req, res) => res.json(await catalogue.searchRestaurants(me(req), coerceQuery(req.query))));
  r.get("/restaurants/:id", async (req, res) => res.json({ restaurant: await catalogue.getRestaurant(me(req), String(req.params.id)) }));
  r.get("/restaurants/:id/menu", async (req, res) =>
    res.json(await catalogue.getMenu(me(req), { ...coerceQuery(req.query), restaurant_id: String(req.params.id) })));

  // Optional ?max_total=<rupees>: the limit the customer stated in chat. It only tightens the reported budget; invalid values are ignored.
  const limitOf = (req: { query: Record<string, unknown> }) => { const n = Number(req.query.max_total); return Number.isFinite(n) && n > 0 && n <= 1_000_000 ? n : undefined; };
  r.get("/cart", async (req, res) => res.json(await cart.viewCart(me(req), undefined, limitOf(req))));
  r.post("/cart/items", async (req, res) => res.json(await cart.addToCart(me(req), req.body)));
  // Quantity changes go through the same guarded path as adds. The body may carry `max_total` (the customer's stated limit,
  // compared with the GRAND total incl. delivery + GST): an INCREASE that crosses it is refused with BUDGET_EXCEEDED.
  r.patch("/cart/items/:dishId", async (req, res) =>
    res.json(await cart.addToCart(me(req), { ...req.body, dish_id: String(req.params.dishId), mode: "set" })));
  // Removal and clear are never blocked by a limit; ?max_total only keeps the reported budget correct.
  r.delete("/cart/items/:dishId", async (req, res) => res.json(await cart.removeFromCart(me(req), String(req.params.dishId), limitOf(req))));
  r.delete("/cart", async (req, res) => res.json(await cart.clearCart(me(req), limitOf(req))));

  r.post("/orders/preview", async (req, res) => res.json(await orders.previewOrder(me(req), req.body)));
  r.post("/orders", async (req, res) => res.status(201).json(await orders.placeOrder(me(req), req.body)));
  r.get("/orders", async (req, res) => res.json({ orders: await orders.listOrders(me(req), { activeOnly: req.query.active === "true" }) }));
  r.get("/orders/:id", async (req, res) => res.json(await orders.trackOrder(me(req), String(req.params.id))));
  r.post("/orders/:id/cancel", async (req, res) => res.json(await orders.cancelOrder(me(req), String(req.params.id), req.body?.reason)));

  // Genie agent (SSE). Rate limited: each call spends LLM budget.
  r.post("/agent/chat", rateLimit(30, 60_000), agentChat(agent));

  r.use((_req, res) => res.status(404).json(errorBody(new AppError("NOT_FOUND", "Unknown API route"))));
  return r;
}
