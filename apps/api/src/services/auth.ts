import { z } from "zod";
import { getPrisma } from "../db.js";
import { AppError } from "../errors.js";
import { hashPassword, randomSecret, sha256, verifyPassword } from "../domain/crypto.js";
import { DIETS, normalizeAllergens, normalizeCity, normalizeDiet, type City, type DietKey } from "../domain/normalize.js";
import type { TokenKind } from "../generated/prisma/client.js";

/** The authenticated principal handed to every service. Always built from the DB. */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  city: City;
  diet: DietKey;
  allergens: string[];
  defaultBudget: number | null;
}

const DAY = 86_400_000;
const TTL_MS: Record<TokenKind, number> = { session: 7 * DAY, mcp: 30 * DAY };

type UserRow = NonNullable<Awaited<ReturnType<ReturnType<typeof getPrisma>["user"]["findUnique"]>>>;
export function toAuthUser(u: UserRow): AuthUser {
  return {
    id: u.id, email: u.email, name: u.name, city: u.city as City, diet: u.diet as DietKey,
    allergens: u.allergens, defaultBudget: u.defaultBudget,
  };
}

// ---- input schemas: normalisation happens HERE, once, at the boundary ----
const cityField = z.string().transform((v, ctx) => {
  const c = normalizeCity(v);
  if (!c) ctx.addIssue({ code: "custom", message: `Unknown city "${v}". Supported: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune` });
  return c as City;
});
const dietField = z.string().transform((v, ctx) => {
  const d = normalizeDiet(v);
  if (!d) ctx.addIssue({ code: "custom", message: `Unknown diet "${v}". Use one of: ${DIETS.join(", ")}` });
  return d as DietKey;
});
const allergenField = z.union([z.array(z.string()), z.string()]).transform((v) => normalizeAllergens(v));
const budgetField = z.number().int().positive().max(1_000_000);

export const RegisterInput = z.object({
  email: z.string().email().max(200).transform((e) => e.trim().toLowerCase()),
  password: z.string().min(8).max(200),
  name: z.string().trim().min(1).max(100),
  city: cityField,
  diet: dietField.default("veg" as never),
  allergens: allergenField.default([] as never),
  defaultBudget: budgetField.nullish(),
});
export const LoginInput = z.object({ email: z.string().email().transform((e) => e.trim().toLowerCase()), password: z.string().min(1) });
export const EvalTokenInput = z.object({
  diet: dietField,
  allergens: allergenField.default([] as never),
  city: cityField,
  budget: budgetField.nullish(),
});

export function parseOrThrow<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new AppError("INVALID_INPUT", r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  }
  return r.data;
}

async function issueToken(userId: string, kind: TokenKind, label?: string) {
  const token = randomSecret(kind === "mcp" ? "twg_mcp" : "twg_ses");
  await getPrisma().apiToken.create({
    data: { userId, kind, label, tokenHash: sha256(token), expiresAt: new Date(Date.now() + TTL_MS[kind]) },
  });
  return token;
}

export async function register(input: unknown) {
  const d = parseOrThrow(RegisterInput, input);
  const prisma = getPrisma();
  if (await prisma.user.findUnique({ where: { email: d.email } })) throw new AppError("CONFLICT", "Email already registered");
  const user = await prisma.user.create({
    data: {
      email: d.email, name: d.name, passwordHash: hashPassword(d.password), city: d.city,
      diet: d.diet, allergens: d.allergens, defaultBudget: d.defaultBudget ?? null,
    },
  });
  return { user: toAuthUser(user), token: await issueToken(user.id, "session") };
}

export async function login(input: unknown) {
  const d = parseOrThrow(LoginInput, input);
  const user = await getPrisma().user.findUnique({ where: { email: d.email } });
  // Same error for unknown email and wrong password: no account enumeration.
  if (!user || !verifyPassword(d.password, user.passwordHash)) throw new AppError("UNAUTHENTICATED", "Invalid email or password");
  return { user: toAuthUser(user), token: await issueToken(user.id, "session") };
}

export async function logout(bearer: string) {
  await getPrisma().apiToken.updateMany({ where: { tokenHash: sha256(bearer), revokedAt: null }, data: { revokedAt: new Date() } });
}

/** Resolve a bearer token to a user. Used by REST middleware AND the /mcp endpoint. */
export async function authenticate(bearer: string | undefined | null): Promise<AuthUser> {
  if (!bearer) throw new AppError("UNAUTHENTICATED", "Missing bearer token");
  const row = await getPrisma().apiToken.findUnique({ where: { tokenHash: sha256(bearer) }, include: { user: true } });
  const now = new Date();
  if (!row || row.revokedAt || (row.expiresAt && row.expiresAt < now)) throw new AppError("UNAUTHENTICATED", "Invalid or expired token");
  return toAuthUser(row.user);
}

export function bearerFrom(header: string | undefined): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return m ? m[1]! : null;
}

/** POST /api/eval/token: fresh user per call, profile saved, MCP-capable token returned. */
export async function createEvalUser(input: unknown): Promise<{ token: string }> {
  const d = parseOrThrow(EvalTokenInput, input);
  const id = randomSecret("eval").slice(0, 24).toLowerCase();
  const user = await getPrisma().user.create({
    data: {
      email: `${id}@eval.twiggy.local`, name: "Eval User", passwordHash: hashPassword(randomSecret("pw")),
      city: d.city, diet: d.diet, allergens: d.allergens, defaultBudget: d.budget ?? null, isEval: true,
    },
  });
  return { token: await issueToken(user.id, "mcp", "eval") };
}

/** Logged-in users mint a token to paste into Claude Desktop / MCP Inspector. */
export async function createMcpToken(userId: string, label = "mcp-client") {
  return { token: await issueToken(userId, "mcp", label) };
}
