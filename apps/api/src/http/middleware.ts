import type { ErrorRequestHandler, RequestHandler } from "express";
import { AppError } from "../errors.js";
import { authenticate, bearerFrom, type AuthUser } from "../services/auth.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      bearer?: string;
    }
  }
}

/** Resolves the Bearer token to a user from the DB on EVERY request (revocation is immediate). */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const bearer = bearerFrom(req.headers.authorization);
  req.user = await authenticate(bearer); // throws UNAUTHENTICATED
  req.bearer = bearer!;
  next();
};

/** The authenticated user. Routes only ever act on this object, never on ids from the client. */
export const me = (req: Express.Request): AuthUser => req.user!;

export function errorBody(e: AppError) {
  return { error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } };
}

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof AppError) {
    if (err.status === 401) res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy"');
    res.status(err.status).json(errorBody(err));
    return;
  }
  if (err?.type === "entity.parse.failed" || err instanceof SyntaxError) {
    res.status(400).json({ error: { code: "INVALID_INPUT", message: "Malformed JSON body" } });
    return;
  }
  if (err?.type === "entity.too.large") {
    res.status(413).json({ error: { code: "INVALID_INPUT", message: "Request body too large" } });
    return;
  }
  console.error("Unhandled error:", err?.message ?? err); // never echo internals to the client
  res.status(500).json({ error: { code: "INTERNAL", message: "Internal server error" } });
};

/** Query strings arrive as text: turn "true"/"12" into boolean/number (free-text keys stay text). */
const TEXT_KEYS = new Set(["query", "city", "cuisine", "restaurant_id", "dish_id", "label", "line1"]);
export function coerceQuery(q: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(q)) {
    if (typeof v !== "string") continue;
    if (v === "true" || v === "false") out[k] = v === "true";
    else if (!TEXT_KEYS.has(k) && v.trim() !== "" && Number.isFinite(Number(v))) out[k] = Number(v);
    else out[k] = v;
  }
  return out;
}

/** Tiny fixed-window per-IP limiter for the unauthenticated eval-token endpoint. */
export function rateLimit(max: number, windowMs: number): RequestHandler {
  const hits = new Map<string, { n: number; reset: number }>();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip ?? "unknown";
    const h = hits.get(key);
    if (!h || h.reset < now) hits.set(key, { n: 1, reset: now + windowMs });
    else if (++h.n > max) {
      res.status(429).json({ error: { code: "INVALID_INPUT", message: "Too many requests, slow down" } });
      return;
    }
    if (hits.size > 5000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    next();
  };
}
