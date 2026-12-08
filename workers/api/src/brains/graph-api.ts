// Fail-closed Hindsight-Grade Federated Enterprise Knowledge Graph API.
// GET /v1/graph?scope=all|core|<deptId>|<brainId>&asOf=<ISO>&includeWiki=1&includeMemory=1&includeConflicts=1&includeHistory=0&limit=180
//
// Security invariants:
// 1. Fail-closed 404 if caller requests a scope (brain or department) they cannot read (never leaks NDA existence).
// 2. Every wiki page is filtered through `seeBrains` + `filterMarkdown` before links/summaries are extracted.
// 3. Every memory unit and BOTH endpoints of every conflict pair pass `filterReadableUnits` (source-ACL).
// 4. Cross-brain canonical entity bridges are computed strictly over the caller's admitted brains only.

import { Hono } from "hono";
import { requireOrg, viewOf } from "../auth.ts";
import { humanIdsOf } from "../human.ts";
import { mapBatchedSettled } from "../lib/batch.ts";
import { withFastCache } from "../lib/fast-cache.ts";
import { rustEngineInfo, rustPrecomputeGraphLayout } from "../lib/rust.ts";
import { filterReadableUnits } from "../memory/routes.ts";
import type { MemoryUnitRow } from "../memory/store.ts";
import type { AppDeps, AppEnv } from "../types.ts";
import { bad, notFound, sess } from "../ux/util.ts";
import { canGlobal, filterMarkdown } from "../wiki/routes.ts";
import { citationsOf, linksOf, summaryOf } from "../wiki/text.ts";
import { admittedBrainParams, type Brain, brainOf } from "./open.ts";
import { SKIP_TYPES, seeBrains } from "./shared.ts";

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

const PRIORITY_BRAINS = [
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
  "d_amaris",
];

const priorityRank = (id: string): number => {
  const idx = PRIORITY_BRAINS.indexOf(id);
  return idx === -1 ? 999 : idx;
};

const normEntityKey = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const unitVisibleAt = (
  u: MemoryUnitRow,
  asOfMs: number | null,
  includeHistory: boolean,
): boolean => {
  if (asOfMs === null) {
    return includeHistory ? true : u.status === "active";
  }
  const validMs = Date.parse(u.validAt || u.recordedAt);
  if (Number.isFinite(validMs) && validMs > asOfMs) return false;
  if (u.invalidAt) {
    const invMs = Date.parse(u.invalidAt);
    if (Number.isFinite(invMs) && invMs <= asOfMs) {
      return includeHistory;
    }
  }
  return true;
};

export function graphApiRoutes(_deps: AppDeps): Hono<AppEnv> {
  const r = new Hono<AppEnv>();

  r.get("/graph", async (c) => {
    const t0 = Date.now();
    const s = sess(c);
    const view = viewOf(s);
    const org = requireOrg(s);

    const scope = (c.req.query("scope") ?? "all").trim();
    const includeWiki = c.req.query("includeWiki") !== "0";
    const includeMemory = c.req.query("includeMemory") !== "0";
    const includeConflicts = c.req.query("includeConflicts") !== "0";
    const includeHistory = c.req.query("includeHistory") === "1";

    const rawAsOf = (c.req.query("asOf") ?? "").trim();
    let asOfMs: number | null = null;
    if (rawAsOf) {
      const parsed = Date.parse(rawAsOf);
      if (!Number.isFinite(parsed)) throw bad("invalid_as_of");
      asOfMs = parsed;
    }

    const rawLimit = Number(c.req.query("limit") ?? "180");
    const nodeLimit = Number.isFinite(rawLimit)
      ? Math.max(20, Math.min(320, Math.trunc(rawLimit)))
      : 180;

    const humanIds = await humanIdsOf(c.env, s);
    const allAdmitted = admittedBrainParams(c).filter((p) => p.param !== "me");

    // Determine target brain params based on `scope` (fail-closed 404 on unreadable/NDA scope)
    let targetParams: { param: string }[] = [];
    if (scope === "all") {
      targetParams = [...allAdmitted]
        .sort(
          (a, z) => priorityRank(a.param) - priorityRank(z.param) || a.param.localeCompare(z.param),
        )
        .slice(0, 16);
    } else {
      const scopeNode = view.nodes.get(scope);
      if (scope === "me") {
        targetParams = [{ param: "me" }];
      } else if (scopeNode?.kind === "department") {
        // Department scope: include the department brain itself + all admitted circles inside it
        const deptSet = new Set<string>([scope]);
        for (const cid of scopeNode.childIds) deptSet.add(cid);
        targetParams = allAdmitted.filter((p) => deptSet.has(p.param));
        if (!targetParams.length) throw notFound();
      } else {
        // Single brain scope
        const match = allAdmitted.find((p) => p.param === scope);
        if (!match) throw notFound();
        targetParams = [match];
      }
    }

    const cacheKey = `graph:${scope}:${Number(includeWiki)}:${Number(includeMemory)}:${Number(includeConflicts)}:${Number(includeHistory)}:${rawAsOf}:${nodeLimit}`;
    const { data, hit } = await withFastCache(c, cacheKey, async () => {
      const opened = (
        await mapBatchedSettled(
          targetParams,
          24,
          (p) => brainOf(c, p.param, humanIds),
          "graph_open",
        )
      ).filter((b): b is Brain => b !== null);
      if (!opened.length && scope !== "all") throw notFound();

      const seenList = includeWiki ? await seeBrains(c, opened) : [];
      const seenByParam = new Map(seenList.map((x) => [x.brain.param, x]));

      const singleMode = opened.length === 1;
      const perBrainWikiCap = singleMode ? 48 : 5;
      const perBrainMemCap = singleMode ? 60 : 18;

      const nodes: FederatedGraphNode[] = [];
      const edges: FederatedGraphEdge[] = [];
      const edgeKeys = new Set<string>();
      const nodeById = new Map<string, FederatedGraphNode>();

      const deptLabelOf = (b: Brain): { id: string | null; name: string } => {
        if (b.param === "core") return { id: "core", name: "Company Global" };
        if (b.param === "me") return { id: "me", name: "Personal Brain" };
        if (b.vn?.kind === "account") return { id: "accounts", name: "Strategic Accounts" };
        const deptId = b.vn?.dept ?? (b.vn?.kind === "department" ? b.vn.id : null);
        if (deptId) {
          const dn = org.nodes.get(deptId);
          return { id: deptId, name: dn?.label ?? b.label };
        }
        return { id: null, name: b.label };
      };

      const addEdge = (e: FederatedGraphEdge) => {
        const k = `${e.from}|${e.to}|${e.kind}`;
        if (e.from === e.to || edgeKeys.has(k)) return;
        edgeKeys.add(k);
        edges.push(e);
      };

      const addNode = (n: FederatedGraphNode) => {
        if (nodeById.has(n.id)) return;
        nodeById.set(n.id, n);
        nodes.push(n);
      };

      // Track canonical entities across brains to synthesize cross-department bridge edges
      const entityByKey = new Map<string, { nodeId: string; brainId: string; label: string }[]>();

      await mapBatchedSettled(
        opened,
        24,
        async (b) => {
          const dept = deptLabelOf(b);

          // 1. Wiki Pages layer (strictly source-ACL filtered)
          if (includeWiki) {
            const seen = seenByParam.get(b.param);
            if (seen) {
              const g = canGlobal(b.view);
              const visible = seen.visible
                .filter((p) => !SKIP_TYPES.has(p.type))
                .filter((p) => (asOfMs === null ? true : p.createdAt <= asOfMs))
                .sort((a, z) => z.updatedAt - a.updatedAt)
                .slice(0, perBrainWikiCap);

              const prepared = visible.map((p) => {
                const filteredMd = filterMarkdown(p.markdown, seen.ok, g).text;
                const readableCites = citationsOf(filteredMd).filter((sid) => seen.ok.has(sid));
                return { p, filteredMd, readableCites, safeSummary: summaryOf(filteredMd) };
              });

              const localPageIds = new Set(prepared.map((x) => x.p.id));
              for (const { p, readableCites, safeSummary } of prepared) {
                const nid = `wp:${b.param}:${p.id}`;
                addNode({
                  id: nid,
                  rawId: p.id,
                  kind: "wiki",
                  label: p.title,
                  summary: safeSummary || `${p.type} page in ${b.label}`,
                  brainId: b.param,
                  brainName: b.label,
                  departmentId: dept.id,
                  departmentName: dept.name,
                  degree: 0,
                  confidence: 1,
                  proofCount: readableCites.length,
                  status: "published",
                  validAt: new Date(p.createdAt).toISOString(),
                  invalidAt: null,
                  updatedAt: new Date(p.updatedAt).toISOString(),
                  tags: [p.type],
                  pageType: p.type,
                  revision: p.revision,
                });
              }

              // Explicit [[wikilink]] edges
              for (const { p, filteredMd } of prepared) {
                for (const rawTarget of linksOf(filteredMd)) {
                  const target = rawTarget.includes(":")
                    ? (rawTarget.split(":").at(-1) ?? rawTarget)
                    : rawTarget;
                  if (target === p.id || !localPageIds.has(target)) continue;
                  addEdge({
                    from: `wp:${b.param}:${p.id}`,
                    to: `wp:${b.param}:${target}`,
                    kind: "wikilink",
                    relation: "links_to",
                    weight: 0.85,
                    brainId: b.param,
                  });
                }
              }

              // Shared-source edges
              const bySource = new Map<string, string[]>();
              for (const { p, readableCites } of prepared) {
                for (const sid of readableCites) {
                  const list = bySource.get(sid) ?? [];
                  if (list.length < 6) list.push(p.id);
                  bySource.set(sid, list);
                }
              }
              for (const pids of bySource.values()) {
                for (let i = 0; i < pids.length; i++) {
                  for (let j = i + 1; j < pids.length; j++) {
                    addEdge({
                      from: `wp:${b.param}:${pids[i]}`,
                      to: `wp:${b.param}:${pids[j]}`,
                      kind: "shared_source",
                      relation: "shared_source",
                      weight: 0.5,
                      brainId: b.param,
                    });
                  }
                }
              }
            }
          }

          // 2. Hindsight Living Memory + Entities + Causal/Supersedes + Unresolved Conflicts layer
          if (includeMemory) {
            const bundle = await b.stub
              .brainGraphBundle(perBrainMemCap, includeHistory || asOfMs !== null, includeConflicts)
              .catch(() => null);
            if (!bundle) return;
            const mg = bundle.graph;
            const rawConflicts = bundle.conflicts;

            const temporalUnits = mg.units.filter((u) => unitVisibleAt(u, asOfMs, includeHistory));
            const safeUnits = await filterReadableUnits(c, b, temporalUnits);
            const okUnitIds = new Set(safeUnits.map((u) => u.id));
            const safeUe = mg.unitEntities.filter((x) => okUnitIds.has(x.unitId));
            const okEntIds = new Set(safeUe.map((x) => x.entityId));
            const safeEntities = mg.entities.filter((e) => okEntIds.has(e.id));

            for (const e of safeEntities) {
              const nid = `me:${b.param}:${e.id}`;
              addNode({
                id: nid,
                rawId: e.id,
                kind: "entity",
                label: e.canonicalName,
                summary: `${e.entityType} (${e.mentionCount} mentions${e.aliases.length ? `, aliases: ${e.aliases.slice(0, 3).join(", ")}` : ""})`,
                brainId: b.param,
                brainName: b.label,
                departmentId: dept.id,
                departmentName: dept.name,
                degree: 0,
                confidence: 0.95,
                proofCount: e.mentionCount,
                status: "active",
                validAt: new Date(e.firstSeenAt).toISOString(),
                invalidAt: null,
                updatedAt: new Date(e.lastSeenAt).toISOString(),
                tags: [e.entityType],
                entityType: e.entityType,
              });
              const key = normEntityKey(e.canonicalName);
              if (key.length >= 3) {
                const arr = entityByKey.get(key) ?? [];
                arr.push({ nodeId: nid, brainId: b.param, label: e.canonicalName });
                entityByKey.set(key, arr);
              }
            }

            for (const u of safeUnits) {
              const nid = `mu:${b.param}:${u.id}`;
              const titleMeta =
                typeof u.meta.title === "string"
                  ? u.meta.title
                  : typeof u.meta.name === "string"
                    ? u.meta.name
                    : null;
              const shortLabel = titleMeta
                ? titleMeta
                : u.text.length > 56
                  ? `${u.text.slice(0, 53)}...`
                  : u.text;
              addNode({
                id: nid,
                rawId: u.id,
                kind: u.bankType,
                label: shortLabel,
                summary: u.text,
                brainId: b.param,
                brainName: b.label,
                departmentId: dept.id,
                departmentName: dept.name,
                degree: 0,
                confidence: u.confidence,
                proofCount: u.proofCount,
                status: u.status === "superseded" ? "superseded" : "active",
                validAt: u.validAt || u.recordedAt,
                invalidAt: u.invalidAt,
                updatedAt: u.recordedAt,
                tags: u.tags,
              });
            }

            // Causal, supersedes, and semantic memory links
            for (const link of mg.links) {
              if (!okUnitIds.has(link.fromId) || !okUnitIds.has(link.toId)) continue;
              const kind: HindsightEdgeKind =
                link.linkType === "supersedes"
                  ? "supersedes"
                  : link.linkType === "causal"
                    ? "causal"
                    : "semantic";
              addEdge({
                from: `mu:${b.param}:${link.fromId}`,
                to: `mu:${b.param}:${link.toId}`,
                kind,
                relation: link.relation,
                weight: link.weight,
                brainId: b.param,
              });
            }

            // Unit -> Entity mentions
            for (const ue of safeUe) {
              addEdge({
                from: `mu:${b.param}:${ue.unitId}`,
                to: `me:${b.param}:${ue.entityId}`,
                kind: "entity_mention",
                relation: "mentions",
                weight: 0.72,
                brainId: b.param,
              });
            }

            // Live unresolved Truth Conflict edges (strictly source-ACL checked on BOTH sides!)
            if (includeConflicts && rawConflicts.length > 0) {
              const cUnits = rawConflicts.flatMap((pair) => [pair.newer, pair.older]);
              const safeCUnits = await filterReadableUnits(c, b, cUnits);
              const okCIds = new Set(safeCUnits.map((u) => u.id));
              for (const pair of rawConflicts) {
                if (!okCIds.has(pair.newer.id) || !okCIds.has(pair.older.id)) continue;
                if (!okUnitIds.has(pair.newer.id) || !okUnitIds.has(pair.older.id)) continue;
                addEdge({
                  from: `mu:${b.param}:${pair.newer.id}`,
                  to: `mu:${b.param}:${pair.older.id}`,
                  kind: "contradicts",
                  relation: pair.reason,
                  weight: Math.max(0.8, pair.similarity),
                  brainId: b.param,
                });
              }
            }
          }
        },
        "graph_scan",
      );

      // Synthesize cross-brain entity bridges across distinct admitted brains
      let crossBrainBridges = 0;
      for (const group of entityByKey.values()) {
        if (group.length < 2) continue;
        const byBrain = new Map<string, string>();
        for (const item of group) {
          if (!byBrain.has(item.brainId)) byBrain.set(item.brainId, item.nodeId);
        }
        const ids = [...byBrain.values()];
        if (ids.length < 2) continue;
        // Hub-and-spoke bridge to avoid O(n^2) hairball
        const hub = ids[0] as string;
        for (let i = 1; i < ids.length; i++) {
          addEdge({
            from: hub,
            to: ids[i] as string,
            kind: "cross_brain_entity",
            relation: "shared_entity",
            weight: 0.9,
            brainId: "cross",
          });
          crossBrainBridges++;
        }
      }

      // Compute final degrees and apply clean node cap (prioritizing high-signal memory/entities/conflicts)
      for (const e of edges) {
        const a = nodeById.get(e.from);
        const z = nodeById.get(e.to);
        if (a) a.degree++;
        if (z) z.degree++;
      }

      const kindWeight: Record<HindsightNodeKind, number> = {
        directive: 6,
        mental_model: 5,
        experience: 5,
        entity: 4,
        world: 4,
        observation: 3,
        wiki: 2,
      };

      const truncated = nodes.length > nodeLimit;
      const keptNodes = truncated
        ? [...nodes]
            .sort(
              (a, z) =>
                z.degree + kindWeight[z.kind] - (a.degree + kindWeight[a.kind]) ||
                z.updatedAt.localeCompare(a.updatedAt),
            )
            .slice(0, nodeLimit)
        : nodes;
      const keptSet = new Set(keptNodes.map((n) => n.id));
      const keptEdges = edges.filter((e) => keptSet.has(e.from) && keptSet.has(e.to)).slice(0, 480);

      // Pre-compute deterministic Force Cluster coordinates in native Rust WebAssembly (~0.3ms!)
      const rustLayout = rustPrecomputeGraphLayout(keptNodes, keptEdges);
      if (rustLayout) {
        for (let i = 0; i < keptNodes.length; i++) {
          const nd = keptNodes[i];
          const co = rustLayout.coords[i];
          if (nd && co) {
            nd.fx = co.fx;
            nd.fy = co.fy;
          }
        }
      }

      const byKind: Record<string, number> = {};
      for (const n of keptNodes) byKind[n.kind] = (byKind[n.kind] ?? 0) + 1;
      const byEdge: Record<string, number> = {};
      for (const e of keptEdges) byEdge[e.kind] = (byEdge[e.kind] ?? 0) + 1;

      // Provide department + brain switcher options strictly from caller's admitted view
      const scopes = {
        departments: [...view.nodes.values()]
          .filter((vn) => vn.kind === "department")
          .map((vn) => ({
            id: vn.id,
            label: vn.label,
            group: vn.group === "cf" ? "Corporate function" : "Business line",
          }))
          .sort((a, z) => a.label.localeCompare(z.label)),
        brains: allAdmitted
          .map((p) => ({
            id: p.param,
            label: p.vn?.label ?? (p.param === "core" ? "Company Global" : p.param),
            kind: p.vn?.kind ?? "core",
          }))
          .sort(
            (a, z) => priorityRank(a.id) - priorityRank(z.id) || a.label.localeCompare(z.label),
          ),
      };

      const rust = rustEngineInfo();
      return {
        scope,
        asOf: rawAsOf || null,
        brainsScanned: opened.length,
        nodes: keptNodes,
        edges: keptEdges,
        stats: {
          nodes: keptNodes.length,
          edges: keptEdges.length,
          byKind,
          byEdge,
          crossBrainBridges,
          conflicts: byEdge.contradicts ?? 0,
          causalLinks: byEdge.causal ?? 0,
        },
        engine: {
          rustWasm: rust.active,
          version: rust.version,
          layoutMs: rustLayout?.ms ?? null,
        },
        scopes,
        truncated,
      };
    });

    c.header("Cache-Control", "no-store");
    c.header(
      "Server-Timing",
      `federated_graph;dur=${Date.now() - t0};desc="${hit ? "hit" : "miss"}", rust_layout;dur=${data.engine.layoutMs ?? 0};desc="wasm-v${data.engine.version}"`,
    );
    return c.json(data);
  });

  return r;
}
