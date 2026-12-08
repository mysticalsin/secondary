// Scoped Personal Access Tokens (/v1/me/tokens) + fail-closed positive route allowlist for
// CLI, automation, CI/CD, and local stdio MCP bridges.
//
// Security invariants:
// 1. Token format: `sec_pat_<tenantId>.<48hex>` (192-bit CSPRNG secret). Stored ONLY as SHA-256.
// 2. Interactive SSO browser session ONLY for creating/listing/revoking tokens (`/v1/me/tokens*`
//    is NEVER reachable via an API token).
// 3. Strict positive route allowlist (`tokenRouteVerdict`): `/v1/admin/*`, `/v1/actions`,
//    `/v1/questions/*` decisions, `/v1/wiki/*/promote`, `/v1/brains/*/access`, and `/v1/agents/*`
//    revocation are ALWAYS refused (403) for API tokens.
// 4. Every API token request carries `session.internal` so shared-brain human review floors,
//    governance `actorType: "agent"` rules, live SCIM `active` checks, live NDA grants, and
//    the emergency `mcp` kill switch all apply on every single request.

import { Hono } from "hono";
import { tenantStub } from "../stubs.ts";
import type { AppEnv } from "../types.ts";
import { audit, bad, notFound, readObject, sess, text } from "../ux/util.ts";
import { cleanText } from "../wiki/text.ts";
import { API_TOKEN_SCOPES, type ApiTokenRow, type ApiTokenScope } from "./token-store.ts";

const PAT_RE = /^sec_pat_([a-z0-9_]{3,64})\.([a-f0-9]{48})$/;
const TOKEN_ID_RE = /^tok_[a-f0-9]{12}$/;
const DAY_MS = 86_400_000;
const MAX_TTL_DAYS = 90;

const READ: ApiTokenScope = "secondary.read";
const CONTRIBUTE: ApiTokenScope = "secondary.contribute";
const PERSONAL: ApiTokenScope = "secondary.personal.write";
const MCP: ApiTokenScope = "secondary.mcp";

/** Parse a raw `Authorization: Bearer sec_pat_...` token into its tenantId and raw string. */
export function parsePatHeader(
  authHeader: string | undefined,
): { tenantId: string; raw: string } | null {
  if (!authHeader) return null;
  const m = /^Bearer\s+(sec_pat_\S+)$/i.exec(authHeader.trim());
  if (!m) return null;
  const raw = m[1] as string;
  const parsed = PAT_RE.exec(raw);
  if (!parsed) return null;
  return { tenantId: parsed[1] as string, raw };
}

/** True when an Authorization header carries a `Bearer sec_pat_...` prefix (even if malformed). */
export function hasPatHeader(authHeader: string | undefined): boolean {
  return Boolean(authHeader && /^Bearer\s+sec_pat_/i.test(authHeader.trim()));
}

/** SHA-256 hex digest of a raw token string. */
export async function hashPat(raw: string): Promise<string> {
  const buf = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw)));
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomHex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Strict POSITIVE allowlist of routes reachable via a Personal Access Token (`sec_pat_...`).
 * Anything not listed here (including ALL `/v1/admin/*`, `/v1/me/tokens*`, `/v1/actions`,
 * `/v1/questions/*` decisions, brain access changes, and Global promotions) is DENIED (403).
 */
const TOKEN_ROUTES: readonly { method: string; path: RegExp; scope: ApiTokenScope }[] = [
  // ---- secondary.read ----
  { method: "GET", path: /^\/v1\/me$/, scope: READ },
  { method: "GET", path: /^\/v1\/map$/, scope: READ },
  { method: "GET", path: /^\/v1\/nodes\/[^/]+$/, scope: READ },
  { method: "GET", path: /^\/v1\/search$/, scope: READ },
  { method: "GET", path: /^\/v1\/accounts\/[^/]+$/, scope: READ },
  { method: "GET", path: /^\/v1\/governances$/, scope: READ },
  { method: "GET", path: /^\/v1\/governances\/[^/]+$/, scope: READ },
  { method: "GET", path: /^\/v1\/graph$/, scope: READ },
  { method: "GET", path: /^\/v1\/review$/, scope: READ },
  { method: "GET", path: /^\/v1\/agents\/config$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/nav$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/overview$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/showcase$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/changes$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/guide$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/insights$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/graph$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/gaps$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/memory$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/memory\/causal\/[^/]+$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/memory\/timeline$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/memory\/conflicts$/, scope: READ },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/memory\/recall$/, scope: READ },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/memory\/reflect$/, scope: READ },
  { method: "POST", path: /^\/v1\/memory\/recall$/, scope: READ },
  { method: "POST", path: /^\/v1\/memory\/reflect$/, scope: READ },
  { method: "GET", path: /^\/v1\/wiki\/[^/]+\/search$/, scope: READ },
  { method: "GET", path: /^\/v1\/wiki\/[^/]+\/pages$/, scope: READ },
  { method: "GET", path: /^\/v1\/wiki\/[^/]+\/pages\/[^/]+$/, scope: READ },
  { method: "GET", path: /^\/v1\/wiki\/[^/]+\/facts$/, scope: READ },
  { method: "GET", path: /^\/v1\/brain\/export$/, scope: READ },
  { method: "GET", path: /^\/v1\/ask\/suggestions$/, scope: READ },
  { method: "POST", path: /^\/v1\/ask$/, scope: READ },
  { method: "GET", path: /^\/v1\/agent\/profile$/, scope: READ },
  { method: "GET", path: /^\/v1\/agent\/adaptive-home$/, scope: READ },
  { method: "GET", path: /^\/v1\/agent\/data\/.+$/, scope: READ },
  { method: "POST", path: /^\/v1\/agent\/excom\/stress-test$/, scope: READ },
  { method: "GET", path: /^\/v1\/mcp-hub\/connections$/, scope: READ },
  { method: "GET", path: /^\/v1\/mcp-hub\/recipes$/, scope: READ },
  { method: "GET", path: /^\/v1\/mcp-hub\/logs$/, scope: READ },
  // Read-only invoke (mcp-hub enforces read-safe tools only when caller lacks secondary.mcp)
  { method: "POST", path: /^\/v1\/mcp-hub\/connections\/[^/]+\/invoke$/, scope: READ },
  // Agent Beacon cross-harness telemetry, scanner & skill export (candidate review is NEVER allowed for PATs)
  { method: "GET", path: /^\/v1\/beacon\/overview$/, scope: READ },
  { method: "POST", path: /^\/v1\/beacon\/scan$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/beacon\/sessions$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/beacon\/sessions\/[^/]+$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/beacon\/candidates$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/beacon\/skills\/[^/]+$/, scope: READ },

  // ---- secondary.contribute ----
  { method: "POST", path: /^\/v1\/wiki\/[^/]+\/propose$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/push\/page$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/push\/change$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/push\/session-report$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/coach\/propose$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/import$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/gaps$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/gaps\/[^/]+\/start-page$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/memory\/retain$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/memory\/consolidate$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/memory\/mental-models$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/memory\/directives$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/beacon\/ingest$/, scope: CONTRIBUTE },
  {
    method: "POST",
    path: /^\/v1\/brains\/[^/]+\/beacon\/sessions\/[^/]+\/distill$/,
    scope: CONTRIBUTE,
  },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/beacon\/candidates$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/personal\/items\/[^/]+\/contribute$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/mcp-hub\/connections\/[^/]+\/preview$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/mcp-hub\/connections\/[^/]+\/store$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/mcp-hub\/recipes\/[^/]+\/run$/, scope: CONTRIBUTE },
  { method: "POST", path: /^\/v1\/mcp-hub\/sync-due$/, scope: CONTRIBUTE },

  // ---- secondary.personal.write ----
  { method: "POST", path: /^\/v1\/personal\/items$/, scope: PERSONAL },

  // ---- secondary.mcp ----
  { method: "POST", path: /^\/v1\/mcp-hub\/connections$/, scope: MCP },
  { method: "PUT", path: /^\/v1\/mcp-hub\/connections\/[^/]+$/, scope: MCP },
  { method: "DELETE", path: /^\/v1\/mcp-hub\/connections\/[^/]+$/, scope: MCP },
  { method: "POST", path: /^\/v1\/mcp-hub\/connections\/[^/]+\/discover$/, scope: MCP },
  { method: "POST", path: /^\/v1\/mcp-hub\/connections\/[^/]+\/recipes$/, scope: MCP },
  { method: "DELETE", path: /^\/v1\/mcp-hub\/recipes\/[^/]+$/, scope: MCP },
];

export function tokenRouteVerdict(
  method: string,
  path: string,
  scopes: readonly string[],
): { ok: true } | { ok: false; requiredScope: ApiTokenScope | null } {
  const matched = TOKEN_ROUTES.find((r) => r.method === method && r.path.test(path));
  if (!matched) return { ok: false, requiredScope: null };
  if (!scopes.includes(matched.scope)) return { ok: false, requiredScope: matched.scope };
  return { ok: true };
}

function presentToken(row: ApiTokenRow, now: number) {
  const state: "active" | "revoked" | "expired" = row.revokedAt
    ? "revoked"
    : row.expiresAt <= now
      ? "expired"
      : "active";
  return {
    id: row.id,
    label: row.label,
    hint: row.hint,
    scopes: row.scopes,
    state,
    createdAt: new Date(row.createdAt).toISOString(),
    expiresAt: new Date(row.expiresAt).toISOString(),
    lastUsedAt: row.lastUsedAt ? new Date(row.lastUsedAt).toISOString() : null,
    revokedAt: row.revokedAt ? new Date(row.revokedAt).toISOString() : null,
  };
}

/** Interactive-session-only routes for managing the caller's own Personal Access Tokens. */
export function tokenRoutes(): Hono<AppEnv> {
  const r = new Hono<AppEnv>();

  r.get("/me/tokens", async (c) => {
    const s = sess(c);
    if (s.internal) {
      return c.json(
        { error: "forbidden", reason: "Token management requires interactive sign-in" },
        403,
      );
    }
    const rows = await tenantStub(c.env, s.tenantId).tokenList(s.principal.id);
    c.header("Cache-Control", "no-store");
    return c.json({
      availableScopes: [...API_TOKEN_SCOPES],
      maxTtlDays: MAX_TTL_DAYS,
      tokens: rows.map((row) => presentToken(row, s.ctx.now)),
    });
  });

  r.post("/me/tokens", async (c) => {
    const s = sess(c);
    if (s.internal) {
      return c.json(
        { error: "forbidden", reason: "Token creation requires interactive sign-in" },
        403,
      );
    }
    const body = await readObject(c);
    const label = cleanText(text(body.label, 1, 60, "invalid_label"), 60);
    if (!label) throw bad("invalid_label");

    const rawScopes = Array.isArray(body.scopes) ? body.scopes : [READ];
    const validScopes = [
      ...new Set(
        rawScopes.filter(
          (x): x is ApiTokenScope =>
            typeof x === "string" && (API_TOKEN_SCOPES as readonly string[]).includes(x),
        ),
      ),
    ];
    // Every token includes secondary.read as baseline and must only hold known least-privilege scopes.
    if (!validScopes.includes(READ)) validScopes.unshift(READ);

    const ttlDaysRaw =
      typeof body.expiresInDays === "number" && Number.isFinite(body.expiresInDays)
        ? Math.floor(body.expiresInDays)
        : 30;
    const ttlDays = Math.min(Math.max(ttlDaysRaw, 1), MAX_TTL_DAYS);

    const now = s.ctx.now;
    const expiresAt = now + ttlDays * DAY_MS;
    const id = `tok_${randomHex(6)}`;
    const secret = randomHex(24); // 48 hex chars = 192 bits of entropy
    const rawToken = `sec_pat_${s.tenantId}.${secret}`;
    const tokenHash = await hashPat(rawToken);
    const hint = `sec_pat_••••${secret.slice(-4)}`;

    if (
      !(await audit(c, {
        action: "token.create",
        nodeId: id,
        scopeId: null,
        revision: 1,
        reason: `scopes=${validScopes.join(",")} ttlDays=${ttlDays}`,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }

    const res = await tenantStub(c.env, s.tenantId).tokenCreate({
      id,
      principalId: s.principal.id,
      email: s.principal.email,
      persona: c.env.ENVIRONMENT === "dev" ? s.persona : null,
      label,
      hint,
      tokenHash,
      scopes: validScopes,
      now,
      expiresAt,
    });
    if (!res.ok) {
      return c.json(
        { error: "too_many_tokens", reason: "Maximum 10 active API tokens per user" },
        409,
      );
    }

    c.header("Cache-Control", "no-store");
    return c.json(
      {
        ok: true,
        // Returned ONCE at creation and never stored or retrievable again.
        token: rawToken,
        record: presentToken(res.row, now),
      },
      201,
    );
  });

  r.post("/me/tokens/:id/revoke", async (c) => {
    const s = sess(c);
    if (s.internal) {
      return c.json(
        { error: "forbidden", reason: "Token revocation requires interactive sign-in" },
        403,
      );
    }
    const id = c.req.param("id");
    if (!TOKEN_ID_RE.test(id)) throw notFound();
    if (
      !(await audit(c, {
        action: "token.revoke",
        nodeId: id,
        scopeId: null,
        revision: null,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }
    const ok = await tenantStub(c.env, s.tenantId).tokenRevoke(s.principal.id, id, s.ctx.now);
    if (!ok) throw notFound();
    return c.json({ ok: true });
  });

  r.post("/me/tokens/revoke-all", async (c) => {
    const s = sess(c);
    if (s.internal) {
      return c.json(
        { error: "forbidden", reason: "Token revocation requires interactive sign-in" },
        403,
      );
    }
    const body = await readObject(c).catch(() => ({}) as Record<string, unknown>);
    if (body.confirm !== true) throw bad("confirm_required");
    if (
      !(await audit(c, {
        action: "token.revoke_all",
        nodeId: null,
        scopeId: null,
        revision: null,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }
    const revoked = await tenantStub(c.env, s.tenantId).tokenRevokeAll(s.principal.id, s.ctx.now);
    return c.json({ ok: true, revoked });
  });

  return r;
}
