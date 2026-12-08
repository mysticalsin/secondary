// /v1/mcp-hub/*: Universal External MCP Connector Hub API.
// Lets authorized users and admins register any external MCP server, discover its tools and
// resources, configure role/brain/per-tool permissions, invoke tools live, and store fetched
// knowledge into brains strictly according to the caller's rights and governance rules.

import { Hono } from "hono";
import { contractGate } from "../ai/brief.ts";
import { excludePersonalSegments, maskContacts } from "../ai/segments.ts";
import { viewOf } from "../auth.ts";
import { scanMcpToolsForPoisoning } from "../beacon/threat-rules.ts";
import { admittedBrainParams, brainOf, needBrain } from "../brains/open.ts";
import { humanIdsOf } from "../human.ts";
import { switchedOff } from "../ops-admin.ts";
import { detectSensitivity } from "../sensitivity.ts";
import { tenantStub, workspaceStub } from "../stubs.ts";
import type { AppDeps, AppEnv } from "../types.ts";
import { audit, bad, type C, forbidden, notFound, readObject, sess, text } from "../ux/util.ts";
import { isAdmin } from "../uxv2/shared.ts";
import { cleanText } from "../wiki/text.ts";
import { isForbiddenHeaderName, McpClient, validateMcpUrl } from "./client.ts";
import { decryptSecret, encryptSecret, secretHintOf } from "./crypto.ts";
import { previewMcpContent, storeMcpContent } from "./ingest.ts";
import {
  MCP_AUTH_TYPES,
  MCP_SCHEDULE_INTERVALS,
  MCP_SCOPES,
  MCP_TOOL_POLICIES,
  type McpAuthMeta,
  type McpAuthType,
  type McpCallLogRow,
  type McpConnectionRecord,
  type McpConnectionView,
  type McpScheduleInterval,
  type McpScope,
  type McpSecretPayload,
  type McpSyncRecipe,
  type McpToolDef,
  type McpToolPolicy,
} from "./types.ts";

const CONN_ID = /^mcp_[a-f0-9]{12}$/;
const RECIPE_ID = /^rcp_[a-f0-9]{12}$/;
const BRAIN_ID = /^[a-z0-9][a-z0-9_.:-]{0,127}$/;
const ROLE_ID = /^(\*|[a-z0-9][a-z0-9_-]{0,40})$/;
const RATE_CALLS_PER_MIN = 40;
const DESTRUCTIVE_TOOL_WORDS = new Set([
  "delete",
  "drop",
  "remove",
  "destroy",
  "wipe",
  "purge",
  "truncate",
  "exec",
  "execute",
  "shell",
  "eval",
  "sudo",
  "grant",
  "revoke",
  "kill",
  "rm",
  "rmdir",
  "shutdown",
  "format",
]);
const READ_SAFE_PREFIXES = new Set([
  "search",
  "query",
  "find",
  "lookup",
  "list",
  "get",
  "fetch",
  "read",
  "describe",
  "show",
  "inspect",
]);

function toolNameTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** True when any camelCase/snake_case/kebab-case token in the tool name denotes a destructive/admin action. */
export function isDestructiveToolName(name: string): boolean {
  return toolNameTokens(name).some((tok) => DESTRUCTIVE_TOOL_WORDS.has(tok));
}

/** True when the tool name starts with a read-only verb token and contains no destructive tokens. */
export function isReadSafeToolName(name: string): boolean {
  const toks = toolNameTokens(name);
  if (!toks.length) return false;
  if (toks.some((tok) => DESTRUCTIVE_TOOL_WORDS.has(tok))) return false;
  return READ_SAFE_PREFIXES.has(toks[0] as string);
}

/** True when a tool is safe to invoke under a read-only AI/MCP scope (readOnlyHint or read-safe verb, never destructive). */
export function isToolReadSafeForAgent(conn: McpConnectionRecord, toolName: string): boolean {
  if (effectiveToolPolicy(conn, toolName) === "deny") return false;
  if (isDestructiveToolName(toolName)) return false;
  const found = conn.discoveredTools.find((t) => t.name === toolName);
  if (found?.annotations?.destructiveHint === true) return false;
  if (found?.annotations?.readOnlyHint === true) return true;
  return isReadSafeToolName(toolName);
}

const UNSAFE_RESOURCE_SCHEME_RE = /^(javascript|data|vbscript|blob):/i;

/** Reject dangerous or malformed MCP resource URIs. */
export function isSafeResourceUri(uri: string): boolean {
  const trimmed = uri.trim();
  if (!trimmed || trimmed.length > 512) return false;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  if (UNSAFE_RESOURCE_SCHEME_RE.test(trimmed)) return false;
  return true;
}

const SCHEDULE_MS: Record<McpScheduleInterval, number | null> = {
  manual: null,
  hourly: 3_600_000,
  daily: 86_400_000,
  weekly: 7 * 86_400_000,
};

const computeNextRun = (interval: McpScheduleInterval, fromMs: number): number | null => {
  const delta = SCHEDULE_MS[interval];
  return delta === null ? null : fromMs + delta;
};

const hex6 = (): string =>
  [...crypto.getRandomValues(new Uint8Array(6))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

/** Default per-tool policy: destructive or Beacon-poisoned tools are denied by default; read-only tools allow ingest. */
export function defaultToolPolicy(t: McpToolDef): McpToolPolicy {
  if (t.annotations?.destructiveHint === true) return "deny";
  if (isDestructiveToolName(t.name)) return "deny";
  if (t.description && scanMcpToolsForPoisoning([t])[0]?.poisoned) return "deny";
  if (t.annotations?.readOnlyHint === true) return "allow_ingest";
  return "allow_read";
}

/**
 * Authoritative fail-closed per-tool policy resolution.
 * - Explicit policy in `conn.toolPolicies` always wins.
 * - If discovery has run (`discoveredTools.length > 0`), unknown/undiscovered tools default to `deny`.
 * - Before discovery, destructive tool names still default to `deny`.
 */
export function effectiveToolPolicy(conn: McpConnectionRecord, toolName: string): McpToolPolicy {
  if (Object.hasOwn(conn.toolPolicies, toolName)) {
    return conn.toolPolicies[toolName] as McpToolPolicy;
  }
  const found = conn.discoveredTools.find((t) => t.name === toolName);
  if (found) return defaultToolPolicy(found);
  if (conn.discoveredTools.length > 0) return "deny";
  return defaultToolPolicy({ name: toolName });
}

/**
 * Fail-closed resource URI policy resolution.
 * - Dangerous/malformed URIs are always denied.
 * - Explicit policy at `conn.toolPolicies["resource:" + uri]` wins.
 * - If discovery has run (`discoveredResources.length > 0`), unknown URIs default to `deny`.
 */
export function effectiveResourcePolicy(conn: McpConnectionRecord, uri: string): McpToolPolicy {
  if (!isSafeResourceUri(uri)) return "deny";
  const key = `resource:${uri}`;
  if (Object.hasOwn(conn.toolPolicies, key)) {
    return conn.toolPolicies[key] as McpToolPolicy;
  }
  if (conn.discoveredResources.length > 0) {
    return conn.discoveredResources.some((r) => r.uri === uri) ? "allow_ingest" : "deny";
  }
  return "allow_ingest";
}

/** True when a brain id refers to an NDA account node in the caller's tenant org. */
export function isNdaBrain(c: C, brainId: string): boolean {
  const org = sess(c).org;
  if (!org) return false;
  let cur = org.nodes.get(brainId);
  while (cur) {
    if (cur.nda) return true;
    cur = cur.parentId ? org.nodes.get(cur.parentId) : undefined;
  }
  return false;
}

/** True when any target brain of the connection forbids external AI / agent processing (NDA or contract gate). */
export function connectionForbidsAi(c: C, conn: McpConnectionRecord): boolean {
  const s = sess(c);
  if (!s.org) return false;
  const view = viewOf(s);
  for (const bid of conn.targetBrains) {
    if (bid === "me") continue;
    if (isNdaBrain(c, bid)) return true;
    const node = view.nodes.get(bid);
    if (node?.kind === "account" && contractGate(view, bid) !== null) return true;
  }
  return false;
}

/** Check whether the caller may see and use a connection (fail closed, NDA never bypassed by admin). */
export async function canUseConnection(
  c: C,
  conn: McpConnectionRecord,
  humanIds: readonly string[],
  admittedBrainIds: ReadonlySet<string>,
): Promise<boolean> {
  const s = sess(c);
  if (conn.scope === "personal") {
    return humanIds.includes(conn.ownerId) || conn.ownerId === s.principal.id;
  }
  // NDA hard invariant: even Platform Admin MUST hold a named NDA grant for any NDA target brain.
  const ndaTargets = conn.targetBrains.filter((b) => isNdaBrain(c, b));
  if (ndaTargets.length > 0 && !ndaTargets.every((b) => admittedBrainIds.has(b))) {
    return false;
  }
  if (isAdmin(viewOf(s))) return true;
  const roleOk =
    conn.allowedRoles.includes("*") ||
    s.principal.roleIds.some((r) => conn.allowedRoles.includes(r));
  if (!roleOk) return false;
  if (conn.scope === "brain") {
    return conn.targetBrains.some((b) => admittedBrainIds.has(b));
  }
  // tenant scope: any admitted user with a matching role (and at least one target brain if specified)
  if (conn.targetBrains.length > 0) {
    return conn.targetBrains.some((b) => admittedBrainIds.has(b));
  }
  return true;
}

/** Check whether the caller may edit, rotate credentials, configure tools, or delete a connection. */
export async function canManageConnection(
  c: C,
  conn: McpConnectionRecord,
  humanIds: readonly string[],
): Promise<boolean> {
  const s = sess(c);
  if (conn.scope === "personal") {
    return humanIds.includes(conn.ownerId) || conn.ownerId === s.principal.id;
  }
  // NDA hard invariant: managing an NDA-targeted connector requires admission + manage rights on every NDA brain.
  const ndaTargets = conn.targetBrains.filter((b) => isNdaBrain(c, b));
  if (ndaTargets.length > 0) {
    const openedNda = await Promise.all(ndaTargets.map((id) => brainOf(c, id, [...humanIds])));
    if (openedNda.some((b) => !b?.can.manage)) return false;
  }
  if (isAdmin(viewOf(s))) return true;
  if (conn.scope === "brain" && conn.targetBrains.length > 0) {
    // Must manage EVERY target brain so a partial manager cannot hijack or purge another brain's connector.
    const brains = await Promise.all(conn.targetBrains.map((id) => brainOf(c, id, [...humanIds])));
    return brains.every((b) => Boolean(b?.can.manage));
  }
  return false;
}

/** Filter recipes strictly by connection visibility, personal ownership, and target-brain admission. */
export function filterVisibleRecipes(
  recipes: readonly McpSyncRecipe[],
  allowedConnIds: ReadonlySet<string>,
  humanIds: readonly string[],
  principalId: string,
  admittedBrainIds: ReadonlySet<string>,
): McpSyncRecipe[] {
  return recipes.filter((rc) => {
    if (!allowedConnIds.has(rc.connectionId)) return false;
    if (rc.targetBrain === "me") {
      return humanIds.includes(rc.createdBy) || rc.createdBy === principalId;
    }
    return admittedBrainIds.has(rc.targetBrain);
  });
}

/** Anti-surveillance log filter: non-managers see ONLY their own call telemetry, never colleagues'. */
export function filterVisibleLogs(
  logs: readonly McpCallLogRow[],
  managedConnIds: ReadonlySet<string>,
  humanIds: readonly string[],
  principalId: string,
): McpCallLogRow[] {
  return logs.filter(
    (l) =>
      managedConnIds.has(l.connectionId) ||
      humanIds.includes(l.principalId) ||
      l.principalId === principalId,
  );
}

/** Shared helper for Adaptive GenUI McpFeed (hydration + data route) enforcing identical privacy rules. */
export async function authorizedRecipesAndLogsForConnection(
  c: C,
  conn: McpConnectionRecord,
  limit: number,
): Promise<{ recipes: McpSyncRecipe[]; logs: McpCallLogRow[]; canManage: boolean }> {
  const s = sess(c);
  const tenant = tenantStub(c.env, s.tenantId);
  const [humanIds, rawRecipes, rawLogs] = await Promise.all([
    humanIdsOf(c.env, s),
    tenant.mcpListRecipes(conn.id),
    tenant.mcpLogs([conn.id], Math.min(limit * 4, 80)),
  ]);
  const admitted = new Set(admittedBrainParams(c).map((p) => p.param));
  const canManage = await canManageConnection(c, conn, humanIds);
  const recipes = filterVisibleRecipes(
    rawRecipes,
    new Set([conn.id]),
    humanIds,
    s.principal.id,
    admitted,
  ).slice(0, limit);
  const logs = filterVisibleLogs(
    rawLogs,
    canManage ? new Set([conn.id]) : new Set(),
    humanIds,
    s.principal.id,
  ).slice(0, limit);
  return { recipes, logs, canManage };
}

export function presentConnection(
  conn: McpConnectionRecord,
  canManage: boolean,
): McpConnectionView {
  const poisonWarnings = scanMcpToolsForPoisoning(conn.discoveredTools)
    .filter((chk) => chk.poisoned && chk.ruleId && chk.severity && chk.reason)
    .map((chk) => ({
      toolName: chk.toolName,
      ruleId: chk.ruleId as string,
      severity: chk.severity as string,
      reason: chk.reason as string,
    }));
  return {
    id: conn.id,
    name: conn.name,
    description: conn.description,
    url: conn.url,
    scope: conn.scope,
    ownerId: conn.ownerId,
    targetBrains: conn.targetBrains,
    allowedRoles: conn.allowedRoles,
    authType: conn.authType,
    authMeta: conn.authMeta,
    hasSecret: conn.secretEnc !== null,
    toolPolicies: conn.toolPolicies,
    autoStripPersonal: conn.autoStripPersonal,
    enabled: conn.enabled,
    protocolVersion: conn.protocolVersion,
    serverInfo: conn.serverInfo,
    discoveredTools: conn.discoveredTools,
    discoveredResources: conn.discoveredResources,
    poisonWarnings,
    lastSyncAt: iso(conn.lastSyncAt),
    lastStatus: conn.lastStatus,
    lastLatencyMs: conn.lastLatencyMs,
    lastError: conn.lastError,
    createdAt: new Date(conn.createdAt).toISOString(),
    updatedAt: new Date(conn.updatedAt).toISOString(),
    canManage,
  };
}

function parseSecretInput(authType: McpAuthType, raw: unknown): McpSecretPayload | null {
  if (authType === "none" || raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) throw bad("invalid_credentials");
  const o = raw as Record<string, unknown>;
  if (authType === "bearer") {
    const token = typeof o.token === "string" ? o.token.trim() : "";
    if (!token || token.length > 4096 || /[\r\n]/.test(token)) throw bad("invalid_credentials");
    return { token };
  }
  if (authType === "api_key") {
    const apiKey = typeof o.apiKey === "string" ? o.apiKey.trim() : "";
    if (!apiKey || apiKey.length > 4096 || /[\r\n]/.test(apiKey)) throw bad("invalid_credentials");
    return { apiKey };
  }
  if (authType === "oauth2_client_credentials") {
    const clientSecret = typeof o.clientSecret === "string" ? o.clientSecret.trim() : "";
    if (!clientSecret || clientSecret.length > 4096 || /[\r\n]/.test(clientSecret))
      throw bad("invalid_credentials");
    return { clientSecret };
  }
  if (authType === "custom_headers") {
    const headers: Record<string, string> = {};
    const h = o.headers;
    if (!h || typeof h !== "object" || Array.isArray(h)) throw bad("invalid_credentials");
    const entries = Object.entries(h as Record<string, unknown>);
    if (!entries.length || entries.length > 10) throw bad("invalid_credentials");
    for (const [k, v] of entries) {
      if (
        !/^[A-Za-z0-9-]{2,64}$/.test(k) ||
        isForbiddenHeaderName(k) ||
        typeof v !== "string" ||
        v.length > 2048 ||
        /[\r\n]/.test(v)
      )
        throw bad("invalid_credentials");
      headers[k] = v;
    }
    return { headers };
  }
  return null;
}

function parseAuthMeta(authType: McpAuthType, raw: unknown, prev?: McpAuthMeta): McpAuthMeta {
  const o =
    raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const meta: McpAuthMeta = { ...(prev?.secretHint ? { secretHint: prev.secretHint } : {}) };
  if (authType === "api_key") {
    const hn =
      typeof o.headerName === "string" ? o.headerName.trim() : (prev?.headerName ?? "X-API-Key");
    if (!/^[A-Za-z0-9-]{2,64}$/.test(hn) || isForbiddenHeaderName(hn))
      throw bad("invalid_header_name");
    meta.headerName = hn;
  } else if (authType === "oauth2_client_credentials") {
    const tokenUrl = typeof o.tokenUrl === "string" ? o.tokenUrl.trim() : (prev?.tokenUrl ?? "");
    const clientId = typeof o.clientId === "string" ? o.clientId.trim() : (prev?.clientId ?? "");
    const scope = typeof o.scope === "string" ? o.scope.trim() : (prev?.scope ?? "");
    if (!tokenUrl || !clientId) throw bad("invalid_oauth_config");
    meta.tokenUrl = tokenUrl;
    meta.clientId = clientId.slice(0, 200);
    if (scope) meta.scope = scope.slice(0, 200);
  }
  return meta;
}

function parseToolPolicies(raw: unknown): Record<string, McpToolPolicy> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw bad("invalid_tool_policies");
  const out: Record<string, McpToolPolicy> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k || k.length > 128) throw bad("invalid_tool_policies");
    if (typeof v !== "string" || !(MCP_TOOL_POLICIES as readonly string[]).includes(v))
      throw bad("invalid_tool_policies");
    out[k] = v as McpToolPolicy;
  }
  return out;
}

/** Shared helper for My Agent to list connections the caller can query live. */
export async function authorizedMcpConnections(c: C): Promise<McpConnectionRecord[]> {
  const s = sess(c);
  if (!s.switches.mcp_external) return [];
  const tenant = tenantStub(c.env, s.tenantId);
  const all = await tenant.mcpList();
  const humanIds = await humanIdsOf(c.env, s);
  const admitted = new Set(admittedBrainParams(c).map((p) => p.param));
  const out: McpConnectionRecord[] = [];
  for (const conn of all) {
    if (!conn.enabled) continue;
    if (await canUseConnection(c, conn, humanIds, admitted)) out.push(conn);
  }
  return out;
}

export interface LiveMcpCitation {
  connectionId: string;
  connectionName: string;
  tool: string;
  excerpt: string;
  latencyMs: number;
}

/**
 * Opt-in live external MCP federation for Ask (`includeMcp: true`).
 * Fail-closed privacy & scope checks:
 * - Refuses to send queries containing R-110 PII or personal segments to external MCP servers.
 * - Filters candidate connections to the requested Ask target scope and excludes NDA/no-AI accounts.
 * - Invokes ONLY explicitly read-safe tools (never arbitrary write/mutate tools).
 * - Requires an audit receipt before outbound calls and scrubs returned excerpts.
 */
export async function liveMcpQueryForAsk(
  c: C,
  deps: AppDeps,
  query: string,
  targetParams?: readonly string[],
): Promise<LiveMcpCitation[]> {
  const s = sess(c);
  if (!s.switches.mcp_external) return [];
  // Never send queries containing PII, HR/health/family flags, or personal wording to external MCPs.
  if (detectSensitivity({ body: query }).length > 0) return [];
  if (excludePersonalSegments(query).excluded.length > 0) return [];

  const conns = await authorizedMcpConnections(c);
  const scopeSet = targetParams?.length ? new Set(targetParams) : null;
  const candidates: { conn: McpConnectionRecord; tool: McpToolDef; argKey: string | null }[] = [];

  for (const conn of conns) {
    if (conn.lastStatus === "error") continue;
    if (connectionForbidsAi(c, conn)) continue;
    // Respect Ask scope when narrowed to specific brain(s).
    if (
      scopeSet &&
      conn.targetBrains.length > 0 &&
      !conn.targetBrains.some((b) => scopeSet.has(b))
    ) {
      continue;
    }
    const readSafe = conn.discoveredTools.filter((t) => {
      if (effectiveToolPolicy(conn, t.name) === "deny") return false;
      if (t.annotations?.destructiveHint === true || isDestructiveToolName(t.name)) return false;
      return t.annotations?.readOnlyHint === true || isReadSafeToolName(t.name);
    });
    if (!readSafe.length) continue;
    const pick =
      readSafe.find((t) => /^(search|query|find|lookup)/i.test(t.name)) ??
      readSafe.find((t) => /^(list|get|fetch|read)/i.test(t.name)) ??
      readSafe[0];
    if (!pick) continue;
    let argKey: string | null = null;
    if (pick.inputSchemaJson) {
      try {
        const schema = JSON.parse(pick.inputSchemaJson) as {
          properties?: Record<string, unknown>;
        };
        const keys = Object.keys(schema.properties ?? {});
        argKey =
          keys.find((k) => /^(q|query|search|term|keyword|text|filter)$/i.test(k)) ??
          keys[0] ??
          null;
      } catch {
        argKey = null;
      }
    }
    candidates.push({ conn, tool: pick, argKey });
    if (candidates.length >= 2) break;
  }

  if (!candidates.length) return [];
  if (
    !(await audit(c, {
      action: "mcp.ext.ask_federate",
      nodeId: candidates[0]?.conn.id ?? null,
      scopeId: targetParams?.[0] ?? null,
      revision: null,
      reason: `targets=${candidates.map((x) => x.conn.id).join(",")}`,
    }))
  ) {
    return [];
  }

  const tenant = tenantStub(c.env, s.tenantId);
  const allowLoopback = c.env.ENVIRONMENT === "dev";

  const settled = await Promise.all(
    candidates.map(async ({ conn, tool, argKey }): Promise<LiveMcpCitation | null> => {
      try {
        const secret =
          conn.authType === "none" ? null : await decryptSecret(c.env, s.tenantId, conn.secretEnc);
        const client = new McpClient({
          tenantId: s.tenantId,
          connectionId: conn.id,
          url: conn.url,
          authType: conn.authType,
          authMeta: conn.authMeta,
          secret,
          allowLoopback,
          ...(deps.fetch ? { fetch: deps.fetch } : {}),
        });
        const args = argKey ? { [argKey]: query.slice(0, 160) } : {};
        const res = await client.callTool(tool.name, args);
        await tenant.mcpLogCall({
          connectionId: conn.id,
          principalId: s.principal.id,
          action: "ask_federate",
          toolOrUri: tool.name,
          status: res.ok ? "ok" : "error",
          latencyMs: res.latencyMs,
          itemsStored: 0,
          at: s.ctx.now,
        });
        if (!res.ok || res.isError || !res.text.trim()) return null;
        const cleaned = maskContacts(excludePersonalSegments(res.text).kept)
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 420);
        if (!cleaned) return null;
        return {
          connectionId: conn.id,
          connectionName: conn.name,
          tool: tool.name,
          excerpt: cleaned,
          latencyMs: res.latencyMs,
        };
      } catch {
        return null;
      }
    }),
  );

  return settled.filter((x): x is LiveMcpCitation => x !== null);
}

export function mcpHubRoutes(deps: AppDeps): Hono<AppEnv> {
  const r = new Hono<AppEnv>();

  const allowLoopback = (c: C) => c.env.ENVIRONMENT === "dev";

  const requireSwitch = (c: C): Response | null =>
    sess(c).switches.mcp_external ? null : c.json(switchedOff("mcp_external"), 503);

  const clientFor = async (c: C, conn: McpConnectionRecord): Promise<McpClient> => {
    const s = sess(c);
    const secret =
      conn.authType === "none" ? null : await decryptSecret(c.env, s.tenantId, conn.secretEnc);
    return new McpClient({
      tenantId: s.tenantId,
      connectionId: conn.id,
      url: conn.url,
      authType: conn.authType,
      authMeta: conn.authMeta,
      secret,
      allowLoopback: allowLoopback(c),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    });
  };

  const loadAuthorized = async (
    c: C,
    id: string,
    mode: "use" | "manage",
  ): Promise<{ conn: McpConnectionRecord; humanIds: string[]; canManage: boolean }> => {
    if (!CONN_ID.test(id)) throw notFound();
    const s = sess(c);
    const conn = await tenantStub(c.env, s.tenantId).mcpGet(id);
    if (!conn) throw notFound();
    const humanIds = await humanIdsOf(c.env, s);
    const admitted = new Set(admittedBrainParams(c).map((p) => p.param));
    const canUse = await canUseConnection(c, conn, humanIds, admitted);
    const canManage = await canManageConnection(c, conn, humanIds);
    if (mode === "use" && !canUse) throw notFound();
    if (mode === "manage" && !canManage) {
      if (!canUse) throw notFound();
      throw bad("forbidden_manage", 403 as never);
    }
    return { conn, humanIds, canManage };
  };

  // ---- list connections ----

  r.get("/mcp-hub/connections", async (c) => {
    const s = sess(c);
    const all = await tenantStub(c.env, s.tenantId).mcpList();
    const humanIds = await humanIdsOf(c.env, s);
    const admitted = new Set(admittedBrainParams(c).map((p) => p.param));
    const visible: McpConnectionView[] = [];
    for (const conn of all) {
      const ok = await canUseConnection(c, conn, humanIds, admitted);
      if (!ok) continue;
      const mgr = await canManageConnection(c, conn, humanIds);
      visible.push(presentConnection(conn, mgr));
    }
    c.header("Cache-Control", "no-store");
    return c.json({
      enabled: s.switches.mcp_external,
      connections: visible,
    });
  });

  // ---- register connection ----

  r.post("/mcp-hub/connections", async (c) => {
    const off = requireSwitch(c);
    if (off) return off;
    const s = sess(c);
    const body = await readObject(c);

    const name = cleanText(text(body.name, 1, 80, "invalid_name"), 80);
    const description =
      typeof body.description === "string" ? cleanText(body.description, 240) : "";
    const urlRaw = text(body.url, 8, 512, "invalid_url");
    const checkedUrl = validateMcpUrl(urlRaw, allowLoopback(c));
    if (!checkedUrl.ok) return c.json({ error: "invalid_url", reason: checkedUrl.reason }, 400);

    const scopeRaw = body.scope ?? "personal";
    if (typeof scopeRaw !== "string" || !(MCP_SCOPES as readonly string[]).includes(scopeRaw))
      throw bad("invalid_scope");
    const scope = scopeRaw as McpScope;

    const targetBrains =
      scope === "personal"
        ? ["me"]
        : Array.isArray(body.targetBrains)
          ? [
              ...new Set(
                body.targetBrains.filter(
                  (x): x is string => typeof x === "string" && BRAIN_ID.test(x),
                ),
              ),
            ].slice(0, 20)
          : [];
    const allowedRoles = Array.isArray(body.allowedRoles)
      ? [
          ...new Set(
            body.allowedRoles.filter((x): x is string => typeof x === "string" && ROLE_ID.test(x)),
          ),
        ].slice(0, 20)
      : ["*"];
    if (!allowedRoles.length) allowedRoles.push("*");

    // Enforce rights for scope creation:
    // - personal: any signed-in user (always pinned to ["me"])
    // - brain: must manage every target brain (Platform Admin may manage non-NDA brains,
    //          but EVEN Platform Admin must hold a named NDA grant to attach an NDA account).
    // - tenant: Platform Admin only (and must hold a named NDA grant for any NDA targetBrain).
    const humanIds = await humanIdsOf(c.env, s);
    const admin = isAdmin(viewOf(s));
    if (scope === "tenant" && !admin) {
      return forbidden(c, "Tenant-wide MCP connectors require Platform Admin");
    }
    if (scope === "brain") {
      if (!targetBrains.length) throw bad("target_brains_required");
      const opened = await Promise.all(targetBrains.map((id) => brainOf(c, id, humanIds)));
      if (!admin && opened.some((b) => !b?.can.manage)) {
        return forbidden(c, "You must manage every target brain for a shared brain connector");
      }
      if (targetBrains.some((id, idx) => isNdaBrain(c, id) && !opened[idx]?.can.manage)) {
        return forbidden(
          c,
          "Attaching an MCP connector to an NDA account requires a named NDA grant and manage rights",
        );
      }
    } else if (scope === "tenant" && targetBrains.some((id) => isNdaBrain(c, id))) {
      const opened = await Promise.all(
        targetBrains.filter((id) => isNdaBrain(c, id)).map((id) => brainOf(c, id, humanIds)),
      );
      if (opened.some((b) => !b?.can.manage)) {
        return forbidden(
          c,
          "Attaching a connector to an NDA account requires a named NDA grant and manage rights",
        );
      }
    }

    const authTypeRaw = body.authType ?? "none";
    if (
      typeof authTypeRaw !== "string" ||
      !(MCP_AUTH_TYPES as readonly string[]).includes(authTypeRaw)
    )
      throw bad("invalid_auth_type");
    const authType = authTypeRaw as McpAuthType;
    const authMeta = parseAuthMeta(authType, body.authMeta);
    if (authType === "oauth2_client_credentials" && authMeta.tokenUrl) {
      const checkTok = validateMcpUrl(authMeta.tokenUrl, allowLoopback(c));
      if (!checkTok.ok) return c.json({ error: "invalid_token_url", reason: checkTok.reason }, 400);
      authMeta.tokenUrl = checkTok.url;
    }

    const secretPayload = parseSecretInput(authType, body.credentials);
    let secretEnc: string | null = null;
    if (authType !== "none") {
      if (!secretPayload) throw bad("credentials_required");
      secretEnc = await encryptSecret(c.env, s.tenantId, secretPayload);
      if (!secretEnc) return c.json({ error: "encryption_not_configured" }, 503);
      authMeta.secretHint = secretHintOf(secretPayload);
    }

    const toolPolicies = parseToolPolicies(body.toolPolicies);
    const autoStripPersonal = body.autoStripPersonal !== false;
    const now = s.ctx.now;
    const id = `mcp_${hex6()}`;

    if (
      !(await audit(c, {
        action: "mcp.ext.create",
        nodeId: id,
        scopeId: scope === "brain" ? (targetBrains[0] ?? null) : null,
        revision: 1,
        reason: `scope=${scope} auth=${authType}`,
      }))
    )
      return c.json({ error: "audit_unavailable" }, 503);

    const record: McpConnectionRecord = {
      id,
      name,
      description,
      url: checkedUrl.url,
      scope,
      ownerId: s.principal.id,
      targetBrains,
      allowedRoles,
      authType,
      authMeta,
      secretEnc,
      toolPolicies,
      autoStripPersonal,
      enabled: true,
      protocolVersion: null,
      serverInfo: null,
      discoveredTools: [],
      discoveredResources: [],
      lastSyncAt: null,
      lastStatus: "idle",
      lastLatencyMs: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };

    const created = await tenantStub(c.env, s.tenantId).mcpCreate(record);
    if (!created.ok) return c.json({ error: "too_many_connections" }, 409);
    return c.json({ ok: true, connection: presentConnection(record, true) }, 201);
  });

  // ---- update connection ----

  r.put("/mcp-hub/connections/:id", async (c) => {
    const off = requireSwitch(c);
    if (off) return off;
    const s = sess(c);
    const { conn, humanIds } = await loadAuthorized(c, c.req.param("id"), "manage").catch((e) => {
      if (e?.message === "forbidden_manage")
        return { conn: null as unknown as McpConnectionRecord, humanIds: [] as string[] };
      throw e;
    });
    if (!conn) return forbidden(c, "You cannot modify this MCP connection");

    const body = await readObject(c);
    const next: McpConnectionRecord = { ...conn, updatedAt: s.ctx.now };
    let urlChanged = false;
    if (body.name !== undefined) next.name = cleanText(text(body.name, 1, 80, "invalid_name"), 80);
    if (body.description !== undefined && typeof body.description === "string")
      next.description = cleanText(body.description, 240);
    if (body.url !== undefined) {
      const checked = validateMcpUrl(text(body.url, 8, 512, "invalid_url"), allowLoopback(c));
      if (!checked.ok) return c.json({ error: "invalid_url", reason: checked.reason }, 400);
      if (checked.url !== conn.url) urlChanged = true;
      next.url = checked.url;
    }
    if (body.targetBrains !== undefined && Array.isArray(body.targetBrains)) {
      const nextTargets = [
        ...new Set(
          body.targetBrains.filter((x): x is string => typeof x === "string" && BRAIN_ID.test(x)),
        ),
      ].slice(0, 20);
      if (conn.scope === "personal") {
        next.targetBrains = ["me"];
      } else {
        if (conn.scope === "brain" && !nextTargets.length) throw bad("target_brains_required");
        const admin = isAdmin(viewOf(s));
        const opened = await Promise.all(nextTargets.map((id) => brainOf(c, id, humanIds)));
        if (!admin && opened.some((b) => !b?.can.manage)) {
          return forbidden(c, "You must manage every target brain assigned to this MCP connector");
        }
        if (nextTargets.some((id, idx) => isNdaBrain(c, id) && !opened[idx]?.can.manage)) {
          return forbidden(
            c,
            "Assigning an NDA account to an MCP connector requires a named NDA grant and manage rights",
          );
        }
        next.targetBrains = nextTargets;
      }
    }
    if (body.allowedRoles !== undefined && Array.isArray(body.allowedRoles)) {
      const roles = [
        ...new Set(
          body.allowedRoles.filter((x): x is string => typeof x === "string" && ROLE_ID.test(x)),
        ),
      ].slice(0, 20);
      next.allowedRoles = roles.length ? roles : ["*"];
    }
    if (body.toolPolicies !== undefined) {
      next.toolPolicies = { ...next.toolPolicies, ...parseToolPolicies(body.toolPolicies) };
    }
    if (typeof body.autoStripPersonal === "boolean")
      next.autoStripPersonal = body.autoStripPersonal;
    if (typeof body.enabled === "boolean") next.enabled = body.enabled;

    let authTypeChanged = false;
    if (body.authType !== undefined) {
      if (
        typeof body.authType !== "string" ||
        !(MCP_AUTH_TYPES as readonly string[]).includes(body.authType)
      )
        throw bad("invalid_auth_type");
      if (body.authType !== conn.authType) authTypeChanged = true;
      next.authType = body.authType as McpAuthType;
      if (next.authType === "none") {
        next.secretEnc = null;
        next.authMeta = {};
      }
    }
    let tokenUrlChanged = false;
    if (body.authMeta !== undefined) {
      next.authMeta = parseAuthMeta(next.authType, body.authMeta, next.authMeta);
      if (next.authType === "oauth2_client_credentials" && next.authMeta.tokenUrl) {
        const checkTok = validateMcpUrl(next.authMeta.tokenUrl, allowLoopback(c));
        if (!checkTok.ok)
          return c.json({ error: "invalid_token_url", reason: checkTok.reason }, 400);
        next.authMeta.tokenUrl = checkTok.url;
        if (next.authMeta.tokenUrl !== conn.authMeta.tokenUrl) tokenUrlChanged = true;
      }
    }
    // Switching to a different non-none authType requires supplying matching fresh credentials.
    if (authTypeChanged && next.authType !== "none" && body.credentials === undefined) {
      return c.json(
        {
          error: "credentials_required_on_auth_change",
          reason: "Supply matching credentials when switching connector authentication type",
        },
        400,
      );
    }
    // Anti-exfiltration guard: changing the server URL or OAuth tokenUrl on a credentialed
    // connector requires re-supplying credentials so stored secrets can never be redirected.
    if (
      (urlChanged || tokenUrlChanged) &&
      conn.secretEnc !== null &&
      next.authType !== "none" &&
      body.credentials === undefined
    ) {
      return c.json(
        {
          error: "credentials_required_on_url_change",
          reason: "Re-enter credentials when changing an external MCP server or OAuth token URL",
        },
        400,
      );
    }
    if (body.credentials !== undefined && next.authType !== "none") {
      const secretPayload = parseSecretInput(next.authType, body.credentials);
      if (!secretPayload) throw bad("invalid_credentials");
      const enc = await encryptSecret(c.env, s.tenantId, secretPayload);
      if (!enc) return c.json({ error: "encryption_not_configured" }, 503);
      next.secretEnc = enc;
      next.authMeta = { ...next.authMeta, secretHint: secretHintOf(secretPayload) };
    }

    if (
      !(await audit(c, {
        action: "mcp.ext.update",
        nodeId: conn.id,
        scopeId: next.targetBrains[0] ?? null,
        revision: null,
        reason: `enabled=${next.enabled}`,
      }))
    )
      return c.json({ error: "audit_unavailable" }, 503);

    await tenantStub(c.env, s.tenantId).mcpUpdate(next);
    return c.json({ ok: true, connection: presentConnection(next, true) });
  });

  // ---- delete connection (with optional purge of sourced items) ----

  r.delete("/mcp-hub/connections/:id", async (c) => {
    const s = sess(c);
    const { conn } = await loadAuthorized(c, c.req.param("id"), "manage").catch((e) => {
      if (e?.message === "forbidden_manage")
        return { conn: null as unknown as McpConnectionRecord };
      throw e;
    });
    if (!conn) return forbidden(c, "You cannot remove this MCP connection");

    if (
      !(await audit(c, {
        action: "mcp.ext.delete",
        nodeId: conn.id,
        scopeId: conn.targetBrains[0] ?? null,
        revision: null,
      }))
    )
      return c.json({ error: "audit_unavailable" }, 503);

    let purged = 0;
    if (c.req.query("purge") === "1") {
      const scopes = conn.scope === "personal" ? [`personal:${conn.ownerId}`] : conn.targetBrains;
      for (const sc of scopes) {
        const wsScope = sc === "me" ? `personal:${s.principal.id}` : sc === "core" ? "global" : sc;
        const removed = await workspaceStub(c.env, s.tenantId, wsScope)
          .sourcePurge(`mcp:${conn.id}`)
          .catch(() => 0);
        purged += removed;
      }
    }

    await tenantStub(c.env, s.tenantId).mcpRemove(conn.id);
    return c.json({ ok: true, purged });
  });

  // ---- live handshake & discovery (initialize + tools/list + resources/list) ----

  r.post("/mcp-hub/connections/:id/discover", async (c) => {
    const off = requireSwitch(c);
    if (off) return off;
    const s = sess(c);
    const { conn, canManage } = await loadAuthorized(c, c.req.param("id"), "use");
    if (!conn.enabled) return c.json({ error: "connection_disabled" }, 409);

    const tenant = tenantStub(c.env, s.tenantId);
    const lim = await tenant.hit(`mcp_ext:${s.principal.id}`, s.ctx.now, RATE_CALLS_PER_MIN);
    if (lim.limited) {
      c.header("Retry-After", String(lim.retryAfter));
      return c.json({ error: "rate_limited" }, 429);
    }

    if (
      !(await audit(c, {
        action: "mcp.ext.discover",
        nodeId: conn.id,
        scopeId: conn.targetBrains[0] ?? null,
        revision: null,
        reason: "discover",
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }

    const client = await clientFor(c, conn);
    const res = await client.discover();
    const now = s.ctx.now;

    if (!res.ok) {
      const failed: McpConnectionRecord = {
        ...conn,
        lastStatus: "error",
        lastLatencyMs: res.latencyMs,
        lastError: res.error,
        updatedAt: now,
      };
      await tenant.mcpUpdate(failed);
      await tenant.mcpLogCall({
        connectionId: conn.id,
        principalId: s.principal.id,
        action: "discover",
        toolOrUri: "initialize",
        status: "error",
        latencyMs: res.latencyMs,
        itemsStored: 0,
        at: now,
      });
      return c.json(
        {
          ok: false,
          error: "mcp_discover_failed",
          reason: res.error,
          latencyMs: res.latencyMs,
          connection: presentConnection(failed, canManage),
        },
        502,
      );
    }

    // Preserve any existing explicit per-tool policies, assign safe defaults for newly discovered tools.
    const nextPolicies: Record<string, McpToolPolicy> = { ...conn.toolPolicies };
    for (const t of res.tools) {
      if (!nextPolicies[t.name]) nextPolicies[t.name] = defaultToolPolicy(t);
    }

    const updated: McpConnectionRecord = {
      ...conn,
      protocolVersion: res.protocolVersion,
      serverInfo: res.serverInfo,
      discoveredTools: res.tools,
      discoveredResources: res.resources,
      toolPolicies: nextPolicies,
      lastSyncAt: now,
      lastStatus: "ok",
      lastLatencyMs: res.latencyMs,
      lastError: null,
      updatedAt: now,
    };

    await tenant.mcpUpdate(updated);
    await tenant.mcpLogCall({
      connectionId: conn.id,
      principalId: s.principal.id,
      action: "discover",
      toolOrUri: `${res.tools.length} tools / ${res.resources.length} resources`,
      status: "ok",
      latencyMs: res.latencyMs,
      itemsStored: 0,
      at: now,
    });

    return c.json({
      ok: true,
      latencyMs: res.latencyMs,
      connection: presentConnection(updated, canManage),
    });
  });

  // ---- live tool invocation / resource read (with sensitivity preview, nothing stored yet) ----

  r.post("/mcp-hub/connections/:id/invoke", async (c) => {
    const off = requireSwitch(c);
    if (off) return off;
    const s = sess(c);
    const { conn } = await loadAuthorized(c, c.req.param("id"), "use");
    if (!conn.enabled) return c.json({ error: "connection_disabled" }, 409);

    // When called via an external AI agent (inbound MCP), block connectors targeting NDA / no-AI accounts.
    if (s.internal && connectionForbidsAi(c, conn)) {
      return forbidden(
        c,
        "External AI agents cannot query MCP connectors attached to NDA or no-AI accounts",
      );
    }

    const tenant = tenantStub(c.env, s.tenantId);
    const lim = await tenant.hit(`mcp_ext:${s.principal.id}`, s.ctx.now, RATE_CALLS_PER_MIN);
    if (lim.limited) {
      c.header("Retry-After", String(lim.retryAfter));
      return c.json({ error: "rate_limited" }, 429);
    }

    const body = await readObject(c);
    const kind = body.kind === "resource" ? "resource" : "tool";
    const now = s.ctx.now;

    let label = "";
    let toolArgs: Record<string, unknown> = {};

    if (kind === "tool") {
      const toolName = text(body.tool, 1, 128, "invalid_tool");
      const policy = effectiveToolPolicy(conn, toolName);
      // Read-only agent/token calls (without `secondary.mcp` write scope) may invoke ONLY read-safe tools.
      const readOnlyAgentCall = Boolean(s.internal && !s.internal.scope.includes("secondary.mcp"));
      const deniedByReadOnly = readOnlyAgentCall && !isToolReadSafeForAgent(conn, toolName);
      if (policy === "deny" || deniedByReadOnly) {
        await tenant.mcpLogCall({
          connectionId: conn.id,
          principalId: s.principal.id,
          action: "invoke",
          toolOrUri: toolName,
          status: "denied",
          latencyMs: 0,
          itemsStored: 0,
          at: now,
        });
        return forbidden(
          c,
          deniedByReadOnly
            ? `Tool "${toolName}" is not read-safe for read-only MCP/CLI queries`
            : `Tool "${toolName}" is denied by this connection's policy`,
        );
      }
      toolArgs =
        body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments)
          ? (body.arguments as Record<string, unknown>)
          : {};
      label = toolName;
    } else {
      label = text(body.uri, 1, 512, "invalid_uri");
      if (effectiveResourcePolicy(conn, label) === "deny") {
        await tenant.mcpLogCall({
          connectionId: conn.id,
          principalId: s.principal.id,
          action: "invoke",
          toolOrUri: label,
          status: "denied",
          latencyMs: 0,
          itemsStored: 0,
          at: now,
        });
        return forbidden(c, `Resource "${label}" is denied by this connection's policy`);
      }
    }

    if (
      !(await audit(c, {
        action: "mcp.ext.call",
        nodeId: conn.id,
        scopeId: conn.targetBrains[0] ?? null,
        revision: null,
        reason: `kind=${kind} target=${label.slice(0, 60)}`,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }

    const client = await clientFor(c, conn);
    const res =
      kind === "tool" ? await client.callTool(label, toolArgs) : await client.readResource(label);

    if (!res.ok) {
      await tenant.mcpLogCall({
        connectionId: conn.id,
        principalId: s.principal.id,
        action: "invoke",
        toolOrUri: label,
        status: "error",
        latencyMs: res.latencyMs,
        itemsStored: 0,
        at: now,
      });
      return c.json(
        { ok: false, error: "mcp_call_failed", reason: res.error, latencyMs: res.latencyMs },
        502,
      );
    }

    const flags = detectSensitivity({ title: label, body: res.text });

    await tenant.mcpLogCall({
      connectionId: conn.id,
      principalId: s.principal.id,
      action: "invoke",
      toolOrUri: label,
      status: "ok",
      latencyMs: res.latencyMs,
      itemsStored: 0,
      at: now,
    });

    // When returning to an external AI agent over inbound MCP, scrub personal wording & contacts (R-110).
    const safeText = s.internal ? maskContacts(excludePersonalSegments(res.text).kept) : res.text;

    return c.json({
      ok: true,
      isError: res.isError,
      text: safeText,
      content: s.internal ? [{ type: "text", text: safeText }] : res.content,
      ...(!s.internal && res.structuredContent ? { structuredContent: res.structuredContent } : {}),
      sensitivity_flags: flags,
      latencyMs: res.latencyMs,
    });
  });

  // ---- fetch (or use validated payload) and store into an authorized brain ----

  r.post("/mcp-hub/connections/:id/store", async (c) => {
    const off = requireSwitch(c);
    if (off) return off;
    const s = sess(c);
    if (!s.switches.contribute) return c.json(switchedOff("contribute"), 503);
    const { conn } = await loadAuthorized(c, c.req.param("id"), "use");
    if (!conn.enabled) return c.json({ error: "connection_disabled" }, 409);

    const body = await readObject(c);
    const targetBrain = text(body.targetBrain, 1, 128, "invalid_target_brain");
    if (!BRAIN_ID.test(targetBrain)) throw bad("invalid_target_brain");

    // Enforce target-brain restriction for any shared (brain or tenant) connector with configured targetBrains.
    if (
      conn.scope !== "personal" &&
      conn.targetBrains.length > 0 &&
      !conn.targetBrains.includes(targetBrain) &&
      targetBrain !== "me"
    ) {
      return forbidden(c, "This MCP connector is restricted to its configured target brains");
    }

    // Re-check caller's contribute rights on the target brain via policy + stored brain role (fail closed).
    const brain = await needBrain(c, targetBrain, "contribute");
    if (brain instanceof Response) return brain;

    const kind = body.kind === "resource" ? "resource" : "tool";
    const toolOrUri =
      kind === "tool"
        ? text(body.tool, 1, 128, "invalid_tool")
        : text(body.uri, 1, 512, "invalid_uri");

    const ingestPolicy =
      kind === "tool"
        ? effectiveToolPolicy(conn, toolOrUri)
        : effectiveResourcePolicy(conn, toolOrUri);
    if (ingestPolicy !== "allow_ingest") {
      return forbidden(
        c,
        `${kind === "tool" ? "Tool" : "Resource"} "${toolOrUri}" is not permitted to store into brains (policy: ${ingestPolicy})`,
      );
    }

    const title = text(body.title, 1, 120, "invalid_title");
    const pageType = typeof body.pageType === "string" ? body.pageType : "topic";
    const acknowledged = Array.isArray(body.acknowledged_flags)
      ? body.acknowledged_flags.filter((x): x is string => typeof x === "string")
      : [];

    const tenant = tenantStub(c.env, s.tenantId);
    const lim = await tenant.hit(`mcp_ext:${s.principal.id}`, s.ctx.now, RATE_CALLS_PER_MIN);
    if (lim.limited) {
      c.header("Retry-After", String(lim.retryAfter));
      return c.json({ error: "rate_limited" }, 429);
    }

    const now = s.ctx.now;
    let rawText = typeof body.content === "string" ? body.content : "";
    let latencyMs = 0;

    // If caller didn't pass already-fetched preview content, fetch live from the MCP server now.
    if (!rawText.trim()) {
      const client = await clientFor(c, conn);
      const res =
        kind === "tool"
          ? await client.callTool(
              toolOrUri,
              body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments)
                ? (body.arguments as Record<string, unknown>)
                : {},
            )
          : await client.readResource(toolOrUri);
      latencyMs = res.latencyMs;
      if (!res.ok) {
        await tenant.mcpLogCall({
          connectionId: conn.id,
          principalId: s.principal.id,
          action: "store",
          toolOrUri,
          status: "error",
          latencyMs,
          itemsStored: 0,
          at: now,
        });
        return c.json({ ok: false, error: "mcp_call_failed", reason: res.error }, 502);
      }
      if (res.isError || !res.text.trim()) {
        return c.json(
          { ok: false, error: "mcp_empty_result", reason: "MCP returned no storable content" },
          422,
        );
      }
      rawText = res.text;
    }

    // Fail closed on audit availability BEFORE writing to the target brain.
    if (
      !(await audit(c, {
        action: "mcp.ext.ingest",
        nodeId: brain.nodeId,
        scopeId: brain.scope,
        revision: null,
        reason: `conn=${conn.id} kind=${kind} target=${toolOrUri.slice(0, 60)}`,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }

    // Evaluate tenant governance rules for mcp_ingest action with real actorType & sensitivity flags.
    const preBody = (
      typeof body.stripPersonal === "boolean"
        ? body.stripPersonal
        : conn.autoStripPersonal
    )
      ? excludePersonalSegments(rawText).kept
      : rawText;
    const hasFlags = detectSensitivity({ title, body: preBody }).length > 0;
    const ruleEval = await tenant.entEvalRule({
      actorType: s.internal ? "agent" : "human",
      actorRoles: s.principal.roleIds,
      action: "mcp_ingest",
      brainId: brain.param,
      brainType: brain.facts.type,
      hasFlags,
    });

    const stored = await storeMcpContent(c, {
      conn,
      brain,
      title,
      pageType,
      rawText,
      toolOrUri,
      acknowledgedFlags: acknowledged,
      ...(typeof body.stripPersonal === "boolean" ? { stripPersonal: body.stripPersonal } : {}),
      ruleEffect: ruleEval,
    });

    if (!stored.ok) {
      await tenant.mcpLogCall({
        connectionId: conn.id,
        principalId: s.principal.id,
        action: "store",
        toolOrUri,
        status: stored.error === "sensitivity_flags_pending" ? "flagged" : "denied",
        latencyMs,
        itemsStored: 0,
        at: now,
      });
      return c.json(
        {
          error: stored.error,
          reason: stored.reason,
          ...(stored.sensitivity_flags ? { sensitivity_flags: stored.sensitivity_flags } : {}),
          ...(stored.pending ? { pending: stored.pending } : {}),
        },
        stored.status,
      );
    }

    await tenant.mcpLogCall({
      connectionId: conn.id,
      principalId: s.principal.id,
      action: "store",
      toolOrUri,
      status: "ok",
      latencyMs,
      itemsStored: 1,
      at: now,
    });

    return c.json(stored, 201);
  });

  // ---- governed pre-store preview (zero writes: shows Markdown, facts, R-110 flags, rule verdict) ----

  r.post("/mcp-hub/connections/:id/preview", async (c) => {
    const off = requireSwitch(c);
    if (off) return off;
    const s = sess(c);
    const { conn } = await loadAuthorized(c, c.req.param("id"), "use");
    if (!conn.enabled) return c.json({ error: "connection_disabled" }, 409);

    const body = await readObject(c);
    const targetBrain = text(body.targetBrain, 1, 128, "invalid_target_brain");
    if (!BRAIN_ID.test(targetBrain)) throw bad("invalid_target_brain");
    if (
      conn.scope !== "personal" &&
      conn.targetBrains.length > 0 &&
      !conn.targetBrains.includes(targetBrain) &&
      targetBrain !== "me"
    ) {
      return forbidden(c, "This MCP connector is restricted to its configured target brains");
    }

    const brain = await needBrain(c, targetBrain, "contribute");
    if (brain instanceof Response) return brain;

    const kind = body.kind === "resource" ? "resource" : "tool";
    const toolOrUri =
      kind === "tool"
        ? text(body.tool, 1, 128, "invalid_tool")
        : text(body.uri, 1, 512, "invalid_uri");
    const previewPolicy =
      kind === "tool"
        ? effectiveToolPolicy(conn, toolOrUri)
        : effectiveResourcePolicy(conn, toolOrUri);
    if (previewPolicy !== "allow_ingest") {
      return forbidden(
        c,
        `${kind === "tool" ? "Tool" : "Resource"} "${toolOrUri}" is not permitted to store into brains (policy: ${previewPolicy})`,
      );
    }

    const title = text(body.title, 1, 120, "invalid_title");
    const pageType = typeof body.pageType === "string" ? body.pageType : "topic";
    const rawText = typeof body.content === "string" ? body.content : "";
    if (!rawText.trim()) throw bad("content_required");

    const acknowledged = Array.isArray(body.acknowledged_flags)
      ? body.acknowledged_flags.filter((x): x is string => typeof x === "string")
      : [];

    const tenant = tenantStub(c.env, s.tenantId);
    const preBody = (
      typeof body.stripPersonal === "boolean"
        ? body.stripPersonal
        : conn.autoStripPersonal
    )
      ? excludePersonalSegments(rawText).kept
      : rawText;
    const hasFlags = detectSensitivity({ title, body: preBody }).length > 0;
    const ruleEval = await tenant.entEvalRule({
      actorType: s.internal ? "agent" : "human",
      actorRoles: s.principal.roleIds,
      action: "mcp_ingest",
      brainId: brain.param,
      brainType: brain.facts.type,
      hasFlags,
    });

    const preview = await previewMcpContent(c, {
      conn,
      brain,
      title,
      pageType,
      rawText,
      toolOrUri,
      acknowledgedFlags: acknowledged,
      ...(typeof body.stripPersonal === "boolean" ? { stripPersonal: body.stripPersonal } : {}),
      ruleEffect: ruleEval,
    });
    if (!preview.ok) {
      return c.json({ error: preview.error, reason: preview.reason }, preview.status);
    }
    return c.json(preview);
  });

  // ---- sync recipes (manual + scheduled hourly/daily/weekly) ----

  r.get("/mcp-hub/recipes", async (c) => {
    const s = sess(c);
    const tenant = tenantStub(c.env, s.tenantId);
    const [all, allRecipes, humanIds] = await Promise.all([
      tenant.mcpList(),
      tenant.mcpListRecipes(),
      humanIdsOf(c.env, s),
    ]);
    const admitted = new Set(admittedBrainParams(c).map((p) => p.param));
    const allowedIds = new Set<string>();
    for (const conn of all) {
      if (await canUseConnection(c, conn, humanIds, admitted)) allowedIds.add(conn.id);
    }
    const recipes = filterVisibleRecipes(
      allRecipes,
      allowedIds,
      humanIds,
      s.principal.id,
      admitted,
    );
    return c.json({ recipes });
  });

  r.post("/mcp-hub/connections/:id/recipes", async (c) => {
    const off = requireSwitch(c);
    if (off) return off;
    const s = sess(c);
    const { conn } = await loadAuthorized(c, c.req.param("id"), "use");
    const body = await readObject(c);
    const name = cleanText(text(body.name, 1, 80, "invalid_name"), 80);
    const kind = body.kind === "resource" ? "resource" : "tool";
    const toolName = kind === "tool" ? text(body.toolName, 1, 128, "invalid_tool") : null;
    const resourceUri = kind === "resource" ? text(body.resourceUri, 1, 512, "invalid_uri") : null;
    const targetBrain = text(body.targetBrain, 1, 128, "invalid_target_brain");
    if (!BRAIN_ID.test(targetBrain)) throw bad("invalid_target_brain");

    // Enforce connector target-brain boundary on recipes too (brain & tenant connectors).
    if (
      conn.scope !== "personal" &&
      conn.targetBrains.length > 0 &&
      !conn.targetBrains.includes(targetBrain) &&
      targetBrain !== "me"
    ) {
      return forbidden(c, "This MCP connector is restricted to its configured target brains");
    }
    if (kind === "tool" && toolName) {
      const policy = effectiveToolPolicy(conn, toolName);
      if (policy !== "allow_ingest") {
        return forbidden(
          c,
          `Tool "${toolName}" is not permitted to store into brains (policy: ${policy})`,
        );
      }
    } else if (kind === "resource" && resourceUri) {
      const policy = effectiveResourcePolicy(conn, resourceUri);
      if (policy !== "allow_ingest") {
        return forbidden(
          c,
          `Resource "${resourceUri}" is not permitted to store into brains (policy: ${policy})`,
        );
      }
    }

    const brain = await needBrain(c, targetBrain, "contribute");
    if (brain instanceof Response) return brain;

    const rawSched = typeof body.scheduleInterval === "string" ? body.scheduleInterval : "manual";
    if (!(MCP_SCHEDULE_INTERVALS as readonly string[]).includes(rawSched)) {
      throw bad("invalid_schedule_interval");
    }
    const scheduleInterval = rawSched as McpScheduleInterval;
    const now = s.ctx.now;
    const nextRunAt =
      typeof body.nextRunAt === "number" && Number.isFinite(body.nextRunAt)
        ? body.nextRunAt
        : computeNextRun(scheduleInterval, now);

    const recipeId = `rcp_${hex6()}`;
    if (
      !(await audit(c, {
        action: "mcp.ext.recipe_create",
        nodeId: recipeId,
        scopeId: brain.scope,
        revision: 1,
        reason: `conn=${conn.id} sched=${scheduleInterval}`,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }

    const recipe: McpSyncRecipe = {
      id: recipeId,
      connectionId: conn.id,
      name,
      kind,
      toolName,
      argumentsJson:
        body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments)
          ? JSON.stringify(body.arguments)
          : "{}",
      resourceUri,
      targetBrain,
      pageType: typeof body.pageType === "string" ? body.pageType.slice(0, 40) : "topic",
      titleTemplate:
        typeof body.titleTemplate === "string" && body.titleTemplate.trim()
          ? cleanText(body.titleTemplate, 120)
          : name,
      scheduleInterval,
      nextRunAt,
      runCount: 0,
      createdBy: s.principal.id,
      lastRunAt: null,
      lastStatus: "idle",
      lastItemsCount: 0,
      lastError: null,
      createdAt: now,
    };
    const saved = await tenantStub(c.env, s.tenantId).mcpSaveRecipe(recipe);
    if (!saved.ok) return c.json({ error: "too_many_recipes" }, 409);
    return c.json({ ok: true, recipe }, 201);
  });

  r.delete("/mcp-hub/recipes/:rid", async (c) => {
    const rid = c.req.param("rid");
    if (!RECIPE_ID.test(rid)) throw notFound();
    const s = sess(c);
    const tenant = tenantStub(c.env, s.tenantId);
    const rec = await tenant.mcpGetRecipe(rid);
    if (!rec) throw notFound();
    const { humanIds, canManage } = await loadAuthorized(c, rec.connectionId, "use");
    const isCreator = humanIds.includes(rec.createdBy) || rec.createdBy === s.principal.id;
    // Personal recipes belong strictly to their creator; shared recipes require creator or connector manager.
    if (rec.targetBrain === "me" && !isCreator) throw notFound();
    if (!isCreator && !canManage) {
      return forbidden(c, "Only the recipe creator or connector manager can delete this recipe");
    }
    if (
      !(await audit(c, {
        action: "mcp.ext.recipe_delete",
        nodeId: rid,
        scopeId: rec.targetBrain === "me" ? null : rec.targetBrain,
        revision: null,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }
    await tenant.mcpDeleteRecipe(rid);
    return c.json({ ok: true });
  });

  const executeRecipe = async (
    c: C,
    rec: McpSyncRecipe,
    conn: McpConnectionRecord,
  ): Promise<
    | { ok: true; stored: Extract<Awaited<ReturnType<typeof storeMcpContent>>, { ok: true }> }
    | { ok: false; status: number; error: string; reason: string; sensitivity_flags?: unknown }
  > => {
    const s = sess(c);
    const tenant = tenantStub(c.env, s.tenantId);
    const now = s.ctx.now;

    if (!conn.enabled) {
      return {
        ok: false,
        status: 409,
        error: "connection_disabled",
        reason: "Connector is disabled",
      };
    }
    if (
      conn.scope !== "personal" &&
      conn.targetBrains.length > 0 &&
      !conn.targetBrains.includes(rec.targetBrain) &&
      rec.targetBrain !== "me"
    ) {
      return {
        ok: false,
        status: 403,
        error: "forbidden_target",
        reason: "Recipe target brain is outside this connector's configured target brains",
      };
    }
    const brain = await needBrain(c, rec.targetBrain, "contribute");
    if (brain instanceof Response) {
      return {
        ok: false,
        status: brain.status,
        error: "forbidden_target",
        reason: "No contribute access to target brain",
      };
    }
    if (rec.kind === "tool" && rec.toolName) {
      const policy = effectiveToolPolicy(conn, rec.toolName);
      if (policy !== "allow_ingest") {
        return {
          ok: false,
          status: 403,
          error: "tool_policy_denied",
          reason: `Tool "${rec.toolName}" is not allowed to ingest`,
        };
      }
    } else if (rec.kind === "resource") {
      const policy = effectiveResourcePolicy(conn, rec.resourceUri ?? "");
      if (policy !== "allow_ingest") {
        return {
          ok: false,
          status: 403,
          error: "tool_policy_denied",
          reason: `Resource "${rec.resourceUri ?? ""}" is not allowed to ingest`,
        };
      }
    }

    const client = await clientFor(c, conn);
    let parsedArgs: Record<string, unknown> = {};
    try {
      const p = JSON.parse(rec.argumentsJson || "{}");
      if (p && typeof p === "object" && !Array.isArray(p))
        parsedArgs = p as Record<string, unknown>;
    } catch {
      parsedArgs = {};
    }
    const fetched =
      rec.kind === "tool" && rec.toolName
        ? await client.callTool(rec.toolName, parsedArgs)
        : await client.readResource(rec.resourceUri ?? "");

    const nextRunAt = computeNextRun(rec.scheduleInterval ?? "manual", now);
    if (!fetched.ok) {
      await tenant.mcpSaveRecipe({
        ...rec,
        lastRunAt: now,
        nextRunAt,
        runCount: (rec.runCount ?? 0) + 1,
        lastStatus: "error",
        lastError: fetched.error,
      });
      return { ok: false, status: 502, error: "mcp_call_failed", reason: fetched.error };
    }

    const recTitle = rec.titleTemplate || rec.name;
    const preBody = conn.autoStripPersonal
      ? excludePersonalSegments(fetched.text).kept
      : fetched.text;
    const hasFlags = detectSensitivity({ title: recTitle, body: preBody }).length > 0;
    const ruleEval = await tenant.entEvalRule({
      actorType: s.internal ? "agent" : "human",
      actorRoles: s.principal.roleIds,
      action: "mcp_ingest",
      brainId: brain.param,
      brainType: brain.facts.type,
      hasFlags,
    });

    const stored = await storeMcpContent(c, {
      conn,
      brain,
      title: recTitle,
      pageType: rec.pageType,
      rawText: fetched.text,
      toolOrUri: rec.toolName ?? rec.resourceUri ?? rec.name,
      ruleEffect: ruleEval,
    });

    await tenant.mcpSaveRecipe({
      ...rec,
      lastRunAt: now,
      nextRunAt,
      runCount: (rec.runCount ?? 0) + 1,
      lastStatus: stored.ok
        ? "ok"
        : stored.error === "sensitivity_flags_pending"
          ? "flagged"
          : "error",
      lastItemsCount: stored.ok ? 1 : 0,
      lastError: stored.ok ? null : stored.reason,
    });

    if (!stored.ok) {
      return {
        ok: false,
        status: stored.status,
        error: stored.error,
        reason: stored.reason,
        ...(stored.sensitivity_flags ? { sensitivity_flags: stored.sensitivity_flags } : {}),
      };
    }
    return { ok: true, stored };
  };

  r.post("/mcp-hub/recipes/:rid/run", async (c) => {
    const off = requireSwitch(c);
    if (off) return off;
    const s = sess(c);
    if (!s.switches.contribute) return c.json(switchedOff("contribute"), 503);
    const rid = c.req.param("rid");
    if (!RECIPE_ID.test(rid)) throw notFound();
    const tenant = tenantStub(c.env, s.tenantId);
    const lim = await tenant.hit(`mcp_ext:${s.principal.id}`, s.ctx.now, RATE_CALLS_PER_MIN);
    if (lim.limited) {
      c.header("Retry-After", String(lim.retryAfter));
      return c.json({ error: "rate_limited" }, 429);
    }
    const rec = await tenant.mcpGetRecipe(rid);
    if (!rec) throw notFound();
    const { conn, humanIds } = await loadAuthorized(c, rec.connectionId, "use");
    if (
      rec.targetBrain === "me" &&
      !humanIds.includes(rec.createdBy) &&
      rec.createdBy !== s.principal.id
    ) {
      throw notFound();
    }
    if (
      !(await audit(c, {
        action: "mcp.ext.recipe_run",
        nodeId: rid,
        scopeId: rec.targetBrain === "me" ? null : rec.targetBrain,
        revision: null,
        reason: `conn=${conn.id}`,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }
    const res = await executeRecipe(c, rec, conn);
    if (!res.ok) {
      return c.json(
        {
          ok: false,
          error: res.error,
          reason: res.reason,
          ...(res.sensitivity_flags ? { sensitivity_flags: res.sensitivity_flags } : {}),
        },
        res.status as 400 | 403 | 409 | 422 | 502,
      );
    }
    return c.json({ ok: true, result: res.stored });
  });

  // ---- execute due scheduled recipes (fail-closed per live caller rights!) ----

  r.post("/mcp-hub/sync-due", async (c) => {
    const off = requireSwitch(c);
    if (off) return off;
    const s = sess(c);
    if (!s.switches.contribute) return c.json(switchedOff("contribute"), 503);
    const now = s.ctx.now;
    const tenant = tenantStub(c.env, s.tenantId);
    const lim = await tenant.hit(`mcp_ext_due:${s.principal.id}`, now, 10);
    if (lim.limited) {
      c.header("Retry-After", String(lim.retryAfter));
      return c.json({ error: "rate_limited" }, 429);
    }
    const [allConns, allRecipes, humanIds] = await Promise.all([
      tenant.mcpList(),
      tenant.mcpListRecipes(),
      humanIdsOf(c.env, s),
    ]);
    const admitted = new Set(admittedBrainParams(c).map((p) => p.param));
    const connMap = new Map<string, McpConnectionRecord>();
    for (const conn of allConns) {
      if (conn.enabled && (await canUseConnection(c, conn, humanIds, admitted))) {
        connMap.set(conn.id, conn);
      }
    }

    const visibleRecipes = filterVisibleRecipes(
      allRecipes,
      new Set(connMap.keys()),
      humanIds,
      s.principal.id,
      admitted,
    );
    const due = visibleRecipes
      .filter(
        (rc) => rc.scheduleInterval !== "manual" && rc.nextRunAt !== null && rc.nextRunAt <= now,
      )
      .slice(0, 10);

    if (
      due.length > 0 &&
      !(await audit(c, {
        action: "mcp.ext.sync_due",
        nodeId: null,
        scopeId: null,
        revision: null,
        reason: `due=${due.length}`,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }

    const results: {
      recipeId: string;
      name: string;
      status: "ok" | "skipped" | "error";
      detail?: string;
    }[] = [];
    let succeeded = 0;
    let skipped = 0;
    let failed = 0;

    for (const rc of due) {
      const conn = connMap.get(rc.connectionId);
      if (!conn) {
        skipped++;
        continue;
      }
      const res = await executeRecipe(c, rc, conn);
      if (res.ok) {
        succeeded++;
        results.push({ recipeId: rc.id, name: rc.name, status: "ok", detail: res.stored.status });
      } else if (res.status === 403 || res.status === 404) {
        skipped++;
        results.push({ recipeId: rc.id, name: rc.name, status: "skipped", detail: res.error });
      } else {
        failed++;
        results.push({ recipeId: rc.id, name: rc.name, status: "error", detail: res.error });
      }
    }

    return c.json({ ok: true, processed: due.length, succeeded, skipped, failed, results });
  });

  // ---- call telemetry logs (metadata only, anti-surveillance: non-managers see only their own calls) ----

  r.get("/mcp-hub/logs", async (c) => {
    const s = sess(c);
    const tenant = tenantStub(c.env, s.tenantId);
    const [all, humanIds] = await Promise.all([tenant.mcpList(), humanIdsOf(c.env, s)]);
    const admitted = new Set(admittedBrainParams(c).map((p) => p.param));
    const ids: string[] = [];
    const managedIds = new Set<string>();
    for (const conn of all) {
      if (await canUseConnection(c, conn, humanIds, admitted)) {
        ids.push(conn.id);
        if (await canManageConnection(c, conn, humanIds)) managedIds.add(conn.id);
      }
    }
    const rawLogs = await tenant.mcpLogs(ids, 200);
    const visibleLogs = filterVisibleLogs(rawLogs, managedIds, humanIds, s.principal.id).slice(
      0,
      100,
    );
    return c.json({
      logs: visibleLogs.map((l) => ({ ...l, at: new Date(l.at).toISOString() })),
    });
  });

  return r;
}
