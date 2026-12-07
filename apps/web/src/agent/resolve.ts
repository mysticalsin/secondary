// Resolving data for GenUI cards + Adaptive Home API clients.
// Requests are cached briefly by key so ten cards on one brain make one request. Errors are never cached.
import type {
  ActiveLensId,
  AgentNode,
  DomainLensId,
  UserKnowledgeProfile,
} from "@secondary/contracts/agent-ui";
import { useCallback, useEffect, useState } from "react";
import { ApiError, request } from "../api";
import { insightsApi } from "../insights/api";
import type { InsightQuery, Insights } from "../insights/types";
import { useApp } from "../state";

const TTL = 20_000;
const cache = new Map<string, { at: number; p: Promise<unknown> }>();
const values = new Map<string, { at: number; v: unknown }>();

export function cached<T>(key: string, load: () => Promise<T>, fresh = false): Promise<T> {
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < TTL) return hit.p as Promise<T>;
  const p = load().then((v) => {
    values.set(key, { at: Date.now(), v });
    return v;
  });
  cache.set(key, { at: Date.now(), p });
  p.catch(() => {
    if (cache.get(key)?.p === p) cache.delete(key);
  });
  return p;
}

/** Synchronously seed the resolve cache from /v1/agent/adaptive-home's hydrated bundle (0 waterfalls, 0 flashes!). */
export function seedResolveCache(entries: Record<string, unknown> | undefined): void {
  if (!entries) return;
  const now = Date.now();
  for (const [k, v] of Object.entries(entries)) {
    if (v === undefined || v === null) continue;
    values.set(k, { at: now, v });
    cache.set(k, { at: now, p: Promise.resolve(v) });
  }
}

export function peekResolveCache<T>(key: string): T | null {
  const hit = values.get(key);
  if (!hit || Date.now() - hit.at >= TTL) return null;
  return hit.v as T;
}

export const clearResolveCache = (): void => {
  cache.clear();
  values.clear();
};

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { credentials: "same-origin" });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg =
      data && typeof data === "object" && "reason" in data
        ? String((data as { reason: unknown }).reason)
        : `HTTP ${res.status}`;
    throw new ApiError(res.status, msg, data);
  }
  return data as T;
}

/** One request for every card of a brain: options that match the defaults are left out of the key. */
export function insightsOf(brain: string, o: InsightQuery = {}): Promise<Insights> {
  const opts: InsightQuery = {};
  if (o.q) opts.q = o.q;
  if (o.mode && o.mode !== "relevance") opts.mode = o.mode;
  if (o.window && o.window !== "30d") opts.window = o.window;
  if (o.focus) opts.focus = o.focus;
  return cached(
    `insights|${brain}|${opts.q ?? ""}|${opts.mode ?? ""}|${opts.window ?? ""}|${opts.focus ?? ""}`,
    () => insightsApi.insights(brain, opts),
  );
}

// ---- Adaptive GenUI data types & cached fetchers ----

export interface AdaptiveHomeResponse {
  profile: UserKnowledgeProfile;
  lens: DomainLensId;
  activeLens: ActiveLensId;
  secondaryLens?: ActiveLensId | null;
  hybrid?: boolean;
  title: string;
  program: string;
  tree: AgentNode | null;
  brains: {
    id: string;
    name: string;
    type: string;
    template: string;
    pages: number;
    health: number;
    pending: number;
    gaps: number;
  }[];
  recentChanges: {
    brainId: string;
    brainName: string;
    pageId: string;
    title: string;
    type: string;
    updatedAt: string;
  }[];
  hydrated?: Record<string, unknown>;
  timingMs?: { profile: number; hydrate: number; total: number };
  generatedAt: string;
}

export interface StatusStripData {
  scope: string;
  brains: number;
  pages: number;
  avgHealth: number;
  pendingReviews: number;
  openRisks: number;
  openCommitments: number;
  recentDecisions: number;
  openGaps: number;
  mcpCount: number;
}

export interface FactBoardItem {
  key: string;
  brainId: string;
  brainName: string;
  kind: "risk" | "decision" | "commitment";
  title: string;
  status: string;
  owner: string | null;
  due: string | null;
  severity: string | null;
  confidence: number;
  verified: boolean;
  validAt: string;
}

export interface CollectionFeedItem {
  brainId: string;
  brainName: string;
  pageId: string;
  title: string;
  summary: string;
  type: string;
  revision: number;
  updatedAt: string;
}

export interface KnowledgeGapItem {
  id: string;
  kind: "unanswered_query" | "missing_collection";
  brainId: string;
  brainName: string;
  question: string;
  hits: number;
  lastAt: string;
}

export interface RadarSeries {
  brainId: string;
  name: string;
  axes: { key: string; label: string; value: number }[];
}

export interface RadarData {
  primary: RadarSeries;
  compare: RadarSeries | null;
}

export interface ActionQueueItem {
  id: string;
  priority: "urgent" | "high" | "normal";
  kind: "review" | "risk" | "gap" | "health" | "mcp";
  title: string;
  detail: string;
  brainId: string | null;
  brainName: string | null;
  href: string;
  ageAt: string | null;
}

export interface TopicCloudItem {
  topic: string;
  count: number;
  brains: string[];
}

export interface HealthMatrixRow {
  brainId: string;
  name: string;
  type: string;
  pages: number;
  health: number;
  freshness: number;
  evidence: number;
  confidence: number;
  coverage: number;
  pendingReviews: number;
  openGaps: number;
  openRisks: number;
}

export interface McpFeedData {
  connection: {
    id: string;
    name: string;
    description: string;
    url: string;
    scope: "personal" | "brain" | "tenant";
    lastStatus: "idle" | "ok" | "error";
    lastLatencyMs: number | null;
    lastSyncAt: string | null;
    lastError: string | null;
    discoveredTools: { name: string; description?: string }[];
    discoveredResources: { uri: string; name: string }[];
  };
  recipes: {
    id: string;
    name: string;
    targetBrain: string;
    lastStatus: string;
    lastRunAt: number | null;
  }[];
  logs: {
    id: number;
    action: string;
    toolOrUri: string;
    status: string;
    latencyMs: number;
    itemsStored: number;
    at: string;
  }[];
}

export const leafKeys = {
  status: (scope = "all") => `status|${scope}`,
  facts: (category: string, brain?: string, limit = 12) => {
    const q = new URLSearchParams({ category, limit: String(limit) });
    if (brain) q.set("brain", brain);
    return `facts|${q.toString()}`;
  },
  collection: (collection: string, brain?: string, limit = 10) => {
    const q = new URLSearchParams({ collection, limit: String(limit) });
    if (brain) q.set("brain", brain);
    return `col|${q.toString()}`;
  },
  gaps: (brain?: string, limit = 10) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (brain) q.set("brain", brain);
    return `gaps|${q.toString()}`;
  },
  radar: (brain: string, compareBrain?: string) => {
    const q = new URLSearchParams({ brain });
    if (compareBrain) q.set("compareBrain", compareBrain);
    return `radar|${q.toString()}`;
  },
  mcpFeed: (connectionId: string, limit = 8) => `mcpfeed|${connectionId}|${limit}`,
  actions: (scope = "all", limit = 6) => {
    const q = new URLSearchParams({ scope, limit: String(limit) });
    return `actions|${q.toString()}`;
  },
  topics: (brain?: string, limit = 16) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (brain) q.set("brain", brain);
    return `topics|${q.toString()}`;
  },
  matrix: (scope = "all", limit = 12) => {
    const q = new URLSearchParams({ scope, limit: String(limit) });
    return `matrix|${q.toString()}`;
  },
  memoryPulse: (brain?: string, limit = 8) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (brain) q.set("brain", brain);
    return `mempulse|${q.toString()}`;
  },
  excomBrief: (focus: "all" | "risks" | "conflicts" | "decisions" = "all", limit = 6) => {
    const q = new URLSearchParams({ focus, limit: String(limit) });
    return `excom-brief|${q.toString()}`;
  },
  questions: (brain?: string) => `questions|${brain ?? ""}`,
};

export interface ExcomKpis {
  portfolioHealth: number;
  brainsCount: number;
  exposedBrains: number;
  openRisks: number;
  truthConflicts: number;
  pendingReviews: number;
  knowledgeGaps: number;
  decisionsTracked: number;
  driftingDecisions: number;
  uncorroboratedClaims: number;
}

export interface ExcomExposureItem {
  brainId: string;
  brainName: string;
  brainType: string;
  health: number;
  pages: number;
  risks: number;
  conflicts: number;
  gaps: number;
  pending: number;
  exposureScore: number;
  severity: "critical" | "elevated" | "watch" | "healthy";
  reasons: string[];
}

export interface ExcomConflictUnit {
  id: string;
  text: string;
  bankType: string;
  validAt: string;
  occurredStart: string;
  proofCount: number;
  confidence: number;
}

export interface ExcomConflictItem {
  id: string;
  brainId: string;
  brainName: string;
  reason: string;
  similarity: number;
  newer: ExcomConflictUnit;
  older: ExcomConflictUnit;
}

export interface ExcomFactItem {
  key: string;
  brainId: string;
  brainName: string;
  title: string;
  status: string;
  severity: string | null;
  owner: string | null;
  due: string | null;
  confidence: number;
  verified: boolean;
  validAt: string;
}

export interface ExcomDecisionItem {
  id: string;
  source: "memory" | "wiki";
  brainId: string;
  brainName: string;
  title: string;
  text: string;
  status: string;
  owner: string | null;
  validAt: string;
  recordedAt: string;
  proofCount: number;
  confidence: number;
  drift: boolean;
  driftReason: string | null;
  tags: string[];
}

export interface ExcomBlindSpotItem {
  id: string;
  kind: "gap" | "uncorroborated";
  brainId: string;
  brainName: string;
  title: string;
  detail: string;
  ageDays: number;
}

export interface ExcomBriefData {
  focus: "all" | "risks" | "conflicts" | "decisions";
  generatedAt: string;
  kpis: ExcomKpis;
  exposureRadar: ExcomExposureItem[];
  truthConflicts: ExcomConflictItem[];
  strategicRisks: ExcomFactItem[];
  openCommitments: ExcomFactItem[];
  decisionLedger: ExcomDecisionItem[];
  blindSpots: ExcomBlindSpotItem[];
  guardrails: {
    aiRestrictedBrains: number;
    ndaScopedBrains: number;
    activeDirectives: number;
    writableBrains: { id: string; name: string; type: string }[];
  };
}

export interface ExcomStressTestResult {
  proposal: string;
  asOf: string | null;
  verdict: "ready" | "caution" | "needs_alignment";
  confidence: number;
  summary: string;
  supporting: {
    brainId: string;
    brainName: string;
    unitId: string;
    bankType: string;
    text: string;
    proofCount: number;
    confidence: number;
    validAt: string;
    score: number;
    arms: string[];
  }[];
  conflicts: {
    brainId: string;
    brainName: string;
    unitId: string;
    text: string;
    bankType: string;
    reason: string;
    similarity: number;
    validAt: string;
    proofCount: number;
  }[];
  risks: {
    brainId: string;
    brainName: string;
    title: string;
    severity: string | null;
    status: string;
    owner: string | null;
  }[];
  directives: {
    brainId: string;
    brainName: string;
    unitId: string;
    text: string;
    relevant: boolean;
  }[];
  blindSpots: {
    brainId: string;
    brainName: string;
    kind: "gap" | "weak_evidence";
    text: string;
  }[];
  recommendedNextSteps: string[];
  brainsEvaluated: { id: string; name: string; type: string }[];
  latencyMs: number;
}

export interface ExcomRecordDecisionResult {
  brainId: string;
  brainName: string;
  unit: {
    id: string;
    bankType: string;
    text: string;
    context: string;
    validAt: string;
    recordedAt: string;
    tags: string[];
    entities: string[];
    proofCount: number;
    confidence: number;
    meta: Record<string, unknown>;
    status: string;
  };
  conflicts: { unitId: string; text: string; reason: string; superseded: boolean }[];
  defense: { clean: boolean; matchedTypes: string[]; strippedPersonal: number };
}

export interface MemoryPulseItem {
  id: string;
  brainId: string;
  brainName: string;
  bankType: "mental_model" | "observation" | "world" | "experience" | "directive";
  title: string;
  text: string;
  proofCount: number;
  confidence: number;
  occurredStart: string;
  entities: string[];
}

export interface MemoryHealthSummary {
  score: number;
  status: "healthy" | "degraded" | "critical";
  threshold: number;
  needsRemediation: boolean;
  breakdown: {
    consistency: number;
    consolidation: number;
    corroboration: number;
    coverage: number;
  };
  issues: {
    unresolvedConflicts: number;
    unconsolidatedBrains: number;
    uncorroboratedFacts: number;
    missingDirectivesBrains: number;
    openGaps: number;
    emptyMemoryBrains: number;
  };
}

export interface MemoryRemediationStep {
  id: string;
  priority: "critical" | "high" | "medium";
  category: "conflicts" | "consolidate" | "corroborate" | "directives" | "gaps" | "bootstrap";
  title: string;
  reason: string;
  impactPts: number;
  brainId: string;
  brainName: string;
  actionLabel: string;
  actionType: "consolidate" | "link";
  href: string;
}

export interface MemoryPulseData {
  totals: {
    mentalModels: number;
    observations: number;
    memories: number;
    entities: number;
    directives: number;
  };
  health?: MemoryHealthSummary;
  remediationPlan?: MemoryRemediationStep[];
  items: MemoryPulseItem[];
}

export const adaptiveHomeApi = {
  home: async (lens: DomainLensId = "auto", lang: "en" | "fr" = "en") => {
    const res = await getJson<AdaptiveHomeResponse>(
      `/v1/agent/adaptive-home?lens=${encodeURIComponent(lens)}&lang=${lang}`,
    );
    seedResolveCache(res.hydrated);
    return res;
  },
  profile: (lang: "en" | "fr" = "en") =>
    cached(`profile|${lang}`, () =>
      getJson<UserKnowledgeProfile>(`/v1/agent/profile?lang=${lang}`),
    ),
  status: (scope = "all") =>
    cached(leafKeys.status(scope), () =>
      getJson<StatusStripData>(`/v1/agent/data/status?scope=${encodeURIComponent(scope)}`),
    ),
  facts: (category: string, brain?: string, limit = 12) => {
    const q = new URLSearchParams({ category, limit: String(limit) });
    if (brain) q.set("brain", brain);
    return cached(leafKeys.facts(category, brain, limit), () =>
      getJson<{ category: string; total: number; items: FactBoardItem[] }>(
        `/v1/agent/data/facts?${q.toString()}`,
      ),
    );
  },
  collection: (collection: string, brain?: string, limit = 10) => {
    const q = new URLSearchParams({ collection, limit: String(limit) });
    if (brain) q.set("brain", brain);
    return cached(leafKeys.collection(collection, brain, limit), () =>
      getJson<{ collection: string; items: CollectionFeedItem[] }>(
        `/v1/agent/data/collection?${q.toString()}`,
      ),
    );
  },
  gaps: (brain?: string, limit = 10) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (brain) q.set("brain", brain);
    return cached(leafKeys.gaps(brain, limit), () =>
      getJson<{ items: KnowledgeGapItem[] }>(`/v1/agent/data/gaps?${q.toString()}`),
    );
  },
  radar: (brain: string, compareBrain?: string) => {
    const q = new URLSearchParams({ brain });
    if (compareBrain) q.set("compareBrain", compareBrain);
    return cached(leafKeys.radar(brain, compareBrain), () =>
      getJson<RadarData>(`/v1/agent/data/radar?${q.toString()}`),
    );
  },
  mcpFeed: (connectionId: string, limit = 8) =>
    cached(leafKeys.mcpFeed(connectionId, limit), () =>
      getJson<McpFeedData>(`/v1/agent/data/mcp/${encodeURIComponent(connectionId)}?limit=${limit}`),
    ),
  actions: (scope = "all", limit = 6) => {
    const q = new URLSearchParams({ scope, limit: String(limit) });
    return cached(leafKeys.actions(scope, limit), () =>
      getJson<{ scope: string; items: ActionQueueItem[] }>(
        `/v1/agent/data/actions?${q.toString()}`,
      ),
    );
  },
  topics: (brain?: string, limit = 16) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (brain) q.set("brain", brain);
    return cached(leafKeys.topics(brain, limit), () =>
      getJson<{ brainId: string | null; items: TopicCloudItem[] }>(
        `/v1/agent/data/topics?${q.toString()}`,
      ),
    );
  },
  matrix: (scope = "all", limit = 12) => {
    const q = new URLSearchParams({ scope, limit: String(limit) });
    return cached(leafKeys.matrix(scope, limit), () =>
      getJson<{ scope: string; items: HealthMatrixRow[] }>(`/v1/agent/data/matrix?${q.toString()}`),
    );
  },
  memoryPulse: (brain?: string, limit = 8) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (brain) q.set("brain", brain);
    return cached(leafKeys.memoryPulse(brain, limit), () =>
      getJson<MemoryPulseData>(`/v1/agent/data/memory-pulse?${q.toString()}`),
    );
  },
  excomBrief: (focus: "all" | "risks" | "conflicts" | "decisions" = "all", limit = 6) => {
    const q = new URLSearchParams({ focus, limit: String(limit) });
    return cached(leafKeys.excomBrief(focus, limit), () =>
      getJson<ExcomBriefData>(`/v1/agent/data/excom-brief?${q.toString()}`),
    );
  },
};

export const excomApi = {
  brief: (focus: "all" | "risks" | "conflicts" | "decisions" = "all", limit = 10) => {
    const q = new URLSearchParams({ focus, limit: String(limit) });
    return request<ExcomBriefData>("GET", `/v1/agent/data/excom-brief?${q.toString()}`);
  },
  stressTest: (input: { proposal: string; brainIds?: string[]; asOf?: string }) =>
    request<ExcomStressTestResult>("POST", "/v1/agent/excom/stress-test", input),
  recordDecision: (
    input: {
      brainId: string;
      title: string;
      decision: string;
      rationale?: string;
      owner?: string;
      reviewDate?: string;
      tags?: string[];
      causedByUnitId?: string;
      autoSupersede?: boolean;
      acknowledgedFlags?: boolean;
    },
    idempotencyKey?: string,
  ) =>
    request<ExcomRecordDecisionResult>(
      "POST",
      "/v1/agent/excom/decisions",
      input,
      idempotencyKey ? { idempotencyKey } : undefined,
    ),
};

export interface Resolved<T> {
  data: T | null;
  error: string | null;
  status: number | null;
  loading: boolean;
  retry: () => void;
}

export function useResolved<T>(key: string, load: () => Promise<T>): Resolved<T> {
  const { epoch } = useApp();
  const [st, setSt] = useState<{
    data: T | null;
    error: string | null;
    status: number | null;
    loading: boolean;
  }>(() => {
    const initial = peekResolveCache<T>(key);
    return initial !== null
      ? { data: initial, error: null, status: null, loading: false }
      : { data: null, error: null, status: null, loading: true };
  });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const initial = peekResolveCache<T>(key);
    if (initial !== null && tick === 0) {
      setSt({ data: initial, error: null, status: null, loading: false });
      return () => {
        live = false;
      };
    }
    setSt((s) => (s.data ? s : { ...s, loading: true }));
    load().then(
      (data) => live && setSt({ data, error: null, status: null, loading: false }),
      (e: unknown) =>
        live &&
        setSt({
          data: null,
          error: e instanceof Error ? e.message : "error",
          status: e instanceof ApiError ? e.status : null,
          loading: false,
        }),
    );
    return () => {
      live = false;
    };
  }, [key, epoch, tick]);
  const retry = useCallback(() => {
    clearResolveCache();
    setTick((n) => n + 1);
  }, []);
  return { ...st, retry };
}
