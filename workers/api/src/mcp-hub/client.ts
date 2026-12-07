// Real Model Context Protocol (MCP) Streamable HTTP / JSON-RPC 2.0 client.
// Supports protocol version 2025-03-26 (and backwards-compatible 2024-11-05), both application/json
// and text/event-stream responses, Mcp-Session-Id propagation, OAuth2 client_credentials, strict
// SSRF protection, bounded timeouts and bounded response sizes.

import type { FetchFn } from "../ai/anthropic.ts";
import type {
  McpAuthMeta,
  McpAuthType,
  McpResourceDef,
  McpSecretPayload,
  McpToolDef,
} from "./types.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_TOOLS = 200;
const MAX_RESOURCES = 200;
const MAX_PAGES = 5;

const BLOCKED_HOST_PATTERNS = [
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.0\.0\./,
  /^192\.0\.2\./,
  /^192\.168\./,
  /^198\.(1[89]|51\.100)\./,
  /^203\.0\.113\./,
  /^(22[4-9]|23\d|24\d|25[0-5])\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /\.localhost$/i,
  /\.arpa$/i,
  /\.lan$/i,
  /\.intranet$/i,
  /^metadata\.google\.internal$/i,
];

/**
 * Parse a bracketed or raw IPv6 literal into eight 16-bit groups (supports `::` compression and
 * embedded dotted-quad IPv4 suffix). Returns null if malformed.
 */
function parseIpv6Groups(raw: string): number[] | null {
  const s = raw.replace(/^\[|\]$/g, "").toLowerCase();
  if (!s.includes(":")) return null;
  // Reject zone identifiers (e.g. fe80::1%eth0)
  if (s.includes("%")) return null;
  let headStr = s;
  let ipv4Tail: number[] | null = null;
  const lastColon = s.lastIndexOf(":");
  const tail = s.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = tail.split(".");
    if (octets.length !== 4) return null;
    const nums = octets.map((o) => (/^\d{1,3}$/.test(o) ? Number(o) : -1));
    if (nums.some((n) => n < 0 || n > 255)) return null;
    ipv4Tail = [
      ((nums[0] as number) << 8) | (nums[1] as number),
      ((nums[2] as number) << 8) | (nums[3] as number),
    ];
    headStr = s.slice(0, lastColon);
  }
  const halves = headStr.split("::");
  if (halves.length > 2) return null;
  const parsePart = (p: string): number[] | null => {
    if (!p) return [];
    const parts = p.split(":");
    const out: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      out.push(Number.parseInt(part, 16));
    }
    return out;
  };
  const left = parsePart(halves[0] ?? "");
  const right = halves.length === 2 ? parsePart(halves[1] ?? "") : [];
  if (!left || !right) return null;
  const targetLen = ipv4Tail ? 6 : 8;
  let groups: number[];
  if (halves.length === 2) {
    const missing = targetLen - left.length - right.length;
    if (missing < 0) return null;
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    if (left.length !== targetLen) return null;
    groups = left;
  }
  return ipv4Tail ? [...groups, ...ipv4Tail] : groups;
}

/** True when an IPv6 literal is loopback (::1). */
function isIpv6Loopback(groups: readonly number[]): boolean {
  return (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    groups[6] === 0 &&
    groups[7] === 1
  );
}

/**
 * Fail-closed IPv6 SSRF classifier: permits ONLY public global unicast 2000::/3 minus special/tunnel
 * ranges (6to4 2002::/16, Teredo 2001::/32, ORCHID 2001:10::/28, benchmarking 2001:2::/48, docs
 * 2001:db8::/32). Blocks ::/128, ::1, IPv4-compat, IPv4-mapped ::ffff:, NAT64 64:ff9b::, discard
 * 100::/64, ULA fc00::/7, link-local fe80::/10, site-local fec0::/10, and multicast ff00::/8.
 */
function isBlockedIpv6(raw: string): boolean {
  const g = parseIpv6Groups(raw);
  if (!g) return true; // Malformed IPv6 literal fails closed
  const g0 = g[0] as number;
  const g1 = g[1] as number;
  // Only global unicast (2000::/3 => 0x2000..0x3fff) may ever be reached externally
  if (g0 < 0x2000 || g0 > 0x3fff) return true;
  if (g0 === 0x2002) return true; // 6to4 (can embed 127.0.0.1 / 169.254.169.254)
  if (g0 === 0x2001) {
    if (g1 === 0x0000) return true; // Teredo
    if (g1 === 0x0002) return true; // Benchmarking
    if (g1 === 0x0db8) return true; // Documentation
    if ((g1 & 0xfff0) === 0x0010 || (g1 & 0xfff0) === 0x0020) return true; // ORCHID / ORCHIDv2
  }
  return false;
}

const BLOCKED_PORTS = new Set([
  "22",
  "23",
  "25",
  "53",
  "110",
  "135",
  "139",
  "143",
  "445",
  "587",
  "3306",
  "5432",
  "6379",
  "9200",
  "11211",
  "27017",
]);

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const FORBIDDEN_HEADER_EXACT = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "proxy-authorization",
  "proxy-authenticate",
  "cookie",
  "set-cookie",
  "origin",
  "referer",
  "content-type",
  "accept",
  "mcp-protocol-version",
  "mcp-session-id",
  "x-real-ip",
  "true-client-ip",
]);

const FORBIDDEN_HEADER_PREFIXES = [
  "cf-",
  "x-forwarded-",
  "x-internal-",
  "x-dev-",
  "x-demo-",
  "x-seed-",
  "x-bootstrap-",
];

/** True when a caller-supplied header name attempts to override protocol, framing, or platform headers. */
export function isForbiddenHeaderName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if (FORBIDDEN_HEADER_EXACT.has(lower)) return true;
  return FORBIDDEN_HEADER_PREFIXES.some((p) => lower.startsWith(p));
}

/**
 * SSRF guard for outbound MCP and OAuth2 URLs.
 * Requires HTTPS in staging/prod and blocks private, link-local, multicast, IPv6 internal/tunnel,
 * trailing-dot DNS spoofs, and cloud metadata hosts. Loopback HTTP is permitted only when
 * `allowLoopback` is true (dev/test).
 */
export function validateMcpUrl(
  raw: string,
  allowLoopback: boolean,
): { ok: true; url: string } | { ok: false; reason: string } {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return { ok: false, reason: "Invalid URL length" };
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return { ok: false, reason: "Malformed URL" };
  }
  if (u.username || u.password) return { ok: false, reason: "Credentials in URL are forbidden" };
  if (u.hash) return { ok: false, reason: "URL fragments are not allowed" };
  const rawHost = u.hostname.toLowerCase();
  // Reject trailing dots (e.g. `localhost.` or `metadata.google.internal.`) to prevent FQDN bypasses.
  if (rawHost.endsWith(".")) {
    return { ok: false, reason: "Trailing dots in hostnames are not allowed" };
  }
  const host = rawHost;
  const ipv6Groups = host.startsWith("[") || host.includes(":") ? parseIpv6Groups(host) : null;
  const isLoopback =
    LOOPBACK_HOSTS.has(host) || (ipv6Groups !== null && isIpv6Loopback(ipv6Groups));
  if (u.protocol === "http:") {
    if (!allowLoopback || !isLoopback) {
      return { ok: false, reason: "Only HTTPS URLs are allowed for external MCP servers" };
    }
  } else if (u.protocol !== "https:") {
    return { ok: false, reason: "URL must use HTTPS" };
  }
  if (isLoopback && !allowLoopback) {
    return { ok: false, reason: "Loopback MCP addresses are disabled in this environment" };
  }
  if (!isLoopback) {
    if (host.startsWith("[") || host.includes(":")) {
      if (isBlockedIpv6(host)) {
        return { ok: false, reason: "Private or non-global IPv6 addresses are blocked" };
      }
    } else if (BLOCKED_HOST_PATTERNS.some((re) => re.test(host))) {
      return { ok: false, reason: "Private or internal network addresses are blocked" };
    }
    if (u.port && BLOCKED_PORTS.has(u.port)) {
      return { ok: false, reason: "Target port is blocked for external MCP connections" };
    }
    if (!host.includes(".") && !host.startsWith("[")) {
      return { ok: false, reason: "Hostname must be a fully qualified public domain" };
    }
  }
  return { ok: true, url: u.toString() };
}

/** OAuth2 token cache strictly scoped by tenantId + connectionId + tokenUrl + clientId (never shared across tenants). */
const oauthCache = new Map<string, { token: string; expiresAt: number }>();

async function resolveAuthHeaders(opts: {
  tenantId?: string;
  connectionId?: string;
  authType: McpAuthType;
  authMeta: McpAuthMeta;
  secret: McpSecretPayload | null;
  allowLoopback: boolean;
  doFetch: FetchFn;
  timeoutMs: number;
}): Promise<{ ok: true; headers: Record<string, string> } | { ok: false; error: string }> {
  const { tenantId, connectionId, authType, authMeta, secret, allowLoopback, doFetch, timeoutMs } =
    opts;
  if (authType === "none") return { ok: true, headers: {} };
  if (!secret) return { ok: false, error: "missing_credentials" };

  if (authType === "bearer") {
    if (!secret.token || /[\r\n]/.test(secret.token))
      return { ok: false, error: "missing_bearer_token" };
    return { ok: true, headers: { Authorization: `Bearer ${secret.token}` } };
  }
  if (authType === "api_key") {
    const headerName = (authMeta.headerName ?? "X-API-Key").trim();
    if (
      !/^[A-Za-z0-9-]{2,64}$/.test(headerName) ||
      isForbiddenHeaderName(headerName) ||
      !secret.apiKey ||
      /[\r\n]/.test(secret.apiKey)
    )
      return { ok: false, error: "invalid_api_key_config" };
    return { ok: true, headers: { [headerName]: secret.apiKey } };
  }
  if (authType === "custom_headers") {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(secret.headers ?? {})) {
      if (
        /^[A-Za-z0-9-]{2,64}$/.test(k) &&
        !isForbiddenHeaderName(k) &&
        typeof v === "string" &&
        !/[\r\n]/.test(v)
      ) {
        out[k] = v;
      }
    }
    return { ok: true, headers: out };
  }
  if (authType === "oauth2_client_credentials") {
    const tokenUrl = authMeta.tokenUrl ?? "";
    const clientId = authMeta.clientId ?? "";
    const clientSecret = secret.clientSecret ?? "";
    if (!tokenUrl || !clientId || !clientSecret)
      return { ok: false, error: "invalid_oauth_config" };
    const checked = validateMcpUrl(tokenUrl, allowLoopback);
    if (!checked.ok) return { ok: false, error: `invalid_token_url: ${checked.reason}` };
    const canCache = Boolean(tenantId && connectionId);
    const cacheKey = `${tenantId ?? ""}|${connectionId ?? ""}|${checked.url}|${clientId}|${authMeta.scope ?? ""}`;
    const hit = canCache ? oauthCache.get(cacheKey) : undefined;
    if (hit && hit.expiresAt > Date.now() + 30_000) {
      return { ok: true, headers: { Authorization: `Bearer ${hit.token}` } };
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const form = new URLSearchParams({
        grant_type: "client_credentials",
        client_id: clientId,
        client_secret: clientSecret,
        ...(authMeta.scope ? { scope: authMeta.scope } : {}),
      });
      const res = await doFetch(checked.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: form.toString(),
        redirect: "error",
        signal: ctl.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, error: "oauth_redirect_blocked" };
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, error: `oauth_token_http_${res.status}` };
      }
      const raw = await readBoundedText(res);
      const body = JSON.parse(raw) as { access_token?: unknown; expires_in?: unknown };
      if (
        typeof body.access_token !== "string" ||
        !body.access_token ||
        /[\r\n]/.test(body.access_token)
      )
        return { ok: false, error: "oauth_missing_access_token" };
      const ttl =
        typeof body.expires_in === "number" &&
        Number.isFinite(body.expires_in) &&
        body.expires_in > 60
          ? Math.min(body.expires_in, 86_400) * 1000
          : 300_000;
      if (canCache) {
        if (oauthCache.size > 100) oauthCache.clear();
        oauthCache.set(cacheKey, { token: body.access_token, expiresAt: Date.now() + ttl });
      }
      return { ok: true, headers: { Authorization: `Bearer ${body.access_token}` } };
    } catch {
      return { ok: false, error: "oauth_token_failed" };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, error: "unsupported_auth_type" };
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: string | number | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

/** Read a bounded body (at most MAX_RESPONSE_BYTES) as UTF-8 text. */
async function readBoundedText(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let total = 0;
  let out = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) throw new Error("response_too_large");
      out += dec.decode(value, { stream: true });
    }
    out += dec.decode();
    return out;
  } finally {
    reader.releaseLock();
  }
}

/** Parse a Streamable HTTP MCP response: either JSON or SSE containing JSON-RPC message(s). */
function parseRpcPayload(contentType: string, raw: string, expectedId: number): JsonRpcResponse {
  const ct = contentType.toLowerCase();
  if (ct.includes("text/event-stream")) {
    const blocks = raw.replace(/\r\n?/g, "\n").split("\n\n");
    let last: JsonRpcResponse | null = null;
    for (const block of blocks) {
      const data = block
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n")
        .trim();
      if (!data) continue;
      try {
        const parsed = JSON.parse(data) as JsonRpcResponse;
        if (parsed.id === expectedId) return parsed;
        if (parsed.result !== undefined || parsed.error !== undefined) last = parsed;
      } catch {
        // Ignore non-JSON SSE control events (like endpoint notifications).
      }
    }
    if (last) return last;
    throw new Error("empty_sse_response");
  }
  const parsed = JSON.parse(raw) as JsonRpcResponse | JsonRpcResponse[];
  if (Array.isArray(parsed)) {
    const hit = parsed.find((m) => m.id === expectedId) ?? parsed[0];
    if (!hit) throw new Error("empty_batch_response");
    return hit;
  }
  return parsed;
}

export interface McpContentBlock {
  type: string;
  text?: string;
  mimeType?: string;
  uri?: string;
  data?: string;
  resource?: { uri?: string; text?: string; mimeType?: string };
}

export interface McpDiscoverResult {
  ok: true;
  protocolVersion: string;
  serverInfo: { name: string; version?: string };
  tools: McpToolDef[];
  resources: McpResourceDef[];
  latencyMs: number;
}

export interface McpInvokeResult {
  ok: true;
  isError: boolean;
  content: McpContentBlock[];
  structuredContent?: Record<string, unknown>;
  text: string;
  latencyMs: number;
}

export interface McpClientOpts {
  tenantId?: string;
  connectionId?: string;
  url: string;
  authType: McpAuthType;
  authMeta: McpAuthMeta;
  secret: McpSecretPayload | null;
  allowLoopback: boolean;
  fetch?: FetchFn;
  timeoutMs?: number;
}

/** Extract clean, readable plain text / Markdown from MCP content blocks. */
export function extractTextFromBlocks(
  blocks: readonly McpContentBlock[],
  structured?: Record<string, unknown>,
): string {
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
      parts.push(b.text.trim());
    } else if (b.type === "resource" && b.resource?.text) {
      parts.push(b.resource.text.trim());
    } else if (typeof b.text === "string" && b.text.trim()) {
      parts.push(b.text.trim());
    }
  }
  if (!parts.length && structured && Object.keys(structured).length > 0) {
    parts.push(JSON.stringify(structured, null, 2));
  }
  return parts.join("\n\n");
}

export class McpClient {
  private readonly opts: McpClientOpts;
  private readonly doFetch: FetchFn;
  private readonly timeoutMs: number;
  private sessionId: string | null = null;
  private authHeaders: Record<string, string> | null = null;
  private seq = 1;

  constructor(opts: McpClientOpts) {
    this.opts = opts;
    this.doFetch = opts.fetch ?? ((i, init) => fetch(i, init));
    this.timeoutMs = Math.min(Math.max(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, 2_000), 30_000);
  }

  private async ensureAuth(): Promise<Record<string, string>> {
    if (this.authHeaders) return this.authHeaders;
    const r = await resolveAuthHeaders({
      ...(this.opts.tenantId ? { tenantId: this.opts.tenantId } : {}),
      ...(this.opts.connectionId ? { connectionId: this.opts.connectionId } : {}),
      authType: this.opts.authType,
      authMeta: this.opts.authMeta,
      secret: this.opts.secret,
      allowLoopback: this.opts.allowLoopback,
      doFetch: this.doFetch,
      timeoutMs: this.timeoutMs,
    });
    if (!r.ok) throw new Error(r.error);
    this.authHeaders = r.headers;
    return r.headers;
  }

  private async rpc(method: string, params?: Record<string, unknown>): Promise<unknown> {
    const checked = validateMcpUrl(this.opts.url, this.opts.allowLoopback);
    if (!checked.ok) throw new Error(`ssrf_blocked: ${checked.reason}`);
    const auth = await this.ensureAuth();
    const id = this.seq++;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
      ...auth,
      ...(this.sessionId ? { "Mcp-Session-Id": this.sessionId } : {}),
    };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.doFetch(checked.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }),
        redirect: "error",
        signal: ctl.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        throw new Error("ssrf_redirect_blocked");
      }
      const sid = res.headers.get("mcp-session-id") ?? res.headers.get("Mcp-Session-Id");
      if (
        sid &&
        sid.length <= 256 &&
        ![...sid].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
      )
        this.sessionId = sid;
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`mcp_http_${res.status}`);
      }
      const raw = await readBoundedText(res);
      const parsed = parseRpcPayload(res.headers.get("content-type") ?? "", raw, id);
      if (parsed.error) {
        throw new Error(parsed.error.message || `mcp_rpc_${parsed.error.code ?? "error"}`);
      }
      return parsed.result;
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") throw new Error("mcp_timeout");
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  private async notify(method: string, params?: Record<string, unknown>): Promise<void> {
    const checked = validateMcpUrl(this.opts.url, this.opts.allowLoopback);
    if (!checked.ok) return;
    const auth = await this.ensureAuth();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4_000);
    try {
      const res = await this.doFetch(checked.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
          ...auth,
          ...(this.sessionId ? { "Mcp-Session-Id": this.sessionId } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) }),
        redirect: "error",
        signal: ctl.signal,
      });
      await res.body?.cancel().catch(() => {});
    } catch {
      // Notifications are best-effort; some stateless servers return 202/204/405.
    } finally {
      clearTimeout(timer);
    }
  }

  async initialize(): Promise<{
    protocolVersion: string;
    serverInfo: { name: string; version?: string };
    hasResources: boolean;
  }> {
    const res = (await this.rpc("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "secondary", version: "1.0.0" },
    })) as {
      protocolVersion?: unknown;
      serverInfo?: { name?: unknown; version?: unknown };
      capabilities?: { resources?: unknown };
    };
    await this.notify("notifications/initialized");
    return {
      protocolVersion:
        typeof res?.protocolVersion === "string" ? res.protocolVersion : MCP_PROTOCOL_VERSION,
      serverInfo: {
        name: typeof res?.serverInfo?.name === "string" ? res.serverInfo.name : "mcp-server",
        ...(typeof res?.serverInfo?.version === "string"
          ? { version: res.serverInfo.version }
          : {}),
      },
      hasResources: Boolean(res?.capabilities?.resources),
    };
  }

  async discover(): Promise<McpDiscoverResult | { ok: false; error: string; latencyMs: number }> {
    const t0 = Date.now();
    try {
      const init = await this.initialize();
      const tools: McpToolDef[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES && tools.length < MAX_TOOLS; page++) {
        const res = (await this.rpc("tools/list", cursor ? { cursor } : {})) as {
          tools?: unknown[];
          nextCursor?: unknown;
        };
        if (Array.isArray(res?.tools)) {
          for (const raw of res.tools) {
            if (!raw || typeof raw !== "object") continue;
            const o = raw as Record<string, unknown>;
            if (typeof o.name !== "string" || !o.name.trim()) continue;
            tools.push({
              name: o.name.slice(0, 128),
              ...(typeof o.title === "string" ? { title: o.title.slice(0, 160) } : {}),
              ...(typeof o.description === "string"
                ? { description: o.description.slice(0, 600) }
                : {}),
              ...(o.inputSchema && typeof o.inputSchema === "object"
                ? { inputSchemaJson: JSON.stringify(o.inputSchema).slice(0, 8_192) }
                : {}),
              ...(o.annotations && typeof o.annotations === "object"
                ? { annotations: o.annotations as McpToolDef["annotations"] }
                : {}),
            });
            if (tools.length >= MAX_TOOLS) break;
          }
        }
        cursor = typeof res?.nextCursor === "string" && res.nextCursor ? res.nextCursor : undefined;
        if (!cursor) break;
      }

      const resources: McpResourceDef[] = [];
      if (init.hasResources) {
        let rCursor: string | undefined;
        for (let page = 0; page < MAX_PAGES && resources.length < MAX_RESOURCES; page++) {
          try {
            const res = (await this.rpc("resources/list", rCursor ? { cursor: rCursor } : {})) as {
              resources?: unknown[];
              nextCursor?: unknown;
            };
            if (Array.isArray(res?.resources)) {
              for (const raw of res.resources) {
                if (!raw || typeof raw !== "object") continue;
                const o = raw as Record<string, unknown>;
                if (typeof o.uri !== "string" || !o.uri.trim()) continue;
                resources.push({
                  uri: o.uri.slice(0, 512),
                  name: typeof o.name === "string" ? o.name.slice(0, 160) : o.uri.slice(0, 160),
                  ...(typeof o.description === "string"
                    ? { description: o.description.slice(0, 400) }
                    : {}),
                  ...(typeof o.mimeType === "string" ? { mimeType: o.mimeType.slice(0, 100) } : {}),
                });
                if (resources.length >= MAX_RESOURCES) break;
              }
            }
            rCursor =
              typeof res?.nextCursor === "string" && res.nextCursor ? res.nextCursor : undefined;
            if (!rCursor) break;
          } catch {
            break;
          }
        }
      }

      return {
        ok: true,
        protocolVersion: init.protocolVersion,
        serverInfo: init.serverInfo,
        tools,
        resources,
        latencyMs: Date.now() - t0,
      };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message.slice(0, 160) : "discovery_failed",
        latencyMs: Date.now() - t0,
      };
    }
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<McpInvokeResult | { ok: false; error: string; latencyMs: number }> {
    const t0 = Date.now();
    try {
      if (!this.sessionId) await this.initialize();
      const res = (await this.rpc("tools/call", { name, arguments: args })) as {
        content?: unknown[];
        structuredContent?: unknown;
        isError?: unknown;
      };
      const content: McpContentBlock[] = Array.isArray(res?.content)
        ? (res.content.filter((x) => x && typeof x === "object") as McpContentBlock[])
        : [];
      const structured =
        res?.structuredContent &&
        typeof res.structuredContent === "object" &&
        !Array.isArray(res.structuredContent)
          ? (res.structuredContent as Record<string, unknown>)
          : undefined;
      return {
        ok: true,
        isError: res?.isError === true,
        content,
        ...(structured ? { structuredContent: structured } : {}),
        text: extractTextFromBlocks(content, structured),
        latencyMs: Date.now() - t0,
      };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message.slice(0, 160) : "tool_call_failed",
        latencyMs: Date.now() - t0,
      };
    }
  }

  async readResource(
    uri: string,
  ): Promise<McpInvokeResult | { ok: false; error: string; latencyMs: number }> {
    const t0 = Date.now();
    try {
      if (!this.sessionId) await this.initialize();
      const res = (await this.rpc("resources/read", { uri })) as {
        contents?: { uri?: unknown; text?: unknown; mimeType?: unknown }[];
      };
      const blocks: McpContentBlock[] = Array.isArray(res?.contents)
        ? res.contents.flatMap((c) =>
            typeof c?.text === "string"
              ? [
                  {
                    type: "resource",
                    uri: typeof c.uri === "string" ? c.uri : uri,
                    mimeType: typeof c.mimeType === "string" ? c.mimeType : "text/plain",
                    text: c.text,
                  },
                ]
              : [],
          )
        : [];
      return {
        ok: true,
        isError: false,
        content: blocks,
        text: extractTextFromBlocks(blocks),
        latencyMs: Date.now() - t0,
      };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message.slice(0, 160) : "resource_read_failed",
        latencyMs: Date.now() - t0,
      };
    }
  }
}
