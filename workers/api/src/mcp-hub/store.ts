// SQLite persistence for External MCP Connections, Sync Recipes, and Call Telemetry inside TenantPolicy DO.
// Zero user knowledge content is stored here: only connection configs, encrypted secrets, schemas, and metadata logs.

import type {
  McpAuthMeta,
  McpAuthType,
  McpCallLogRow,
  McpConnectionRecord,
  McpResourceDef,
  McpScheduleInterval,
  McpScope,
  McpSyncRecipe,
  McpToolDef,
  McpToolPolicy,
} from "./types.ts";

export const MCP_HUB_TABLES = ["mcp_connections", "mcp_sync_recipes"] as const;
const MAX_CONNECTIONS = 100;
const MAX_RECIPES_PER_CONN = 30;
const MAX_CALL_LOGS = 500;

const parseJson = <T>(raw: unknown, fallback: T): T => {
  if (typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const toConn = (r: Record<string, SqlStorageValue>): McpConnectionRecord => ({
  id: r.id as string,
  name: r.name as string,
  description: r.description as string,
  url: r.url as string,
  scope: r.scope as McpScope,
  ownerId: r.owner_id as string,
  targetBrains: parseJson<string[]>(r.target_brains, []),
  allowedRoles: parseJson<string[]>(r.allowed_roles, ["*"]),
  authType: r.auth_type as McpAuthType,
  authMeta: parseJson<McpAuthMeta>(r.auth_meta, {}),
  secretEnc: (r.secret_enc as string | null) ?? null,
  toolPolicies: parseJson<Record<string, McpToolPolicy>>(r.tool_policies, {}),
  autoStripPersonal: (r.auto_strip_personal as number) === 1,
  enabled: (r.enabled as number) === 1,
  protocolVersion: (r.protocol_version as string | null) ?? null,
  serverInfo: parseJson<{ name: string; version?: string } | null>(r.server_info, null),
  discoveredTools: parseJson<McpToolDef[]>(r.discovered_tools, []),
  discoveredResources: parseJson<McpResourceDef[]>(r.discovered_resources, []),
  lastSyncAt: (r.last_sync_at as number | null) ?? null,
  lastStatus: (r.last_status as McpConnectionRecord["lastStatus"]) ?? "idle",
  lastLatencyMs: (r.last_latency_ms as number | null) ?? null,
  lastError: (r.last_error as string | null) ?? null,
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
});

const toRecipe = (r: Record<string, SqlStorageValue>): McpSyncRecipe => ({
  id: r.id as string,
  connectionId: r.connection_id as string,
  name: r.name as string,
  kind: r.kind as "tool" | "resource",
  toolName: (r.tool_name as string | null) ?? null,
  argumentsJson: typeof r.arguments_json === "string" ? r.arguments_json : "{}",
  resourceUri: (r.resource_uri as string | null) ?? null,
  targetBrain: r.target_brain as string,
  pageType: r.page_type as string,
  titleTemplate: r.title_template as string,
  scheduleInterval:
    typeof r.schedule_interval === "string"
      ? (r.schedule_interval as McpScheduleInterval)
      : "manual",
  nextRunAt: (r.next_run_at as number | null) ?? null,
  runCount: typeof r.run_count === "number" ? r.run_count : 0,
  createdBy: r.created_by as string,
  lastRunAt: (r.last_run_at as number | null) ?? null,
  lastStatus: (r.last_status as McpSyncRecipe["lastStatus"]) ?? "idle",
  lastItemsCount: (r.last_items_count as number) ?? 0,
  lastError: (r.last_error as string | null) ?? null,
  createdAt: r.created_at as number,
});

const toLog = (r: Record<string, SqlStorageValue>): McpCallLogRow => ({
  id: r.id as number,
  connectionId: r.connection_id as string,
  principalId: r.principal_id as string,
  action: r.action as string,
  toolOrUri: r.tool_or_uri as string,
  status: r.status as McpCallLogRow["status"],
  latencyMs: r.latency_ms as number,
  itemsStored: r.items_stored as number,
  at: r.at as number,
});

export class McpHubStore {
  private readonly sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.sql = sql;
  }

  init(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS mcp_connections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL,
        scope TEXT NOT NULL CHECK (scope IN ('personal', 'brain', 'tenant')),
        owner_id TEXT NOT NULL,
        target_brains TEXT NOT NULL DEFAULT '[]',
        allowed_roles TEXT NOT NULL DEFAULT '["*"]',
        auth_type TEXT NOT NULL DEFAULT 'none',
        auth_meta TEXT NOT NULL DEFAULT '{}',
        secret_enc TEXT,
        tool_policies TEXT NOT NULL DEFAULT '{}',
        auto_strip_personal INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        protocol_version TEXT,
        server_info TEXT,
        discovered_tools TEXT NOT NULL DEFAULT '[]',
        discovered_resources TEXT NOT NULL DEFAULT '[]',
        last_sync_at INTEGER,
        last_status TEXT NOT NULL DEFAULT 'idle',
        last_latency_ms INTEGER,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS mcp_conn_owner ON mcp_connections (owner_id, scope);
      CREATE TABLE IF NOT EXISTS mcp_sync_recipes (
        id TEXT PRIMARY KEY,
        connection_id TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('tool', 'resource')),
        tool_name TEXT,
        arguments_json TEXT NOT NULL DEFAULT '{}',
        resource_uri TEXT,
        target_brain TEXT NOT NULL,
        page_type TEXT NOT NULL DEFAULT 'topic',
        title_template TEXT NOT NULL DEFAULT '',
        schedule_interval TEXT NOT NULL DEFAULT 'manual',
        next_run_at INTEGER,
        run_count INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL,
        last_run_at INTEGER,
        last_status TEXT NOT NULL DEFAULT 'idle',
        last_items_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS mcp_recipes_conn ON mcp_sync_recipes (connection_id);
      CREATE TABLE IF NOT EXISTS mcp_call_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        connection_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        action TEXT NOT NULL,
        tool_or_uri TEXT NOT NULL,
        status TEXT NOT NULL,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        items_stored INTEGER NOT NULL DEFAULT 0,
        at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS mcp_log_at ON mcp_call_log (at DESC);
    `);
    // Safe additive migrations for pre-existing TenantPolicy DO instances.
    for (const stmt of [
      "ALTER TABLE mcp_sync_recipes ADD COLUMN schedule_interval TEXT NOT NULL DEFAULT 'manual'",
      "ALTER TABLE mcp_sync_recipes ADD COLUMN next_run_at INTEGER",
      "ALTER TABLE mcp_sync_recipes ADD COLUMN run_count INTEGER NOT NULL DEFAULT 0",
    ]) {
      try {
        this.sql.exec(stmt);
      } catch {
        // Column already exists.
      }
    }
  }

  list(): McpConnectionRecord[] {
    return this.sql
      .exec("SELECT * FROM mcp_connections ORDER BY updated_at DESC, id")
      .toArray()
      .map(toConn);
  }

  get(id: string): McpConnectionRecord | null {
    const r = this.sql.exec("SELECT * FROM mcp_connections WHERE id = ?", id).toArray()[0];
    return r ? toConn(r) : null;
  }

  create(c: McpConnectionRecord): { ok: true } | { ok: false; code: "too_many" } {
    const count = this.sql.exec("SELECT COUNT(*) AS n FROM mcp_connections").one().n as number;
    if (count >= MAX_CONNECTIONS) return { ok: false, code: "too_many" };
    this.sql.exec(
      `INSERT INTO mcp_connections (
        id, name, description, url, scope, owner_id, target_brains, allowed_roles,
        auth_type, auth_meta, secret_enc, tool_policies, auto_strip_personal, enabled,
        protocol_version, server_info, discovered_tools, discovered_resources,
        last_sync_at, last_status, last_latency_ms, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      c.id,
      c.name,
      c.description,
      c.url,
      c.scope,
      c.ownerId,
      JSON.stringify(c.targetBrains),
      JSON.stringify(c.allowedRoles),
      c.authType,
      JSON.stringify(c.authMeta),
      c.secretEnc,
      JSON.stringify(c.toolPolicies),
      c.autoStripPersonal ? 1 : 0,
      c.enabled ? 1 : 0,
      c.protocolVersion,
      c.serverInfo ? JSON.stringify(c.serverInfo) : null,
      JSON.stringify(c.discoveredTools),
      JSON.stringify(c.discoveredResources),
      c.lastSyncAt,
      c.lastStatus,
      c.lastLatencyMs,
      c.lastError,
      c.createdAt,
      c.updatedAt,
    );
    return { ok: true };
  }

  update(c: McpConnectionRecord): boolean {
    const rows = this.sql
      .exec(
        `UPDATE mcp_connections SET
          name = ?, description = ?, url = ?, scope = ?, target_brains = ?, allowed_roles = ?,
          auth_type = ?, auth_meta = ?, secret_enc = ?, tool_policies = ?, auto_strip_personal = ?,
          enabled = ?, protocol_version = ?, server_info = ?, discovered_tools = ?,
          discovered_resources = ?, last_sync_at = ?, last_status = ?, last_latency_ms = ?,
          last_error = ?, updated_at = ?
         WHERE id = ? RETURNING id`,
        c.name,
        c.description,
        c.url,
        c.scope,
        JSON.stringify(c.targetBrains),
        JSON.stringify(c.allowedRoles),
        c.authType,
        JSON.stringify(c.authMeta),
        c.secretEnc,
        JSON.stringify(c.toolPolicies),
        c.autoStripPersonal ? 1 : 0,
        c.enabled ? 1 : 0,
        c.protocolVersion,
        c.serverInfo ? JSON.stringify(c.serverInfo) : null,
        JSON.stringify(c.discoveredTools),
        JSON.stringify(c.discoveredResources),
        c.lastSyncAt,
        c.lastStatus,
        c.lastLatencyMs,
        c.lastError,
        c.updatedAt,
        c.id,
      )
      .toArray();
    return rows.length > 0;
  }

  remove(id: string): boolean {
    this.sql.exec("DELETE FROM mcp_sync_recipes WHERE connection_id = ?", id);
    this.sql.exec("DELETE FROM mcp_call_log WHERE connection_id = ?", id);
    return (
      this.sql.exec("DELETE FROM mcp_connections WHERE id = ? RETURNING id", id).toArray().length >
      0
    );
  }

  listRecipes(connectionId?: string): McpSyncRecipe[] {
    const q = connectionId
      ? this.sql.exec(
          "SELECT * FROM mcp_sync_recipes WHERE connection_id = ? ORDER BY created_at DESC",
          connectionId,
        )
      : this.sql.exec("SELECT * FROM mcp_sync_recipes ORDER BY created_at DESC");
    return q.toArray().map(toRecipe);
  }

  getRecipe(id: string): McpSyncRecipe | null {
    const r = this.sql.exec("SELECT * FROM mcp_sync_recipes WHERE id = ?", id).toArray()[0];
    return r ? toRecipe(r) : null;
  }

  saveRecipe(recipe: McpSyncRecipe): { ok: true } | { ok: false; code: "too_many" } {
    const exists = this.getRecipe(recipe.id) !== null;
    if (!exists) {
      const count = this.sql
        .exec(
          "SELECT COUNT(*) AS n FROM mcp_sync_recipes WHERE connection_id = ?",
          recipe.connectionId,
        )
        .one().n as number;
      if (count >= MAX_RECIPES_PER_CONN) return { ok: false, code: "too_many" };
    }
    this.sql.exec(
      `INSERT INTO mcp_sync_recipes (
        id, connection_id, name, kind, tool_name, arguments_json, resource_uri,
        target_brain, page_type, title_template, schedule_interval, next_run_at, run_count,
        created_by, last_run_at, last_status, last_items_count, last_error, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name, arguments_json = excluded.arguments_json,
        target_brain = excluded.target_brain, page_type = excluded.page_type,
        title_template = excluded.title_template, schedule_interval = excluded.schedule_interval,
        next_run_at = excluded.next_run_at, run_count = excluded.run_count,
        last_run_at = excluded.last_run_at, last_status = excluded.last_status,
        last_items_count = excluded.last_items_count, last_error = excluded.last_error`,
      recipe.id,
      recipe.connectionId,
      recipe.name,
      recipe.kind,
      recipe.toolName,
      recipe.argumentsJson,
      recipe.resourceUri,
      recipe.targetBrain,
      recipe.pageType,
      recipe.titleTemplate,
      recipe.scheduleInterval ?? "manual",
      recipe.nextRunAt ?? null,
      recipe.runCount ?? 0,
      recipe.createdBy,
      recipe.lastRunAt,
      recipe.lastStatus,
      recipe.lastItemsCount,
      recipe.lastError,
      recipe.createdAt,
    );
    return { ok: true };
  }

  deleteRecipe(id: string): boolean {
    return (
      this.sql.exec("DELETE FROM mcp_sync_recipes WHERE id = ? RETURNING id", id).toArray().length >
      0
    );
  }

  logCall(entry: Omit<McpCallLogRow, "id">): void {
    this.sql.exec(
      `INSERT INTO mcp_call_log (connection_id, principal_id, action, tool_or_uri, status, latency_ms, items_stored, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      entry.connectionId,
      entry.principalId,
      entry.action,
      entry.toolOrUri,
      entry.status,
      entry.latencyMs,
      entry.itemsStored,
      entry.at,
    );
    // Keep telemetry bounded.
    this.sql.exec(
      `DELETE FROM mcp_call_log WHERE id NOT IN (SELECT id FROM mcp_call_log ORDER BY id DESC LIMIT ?)`,
      MAX_CALL_LOGS,
    );
  }

  listLogs(connectionIds: readonly string[], limit = 100): McpCallLogRow[] {
    if (!connectionIds.length) return [];
    const set = new Set(connectionIds);
    return this.sql
      .exec(
        "SELECT * FROM mcp_call_log ORDER BY at DESC, id DESC LIMIT ?",
        Math.min(limit * 3, 500),
      )
      .toArray()
      .map(toLog)
      .filter((r) => set.has(r.connectionId))
      .slice(0, limit);
  }

  /** GDPR erasure: delete a person's personal MCP connections and pseudonymise log actor ids. */
  erasePrincipal(principalId: string, pseudonym: string): number {
    const mine = this.sql
      .exec("SELECT id FROM mcp_connections WHERE scope = 'personal' AND owner_id = ?", principalId)
      .toArray();
    for (const r of mine) this.remove(r.id as string);
    this.sql.exec(
      "UPDATE mcp_call_log SET principal_id = ? WHERE principal_id = ?",
      pseudonym,
      principalId,
    );
    return mine.length;
  }
}
