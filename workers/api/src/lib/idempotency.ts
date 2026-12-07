// Principal- and tenant-scoped Idempotency-Key cache for safe retries on mutating API calls.
// Strictly scoped by `(tenantId, principalId, method, path, key)` so responses can NEVER
// leak across tenants or users. Bounded in memory (max 256 entries, 10-minute TTL).

import type { C } from "../ux/util.ts";
import { sess } from "../ux/util.ts";

const IDEM_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const MAX_ENTRIES = 256;
const TTL_MS = 10 * 60_000;

interface Entry {
  status: number;
  body: string;
  contentType: string;
  expiresAt: number;
}

const cache = new Map<string, Entry>();

function prune(now: number): void {
  for (const [k, v] of cache) {
    if (v.expiresAt <= now) cache.delete(k);
  }
  while (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function readIdempotencyKey(c: C): string | null {
  const raw = c.req.header("Idempotency-Key")?.trim();
  if (!raw || !IDEM_KEY_RE.test(raw)) return null;
  return raw;
}

function compositeKey(c: C, key: string): string {
  const s = sess(c);
  const path = new URL(c.req.url).pathname;
  return `${s.tenantId}|${s.principal.id}|${c.req.method}|${path}|${key}`;
}

/** Check if an identical mutating request from this exact principal already succeeded. */
export function checkIdempotency(c: C): { key: string; hit: Response | null } | null {
  const key = readIdempotencyKey(c);
  if (!key) return null;
  const now = sess(c).ctx.now;
  const ck = compositeKey(c, key);
  const hit = cache.get(ck);
  if (hit && hit.expiresAt > now) {
    return {
      key: ck,
      hit: new Response(hit.body, {
        status: hit.status,
        headers: {
          "Content-Type": hit.contentType,
          "Cache-Control": "no-store",
          "X-Idempotency-Replayed": "true",
        },
      }),
    };
  }
  if (hit) cache.delete(ck);
  return { key: ck, hit: null };
}

/** Store a successful response (2xx) under the composite principal-scoped idempotency key. */
export function storeIdempotency(
  c: C,
  composite: string | null,
  status: number,
  payload: unknown,
): Response {
  const body = JSON.stringify(payload);
  if (composite && status >= 200 && status < 300 && body.length <= 64_000) {
    const now = sess(c).ctx.now;
    prune(now);
    cache.set(composite, {
      status,
      body,
      contentType: "application/json; charset=utf-8",
      expiresAt: now + TTL_MS,
    });
  }
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

/** Test helper: clears the in-memory idempotency cache. */
export function clearIdempotencyCache(): void {
  cache.clear();
}
