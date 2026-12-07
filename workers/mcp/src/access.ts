import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";
import { isDev, LOOPBACK_HOSTS } from "./config.ts";

export interface Identity {
  /** Opaque stable id (Access `sub`). */
  sub: string;
  email: string;
  /** Dev test mode only. */
  persona?: string;
}

/** Key source for Access JWTs. Tests replace `resolve` with a local key set. */
export const accessKeys: { resolve: (teamDomain: string) => JWTVerifyGetKey } = {
  resolve: (teamDomain) =>
    createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`)),
};

const jwksCache = new Map<string, JWTVerifyGetKey>();

function keysFor(teamDomain: string): JWTVerifyGetKey {
  let k = jwksCache.get(teamDomain);
  if (!k) {
    k = accessKeys.resolve(teamDomain);
    jwksCache.set(teamDomain, k);
  }
  return k;
}

/** Test hook: forget cached key sets after swapping `accessKeys.resolve`. */
export function resetAccessKeyCache(): void {
  jwksCache.clear();
}

/** Verify a Cloudflare Access JWT (signature, issuer, audience, expiry). Returns null on any failure. */
export async function verifyAccessJwt(
  token: string,
  teamDomain: string,
  aud: string,
): Promise<Identity | null> {
  try {
    const { payload } = await jwtVerify(token, keysFor(teamDomain), {
      issuer: `https://${teamDomain}`,
      audience: aud,
      algorithms: ["RS256"],
      clockTolerance: 30,
    });
    const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
    if (!payload.sub || !email) return null;
    return { sub: payload.sub, email };
  } catch {
    return null;
  }
}

/**
 * Who is at /authorize. Cloudflare Access sits in front of the path and sets `Cf-Access-Jwt-Assertion`;
 * we verify it again here (never trust the edge header unverified).
 *
 * Dev test mode: only when ENVIRONMENT=dev, no Access team domain is configured AND the request
 * host is loopback (localhost or 127.0.0.1), the headers `X-Dev-Email` and optional `X-Dev-Persona`
 * stand in for Access, so a scripted client or MCP Inspector can run the flow locally. On any other
 * host they are ignored, and an unconfigured Access means 401 (fail closed): a deployed dev worker
 * is public, so a header is never an identity there.
 */
/**
 * Canonicalize an email address for allowlist matching (lowercases all domains; normalizes dots
 * and +alias tags strictly on gmail.com / googlemail.com).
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

/** Optional strict email allowlist (comma/newline-separated). Unset means allow normal policy. */
export function isEmailAllowed(env: Env, email: string): boolean {
  const raw = (env.ALLOWED_EMAILS ?? "").trim();
  if (!raw) return true;
  const set = new Set(
    raw
      .split(/[\s,;]+/)
      .map((x) => canonicalAllowEmail(x))
      .filter(Boolean),
  );
  return set.has(canonicalAllowEmail(email));
}

export async function authenticate(request: Request, env: Env): Promise<Identity | null> {
  const team = (env.ACCESS_TEAM_DOMAIN ?? "").trim();
  const aud = (env.ACCESS_AUD ?? "").trim();
  if (team && aud) {
    const token = request.headers.get("cf-access-jwt-assertion");
    const id = token ? await verifyAccessJwt(token, team, aud) : null;
    if (!id || !isEmailAllowed(env, id.email)) return null;
    return id;
  }
  if (isDev(env) && !team && LOOPBACK_HOSTS.has(new URL(request.url).hostname)) {
    const email = request.headers.get("x-dev-email")?.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+$/.test(email)) return null;
    if (!isEmailAllowed(env, email)) return null;
    const persona = request.headers.get("x-dev-persona")?.trim() || undefined;
    // Opaque id, so the OAuth store never holds the address in clear (grant userId is storage-visible).
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email));
    const sub = `dev-${Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("")}`;
    return { sub, email, ...(persona ? { persona } : {}) };
  }
  return null;
}
