// Fast, fail-closed, viewer-scoped GenUI data resolvers and zero-waterfall Adaptive Home endpoint.
// Every number, fact, collection page, gap, radar score, action, topic, health matrix row, and MCP
// feed item is resolved live on the server strictly for the authenticated caller's admitted view
// and source ACLs — hydrated in ONE round-trip with Server-Timing telemetry.

import { Hono } from "hono";
import {
  type ActiveLensId,
  type AgentNode,
  type BrainRef,
  CollectionKey,
  DomainLens,
  type DomainLensId,
  FactCategory,
  lockTree,
  McpConnId,
  planAdaptiveHome,
  STATUS_SCOPES,
  viewOfProgram,
} from "../../../../packages/contracts/src/agent-ui/index.ts";
import {
  ACTIVITY_DAYS,
  brainCoverage,
  buildFlow,
  buildHealth,
  type PageIn,
} from "../brains/insights.ts";
import { DAY, TEMPLATES } from "../brains/model.ts";
import { admittedBrainParams, type Brain } from "../brains/open.ts";
import { SKIP_TYPES, seeBrains } from "../brains/shared.ts";
import { mapBatchedSettled } from "../lib/batch.ts";
import { withFastCache } from "../lib/fast-cache.ts";
import { rustEngineInfo, rustScoreMemoryHealth } from "../lib/rust.ts";
import {
  authorizedMcpConnections,
  authorizedRecipesAndLogsForConnection,
  presentConnection,
} from "../mcp-hub/routes.ts";
import { filterReadableUnits } from "../memory/routes.ts";
import type { AppEnv } from "../types.ts";
import { bad, type C, notFound, sess } from "../ux/util.ts";
import { canGlobal, filterMarkdown, readableMany } from "../wiki/routes.ts";
import { citationsOf, kindOfSubject, summaryOf, titleOfSubject } from "../wiki/text.ts";
import { type ExcomFocus, resolveExcomBriefFromSnap } from "./excom.ts";
import {
  buildProfileSnapshot,
  buildProfileSnapshotFast,
  extractTopicsFromSeen,
  type ProfileSnapshot,
} from "./profile.ts";
import { admittedBrains } from "./turn.ts";

const BIZ_BRAIN_RE = /\b(bid|sales|commercial|offer|pre-?sales|marketing|demand|pipeline)\b/i;
const DEL_BRAIN_RE = /\b(deliver|programme|project|quality|escal|ops|rollout|execution)\b/i;
const CLI_BRAIN_RE = /\b(account|client|customer|key-?account|partner|compte)\b/i;
const ENG_BRAIN_RE =
  /\b(engineer|tech|arch|practice|method|platform|studio|lab|craft|playbook|cloud|ai|data)\b/i;

const NAMED_SCOPES = new Set<string>(STATUS_SCOPES);

const pageIn = (p: {
  id: string;
  type: string;
  title: string;
  summary: string;
  markdown: string;
  createdAt: number;
  updatedAt: number;
}): PageIn => ({
  id: p.id,
  type: p.type,
  title: p.title,
  summary: p.summary,
  markdown: p.markdown,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
});

function pickScopeBrains<
  T extends { param: string; personal: boolean; label: string; facts: { type: string } },
>(brains: readonly T[], scope: string): T[] {
  if (scope === "all" || scope === "executive" || scope === "governance") return [...brains];
  if (scope === "business") {
    const matched = brains.filter(
      (b) => !b.personal && (b.facts.type === "account" || BIZ_BRAIN_RE.test(b.label)),
    );
    return matched.length ? matched : [...brains];
  }
  if (scope === "delivery") {
    const matched = brains.filter((b) => !b.personal && DEL_BRAIN_RE.test(b.label));
    return matched.length ? matched : [...brains];
  }
  if (scope === "client") {
    const matched = brains.filter(
      (b) => !b.personal && (b.facts.type === "account" || CLI_BRAIN_RE.test(b.label)),
    );
    return matched.length ? matched : [...brains];
  }
  if (scope === "engineering") {
    const matched = brains.filter((b) => !b.personal && ENG_BRAIN_RE.test(b.label));
    return matched.length ? matched : [...brains];
  }
  return brains.filter((b) => b.param === scope);
}

function scopeSeen(snap: ProfileSnapshot, scope: string) {
  const allowed = new Set(
    pickScopeBrains(
      snap.seen.map((x) => x.brain),
      scope,
    ).map((b) => b.param),
  );
  return snap.seen.filter((x) => allowed.has(x.brain.param));
}

// ---- Pure in-memory resolvers over an already-fetched ProfileSnapshot (0 extra DO RPCs) ----

function resolveStatusFromSnap(snap: ProfileSnapshot, scope: string) {
  const rows = scopeSeen(snap, scope);
  let pages = 0;
  let healthSum = 0;
  let healthCount = 0;
  let pendingReviews = 0;
  let openRisks = 0;
  let openCommitments = 0;
  let recentDecisions = 0;
  let openGaps = 0;

  for (const x of rows) {
    const bid = x.brain.param;
    pages += x.visible.length;
    if (x.visible.length > 0) {
      healthSum += x.health.score;
      healthCount++;
    }
    pendingReviews += snap.pendingByBrain.get(bid) ?? 0;
    openGaps += snap.gapsByBrain.get(bid) ?? 0;
    const seenSubj = new Set<string>();
    for (const f of snap.factsByBrain.get(bid) ?? []) {
      if (seenSubj.has(f.subject)) continue;
      seenSubj.add(f.subject);
      const kind = kindOfSubject(f.subject);
      if (kind === "risk") openRisks++;
      else if (kind === "commitment") openCommitments++;
      else if (kind === "decision") recentDecisions++;
    }
  }

  return {
    scope,
    brains: rows.length,
    pages,
    avgHealth: healthCount ? Math.round(healthSum / healthCount) : 0,
    pendingReviews,
    openRisks,
    openCommitments,
    recentDecisions,
    openGaps,
    mcpCount: snap.mcpConnections.length,
  };
}

interface GroupedFact {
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

function resolveFactsFromSnap(
  snap: ProfileSnapshot,
  category: "risks" | "decisions" | "commitments" | "all",
  brainFilter: string | undefined,
  limit: number,
) {
  const wantKind =
    category === "risks"
      ? "risk"
      : category === "decisions"
        ? "decision"
        : category === "commitments"
          ? "commitment"
          : null;

  const grouped = new Map<string, GroupedFact>();
  const targets = brainFilter ? snap.seen.filter((x) => x.brain.param === brainFilter) : snap.seen;

  for (const x of targets) {
    const b = x.brain;
    const facts = snap.factsByBrain.get(b.param) ?? [];
    for (const f of facts) {
      const kind = kindOfSubject(f.subject);
      if (!kind) continue;
      if (wantKind && kind !== wantKind) continue;
      const key = `${b.param}::${f.subject}`;
      let entry = grouped.get(key);
      if (!entry) {
        entry = {
          key,
          brainId: b.param,
          brainName: b.label,
          kind,
          title: titleOfSubject(f.subject),
          status: "open",
          owner: null,
          due: null,
          severity: null,
          confidence: f.confidence,
          verified: f.verifiedBy !== null,
          validAt: f.validAt,
        };
        grouped.set(key, entry);
      }
      if (f.predicate === "status") entry.status = f.object;
      else if (f.predicate === "owner") entry.owner = f.object;
      else if (f.predicate === "due") entry.due = f.object;
      else if (f.predicate === "severity") entry.severity = f.object;
      if (f.verifiedBy !== null) entry.verified = true;
      if (f.confidence > entry.confidence) entry.confidence = f.confidence;
    }
  }

  const sevRank = (s: string | null) =>
    s && /high|critical|urgent/i.test(s) ? 0 : s && /med/i.test(s) ? 1 : 2;
  const items = [...grouped.values()]
    .sort(
      (a, b) =>
        sevRank(a.severity) - sevRank(b.severity) ||
        b.validAt.localeCompare(a.validAt) ||
        a.title.localeCompare(b.title),
    )
    .slice(0, limit);

  return { category, total: grouped.size, items };
}

function resolveCollectionFromSnap(
  snap: ProfileSnapshot,
  collection: string,
  brainFilter: string | undefined,
  limit: number,
) {
  const targets = brainFilter ? snap.seen.filter((x) => x.brain.param === brainFilter) : snap.seen;
  const items = targets
    .flatMap((x) => {
      const g = canGlobal(x.brain.view);
      return x.visible
        .filter((p) => p.type === collection)
        .map((p) => ({
          brainId: x.brain.param,
          brainName: x.brain.label,
          pageId: p.id,
          title: p.title,
          summary: summaryOf(filterMarkdown(p.markdown, x.ok, g).text),
          type: p.type,
          revision: p.revision,
          updatedAt: new Date(p.updatedAt).toISOString(),
          updatedMs: p.updatedAt,
        }));
    })
    .sort((a, b) => b.updatedMs - a.updatedMs)
    .slice(0, limit)
    .map(({ updatedMs: _m, ...rest }) => rest);
  return { collection, items };
}

function resolveGapsFromSnap(
  snap: ProfileSnapshot,
  brainFilter: string | undefined,
  limit: number,
  now: number,
) {
  const targets = brainFilter ? snap.seen.filter((x) => x.brain.param === brainFilter) : snap.seen;

  const queryGaps = targets.flatMap((x) =>
    (snap.gapsListByBrain.get(x.brain.param) ?? []).map((g) => ({
      id: g.id,
      kind: "unanswered_query" as const,
      brainId: x.brain.param,
      brainName: x.brain.label,
      question: g.question,
      hits: g.hits,
      lastAt: new Date(g.lastAt).toISOString(),
    })),
  );

  const missingCols: {
    id: string;
    kind: "missing_collection";
    brainId: string;
    brainName: string;
    question: string;
    hits: number;
    lastAt: string;
  }[] = [];
  const nowIso = new Date(now).toISOString();
  for (const x of targets) {
    if (x.brain.personal) continue;
    const tpl = TEMPLATES[x.template];
    if (!tpl) continue;
    const have = new Set(x.visible.map((p) => p.type));
    for (const col of tpl.collections) {
      if (!have.has(col.type)) {
        missingCols.push({
          id: `col:${x.brain.param}:${col.type}`,
          kind: "missing_collection",
          brainId: x.brain.param,
          brainName: x.brain.label,
          question: `No "${col.label}" pages yet in ${x.brain.label}`,
          hits: 1,
          lastAt: nowIso,
        });
      }
    }
  }

  const items = [
    ...queryGaps.sort((a, b) => b.hits - a.hits || b.lastAt.localeCompare(a.lastAt)),
    ...missingCols,
  ].slice(0, limit);

  return { items };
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

/** Synthesize prioritized, strictly non-destructive Next Best Actions from admitted signals. */
function resolveActionsFromSnap(
  snap: ProfileSnapshot,
  scope: string,
  limit: number,
  now: number,
): { scope: string; items: ActionQueueItem[] } {
  const rows = scopeSeen(snap, scope);
  const items: ActionQueueItem[] = [];
  const brainSet = new Set(rows.map((x) => x.brain.param));

  // 1. Overdue & pending human reviews
  for (const x of rows) {
    const pending = snap.pendingItemsByBrain.get(x.brain.param) ?? [];
    for (const p of pending.slice(0, 4)) {
      const ageHrs = Math.round((now - p.createdAt) / 3_600_000);
      items.push({
        id: `rev:${p.id}`,
        priority: ageHrs >= 48 ? "urgent" : "high",
        kind: "review",
        title: p.title,
        detail: `${x.brain.label} (${ageHrs >= 24 ? `${Math.round(ageHrs / 24)}d waiting` : `${Math.max(1, ageHrs)}h waiting`})`,
        brainId: x.brain.param,
        brainName: x.brain.label,
        href: `/waiting/${encodeURIComponent(p.id)}`,
        ageAt: new Date(p.createdAt).toISOString(),
      });
    }
  }

  // 2. High-severity or active open risks
  const risks = resolveFactsFromSnap(
    snap,
    "risks",
    NAMED_SCOPES.has(scope) ? undefined : scope,
    12,
  ).items.filter((f) => brainSet.has(f.brainId));
  for (const rk of risks.slice(0, 4)) {
    const high = Boolean(rk.severity && /high|critical|urgent/i.test(rk.severity));
    items.push({
      id: `risk:${rk.key}`,
      priority: high ? "urgent" : "high",
      kind: "risk",
      title: rk.title,
      detail: `${rk.brainName}${rk.severity ? ` · ${rk.severity}` : ""}${rk.owner ? ` · ${rk.owner}` : ""}`,
      brainId: rk.brainId,
      brainName: rk.brainName,
      href: `/brains/${encodeURIComponent(rk.brainId)}`,
      ageAt: rk.validAt,
    });
  }

  // 3. Top recurring unanswered knowledge gaps
  for (const x of rows) {
    const gaps = snap.gapsListByBrain.get(x.brain.param) ?? [];
    for (const g of gaps.slice(0, 2)) {
      items.push({
        id: `gap:${g.id}`,
        priority: g.hits >= 3 ? "high" : "normal",
        kind: "gap",
        title: g.question,
        detail: `${x.brain.label} · ${g.hits} unanswered ${g.hits === 1 ? "query" : "queries"}`,
        brainId: x.brain.param,
        brainName: x.brain.label,
        href: `/brains/${encodeURIComponent(x.brain.param)}?tab=gaps`,
        ageAt: new Date(g.lastAt).toISOString(),
      });
    }
  }

  // 4. Low-health brains needing freshness / evidence review
  for (const x of rows) {
    if (x.visible.length > 0 && x.health.score < 68) {
      items.push({
        id: `health:${x.brain.param}`,
        priority: x.health.score < 45 ? "high" : "normal",
        kind: "health",
        title: `Refresh ${x.brain.label} (${x.health.score}% health)`,
        detail: `${x.visible.length} pages · review freshness and evidence`,
        brainId: x.brain.param,
        brainName: x.brain.label,
        href: `/brains/${encodeURIComponent(x.brain.param)}`,
        ageAt: null,
      });
    }
  }

  // 5. External MCP connectors with sync errors (scoped to requested brains when narrowed)
  for (const m of snap.mcpConnections) {
    if (m.lastStatus !== "error") continue;
    if (
      scope !== "all" &&
      scope !== "executive" &&
      scope !== "governance" &&
      m.targetBrains.length > 0 &&
      !m.targetBrains.some((b) => brainSet.has(b))
    ) {
      continue;
    }
    items.push({
      id: `mcp:${m.id}`,
      priority: "high",
      kind: "mcp",
      title: `Reconnect MCP source: ${m.name}`,
      detail: m.lastError ?? "Last discovery or call failed",
      brainId: m.targetBrains[0] ?? null,
      brainName: null,
      href: "/connectors",
      ageAt: m.lastSyncAt ? new Date(m.lastSyncAt).toISOString() : null,
    });
  }

  const rank: Record<ActionQueueItem["priority"], number> = { urgent: 0, high: 1, normal: 2 };
  const kindRank: Record<ActionQueueItem["kind"], number> = {
    review: 0,
    risk: 1,
    mcp: 2,
    gap: 3,
    health: 4,
  };
  items.sort((a, b) => rank[a.priority] - rank[b.priority] || kindRank[a.kind] - kindRank[b.kind]);

  return { scope, items: items.slice(0, limit) };
}

function resolveTopicsFromSnap(
  snap: ProfileSnapshot,
  brainFilter: string | undefined,
  limit: number,
) {
  const list = brainFilter
    ? (snap.topicsByBrain.get(brainFilter) ?? [])
    : (snap.profile.topTopics ?? extractTopicsFromSeen(snap.seen, 24));
  return { brainId: brainFilter ?? null, items: list.slice(0, limit) };
}

/** Multi-brain quality heatmap (strictly brains, NEVER people). */
function resolveMatrixFromSnap(snap: ProfileSnapshot, scope: string, limit: number, now: number) {
  const rows = scopeSeen(snap, scope).slice(0, limit);
  const items = rows.map((x) => {
    const bid = x.brain.param;
    const pages = x.visible.filter((p) => !SKIP_TYPES.has(p.type));
    const n = pages.length;

    // Freshness (0..100) from page updatedAt vs brain freshness window
    const freshness = n
      ? Math.round(
          pages.reduce((sum, p) => {
            const ageDays = Math.max(0, (now - p.updatedAt) / DAY);
            const score = Math.max(
              15,
              Math.min(100, Math.round(100 - (ageDays / Math.max(7, x.freshnessDays)) * 55)),
            );
            return sum + score;
          }, 0) / n,
        )
      : x.health.score;

    // Evidence (0..100) strictly from readable source citations (never counts restricted citations)
    const citedPages = pages.filter((p) =>
      citationsOf(p.markdown).some((sid) => x.ok.has(sid)),
    ).length;
    const evidence = n ? Math.round((citedPages / n) * 100) : x.health.score;

    // Confidence (0..100) from average valid fact confidence
    const facts = snap.factsByBrain.get(bid) ?? [];
    const confidence = facts.length
      ? Math.round((facts.reduce((s, f) => s + f.confidence, 0) / facts.length) * 100)
      : x.health.score;

    // Coverage (0..100) from expected template collections populated
    const tpl = TEMPLATES[x.template];
    const have = new Set(pages.map((p) => p.type));
    const coverage = tpl?.collections.length
      ? Math.round(
          (tpl.collections.filter((col) => have.has(col.type)).length / tpl.collections.length) *
            100,
        )
      : n > 0
        ? 75
        : 0;

    // Open risks count
    const riskSubjs = new Set<string>();
    for (const f of facts) {
      if (kindOfSubject(f.subject) === "risk") riskSubjs.add(f.subject);
    }

    return {
      brainId: bid,
      name: x.brain.label,
      type: x.brain.facts.type,
      pages: n,
      health: x.health.score,
      freshness,
      evidence,
      confidence,
      coverage,
      pendingReviews: snap.pendingByBrain.get(bid) ?? 0,
      openGaps: snap.gapsByBrain.get(bid) ?? 0,
      openRisks: riskSubjs.size,
    };
  });

  items.sort(
    (a, b) => Number(a.type === "personal") - Number(b.type === "personal") || b.pages - a.pages,
  );
  return { scope, items };
}

/** Hydrate ReviewQueue leaves synchronously from already source-ACL-checked SafePendingItem rows. */
function resolveReviewQueueFromSnap(snap: ProfileSnapshot, brainFilter: string | undefined) {
  const targets = brainFilter ? snap.seen.filter((x) => x.brain.param === brainFilter) : snap.seen;
  const out: {
    id: string;
    kind: string;
    title: string;
    workspaceId: string;
    createdAt: string;
    summary: string;
    options: { action: string; label: string }[];
  }[] = [];

  for (const x of targets) {
    for (const item of snap.pendingItemsByBrain.get(x.brain.param) ?? []) {
      out.push({
        id: item.id,
        kind: item.kind,
        title: item.title,
        workspaceId: x.brain.param,
        createdAt: new Date(item.createdAt).toISOString(),
        summary: item.summary,
        options: [],
      });
    }
  }
  out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return out;
}

/** Collect every leaf node in a locked GenUI tree. */
function collectLeaves(node: AgentNode | null, acc: AgentNode[] = []): AgentNode[] {
  if (!node) return acc;
  if (!node.children.length) {
    acc.push(node);
    return acc;
  }
  for (const child of node.children) collectLeaves(child, acc);
  return acc;
}

/** Compute a 6-axis knowledge quality profile for one admitted brain (strictly brains, never people). */
async function radarAxesFor(c: C, brain: Brain, now: number) {
  const [x] = await seeBrains(c, [brain]);
  if (!x) return null;
  const schema = await brain.stub.wikiSchema();
  const pages = x.visible.filter((p) => !SKIP_TYPES.has(p.type)).map(pageIn);
  const cited = x.visible.flatMap((p) => citationsOf(p.markdown));
  const raw = await brain.stub.brainInsightRaw(
    now - 30 * DAY,
    now - (ACTIVITY_DAYS + 1) * DAY,
    cited,
  );
  const allSrcs = [
    ...cited,
    ...raw.proposals.flatMap((p) => p.titleSources),
    ...raw.ingested.map((i) => i.sourceId),
  ];
  const [readable] = await readableMany(c, [
    { w: { view: brain.view, personal: brain.personal, stub: brain.stub }, ids: allSrcs },
  ]);
  const okSet = new Set(readable?.keys() ?? []);

  const health = buildHealth({
    pages,
    raw,
    readable: okSet,
    scoreKind: "freshness",
    now,
    freshnessDays: x.freshnessDays,
  });
  const flow = buildFlow({
    raw,
    readable: okSet,
    window: "30d",
    promotes: brain.facts.type === "team" || brain.facts.type === "account",
    now,
  });
  const counts = new Map<string, number>();
  for (const p of pages) counts.set(p.type, (counts.get(p.type) ?? 0) + 1);
  const expected =
    TEMPLATES[x.template]?.collections.map((col) => ({
      type: col.type,
      label: schema.types[col.type]?.label ?? col.label,
    })) ?? [];
  const covRows = brainCoverage(counts, expected);

  const avgOf = (k: "freshness" | "confidence" | "evidence"): number => {
    if (!health.points.length) return x.health.score;
    return Math.round(
      health.points.reduce((sum, pt) => sum + pt.scores[k], 0) / health.points.length,
    );
  };
  const coverageScore = covRows.length
    ? Math.round((covRows.filter((r) => r.state === "ok").length / covRows.length) * 100)
    : pages.length > 0
      ? 75
      : 0;
  const velocityScore =
    flow.publishRate !== null
      ? Math.round(flow.publishRate)
      : flow.medianDaysToReview !== null
        ? Math.max(20, Math.min(100, Math.round(100 - flow.medianDaysToReview * 10)))
        : pages.length > 0
          ? 70
          : 0;
  const recentEdits = raw.revisions.filter((r) => r.at >= now - 30 * DAY).length;
  const activityScore = Math.min(100, Math.round(recentEdits * 6 + (pages.length > 0 ? 15 : 0)));

  return {
    brainId: brain.param,
    name: brain.label,
    axes: [
      { key: "freshness", label: "Freshness", value: avgOf("freshness") },
      { key: "evidence", label: "Evidence", value: avgOf("evidence") },
      { key: "confidence", label: "Confidence", value: avgOf("confidence") },
      { key: "coverage", label: "Coverage", value: coverageScore },
      { key: "velocity", label: "Velocity", value: velocityScore },
      { key: "activity", label: "Activity", value: activityScore },
    ],
  };
}

export function agentDataRoutes(): Hono<AppEnv> {
  const r = new Hono<AppEnv>();

  // ---- 1. User Knowledge Profile ----

  r.get("/agent/profile", async (c) => {
    const lang = c.req.query("lang") === "fr" ? "fr" : "en";
    const { data } = await withFastCache(c, `profile:${lang}`, async () => {
      const snap = await buildProfileSnapshotFast(c, lang);
      return snap.profile;
    });
    c.header("Cache-Control", "no-store");
    return c.json(data);
  });

  // ---- 2. Zero-Waterfall Batched Adaptive Home (1 HTTP RTT, 1 DO RPC wave, Rust WASM) ----

  r.get("/agent/adaptive-home", async (c) => {
    const t0 = performance.now();
    const s = sess(c);
    const now = s.ctx.now;
    const lang = c.req.query("lang") === "fr" ? "fr" : "en";
    const rawLens = c.req.query("lens") ?? "auto";
    const lensParsed = DomainLens.safeParse(rawLens);
    const lens: DomainLensId = lensParsed.success ? lensParsed.data : "auto";

    const { data: payload, hit } = await withFastCache(
      c,
      `adaptive-home:${lens}:${lang}`,
      async () => {
        // Preload Living Memory for prioritized brains in the EXACT SAME single DO RPC wave
        // so ExcomBrief and MemoryPulse hydrate with ZERO extra Durable Object RPCs!
        const memRank = (id: string) => {
          const idx = MEMORY_PRIORITY_IDS.indexOf(id);
          return idx === -1 ? (id === "me" ? 500 : 100) : idx;
        };
        const memIds = new Set(
          admittedBrainParams(c)
            .map((p) => p.param)
            .sort((a, z) => memRank(a) - memRank(z) || a.localeCompare(z))
            .slice(0, 32),
        );

        const snap = await buildProfileSnapshotFast(c, lang, { includeMemIds: memIds });
        const tProfile = performance.now();
        const brains = snap.seen.map((x) => x.brain);

        const refs: BrainRef[] = brains.map((b) => ({
          id: b.param,
          name: b.label,
          type: b.facts.type,
        }));

        const planned = planAdaptiveHome({
          profile: snap.profile,
          lens,
          brains: refs,
          lang,
        });
        const parsed = viewOfProgram(planned.program);
        const admittedMap = new Map(brains.map((b) => [b.param, b]));
        const mcpMap = new Map(snap.mcpConnections.map((m) => [m.id, m]));
        const locked = lockTree(
          parsed.root,
          (id) => admittedMap.has(id),
          (cid) => mcpMap.has(cid),
        );

        // Walk every locked leaf and hydrate its exact frontend cache key in parallel!
        const hydrated: Record<string, unknown> = {};
        const leaves = collectLeaves(locked.tree);
        const asyncTasks: Promise<void>[] = [];
        const radarCache = new Map<string, Promise<Awaited<ReturnType<typeof radarAxesFor>>>>();
        const getRadar = (bid: string) => {
          let p = radarCache.get(bid);
          if (!p) {
            const b = admittedMap.get(bid);
            p = b ? radarAxesFor(c, b, now) : Promise.resolve(null);
            radarCache.set(bid, p);
          }
          return p;
        };

        for (const leaf of leaves) {
          const p = leaf.props as Record<string, unknown>;
          if (leaf.type === "StatusStrip") {
            const scope = typeof p.scope === "string" ? p.scope : "all";
            const key = `status|${scope}`;
            if (!(key in hydrated)) hydrated[key] = resolveStatusFromSnap(snap, scope);
          } else if (leaf.type === "FactBoard") {
            const category = (typeof p.category === "string" ? p.category : "all") as
              | "risks"
              | "decisions"
              | "commitments"
              | "all";
            const brain = typeof p.brain === "string" ? p.brain : undefined;
            const limit = typeof p.limit === "number" ? p.limit : 10;
            const q = new URLSearchParams({ category, limit: String(limit) });
            if (brain) q.set("brain", brain);
            const key = `facts|${q.toString()}`;
            if (!(key in hydrated))
              hydrated[key] = resolveFactsFromSnap(snap, category, brain, limit);
          } else if (leaf.type === "CollectionFeed") {
            const collection = typeof p.collection === "string" ? p.collection : "topic";
            const brain = typeof p.brain === "string" ? p.brain : undefined;
            const limit = typeof p.limit === "number" ? p.limit : 8;
            const q = new URLSearchParams({ collection, limit: String(limit) });
            if (brain) q.set("brain", brain);
            const key = `col|${q.toString()}`;
            if (!(key in hydrated))
              hydrated[key] = resolveCollectionFromSnap(snap, collection, brain, limit);
          } else if (leaf.type === "KnowledgeGaps") {
            const brain = typeof p.brain === "string" ? p.brain : undefined;
            const limit = typeof p.limit === "number" ? p.limit : 8;
            const q = new URLSearchParams({ limit: String(limit) });
            if (brain) q.set("brain", brain);
            const key = `gaps|${q.toString()}`;
            if (!(key in hydrated)) hydrated[key] = resolveGapsFromSnap(snap, brain, limit, now);
          } else if (leaf.type === "ActionQueue") {
            const scope = typeof p.scope === "string" ? p.scope : "all";
            const limit = typeof p.limit === "number" ? p.limit : 6;
            const q = new URLSearchParams({ scope, limit: String(limit) });
            const key = `actions|${q.toString()}`;
            if (!(key in hydrated)) hydrated[key] = resolveActionsFromSnap(snap, scope, limit, now);
          } else if (leaf.type === "TopicCloud") {
            const brain = typeof p.brain === "string" ? p.brain : undefined;
            const limit = typeof p.limit === "number" ? p.limit : 16;
            const q = new URLSearchParams({ limit: String(limit) });
            if (brain) q.set("brain", brain);
            const key = `topics|${q.toString()}`;
            if (!(key in hydrated)) hydrated[key] = resolveTopicsFromSnap(snap, brain, limit);
          } else if (leaf.type === "HealthMatrix") {
            const scope = typeof p.scope === "string" ? p.scope : "all";
            const limit = typeof p.limit === "number" ? p.limit : 12;
            const q = new URLSearchParams({ scope, limit: String(limit) });
            const key = `matrix|${q.toString()}`;
            if (!(key in hydrated)) hydrated[key] = resolveMatrixFromSnap(snap, scope, limit, now);
          } else if (leaf.type === "ReviewQueue") {
            const brain = typeof p.brain === "string" ? p.brain : undefined;
            const key = `questions|${brain ?? ""}`;
            if (!(key in hydrated)) {
              hydrated[key] = resolveReviewQueueFromSnap(snap, brain);
            }
          } else if (leaf.type === "RadarChart" && typeof p.brain === "string") {
            const bid = p.brain;
            const cmp = typeof p.compareBrain === "string" ? p.compareBrain : undefined;
            const q = new URLSearchParams({ brain: bid });
            if (cmp) q.set("compareBrain", cmp);
            const key = `radar|${q.toString()}`;
            if (!(key in hydrated)) {
              hydrated[key] = null;
              asyncTasks.push(
                Promise.all([getRadar(bid), cmp ? getRadar(cmp) : Promise.resolve(null)]).then(
                  ([primary, compare]) => {
                    if (primary) hydrated[key] = { primary, compare };
                    else delete hydrated[key];
                  },
                ),
              );
            }
          } else if (leaf.type === "MemoryPulse") {
            const brain = typeof p.brain === "string" ? p.brain : undefined;
            const limit = typeof p.limit === "number" ? p.limit : 8;
            const q = new URLSearchParams({ limit: String(limit) });
            if (brain) q.set("brain", brain);
            const key = `mempulse|${q.toString()}`;
            if (!(key in hydrated)) {
              hydrated[key] = null;
              const targetBrains = brain
                ? snap.seen.filter((x) => x.brain.param === brain).map((x) => x.brain)
                : snap.seen.map((x) => x.brain);
              asyncTasks.push(
                resolveMemoryPulse(c, targetBrains, limit, snap).then((res) => {
                  hydrated[key] = res;
                }),
              );
            }
          } else if (leaf.type === "ExcomBrief") {
            const focus: ExcomFocus =
              p.focus === "risks" || p.focus === "conflicts" || p.focus === "decisions"
                ? p.focus
                : "all";
            const limit = typeof p.limit === "number" ? p.limit : 6;
            const q = new URLSearchParams({ focus, limit: String(limit) });
            const key = `excom-brief|${q.toString()}`;
            if (!(key in hydrated)) {
              hydrated[key] = null;
              asyncTasks.push(
                resolveExcomBriefFromSnap(c, snap, focus, limit).then((res) => {
                  hydrated[key] = res;
                }),
              );
            }
          } else if (leaf.type === "McpFeed" && typeof p.connectionId === "string") {
            const cid = p.connectionId;
            const limit = typeof p.limit === "number" ? p.limit : 8;
            const conn = mcpMap.get(cid);
            const key = `mcpfeed|${cid}|${limit}`;
            if (conn && !(key in hydrated)) {
              hydrated[key] = null;
              asyncTasks.push(
                authorizedRecipesAndLogsForConnection(c, conn, limit).then(
                  ({ recipes, logs, canManage }) => {
                    hydrated[key] = {
                      connection: presentConnection(conn, canManage),
                      recipes,
                      logs: logs.map((l) => ({ ...l, at: new Date(l.at).toISOString() })),
                    };
                  },
                ),
              );
            }
          }
        }

        if (asyncTasks.length) await Promise.all(asyncTasks);
        const tHydrate = performance.now();

        // Recent changes across admitted brains (top 12, zero extra round trips from client!)
        const recentChanges = snap.seen
          .flatMap((x) =>
            x.visible
              .filter((p) => !SKIP_TYPES.has(p.type))
              .map((p) => ({
                brainId: x.brain.param,
                brainName: x.brain.label,
                pageId: p.id,
                title: p.title,
                type: p.type,
                updatedAt: new Date(p.updatedAt).toISOString(),
                updatedMs: p.updatedAt,
              })),
          )
          .sort((a, b) => b.updatedMs - a.updatedMs)
          .slice(0, 12)
          .map(({ updatedMs: _m, ...rest }) => rest);

        const brainSummary = snap.seen.map((x) => ({
          id: x.brain.param,
          name: x.brain.label,
          type: x.brain.facts.type,
          template: x.template,
          pages: x.visible.length,
          health: x.health.score,
          pending: snap.pendingByBrain.get(x.brain.param) ?? 0,
          gaps: snap.gapsByBrain.get(x.brain.param) ?? 0,
        }));

        const profileMs = Math.max(0.1, Number((tProfile - t0).toFixed(1)));
        const hydrateMs = Math.max(0.1, Number((tHydrate - tProfile).toFixed(1)));
        const totalMs = Math.max(0.1, Number((tHydrate - t0).toFixed(1)));

        return {
          profile: snap.profile,
          lens,
          activeLens: planned.activeLens as ActiveLensId,
          secondaryLens: planned.secondaryLens,
          hybrid: planned.hybrid,
          title: planned.title,
          program: planned.program,
          tree: locked.tree,
          brains: brainSummary,
          recentChanges,
          hydrated,
          timingMs: { profile: profileMs, hydrate: hydrateMs, total: totalMs },
          generatedAt: new Date(now).toISOString(),
        };
      },
    );

    const elapsed = Math.max(0.1, Number((performance.now() - t0).toFixed(1)));
    const rust = rustEngineInfo();
    const timingMs = hit ? { profile: 0.1, hydrate: 0.1, total: elapsed } : payload.timingMs;
    c.header("Cache-Control", "no-store");
    c.header(
      "Server-Timing",
      `profile;dur=${timingMs.profile}, hydrate;dur=${timingMs.hydrate}, rust_wasm;desc="v${rust.version}", total;dur=${timingMs.total};desc="${hit ? "hit" : "miss"}"`,
    );
    return c.json({ ...payload, timingMs });
  });

  // ---- 3. StatusStrip data ----

  r.get("/agent/data/status", async (c) => {
    const scope = c.req.query("scope") ?? "all";
    const brains = await admittedBrains(c);
    const scoped = pickScopeBrains(brains, scope);
    if (!scoped.length && !NAMED_SCOPES.has(scope)) throw notFound();
    const snap = await buildProfileSnapshot(c, scoped);
    c.header("Cache-Control", "no-store");
    return c.json(resolveStatusFromSnap(snap, scope));
  });

  // ---- 4. FactBoard data (Risks, Decisions, Commitments, All) ----

  r.get("/agent/data/facts", async (c) => {
    const catParsed = FactCategory.safeParse(c.req.query("category") ?? "all");
    if (!catParsed.success) throw bad("invalid_category");
    const category = catParsed.data;
    const brainFilter = c.req.query("brain");
    const limit = Math.min(
      Math.max(Number.parseInt(c.req.query("limit") ?? "12", 10) || 12, 1),
      20,
    );

    const brains = await admittedBrains(c);
    const targetBrains = brainFilter ? brains.filter((b) => b.param === brainFilter) : brains;
    if (brainFilter && !targetBrains.length) throw notFound();

    const snap = await buildProfileSnapshot(c, targetBrains);
    c.header("Cache-Control", "no-store");
    return c.json(resolveFactsFromSnap(snap, category, brainFilter, limit));
  });

  // ---- 5. CollectionFeed data ----

  r.get("/agent/data/collection", async (c) => {
    const colParsed = CollectionKey.safeParse(c.req.query("collection") ?? "topic");
    if (!colParsed.success) throw bad("invalid_collection");
    const collection = colParsed.data;
    const brainFilter = c.req.query("brain");
    const limit = Math.min(
      Math.max(Number.parseInt(c.req.query("limit") ?? "10", 10) || 10, 1),
      15,
    );

    const brains = await admittedBrains(c);
    const targetBrains = brainFilter ? brains.filter((b) => b.param === brainFilter) : brains;
    if (brainFilter && !targetBrains.length) throw notFound();

    const snap = await buildProfileSnapshot(c, targetBrains);
    c.header("Cache-Control", "no-store");
    return c.json(resolveCollectionFromSnap(snap, collection, brainFilter, limit));
  });

  // ---- 6. KnowledgeGaps data ----

  r.get("/agent/data/gaps", async (c) => {
    const brainFilter = c.req.query("brain");
    const limit = Math.min(
      Math.max(Number.parseInt(c.req.query("limit") ?? "10", 10) || 10, 1),
      15,
    );
    const brains = await admittedBrains(c);
    const targetBrains = brainFilter ? brains.filter((b) => b.param === brainFilter) : brains;
    if (brainFilter && !targetBrains.length) throw notFound();

    const snap = await buildProfileSnapshot(c, targetBrains);
    c.header("Cache-Control", "no-store");
    return c.json(resolveGapsFromSnap(snap, brainFilter, limit, sess(c).ctx.now));
  });

  // ---- 7. RadarChart data (6-axis Brain Quality Profile — strictly brains, NEVER people!) ----

  r.get("/agent/data/radar", async (c) => {
    const brainId = c.req.query("brain");
    if (!brainId) throw bad("brain_required");
    const compareId = c.req.query("compareBrain");
    const brains = await admittedBrains(c);
    const primary = brains.find((b) => b.param === brainId);
    if (!primary) throw notFound();
    const compare = compareId ? brains.find((b) => b.param === compareId) : null;
    if (compareId && !compare) throw notFound();

    const now = sess(c).ctx.now;
    const [pData, cData] = await Promise.all([
      radarAxesFor(c, primary, now),
      compare ? radarAxesFor(c, compare, now) : Promise.resolve(null),
    ]);
    if (!pData) throw notFound();

    c.header("Cache-Control", "no-store");
    return c.json({ primary: pData, compare: cData });
  });

  // ---- 8. McpFeed data ----

  r.get("/agent/data/mcp/:connectionId", async (c) => {
    const cid = c.req.param("connectionId");
    if (!McpConnId.safeParse(cid).success) throw notFound();
    const limit = Math.min(Math.max(Number.parseInt(c.req.query("limit") ?? "8", 10) || 8, 1), 12);

    const conns = await authorizedMcpConnections(c);
    const conn = conns.find((m) => m.id === cid);
    if (!conn) throw notFound();

    const { recipes, logs, canManage } = await authorizedRecipesAndLogsForConnection(
      c,
      conn,
      limit,
    );

    c.header("Cache-Control", "no-store");
    return c.json({
      connection: presentConnection(conn, canManage),
      recipes,
      logs: logs.map((l) => ({ ...l, at: new Date(l.at).toISOString() })),
    });
  });

  // ---- 9. ActionQueue data (prioritized Next Best Actions — strictly non-destructive) ----

  r.get("/agent/data/actions", async (c) => {
    const scope = c.req.query("scope") ?? "all";
    const limit = Math.min(Math.max(Number.parseInt(c.req.query("limit") ?? "8", 10) || 8, 1), 12);
    const brains = await admittedBrains(c);
    const scoped = pickScopeBrains(brains, scope);
    if (!scoped.length && !NAMED_SCOPES.has(scope)) throw notFound();
    const snap = await buildProfileSnapshot(c, scoped);
    c.header("Cache-Control", "no-store");
    return c.json(resolveActionsFromSnap(snap, scope, limit, sess(c).ctx.now));
  });

  // ---- 10. TopicCloud data (dominant knowledge themes per brain or globally) ----

  r.get("/agent/data/topics", async (c) => {
    const brainFilter = c.req.query("brain");
    const limit = Math.min(
      Math.max(Number.parseInt(c.req.query("limit") ?? "16", 10) || 16, 1),
      24,
    );
    const brains = await admittedBrains(c);
    const targetBrains = brainFilter ? brains.filter((b) => b.param === brainFilter) : brains;
    if (brainFilter && !targetBrains.length) throw notFound();
    const snap = await buildProfileSnapshot(c, targetBrains);
    c.header("Cache-Control", "no-store");
    return c.json(resolveTopicsFromSnap(snap, brainFilter, limit));
  });

  // ---- 11. HealthMatrix data (multi-brain quality heatmap — strictly brains, NEVER people!) ----

  r.get("/agent/data/matrix", async (c) => {
    const scope = c.req.query("scope") ?? "all";
    const limit = Math.min(
      Math.max(Number.parseInt(c.req.query("limit") ?? "12", 10) || 12, 1),
      16,
    );
    const brains = await admittedBrains(c);
    const scoped = pickScopeBrains(brains, scope);
    if (!scoped.length && !NAMED_SCOPES.has(scope)) throw notFound();
    const snap = await buildProfileSnapshot(c, scoped);
    c.header("Cache-Control", "no-store");
    return c.json(resolveMatrixFromSnap(snap, scope, limit, sess(c).ctx.now));
  });

  // ---- 12. MemoryPulse data (Standing Mental Models, Consolidated Observations & Directives) ----

  r.get("/agent/data/memory-pulse", async (c) => {
    const t0 = performance.now();
    const brainFilter = c.req.query("brain");
    const limit = Math.min(Math.max(Number.parseInt(c.req.query("limit") ?? "8", 10) || 8, 1), 12);
    const brains = await admittedBrains(c);
    const targetBrains = brainFilter ? brains.filter((b) => b.param === brainFilter) : brains;
    if (brainFilter && !targetBrains.length) throw notFound();
    const { data, hit } = await withFastCache(
      c,
      `memory-pulse:${brainFilter ?? "all"}:${limit}`,
      () => resolveMemoryPulse(c, targetBrains, limit),
    );
    const rust = rustEngineInfo();
    c.header("Cache-Control", "no-store");
    c.header(
      "Server-Timing",
      `memory_pulse;dur=${Math.max(0.1, Number((performance.now() - t0).toFixed(1)))};desc="${hit ? "hit" : "miss"}", rust_wasm;desc="v${rust.version}"`,
    );
    return c.json(data);
  });

  return r;
}

const MEMORY_PRIORITY_IDS = [
  "core",
  "c_bid",
  "c_sales",
  "a_acme",
  "c_delivery",
  "c_eng",
  "d_af",
  "d_hr",
  "d_it",
  "d_sia",
  "d_lbc",
  "d_eleven",
  "d_mkt",
  "d_sus",
];

async function resolveMemoryPulse(
  c: C,
  brains: readonly Brain[],
  limit: number,
  snap?: ProfileSnapshot,
) {
  const rankOf = (id: string) => {
    const idx = MEMORY_PRIORITY_IDS.indexOf(id);
    return idx === -1 ? (id === "me" ? 500 : 100) : idx;
  };
  const scope = [...brains]
    .sort((a, z) => rankOf(a.param) - rankOf(z.param) || a.label.localeCompare(z.label))
    .slice(0, 14);

  const totals = {
    mentalModels: 0,
    observations: 0,
    memories: 0,
    entities: 0,
    directives: 0,
  };

  const items: {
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
  }[] = [];

  interface RemediationStep {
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

  let unresolvedConflicts = 0;
  let unconsolidatedBrains = 0;
  let uncorroboratedFacts = 0;
  let missingDirectivesBrains = 0;
  let openGaps = 0;
  let emptyMemoryBrains = 0;
  let activeMemoryBrains = 0;
  let consolidatedBrains = 0;
  let activeFactCount = 0;

  const steps: RemediationStep[] = [];

  await mapBatchedSettled(
    scope,
    24,
    async (b) => {
      const preloaded = snap?.memByBrain.get(b.param);
      let stats: Awaited<ReturnType<Brain["stub"]["brainMemoryHealthBundle"]>>["stats"];
      let safeUnits: Awaited<ReturnType<Brain["stub"]["brainMemoryHealthBundle"]>>["units"];
      let safeConflicts: Awaited<ReturnType<Brain["stub"]["brainMemoryHealthBundle"]>>["conflicts"];
      let gaps: Awaited<ReturnType<Brain["stub"]["brainMemoryHealthBundle"]>>["gaps"];

      if (preloaded) {
        stats = preloaded.stats;
        safeUnits = preloaded.units;
        safeConflicts = preloaded.conflicts;
        gaps = snap?.gapsListByBrain.get(b.param) ?? [];
      } else {
        const bundle = await b.stub.brainMemoryHealthBundle(24);
        stats = bundle.stats;
        gaps = bundle.gaps;
        safeUnits = await filterReadableUnits(c, b, bundle.units);
        const conflictUnits = bundle.conflicts.flatMap((pair) => [pair.newer, pair.older]);
        const safeConflictUnits = conflictUnits.length
          ? await filterReadableUnits(c, b, conflictUnits)
          : [];
        const okConflictIds = new Set(safeConflictUnits.map((u) => u.id));
        safeConflicts = bundle.conflicts.filter(
          (pair) => okConflictIds.has(pair.newer.id) && okConflictIds.has(pair.older.id),
        );
      }

      const memCount = stats.counts.world + stats.counts.experience;
      totals.mentalModels += stats.counts.mental_model;
      totals.observations += stats.counts.observation;
      totals.memories += memCount;
      totals.entities += stats.entities;
      totals.directives += stats.counts.directive;
      openGaps += gaps.length;
      unresolvedConflicts += safeConflicts.length;

      if (memCount > 0) {
        activeMemoryBrains++;
        if (stats.counts.observation > 0 || stats.counts.mental_model > 0) {
          consolidatedBrains++;
        }
      } else if (!b.personal) {
        emptyMemoryBrains++;
      }

      const needsConsolidation =
        memCount >= 3 &&
        (stats.counts.observation === 0 ||
          (memCount >= 8 && stats.counts.observation * 4 < memCount));
      if (needsConsolidation) {
        unconsolidatedBrains++;
        steps.push({
          id: `rem:consolidate:${b.param}`,
          priority: stats.counts.observation === 0 ? "high" : "medium",
          category: "consolidate",
          title: `Consolidate ${memCount} facts in ${b.label}`,
          reason:
            stats.counts.observation === 0
              ? "Raw facts have no synthesized observations yet; consolidation links entities and raises recall accuracy."
              : `Only ${stats.counts.observation} observation(s) cover ${memCount} retained facts.`,
          impactPts: stats.counts.observation === 0 ? 12 : 7,
          brainId: b.param,
          brainName: b.label,
          actionLabel: "Consolidate now",
          actionType: "consolidate",
          href: `/brains/${encodeURIComponent(b.param)}?tab=memory`,
        });
      }

      if (safeConflicts.length > 0) {
        const firstReason = safeConflicts[0]?.reason ?? "Conflicting numeric or policy claims";
        steps.push({
          id: `rem:conflicts:${b.param}`,
          priority: "critical",
          category: "conflicts",
          title: `Resolve ${safeConflicts.length} truth conflict${safeConflicts.length === 1 ? "" : "s"} in ${b.label}`,
          reason: `${firstReason}. Conflicting facts lower trust and cause contradictory answers.`,
          impactPts: Math.min(24, safeConflicts.length * 10),
          brainId: b.param,
          brainName: b.label,
          actionLabel: "Resolve conflicts",
          actionType: "link",
          href: `/brains/${encodeURIComponent(b.param)}?tab=memory`,
        });
      }

      let brainWeakFacts = 0;
      for (const u of safeUnits) {
        if (u.bankType === "world" || u.bankType === "experience") {
          activeFactCount++;
          if (u.proofCount <= 1 && u.confidence < 0.78) {
            uncorroboratedFacts++;
            brainWeakFacts++;
          }
        }
        items.push({
          id: u.id,
          brainId: b.param,
          brainName: b.label,
          bankType: u.bankType,
          title:
            u.bankType === "mental_model"
              ? String(u.meta.name ?? u.context ?? "Mental Model")
              : (u.entities[0] ?? u.context ?? b.label),
          text: u.text.slice(0, 260),
          proofCount: u.proofCount,
          confidence: u.confidence,
          occurredStart: u.occurredStart,
          entities: u.entities.slice(0, 4),
        });
      }

      if (brainWeakFacts > 0) {
        steps.push({
          id: `rem:corroborate:${b.param}`,
          priority: brainWeakFacts >= 2 ? "high" : "medium",
          category: "corroborate",
          title: `Corroborate ${brainWeakFacts} single-source claim${brainWeakFacts === 1 ? "" : "s"} in ${b.label}`,
          reason:
            "Low-confidence claims rely on a single source and need verification or citations.",
          impactPts: Math.min(12, brainWeakFacts * 5),
          brainId: b.param,
          brainName: b.label,
          actionLabel: "Review claims",
          actionType: "link",
          href: `/brains/${encodeURIComponent(b.param)}?tab=memory`,
        });
      }

      if (gaps.length >= 2) {
        steps.push({
          id: `rem:gaps:${b.param}`,
          priority: gaps.length >= 3 ? "high" : "medium",
          category: "gaps",
          title: `Close ${gaps.length} unanswered knowledge gaps in ${b.label}`,
          reason: `Top open question: "${gaps[0]?.question.slice(0, 96) ?? "Unanswered query"}"`,
          impactPts: Math.min(10, gaps.length * 3),
          brainId: b.param,
          brainName: b.label,
          actionLabel: "Fill gaps",
          actionType: "link",
          href: `/brains/${encodeURIComponent(b.param)}?tab=gaps`,
        });
      }

      if (memCount >= 4 && stats.counts.directive === 0 && !b.personal) {
        missingDirectivesBrains++;
        steps.push({
          id: `rem:directives:${b.param}`,
          priority: "medium",
          category: "directives",
          title: `Add standing directive to ${b.label}`,
          reason:
            "Directives anchor AI answers and memory reflection to approved business guardrails.",
          impactPts: 6,
          brainId: b.param,
          brainName: b.label,
          actionLabel: "Add directive",
          actionType: "link",
          href: `/brains/${encodeURIComponent(b.param)}?tab=memory`,
        });
      }
    },
    "memory_pulse",
  );

  // Compute 4-axis Memory Health score (0..100) in compiled Rust WASM (with deterministic fallback)
  const threshold = 75;
  const rustHealth = rustScoreMemoryHealth({
    activeFacts: activeFactCount,
    activeObs: totals.observations,
    activeModels: totals.mentalModels,
    activeDirs: totals.directives,
    unresolvedConflicts,
    weakFacts: uncorroboratedFacts,
    openGaps,
    activeBrains: activeMemoryBrains,
    consolidatedBrains,
    totalBrains: scope.length,
  });

  const consistency = rustHealth
    ? rustHealth.breakdown.consistency
    : Math.max(0, 100 - unresolvedConflicts * 12);
  const consolidation = rustHealth
    ? rustHealth.breakdown.consolidation
    : activeMemoryBrains === 0
      ? 40
      : Math.min(
          100,
          Math.round((consolidatedBrains / activeMemoryBrains) * 85) +
            (totals.mentalModels > 0 ? 15 : 0) -
            Math.min(25, unconsolidatedBrains * 8),
        );
  const corroboration = rustHealth
    ? rustHealth.breakdown.corroboration
    : activeFactCount === 0
      ? 50
      : Math.max(25, Math.round(100 - (uncorroboratedFacts / activeFactCount) * 140));
  const coverage = rustHealth
    ? rustHealth.breakdown.coverage
    : Math.max(
        20,
        100 -
          Math.min(24, missingDirectivesBrains * 8) -
          Math.min(30, openGaps * 2) -
          Math.min(20, emptyMemoryBrains * 4),
      );

  const score = rustHealth
    ? rustHealth.score
    : Math.max(
        0,
        Math.min(
          100,
          Math.round(
            consistency * 0.35 + consolidation * 0.25 + corroboration * 0.2 + coverage * 0.2,
          ),
        ),
      );
  const status: "healthy" | "degraded" | "critical" = rustHealth
    ? rustHealth.status
    : score >= 80
      ? "healthy"
      : score >= 55
        ? "degraded"
        : "critical";
  const needsRemediation =
    (rustHealth ? rustHealth.needsRemediation : score < threshold) ||
    unresolvedConflicts > 0 ||
    unconsolidatedBrains > 0;

  if (totals.memories === 0 && scope[0]) {
    steps.push({
      id: `rem:bootstrap:${scope[0].param}`,
      priority: "high",
      category: "bootstrap",
      title: `Seed foundational facts in ${scope[0].label}`,
      reason: "Retain initial facts, decisions, and directives to activate hybrid memory recall.",
      impactPts: 25,
      brainId: scope[0].param,
      brainName: scope[0].label,
      actionLabel: "Open Memory",
      actionType: "link",
      href: `/brains/${encodeURIComponent(scope[0].param)}?tab=memory`,
    });
  }

  const priRank: Record<RemediationStep["priority"], number> = {
    critical: 0,
    high: 1,
    medium: 2,
  };
  steps.sort((a, z) => priRank[a.priority] - priRank[z.priority] || z.impactPts - a.impactPts);

  const bankRank: Record<string, number> = {
    mental_model: 4,
    observation: 3,
    directive: 2,
    world: 1,
    experience: 1,
  };
  items.sort(
    (a, b) =>
      (bankRank[b.bankType] ?? 0) - (bankRank[a.bankType] ?? 0) ||
      b.proofCount - a.proofCount ||
      b.confidence - a.confidence ||
      b.occurredStart.localeCompare(a.occurredStart),
  );

  return {
    totals,
    health: {
      score,
      status,
      threshold,
      needsRemediation,
      breakdown: {
        consistency,
        consolidation: Math.max(0, consolidation),
        corroboration,
        coverage,
      },
      issues: {
        unresolvedConflicts,
        unconsolidatedBrains,
        uncorroboratedFacts,
        missingDirectivesBrains,
        openGaps,
        emptyMemoryBrains,
      },
    },
    remediationPlan: steps.slice(0, 6),
    items: items.slice(0, limit),
  };
}
