// Zero-Trust Bridge to any external `hindsightai/hindsight` server (self-hosted via
// `gh repo clone hindsightai/hindsight` / Docker / `hindsight-api`, or Hindsight Cloud).
//
// Security invariants:
// 1. Reuses `validateMcpUrl` (HTTPS-only outside dev, exact RFC 4291 IPv6 SSRF guard,
//    trailing-dot DNS rejection, private/link-local/metadata IP blocking).
// 2. Enforces `redirect: "error"` + explicit 3xx rejection, 10s timeout, and 1 MB response cap.
// 3. Callers MUST enforce NDA + AI contract + `mcp_external` kill-switch walls BEFORE invoking
//    any function here, and MUST scrub outbound content through `screenMemoryDefense` + R-110.

import type { FetchFn } from "../ai/anthropic.ts";
import { validateMcpUrl } from "../mcp-hub/client.ts";

const TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 1_048_576;

const defaultFetch: FetchFn = (input, init) => fetch(input, init);

export interface HindsightConnection {
  baseUrl: string;
  bankId: string;
  apiKey?: string | null;
}

export interface HindsightRecallItem {
  id: string;
  text: string;
  type: string;
  context?: string;
  occurredStart?: string | null;
  occurredEnd?: string | null;
}

export interface HindsightHealthResult {
  ok: boolean;
  status: number;
  latencyMs: number;
  detail?: string;
}

export interface HindsightRecallResult {
  ok: boolean;
  items: HindsightRecallItem[];
  latencyMs: number;
  error?: string;
}

export interface HindsightReflectResult {
  ok: boolean;
  text: string;
  latencyMs: number;
  error?: string;
}

function sanitizeBearer(apiKey: string | null | undefined): string | null {
  if (!apiKey) return null;
  const trimmed = apiKey.trim();
  if (!trimmed) return null;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 32 || code === 127) return null;
  }
  return trimmed;
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("hindsight_response_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const ch of chunks) {
    merged.set(ch, offset);
    offset += ch.byteLength;
  }
  return new TextDecoder().decode(merged);
}

async function hsFetch(
  env: Env,
  baseUrl: string,
  path: string,
  init: { method: "GET" | "POST"; apiKey?: string | null; body?: unknown },
  fetchFn: FetchFn = defaultFetch,
): Promise<{ status: number; data: unknown; latencyMs: number }> {
  const isDev = env.ENVIRONMENT === "dev";
  const checked = validateMcpUrl(baseUrl, isDev);
  if (!checked.ok) throw new Error(checked.reason);
  const fullUrl = `${checked.url.replace(/\/+$/, "")}${path}`;
  const fullChecked = validateMcpUrl(fullUrl, isDev);
  if (!fullChecked.ok) throw new Error(fullChecked.reason);

  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "secondary-enterprise-brain/1.0",
  };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const key = sanitizeBearer(init.apiKey);
  if (key) headers.Authorization = `Bearer ${key}`;

  const started = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchFn(fullChecked.url, {
      method: init.method,
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      redirect: "error",
      signal: ctl.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      throw new Error("hindsight_redirect_blocked");
    }
    const raw = await readBoundedText(res, MAX_BODY_BYTES);
    let data: unknown = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      data = raw;
    }
    return { status: res.status, data, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

export async function hindsightHealth(
  env: Env,
  conn: Pick<HindsightConnection, "baseUrl" | "apiKey">,
  fetchFn: FetchFn = defaultFetch,
): Promise<HindsightHealthResult> {
  try {
    const r = await hsFetch(
      env,
      conn.baseUrl,
      "/health",
      { method: "GET", apiKey: conn.apiKey },
      fetchFn,
    );
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      latencyMs: r.latencyMs,
      ...(r.status >= 300 ? { detail: `HTTP ${r.status}` } : {}),
    };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      latencyMs: 0,
      detail: e instanceof Error ? e.message.slice(0, 120) : "unreachable",
    };
  }
}

export async function hindsightRetain(
  env: Env,
  conn: HindsightConnection,
  item: {
    content: string;
    context?: string;
    timestamp?: string;
    tags?: string[];
    documentId?: string;
  },
  fetchFn: FetchFn = defaultFetch,
): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  try {
    const r = await hsFetch(
      env,
      conn.baseUrl,
      `/v1/default/banks/${encodeURIComponent(conn.bankId)}/memories`,
      {
        method: "POST",
        apiKey: conn.apiKey,
        body: {
          items: [
            {
              content: item.content,
              ...(item.context ? { context: item.context } : {}),
              ...(item.timestamp ? { timestamp: item.timestamp } : {}),
              ...(item.tags?.length ? { tags: item.tags } : {}),
              ...(item.documentId ? { document_id: item.documentId } : {}),
            },
          ],
        },
      },
      fetchFn,
    );
    return r.status >= 200 && r.status < 300
      ? { ok: true, latencyMs: r.latencyMs }
      : { ok: false, latencyMs: r.latencyMs, error: `HTTP ${r.status}` };
  } catch (e) {
    return {
      ok: false,
      latencyMs: 0,
      error: e instanceof Error ? e.message.slice(0, 120) : "retain_failed",
    };
  }
}

export async function hindsightRecall(
  env: Env,
  conn: HindsightConnection,
  query: string,
  opts: { budget?: "low" | "mid" | "high"; maxTokens?: number; types?: string[] } = {},
  fetchFn: FetchFn = defaultFetch,
): Promise<HindsightRecallResult> {
  try {
    const r = await hsFetch(
      env,
      conn.baseUrl,
      `/v1/default/banks/${encodeURIComponent(conn.bankId)}/memories/recall`,
      {
        method: "POST",
        apiKey: conn.apiKey,
        body: {
          query,
          budget: opts.budget ?? "mid",
          max_tokens: opts.maxTokens ?? 2048,
          ...(opts.types?.length ? { types: opts.types } : {}),
        },
      },
      fetchFn,
    );
    if (r.status < 200 || r.status >= 300) {
      return { ok: false, items: [], latencyMs: r.latencyMs, error: `HTTP ${r.status}` };
    }
    const obj = r.data && typeof r.data === "object" ? (r.data as Record<string, unknown>) : {};
    const results = Array.isArray(obj.results) ? obj.results : [];
    const items: HindsightRecallItem[] = [];
    for (const raw of results.slice(0, 25)) {
      if (!raw || typeof raw !== "object") continue;
      const row = raw as Record<string, unknown>;
      const text = typeof row.text === "string" ? row.text.trim() : "";
      if (!text) continue;
      items.push({
        id: typeof row.id === "string" ? row.id : `hs_${items.length}`,
        text: text.slice(0, 2_000),
        type: typeof row.type === "string" ? row.type : "world",
        ...(typeof row.context === "string" ? { context: row.context.slice(0, 300) } : {}),
        occurredStart: typeof row.occurred_start === "string" ? row.occurred_start : null,
        occurredEnd: typeof row.occurred_end === "string" ? row.occurred_end : null,
      });
    }
    return { ok: true, items, latencyMs: r.latencyMs };
  } catch (e) {
    return {
      ok: false,
      items: [],
      latencyMs: 0,
      error: e instanceof Error ? e.message.slice(0, 120) : "recall_failed",
    };
  }
}

export async function hindsightReflect(
  env: Env,
  conn: HindsightConnection,
  query: string,
  opts: { budget?: "low" | "mid" | "high"; context?: string } = {},
  fetchFn: FetchFn = defaultFetch,
): Promise<HindsightReflectResult> {
  try {
    const r = await hsFetch(
      env,
      conn.baseUrl,
      `/v1/default/banks/${encodeURIComponent(conn.bankId)}/reflect`,
      {
        method: "POST",
        apiKey: conn.apiKey,
        body: {
          query,
          budget: opts.budget ?? "mid",
          ...(opts.context ? { context: opts.context } : {}),
        },
      },
      fetchFn,
    );
    if (r.status < 200 || r.status >= 300) {
      return { ok: false, text: "", latencyMs: r.latencyMs, error: `HTTP ${r.status}` };
    }
    const obj = r.data && typeof r.data === "object" ? (r.data as Record<string, unknown>) : {};
    const text = typeof obj.text === "string" ? obj.text.trim().slice(0, 6_000) : "";
    return { ok: true, text, latencyMs: r.latencyMs };
  } catch (e) {
    return {
      ok: false,
      text: "",
      latencyMs: 0,
      error: e instanceof Error ? e.message.slice(0, 120) : "reflect_failed",
    };
  }
}
