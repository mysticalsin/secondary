// Types for the Universal External MCP Connector Hub (workers/api/src/mcp-hub).

export const MCP_AUTH_TYPES = [
  "none",
  "bearer",
  "api_key",
  "oauth2_client_credentials",
  "custom_headers",
] as const;
export type McpAuthType = (typeof MCP_AUTH_TYPES)[number];

export const MCP_SCOPES = ["personal", "brain", "tenant"] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export const MCP_TOOL_POLICIES = ["allow_read", "allow_ingest", "deny"] as const;
export type McpToolPolicy = (typeof MCP_TOOL_POLICIES)[number];

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDef {
  name: string;
  title?: string;
  description?: string;
  /** JSON-encoded JSON Schema for tool parameters (stringified for Cloudflare DO RPC serializability). */
  inputSchemaJson?: string;
  annotations?: McpToolAnnotations;
}

export interface McpResourceDef {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpAuthMeta {
  headerName?: string;
  tokenUrl?: string;
  clientId?: string;
  scope?: string;
  secretHint?: string;
}

export interface McpConnectionRecord {
  id: string;
  name: string;
  description: string;
  url: string;
  scope: McpScope;
  ownerId: string;
  targetBrains: string[];
  allowedRoles: string[];
  authType: McpAuthType;
  authMeta: McpAuthMeta;
  secretEnc: string | null;
  toolPolicies: Record<string, McpToolPolicy>;
  autoStripPersonal: boolean;
  enabled: boolean;
  protocolVersion: string | null;
  serverInfo: { name: string; version?: string } | null;
  discoveredTools: McpToolDef[];
  discoveredResources: McpResourceDef[];
  lastSyncAt: number | null;
  lastStatus: "idle" | "ok" | "error";
  lastLatencyMs: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface McpToolPoisonWarning {
  toolName: string;
  ruleId: string;
  severity: string;
  reason: string;
}

/** Public view sent to clients: never carries decrypted or encrypted secret material. */
export interface McpConnectionView {
  id: string;
  name: string;
  description: string;
  url: string;
  scope: McpScope;
  ownerId: string;
  targetBrains: string[];
  allowedRoles: string[];
  authType: McpAuthType;
  authMeta: McpAuthMeta;
  hasSecret: boolean;
  toolPolicies: Record<string, McpToolPolicy>;
  autoStripPersonal: boolean;
  enabled: boolean;
  protocolVersion: string | null;
  serverInfo: { name: string; version?: string } | null;
  discoveredTools: McpToolDef[];
  discoveredResources: McpResourceDef[];
  poisonWarnings: McpToolPoisonWarning[];
  lastSyncAt: string | null;
  lastStatus: "idle" | "ok" | "error";
  lastLatencyMs: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  canManage: boolean;
}

export const MCP_SCHEDULE_INTERVALS = ["manual", "hourly", "daily", "weekly"] as const;
export type McpScheduleInterval = (typeof MCP_SCHEDULE_INTERVALS)[number];

export interface McpSyncRecipe {
  id: string;
  connectionId: string;
  name: string;
  kind: "tool" | "resource";
  toolName: string | null;
  /** JSON-encoded tool arguments object. */
  argumentsJson: string;
  resourceUri: string | null;
  targetBrain: string;
  pageType: string;
  titleTemplate: string;
  scheduleInterval: McpScheduleInterval;
  nextRunAt: number | null;
  runCount: number;
  createdBy: string;
  lastRunAt: number | null;
  lastStatus: "idle" | "ok" | "error" | "flagged";
  lastItemsCount: number;
  lastError: string | null;
  createdAt: number;
}

export interface McpCallLogRow {
  id: number;
  connectionId: string;
  principalId: string;
  action: string;
  toolOrUri: string;
  status: "ok" | "denied" | "error" | "flagged";
  latencyMs: number;
  itemsStored: number;
  at: number;
}

export interface McpSecretPayload {
  token?: string;
  apiKey?: string;
  clientSecret?: string;
  headers?: Record<string, string>;
}
