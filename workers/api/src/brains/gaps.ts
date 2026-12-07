// Real Knowledge Gaps workflow and Archived Pages (Trash) restore routes for each brain.
// - GET  /v1/brains/:id/gaps
// - POST /v1/brains/:id/gaps
// - POST /v1/brains/:id/gaps/:gid/start-page   (creates a draft page proposal in review!)
// - POST /v1/brains/:id/gaps/:gid/dismiss
// - GET  /v1/brains/:id/trash
// - POST /v1/brains/:id/pages/:pid/restore-archived

import { Hono } from "hono";
import { excludePersonalSegments } from "../ai/segments.ts";
import { filterReadableUnits } from "../memory/routes.ts";
import { switchedOff } from "../ops-admin.ts";
import { detectSensitivity } from "../sensitivity.ts";
import { tenantStub, workspaceStub } from "../stubs.ts";
import type { AppDeps, AppEnv } from "../types.ts";
import { audit, bad, type C, forbidden, notFound, readObject, sess, text } from "../ux/util.ts";
import { canGlobal, filterMarkdown, pageVisible, readableMany } from "../wiki/routes.ts";
import {
  citationsOf,
  cleanText,
  GENERATED,
  linksOf,
  PAGE_ID,
  slug,
  summaryOf,
} from "../wiki/text.ts";
import type { PageDraft, Proposal } from "../wiki/types.ts";
import { needBrain } from "./open.ts";
import { SKIP_TYPES, seeBrains } from "./shared.ts";

const GAP_ID = /^gap_[a-f0-9]{12}$/;
const MAX_GRAPH_NODES = 120;
const MAX_GRAPH_EDGES = 260;

/**
 * Record an unanswered query as a knowledge gap ONLY if it contains zero R-110 sensitivity flags
 * (no emails, phones, health, family, HR terms). Fail closed on privacy: flagged text is dropped.
 */
export async function recordQueryGapIfSafe(c: C, scope: string, query: string): Promise<boolean> {
  const clean = query.replace(/\s+/g, " ").trim();
  if (clean.length < 4 || clean.length > 200) return false;
  if (detectSensitivity({ body: clean }).length > 0) return false;
  if (excludePersonalSegments(clean).excluded.length > 0) return false;
  const s = sess(c);
  await workspaceStub(c.env, s.tenantId, scope)
    .gapRecord(clean, s.ctx.now)
    .catch(() => null);
  return true;
}

export function gapsRoutes(_deps: AppDeps): Hono<AppEnv> {
  const r = new Hono<AppEnv>();

  // ---- Interactive Brain Knowledge Graph (strictly source-ACL filtered, line-by-line) ----

  r.get("/brains/:id/graph", async (c) => {
    const b = await needBrain(c, c.req.param("id"), "read");
    if (b instanceof Response) return b;
    const [seen] = await seeBrains(c, [b]);
    if (!seen) throw notFound();

    const g = canGlobal(b.view);
    const visiblePages = seen.visible
      .filter((p) => !SKIP_TYPES.has(p.type))
      .sort((a, z) => z.updatedAt - a.updatedAt);
    const truncated = visiblePages.length > MAX_GRAPH_NODES;
    const capped = visiblePages.slice(0, MAX_GRAPH_NODES).map((p) => {
      // Strip lines resting on unreadable sources BEFORE extracting links, citations, or summaries!
      // NEVER fall back to raw `p.summary`, which could contain a line resting on a restricted source.
      const filteredMd = filterMarkdown(p.markdown, seen.ok, g).text;
      const readableCites = citationsOf(filteredMd).filter((sid) => seen.ok.has(sid));
      return {
        page: p,
        filteredMd,
        readableCites,
        safeSummary: summaryOf(filteredMd),
      };
    });
    const idSet = new Set(capped.map((x) => x.page.id));

    type Edge = { from: string; to: string; kind: "wikilink" | "shared_source" };
    const edgeSet = new Set<string>();
    const edges: Edge[] = [];
    const degree = new Map<string, number>();
    const bump = (id: string) => degree.set(id, (degree.get(id) ?? 0) + 1);

    // 1. Explicit [[wikilink]] edges strictly from readable lines between readable nodes
    for (const { page: p, filteredMd } of capped) {
      for (const rawTarget of linksOf(filteredMd)) {
        const target = rawTarget.includes(":")
          ? (rawTarget.split(":").at(-1) ?? rawTarget)
          : rawTarget;
        if (target === p.id || !idSet.has(target)) continue;
        const key = `${p.id}->${target}`;
        if (edgeSet.has(key) || edges.length >= MAX_GRAPH_EDGES) continue;
        edgeSet.add(key);
        edges.push({ from: p.id, to: target, kind: "wikilink" });
        bump(p.id);
        bump(target);
      }
    }

    // 2. Shared-source provenance edges strictly over readable source IDs
    const bySource = new Map<string, string[]>();
    for (const { page: p, readableCites } of capped) {
      for (const sid of readableCites) {
        let list = bySource.get(sid);
        if (!list) {
          list = [];
          bySource.set(sid, list);
        }
        if (list.length < 12) list.push(p.id);
      }
    }
    for (const pages of bySource.values()) {
      if (pages.length < 2) continue;
      for (let i = 0; i < pages.length && edges.length < MAX_GRAPH_EDGES; i++) {
        for (let j = i + 1; j < pages.length && edges.length < MAX_GRAPH_EDGES; j++) {
          const a = pages[i] as string;
          const z = pages[j] as string;
          const fwd = `${a}->${z}`;
          const rev = `${z}->${a}`;
          if (edgeSet.has(fwd) || edgeSet.has(rev)) continue;
          edgeSet.add(fwd);
          edges.push({ from: a, to: z, kind: "shared_source" });
          bump(a);
          bump(z);
        }
      }
    }

    const colCounts = new Map<string, number>();
    const nodes = capped.map(({ page: p, readableCites, safeSummary }) => {
      colCounts.set(p.type, (colCounts.get(p.type) ?? 0) + 1);
      return {
        id: p.id,
        title: p.title,
        type: p.type,
        summary: safeSummary,
        revision: p.revision,
        degree: degree.get(p.id) ?? 0,
        sources: readableCites.length,
        updatedAt: new Date(p.updatedAt).toISOString(),
      };
    });

    const collections = [...colCounts.entries()]
      .map(([type, count]) => ({ type, count }))
      .sort((a, z) => z.count - a.count || a.type.localeCompare(z.type));

    let memory:
      | {
          nodes: {
            id: string;
            kind: "entity" | "world" | "experience" | "observation" | "mental_model" | "directive";
            label: string;
            summary: string;
            degree: number;
            proofCount: number;
            confidence: number;
            status: "active" | "superseded";
            validAt: string;
            invalidAt: string | null;
            tags: string[];
            updatedAt: string;
          }[];
          edges: {
            from: string;
            to: string;
            kind: "entity_mention" | "causal" | "supersedes" | "contradicts" | "semantic";
            relation: string;
            weight: number;
          }[];
        }
      | undefined;

    if (c.req.query("includeMemory") === "1") {
      const includeHistory = c.req.query("includeHistory") === "1";
      const rawAsOf = (c.req.query("asOf") ?? "").trim();
      const asOfMs = rawAsOf && Number.isFinite(Date.parse(rawAsOf)) ? Date.parse(rawAsOf) : null;
      const [mg, rawConflicts] = await Promise.all([
        b.stub.memGraphSummary(50, includeHistory || asOfMs !== null),
        b.stub.memConflicts(20).catch(() => []),
      ]);
      const temporalUnits = mg.units.filter((u) => {
        if (asOfMs === null) return includeHistory ? true : u.status === "active";
        const vMs = Date.parse(u.validAt || u.recordedAt);
        if (Number.isFinite(vMs) && vMs > asOfMs) return false;
        if (u.invalidAt) {
          const iMs = Date.parse(u.invalidAt);
          if (Number.isFinite(iMs) && iMs <= asOfMs) return includeHistory;
        }
        return true;
      });
      const safeUnits = await filterReadableUnits(c, b, temporalUnits);
      const okUnitIds = new Set(safeUnits.map((u) => u.id));
      const safeUe = mg.unitEntities.filter((x) => okUnitIds.has(x.unitId));
      const okEntIds = new Set(safeUe.map((x) => x.entityId));
      const safeEntities = mg.entities.filter((e) => okEntIds.has(e.id));

      const memDeg = new Map<string, number>();
      const memEdges: NonNullable<typeof memory>["edges"] = [];
      for (const link of mg.links) {
        if (!okUnitIds.has(link.fromId) || !okUnitIds.has(link.toId)) continue;
        const kind =
          link.linkType === "supersedes"
            ? "supersedes"
            : link.linkType === "causal"
              ? "causal"
              : "semantic";
        memEdges.push({
          from: `mu:${link.fromId}`,
          to: `mu:${link.toId}`,
          kind,
          relation: link.relation,
          weight: link.weight,
        });
        memDeg.set(`mu:${link.fromId}`, (memDeg.get(`mu:${link.fromId}`) ?? 0) + 1);
        memDeg.set(`mu:${link.toId}`, (memDeg.get(`mu:${link.toId}`) ?? 0) + 1);
      }
      if (rawConflicts.length > 0) {
        const cUnits = rawConflicts.flatMap((pair) => [pair.newer, pair.older]);
        const safeCUnits = await filterReadableUnits(c, b, cUnits);
        const okCIds = new Set(safeCUnits.map((u) => u.id));
        for (const pair of rawConflicts) {
          if (!okCIds.has(pair.newer.id) || !okCIds.has(pair.older.id)) continue;
          if (!okUnitIds.has(pair.newer.id) || !okUnitIds.has(pair.older.id)) continue;
          memEdges.push({
            from: `mu:${pair.newer.id}`,
            to: `mu:${pair.older.id}`,
            kind: "contradicts",
            relation: pair.reason,
            weight: Math.max(0.8, pair.similarity),
          });
          memDeg.set(`mu:${pair.newer.id}`, (memDeg.get(`mu:${pair.newer.id}`) ?? 0) + 1);
          memDeg.set(`mu:${pair.older.id}`, (memDeg.get(`mu:${pair.older.id}`) ?? 0) + 1);
        }
      }
      for (const ue of safeUe) {
        memEdges.push({
          from: `mu:${ue.unitId}`,
          to: `me:${ue.entityId}`,
          kind: "entity_mention",
          relation: "mentions",
          weight: 0.7,
        });
        memDeg.set(`mu:${ue.unitId}`, (memDeg.get(`mu:${ue.unitId}`) ?? 0) + 1);
        memDeg.set(`me:${ue.entityId}`, (memDeg.get(`me:${ue.entityId}`) ?? 0) + 1);
      }
      const memNodes: NonNullable<typeof memory>["nodes"] = [
        ...safeEntities.map((e) => ({
          id: `me:${e.id}`,
          kind: "entity" as const,
          label: e.canonicalName,
          summary: `${e.entityType} (${e.mentionCount} mentions${e.aliases.length ? `, aliases: ${e.aliases.slice(0, 3).join(", ")}` : ""})`,
          degree: memDeg.get(`me:${e.id}`) ?? e.mentionCount,
          proofCount: e.mentionCount,
          confidence: 0.95,
          status: "active" as const,
          validAt: new Date(e.firstSeenAt).toISOString(),
          invalidAt: null,
          tags: [e.entityType],
          updatedAt: new Date(e.lastSeenAt).toISOString(),
        })),
        ...safeUnits.map((u) => {
          const titleMeta =
            typeof u.meta.title === "string"
              ? u.meta.title
              : typeof u.meta.name === "string"
                ? u.meta.name
                : null;
          return {
            id: `mu:${u.id}`,
            kind: u.bankType,
            label: titleMeta ?? (u.text.length > 60 ? `${u.text.slice(0, 57)}...` : u.text),
            summary: u.text,
            degree: memDeg.get(`mu:${u.id}`) ?? 1,
            proofCount: u.proofCount,
            confidence: u.confidence,
            status: (u.status === "superseded" ? "superseded" : "active") as
              | "active"
              | "superseded",
            validAt: u.validAt || u.recordedAt,
            invalidAt: u.invalidAt,
            tags: u.tags,
            updatedAt: u.recordedAt,
          };
        }),
      ];
      memory = { nodes: memNodes, edges: memEdges.slice(0, 260) };
    }

    c.header("Cache-Control", "no-store");
    return c.json({
      brainId: b.param,
      brainName: b.label,
      nodes,
      edges,
      collections,
      totalNodes: visiblePages.length,
      truncated,
      ...(memory ? { memory } : {}),
    });
  });

  // ---- Knowledge Gaps ----

  r.get("/brains/:id/gaps", async (c) => {
    const b = await needBrain(c, c.req.param("id"), "read");
    if (b instanceof Response) return b;
    const status = c.req.query("status") === "all" ? "all" : "open";
    const rows = await b.stub.gapList(status, 80);
    return c.json({
      brainId: b.param,
      canContribute: b.can.contribute,
      canManage: b.can.manage || b.can.decide,
      gaps: rows.map((g) => ({
        ...g,
        firstAt: new Date(g.firstAt).toISOString(),
        lastAt: new Date(g.lastAt).toISOString(),
      })),
    });
  });

  r.post("/brains/:id/gaps", async (c) => {
    const s = sess(c);
    if (!s.switches.contribute) return c.json(switchedOff("contribute"), 503);
    const b = await needBrain(c, c.req.param("id"), "contribute");
    if (b instanceof Response) return b;
    const body = await readObject(c);
    const q = cleanText(text(body.question, 4, 200, "invalid_question"), 200);
    const flags = detectSensitivity({ body: q });
    if (flags.length > 0 || excludePersonalSegments(q).excluded.length > 0) {
      return c.json(
        {
          error: "sensitivity_flags_pending",
          reason: "Sensitive or personal data cannot be stored as a knowledge gap",
          sensitivity_flags: flags,
        },
        422,
      );
    }
    if (
      !(await audit(c, {
        action: "brain.gap_create",
        nodeId: b.nodeId,
        scopeId: b.scope,
        revision: null,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }
    const g = await b.stub.gapRecord(q, s.ctx.now);
    return c.json(
      {
        ok: true,
        gap: {
          ...g,
          firstAt: new Date(g.firstAt).toISOString(),
          lastAt: new Date(g.lastAt).toISOString(),
        },
      },
      201,
    );
  });

  r.post("/brains/:id/gaps/:gid/start-page", async (c) => {
    const s = sess(c);
    if (!s.switches.contribute) return c.json(switchedOff("contribute"), 503);
    const b = await needBrain(c, c.req.param("id"), "contribute");
    if (b instanceof Response) return b;
    const gid = c.req.param("gid");
    if (!GAP_ID.test(gid)) throw notFound();
    const list = await b.stub.gapList("all", 200);
    const gap = list.find((g) => g.id === gid);
    if (!gap) throw notFound();

    const raw = await c.req.text();
    let body: Record<string, unknown> = {};
    if (raw.trim()) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
          body = parsed as Record<string, unknown>;
      } catch {
        throw bad("invalid_json");
      }
    }
    const title = cleanText(
      typeof body.title === "string" && body.title.trim() ? body.title : gap.question,
      120,
    );
    const schema = await b.stub.wikiSchema();
    const reqType = typeof body.type === "string" ? body.type : "topic";
    const type = schema.types[reqType] && !GENERATED[reqType] ? reqType : "topic";
    const pageId = slug(title);
    if (!PAGE_ID.test(pageId)) throw bad("invalid_title");

    const now = s.ctx.now;
    const cur = await b.stub.wikiPage(pageId);
    const customBody =
      typeof body.markdown === "string" && body.markdown.trim()
        ? body.markdown.trim().slice(0, 16_000)
        : `# ${title}\n\n## Question addressed\n\n${gap.question}\n\n## Summary\n\n_Draft started to close this knowledge gap._\n`;

    // R-110 sensitivity check on shared brains
    const flags = detectSensitivity({ title, body: customBody });
    const ack = new Set(
      Array.isArray(body.acknowledged_flags)
        ? body.acknowledged_flags.filter((x): x is string => typeof x === "string")
        : [],
    );
    const pendingFlags = b.personal ? [] : flags.filter((f) => !ack.has(f.id));
    if (pendingFlags.length > 0) {
      return c.json(
        {
          error: "sensitivity_flags_pending",
          reason:
            "Sensitive or personal data detected. Acknowledge before starting a shared draft.",
          sensitivity_flags: flags,
          pending: pendingFlags.map((f) => f.id),
        },
        422,
      );
    }

    // Tenant governance rule evaluation
    const rule = await tenantStub(c.env, s.tenantId).entEvalRule({
      actorType: s.internal ? "agent" : "human",
      actorRoles: s.principal.roleIds,
      action: cur ? "propose_change" : "propose_page",
      brainId: b.param,
      brainType: b.facts.type,
      hasFlags: flags.length > 0,
    });
    if (rule?.action === "block") {
      return c.json(
        {
          error: "blocked_by_rule",
          reason: rule.message || `Blocked by governance rule ${rule.ruleId}`,
        },
        403,
      );
    }

    // Fail closed on audit BEFORE proposing
    if (
      !(await audit(c, {
        action: "brain.gap_start_page",
        nodeId: b.nodeId,
        scopeId: b.scope,
        revision: null,
        reason: `gap=${gid} page=${pageId}`,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }

    const [okCites] = await readableMany(c, [
      { w: { view: b.view, personal: b.personal, stub: b.stub }, ids: citationsOf(customBody) },
    ]);

    const draft: PageDraft = {
      pageId,
      type: cur?.type ?? type,
      title,
      baseRevision: cur?.revision ?? null,
      markdown: customBody,
    };
    const publishDirect =
      b.personal &&
      (await b.stub.brainConfig()).publication === "direct" &&
      rule?.action !== "require_review";
    const res = await b.stub.wikiPropose(
      {
        kind: "wiki_ingest",
        title: `Close gap: ${title}`,
        rationale: `Started from knowledge gap ${gid}`,
        origin: "human",
        pages: [draft],
        facts: [],
        invalidate: [],
        confirm: [],
        archive: [],
        reingest: [],
        sources: [],
        findingKey: null,
      } satisfies Omit<Proposal, "v" | "pages"> & { pages: PageDraft[] },
      s.principal.id,
      now,
      {
        plane: b.plane,
        readable: [...(okCites?.keys() ?? [])],
        ...(publishDirect ? { publishDirect: true } : {}),
      },
    );
    if (!res.ok) return c.json({ error: res.code, reason: res.message }, 409);
    if (!res.created) return c.json({ error: "nothing_to_propose", reason: res.reason }, 422);

    await b.stub.gapResolve(gid, "started", s.principal.id, now, pageId);
    return c.json(
      {
        ok: true,
        gapId: gid,
        pageId,
        proposalId: res.id,
        status: res.autoAccepted ? "published" : "candidate",
      },
      201,
    );
  });

  r.post("/brains/:id/gaps/:gid/dismiss", async (c) => {
    const b = await needBrain(c, c.req.param("id"), "read");
    if (b instanceof Response) return b;
    if (!b.can.manage && !b.can.decide) {
      return forbidden(c, "Only brain managers or reviewers can dismiss knowledge gaps");
    }
    const gid = c.req.param("gid");
    if (!GAP_ID.test(gid)) throw notFound();
    const s = sess(c);
    if (
      !(await audit(c, {
        action: "brain.gap_dismiss",
        nodeId: b.nodeId,
        scopeId: b.scope,
        revision: null,
        reason: `gap=${gid}`,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }
    const ok = await b.stub.gapResolve(gid, "dismissed", s.principal.id, s.ctx.now);
    if (!ok) throw notFound();
    return c.json({ ok: true });
  });

  // ---- Real Trash (strictly source-ACL filtered archived pages + restore) ----

  r.get("/brains/:id/trash", async (c) => {
    const b = await needBrain(c, c.req.param("id"), "read");
    if (b instanceof Response) return b;
    const rawItems = await b.stub.brainTrash(100);
    const [ok] = await readableMany(c, [
      {
        w: { view: b.view, personal: b.personal, stub: b.stub },
        ids: rawItems.flatMap((p) => citationsOf(p.markdown)),
      },
    ]);
    const visible = rawItems.filter((p) => ok && pageVisible(citationsOf(p.markdown), ok));
    const g = canGlobal(b.view);
    c.header("Cache-Control", "no-store");
    return c.json({
      brainId: b.param,
      canRestore: b.can.edit || b.can.manage,
      items: visible.map(({ markdown, ...p }) => ({
        ...p,
        summary: ok ? summaryOf(filterMarkdown(markdown, ok, g).text) : "",
        updatedAt: new Date(p.updatedAt).toISOString(),
      })),
    });
  });

  r.post("/brains/:id/pages/:pid/restore-archived", async (c) => {
    const b = await needBrain(c, c.req.param("id"), "edit");
    if (b instanceof Response) return b;
    const pid = c.req.param("pid");
    if (!PAGE_ID.test(pid)) throw notFound();
    const archived = await b.stub.wikiPage(pid);
    if (archived?.status !== "archived") throw notFound();
    // Never let a caller restore an archived page whose cited sources they cannot read.
    const cites = citationsOf(archived.markdown);
    const [ok] = await readableMany(c, [
      { w: { view: b.view, personal: b.personal, stub: b.stub }, ids: cites },
    ]);
    if (!ok || !pageVisible(cites, ok)) throw notFound();

    const s = sess(c);
    if (
      !(await audit(c, {
        action: "brain.page_restore",
        nodeId: b.nodeId,
        scopeId: b.scope,
        revision: null,
        reason: `page=${pid}`,
      }))
    )
      return c.json({ error: "audit_unavailable" }, 503);
    const res = await b.stub.brainRestoreArchived(pid, s.principal.id, s.ctx.now);
    if (!res.ok) return c.json({ error: res.code, reason: res.message }, 404);
    return c.json({ ok: true, pageId: pid, revision: res.revision });
  });

  return r;
}
