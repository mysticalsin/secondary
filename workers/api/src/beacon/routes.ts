// /v1/beacon/* and /v1/brains/:id/beacon/*:
// Agent Beacon (Asymptote Labs, MIT) integration for Secondary Enterprise Brain.
// Provides cross-harness AI agent session telemetry, Rust WASM + Beacon threat detections
// (including live External MCP Hub tool-poisoning audit), review-gated trace-to-memory
// distillation into Secondary Living Memory, and portable `.agents/skills/<slug>/SKILL.md` export.
//
// Security invariants:
// 1. Fail-closed brain admission (`needBrain`, `admittedBrainParams`): NDA/unadmitted brains -> 404.
// 2. Candidate approval (`POST .../candidates/:candidateId/review`) requires an interactive human
//    session (PAT/MCP callers receive 403), `decide` authority on the brain, and an audit receipt.
// 3. Memory Defense scrubs credentials/PII on ingress and before generating committable `SKILL.md`.
// 4. `GET .../skills/:memoryId` enforces `filterReadableUnits` so source-ACL gates are never bypassed.

import { Hono } from "hono";
import {
  admittedBrainParams,
  brainTargetOf,
  buildBrainWithRole,
  needBrain,
} from "../brains/open.ts";
import { humanIdsOf } from "../human.ts";
import { withFastCache } from "../lib/fast-cache.ts";
import { rustEngineInfo } from "../lib/rust.ts";
import { authorizedMcpConnections } from "../mcp-hub/routes.ts";
import { screenMemoryDefense } from "../memory/engine.ts";
import { filterReadableUnits } from "../memory/routes.ts";
import { tenantStub } from "../stubs.ts";
import type { AppDeps, AppEnv } from "../types.ts";
import { audit, bad, type C, forbidden, notFound, readObject, sess, text } from "../ux/util.ts";
import type { BeaconCandidateRecord, BeaconSessionRecord } from "./store.ts";
import {
  type BeaconCandidateKind,
  type BeaconFinding,
  distillSessionLesson,
  normalizeBeaconEvent,
  parseBeaconInput,
  renderAgentSkillMd,
  scanBeaconEvents,
  scanMcpToolsForPoisoning,
} from "./threat-rules.ts";

const SESSION_ID_RE = /^[A-Za-z0-9_.:-]{2,96}$/;
const CAND_ID_RE = /^[A-Za-z0-9_.:-]{2,96}$/;
const MEMORY_OR_CAND_ID_RE = /^[A-Za-z0-9_.:-]{2,96}$/;
const VALID_KINDS: readonly BeaconCandidateKind[] = [
  "workflow",
  "correction",
  "debugging_pattern",
  "gotcha",
  "convention",
];
const RATE_BEACON_PER_MIN = 80;
const FANOUT_CONCURRENCY = 16;

const hex6 = (): string =>
  [...crypto.getRandomValues(new Uint8Array(6))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T);
    }
  });
  await Promise.all(workers);
  return results;
}

function parseKind(raw: unknown, fallback: BeaconCandidateKind = "workflow"): BeaconCandidateKind {
  if (typeof raw === "string" && (VALID_KINDS as readonly string[]).includes(raw)) {
    return raw as BeaconCandidateKind;
  }
  return fallback;
}

function parseTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(
      raw
        .filter((x): x is string => typeof x === "string")
        .map((x) =>
          x
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_.-]/g, "-")
            .slice(0, 32),
        )
        .filter(Boolean),
    ),
  ].slice(0, 12);
}

export function beaconRoutes(_deps: AppDeps): Hono<AppEnv> {
  const r = new Hono<AppEnv>();

  const checkRate = async (c: C, bucket: string): Promise<Response | null> => {
    const s = sess(c);
    const gate = await tenantStub(c.env, s.tenantId).hit(
      `beacon:${bucket}:${s.principal.id}`,
      s.ctx.now,
      RATE_BEACON_PER_MIN,
    );
    if (gate.limited) {
      c.header("Retry-After", String(gate.retryAfter));
      return c.json({ error: "rate_limited" }, 429);
    }
    return null;
  };

  // ---- Cross-brain Agent Beacon Overview (fast-cached per principal) ----

  r.get("/beacon/overview", async (c) => {
    const s = sess(c);
    const { data, hit } = await withFastCache(c, "beacon_overview", async () => {
      const params = admittedBrainParams(c);
      const targets = params
        .map((p) => brainTargetOf(c, p.param))
        .filter((t): t is NonNullable<typeof t> => t !== null);
      const humanIds = await humanIdsOf(c.env, s);

      const [brainResults, mcpConns] = await Promise.all([
        mapConcurrent(targets, FANOUT_CONCURRENCY, async (t) => {
          const [role, bundle] = await Promise.all([
            t.personal ? Promise.resolve(null) : t.stub.brainRoleOf(humanIds),
            t.stub.brainBeaconBundle(15),
          ]);
          const b = buildBrainWithRole(c, t, role);
          return { b, bundle };
        }),
        authorizedMcpConnections(c).catch(() => []),
      ]);

      const sessions: (BeaconSessionRecord & { brainId: string; brainLabel: string })[] = [];
      const findings: (BeaconFinding & { brainId: string; brainLabel: string })[] = [];
      const candidates: (BeaconCandidateRecord & {
        brainId: string;
        brainLabel: string;
        canDecide: boolean;
      })[] = [];
      const brains: {
        id: string;
        label: string;
        personal: boolean;
        canContribute: boolean;
        canDecide: boolean;
        sessionCount: number;
        findingCount: number;
        pendingCandidates: number;
      }[] = [];

      let totalSessions = 0;
      let totalFindings = 0;
      let highOrCritical = 0;
      let pendingCandidates = 0;
      let approvedCandidates = 0;
      const harnessCounts = new Map<string, number>();

      for (const { b, bundle } of brainResults) {
        totalSessions += bundle.counts.sessions;
        totalFindings += bundle.counts.findings;
        highOrCritical += bundle.counts.highOrCritical;
        pendingCandidates += bundle.counts.pendingCandidates;
        approvedCandidates += bundle.counts.approvedCandidates;

        brains.push({
          id: b.param,
          label: b.label,
          personal: b.personal,
          canContribute: b.can.contribute,
          canDecide: b.can.decide,
          sessionCount: bundle.counts.sessions,
          findingCount: bundle.counts.findings,
          pendingCandidates: bundle.counts.pendingCandidates,
        });

        for (const ses of bundle.sessions) {
          harnessCounts.set(ses.harness, (harnessCounts.get(ses.harness) ?? 0) + 1);
          sessions.push({ ...ses, brainId: b.param, brainLabel: b.label });
        }
        for (const f of bundle.findings) {
          findings.push({ ...f, brainId: b.param, brainLabel: b.label });
        }
        for (const cand of bundle.candidates) {
          candidates.push({
            ...cand,
            brainId: b.param,
            brainLabel: b.label,
            canDecide: b.can.decide && !s.internal,
          });
        }
      }

      // Scan visible External MCP Hub tool descriptions with Rust WASM + Beacon poison rules
      const mcpPoisonAlerts: {
        connectionId: string;
        connectionName: string;
        toolName: string;
        ruleId: string;
        severity: string;
        reason: string;
      }[] = [];
      for (const conn of mcpConns) {
        if (!conn.discoveredTools.length) continue;
        const checks = scanMcpToolsForPoisoning(conn.discoveredTools);
        for (const chk of checks) {
          if (chk.poisoned && chk.ruleId && chk.severity && chk.reason) {
            mcpPoisonAlerts.push({
              connectionId: conn.id,
              connectionName: conn.name,
              toolName: chk.toolName,
              ruleId: chk.ruleId,
              severity: chk.severity,
              reason: chk.reason,
            });
          }
        }
      }

      sessions.sort((a, b) => b.ingestedAt - a.ingestedAt);
      findings.sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
      candidates.sort((a, b) => {
        if (a.status === "pending" && b.status !== "pending") return -1;
        if (a.status !== "pending" && b.status === "pending") return 1;
        return b.createdAt - a.createdAt;
      });

      const rust = rustEngineInfo();
      return {
        engine: {
          rustWasm: rust.active,
          version: rust.version,
          rulesActive: 11,
          standards: ["OWASP LLM01", "OWASP LLM02", "MITRE ATLAS AML.T0051", "beacon.event.v1"],
        },
        counts: {
          sessions: totalSessions,
          findings: totalFindings + mcpPoisonAlerts.length,
          highOrCritical: highOrCritical + mcpPoisonAlerts.length,
          pendingCandidates,
          approvedCandidates,
          mcpPoisonedTools: mcpPoisonAlerts.length,
          harnesses: [...harnessCounts.entries()]
            .map(([name, count]) => ({ name, count }))
            .sort((a, b) => b.count - a.count),
        },
        brains: brains.sort(
          (a, b) =>
            b.sessionCount + b.pendingCandidates - (a.sessionCount + a.pendingCandidates) ||
            a.label.localeCompare(b.label),
        ),
        sessions: sessions.slice(0, 40),
        findings: findings.slice(0, 50),
        candidates: candidates.slice(0, 50),
        mcpPoisonAlerts,
      };
    });

    c.header("Cache-Control", "no-store");
    c.header("X-Secondary-Cache", hit ? "HIT" : "MISS");
    return c.json(data);
  });

  // ---- Stateless Live Trace / MCP Tool Scanner (no DB write) ----

  r.post("/beacon/scan", async (c) => {
    const limited = await checkRate(c, "scan");
    if (limited) return limited;
    const s = sess(c);
    const body = await readObject(c);

    const nowIso = new Date(s.ctx.now).toISOString();
    const rawEvents = parseBeaconInput(body.jsonl ?? body.events ?? body.trace ?? []);
    const mcpTools = Array.isArray(body.tools)
      ? body.tools
          .filter((t): t is { name: string; description?: string } =>
            Boolean(
              t && typeof t === "object" && typeof (t as { name?: unknown }).name === "string",
            ),
          )
          .slice(0, 100)
      : [];

    if (!rawEvents.length && !mcpTools.length) {
      throw bad("events_or_tools_required");
    }

    const fallbackId = `scan_${hex6()}`;
    const normalized = rawEvents
      .slice(0, 250)
      .map((raw, i) => normalizeBeaconEvent(raw, i, fallbackId, nowIso));
    const findings = scanBeaconEvents(normalized);
    const toolChecks = scanMcpToolsForPoisoning(mcpTools);
    const poisonedTools = toolChecks.filter((t) => t.poisoned);
    const redactedTypes = [...new Set(normalized.flatMap((e) => e.redactedTypes))];
    const distilledPreview = normalized.length
      ? distillSessionLesson(normalized, {
          harness: normalized[0]?.harness ?? "claude-code",
          repository: normalized.find((e) => e.repository)?.repository ?? null,
        })
      : null;

    c.header("Cache-Control", "no-store");
    return c.json({
      ok: true,
      rustWasm: rustEngineInfo().active,
      eventsScanned: normalized.length,
      toolsScanned: mcpTools.length,
      findings,
      poisonedTools,
      redactedTypes,
      distilledPreview,
    });
  });

  // ---- Per-Brain Telemetry Ingest ----

  const readOptionalObject = async (c: C): Promise<Record<string, unknown>> => {
    const raw = (await c.req.text()).trim();
    if (!raw) return {};
    let v: unknown;
    try {
      v = JSON.parse(raw);
    } catch {
      throw bad("invalid_json");
    }
    if (!v || typeof v !== "object" || Array.isArray(v)) throw bad("invalid_json");
    return v as Record<string, unknown>;
  };

  r.post("/brains/:id/beacon/ingest", async (c) => {
    const limited = await checkRate(c, "ingest");
    if (limited) return limited;
    const b = await needBrain(c, c.req.param("id"), "contribute");
    if (b instanceof Response) return b;
    const s = sess(c);
    const body = await readObject(c);

    const rawEvents = parseBeaconInput(body.jsonl ?? body.events ?? []);
    if (!rawEvents.length) throw bad("events_required");
    if (rawEvents.length > 250) throw bad("too_many_events");

    const sessionId =
      typeof body.sessionId === "string" && SESSION_ID_RE.test(body.sessionId.trim())
        ? body.sessionId.trim()
        : undefined;
    const harness =
      typeof body.harness === "string" && body.harness.trim()
        ? body.harness.trim().toLowerCase().slice(0, 48)
        : undefined;
    const title =
      typeof body.title === "string" && body.title.trim()
        ? body.title.trim().slice(0, 140)
        : undefined;
    const repository =
      typeof body.repository === "string" && body.repository.trim()
        ? body.repository.trim().slice(0, 160)
        : null;
    const branch =
      typeof body.branch === "string" && body.branch.trim()
        ? body.branch.trim().slice(0, 96)
        : null;

    if (
      !(await audit(c, {
        action: "beacon.ingest",
        nodeId: b.nodeId,
        scopeId: b.scope,
        revision: null,
        reason: `events=${rawEvents.length} harness=${harness ?? "auto"}`,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }

    const res = await b.stub.beaconIngest({
      ...(sessionId ? { sessionId } : {}),
      ...(harness ? { harness } : {}),
      ...(title ? { title } : {}),
      repository,
      branch,
      authorId: s.principal.id,
      events: rawEvents,
      now: s.ctx.now,
    });

    c.header("Cache-Control", "no-store");
    return c.json(
      {
        ok: true,
        brainId: b.param,
        brainLabel: b.label,
        ...res,
      },
      201,
    );
  });

  // ---- Per-Brain Sessions & Trace Replay ----

  r.get("/brains/:id/beacon/sessions", async (c) => {
    const b = await needBrain(c, c.req.param("id"), "read");
    if (b instanceof Response) return b;
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 30) || 30, 1), 100);
    const [sessions, findings] = await Promise.all([
      b.stub.beaconSessions(limit),
      b.stub.beaconFindings(limit * 2),
    ]);
    c.header("Cache-Control", "no-store");
    return c.json({
      brainId: b.param,
      brainLabel: b.label,
      canContribute: b.can.contribute,
      canDecide: b.can.decide && !sess(c).internal,
      sessions,
      findings,
    });
  });

  r.get("/brains/:id/beacon/sessions/:sessionId", async (c) => {
    const b = await needBrain(c, c.req.param("id"), "read");
    if (b instanceof Response) return b;
    const sessionId = c.req.param("sessionId");
    if (!SESSION_ID_RE.test(sessionId)) throw notFound();
    const detail = await b.stub.beaconSession(sessionId);
    if (!detail) throw notFound();
    c.header("Cache-Control", "no-store");
    return c.json({
      brainId: b.param,
      brainLabel: b.label,
      canContribute: b.can.contribute,
      canDecide: b.can.decide && !sess(c).internal,
      ...detail,
    });
  });

  // ---- Distill Session Trace into Review-Gated Memory Candidate ----

  r.post("/brains/:id/beacon/sessions/:sessionId/distill", async (c) => {
    const b = await needBrain(c, c.req.param("id"), "contribute");
    if (b instanceof Response) return b;
    const sessionId = c.req.param("sessionId");
    if (!SESSION_ID_RE.test(sessionId)) throw notFound();
    const detail = await b.stub.beaconSession(sessionId);
    if (!detail) throw notFound();

    const body = await readOptionalObject(c);
    const autoDraft = distillSessionLesson(detail.events, {
      harness: detail.session.harness,
      repository: detail.session.repository,
      title: detail.session.title,
    });

    const title =
      typeof body.title === "string" && body.title.trim()
        ? screenMemoryDefense(body.title.trim()).redactedText.slice(0, 160)
        : autoDraft.title;
    const applicability =
      typeof body.applicability === "string" && body.applicability.trim()
        ? screenMemoryDefense(body.applicability.trim()).redactedText.slice(0, 320)
        : autoDraft.applicability;
    const lessonBody =
      typeof body.body === "string" && body.body.trim()
        ? screenMemoryDefense(body.body.trim()).redactedText.slice(0, 4000)
        : autoDraft.body;
    const kind = parseKind(body.kind, autoDraft.kind);
    const tags = Array.isArray(body.tags) ? parseTags(body.tags) : autoDraft.tags;

    const s = sess(c);
    const id = `bcand_${hex6()}`;
    if (
      !(await audit(c, {
        action: "beacon.distill",
        nodeId: b.nodeId,
        scopeId: b.scope,
        revision: null,
        reason: `session=${sessionId} candidate=${id} kind=${kind}`,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }

    const candidate = await b.stub.beaconCreateCandidate({
      id,
      sessionId,
      harness: detail.session.harness,
      kind,
      title,
      applicability,
      body: lessonBody,
      tags,
      evidenceEventIds: autoDraft.evidenceEventIds,
      confidence: autoDraft.confidence,
      authorId: s.principal.id,
      now: s.ctx.now,
    });

    c.header("Cache-Control", "no-store");
    return c.json({ ok: true, brainId: b.param, brainLabel: b.label, candidate }, 201);
  });

  // ---- Review-Gated Memory Candidates (List, Submit, Human Approve -> Living Memory) ----

  r.get("/brains/:id/beacon/candidates", async (c) => {
    const b = await needBrain(c, c.req.param("id"), "read");
    if (b instanceof Response) return b;
    const statusQ = c.req.query("status");
    const status =
      statusQ === "pending" || statusQ === "approved" || statusQ === "rejected" ? statusQ : "all";
    const candidates = await b.stub.beaconCandidates(status, 60);
    c.header("Cache-Control", "no-store");
    return c.json({
      brainId: b.param,
      brainLabel: b.label,
      canDecide: b.can.decide && !sess(c).internal,
      candidates,
    });
  });

  r.post("/brains/:id/beacon/candidates", async (c) => {
    const b = await needBrain(c, c.req.param("id"), "contribute");
    if (b instanceof Response) return b;
    const s = sess(c);
    const body = await readObject(c);

    const title = screenMemoryDefense(text(body.title, 3, 160, "invalid_title")).redactedText;
    const lessonBody = screenMemoryDefense(text(body.body, 8, 4000, "invalid_body")).redactedText;
    const applicability =
      typeof body.applicability === "string" && body.applicability.trim()
        ? screenMemoryDefense(body.applicability.trim()).redactedText.slice(0, 320)
        : `Applies to ${b.label} tasks across coding harnesses.`;
    const kind = parseKind(body.kind, "workflow");
    const harness =
      typeof body.harness === "string" && body.harness.trim()
        ? body.harness.trim().toLowerCase().slice(0, 48)
        : "claude-code";
    const sessionId =
      typeof body.sessionId === "string" && SESSION_ID_RE.test(body.sessionId.trim())
        ? body.sessionId.trim()
        : null;
    const tags = [...new Set(["beacon", harness, kind, ...parseTags(body.tags)])].slice(0, 12);
    const evidenceEventIds = Array.isArray(body.evidenceEventIds)
      ? body.evidenceEventIds.filter((x): x is string => typeof x === "string").slice(0, 20)
      : [];

    const id = `bcand_${hex6()}`;
    if (
      !(await audit(c, {
        action: "beacon.candidate.create",
        nodeId: b.nodeId,
        scopeId: b.scope,
        revision: null,
        reason: `candidate=${id} kind=${kind} harness=${harness}`,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }

    const candidate = await b.stub.beaconCreateCandidate({
      id,
      sessionId,
      harness,
      kind,
      title,
      applicability,
      body: lessonBody,
      tags,
      evidenceEventIds,
      confidence: 0.82,
      authorId: s.principal.id,
      now: s.ctx.now,
    });

    c.header("Cache-Control", "no-store");
    return c.json({ ok: true, brainId: b.param, brainLabel: b.label, candidate }, 201);
  });

  r.post("/brains/:id/beacon/candidates/:candidateId/review", async (c) => {
    const s = sess(c);
    // Hard human-in-the-loop boundary: PATs and OAuth MCP clients may NEVER self-approve memories.
    if (s.internal) {
      return forbidden(
        c,
        "Approving distilled memory candidates requires an interactive human session",
      );
    }
    const b = await needBrain(c, c.req.param("id"), "decide");
    if (b instanceof Response) return b;
    const candidateId = c.req.param("candidateId");
    if (!CAND_ID_RE.test(candidateId)) throw notFound();

    const existing = await b.stub.beaconCandidate(candidateId);
    if (!existing) throw notFound();
    if (existing.status !== "pending") {
      return c.json({ error: "already_reviewed", status: existing.status }, 409);
    }

    const body = await readObject(c);
    const decision = body.decision;
    if (decision !== "approve" && decision !== "reject") {
      throw bad("invalid_decision");
    }

    const finalTitle =
      typeof body.title === "string" && body.title.trim()
        ? screenMemoryDefense(body.title.trim()).redactedText.slice(0, 160)
        : existing.title;
    const finalApplicability =
      typeof body.applicability === "string" && body.applicability.trim()
        ? screenMemoryDefense(body.applicability.trim()).redactedText.slice(0, 320)
        : existing.applicability;
    const finalBody =
      typeof body.body === "string" && body.body.trim()
        ? screenMemoryDefense(body.body.trim()).redactedText.slice(0, 4000)
        : existing.body;

    if (
      !(await audit(c, {
        action: `beacon.candidate.${decision}`,
        nodeId: b.nodeId,
        scopeId: b.scope,
        revision: null,
        reason: `candidate=${candidateId} harness=${existing.harness}`,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }

    let memoryUnitId: string | null = null;
    let skill: ReturnType<typeof renderAgentSkillMd> | null = null;

    if (decision === "approve") {
      const nowIso = new Date(s.ctx.now).toISOString();
      const retained = await b.stub.memRetain(
        {
          bankType: "experience",
          text: `${finalTitle}. ${finalApplicability}\n\n${finalBody}`,
          context: finalTitle,
          occurredStart: nowIso,
          validAt: nowIso,
          sourceIds: [],
          gateNodeId: b.nodeId,
          authorId: s.principal.id,
          tags: [...new Set([...existing.tags, "beacon", existing.harness, existing.kind])].slice(
            0,
            12,
          ),
          resolveEntities: true,
          confidence: existing.confidence,
          autoSupersede: false,
          meta: {
            beaconCandidateId: existing.id,
            beaconSessionId: existing.sessionId,
            harness: existing.harness,
            kind: existing.kind,
            applicability: finalApplicability,
            approvedBy: s.principal.id,
          },
        },
        s.ctx.now,
      );
      const retainedId = retained.unit.id;
      memoryUnitId = retainedId;
      skill = renderAgentSkillMd({
        title: finalTitle,
        applicability: finalApplicability,
        body: finalBody,
        kind: existing.kind,
        brainId: b.param,
        brainName: b.label,
        memoryId: retainedId,
        candidateId: existing.id,
        harness: existing.harness,
        tags: existing.tags,
      });
    }

    const updated = await b.stub.beaconReviewCandidate(
      candidateId,
      decision === "approve" ? "approved" : "rejected",
      s.principal.id,
      memoryUnitId,
      s.ctx.now,
    );

    c.header("Cache-Control", "no-store");
    return c.json({
      ok: true,
      brainId: b.param,
      brainLabel: b.label,
      candidate: updated,
      memoryUnitId,
      skill,
    });
  });

  // ---- Promote Any Approved Memory or Candidate into Portable `.agents/skills/<slug>/SKILL.md` ----

  r.get("/brains/:id/beacon/skills/:memoryId", async (c) => {
    const b = await needBrain(c, c.req.param("id"), "read");
    if (b instanceof Response) return b;
    const targetId = c.req.param("memoryId");
    if (!MEMORY_OR_CAND_ID_RE.test(targetId)) throw notFound();

    // Support exporting either a Living Memory unit (`mem_...` / `obs_...`) or a Beacon candidate (`bcand_...`)
    const unit = await b.stub.memGetUnit(targetId);
    if (unit) {
      const readable = await filterReadableUnits(c, b, [unit]);
      const u = readable[0];
      if (!u) throw notFound();
      const title =
        (typeof u.meta.title === "string" && u.meta.title) ||
        (typeof u.meta.name === "string" && u.meta.name) ||
        u.context ||
        u.text.slice(0, 72);
      const applicability =
        (typeof u.meta.applicability === "string" && u.meta.applicability) ||
        `Apply whenever working on ${b.label} tasks related to ${title}.`;
      const skill = renderAgentSkillMd({
        title,
        applicability,
        body: u.text,
        kind: typeof u.meta.kind === "string" ? u.meta.kind : u.bankType,
        brainId: b.param,
        brainName: b.label,
        memoryId: u.id,
        candidateId: typeof u.meta.beaconCandidateId === "string" ? u.meta.beaconCandidateId : null,
        harness: typeof u.meta.harness === "string" ? u.meta.harness : null,
        tags: u.tags,
      });
      c.header("Cache-Control", "no-store");
      return c.json({ ok: true, brainId: b.param, brainLabel: b.label, memoryId: u.id, ...skill });
    }

    const cand = await b.stub.beaconCandidate(targetId);
    if (!cand) throw notFound();
    const skill = renderAgentSkillMd({
      title: cand.title,
      applicability: cand.applicability,
      body: cand.body,
      kind: cand.kind,
      brainId: b.param,
      brainName: b.label,
      memoryId: cand.memoryUnitId ?? cand.id,
      candidateId: cand.id,
      harness: cand.harness,
      tags: cand.tags,
    });
    c.header("Cache-Control", "no-store");
    return c.json({
      ok: true,
      brainId: b.param,
      brainLabel: b.label,
      memoryId: cand.memoryUnitId ?? cand.id,
      candidateStatus: cand.status,
      ...skill,
    });
  });

  return r;
}
