// Adaptive Knowledge Profile engine.
// Computes a real, per-viewer UserKnowledgeProfile strictly from the brains, pages, facts,
// review items, knowledge gaps, and external MCP connections the caller is admitted to see.
// Drives the Adaptive GenUI vision so Business users see Business surfaces, Delivery users see
// Delivery surfaces, Executives see cross-org strategy, and Governance users see Review & Quality.

import { canDoInView, effectivePublication } from "@secondary/policy";
import type {
  ActiveLensId,
  UserKnowledgeProfile,
} from "../../../../packages/contracts/src/agent-ui/index.ts";
import { viewOf } from "../auth.ts";
import { computeHealth, defaultTemplate, type HealthPage, TEMPLATES } from "../brains/model.ts";
import {
  admittedBrainParams,
  type Brain,
  type BrainTarget,
  brainTargetOf,
  buildBrainWithRole,
} from "../brains/open.ts";
import { type Seen, SKIP_TYPES } from "../brains/shared.ts";
import type { GapRow } from "../brains/store.ts";
import { humanIdsOf } from "../human.ts";
import { mapBatchedSettled } from "../lib/batch.ts";
import { authorizedMcpConnections } from "../mcp-hub/routes.ts";
import type { McpConnectionRecord } from "../mcp-hub/types.ts";
import { filterReadableUnits } from "../memory/routes.ts";
import type { MemoryConflictPair, MemoryUnitRow } from "../memory/store.ts";
import { type C, sess } from "../ux/util.ts";
import { mayDecide, proposalSources } from "../wiki/review.ts";
import {
  canGlobal,
  filterMarkdown,
  pageVisible,
  type Readable,
  readableMany,
} from "../wiki/routes.ts";
import { citationsOf, kindOfSubject, sectionsOf } from "../wiki/text.ts";
import type { Fact } from "../wiki/types.ts";

const BIZ_TYPES = new Set(["opportunity", "bid", "offer", "success_story"]);
const DEL_TYPES = new Set(["project", "risk_register", "commitments"]);
const CLI_TYPES = new Set(["client", "interaction", "stakeholders"]);
const ENG_TYPES = new Set(["method", "expertise", "offer", "decision_log"]);

const ROLE_DOMAIN: Record<string, { domain: ActiveLensId; weight: number; label: string }> = {
  head_bid: { domain: "business", weight: 42, label: "Bid & Pre-sales Lead" },
  sales_lead: { domain: "business", weight: 42, label: "Sales Lead" },
  account_mgr: { domain: "client", weight: 42, label: "Account Manager" },
  client_partner: { domain: "client", weight: 44, label: "Client Partner" },
  consultant: { domain: "delivery", weight: 36, label: "Consultant" },
  delivery_lead: { domain: "delivery", weight: 42, label: "Delivery Lead" },
  practice_lead: { domain: "engineering", weight: 42, label: "Practice Lead" },
  architect: { domain: "engineering", weight: 44, label: "Principal Architect" },
  engineer: { domain: "engineering", weight: 40, label: "Engineer" },
  ceo: { domain: "executive", weight: 48, label: "Chief Executive" },
  country_lead: { domain: "executive", weight: 42, label: "Country Director" },
  bl_head: { domain: "executive", weight: 42, label: "Business Line Head" },
  reviewer: { domain: "governance", weight: 45, label: "Knowledge Reviewer" },
  platform_admin: { domain: "governance", weight: 44, label: "Platform Admin" },
  auditor: { domain: "governance", weight: 45, label: "Auditor" },
};

const BIZ_BRAIN_RE = /\b(bid|sales|commercial|offer|pre-?sales|marketing|demand|pipeline)\b/i;
const DEL_BRAIN_RE = /\b(deliver|programme|project|quality|escal|ops|rollout|execution)\b/i;
const CLI_BRAIN_RE = /\b(account|client|customer|key-?account|partner|compte)\b/i;
const ENG_BRAIN_RE =
  /\b(engineer|tech|arch|practice|method|platform|studio|lab|craft|playbook|cloud|ai|data)\b/i;

const TOPIC_STOP = new Set(
  (
    "the and for with from into that this these those have has are was were will your our their " +
    "about over under between after before during without within page pages note notes log list " +
    "overview summary status update plan draft review item items topic topics section sections " +
    "les des une pour avec dans sur par est sont aux mais pas plus tout tous cette ces " +
    "compte rendu suivi mise jour projet equipe client global brain personal"
  ).split(" "),
);

export interface TopicStat {
  topic: string;
  count: number;
  brains: string[];
}

export interface SafePendingItem {
  id: string;
  kind: string;
  title: string;
  summary: string;
  createdAt: number;
  readable: boolean;
}

export interface PreloadedBrainMemory {
  stats: {
    counts: {
      world: number;
      experience: number;
      observation: number;
      mental_model: number;
      directive: number;
    };
    entities: number;
    links: number;
    superseded: number;
  };
  units: MemoryUnitRow[];
  conflicts: MemoryConflictPair[];
  timeline: MemoryUnitRow[];
}

export interface ProfileSnapshot {
  profile: UserKnowledgeProfile;
  seen: Seen[];
  mcpConnections: McpConnectionRecord[];
  factsByBrain: Map<string, Fact[]>;
  pendingByBrain: Map<string, number>;
  pendingItemsByBrain: Map<string, SafePendingItem[]>;
  gapsByBrain: Map<string, number>;
  gapsListByBrain: Map<string, GapRow[]>;
  topicsByBrain: Map<string, TopicStat[]>;
  memByBrain: Map<string, PreloadedBrainMemory>;
}

/** Extract dominant non-sensitive knowledge topics strictly from source-ACL-filtered page markdown. */
export function extractTopicsFromSeen(seen: readonly Seen[], limit = 24): TopicStat[] {
  const counts = new Map<string, { count: number; brains: Set<string> }>();
  for (const x of seen) {
    const bid = x.brain.param;
    const g = canGlobal(x.brain.view);
    for (const p of x.visible) {
      if (p.type === "journal") continue;
      // Strip any lines resting on unreadable sources before extracting section headings.
      const filteredMd = filterMarkdown(p.markdown, x.ok, g).text;
      const text = `${p.title} ${sectionsOf(filteredMd).join(" ")}`;
      const words = text
        .normalize("NFKD")
        .replace(/\p{M}+/gu, "")
        .toLowerCase()
        .match(/[a-z0-9][a-z0-9-]{2,26}/g);
      if (!words) continue;
      const perPage = new Set<string>();
      for (const w of words) {
        if (/^\d+$/.test(w) || TOPIC_STOP.has(w)) continue;
        perPage.add(w);
      }
      for (const w of perPage) {
        let entry = counts.get(w);
        if (!entry) {
          entry = { count: 0, brains: new Set() };
          counts.set(w, entry);
        }
        entry.count++;
        entry.brains.add(bid);
      }
    }
  }
  return [...counts.entries()]
    .map(([topic, v]) => ({ topic, count: v.count, brains: [...v.brains] }))
    .sort(
      (a, b) =>
        b.count - a.count || b.brains.length - a.brains.length || a.topic.localeCompare(b.topic),
    )
    .slice(0, limit);
}

/**
 * Ultra-fast single-wave snapshot builder: collapses 4 sequential DO RPC waves
 * (`brainRoleOf` + `brainSeeBundle` + `brainProfileBundle` + optional `mem`) into
 * ONE single parallel wave of `brainMasterBundle` at concurrency 24.
 */
export async function buildProfileSnapshotFast(
  c: C,
  lang: "en" | "fr" = "en",
  opts: { targets?: readonly BrainTarget[]; includeMemIds?: ReadonlySet<string> } = {},
): Promise<ProfileSnapshot> {
  const s = sess(c);
  const view = viewOf(s);
  const targets =
    opts.targets ??
    admittedBrainParams(c)
      .map((p) => brainTargetOf(c, p.param))
      .filter((t): t is BrainTarget => t !== null);

  const [humanIds, mcpConnections] = await Promise.all([
    humanIdsOf(c.env, s),
    authorizedMcpConnections(c),
  ]);

  const rawBundles = (
    await mapBatchedSettled(
      targets,
      24,
      async (t) => {
        const wantMem = opts.includeMemIds ? opts.includeMemIds.has(t.param) : false;
        // Optimistically check policy decide ability before RPC; filtered again after stored role check
        const mayDecidePolicy = t.personal || mayDecide(t.view, s.principal, t.nodeId).allowed;
        const bundle = await t.stub.brainMasterBundle(
          t.personal ? [] : humanIds,
          s.ctx.now,
          wantMem,
          mayDecidePolicy,
        );
        const brain = buildBrainWithRole(c, t, t.personal ? null : bundle.role);
        return { brain, bundle };
      },
      "master_bundle",
    )
  ).filter((x): x is NonNullable<typeof x> => x !== null);

  return assembleProfileSnapshot(c, s, view, rawBundles, mcpConnections, lang);
}

/** Build the viewer's full knowledge snapshot & inferred adaptive profile in 1 parallel DO RPC wave. */
export async function buildProfileSnapshot(
  c: C,
  brains: readonly Brain[],
  lang: "en" | "fr" = "en",
  opts: { includeMemIds?: ReadonlySet<string> } = {},
): Promise<ProfileSnapshot> {
  const s = sess(c);
  const view = viewOf(s);

  const [rawBundles, mcpConnections] = await Promise.all([
    mapBatchedSettled(
      brains,
      24,
      async (b) => {
        const wantMem = opts.includeMemIds ? opts.includeMemIds.has(b.param) : false;
        const bundle = await b.stub.brainMasterBundle([], s.ctx.now, wantMem, b.can.decide);
        return { brain: b, bundle };
      },
      "master_bundle_known",
    ),
    authorizedMcpConnections(c),
  ]);

  return assembleProfileSnapshot(
    c,
    s,
    view,
    rawBundles.filter((x): x is NonNullable<typeof x> => x !== null),
    mcpConnections,
    lang,
  );
}

async function assembleProfileSnapshot(
  c: C,
  s: ReturnType<typeof sess>,
  view: ReturnType<typeof viewOf>,
  rawBundles: {
    brain: Brain;
    bundle: Awaited<ReturnType<Brain["stub"]["brainMasterBundle"]>>;
  }[],
  mcpConnections: McpConnectionRecord[],
  lang: "en" | "fr",
): Promise<ProfileSnapshot> {
  // Parse eligible pending proposals and gather every source citation across pages + facts + pending
  // so ONE single batched `readableMany` checks all source ACLs across all brains at once!
  const prepared = rawBundles.map(({ brain, bundle }) => {
    const eligiblePending = brain.can.decide
      ? bundle.pending.filter((item) => brain.personal || item.authorId !== s.principal.id)
      : [];
    const parsedPending = eligiblePending.map((item) => {
      let rationale = "";
      let propTitle = "";
      const srcSet = new Set<string>(proposalSources(item));
      try {
        const parsed = JSON.parse(item.body ?? "{}") as {
          title?: unknown;
          rationale?: unknown;
          pages?: { markdown?: string }[];
        };
        propTitle = typeof parsed.title === "string" ? parsed.title : "";
        rationale = typeof parsed.rationale === "string" ? parsed.rationale.slice(0, 140) : "";
        if (Array.isArray(parsed.pages)) {
          for (const pg of parsed.pages) {
            if (typeof pg?.markdown === "string") {
              for (const cid of citationsOf(pg.markdown)) srcSet.add(cid);
            }
          }
        }
      } catch {
        // non-JSON body
      }
      return { item, propTitle, rationale, srcs: [...srcSet] };
    });

    const pageCites = bundle.pages.flatMap((p) => citationsOf(p.markdown));
    const factCites = bundle.facts.flatMap((f) => f.sourceIds);
    const pendingCites = parsedPending.flatMap((p) => p.srcs);
    return {
      brain,
      bundle,
      parsedPending,
      allIds: [...pageCites, ...factCites, ...pendingCites],
    };
  });

  const oks = await readableMany(
    c,
    prepared.map((r) => ({
      w: { view: r.brain.view, personal: r.brain.personal, stub: r.brain.stub },
      ids: r.allIds,
    })),
  );

  const seen: Seen[] = [];
  const factsByBrain = new Map<string, Fact[]>();
  const pendingByBrain = new Map<string, number>();
  const pendingItemsByBrain = new Map<string, SafePendingItem[]>();
  const gapsByBrain = new Map<string, number>();
  const gapsListByBrain = new Map<string, GapRow[]>();
  const topicsByBrain = new Map<string, TopicStat[]>();
  const memByBrain = new Map<string, PreloadedBrainMemory>();

  // Source-ACL filter any preloaded memory bundles concurrently
  const memEntries = prepared.filter((r) => r.bundle.mem !== null);
  await mapBatchedSettled(
    memEntries,
    24,
    async (r) => {
      const m = r.bundle.mem;
      if (!m) return;
      const conflictUnits = m.conflicts.flatMap((pair) => [pair.newer, pair.older]);
      const [safeUnits, safeTimeline, safeConflictUnits] = await Promise.all([
        filterReadableUnits(c, r.brain, m.units),
        filterReadableUnits(c, r.brain, m.timeline),
        conflictUnits.length ? filterReadableUnits(c, r.brain, conflictUnits) : Promise.resolve([]),
      ]);
      const okConflictIds = new Set(safeConflictUnits.map((u) => u.id));
      const safeConflicts = m.conflicts.filter(
        (pair) => okConflictIds.has(pair.newer.id) && okConflictIds.has(pair.older.id),
      );
      memByBrain.set(r.brain.param, {
        stats: m.stats,
        units: safeUnits,
        conflicts: safeConflicts,
        timeline: safeTimeline,
      });
    },
    "profile_mem_acl",
  );

  for (let i = 0; i < prepared.length; i++) {
    const r = prepared[i] as (typeof prepared)[number];
    const ok = (oks[i] ?? new Map()) as Readable;
    const { brain, bundle, parsedPending } = r;

    const visible = bundle.pages.filter((p) => pageVisible(citationsOf(p.markdown), ok));
    const template = bundle.config.template ?? defaultTemplate(brain.facts.type);
    const freshnessDays = bundle.meta?.freshnessDays ?? 180;
    const findings = brain.can.decide && bundle.health ? bundle.health.openFindings : null;
    const backlog = brain.can.decide && bundle.health ? bundle.health.openProposals : null;
    const pagesForHealth: HealthPage[] = visible.map((p) => ({
      id: p.id,
      type: p.type,
      markdown: p.markdown,
      updatedAt: p.updatedAt,
    }));
    const health = computeHealth({
      pages: pagesForHealth,
      now: s.ctx.now,
      freshnessDays,
      lint: findings,
      backlog,
      expected: TEMPLATES[template].collections
        .map((x) => x.type)
        .filter((t) => !SKIP_TYPES.has(t)),
      skipTypes: SKIP_TYPES,
    });
    seen.push({
      brain,
      pages: bundle.pages,
      visible,
      ok,
      config: bundle.config,
      template,
      publication: effectivePublication(brain.facts, bundle.config.publication),
      freshnessDays,
      findings,
      backlog,
      health,
    });

    const visibleFacts = bundle.facts.filter(
      (f) => !f.sourceIds.length || f.sourceIds.every((id) => ok.has(id)),
    );
    const pendingItems: SafePendingItem[] = parsedPending.map(
      ({ item, propTitle, rationale, srcs }) => {
        const readable = srcs.every((id) => ok.has(id));
        return {
          id: item.id,
          kind: item.kind.startsWith("wiki_") ? "wiki_proposal" : item.kind,
          title: readable ? propTitle || item.label : "Restricted proposal",
          summary: readable ? rationale : "",
          createdAt: item.createdAt,
          readable,
        };
      },
    );

    const bid = brain.param;
    factsByBrain.set(bid, visibleFacts);
    pendingByBrain.set(bid, pendingItems.length);
    pendingItemsByBrain.set(bid, pendingItems);
    gapsByBrain.set(bid, bundle.gaps.length);
    gapsListByBrain.set(bid, bundle.gaps);
  }

  const perBrain = seen.map((x) => ({
    brain: x.brain,
    visibleFacts: factsByBrain.get(x.brain.param) ?? [],
    pendingItems: pendingItemsByBrain.get(x.brain.param) ?? [],
    gaps: gapsListByBrain.get(x.brain.param) ?? [],
  }));

  const collectionCounts: Record<string, number> = {};
  let totalPages = 0;
  let healthSum = 0;
  let healthCount = 0;
  let pendingReviews = 0;
  let openRisks = 0;
  let openCommitments = 0;
  let recentDecisions = 0;
  let openGaps = 0;

  let bizPages = 0;
  let delPages = 0;
  let cliPages = 0;
  let engPages = 0;
  let personalPages = 0;
  let sharedPages = 0;
  let accountBrains = 0;
  let managedBrains = 0;

  let bestBiz: { id: string; score: number } | null = null;
  let bestDel: { id: string; score: number } | null = null;
  let bestCli: { id: string; score: number } | null = null;
  let bestEng: { id: string; score: number } | null = null;
  let bestExec: { id: string; score: number } | null = null;
  let bestGov: { id: string; score: number } | null = null;

  for (const x of seen) {
    const bid = x.brain.param;
    const n = x.visible.length;
    totalPages += n;
    if (n > 0) {
      healthSum += x.health.score;
      healthCount++;
    }
    if (x.brain.personal) personalPages += n;
    else sharedPages += n;
    if (x.brain.facts.type === "account") accountBrains++;
    if (x.brain.can.manage || x.brain.can.decide) managedBrains++;
    topicsByBrain.set(bid, extractTopicsFromSeen([x], 24));

    let brainBiz = 0;
    let brainDel = 0;
    let brainCli = 0;
    let brainEng = 0;
    for (const p of x.visible) {
      collectionCounts[p.type] = (collectionCounts[p.type] ?? 0) + 1;
      if (BIZ_TYPES.has(p.type)) {
        bizPages++;
        brainBiz++;
      }
      if (DEL_TYPES.has(p.type)) {
        delPages++;
        brainDel++;
      }
      if (CLI_TYPES.has(p.type)) {
        cliPages++;
        brainCli++;
      }
      if (ENG_TYPES.has(p.type)) {
        engPages++;
        brainEng++;
      }
    }

    if (!x.brain.personal) {
      const bizScore =
        brainBiz * 3 +
        (BIZ_BRAIN_RE.test(x.brain.label) ? 16 : 0) +
        (x.template === "bid" ? 14 : 0);
      if (bizScore > 0 && (!bestBiz || bizScore > bestBiz.score))
        bestBiz = { id: bid, score: bizScore };

      const delScore =
        brainDel * 3 +
        (DEL_BRAIN_RE.test(x.brain.label) ? 16 : 0) +
        (x.template === "team" ? 6 : 0);
      if (delScore > 0 && (!bestDel || delScore > bestDel.score))
        bestDel = { id: bid, score: delScore };

      const cliScore =
        brainCli * 3 +
        (x.brain.facts.type === "account" ? 18 : 0) +
        (x.template === "account" ? 12 : 0) +
        (CLI_BRAIN_RE.test(x.brain.label) ? 10 : 0);
      if (cliScore > 0 && (!bestCli || cliScore > bestCli.score))
        bestCli = { id: bid, score: cliScore };

      const engScore =
        brainEng * 3 +
        (ENG_BRAIN_RE.test(x.brain.label) ? 16 : 0) +
        (x.template === "practice" ? 14 : 0);
      if (engScore > 0 && (!bestEng || engScore > bestEng.score))
        bestEng = { id: bid, score: engScore };

      const execScore = (bid === "core" ? 30 : 0) + n;
      if (!bestExec || execScore > bestExec.score) bestExec = { id: bid, score: execScore };
    }
  }

  for (const pb of perBrain) {
    const bid = pb.brain.param;
    factsByBrain.set(bid, pb.visibleFacts);
    pendingByBrain.set(bid, pb.pendingItems.length);
    pendingItemsByBrain.set(bid, pb.pendingItems);
    gapsByBrain.set(bid, pb.gaps.length);
    gapsListByBrain.set(bid, pb.gaps);
    pendingReviews += pb.pendingItems.length;
    openGaps += pb.gaps.length;

    // Count distinct subjects per fact kind (risk, commitment, decision).
    const seenSubjects = new Set<string>();
    for (const f of pb.visibleFacts) {
      if (seenSubjects.has(f.subject)) continue;
      seenSubjects.add(f.subject);
      const kind = kindOfSubject(f.subject);
      if (kind === "risk") openRisks++;
      else if (kind === "commitment") openCommitments++;
      else if (kind === "decision") recentDecisions++;
    }
    if (!pb.brain.personal) {
      const govScore =
        pb.pendingItems.length * 5 + pb.gaps.length * 3 + (pb.brain.can.decide ? 10 : 0);
      if (!bestGov || govScore > bestGov.score) bestGov = { id: bid, score: govScore };
    }
  }

  // ---- Compute real multi-signal domain affinity scores (0..100) across 7 domains ----
  const raw: Record<ActiveLensId, number> = {
    business: 10,
    delivery: 10,
    client: 8,
    engineering: 8,
    executive: 8,
    governance: 8,
    personal: 12,
  };

  // 1. Role signals
  const roleLabels: string[] = [];
  for (const r of s.principal.roleIds) {
    const m = ROLE_DOMAIN[r];
    if (m) {
      raw[m.domain] += m.weight;
      roleLabels.push(m.label);
    } else {
      roleLabels.push(r.replace(/_/g, " "));
    }
  }

  // 2. Actual knowledge content signals inside the user's Second Brain
  raw.business += Math.min(45, bizPages * 2 + (bestBiz ? 12 : 0) + (accountBrains > 0 ? 6 : 0));
  raw.delivery += Math.min(
    45,
    delPages * 2 + openRisks * 3 + openCommitments * 2 + (bestDel ? 12 : 0),
  );
  raw.client += Math.min(45, cliPages * 3 + accountBrains * 8 + (bestCli ? 10 : 0));
  raw.engineering += Math.min(45, engPages * 2 + recentDecisions * 3 + (bestEng ? 12 : 0));
  const sharedBrainCount = seen.filter((x) => !x.brain.personal).length;
  raw.executive += Math.min(40, sharedBrainCount >= 5 ? 24 : sharedBrainCount * 3);
  const canConfigure = canDoInView(view, s.principal, "core", "configure").allowed;
  raw.governance += Math.min(
    45,
    pendingReviews * 4 + openGaps * 2 + (canConfigure ? 15 : 0) + (managedBrains >= 3 ? 10 : 0),
  );
  if (sharedPages === 0 && personalPages > 0) {
    raw.personal += 55;
  } else {
    raw.personal += Math.min(28, personalPages * 2);
  }

  // Normalize affinities into crisp 0..100 percentages relative to max signal.
  const maxScore = Math.max(1, ...Object.values(raw));
  const affinities: Record<ActiveLensId, number> = {
    business: Math.round((raw.business / maxScore) * 100),
    delivery: Math.round((raw.delivery / maxScore) * 100),
    client: Math.round((raw.client / maxScore) * 100),
    engineering: Math.round((raw.engineering / maxScore) * 100),
    executive: Math.round((raw.executive / maxScore) * 100),
    governance: Math.round((raw.governance / maxScore) * 100),
    personal: Math.round((raw.personal / maxScore) * 100),
  };

  const order: ActiveLensId[] = [
    "business",
    "delivery",
    "client",
    "engineering",
    "executive",
    "governance",
    "personal",
  ];
  const ranked = [...order].sort((a, b) => raw[b] - raw[a]);
  const primaryDomain = ranked[0] ?? "personal";
  const secondCandidate = ranked.find(
    (d) => d !== primaryDomain && !(sharedPages > 0 && d === "personal"),
  );
  const secondaryDomain: ActiveLensId | null =
    secondCandidate && affinities[secondCandidate] >= 70 ? secondCandidate : null;
  const hybrid = secondaryDomain !== null;

  const topTopics = extractTopicsFromSeen(seen, 24);

  // Build concise, factual reasons explaining the adaptive vision.
  const reasons: string[] = [];
  if (primaryDomain === "business") {
    if (bizPages > 0)
      reasons.push(
        lang === "fr"
          ? `${bizPages} pages commerciales et offres`
          : `${bizPages} commercial, bid & offer pages`,
      );
    if (accountBrains > 0)
      reasons.push(
        lang === "fr"
          ? `${accountBrains} cerveaux comptes clients`
          : `${accountBrains} client account brains`,
      );
  } else if (primaryDomain === "delivery") {
    if (delPages > 0)
      reasons.push(
        lang === "fr"
          ? `${delPages} pages projets et delivery`
          : `${delPages} project & delivery pages`,
      );
    if (openRisks > 0)
      reasons.push(
        lang === "fr" ? `${openRisks} risques actifs suivis` : `${openRisks} tracked risks`,
      );
  } else if (primaryDomain === "client") {
    if (accountBrains > 0)
      reasons.push(
        lang === "fr"
          ? `${accountBrains} comptes clients actifs`
          : `${accountBrains} active client accounts`,
      );
    if (cliPages > 0)
      reasons.push(
        lang === "fr"
          ? `${cliPages} fiches clients et interactions`
          : `${cliPages} client & interaction pages`,
      );
  } else if (primaryDomain === "engineering") {
    if (engPages > 0)
      reasons.push(
        lang === "fr"
          ? `${engPages} pages méthodes et expertises`
          : `${engPages} method & expertise pages`,
      );
    if (recentDecisions > 0)
      reasons.push(
        lang === "fr"
          ? `${recentDecisions} décisions techniques tracées`
          : `${recentDecisions} recorded decisions`,
      );
  } else if (primaryDomain === "executive") {
    reasons.push(
      lang === "fr"
        ? `Vue transverse sur ${sharedBrainCount} cerveaux`
        : `Cross-org visibility across ${sharedBrainCount} brains`,
    );
  } else if (primaryDomain === "governance") {
    if (pendingReviews > 0)
      reasons.push(
        lang === "fr"
          ? `${pendingReviews} propositions à valider`
          : `${pendingReviews} pending reviews`,
      );
    if (openGaps > 0)
      reasons.push(
        lang === "fr" ? `${openGaps} lacunes détectées` : `${openGaps} open knowledge gaps`,
      );
  } else {
    reasons.push(
      lang === "fr"
        ? `${personalPages} notes personnelles actives`
        : `${personalPages} active personal pages`,
    );
  }
  if (hybrid && secondaryDomain) {
    reasons.push(
      lang === "fr"
        ? `Synthèse hybride avec ${secondaryDomain} (${affinities[secondaryDomain]}%)`
        : `Hybrid synthesis with ${secondaryDomain} (${affinities[secondaryDomain]}%)`,
    );
  }
  if (mcpConnections.length > 0) {
    reasons.push(
      lang === "fr"
        ? `${mcpConnections.length} connecteur(s) MCP actif(s)`
        : `${mcpConnections.length} connected MCP source${mcpConnections.length === 1 ? "" : "s"}`,
    );
  }

  const suggestedPrompts = buildSuggestedPrompts(primaryDomain, mcpConnections, lang);

  const profile: UserKnowledgeProfile = {
    primaryDomain,
    secondaryDomain,
    hybrid,
    affinities,
    reasons,
    roleLabels,
    brainCount: seen.length,
    totalPages,
    avgHealth: healthCount ? Math.round(healthSum / healthCount) : 0,
    pendingReviews,
    openRisks,
    openCommitments,
    recentDecisions,
    openGaps,
    collectionCounts,
    topTopics,
    primaryBrains: {
      business: bestBiz?.id ?? null,
      delivery: bestDel?.id ?? null,
      client: bestCli?.id ?? null,
      engineering: bestEng?.id ?? null,
      executive: bestExec?.id ?? null,
      governance: bestGov?.id ?? null,
      personal: "me",
    },
    mcpConnections: mcpConnections.map((m) => ({
      id: m.id,
      name: m.name,
      scope: m.scope,
      status: m.lastStatus,
      toolCount: m.discoveredTools.length,
    })),
    suggestedPrompts,
  };

  return {
    profile,
    seen,
    mcpConnections,
    factsByBrain,
    pendingByBrain,
    pendingItemsByBrain,
    gapsByBrain,
    gapsListByBrain,
    topicsByBrain,
    memByBrain,
  };
}

function buildSuggestedPrompts(
  domain: ActiveLensId,
  mcps: readonly McpConnectionRecord[],
  lang: "en" | "fr",
): string[] {
  const mcpPrompt = mcps[0]
    ? lang === "fr"
      ? `Afficher le flux MCP ${mcps[0].name}`
      : `Show live MCP feed from ${mcps[0].name}`
    : null;
  if (lang === "fr") {
    const map: Record<ActiveLensId, string[]> = {
      business: [
        "Montre mon pipeline commercial et mes engagements",
        "Quelles sont mes prochaines actions prioritaires ?",
        "Comparer la qualité de mes cerveaux commerciaux",
      ],
      delivery: [
        "Quels sont les risques et blocages actifs en Delivery ?",
        "Afficher la matrice de santé des cerveaux",
        "Quelles lacunes de connaissance manquent à l'équipe ?",
      ],
      client: [
        "Quelles interactions clients et engagements sont récents ?",
        "Afficher les risques comptes et prochaines actions",
        "Quels sujets dominent nos comptes clients ?",
      ],
      engineering: [
        "Afficher nos méthodes, décisions techniques et expertises",
        "Quels thèmes dominent notre base d'ingénierie ?",
        "Quelles lacunes techniques restent à documenter ?",
      ],
      executive: [
        "Matrice de santé de l'organisation et radar qualité",
        "Quels risques stratégiques et décisions clés ressortent ?",
        "Quelles actions prioritaires sont en attente ?",
      ],
      governance: [
        "Afficher la file de revue humaine en attente",
        "Quelles questions restent sans réponse ?",
        "Analyser la matrice qualité et le flux de gouvernance",
      ],
      personal: [
        "Carte de mon second cerveau personnel",
        "Mes décisions, engagements et prochaines actions",
        "Quels sujets dominent mes notes ?",
      ],
    };
    return mcpPrompt ? [...map[domain].slice(0, 2), mcpPrompt] : map[domain];
  }
  const map: Record<ActiveLensId, string[]> = {
    business: [
      "Show active bids, opportunities, and client commitments",
      "What are my next priority actions across commercial brains?",
      "Compare knowledge quality across commercial brains",
    ],
    delivery: [
      "Show open delivery risks and key decisions",
      "Show the multi-brain health matrix for delivery",
      "Show knowledge gaps across delivery brains",
    ],
    client: [
      "Show recent client interactions, stakeholders, and commitments",
      "What account risks and priority actions need attention?",
      "Show dominant topics across client accounts",
    ],
    engineering: [
      "Show engineering methods, architecture decisions, and expertise",
      "What technical topics and playbooks dominate our brains?",
      "Show open engineering knowledge gaps",
    ],
    executive: [
      "Show organisation health matrix and quality radar",
      "Show strategic risks and recent decisions",
      "What priority actions and reviews are waiting?",
    ],
    governance: [
      "Show the human review queue waiting for decision",
      "What unanswered knowledge gaps are growing?",
      "Show the quality matrix and governance flow",
    ],
    personal: [
      "Map my personal second brain and recent activity",
      "Show my commitments, decisions, and next actions",
      "Show dominant topics in my notes",
    ],
  };
  return mcpPrompt ? [...map[domain].slice(0, 2), mcpPrompt] : map[domain];
}
