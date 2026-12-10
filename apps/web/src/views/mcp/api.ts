// Typed HTTP API client for Universal External MCP Hub, Brain Gaps & Trash,
// Governance Rules, Dynamic Workspaces, and Platform Operate Console.
import { ApiError } from "../../api";

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
    ...init,
  });
  const txt = await res.text();
  const data = txt ? JSON.parse(txt) : null;
  if (!res.ok) {
    const msg =
      data && typeof data === "object" && "reason" in data
        ? String((data as { reason: unknown }).reason)
        : data && typeof data === "object" && "error" in data
          ? String((data as { error: unknown }).error)
          : `HTTP ${res.status}`;
    throw new ApiError(res.status, msg, data);
  }
  return data as T;
}

// ---- External MCP Connector Hub ----

export type McpAuthType =
  | "none"
  | "bearer"
  | "api_key"
  | "oauth2_client_credentials"
  | "custom_headers";
export type McpScope = "personal" | "brain" | "tenant";
export type McpToolPolicy = "allow_read" | "allow_ingest" | "deny";

export interface McpToolDef {
  name: string;
  title?: string;
  description?: string;
  inputSchemaJson?: string;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
  };
}

export interface McpResourceDef {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpConnection {
  id: string;
  name: string;
  description: string;
  url: string;
  scope: McpScope;
  ownerId: string;
  targetBrains: string[];
  allowedRoles: string[];
  authType: McpAuthType;
  authMeta: {
    headerName?: string;
    tokenUrl?: string;
    clientId?: string;
    scope?: string;
    secretHint?: string;
  };
  hasSecret: boolean;
  toolPolicies: Record<string, McpToolPolicy>;
  autoStripPersonal: boolean;
  enabled: boolean;
  protocolVersion: string | null;
  serverInfo: { name: string; version?: string } | null;
  discoveredTools: McpToolDef[];
  discoveredResources: McpResourceDef[];
  poisonWarnings?: {
    toolName: string;
    ruleId: string;
    severity: string;
    reason: string;
  }[];
  lastSyncAt: string | null;
  lastStatus: "idle" | "ok" | "error";
  lastLatencyMs: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  canManage: boolean;
}

export type McpScheduleInterval = "manual" | "hourly" | "daily" | "weekly";

export interface McpRecipe {
  id: string;
  connectionId: string;
  name: string;
  kind: "tool" | "resource";
  toolName: string | null;
  argumentsJson: string;
  resourceUri: string | null;
  targetBrain: string;
  pageType: string;
  titleTemplate: string;
  scheduleInterval?: McpScheduleInterval;
  nextRunAt?: number | null;
  runCount?: number;
  lastRunAt: number | null;
  lastStatus: string;
  lastItemsCount: number;
  lastError: string | null;
}

export interface McpPreviewResult {
  ok: true;
  pageId: string;
  pageType: string;
  isUpdate: boolean;
  markdown: string;
  facts: { kind: string; subject: string; predicate: string; object: string; confidence: number }[];
  strippedPersonal: number;
  sensitivity_flags: SensitivityFlag[];
  pendingFlags: string[];
  publishMode: "direct" | "review" | "blocked";
  ruleVerdict: { action: string; ruleId: string; message?: string } | null;
}

export interface McpLog {
  id: number;
  connectionId: string;
  principalId: string;
  action: string;
  toolOrUri: string;
  status: string;
  latencyMs: number;
  itemsStored: number;
  at: string;
}

export interface SensitivityFlag {
  id: string;
  type: string;
  match: string;
  context?: string;
}

export const mcpHubApi = {
  list: () => req<{ enabled: boolean; connections: McpConnection[] }>("/v1/mcp-hub/connections"),
  create: (body: Record<string, unknown>) =>
    req<{ ok: true; connection: McpConnection }>("/v1/mcp-hub/connections", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  update: (id: string, body: Record<string, unknown>) =>
    req<{ ok: true; connection: McpConnection }>(
      `/v1/mcp-hub/connections/${encodeURIComponent(id)}`,
      { method: "PUT", body: JSON.stringify(body) },
    ),
  remove: (id: string, purge = false) =>
    req<{ ok: true; purged: number }>(
      `/v1/mcp-hub/connections/${encodeURIComponent(id)}${purge ? "?purge=1" : ""}`,
      { method: "DELETE" },
    ),
  discover: (id: string) =>
    req<{ ok: boolean; latencyMs: number; connection: McpConnection; reason?: string }>(
      `/v1/mcp-hub/connections/${encodeURIComponent(id)}/discover`,
      { method: "POST" },
    ),
  invoke: (id: string, body: Record<string, unknown>) =>
    req<{
      ok: true;
      isError: boolean;
      text: string;
      sensitivity_flags: SensitivityFlag[];
      latencyMs: number;
    }>(`/v1/mcp-hub/connections/${encodeURIComponent(id)}/invoke`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  preview: (id: string, body: Record<string, unknown>) =>
    req<McpPreviewResult>(`/v1/mcp-hub/connections/${encodeURIComponent(id)}/preview`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  store: (id: string, body: Record<string, unknown>) =>
    req<{
      ok: true;
      sourceId: string;
      pageId: string;
      proposalId: string;
      status: "published" | "candidate";
      factsExtracted: number;
      strippedPersonal: number;
    }>(`/v1/mcp-hub/connections/${encodeURIComponent(id)}/store`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  recipes: () => req<{ recipes: McpRecipe[] }>("/v1/mcp-hub/recipes"),
  createRecipe: (connId: string, body: Record<string, unknown>) =>
    req<{ ok: true; recipe: McpRecipe }>(
      `/v1/mcp-hub/connections/${encodeURIComponent(connId)}/recipes`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  deleteRecipe: (rid: string) =>
    req<{ ok: true }>(`/v1/mcp-hub/recipes/${encodeURIComponent(rid)}`, { method: "DELETE" }),
  runRecipe: (rid: string) =>
    req<{ ok: true; result: { status: string; factsExtracted: number; pageId: string } }>(
      `/v1/mcp-hub/recipes/${encodeURIComponent(rid)}/run`,
      { method: "POST" },
    ),
  syncDue: () =>
    req<{
      ok: true;
      processed: number;
      succeeded: number;
      skipped: number;
      failed: number;
    }>("/v1/mcp-hub/sync-due", { method: "POST" }),
  logs: () => req<{ logs: McpLog[] }>("/v1/mcp-hub/logs"),
};

// ---- Knowledge Graph, Knowledge Gaps & Trash ----

export interface BrainGraphNode {
  id: string;
  title: string;
  type: string;
  summary: string;
  revision: number;
  degree: number;
  sources: number;
  updatedAt: string;
}

export type HindsightNodeKind =
  | "wiki"
  | "entity"
  | "world"
  | "experience"
  | "observation"
  | "mental_model"
  | "directive";

export type HindsightEdgeKind =
  | "wikilink"
  | "shared_source"
  | "entity_mention"
  | "causal"
  | "supersedes"
  | "contradicts"
  | "semantic"
  | "cross_brain_entity";

export interface MemoryGraphNode {
  id: string;
  kind: "entity" | "world" | "experience" | "observation" | "mental_model" | "directive";
  label: string;
  summary: string;
  degree: number;
  proofCount: number;
  confidence?: number;
  status?: "active" | "superseded";
  validAt?: string;
  invalidAt?: string | null;
  tags?: string[];
  updatedAt: string;
}

export interface MemoryGraphEdge {
  from: string;
  to: string;
  kind: "entity_mention" | "causal" | "supersedes" | "contradicts" | "semantic";
  relation: string;
  weight: number;
}

export interface BrainGraphData {
  brainId: string;
  brainName: string;
  nodes: BrainGraphNode[];
  edges: { from: string; to: string; kind: "wikilink" | "shared_source" }[];
  collections: { type: string; count: number }[];
  totalNodes: number;
  truncated: boolean;
  memory?: { nodes: MemoryGraphNode[]; edges: MemoryGraphEdge[] };
}

export interface FederatedGraphNode {
  id: string;
  rawId: string;
  kind: HindsightNodeKind;
  label: string;
  summary: string;
  brainId: string;
  brainName: string;
  departmentId: string | null;
  departmentName: string;
  degree: number;
  confidence: number;
  proofCount: number;
  status: "active" | "superseded" | "published";
  validAt: string;
  invalidAt: string | null;
  updatedAt: string;
  tags: string[];
  pageType?: string;
  revision?: number;
  entityType?: string;
  fx?: number;
  fy?: number;
}

export interface FederatedGraphEdge {
  from: string;
  to: string;
  kind: HindsightEdgeKind;
  relation: string;
  weight: number;
  brainId: string;
}

export interface FederatedGraphResponse {
  scope: string;
  asOf: string | null;
  brainsScanned: number;
  nodes: FederatedGraphNode[];
  edges: FederatedGraphEdge[];
  stats: {
    nodes: number;
    edges: number;
    byKind: Record<string, number>;
    byEdge: Record<string, number>;
    crossBrainBridges: number;
    conflicts: number;
    causalLinks: number;
  };
  engine?: {
    rustWasm: boolean;
    version?: number;
    layoutMs?: number | null;
  };
  scopes: {
    departments: { id: string; label: string; group: string }[];
    brains: { id: string; label: string; kind: string }[];
  };
  truncated: boolean;
}

export interface ShowcaseBrainMetrics {
  id: string;
  name: string;
  type: string;
  canOpen: true;
  restricted: boolean;
  publication: string;
  role: string;
  pages: number;
  readers: number;
  health: number;
  lastActivityAt: string | null;
  memories: number;
  entities: number;
  directives: number;
  mentalModels: number;
  conflicts: number;
  gaps: number;
  recentChanges: number;
  departmentId: string | null;
  aiPolicy?: string;
  sector?: string;
  country?: string;
  status?: string;
}

export interface ShowcaseLockedBrain {
  id: string;
  name: string;
  type: "personal" | "team" | "account" | "global";
  canOpen: false;
  restricted: boolean;
  canRequestAccess: boolean;
}

export interface ShowcaseDepartment {
  id: string;
  name: string;
  group: "bl" | "cf";
  groupLabel: string;
  governanceId: string | null;
  useCases: number;
  stages: Record<string, number> | null;
  brain: ShowcaseBrainMetrics | ShowcaseLockedBrain | null;
  circles: (ShowcaseBrainMetrics | ShowcaseLockedBrain)[];
  totals: {
    brains: number;
    openBrains: number;
    pages: number;
    memories: number;
    entities: number;
    directives: number;
    conflicts: number;
    gaps: number;
    recentChanges: number;
    health: number;
  };
  featuredUseCases: {
    title: string;
    description: string;
    category: string;
    href: string;
    cta: string;
  }[];
}

export interface ShowcaseResponse {
  generatedAt: string;
  summary: {
    departments: number;
    businessLines: number;
    corporateFunctions: number;
    openBrains: number;
    lockedBrains: number;
    accounts: number;
    totalUseCases: number;
    deployedUseCases: number;
    pilotingUseCases: number;
    totalPages: number;
    totalMemories: number;
    totalEntities: number;
    totalDirectives: number;
    totalConflicts: number;
    totalGaps: number;
    recentMdChanges: number;
    activeSince: string;
  };
  securityPosture: {
    euSovereign: boolean;
    allowlistActive: boolean;
    sourceAclFiltering: boolean;
    twoPersonReview: boolean;
    ndaIsolation: string;
    roles: string[];
    environment: string;
  };
  globalBrain: ShowcaseBrainMetrics | null;
  personalBrain: ShowcaseBrainMetrics | null;
  departments: ShowcaseDepartment[];
  accounts: ShowcaseBrainMetrics[];
  lockedAccounts: ShowcaseLockedBrain[];
  governances: {
    id: string;
    label: string;
    total: number;
    stages: Record<string, number>;
  }[];
}

export interface GovernanceDetailResponse {
  governance: {
    id: string;
    label: string;
    group: string;
    useCases: number;
    stages: Record<string, number>;
  };
  useCases: {
    id: string;
    title: string;
    stage: string;
    evidence: string;
  }[];
}

export interface MarkdownDiffLine {
  type: "add" | "del" | "same";
  text: string;
}

export interface BrainChangeFeedItem {
  id: string;
  brainId: string;
  brainName: string;
  departmentName: string;
  pageId: string;
  title: string;
  pageType: string;
  origin: string;
  revision: number;
  prevRevision: number | null;
  change: "new" | "updated";
  at: string;
  actor: string | null;
  added: number;
  removed: number;
  diff: MarkdownDiffLine[];
}

export interface BrainChangesResponse {
  days: number;
  total: number;
  updatedCount: number;
  items: BrainChangeFeedItem[];
  brains: { id: string; label: string }[];
}

export interface RepoCommitFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  diff: MarkdownDiffLine[];
}

export interface RepoCommitItem {
  sha: string;
  shortSha: string;
  date: string;
  author: string;
  title: string;
  url: string;
  files: RepoCommitFile[];
  totalAdditions: number;
  totalDeletions: number;
}

export interface RepoChangesResponse {
  ok: boolean;
  repo: string;
  branch: string;
  reason?: string;
  commits: RepoCommitItem[];
}

export interface BrainGap {
  id: string;
  question: string;
  hits: number;
  firstAt: string;
  lastAt: string;
  status: "open" | "started" | "dismissed";
  pageId: string | null;
}

export interface TrashItem {
  id: string;
  type: string;
  title: string;
  summary: string;
  revision: number;
  updatedAt: string;
}

export const showcaseApi = {
  get: () => req<ShowcaseResponse>("/v1/brains/showcase"),
  governanceDetail: (id: string) =>
    req<GovernanceDetailResponse>(`/v1/governances/${encodeURIComponent(id)}`),
};

export const federatedGraphApi = {
  get: (opts?: {
    scope?: string;
    asOf?: string;
    includeWiki?: boolean;
    includeMemory?: boolean;
    includeConflicts?: boolean;
    includeHistory?: boolean;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (opts?.scope) qs.set("scope", opts.scope);
    if (opts?.asOf) qs.set("asOf", opts.asOf);
    if (opts?.includeWiki === false) qs.set("includeWiki", "0");
    if (opts?.includeMemory === false) qs.set("includeMemory", "0");
    if (opts?.includeConflicts === false) qs.set("includeConflicts", "0");
    if (opts?.includeHistory) qs.set("includeHistory", "1");
    if (opts?.limit) qs.set("limit", String(opts.limit));
    const q = qs.toString();
    return req<FederatedGraphResponse>(`/v1/graph${q ? `?${q}` : ""}`);
  },
};

export const changesApi = {
  brains: (opts?: { brain?: string; days?: number; q?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (opts?.brain && opts.brain !== "all") qs.set("brain", opts.brain);
    if (opts?.days) qs.set("days", String(opts.days));
    if (opts?.q?.trim()) qs.set("q", opts.q.trim());
    if (opts?.limit) qs.set("limit", String(opts.limit));
    const q = qs.toString();
    return req<BrainChangesResponse>(`/v1/brains/changes${q ? `?${q}` : ""}`);
  },
  repo: (repo: string, branch = "main", limit = 8) => {
    const qs = new URLSearchParams({ repo, branch, limit: String(limit) });
    return req<RepoChangesResponse>(`/v1/brains/repo-changes?${qs.toString()}`);
  },
};

export const brainExtraApi = {
  graph: (
    brainId: string,
    includeMemory = false,
    opts?: { asOf?: string; includeHistory?: boolean },
  ) => {
    const qs = new URLSearchParams();
    if (includeMemory) qs.set("includeMemory", "1");
    if (opts?.asOf) qs.set("asOf", opts.asOf);
    if (opts?.includeHistory) qs.set("includeHistory", "1");
    const q = qs.toString();
    return req<BrainGraphData>(
      `/v1/brains/${encodeURIComponent(brainId)}/graph${q ? `?${q}` : ""}`,
    );
  },
  gaps: (brainId: string, status: "open" | "all" = "open") =>
    req<{ brainId: string; canContribute: boolean; canManage: boolean; gaps: BrainGap[] }>(
      `/v1/brains/${encodeURIComponent(brainId)}/gaps?status=${status}`,
    ),
  addGap: (brainId: string, question: string) =>
    req<{ ok: true; gap: BrainGap }>(`/v1/brains/${encodeURIComponent(brainId)}/gaps`, {
      method: "POST",
      body: JSON.stringify({ question }),
    }),
  startGapPage: (brainId: string, gapId: string, title?: string) =>
    req<{ ok: true; pageId: string; proposalId: string; status: string }>(
      `/v1/brains/${encodeURIComponent(brainId)}/gaps/${encodeURIComponent(gapId)}/start-page`,
      { method: "POST", body: JSON.stringify(title ? { title } : {}) },
    ),
  dismissGap: (brainId: string, gapId: string) =>
    req<{ ok: true }>(
      `/v1/brains/${encodeURIComponent(brainId)}/gaps/${encodeURIComponent(gapId)}/dismiss`,
      { method: "POST" },
    ),
  trash: (brainId: string) =>
    req<{ brainId: string; canRestore: boolean; items: TrashItem[] }>(
      `/v1/brains/${encodeURIComponent(brainId)}/trash`,
    ),
  restoreArchived: (brainId: string, pageId: string) =>
    req<{ ok: true; pageId: string; revision: number }>(
      `/v1/brains/${encodeURIComponent(brainId)}/pages/${encodeURIComponent(pageId)}/restore-archived`,
      { method: "POST" },
    ),
};

// ---- Enterprise Admin: Workspaces, Governance Rules, Operate & Switches ----

export interface EnterpriseWorkspace {
  id: string;
  kind: "department" | "circle" | "account";
  label: string;
  parentId: string | null;
  group: "bl" | "cf";
  restricted: boolean;
  nda: boolean;
  sector: string;
  country: string;
  aiProcessing: "allowed" | "unknown" | "not allowed";
  status: "active" | "archived";
  createdAt: string;
  updatedAt: string;
}

export interface GovernanceRule {
  id: string;
  name: string;
  description: string;
  when: {
    actorType?: "any" | "human" | "agent";
    actorRoles?: string[];
    actions: string[];
    brainTypes?: string[];
    brainIds?: string[];
    hasFlags?: boolean;
  };
  effect: "require_review" | "require_two_approvers" | "block" | "allow_notify";
  message: string;
  status: "draft" | "monitor" | "enforced";
  version: number;
  updatedAt: string;
}

export interface OperateStatus {
  environment: string;
  tenantId: string;
  readiness: { ok: boolean; checks: Record<string, boolean | string> };
  switches: Record<string, { enabled: boolean; changedAt: number | null }>;
  pendingSwitchReenables: { switch: string; requestedAt: number }[];
  twoPersonReenable: boolean;
  ai: {
    enabled: boolean;
    model?: string;
    dailyBudgetTokens?: number;
    userDailyBudgetTokens?: number;
    reason?: string;
  };
  mcpExternal: {
    total: number;
    enabled: number;
    healthy: number;
    errored: number;
    avgLatencyMs: number | null;
    recentCalls: McpLog[];
  };
  mcpInbound: { active: number; revoked: number; totalCalls: number };
  rules: { total: number; enforced: number; monitor: number; draft: number };
  customWorkspaces: { total: number; departments: number; circles: number; accounts: number };
  generatedAt: string;
}

export const enterpriseApi = {
  workspaces: () => req<{ workspaces: EnterpriseWorkspace[] }>("/v1/admin/workspaces"),
  createWorkspace: (body: Record<string, unknown>) =>
    req<{ ok: true; workspace: EnterpriseWorkspace }>("/v1/admin/workspaces", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  archiveWorkspace: (id: string) =>
    req<{ ok: true }>(`/v1/admin/workspaces/${encodeURIComponent(id)}`, { method: "DELETE" }),
  rules: () => req<{ rules: GovernanceRule[] }>("/v1/admin/rules"),
  createRule: (body: Record<string, unknown>) =>
    req<{ ok: true; rule: GovernanceRule }>("/v1/admin/rules", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateRule: (id: string, body: Record<string, unknown>) =>
    req<{ ok: true; rule: GovernanceRule }>(`/v1/admin/rules/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  deleteRule: (id: string) =>
    req<{ ok: true }>(`/v1/admin/rules/${encodeURIComponent(id)}`, { method: "DELETE" }),
  simulateRule: (id: string, scenarios?: Record<string, unknown>[]) =>
    req<{
      ruleId: string;
      effect: string;
      evaluated: number;
      matched: number;
      wouldBlock: number;
      wouldRequireReview: number;
      wouldRequireTwoApprovers: number;
    }>(`/v1/admin/rules/${encodeURIComponent(id)}/simulate`, {
      method: "POST",
      body: JSON.stringify({ days: 14, ...(scenarios ? { scenarios } : {}) }),
    }),
  operate: () => req<OperateStatus>("/v1/admin/operate"),
  setSwitch: (sw: string, enabled: boolean) =>
    req<{ status: "applied" | "pending"; needs?: string }>("/v1/admin/switches", {
      method: "POST",
      body: JSON.stringify({ switch: sw, enabled }),
    }),
};

// ---- Scoped Personal Access Tokens (CLI & Local Stdio MCP) ----

export type ApiTokenScope =
  | "secondary.read"
  | "secondary.contribute"
  | "secondary.personal.write"
  | "secondary.mcp";

export interface ApiTokenRecord {
  id: string;
  label: string;
  hint: string;
  scopes: ApiTokenScope[];
  state: "active" | "revoked" | "expired";
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export const tokenApi = {
  list: () =>
    req<{
      availableScopes: ApiTokenScope[];
      maxTtlDays: number;
      tokens: ApiTokenRecord[];
    }>("/v1/me/tokens"),
  create: (body: { label: string; scopes: ApiTokenScope[]; expiresInDays: number }) =>
    req<{ ok: true; token: string; record: ApiTokenRecord }>("/v1/me/tokens", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  revoke: (id: string) =>
    req<{ ok: true }>(`/v1/me/tokens/${encodeURIComponent(id)}/revoke`, { method: "POST" }),
  revokeAll: () =>
    req<{ ok: true; revoked: number }>("/v1/me/tokens/revoke-all", {
      method: "POST",
      body: JSON.stringify({ confirm: true }),
    }),
};

// ---- Hybrid Enterprise Brain Memory (Hindsight TEMPR + Bi-Temporal + Mental Models) ----

export type MemoryBankType = "world" | "experience" | "observation" | "mental_model" | "directive";

export interface MemoryUnitView {
  id: string;
  bankType: MemoryBankType;
  text: string;
  context: string;
  occurredStart: string;
  occurredEnd: string | null;
  validAt: string;
  invalidAt: string | null;
  mentionedAt: string;
  recordedAt: string;
  sourceIds: string[];
  tags: string[];
  entities: string[];
  proofCount: number;
  confidence: number;
  recallCount: number;
  history: { at: string; previousText: string; reason: string }[];
  meta: Record<string, unknown>;
  status: "active" | "archived" | "superseded";
  supersededBy: string | null;
}

export interface MemoryEntityView {
  id: string;
  canonicalName: string;
  entityType: string;
  aliases: string[];
  mentionCount: number;
}

export interface MemoryConfigView {
  disposition: { skepticism: number; literalism: number; empathy: number };
  defenseMode: "redact" | "block";
  hindsight: {
    connected: boolean;
    url: string | null;
    bankId: string | null;
    secretHint: string | null;
    allowed: boolean;
    blockedReason?: string;
  };
  updatedAt: string | null;
}

export interface MemoryOverviewData {
  brainId: string;
  stats: {
    counts: Record<MemoryBankType, number>;
    entities: number;
    links: number;
    superseded: number;
  };
  config: MemoryConfigView;
  directives: MemoryUnitView[];
  mentalModels: MemoryUnitView[];
  observations: MemoryUnitView[];
  memories: MemoryUnitView[];
  entities: MemoryEntityView[];
  canContribute: boolean;
  canManage: boolean;
}

export interface MemoryRecallResponse {
  brainId: string;
  query: string;
  fusion: string;
  asOf: string | null;
  temporalWindow: { start: string; end: string; label: string } | null;
  armCounts: { semantic: number; bm25: number; graph: number; temporal: number; external: number };
  tokensUsed: number;
  truncated: boolean;
  results: {
    unit: MemoryUnitView;
    rrfScore: number;
    finalScore: number;
    strength: number;
    ranks: Record<string, number>;
    armScores: Record<string, number>;
    causalLinks: { fromId: string; toId: string; relation: string }[];
  }[];
  externalHindsight: {
    used: boolean;
    latencyMs: number | null;
    results: { id: string; text: string; type: string; context?: string }[];
  };
}

export interface MemoryReflectResponse {
  brainId: string;
  query: string;
  disposition: { skepticism: number; literalism: number; empathy: number };
  answer: string;
  basedOn: {
    directives: MemoryUnitView[];
    mentalModels: MemoryUnitView[];
    memories: {
      id: string;
      bankType: string;
      text: string;
      proofCount: number;
      ranks: Record<string, number>;
    }[];
    externalHindsightUsed: boolean;
  };
}

export interface MemoryConflictHintView {
  unitId: string;
  text: string;
  reason: string;
  similarity: number;
  superseded: boolean;
}

export interface MemoryCausalChainResponse {
  brainId: string;
  root: MemoryUnitView;
  upstream: { depth: number; relation: string; unit: MemoryUnitView }[];
  downstream: { depth: number; relation: string; unit: MemoryUnitView }[];
  edges: { fromId: string; toId: string; linkType: string; relation: string; weight: number }[];
}

export interface MemoryConflictPairView {
  id: string;
  reason: string;
  similarity: number;
  newer: MemoryUnitView;
  older: MemoryUnitView;
}

export interface FederatedMemoryRecallResponse {
  query: string;
  asOf: string | null;
  brainsSearched: { id: string; name: string }[];
  total: number;
  latencyMs: number;
  results: {
    brainId: string;
    brainName: string;
    unit: MemoryUnitView;
    rrfScore: number;
    finalScore: number;
    strength: number;
    ranks: Record<string, number>;
    armScores: Record<string, number>;
    causalLinks: { targetId: string; relation: string; weight: number }[];
  }[];
}

function makeIdemKey(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 16)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export const memoryApi = {
  overview: (brainId: string) =>
    req<MemoryOverviewData>(`/v1/brains/${encodeURIComponent(brainId)}/memory`),
  retain: (brainId: string, body: Record<string, unknown>, idempotencyKey?: string) =>
    req<{
      unit: MemoryUnitView;
      entities: string[];
      linksCreated: number;
      conflicts: MemoryConflictHintView[];
      supersededIds: string[];
      defense: { redactedTypes: string[]; strippedPersonal: number };
      externalHindsight: { mirrored: boolean; error?: string };
    }>(`/v1/brains/${encodeURIComponent(brainId)}/memory/retain`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey ?? makeIdemKey("ret") },
      body: JSON.stringify(body),
    }),
  recall: (brainId: string, body: Record<string, unknown>) =>
    req<MemoryRecallResponse>(`/v1/brains/${encodeURIComponent(brainId)}/memory/recall`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  recallAll: (body: { query: string; brains?: string[]; asOf?: string; limit?: number }) =>
    req<FederatedMemoryRecallResponse>("/v1/memory/recall", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  reflect: (brainId: string, body: Record<string, unknown>) =>
    req<MemoryReflectResponse & { processor?: "anthropic" | "deterministic" }>(
      `/v1/brains/${encodeURIComponent(brainId)}/memory/reflect`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    ),
  causalChain: (brainId: string, unitId: string, depth = 3) =>
    req<MemoryCausalChainResponse>(
      `/v1/brains/${encodeURIComponent(brainId)}/memory/causal/${encodeURIComponent(unitId)}?depth=${depth}`,
    ),
  timeline: (brainId: string, limit = 80) =>
    req<{
      brainId: string;
      brainName: string;
      canManage: boolean;
      items: MemoryUnitView[];
    }>(`/v1/brains/${encodeURIComponent(brainId)}/memory/timeline?limit=${limit}`),
  conflicts: (brainId: string) =>
    req<{
      brainId: string;
      brainName: string;
      canResolve: boolean;
      conflicts: MemoryConflictPairView[];
    }>(`/v1/brains/${encodeURIComponent(brainId)}/memory/conflicts`),
  resolveConflict: (brainId: string, olderId: string, newerId: string) =>
    req<{ ok: true; older: MemoryUnitView; newer: MemoryUnitView }>(
      `/v1/brains/${encodeURIComponent(brainId)}/memory/conflicts/resolve`,
      { method: "POST", body: JSON.stringify({ olderId, newerId }) },
    ),
  archiveUnit: (brainId: string, unitId: string) =>
    req<{ ok: true; unit: MemoryUnitView }>(
      `/v1/brains/${encodeURIComponent(brainId)}/memory/units/${encodeURIComponent(unitId)}`,
      { method: "DELETE" },
    ),
  restoreUnit: (brainId: string, unitId: string) =>
    req<{ ok: true; unit: MemoryUnitView }>(
      `/v1/brains/${encodeURIComponent(brainId)}/memory/units/${encodeURIComponent(unitId)}/restore`,
      { method: "POST", body: JSON.stringify({}) },
    ),
  consolidate: (brainId: string) =>
    req<{
      brainId: string;
      observationsCreated: number;
      observationsRefined: number;
      mentalModelsRefreshed: number;
      unitsProcessed: number;
    }>(`/v1/brains/${encodeURIComponent(brainId)}/memory/consolidate`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  addMentalModel: (brainId: string, body: { name: string; question: string }) =>
    req<{ mentalModel: MemoryUnitView }>(
      `/v1/brains/${encodeURIComponent(brainId)}/memory/mental-models`,
      {
        method: "POST",
        headers: { "Idempotency-Key": makeIdemKey("mm") },
        body: JSON.stringify(body),
      },
    ),
  addDirective: (brainId: string, body: { title?: string; text: string }) =>
    req<{ directive: MemoryUnitView }>(
      `/v1/brains/${encodeURIComponent(brainId)}/memory/directives`,
      {
        method: "POST",
        headers: { "Idempotency-Key": makeIdemKey("dir") },
        body: JSON.stringify(body),
      },
    ),
  updateConfig: (brainId: string, body: Record<string, unknown>) =>
    req<{
      config: MemoryConfigView;
      health?: { ok: boolean; status: number; latencyMs: number; detail?: string };
    }>(`/v1/brains/${encodeURIComponent(brainId)}/memory/config`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
};

// ---- Agent Beacon: Cross-Harness Telemetry, Threat Engine & Portable Skill Loop ----

export type BeaconSeverity = "info" | "low" | "medium" | "high" | "critical";
export type BeaconCandidateKind =
  | "workflow"
  | "correction"
  | "debugging_pattern"
  | "gotcha"
  | "convention";

export interface BeaconSessionView {
  sessionId: string;
  harness: string;
  title: string;
  repository: string | null;
  branch: string | null;
  authorId: string;
  eventCount: number;
  findingCount: number;
  highestSeverity: BeaconSeverity | null;
  totalTokensIn: number;
  totalTokensOut: number;
  startedAt: string;
  endedAt: string;
  ingestedAt: number;
  seeded: boolean;
  brainId?: string;
  brainLabel?: string;
}

export interface BeaconEventView {
  id: string;
  sessionId: string;
  sequence: number;
  timestamp: string;
  harness: string;
  collectionMethod: string;
  fidelity: string;
  action: string;
  category: string;
  status: "ok" | "error" | "denied";
  promptText: string | null;
  command: string | null;
  filePath: string | null;
  toolName: string | null;
  toolDescription: string | null;
  mcpServer: string | null;
  tokensIn: number;
  tokensOut: number;
  detail: string | null;
  redactedTypes: string[];
}

export interface BeaconFindingView {
  id: string;
  sessionId: string;
  ruleId: string;
  title: string;
  severity: BeaconSeverity;
  category: string;
  owaspLlm?: string;
  mitreAtlas?: string;
  reason: string;
  harness: string;
  eventIds: string[];
  evidence: string;
  detectedAt: string;
  brainId?: string;
  brainLabel?: string;
}

export interface BeaconCandidateView {
  id: string;
  sessionId: string | null;
  harness: string;
  kind: BeaconCandidateKind;
  title: string;
  applicability: string;
  body: string;
  tags: string[];
  evidenceEventIds: string[];
  confidence: number;
  status: "pending" | "approved" | "rejected";
  authorId: string;
  reviewerId: string | null;
  reviewedAt: number | null;
  memoryUnitId: string | null;
  createdAt: number;
  brainId?: string;
  brainLabel?: string;
  canDecide?: boolean;
}

export interface BeaconSkillExport {
  ok: true;
  brainId: string;
  brainLabel: string;
  memoryId: string;
  slug: string;
  path: string;
  content: string;
}

export interface BeaconOverviewResponse {
  engine: {
    rustWasm: boolean;
    version: number;
    rulesActive: number;
    standards: string[];
  };
  counts: {
    sessions: number;
    findings: number;
    highOrCritical: number;
    pendingCandidates: number;
    approvedCandidates: number;
    mcpPoisonedTools: number;
    harnesses: { name: string; count: number }[];
  };
  brains: {
    id: string;
    label: string;
    personal: boolean;
    canContribute: boolean;
    canDecide: boolean;
    sessionCount: number;
    findingCount: number;
    pendingCandidates: number;
  }[];
  sessions: BeaconSessionView[];
  findings: BeaconFindingView[];
  candidates: BeaconCandidateView[];
  mcpPoisonAlerts: {
    connectionId: string;
    connectionName: string;
    toolName: string;
    ruleId: string;
    severity: string;
    reason: string;
  }[];
}

export interface BeaconSessionDetailResponse {
  brainId: string;
  brainLabel: string;
  canContribute: boolean;
  canDecide: boolean;
  session: BeaconSessionView;
  events: BeaconEventView[];
  findings: BeaconFindingView[];
  candidates: BeaconCandidateView[];
}

export interface BeaconScanResponse {
  ok: true;
  rustWasm: boolean;
  eventsScanned: number;
  toolsScanned: number;
  findings: BeaconFindingView[];
  poisonedTools: {
    toolName: string;
    poisoned: boolean;
    ruleId: string | null;
    severity: string | null;
    reason: string | null;
  }[];
  redactedTypes: string[];
  distilledPreview: {
    kind: BeaconCandidateKind;
    title: string;
    applicability: string;
    body: string;
    tags: string[];
    confidence: number;
  } | null;
}

export const beaconApi = {
  overview: () => req<BeaconOverviewResponse>("/v1/beacon/overview"),
  sessionDetail: (brainId: string, sessionId: string) =>
    req<BeaconSessionDetailResponse>(
      `/v1/brains/${encodeURIComponent(brainId)}/beacon/sessions/${encodeURIComponent(sessionId)}`,
    ),
  distillSession: (
    brainId: string,
    sessionId: string,
    body?: { title?: string; applicability?: string; body?: string; kind?: BeaconCandidateKind },
  ) =>
    req<{ ok: true; candidate: BeaconCandidateView }>(
      `/v1/brains/${encodeURIComponent(brainId)}/beacon/sessions/${encodeURIComponent(sessionId)}/distill`,
      { method: "POST", body: JSON.stringify(body ?? {}) },
    ),
  reviewCandidate: (
    brainId: string,
    candidateId: string,
    decision: "approve" | "reject",
    edits?: { title?: string; applicability?: string; body?: string },
  ) =>
    req<{
      ok: true;
      candidate: BeaconCandidateView;
      memoryUnitId: string | null;
      skill: { slug: string; path: string; content: string } | null;
    }>(
      `/v1/brains/${encodeURIComponent(brainId)}/beacon/candidates/${encodeURIComponent(candidateId)}/review`,
      { method: "POST", body: JSON.stringify({ decision, ...(edits ?? {}) }) },
    ),
  scan: (body: { jsonl?: string; events?: unknown[]; tools?: unknown[] }) =>
    req<BeaconScanResponse>("/v1/beacon/scan", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  ingest: (
    brainId: string,
    body: {
      jsonl?: string;
      events?: unknown[];
      harness?: string;
      title?: string;
      repository?: string;
      branch?: string;
    },
  ) =>
    req<{
      ok: true;
      session: BeaconSessionView;
      eventsIngested: number;
      findings: BeaconFindingView[];
      redactedTypes: string[];
    }>(`/v1/brains/${encodeURIComponent(brainId)}/beacon/ingest`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  exportSkill: (brainId: string, memoryId: string) =>
    req<BeaconSkillExport>(
      `/v1/brains/${encodeURIComponent(brainId)}/beacon/skills/${encodeURIComponent(memoryId)}`,
    ),
};

// ---- Centralized Enterprise Skills Platform & SOUL Bridge ----

export type SkillStatus = "suggested" | "published" | "archived";
export type SkillVisibility = "personal_only" | "department_private" | "company_approved";
export type SkillCategory =
  | "rfp_bid"
  | "engineering"
  | "legal_compliance"
  | "finance_ops"
  | "delivery"
  | "sales"
  | "hr_people"
  | "brand_marketing"
  | "security"
  | "workflow";

export interface SkillEvalCheckView {
  id: string;
  rule: string;
  severity: "critical" | "high" | "medium";
  sourceRef: string;
  patternHint?: string;
}

export interface SkillDriftView {
  drifted: boolean;
  detectedAt: number | null;
  changedPages: { id: string; title: string; fromRev: number; toRev: number }[];
  addedDirectives: { id: string; title: string }[];
  summary: string | null;
}

export interface SkillSoulPushView {
  pushedAt: number;
  targetPlatform: string;
  externalId: string | null;
  versionPushed: string;
  status: "synced_remote" | "synced_local_mcp" | "failed";
  signatureAlg: string;
  receiptId: string;
  lastError?: string | null;
}

export interface SkillRecordView {
  id: string;
  slug: string;
  name: string;
  summary: string;
  departmentId: string;
  departmentLabel: string;
  category: SkillCategory;
  status: SkillStatus;
  visibility: SkillVisibility;
  version: string;
  impactScore: number;
  repetitiveSignal: {
    useCaseTitle: string;
    occurrences: number;
    weeklyHoursSaved: number;
    pagesCount: number;
    directivesCount: number;
    memoriesCount: number;
    gapsCount: number;
    beaconCount: number;
    sourceApps: string[];
    evidenceSummary: string;
  };
  rainmakerId: string;
  rainmakerName: string;
  skillMd: string;
  evalChecks: SkillEvalCheckView[];
  provenance: {
    sourceBrainId: string;
    sourceRevisionHash: string;
    wikiPages: { id: string; title: string; revision: number }[];
    directives: { id: string; title: string }[];
    memoryIds: string[];
    beaconIds: string[];
    memoryDefenseClean: boolean;
    ndaExcluded: boolean;
  };
  soulPush: SkillSoulPushView | null;
  invocations: number;
  distinctPeers: number;
  lastInvokedAt: number | null;
  approvedBy: string | null;
  approvedAt: number | null;
  createdAt: number;
  updatedAt: number;
  drift: SkillDriftView;
  canDecide: boolean;
  canContribute: boolean;
  brainType: string;
  ndaLocked: boolean;
}

export interface SkillRunView {
  id: string;
  skillId: string;
  skillSlug: string;
  skillName: string;
  departmentId?: string;
  departmentLabel?: string;
  channel: "mcp" | "web" | "api" | "soul_platform";
  agentClient: string;
  taskSummary: string;
  evalPassed: boolean;
  outcome: "completed" | "drift_warning" | "guardrail_flagged";
  createdAt: number;
}

export interface SkillsRegistryResponse {
  generatedAt: string;
  summary: {
    published: number;
    suggested: number;
    drifted: number;
    totalSkills: number;
    totalInvocations: number;
    weeklyHoursSaved: number;
    admittedDepartments: number;
    strictDepartmentIsolation: boolean;
  };
  departments: {
    id: string;
    label: string;
    type: string;
    restricted: boolean;
    nda: boolean;
    canContribute: boolean;
    canDecide: boolean;
    publishedCount: number;
    suggestedCount: number;
    driftedCount: number;
  }[];
  skills: SkillRecordView[];
  recentRuns: SkillRunView[];
  platform: {
    mcpEndpoint: string;
    mcpTools: string[];
    soulPlatformUrl: string | null;
    soulBridgeMode: "hybrid_remote_and_mcp" | "central_mcp_ready";
    strictDepartmentIsolation: boolean;
    canAdminConfig: boolean;
    enterpriseIntegrations: {
      soulEnterpriseGraphApps: number;
      m365GroupAclSupported: boolean;
      googleWorkspaceConnectorReady: boolean;
      euSovereignDo: boolean;
      antiSurveillanceEnforced: boolean;
    };
  };
}

export interface SkillDetailResponse {
  brain: {
    id: string;
    label: string;
    type: string;
    canDecide: boolean;
    ndaLocked: boolean;
  };
  skill: SkillRecordView;
  drift: SkillDriftView;
  runs: SkillRunView[];
  liveDirectives: { id: string; title: string; text: string; active: boolean }[];
  soulPayload: Record<string, unknown>;
}

export interface SkillExecuteResponse {
  ok: true;
  brainId: string;
  departmentLabel: string;
  skill: SkillRecordView;
  run: SkillRunView | null;
  drift: SkillDriftView;
  preflight: {
    passed: boolean;
    results: {
      id: string;
      rule: string;
      severity: string;
      status: "pass" | "warning";
      note: string;
    }[];
  };
  directives: { id: string; title: string; text: string; active: boolean }[];
  recalledMemories: {
    id: string;
    bankType: string;
    text: string;
    context: string;
    confidence: number;
    score: number;
  }[];
}

export const skillsApi = {
  registry: (opts?: { status?: string; department?: string }) => {
    const qs = new URLSearchParams();
    if (opts?.status && opts.status !== "all") qs.set("status", opts.status);
    if (opts?.department && opts.department !== "all") qs.set("department", opts.department);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return req<SkillsRegistryResponse>(`/v1/skills/registry${suffix}`);
  },
  detail: (brainId: string, skillId: string) =>
    req<SkillDetailResponse>(
      `/v1/brains/${encodeURIComponent(brainId)}/skills/${encodeURIComponent(skillId)}`,
    ),
  mine: (
    brainId: string,
    body?: {
      useCaseTitle?: string;
      summary?: string;
      category?: SkillCategory;
      instructions?: string;
      sourceApps?: string[];
    },
  ) =>
    req<{ ok: true; brainId: string; createdCount: number; created: SkillRecordView[] }>(
      `/v1/brains/${encodeURIComponent(brainId)}/skills/mine`,
      { method: "POST", body: JSON.stringify(body ?? {}) },
    ),
  publish: (
    brainId: string,
    skillId: string,
    body?: { visibility?: SkillVisibility; skillMd?: string },
  ) =>
    req<{
      ok: true;
      skill: SkillRecordView;
      soulPush: SkillSoulPushView;
      soulPayload: Record<string, unknown>;
    }>(`/v1/brains/${encodeURIComponent(brainId)}/skills/${encodeURIComponent(skillId)}/publish`, {
      method: "POST",
      body: JSON.stringify(body ?? {}),
    }),
  syncDrift: (brainId: string, skillId: string) =>
    req<{
      ok: true;
      skill: SkillRecordView;
      soulPush: SkillSoulPushView;
      soulPayload: Record<string, unknown>;
    }>(
      `/v1/brains/${encodeURIComponent(brainId)}/skills/${encodeURIComponent(skillId)}/sync-drift`,
      { method: "POST", body: "{}" },
    ),
  archive: (brainId: string, skillId: string) =>
    req<{ ok: true; id: string; status: string }>(
      `/v1/brains/${encodeURIComponent(brainId)}/skills/${encodeURIComponent(skillId)}/archive`,
      { method: "POST", body: "{}" },
    ),
  execute: (brainId: string, skillId: string, body: { task: string; agentClient?: string }) =>
    req<SkillExecuteResponse>(
      `/v1/brains/${encodeURIComponent(brainId)}/skills/${encodeURIComponent(skillId)}/execute`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  soulIngest: (
    brainId: string,
    body: {
      sourceApp: string;
      title: string;
      content: string;
      bankType?: "world" | "experience";
      relationships?: string[];
      sourceAclGroups?: string[];
      autoMine?: boolean;
    },
  ) =>
    req<{
      ok: true;
      brainId: string;
      sourceApp: string;
      memoryUnitId: string;
      redactedTypes: string[];
      suggestedSkill: SkillRecordView | null;
    }>(`/v1/brains/${encodeURIComponent(brainId)}/soul/ingest`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateConfig: (body: { strictDepartmentIsolation?: boolean; soulPlatformUrl?: string | null }) =>
    req<{
      ok: true;
      strictDepartmentIsolation: boolean;
      soulPlatformUrl: string | null;
    }>("/v1/admin/skills/config", {
      method: "POST",
      body: JSON.stringify(body),
    }),
};
