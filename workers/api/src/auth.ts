// Authentication. A request is signed in by a Cloudflare Access JWT (header or cookie) verified
// against the team's JWKS. Two dev-only helpers exist and both are off outside ENVIRONMENT=dev:
// the X-Demo-Persona header and the localhost-only DEV_AUTH_BYPASS_EMAIL.

import { type AdmittedView, admittedView } from "@secondary/policy";
import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";
import { tenantOrg } from "./admin/client.ts";
import { accessAllowed, accessLinked, entraEnabled, scimConfigured } from "./auth/config.ts";
import { emailFromSession } from "./auth/identity.ts";
import { SESSION_COOKIE } from "./auth/limits.ts";
import { isUnsafeMethod, sameOrigin } from "./auth/session.ts";
import { hashPat, hasPatHeader, parsePatHeader, tokenRouteVerdict } from "./auth/tokens.ts";
import {
  HEADER_PRINCIPAL,
  HEADER_SIGNATURE,
  HEADER_TIMESTAMP,
  verifyInternalRequest,
} from "./internal-auth.ts";
import { switchedOff } from "./ops-admin.ts";
import { getOrg, isRoleId, makeCtx, personaId, personaPrincipal } from "./org.ts";
import { internalKeys, replayStore } from "./replay.ts";
import { seedTenant } from "./seed.ts";
import { tenantStub } from "./stubs.ts";
import type { ActAs } from "./tenant-policy.ts";
import type { AppDeps, AppEnv, Session } from "./types.ts";
import { ensureWikiSeed } from "./wiki/seed.ts";

const TEAM_DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const TENANT_ID = /^[a-z0-9_]{3,64}$/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const remote = new Map<string, JWTVerifyGetKey>();
const remoteJwks = (team: string): JWTVerifyGetKey => {
  let k = remote.get(team);
  if (!k) {
    k = createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`), {
      cooldownDuration: 30_000,
      cacheMaxAge: 3_600_000,
    });
    remote.set(team, k);
  }
  return k;
};

/** The verified email of an Access JWT, or null for any problem (bad signature, expiry, aud, iss). */
export async function verifyAccessJwt(
  token: string,
  env: Env,
  deps: AppDeps,
): Promise<string | null> {
  const team = env.ACCESS_TEAM_DOMAIN?.trim().toLowerCase();
  const aud = env.ACCESS_AUD?.trim();
  // Fail closed until Access is configured.
  if (!team || !aud || !TEAM_DOMAIN.test(team)) return null;
  try {
    const key = (deps.jwks ?? remoteJwks)(team);
    const { payload } = await jwtVerify(token, key, {
      issuer: `https://${team}`,
      audience: aud,
      algorithms: ["RS256"],
      clockTolerance: 30,
    });
    const email = payload.email;
    if (typeof email !== "string" || email.length > 254 || !email.includes("@")) return null;
    return email.trim().toLowerCase();
  } catch {
    return null;
  }
}

export const isLocalHost = (url: string): boolean => {
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
};

/** The local-dev sign-in: dev environment, a configured email, and a localhost request host. */
export const devBypassEmail = (env: Env, url: string): string | null => {
  const email = env.DEV_AUTH_BYPASS_EMAIL?.trim().toLowerCase();
  return env.ENVIRONMENT === "dev" && email && isLocalHost(url) ? email : null;
};

/**
 * The local sign-in has one address, so every persona of a local session would be one human to the
 * two-person rules (M-08). With a persona header each persona gets its own plus-address, like testers
 * on a deployed dev environment. Loopback only, like the bypass itself.
 */
export const devBypassEmailFor = (
  env: Env,
  url: string,
  persona: string | undefined,
): string | null => {
  const email = devBypassEmail(env, url);
  if (!email || !persona || !/^[a-z_]{3,32}$/.test(persona)) return email;
  const [local, domain] = email.split("@");
  return `${local}+${persona}@${domain}`;
};

export function tenantFor(email: string, env: Env): string {
  const domain = email.split("@")[1] ?? "";
  let map: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(env.TENANT_DOMAINS || "{}");
    if (parsed && typeof parsed === "object") map = parsed as Record<string, unknown>;
  } catch {
    // A broken mapping falls back to the default tenant.
  }
  const mapped = Object.hasOwn(map, domain) ? map[domain] : undefined;
  const tenant = typeof mapped === "string" ? mapped : env.DEFAULT_TENANT_ID;
  if (!TENANT_ID.test(tenant ?? "")) throw new Error("invalid tenant configuration");
  return tenant as string;
}

const rateLimit = (env: Env): number => {
  const n = Number.parseInt(env.RATE_LIMIT_PER_MIN, 10);
  return Number.isFinite(n) && n > 0 ? n : 600;
};

const READ = "secondary.read";
const INTERNAL_ROUTES: readonly { method: string; path: RegExp; scope: string }[] = [
  { method: "GET", path: /^\/v1\/me$/, scope: READ },
  { method: "GET", path: /^\/v1\/map$/, scope: READ },
  { method: "GET", path: /^\/v1\/nodes\/[^/]+$/, scope: READ },
  { method: "GET", path: /^\/v1\/search$/, scope: READ },
  { method: "GET", path: /^\/v1\/accounts\/[^/]+$/, scope: READ },
  { method: "GET", path: /^\/v1\/governances$/, scope: READ },
  { method: "GET", path: /^\/v1\/governances\/[^/]+$/, scope: READ },
  { method: "GET", path: /^\/v1\/graph$/, scope: READ },
  { method: "GET", path: /^\/v1\/review$/, scope: READ },
  { method: "GET", path: /^\/v1\/wiki\/[^/]+\/search$/, scope: READ },
  { method: "GET", path: /^\/v1\/wiki\/[^/]+\/pages\/[^/]+$/, scope: READ },
  { method: "POST", path: /^\/v1\/wiki\/[^/]+\/propose$/, scope: "secondary.contribute" },
  // v3 brains: the guide (structure, never content) and a Structure Coach proposal. Nothing applies.
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/guide$/, scope: READ },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/coach\/propose$/, scope: "secondary.contribute" },
  // v4: the brains the caller may read, and pushing into one with their own rights (review only).
  { method: "GET", path: /^\/v1\/brains$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/showcase$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/changes$/, scope: READ },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/push\/page$/, scope: "secondary.contribute" },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/push\/change$/, scope: "secondary.contribute" },
  {
    method: "POST",
    path: /^\/v1\/brains\/[^/]+\/push\/session-report$/,
    scope: "secondary.contribute",
  },
  { method: "POST", path: /^\/v1\/personal\/items$/, scope: "secondary.personal.write" },
  {
    method: "POST",
    path: /^\/v1\/personal\/items\/[^/]+\/contribute$/,
    scope: "secondary.contribute",
  },
  // Enterprise Adaptive Intelligence & Bidirectional Read-Only External MCP Gateway
  { method: "GET", path: /^\/v1\/agent\/profile$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/gaps$/, scope: READ },
  { method: "GET", path: /^\/v1\/mcp-hub\/connections$/, scope: READ },
  { method: "POST", path: /^\/v1\/mcp-hub\/connections\/[^/]+\/invoke$/, scope: READ },
  // Governed Hybrid Hindsight Enterprise Brain Memory (never exposes PUT /config, DELETE, or conflict mutations)
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/memory$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/memory\/causal\/[^/]+$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/memory\/timeline$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/memory\/conflicts$/, scope: READ },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/memory\/recall$/, scope: READ },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/memory\/reflect$/, scope: READ },
  { method: "POST", path: /^\/v1\/memory\/recall$/, scope: READ },
  { method: "POST", path: /^\/v1\/memory\/reflect$/, scope: READ },
  // Executive Committee (ExCom) read-only decision intelligence (never exposes POST /excom/decisions)
  { method: "GET", path: /^\/v1\/agent\/data\/excom-brief$/, scope: READ },
  { method: "POST", path: /^\/v1\/agent\/excom\/stress-test$/, scope: READ },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/memory\/retain$/, scope: "secondary.contribute" },
  {
    method: "POST",
    path: /^\/v1\/brains\/[^/]+\/memory\/consolidate$/,
    scope: "secondary.contribute",
  },
  // Agent Beacon telemetry read, skill export & draft candidate submission (approval is interactive-only)
  { method: "GET", path: /^\/v1\/beacon\/overview$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/beacon\/sessions$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/beacon\/sessions\/[^/]+$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/beacon\/skills\/[^/]+$/, scope: READ },
  {
    method: "POST",
    path: /^\/v1\/brains\/[^/]+\/beacon\/candidates$/,
    scope: "secondary.contribute",
  },
  {
    method: "POST",
    path: /^\/v1\/brains\/[^/]+\/beacon\/sessions\/[^/]+\/distill$/,
    scope: "secondary.contribute",
  },
  // Centralized Enterprise Skills Platform (read, execute, and review-gated mine/suggest only;
  // publish/sync-drift/archive and isolation admin toggles are strictly interactive-human-only)
  { method: "GET", path: /^\/v1\/skills\/registry$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/skills$/, scope: READ },
  { method: "GET", path: /^\/v1\/brains\/[^/]+\/skills\/[^/]+$/, scope: READ },
  { method: "POST", path: /^\/v1\/brains\/[^/]+\/skills\/[^/]+\/execute$/, scope: READ },
  {
    method: "POST",
    path: /^\/v1\/brains\/[^/]+\/skills\/mine$/,
    scope: "secondary.contribute",
  },
];

/** MCP gets this short list and nothing else: never /v1/actions or /v1/admin/*. */
export function internalRouteVerdict(method: string, path: string, scope: string[]): "ok" | "no" {
  const r = INTERNAL_ROUTES.find((x) => x.method === method && x.path.test(path));
  return r && scope.includes(r.scope) ? "ok" : "no";
}

/**
 * Canonicalize an email address for allowlist and bootstrap-grant matching.
 * Lowercases all addresses. For Google-hosted personal mailboxes (gmail.com / googlemail.com),
 * normalizes dots and +tag aliases in the local-part to match Google's single-mailbox delivery.
 * Non-Gmail domains are strictly matched verbatim (case-insensitive).
 */
export function canonicalAllowEmail(raw: string): string {
  const lower = raw.trim().toLowerCase();
  const at = lower.lastIndexOf("@");
  if (at <= 0) return lower;
  const local = lower.slice(0, at);
  const domain = lower.slice(at + 1);
  if (domain === "gmail.com" || domain === "googlemail.com") {
    const base = (local.split("+")[0] ?? local).replace(/\./g, "");
    return `${base}@gmail.com`;
  }
  return `${local}@${domain}`;
}

export const authenticate =
  (deps: AppDeps): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const now = deps.now?.() ?? Date.now();

    // Signed internal call from workers/mcp (service binding). Checked before Access. A present but
    // invalid signature is a 401 and never falls through to Access or to the persona header. The
    // internal headers are refused on public traffic (the edge sets CF-Connecting-IP on it).
    const internalPresent = [HEADER_SIGNATURE, HEADER_PRINCIPAL, HEADER_TIMESTAMP].some(
      (h) => c.req.header(h) !== undefined,
    );
    const authHeader = c.req.header("Authorization");
    const patPresent = !internalPresent && hasPatHeader(authHeader);
    let internal: Session["internal"] = null;
    let internalPersona: string | undefined;
    let patPrincipalId: string | null = null;
    let email: string | null = null;
    let via: "entra" | "access" | "internal" = "access";
    if (internalPresent) {
      via = "internal";
      if (c.req.header("CF-Connecting-IP") || c.req.header(HEADER_SIGNATURE) === undefined)
        return c.json({ error: "unauthorized" }, 401);
      const r = await verifyInternalRequest(c.req.raw, internalKeys(c.env), {
        now: Math.floor(now / 1000),
        replay: replayStore(c.env, now),
        channel: "mcp",
      });
      if (!r.ok) {
        console.warn(JSON.stringify({ at: "internal_auth", reason: r.reason }));
        return c.json({ error: "unauthorized" }, 401);
      }
      email = r.principal.email.trim().toLowerCase();
      internal = {
        clientId: r.principal.client_id,
        tool: r.principal.tool,
        scope: r.principal.scope,
        ...(r.principal.grant_id ? { grantId: r.principal.grant_id } : {}),
        ...(r.principal.host ? { host: r.principal.host } : {}),
      };
      internalPersona = r.principal.persona;
      const verdict = internalRouteVerdict(
        c.req.method,
        new URL(c.req.url).pathname,
        internal.scope,
      );
      if (verdict !== "ok")
        return c.json({ error: "forbidden", reason: "Not available to MCP clients" }, 403);
    } else if (patPresent) {
      // Scoped Personal Access Token (`Authorization: Bearer sec_pat_<tenant>.<48hex>`).
      // Fail closed on any invalid, expired, revoked, or cross-tenant token: never falls through!
      via = "internal";
      const parsed = parsePatHeader(authHeader);
      if (!parsed) return c.json({ error: "unauthorized" }, 401);
      const tokenHash = await hashPat(parsed.raw);
      const verified = await tenantStub(c.env, parsed.tenantId).tokenVerify(tokenHash, now);
      if (!verified) return c.json({ error: "unauthorized" }, 401);
      const tokenEmail = verified.email.trim().toLowerCase();
      if (tenantFor(tokenEmail, c.env) !== parsed.tenantId) {
        return c.json({ error: "unauthorized" }, 401);
      }
      const verdict = tokenRouteVerdict(c.req.method, new URL(c.req.url).pathname, verified.scopes);
      if (!verdict.ok) {
        return c.json(
          {
            error: "forbidden",
            reason: verdict.requiredScope
              ? `API token requires scope "${verdict.requiredScope}"`
              : "This endpoint requires interactive sign-in and is not available to API/CLI tokens",
          },
          403,
        );
      }
      email = tokenEmail;
      patPrincipalId = verified.principalId;
      internalPersona = verified.persona ?? undefined;
      internal = {
        clientId: "cli_token",
        tool: "cli",
        scope: verified.scopes,
        grantId: verified.id,
        host: "cli",
      };
    } else {
      // Entra browser session first (AUTH_MODE entra or both). A bad cookie falls through to Access
      // only in `both`; in `entra` mode nothing else can identify the request.
      const cookie = entraEnabled(c.env) ? getCookie(c, SESSION_COOKIE) : undefined;
      if (cookie) {
        email = await emailFromSession(cookie, c.env, now);
        if (email) via = "entra";
        // CSRF: a session cookie is sent by the browser on its own, so a mutation must come from our origin.
        if (email && isUnsafeMethod(c.req.method) && !sameOrigin(c.req.raw))
          return c.json({ error: "forbidden" }, 403);
      }
      if (!email && accessAllowed(c.env)) {
        const token = c.req.header("Cf-Access-Jwt-Assertion") ?? getCookie(c, "CF_Authorization");
        email = token
          ? await verifyAccessJwt(token, c.env, deps)
          : devBypassEmailFor(c.env, c.req.url, c.req.header("X-Demo-Persona"));
      }
    }
    if (!email) return c.json({ error: "unauthorized" }, 401);

    // Optional strict allowlist secret (ALLOWED_EMAILS). When set, ONLY listed emails may access
    // this deployment across Access, Entra, PAT, and MCP channels (fail-closed 403 for all others).
    const allowedRaw = (c.env.ALLOWED_EMAILS ?? "").trim();
    if (allowedRaw) {
      const allowedSet = new Set(
        allowedRaw
          .split(/[\s,;]+/)
          .map((x) => canonicalAllowEmail(x))
          .filter(Boolean),
      );
      if (!allowedSet.has(canonicalAllowEmail(email))) {
        return c.json(
          {
            error: "forbidden",
            reason: "Access is restricted to invited users",
            // Only echo the caller's own verified identity on interactive browser sessions
            // so the user can immediately see which account they signed in with and switch.
            ...(!internalPresent && !patPresent ? { signedInAs: email } : {}),
          },
          403,
        );
      }
    }

    const tenantId = tenantFor(email, c.env);

    // Demo persona: dev only. In any other environment the header is ignored.
    let persona: Session["persona"] = null;
    let actAs: ActAs | null = null;
    // Dev only. Internal and PAT calls carry their own persona and never read the header.
    const asked =
      c.env.ENVIRONMENT !== "dev"
        ? undefined
        : internalPresent || patPresent
          ? internalPersona
          : c.req.header("X-Demo-Persona");
    if (asked !== undefined) {
      if (!isRoleId(asked)) return c.json({ error: "unknown_persona" }, 400);
      persona = asked;
      const p = personaPrincipal(asked, tenantId, email, await personaId(asked, email));
      actAs = { id: p.id, roleIds: p.roleIds, memberships: p.memberships };
    }

    const stub = tenantStub(c.env, tenantId);
    const sessionInput = {
      email,
      actAs,
      now,
      limit: rateLimit(c.env),
      via,
      managed: scimConfigured(c.env),
      accessLinked: accessLinked(c.env, email),
    };
    let s = await stub.session(sessionInput);
    // Dev only, never anywhere else: load the synthetic org on the first authenticated request.
    if (!s.config && c.env.ENVIRONMENT === "dev") {
      await seedTenant(c.env, { tenantId, now }, false);
      s = await stub.session(sessionInput);
    }
    // Optional runtime BOOTSTRAP_GRANTS secret: provision roles/scopes once on first sign-in
    // when an invited principal has zero stored roles yet. Never overwrites manual admin edits.
    if (!actAs && s.principal.roleIds.length === 0 && c.env.BOOTSTRAP_GRANTS) {
      try {
        const grants = JSON.parse(c.env.BOOTSTRAP_GRANTS) as Record<
          string,
          {
            roles?: string[];
            scopes?: {
              scope_type: "global" | "department" | "circle" | "account";
              scope_id: string;
            }[];
          }
        >;
        const exactKey = email.trim().toLowerCase();
        const canonEmail = canonicalAllowEmail(email);
        const g =
          grants[exactKey] ??
          Object.entries(grants).find(([k]) => canonicalAllowEmail(k) === canonEmail)?.[1];
        if (g?.roles?.length) {
          const applied = await stub.ensurePrincipalGrant(email, g.roles, g.scopes ?? []);
          if (applied) s = await stub.session(sessionInput);
        }
      } catch {
        // Malformed secret never crashes auth
      }
    }
    // Dev only: the synthetic wiki, once per seed version (it is a no-op elsewhere and when done).
    // Guarded so a transient seed issue never blocks authentication or crashes /v1/me.
    if (s.config && c.env.ENVIRONMENT === "dev") {
      try {
        await ensureWikiSeed(c.env, tenantId, now);
      } catch (err) {
        console.warn(
          JSON.stringify({
            at: "auth_wiki_seed",
            error: err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160),
          }),
        );
      }
    }
    // Deprovisioned in the directory (SCIM): no identity source can sign this principal in.
    if (!s.active) return c.json({ error: "unauthorized" }, 401);
    if (patPresent) {
      if (patPrincipalId && s.principal.id !== patPrincipalId) {
        return c.json({ error: "unauthorized" }, 401);
      }
      if (!s.switches.mcp) return c.json(switchedOff("mcp"), 503);
    }
    // A connection the person revoked is refused here, whatever the token still says (the MCP worker
    // also deletes the grant when it sees this answer).
    // M-3: an MCP call that does not say which connection it is cannot be checked against a revocation, so
    // it is refused (fail closed) instead of skipping the check.
    if (internal && !patPresent && !internal.grantId)
      return c.json({ error: "grant_required" }, 400);
    if (internal?.grantId && !patPresent) {
      const seen = await stub.agentSeen({
        principalId: s.principal.id,
        grantId: internal.grantId,
        clientId: internal.clientId,
        host: internal.host ?? "other",
        scopes: internal.scope,
        tool: internal.tool,
        now,
      });
      if (seen.revoked) return c.json({ error: "connection_revoked" }, 403);
    }
    if (s.limited) {
      c.header("Retry-After", String(s.retryAfter));
      return c.json({ error: "rate_limited" }, 429);
    }
    const strictDept =
      s.strictDepartmentIsolation !== null
        ? s.strictDepartmentIsolation
        : (c.env.STRICT_DEPARTMENT_ISOLATION ?? "").toLowerCase() === "true";
    const session: Session = {
      principal: { ...s.principal, tenantId },
      ctx: makeCtx(now, s.ndaGrants, s.elevatedUntil, s.openBrains, strictDept),
      persona,
      tenantId,
      config: s.config,
      epoch: s.epoch,
      internal,
      switches: s.switches,
      // Roles are data: the tenant's role table replaces the built-in roles (admin/client.ts).
      org: s.config
        ? await tenantOrg(c.env, tenantId, getOrg(s.config, s.customNodes), s.rolesVersion)
        : null,
    };
    c.set("session", session);
    await next();
  };

/** The organisation, or 503 while the tenant has not been seeded. */
export function requireOrg(s: Session): NonNullable<Session["org"]> {
  if (!s.org) throw new HTTPException(503, { message: "tenant_not_seeded" });
  return s.org;
}

export const viewOf = (s: Session): AdmittedView => admittedView(s.principal, requireOrg(s), s.ctx);
