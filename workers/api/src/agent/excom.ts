// Executive Committee (ExCom) Decision Intelligence & Decision Room API.
//
// Delivers strictly caller-scoped, fail-closed decision intelligence across admitted brains:
//   - GET  /v1/agent/data/excom-brief     BLUF portfolio pulse, exposure radar, truth conflicts,
//                                         strategic risks, decision ledger + drift watch, blind spots
//   - POST /v1/agent/excom/stress-test    Pre-mortem decision simulator: cross-brain TEMPR recall,
//                                         live contradiction detection, active directives, risks & gaps
//   - POST /v1/agent/excom/decisions      Interactive-session-only audited ExCom decision recording
//                                         into Living Memory (with Memory Defense, R-110/R-111,
//                                         Idempotency-Key, and fail-closed audit receipt)
//
// Standing security & ethics invariants:
//   1. Strictly anti-surveillance: scores ONLY brains, accounts, risks, conflicts, and decisions.
//      NEVER ranks, profiles, or scores individual employees.
//   2. NDA named grants and source-ACL checks (`filterReadableUnits`, `readableMany`) apply on
//      every unit, conflict pair, wiki fact, and guardrail count. Never reveals unadmitted brains.
//   3. `POST /v1/agent/excom/decisions` refuses PAT/MCP (`s.internal`) with 403.

import { Hono } from "hono";
import { excludePersonalSegments, maskContacts } from "../ai/segments.ts";
import { requireOrg } from "../auth.ts";
import { admittedBrainParams, type Brain, brainOf, needBrain } from "../brains/open.ts";
import { mapBatchedSettled } from "../lib/batch.ts";
import { withFastCache } from "../lib/fast-cache.ts";
import { checkIdempotency, storeIdempotency } from "../lib/idempotency.ts";
import { rustEngineInfo, rustScoreExposure } from "../lib/rust.ts";
import {
  buildSparseVector,
  cosineSimilarity,
  detectContradiction,
  screenMemoryDefense,
} from "../memory/engine.ts";
import { filterReadableUnits } from "../memory/routes.ts";
import type { MemoryUnitRow } from "../memory/store.ts";
import { detectSensitivity } from "../sensitivity.ts";
import { tenantStub } from "../stubs.ts";
import type { AppEnv } from "../types.ts";
import { audit, type C, notFound, readObject, sess, text } from "../ux/util.ts";
import { readableMany } from "../wiki/routes.ts";
import { kindOfSubject, titleOfSubject } from "../wiki/text.ts";
import type { Fact } from "../wiki/types.ts";
import { buildProfileSnapshotFast, type ProfileSnapshot } from "./profile.ts";

export type ExcomFocus = "all" | "risks" | "conflicts" | "decisions";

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
  focus: ExcomFocus;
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

const VALID_FOCUS = new Set<ExcomFocus>(["all", "risks", "conflicts", "decisions"]);
const UNIT_ID_RE = /^(?:mem|obs)_[a-f0-9]{16}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/;
const RATE_EXCOM_PER_MIN = 30;
const DAY_MS = 86_400_000;

function isValidIso(v: unknown): v is string {
  return typeof v === "string" && ISO_RE.test(v) && Number.isFinite(Date.parse(v));
}

function normalizeFocus(raw: string | undefined): ExcomFocus {
  return raw && VALID_FOCUS.has(raw as ExcomFocus) ? (raw as ExcomFocus) : "all";
}

function tokensOf(s: string): Set<string> {
  const words = s
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .match(/[a-z0-9]{3,28}/g);
  const stop = new Set([
    "the",
    "and",
    "for",
    "with",
    "from",
    "that",
    "this",
    "have",
    "will",
    "should",
    "into",
    "our",
    "are",
    "not",
    "but",
    "can",
    "all",
    "any",
    "les",
    "des",
    "une",
    "pour",
    "avec",
    "dans",
    "sur",
    "nous",
    "vous",
  ]);
  const out = new Set<string>();
  for (const w of words ?? []) {
    if (!stop.has(w)) out.add(w);
  }
  return out;
}

function tokenOverlapCount(a: Set<string>, b: Set<string>): number {
  let hits = 0;
  for (const w of a) {
    if (b.has(w)) hits++;
  }
  return hits;
}

function unitSnippet(u: MemoryUnitRow): ExcomConflictUnit {
  return {
    id: u.id,
    text: u.text.slice(0, 320),
    bankType: u.bankType,
    validAt: u.validAt,
    occurredStart: u.occurredStart,
    proofCount: u.proofCount,
    confidence: u.confidence,
  };
}

function groupWikiFactsByKind(
  snap: ProfileSnapshot,
  wantKind: "risk" | "decision" | "commitment",
): ExcomFactItem[] {
  const grouped = new Map<string, ExcomFactItem>();
  for (const x of snap.seen) {
    const b = x.brain;
    const facts = snap.factsByBrain.get(b.param) ?? [];
    for (const f of facts) {
      if (kindOfSubject(f.subject) !== wantKind) continue;
      const key = `${b.param}::${f.subject}`;
      let entry = grouped.get(key);
      if (!entry) {
        entry = {
          key,
          brainId: b.param,
          brainName: b.label,
          title: titleOfSubject(f.subject),
          status: "open",
          severity: null,
          owner: null,
          due: null,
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
  return [...grouped.values()].sort(
    (a, b) =>
      sevRank(a.severity) - sevRank(b.severity) ||
      b.validAt.localeCompare(a.validAt) ||
      a.title.localeCompare(b.title),
  );
}

/**
 * Resolve the complete ExCom Decision Brief from an already-fetched ProfileSnapshot.
 * Reuses `snap` with zero duplicate wiki/fact/gap DO RPCs, adding only parallel memory reads.
 */
export async function resolveExcomBriefFromSnap(
  c: C,
  snap: ProfileSnapshot,
  focus: ExcomFocus = "all",
  limit = 8,
): Promise<ExcomBriefData> {
  const s = sess(c);
  const now = s.ctx.now;
  const org = requireOrg(s);
  const cap = Math.max(1, Math.min(12, limit));

  // Evaluate memory signals across up to 32 admitted brains in parallel (global first, personal last).
  const brainPriority = (b: Brain) => (b.facts.type === "global" ? 0 : b.personal ? 2 : 1);
  const orderedSeen = [...snap.seen].sort(
    (a, b) => brainPriority(a.brain) - brainPriority(b.brain),
  );
  const memTargets = orderedSeen.slice(0, 32);

  const memPerBrain = (
    await mapBatchedSettled(
      memTargets,
      24,
      async (x) => {
        const b = x.brain;
        const preloaded = snap.memByBrain.get(b.param);
        if (preloaded) {
          return {
            brain: b,
            stats: preloaded.stats,
            conflicts: preloaded.conflicts,
            timeline: preloaded.timeline,
          };
        }
        const bundle = await b.stub.brainExcomMemBundle();
        const stats = bundle.stats;
        const rawConflicts = bundle.conflicts;
        const rawTimeline = bundle.timeline;

        // Source-ACL filter every conflict unit and timeline unit for this caller
        const conflictUnits: MemoryUnitRow[] = [];
        for (const pair of rawConflicts) {
          conflictUnits.push(pair.newer, pair.older);
        }
        const [safeTimeline, safeConflictUnits] = await Promise.all([
          filterReadableUnits(c, b, rawTimeline),
          filterReadableUnits(c, b, conflictUnits),
        ]);
        const okConflictIds = new Set(safeConflictUnits.map((u) => u.id));
        const conflicts = rawConflicts.filter(
          (pair) => okConflictIds.has(pair.newer.id) && okConflictIds.has(pair.older.id),
        );
        return {
          brain: b,
          stats,
          conflicts,
          timeline: safeTimeline,
        };
      },
      "excom_mem_bundle",
    )
  ).filter((x): x is NonNullable<typeof x> => x !== null);

  const memByBrain = new Map(memPerBrain.map((m) => [m.brain.param, m]));

  // Aggregate wiki facts across all admitted brains
  const allRisks = groupWikiFactsByKind(snap, "risk");
  const allCommitments = groupWikiFactsByKind(snap, "commitment");
  const allWikiDecisions = groupWikiFactsByKind(snap, "decision");

  const risksByBrain = new Map<string, { total: number; high: number }>();
  for (const r of allRisks) {
    const cur = risksByBrain.get(r.brainId) ?? { total: 0, high: 0 };
    cur.total++;
    if (r.severity && /high|critical|urgent/i.test(r.severity)) cur.high++;
    risksByBrain.set(r.brainId, cur);
  }

  // Truth conflicts & conflicted unit IDs (for Decision Drift Watch)
  const truthConflicts: ExcomConflictItem[] = [];
  const conflictedUnitIds = new Set<string>();
  let activeDirectives = 0;
  let uncorroboratedClaims = 0;

  const blindSpots: ExcomBlindSpotItem[] = [];

  for (const m of memPerBrain) {
    if (m.stats) {
      activeDirectives += m.stats.counts.directive;
    }
    for (const pair of m.conflicts) {
      conflictedUnitIds.add(pair.newer.id);
      conflictedUnitIds.add(pair.older.id);
      truthConflicts.push({
        id: pair.id,
        brainId: m.brain.param,
        brainName: m.brain.label,
        reason: pair.reason,
        similarity: pair.similarity,
        newer: unitSnippet(pair.newer),
        older: unitSnippet(pair.older),
      });
    }
    for (const u of m.timeline) {
      if (
        u.status === "active" &&
        (u.bankType === "world" || u.bankType === "observation") &&
        u.proofCount < 2 &&
        u.confidence < 0.78
      ) {
        uncorroboratedClaims++;
        blindSpots.push({
          id: `uncor:${u.id}`,
          kind: "uncorroborated",
          brainId: m.brain.param,
          brainName: m.brain.label,
          title: u.entities[0] ? `Single-source claim: ${u.entities[0]}` : "Single-source claim",
          detail: u.text.slice(0, 180),
          ageDays: Math.max(0, Math.round((now - Date.parse(u.recordedAt)) / DAY_MS)),
        });
      }
    }
  }

  truthConflicts.sort((a, b) => b.similarity - a.similarity);

  // Add open unanswered knowledge gaps as blind spots
  let totalKnowledgeGaps = 0;
  for (const x of snap.seen) {
    const gaps = snap.gapsListByBrain.get(x.brain.param) ?? [];
    totalKnowledgeGaps += gaps.length;
    for (const g of gaps) {
      blindSpots.push({
        id: `gap:${g.id}`,
        kind: "gap",
        brainId: x.brain.param,
        brainName: x.brain.label,
        title: g.question.slice(0, 140),
        detail: `${g.hits} unanswered ask${g.hits === 1 ? "" : "s"} in ${x.brain.label}`,
        ageDays: Math.max(0, Math.round((now - g.lastAt) / DAY_MS)),
      });
    }
  }
  blindSpots.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "gap" ? -1 : 1;
    return b.ageDays - a.ageDays;
  });

  // Exposure & Attention Radar (strictly brains/accounts, NEVER people!)
  const exposureRadar: ExcomExposureItem[] = [];
  let healthSum = 0;
  let healthCount = 0;
  let pendingReviews = 0;
  let aiRestrictedBrains = 0;
  let ndaScopedBrains = 0;

  const nonPersonalSeen = snap.seen.filter((x) => !x.brain.personal);
  const healthPool = nonPersonalSeen.length ? nonPersonalSeen : snap.seen;

  for (const x of snap.seen) {
    const b = x.brain;
    const bid = b.param;
    const pending = snap.pendingByBrain.get(bid) ?? 0;
    const gaps = snap.gapsByBrain.get(bid) ?? 0;
    const riskStat = risksByBrain.get(bid) ?? { total: 0, high: 0 };
    const mem = memByBrain.get(bid);
    const conflictCount = mem?.conflicts.length ?? 0;

    pendingReviews += pending;

    if (healthPool.includes(x) && x.visible.length > 0) {
      healthSum += x.health.score;
      healthCount++;
    }

    // Guardrail counts strictly over admitted brains (never reveals hidden NDA scopes)
    if (!b.personal && b.vn) {
      let cur = org.nodes.get(b.vn.id);
      let isNda = false;
      let isAiRestricted = false;
      while (cur) {
        if (cur.facts.NDA === "yes") isNda = true;
        if (cur.kind === "account" && cur.facts["AI use with client"] !== "allowed") {
          isAiRestricted = true;
        }
        cur = cur.parentId ? org.nodes.get(cur.parentId) : undefined;
      }
      if (isNda) ndaScopedBrains++;
      if (isNda || isAiRestricted) aiRestrictedBrains++;
    }

    const rustExp = rustScoreExposure({
      health: x.health.score,
      conflicts: conflictCount,
      risks: riskStat.total,
      highRisks: riskStat.high,
      gaps,
      pending,
    });
    const lowHealthPenalty = Math.max(0, 75 - x.health.score) * 0.7;
    const rawScore =
      lowHealthPenalty +
      conflictCount * 18 +
      riskStat.high * 14 +
      Math.max(0, riskStat.total - riskStat.high) * 7 +
      Math.min(gaps, 5) * 4 +
      Math.min(pending, 6) * 3;
    const exposureScore = rustExp
      ? rustExp.score
      : Math.max(0, Math.min(100, Math.round(rawScore)));

    const severity: ExcomExposureItem["severity"] = rustExp
      ? rustExp.severity
      : exposureScore >= 60
        ? "critical"
        : exposureScore >= 35
          ? "elevated"
          : exposureScore >= 18
            ? "watch"
            : "healthy";

    const reasons: string[] = [];
    if (conflictCount > 0) {
      reasons.push(`${conflictCount} truth conflict${conflictCount === 1 ? "" : "s"}`);
    }
    if (riskStat.total > 0) {
      reasons.push(
        riskStat.high > 0
          ? `${riskStat.total} open risk${riskStat.total === 1 ? "" : "s"} (${riskStat.high} high)`
          : `${riskStat.total} open risk${riskStat.total === 1 ? "" : "s"}`,
      );
    }
    if (x.health.score < 70 && x.visible.length > 0) {
      reasons.push(`Health ${x.health.score}%`);
    }
    if (gaps > 0) {
      reasons.push(`${gaps} knowledge gap${gaps === 1 ? "" : "s"}`);
    }
    if (pending > 0) {
      reasons.push(`${pending} pending review${pending === 1 ? "" : "s"}`);
    }
    if (!reasons.length) {
      reasons.push("Nominal coverage and zero conflicts");
    }

    exposureRadar.push({
      brainId: bid,
      brainName: b.label,
      brainType: b.facts.type,
      health: x.health.score,
      pages: x.visible.length,
      risks: riskStat.total,
      conflicts: conflictCount,
      gaps,
      pending,
      exposureScore,
      severity,
      reasons,
    });
  }

  exposureRadar.sort(
    (a, b) =>
      b.exposureScore - a.exposureScore ||
      b.conflicts - a.conflicts ||
      b.risks - a.risks ||
      a.brainName.localeCompare(b.brainName),
  );

  // ExCom Decision Ledger + Drift Watch
  const decisionLedger: ExcomDecisionItem[] = [];
  for (const m of memPerBrain) {
    for (const u of m.timeline) {
      const isExcomDecision =
        u.tags.includes("excom_decision") ||
        u.tags.includes("decision") ||
        u.meta.excomDecision === true;
      if (!isExcomDecision) continue;
      const isSuperseded = u.status === "superseded";
      const hasConflict = conflictedUnitIds.has(u.id);
      const drift = isSuperseded || hasConflict;
      const driftReason = isSuperseded
        ? "Superseded by a newer memory"
        : hasConflict
          ? "Active conflicting evidence detected"
          : null;
      decisionLedger.push({
        id: u.id,
        source: "memory",
        brainId: m.brain.param,
        brainName: m.brain.label,
        title:
          typeof u.meta.title === "string" && u.meta.title.trim()
            ? u.meta.title.trim()
            : u.text.slice(0, 88),
        text: u.text.slice(0, 320),
        status: u.status,
        owner: typeof u.meta.owner === "string" && u.meta.owner.trim() ? u.meta.owner.trim() : null,
        validAt: u.validAt,
        recordedAt: u.recordedAt,
        proofCount: u.proofCount,
        confidence: u.confidence,
        drift,
        driftReason,
        tags: u.tags,
      });
    }
  }
  for (const wd of allWikiDecisions) {
    decisionLedger.push({
      id: wd.key,
      source: "wiki",
      brainId: wd.brainId,
      brainName: wd.brainName,
      title: wd.title,
      text: `${wd.title} (${wd.status}${wd.owner ? `, owner: ${wd.owner}` : ""})`,
      status: wd.status,
      owner: wd.owner,
      validAt: wd.validAt,
      recordedAt: wd.validAt,
      proofCount: wd.verified ? 2 : 1,
      confidence: wd.confidence,
      drift: /revisit|blocked|superseded|reversed/i.test(wd.status),
      driftReason: /revisit|blocked|superseded|reversed/i.test(wd.status)
        ? `Wiki status marked ${wd.status}`
        : null,
      tags: ["wiki_decision"],
    });
  }
  decisionLedger.sort(
    (a, b) => Number(b.drift) - Number(a.drift) || b.recordedAt.localeCompare(a.recordedAt),
  );

  const exposedBrains = exposureRadar.filter((r) => r.exposureScore >= 35).length;
  const driftingDecisions = decisionLedger.filter((d) => d.drift).length;

  const writableBrains = snap.seen
    .filter((x) => x.brain.can.contribute)
    .map((x) => ({ id: x.brain.param, name: x.brain.label, type: x.brain.facts.type }))
    .sort((a, b) => Number(a.id === "me") - Number(b.id === "me") || a.name.localeCompare(b.name));

  return {
    focus,
    generatedAt: new Date(now).toISOString(),
    kpis: {
      portfolioHealth: healthCount ? Math.round(healthSum / healthCount) : 0,
      brainsCount: snap.seen.length,
      exposedBrains,
      openRisks: allRisks.length,
      truthConflicts: truthConflicts.length,
      pendingReviews,
      knowledgeGaps: totalKnowledgeGaps,
      decisionsTracked: decisionLedger.length,
      driftingDecisions,
      uncorroboratedClaims,
    },
    exposureRadar: exposureRadar.slice(0, cap),
    truthConflicts: truthConflicts.slice(0, cap),
    strategicRisks: allRisks.slice(0, cap),
    openCommitments: allCommitments.slice(0, cap),
    decisionLedger: decisionLedger.slice(0, cap),
    blindSpots: blindSpots.slice(0, cap),
    guardrails: {
      aiRestrictedBrains,
      ndaScopedBrains,
      activeDirectives,
      writableBrains,
    },
  };
}

export async function resolveExcomBrief(
  c: C,
  focus: ExcomFocus = "all",
  limit = 8,
): Promise<ExcomBriefData> {
  const orderedIds = admittedBrainParams(c)
    .map((p) => p.param)
    .sort(
      (a, b) =>
        Number(b === "core") - Number(a === "core") || Number(a === "me") - Number(b === "me"),
    )
    .slice(0, 32);
  const snap = await buildProfileSnapshotFast(c, "en", {
    includeMemIds: new Set(orderedIds),
  });
  return resolveExcomBriefFromSnap(c, snap, focus, limit);
}

/** ExCom routes mounted under /v1 inside agentRoutes(). */
export function excomRoutes(): Hono<AppEnv> {
  const r = new Hono<AppEnv>();

  // ---- GET /v1/agent/data/excom-brief : Full caller-scoped ExCom Decision Brief ----
  r.get("/agent/data/excom-brief", async (c) => {
    const t0 = performance.now();
    const focus = normalizeFocus(c.req.query("focus"));
    const limit = Math.min(Math.max(Number.parseInt(c.req.query("limit") ?? "8", 10) || 8, 1), 12);
    const { data, hit } = await withFastCache(c, `excom-brief:${focus}:${limit}`, () =>
      resolveExcomBrief(c, focus, limit),
    );
    const ms = Math.max(0.1, Number((performance.now() - t0).toFixed(1)));
    const rust = rustEngineInfo();
    c.header("Cache-Control", "no-store");
    c.header(
      "Server-Timing",
      `excom_brief;dur=${ms};desc="${hit ? "hit" : "miss"}", rust_wasm;desc="v${rust.version}"`,
    );
    return c.json(data);
  });

  // ---- POST /v1/agent/excom/stress-test : Decision Pre-Mortem & Readiness Simulator ----
  r.post("/agent/excom/stress-test", async (c) => {
    const t0 = performance.now();
    const s = sess(c);
    const limited = await tenantStub(c.env, s.tenantId).hit(
      `excom_stress:${s.principal.id}`,
      s.ctx.now,
      RATE_EXCOM_PER_MIN,
    );
    if (limited.limited) {
      c.header("Retry-After", String(limited.retryAfter));
      return c.json({ error: "rate_limited" }, 429);
    }

    const body = await readObject(c);
    const proposal = text(
      body.proposal ?? body.decision ?? body.query,
      8,
      1_500,
      "invalid_proposal",
    );
    const asOf = isValidIso(body.asOf) ? body.asOf : null;
    const requestedIds = Array.isArray(body.brainIds)
      ? body.brainIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : null;

    const admittedParams = admittedBrainParams(c)
      .map((x) => x.param)
      .sort(
        (a, b) =>
          Number(b === "core") - Number(a === "core") || Number(a === "me") - Number(b === "me"),
      );
    const targetParams = requestedIds?.length
      ? requestedIds.slice(0, 12)
      : admittedParams.slice(0, 24);

    const resolvedBrains = await Promise.all(targetParams.map((p) => brainOf(c, p)));
    // Fail-closed: if caller explicitly requested an unreadable brain ID, return 404
    if (requestedIds?.length && resolvedBrains.some((b) => !b)) {
      throw notFound();
    }
    const brains = resolvedBrains.filter((b): b is Brain => Boolean(b));
    if (!brains.length) throw notFound();

    const proposalVec = buildSparseVector(proposal);
    const proposalTokens = tokensOf(proposal);

    const perBrain = await Promise.all(
      brains.map(async (b) => {
        const [recalled, rawDirectives, rawActive, rawFacts, gaps] = await Promise.all([
          b.stub
            .memRecall(
              {
                query: proposal,
                types: ["world", "experience", "observation", "mental_model"],
                limit: 6,
                asOf,
                bumpRecall: false,
              },
              s.ctx.now,
            )
            .catch(() => ({
              hits: [],
              temporalWindow: null,
              armCounts: { semantic: 0, bm25: 0, graph: 0, temporal: 0 },
            })),
          b.stub.memList({ types: ["directive"], limit: 12 }).catch(() => [] as MemoryUnitRow[]),
          b.stub
            .memList({ types: ["world", "experience"], limit: 60 })
            .catch(() => [] as MemoryUnitRow[]),
          b.stub.wikiFacts({ validOnly: true, limit: 150 }).catch(() => [] as Fact[]),
          b.stub.gapList("open", 20).catch(() => []),
        ]);

        // Source-ACL filter every memory unit and wiki fact
        const [safeRecUnits, safeDirectives, safeActive] = await Promise.all([
          filterReadableUnits(
            c,
            b,
            recalled.hits.map((h) => h.unit),
          ),
          filterReadableUnits(c, b, rawDirectives),
          filterReadableUnits(c, b, rawActive),
        ]);
        const okRecIds = new Set(safeRecUnits.map((u) => u.id));
        const safeHits = recalled.hits.filter((h) => okRecIds.has(h.unit.id));

        const factSrcs = [...new Set(rawFacts.flatMap((f) => f.sourceIds))];
        const [readableFactSrcs] = factSrcs.length
          ? await readableMany(c, [
              { w: { view: b.view, personal: b.personal, stub: b.stub }, ids: factSrcs },
            ])
          : [new Map<string, unknown>()];
        const safeFacts = rawFacts.filter(
          (f) => !f.sourceIds.length || f.sourceIds.every((id) => readableFactSrcs?.has(id)),
        );

        return {
          b,
          hits: safeHits,
          directives: safeDirectives,
          active: safeActive,
          facts: safeFacts,
          gaps,
        };
      }),
    );

    const conflicts: {
      brainId: string;
      brainName: string;
      unitId: string;
      text: string;
      bankType: string;
      reason: string;
      similarity: number;
      validAt: string;
      proofCount: number;
    }[] = [];
    const conflictUnitIds = new Set<string>();

    const directives: {
      brainId: string;
      brainName: string;
      unitId: string;
      text: string;
      relevant: boolean;
    }[] = [];

    const supporting: {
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
    }[] = [];

    const risks: {
      brainId: string;
      brainName: string;
      title: string;
      severity: string | null;
      status: string;
      owner: string | null;
    }[] = [];

    const blindSpots: {
      brainId: string;
      brainName: string;
      kind: "gap" | "weak_evidence";
      text: string;
    }[] = [];

    for (const entry of perBrain) {
      const { b, hits, directives: brainDirs, active, facts, gaps } = entry;

      // 1. Live contradiction check between the proposed ExCom decision and active memories
      for (const u of active) {
        const sim = cosineSimilarity(proposalVec, buildSparseVector(`${u.text} ${u.context}`));
        if (sim < 0.24) continue;
        const check = detectContradiction(proposal, u.text, sim);
        if (check.conflict) {
          conflictUnitIds.add(u.id);
          conflicts.push({
            brainId: b.param,
            brainName: b.label,
            unitId: u.id,
            text: u.text.slice(0, 320),
            bankType: u.bankType,
            reason: check.reason,
            similarity: Number(sim.toFixed(3)),
            validAt: u.validAt,
            proofCount: u.proofCount,
          });
        }
      }

      // 2. Supporting TEMPR evidence (excluding units already flagged as conflicts)
      for (const h of hits) {
        if (conflictUnitIds.has(h.unit.id)) continue;
        supporting.push({
          brainId: b.param,
          brainName: b.label,
          unitId: h.unit.id,
          bankType: h.unit.bankType,
          text: h.unit.text.slice(0, 320),
          proofCount: h.unit.proofCount,
          confidence: h.unit.confidence,
          validAt: h.unit.validAt,
          score: Number(h.finalScore.toFixed(4)),
          arms: Object.keys(h.ranks),
        });
      }

      // 3. Standing governance directives in this brain
      for (const d of brainDirs) {
        const overlap = tokenOverlapCount(proposalTokens, tokensOf(d.text));
        directives.push({
          brainId: b.param,
          brainName: b.label,
          unitId: d.id,
          text: d.text.slice(0, 280),
          relevant: overlap > 0 || hits.length > 0,
        });
      }

      // 4. Related open wiki risks (grouped by subject)
      const groupedRisks = new Map<
        string,
        { title: string; severity: string | null; status: string; owner: string | null }
      >();
      for (const f of facts) {
        if (kindOfSubject(f.subject) !== "risk") continue;
        let item = groupedRisks.get(f.subject);
        if (!item) {
          item = {
            title: titleOfSubject(f.subject),
            severity: null,
            status: "open",
            owner: null,
          };
          groupedRisks.set(f.subject, item);
        }
        if (f.predicate === "severity") item.severity = f.object;
        else if (f.predicate === "status") item.status = f.object;
        else if (f.predicate === "owner") item.owner = f.object;
      }
      for (const item of groupedRisks.values()) {
        const overlap = tokenOverlapCount(proposalTokens, tokensOf(`${item.title} ${b.label}`));
        if (overlap > 0 || (hits.length > 0 && /high|critical|urgent/i.test(item.severity ?? ""))) {
          risks.push({
            brainId: b.param,
            brainName: b.label,
            ...item,
          });
        }
      }

      // 5. Related unanswered knowledge gaps
      for (const g of gaps) {
        if (tokenOverlapCount(proposalTokens, tokensOf(g.question)) > 0) {
          blindSpots.push({
            brainId: b.param,
            brainName: b.label,
            kind: "gap",
            text: `Unanswered gap (${g.hits} asks): ${g.question}`,
          });
        }
      }
    }

    conflicts.sort((a, b) => b.similarity - a.similarity);
    supporting.sort((a, b) => b.score - a.score);
    directives.sort((a, b) => Number(b.relevant) - Number(a.relevant));

    const topSupporting = supporting.slice(0, 8);
    const topConflicts = conflicts.slice(0, 8);
    const topRisks = risks.slice(0, 6);
    const topDirectives = directives.filter((d) => d.relevant).slice(0, 6);

    const lowProofCount = topSupporting.filter((x) => x.proofCount < 2).length;
    if (topSupporting.length > 0 && lowProofCount === topSupporting.length) {
      blindSpots.push({
        brainId: topSupporting[0]?.brainId ?? brains[0]?.param ?? "global",
        brainName: topSupporting[0]?.brainName ?? brains[0]?.label ?? "Portfolio",
        kind: "weak_evidence",
        text: "All matching supporting memories are single-source (proof count 1). Corroborate before irreversible commitment.",
      });
    }
    if (topSupporting.length === 0) {
      blindSpots.push({
        brainId: brains[0]?.param ?? "global",
        brainName: brains[0]?.label ?? "Portfolio",
        kind: "weak_evidence",
        text: "Zero grounded supporting memories matched this proposal across your admitted brains.",
      });
    }

    const corroborated = topSupporting.filter((x) => x.proofCount >= 2).length;
    const highRisks = topRisks.filter((x) => /high|critical|urgent/i.test(x.severity ?? "")).length;
    const otherRisks = topRisks.length - highRisks;

    let score = topSupporting.length
      ? 45 + Math.min(35, topSupporting.length * 7 + corroborated * 5)
      : 22;
    score -= topConflicts.length * 24;
    score -= highRisks * 10 + otherRisks * 5;
    score -= blindSpots.length * 6;
    score -= Math.min(topDirectives.length, 3) * 4;
    const confidence = Math.max(5, Math.min(98, Math.round(score)));

    const verdict: "ready" | "caution" | "needs_alignment" =
      topConflicts.length > 0 || confidence < 42
        ? "needs_alignment"
        : topRisks.length > 0 ||
            blindSpots.length > 0 ||
            topDirectives.length > 0 ||
            topSupporting.length < 2 ||
            confidence < 72
          ? "caution"
          : "ready";

    const recommendedNextSteps: string[] = [];
    if (topConflicts.length > 0) {
      recommendedNextSteps.push(
        `Reconcile ${topConflicts.length} conflicting ground-truth memor${topConflicts.length === 1 ? "y" : "ies"} before ratifying (or record with auto-supersede).`,
      );
    }
    if (topDirectives.length > 0) {
      recommendedNextSteps.push(
        `Verify compliance against ${topDirectives.length} standing governance directive${topDirectives.length === 1 ? "" : "s"} in affected brains.`,
      );
    }
    if (topRisks.length > 0) {
      recommendedNextSteps.push(
        `Assign explicit mitigation owners for ${topRisks.length} linked strategic risk${topRisks.length === 1 ? "" : "s"}.`,
      );
    }
    if (blindSpots.length > 0) {
      recommendedNextSteps.push(
        "Close highlighted knowledge gaps or corroborate single-source evidence with a second verified source.",
      );
    }
    if (!recommendedNextSteps.length) {
      recommendedNextSteps.push(
        "Evidence is corroborated with zero active conflicts. Record the ratified ExCom decision with a review date to track drift.",
      );
    }

    const summary =
      verdict === "needs_alignment"
        ? `Hold ratification: ${topConflicts.length} active contradiction${topConflicts.length === 1 ? "" : "s"} and ${topRisks.length} linked risk${topRisks.length === 1 ? "" : "s"} detected across ${brains.length} admitted brain${brains.length === 1 ? "" : "s"}.`
        : verdict === "caution"
          ? `Proceed with guardrails: ${topSupporting.length} supporting memor${topSupporting.length === 1 ? "y" : "ies"} found, alongside ${topRisks.length} risk${topRisks.length === 1 ? "" : "s"}, ${topDirectives.length} directive${topDirectives.length === 1 ? "" : "s"}, and ${blindSpots.length} blind spot${blindSpots.length === 1 ? "" : "s"}.`
          : `Ready for ratification: ${topSupporting.length} grounded memor${topSupporting.length === 1 ? "y" : "ies"} corroborate this decision with zero active truth conflicts.`;

    const elapsedMs = Math.max(0.1, Number((performance.now() - t0).toFixed(1)));
    c.header("Cache-Control", "no-store");
    c.header("Server-Timing", `excom_stress;dur=${elapsedMs}`);
    return c.json({
      proposal,
      asOf,
      verdict,
      confidence,
      summary,
      supporting: topSupporting,
      conflicts: topConflicts,
      risks: topRisks,
      directives: topDirectives,
      blindSpots: blindSpots.slice(0, 6),
      recommendedNextSteps,
      brainsEvaluated: brains.map((b) => ({ id: b.param, name: b.label, type: b.facts.type })),
      latencyMs: elapsedMs,
    });
  });

  // ---- POST /v1/agent/excom/decisions : Audited Interactive-Session-Only ExCom Decision Recording ----
  r.post("/agent/excom/decisions", async (c) => {
    const s = sess(c);
    // Strict security boundary: ratifying an ExCom decision requires an interactive human session
    if (s.internal) {
      return c.json(
        {
          error: "forbidden",
          reason: "Recording ExCom decisions requires an interactive human session",
        },
        403,
      );
    }
    if (!s.switches.contribute) return c.json({ error: "switched_off", switch: "contribute" }, 503);

    const idem = checkIdempotency(c);
    if (idem?.hit) return idem.hit;

    const limited = await tenantStub(c.env, s.tenantId).hit(
      `excom_decide:${s.principal.id}`,
      s.ctx.now,
      RATE_EXCOM_PER_MIN,
    );
    if (limited.limited) {
      c.header("Retry-After", String(limited.retryAfter));
      return c.json({ error: "rate_limited" }, 429);
    }

    const body = await readObject(c);
    const brainId = text(body.brainId, 1, 80, "invalid_brain_id");
    const b = await needBrain(c, brainId, "contribute");
    if (b instanceof Response) return b;

    const title = text(body.title, 3, 140, "invalid_title");
    const decision = text(body.decision ?? body.text, 6, 3_000, "invalid_decision");
    const rationale = typeof body.rationale === "string" ? body.rationale.trim().slice(0, 600) : "";
    const owner = typeof body.owner === "string" ? body.owner.trim().slice(0, 100) : "";
    const reviewDate = isValidIso(body.reviewDate) ? body.reviewDate : null;
    const causedByUnitId =
      typeof body.causedByUnitId === "string" && UNIT_ID_RE.test(body.causedByUnitId)
        ? body.causedByUnitId
        : null;
    const userTags = Array.isArray(body.tags)
      ? body.tags
          .filter((x): x is string => typeof x === "string")
          .map((x) => x.trim().slice(0, 40))
          .filter(Boolean)
          .slice(0, 8)
      : [];

    const combinedText = [
      `ExCom Decision: ${title}.`,
      decision,
      rationale ? `Rationale: ${rationale}` : "",
      owner ? `Owner: ${owner}.` : "",
      reviewDate ? `Review date: ${reviewDate.slice(0, 10)}.` : "",
    ]
      .filter(Boolean)
      .join(" ");

    const cfg = await b.stub.memGetConfig();

    // 1. Deterministic Memory Defense (secret/PII/Luhn card scanner)
    const defense = screenMemoryDefense(combinedText);
    if (!defense.clean && cfg.defenseMode === "block") {
      return c.json(
        {
          error: "memory_defense_blocked",
          reason: `Blocked sensitive credentials before storage: ${defense.matchedTypes.join(", ")}`,
          matchedTypes: defense.matchedTypes,
        },
        422,
      );
    }

    let safeText = defense.redactedText;
    let strippedPersonal = 0;

    // 2. R-110 / R-111 personal-segment redaction & contact masking on shared brains
    const flags = detectSensitivity({ body: safeText });
    if (!b.personal) {
      const seg = excludePersonalSegments(safeText);
      strippedPersonal = seg.excluded.length;
      safeText = maskContacts(seg.kept).trim();
      if (safeText.length < 6) {
        return c.json(
          {
            error: "empty_after_redaction",
            reason: "Decision contained only personal or sensitive segments",
          },
          422,
        );
      }
      if (flags.length > 0 && body.acknowledgedFlags !== true) {
        return c.json(
          {
            error: "sensitivity_flags_pending",
            reason: "Sensitive content detected; acknowledge flags to record in a shared brain",
            flags,
          },
          422,
        );
      }
    }

    // 3. Fail-closed governance rule check
    const rule = await tenantStub(c.env, s.tenantId).entEvalRule({
      action: "propose_page",
      brainId: b.param,
      brainType: b.facts.type,
      actorType: "human",
      actorRoles: s.principal.roleIds,
      hasFlags: flags.length > 0 || !defense.clean,
    });
    if (rule && rule.action === "block") {
      return c.json({ error: "blocked_by_rule", reason: rule.message, ruleId: rule.ruleId }, 403);
    }

    // 4. Pre-write fail-closed audit receipt
    const okAudit = await audit(c, {
      action: "excom.decision.record",
      nodeId: b.nodeId,
      scopeId: b.scope,
      decision: "allow",
      reason: `Record ExCom decision: ${title.slice(0, 80)}`,
      revision: null,
    });
    if (!okAudit) return c.json({ error: "audit_unavailable" }, 503);

    const nowIso = new Date(s.ctx.now).toISOString();
    const res = await b.stub.memRetain(
      {
        bankType: "experience",
        text: safeText,
        context: "ExCom Decision",
        occurredStart: nowIso,
        validAt: nowIso,
        sourceIds: [],
        gateNodeId: b.nodeId,
        authorId: s.principal.id,
        tags: [...new Set(["excom_decision", ...userTags])],
        resolveEntities: true,
        confidence: 0.92,
        causedByUnitId,
        causalRelation: causedByUnitId ? "caused_by" : null,
        autoSupersede: body.autoSupersede === true,
        meta: {
          excomDecision: true,
          title,
          owner: owner || null,
          reviewDate,
          rationale: rationale || null,
          redactedTypes: defense.matchedTypes,
        },
      },
      s.ctx.now,
    );

    const payload = {
      brainId: b.param,
      brainName: b.label,
      unit: {
        id: res.unit.id,
        bankType: res.unit.bankType,
        text: res.unit.text,
        context: res.unit.context,
        validAt: res.unit.validAt,
        recordedAt: res.unit.recordedAt,
        tags: res.unit.tags,
        entities: res.unit.entities,
        proofCount: res.unit.proofCount,
        confidence: res.unit.confidence,
        meta: res.unit.meta,
        status: res.unit.status,
      },
      conflicts: res.conflicts,
      defense: {
        clean: defense.clean,
        matchedTypes: defense.matchedTypes,
        strippedPersonal,
      },
    };
    return storeIdempotency(c, idem?.key ?? null, 201, payload);
  });

  return r;
}
