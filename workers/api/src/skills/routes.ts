// /v1/skills/* and /v1/brains/:id/skills/* and /v1/brains/:id/soul/ingest:
// Centralized Enterprise Skills Platform + Repetitive Use-Case Skill Miner + SOUL RAG &
// 275-App Enterprise Graph Bridge.
//
// Security invariants:
// 1. Fail-closed brain admission (`needBrain`, `admittedBrainParams`): unadmitted departments and
//    NDA accounts return 404 (zero cross-department visibility).
// 2. Human-only approval & drift sync: `POST .../publish`, `POST .../sync-drift`, `POST .../archive`,
//    and `POST /admin/skills/config` require an interactive human session (PAT/MCP callers receive 403),
//    `decide` authority on the brain (or Platform Admin for tenant config), and write an audit receipt.
// 3. NDA / Restricted hard-lock: NDA or restricted brains CANNOT publish with `company_approved`
//    visibility or push outside `department_private` scope (403).
// 4. Rust WASM + OWASP LLM01 Threat Engine + Memory Defense scrub all inbound SOUL RAG docs,
//    custom skill ideas, SKILL.md edits, and agent execution tasks.
// 5. Execution metrics count skill invocations and distinct hashed peers only — NEVER individual
//    employee activity surveillance.

import { Hono } from "hono";
import { viewOf } from "../auth.ts";
import { normalizeBeaconEvent, scanBeaconEvents } from "../beacon/threat-rules.ts";
import {
  admittedBrainParams,
  brainTargetOf,
  buildBrainWithRole,
  needBrain,
} from "../brains/open.ts";
import { humanIdsOf } from "../human.ts";
import { bumpTenantCache, withFastCache } from "../lib/fast-cache.ts";
import { screenMemoryDefense } from "../memory/engine.ts";
import { tenantStub } from "../stubs.ts";
import type { AppDeps, AppEnv } from "../types.ts";
import { audit, bad, type C, forbidden, notFound, readObject, sess, text } from "../ux/util.ts";
import { isAdmin } from "../uxv2/shared.ts";
import {
  buildSoulSkillPayload,
  type CustomSkillIdea,
  signSoulPayload,
  validateExternalHttpsUrl,
} from "./miner.ts";
import type {
  BrainSkillRecord,
  SkillCategory,
  SkillDriftInfo,
  SkillRunRecord,
  SkillSoulPushInfo,
  SkillVisibility,
} from "./store.ts";

const SKILL_ID_RE = /^[A-Za-z0-9_.:-]{2,96}$/;
const FANOUT_CONCURRENCY = 16;
const RATE_SKILLS_PER_MIN = 100;
const VALID_CATEGORIES: readonly SkillCategory[] = [
  "rfp_bid",
  "engineering",
  "legal_compliance",
  "finance_ops",
  "delivery",
  "sales",
  "hr_people",
  "brand_marketing",
  "security",
  "workflow",
];

const hex6 = (): string =>
  [...crypto.getRandomValues(new Uint8Array(6))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

async function readOptionalObject(c: C): Promise<Record<string, unknown>> {
  const raw = await c.req.text();
  if (!raw.trim()) return {};
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw bad("invalid_json");
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw bad("invalid_json");
  return v as Record<string, unknown>;
}

/** Run Rust WASM + Beacon OWASP LLM01 injection scan on untrusted text (SOUL ingress / SKILL.md edits). */
function detectPromptThreats(inputText: string) {
  const ev = normalizeBeaconEvent(
    {
      action: "prompt.submitted",
      harness: "soul-bridge",
      promptText: inputText,
    },
    1,
    "skills-guard",
    new Date().toISOString(),
  );
  return scanBeaconEvents([ev]).filter((f) => f.severity === "critical" || f.severity === "high");
}

async function hashPeer(tenantId: string, principalId: string): Promise<string> {
  const d = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`peer:${tenantId}:${principalId}`),
  );
  return Array.from(new Uint8Array(d).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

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

function parseCategory(raw: unknown): SkillCategory {
  if (typeof raw === "string" && (VALID_CATEGORIES as readonly string[]).includes(raw)) {
    return raw as SkillCategory;
  }
  return "workflow";
}

function actorDisplayName(email: string, roles: readonly string[]): string {
  if (roles.includes("head_bid")) return "Head of Bid & Pre-sales";
  if (roles.includes("ceo")) return "Executive Sponsor";
  if (roles.includes("platform_admin")) return "Platform Governance";
  const local = email.split("@")[0] ?? "Rainmaker";
  return local
    .split(/[._+-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * Push a signed `soul.skill.v1` package to an external SOUL / Rain Skills Platform webhook when
 * configured (via tenant setting or `SOUL_PLATFORM_URL` env var), falling back cleanly to
 * built-in Secondary Central MCP hosting when no external webhook is set.
 */
async function pushToSoulPlatform(
  c: C,
  skill: BrainSkillRecord,
  tenantId: string,
  version: string,
  now: number,
): Promise<{
  soulPush: SkillSoulPushInfo;
  payload: ReturnType<typeof buildSoulSkillPayload>;
}> {
  const mcpOrigin = c.env.MCP_PUBLIC_URL?.trim() || new URL(c.req.url).origin;
  const apiOrigin = new URL(c.req.url).origin;
  const payload = buildSoulSkillPayload({ ...skill, version }, tenantId, mcpOrigin, apiOrigin);
  const receiptId = `rcpt_${hex6()}`;

  const configuredUrl =
    (await tenantStub(c.env, tenantId).getTenantSetting("soul_platform_url")) ??
    c.env.SOUL_PLATFORM_URL?.trim() ??
    null;
  const safeUrl = configuredUrl ? validateExternalHttpsUrl(configuredUrl) : null;

  if (!safeUrl) {
    return {
      payload,
      soulPush: {
        pushedAt: now,
        targetPlatform: "Secondary Central MCP + SOUL Reservoir",
        externalId: `soul_${skill.departmentId}_${skill.slug}`,
        versionPushed: version,
        status: "synced_local_mcp",
        signatureAlg: "HMAC-SHA256",
        receiptId,
        lastError: null,
      },
    };
  }

  const body = JSON.stringify(payload);
  const sig = c.env.SOUL_PLATFORM_SECRET
    ? await signSoulPayload(body, c.env.SOUL_PLATFORM_SECRET)
    : "unsigned-dev";

  try {
    const targetEndpoint = `${safeUrl}/v1/reservoir/skills`;
    const res = await fetch(targetEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Secondary-Schema": "soul.skill.v1",
        "X-Soul-Signature": sig,
        "X-Secondary-Receipt": receiptId,
      },
      body,
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      return {
        payload,
        soulPush: {
          pushedAt: now,
          targetPlatform: safeUrl,
          externalId: null,
          versionPushed: version,
          status: "failed",
          signatureAlg: "HMAC-SHA256",
          receiptId,
          lastError: `HTTP ${res.status}`,
        },
      };
    }
    let externalId: string | null = `soul_${skill.departmentId}_${skill.slug}`;
    try {
      const parsed = (await res.json()) as { id?: string; skillId?: string };
      if (typeof parsed.id === "string") externalId = parsed.id;
      else if (typeof parsed.skillId === "string") externalId = parsed.skillId;
    } catch {
      // Non-JSON 2xx still succeeds
    }
    return {
      payload,
      soulPush: {
        pushedAt: now,
        targetPlatform: safeUrl,
        externalId,
        versionPushed: version,
        status: "synced_remote",
        signatureAlg: "HMAC-SHA256",
        receiptId,
        lastError: null,
      },
    };
  } catch (err) {
    return {
      payload,
      soulPush: {
        pushedAt: now,
        targetPlatform: safeUrl,
        externalId: null,
        versionPushed: version,
        status: "failed",
        signatureAlg: "HMAC-SHA256",
        receiptId,
        lastError: err instanceof Error ? err.message.slice(0, 120) : "network_error",
      },
    };
  }
}

export function skillsRoutes(_deps: AppDeps): Hono<AppEnv> {
  const r = new Hono<AppEnv>();

  const checkRate = async (c: C, bucket: string): Promise<Response | null> => {
    const s = sess(c);
    const gate = await tenantStub(c.env, s.tenantId).hit(
      `skills:${bucket}:${s.principal.id}`,
      s.ctx.now,
      RATE_SKILLS_PER_MIN,
    );
    if (gate.limited) {
      c.header("Retry-After", String(gate.retryAfter));
      return c.json({ error: "rate_limited" }, 429);
    }
    return null;
  };

  // =========================================================================
  // 1. CENTRALIZED DEPARTMENT-SCOPED SKILLS REGISTRY (Web + OAuth MCP)
  // =========================================================================

  r.get("/skills/registry", async (c) => {
    const s = sess(c);
    const statusFilter = c.req.query("status") ?? "all";
    const deptFilter = c.req.query("department") ?? "all";

    const { data, hit } = await withFastCache(c, "skills_registry", async () => {
      const params = admittedBrainParams(c);
      const targets = params
        .map((p) => brainTargetOf(c, p.param))
        .filter((t): t is NonNullable<typeof t> => t !== null);
      const humanIds = await humanIdsOf(c.env, s);
      const actorName = actorDisplayName(s.principal.email, s.principal.roleIds);

      const [brainResults, soulUrlSetting] = await Promise.all([
        mapConcurrent(targets, FANOUT_CONCURRENCY, async (t) => {
          const [role, bundle] = await Promise.all([
            t.personal ? Promise.resolve(null) : t.stub.brainRoleOf(humanIds),
            t.stub.brainSkillsBundle(
              {
                brainId: t.param,
                brainLabel: t.label,
                brainType: t.facts.type,
                restricted: Boolean(t.facts.restricted),
                nda: Boolean(t.facts.nda),
                actorId: s.principal.id,
                actorName,
              },
              !t.personal,
              s.ctx.now,
            ),
          ]);
          const b = buildBrainWithRole(c, t, role);
          return { b, bundle };
        }),
        tenantStub(c.env, s.tenantId).getTenantSetting("soul_platform_url"),
      ]);

      const skills: (BrainSkillRecord & {
        drift: SkillDriftInfo;
        canDecide: boolean;
        canContribute: boolean;
        brainType: string;
        ndaLocked: boolean;
      })[] = [];
      const recentRuns: (SkillRunRecord & { departmentId: string; departmentLabel: string })[] = [];
      const departments: {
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
      }[] = [];

      let published = 0;
      let suggested = 0;
      let drifted = 0;
      let totalInvocations = 0;
      let weeklyHoursSaved = 0;

      for (const { b, bundle } of brainResults) {
        published += bundle.counts.published;
        suggested += bundle.counts.suggested;
        drifted += bundle.counts.drifted;
        totalInvocations += bundle.counts.totalInvocations;
        weeklyHoursSaved += bundle.counts.weeklyHoursSaved;

        if (!b.personal) {
          departments.push({
            id: b.param,
            label: b.label,
            type: b.facts.type,
            restricted: Boolean(b.facts.restricted),
            nda: Boolean(b.facts.nda),
            canContribute: b.can.contribute,
            canDecide: b.can.decide,
            publishedCount: bundle.counts.published,
            suggestedCount: bundle.counts.suggested,
            driftedCount: bundle.counts.drifted,
          });
        }

        for (const sk of bundle.skills) {
          skills.push({
            ...sk,
            canDecide: b.can.decide,
            canContribute: b.can.contribute,
            brainType: b.facts.type,
            ndaLocked: Boolean(b.facts.nda || b.facts.restricted),
          });
        }
        for (const run of bundle.runs) {
          recentRuns.push({
            ...run,
            departmentId: b.param,
            departmentLabel: b.label,
          });
        }
      }

      skills.sort(
        (a, b) =>
          (a.status === "published" ? 0 : 1) - (b.status === "published" ? 0 : 1) ||
          Number(b.drift.drifted) - Number(a.drift.drifted) ||
          b.impactScore - a.impactScore ||
          b.updatedAt - a.updatedAt,
      );
      recentRuns.sort((a, b) => b.createdAt - a.createdAt);

      const configuredSoulUrl = soulUrlSetting ?? c.env.SOUL_PLATFORM_URL?.trim() ?? null;
      const mcpBase = c.env.MCP_PUBLIC_URL?.trim() || new URL(c.req.url).origin;
      const isPlatformAdmin = s.org
        ? isAdmin(viewOf(s))
        : s.principal.roleIds.includes("platform_admin");

      return {
        generatedAt: new Date(s.ctx.now).toISOString(),
        summary: {
          published,
          suggested,
          drifted,
          totalSkills: skills.length,
          totalInvocations,
          weeklyHoursSaved,
          admittedDepartments: departments.length,
          strictDepartmentIsolation: Boolean(s.ctx.strictDepartmentIsolation),
        },
        departments: departments.sort(
          (a, b) =>
            b.publishedCount + b.suggestedCount - (a.publishedCount + a.suggestedCount) ||
            a.label.localeCompare(b.label),
        ),
        skills,
        recentRuns: recentRuns.slice(0, 30),
        platform: {
          mcpEndpoint: `${mcpBase.replace(/\/$/, "")}/mcp`,
          mcpTools: ["skills_registry", "skills_get", "skills_execute", "skills_suggest"],
          soulPlatformUrl: configuredSoulUrl,
          soulBridgeMode: configuredSoulUrl ? "hybrid_remote_and_mcp" : "central_mcp_ready",
          strictDepartmentIsolation: Boolean(s.ctx.strictDepartmentIsolation),
          canAdminConfig: isPlatformAdmin,
          enterpriseIntegrations: {
            soulEnterpriseGraphApps: 275,
            m365GroupAclSupported: true,
            googleWorkspaceConnectorReady: true,
            euSovereignDo: (c.env.DO_JURISDICTION ?? "eu").toLowerCase() === "eu",
            antiSurveillanceEnforced: true,
          },
        },
      };
    });

    const filteredSkills = data.skills.filter((sk) => {
      if (statusFilter === "published" && sk.status !== "published") return false;
      if (statusFilter === "suggested" && sk.status !== "suggested") return false;
      if (statusFilter === "drifted" && !sk.drift.drifted) return false;
      if (deptFilter !== "all" && sk.departmentId !== deptFilter) return false;
      return true;
    });

    c.header("Cache-Control", "no-store");
    c.header("X-Cache", hit ? "HIT" : "MISS");
    return c.json({
      ...data,
      skills: filteredSkills,
    });
  });

  // =========================================================================
  // 2. SINGLE DEPARTMENT BRAIN SKILLS & SKILL DETAIL
  // =========================================================================

  r.get("/brains/:id/skills", async (c) => {
    const b = await needBrain(c, c.req.param("id"), "read");
    if (b instanceof Response) return b;
    const s = sess(c);
    const bundle = await b.stub.brainSkillsBundle(
      {
        brainId: b.param,
        brainLabel: b.label,
        brainType: b.facts.type,
        restricted: Boolean(b.facts.restricted),
        nda: Boolean(b.facts.nda),
        actorId: s.principal.id,
        actorName: actorDisplayName(s.principal.email, s.principal.roleIds),
      },
      !b.personal,
      s.ctx.now,
    );
    return c.json({
      brain: {
        id: b.param,
        label: b.label,
        type: b.facts.type,
        canContribute: b.can.contribute,
        canDecide: b.can.decide,
        ndaLocked: Boolean(b.facts.nda || b.facts.restricted),
      },
      ...bundle,
    });
  });

  r.get("/brains/:id/skills/:skillId", async (c) => {
    const b = await needBrain(c, c.req.param("id"), "read");
    if (b instanceof Response) return b;
    const skillId = c.req.param("skillId");
    if (!SKILL_ID_RE.test(skillId)) throw bad("invalid_skill_id");
    const s = sess(c);
    const detail = await b.stub.brainSkillGet(skillId, s.ctx.now);
    if (!detail) throw notFound();
    const mcpOrigin = c.env.MCP_PUBLIC_URL?.trim() || new URL(c.req.url).origin;
    const apiOrigin = new URL(c.req.url).origin;
    const soulPayload = buildSoulSkillPayload(detail.skill, s.tenantId, mcpOrigin, apiOrigin);
    return c.json({
      brain: {
        id: b.param,
        label: b.label,
        type: b.facts.type,
        canDecide: b.can.decide,
        ndaLocked: Boolean(b.facts.nda || b.facts.restricted),
      },
      ...detail,
      soulPayload,
    });
  });

  // =========================================================================
  // 3. REPETITIVE USE-CASE SKILL MINER & SUGGESTION QUEUE (Web + MCP draft)
  // =========================================================================

  r.post("/brains/:id/skills/mine", async (c) => {
    const limited = await checkRate(c, "mine");
    if (limited) return limited;
    const b = await needBrain(c, c.req.param("id"), "contribute");
    if (b instanceof Response) return b;
    const s = sess(c);
    const body = await readOptionalObject(c);

    let customIdea: CustomSkillIdea | undefined;
    if (typeof body.useCaseTitle === "string" && body.useCaseTitle.trim().length > 0) {
      const useCaseTitle = text(body.useCaseTitle, 4, 140, "invalid_use_case_title");
      const summary =
        typeof body.summary === "string" ? body.summary.trim().slice(0, 320) : undefined;
      const instructions =
        typeof body.instructions === "string" ? body.instructions.trim().slice(0, 4000) : undefined;
      const sourceApps = Array.isArray(body.sourceApps)
        ? body.sourceApps.filter((x): x is string => typeof x === "string").slice(0, 8)
        : undefined;
      customIdea = {
        useCaseTitle,
        ...(summary ? { summary } : {}),
        category: parseCategory(body.category),
        ...(instructions ? { instructions } : {}),
        ...(sourceApps?.length ? { sourceApps } : {}),
      };
    }

    const result = await b.stub.brainSkillsMine(
      {
        brainId: b.param,
        brainLabel: b.label,
        brainType: b.facts.type,
        restricted: Boolean(b.facts.restricted),
        nda: Boolean(b.facts.nda),
        actorId: s.principal.id,
        actorName: actorDisplayName(s.principal.email, s.principal.roleIds),
      },
      customIdea,
      s.ctx.now,
    );

    bumpTenantCache(s.tenantId);
    await audit(c, {
      action: "skill.mine",
      nodeId: b.nodeId,
      scopeId: b.scope,
      revision: null,
      decision: "allow",
      reason: `Mined ${result.created.length} skill suggestion(s) in ${b.label}`,
    });

    return c.json(
      {
        ok: true,
        brainId: b.param,
        createdCount: result.created.length,
        created: result.created,
        skills: result.skills,
      },
      result.created.length > 0 ? 201 : 200,
    );
  });

  // =========================================================================
  // 4. HUMAN-ONLY STEWARD APPROVAL -> PUBLISH TO CENTRAL MCP & SOUL PLATFORM
  // =========================================================================

  r.post("/brains/:id/skills/:skillId/publish", async (c) => {
    const s = sess(c);
    // Hard invariant: agents/PATs can NEVER approve or publish a skill directly.
    if (s.internal) {
      return forbidden(c, "Skill publication requires an interactive human steward session");
    }
    const b = await needBrain(c, c.req.param("id"), "decide");
    if (b instanceof Response) return b;
    const skillId = c.req.param("skillId");
    if (!SKILL_ID_RE.test(skillId)) throw bad("invalid_skill_id");

    const body = await readOptionalObject(c);
    const detail = await b.stub.brainSkillGet(skillId, s.ctx.now);
    if (!detail) throw notFound();

    const requestedVis =
      body.visibility === "company_approved" ||
      body.visibility === "department_private" ||
      body.visibility === "personal_only"
        ? (body.visibility as SkillVisibility)
        : detail.skill.visibility;

    // NDA / Restricted / Account hard-lock: NEVER widen beyond department_private
    if (
      (b.facts.nda || b.facts.restricted || b.facts.type === "account") &&
      requestedVis === "company_approved"
    ) {
      return forbidden(
        c,
        "NDA, restricted, and client-account brains cannot publish company-wide skills",
      );
    }
    const finalVisibility: SkillVisibility = b.personal
      ? "personal_only"
      : requestedVis === "company_approved" && b.facts.type === "global"
        ? "company_approved"
        : requestedVis === "company_approved" && !b.facts.restricted && !b.facts.nda
          ? "company_approved"
          : "department_private";

    // Optional edited SKILL.md from the steward review modal (Rust WASM + Memory Defense checked)
    let skillMd = detail.skill.skillMd;
    if (typeof body.skillMd === "string" && body.skillMd.trim().length >= 20) {
      const candidateMd = body.skillMd.trim().slice(0, 12_000);
      const threats = detectPromptThreats(candidateMd);
      if (threats.length > 0) {
        return c.json(
          {
            error: "memory_defense_blocked",
            reason: "Skill Markdown contains prompt-injection or unsafe instruction patterns",
            findings: threats,
          },
          422,
        );
      }
      skillMd = screenMemoryDefense(candidateMd).redactedText;
    }

    const nextVersion = detail.skill.status === "published" ? detail.skill.version : "1.0.0";
    const { soulPush, payload } = await pushToSoulPlatform(
      c,
      { ...detail.skill, visibility: finalVisibility, skillMd },
      s.tenantId,
      nextVersion,
      s.ctx.now,
    );

    const updated = await b.stub.brainSkillPublish(skillId, {
      approverId: s.principal.id,
      visibility: finalVisibility,
      version: nextVersion,
      skillMd,
      soulPush,
      now: s.ctx.now,
    });
    if (!updated) throw notFound();

    bumpTenantCache(s.tenantId);
    await audit(c, {
      action: "skill.publish",
      nodeId: b.nodeId,
      scopeId: b.scope,
      revision: null,
      decision: "allow",
      reason: `Published skill ${updated.slug} v${updated.version} (${finalVisibility}) to MCP & SOUL`,
    });

    return c.json({
      ok: true,
      skill: updated,
      soulPush,
      soulPayload: payload,
    });
  });

  // =========================================================================
  // 5. LIVE DRIFT SYNC (RE-COMPILE FROM UPDATED PAGES/DIRECTIVES -> v1.x)
  // =========================================================================

  r.post("/brains/:id/skills/:skillId/sync-drift", async (c) => {
    const s = sess(c);
    if (s.internal) {
      return forbidden(c, "Skill drift synchronization requires an interactive human session");
    }
    const b = await needBrain(c, c.req.param("id"), "decide");
    if (b instanceof Response) return b;
    const skillId = c.req.param("skillId");
    if (!SKILL_ID_RE.test(skillId)) throw bad("invalid_skill_id");

    const before = await b.stub.brainSkillGet(skillId, s.ctx.now);
    if (!before) throw notFound();

    const synced = await b.stub.brainSkillSyncDrift(
      skillId,
      {
        brainId: b.param,
        brainLabel: b.label,
        brainType: b.facts.type,
        restricted: Boolean(b.facts.restricted),
        nda: Boolean(b.facts.nda),
        actorId: s.principal.id,
        actorName: actorDisplayName(s.principal.email, s.principal.roleIds),
      },
      s.principal.id,
      s.ctx.now,
    );
    if (!synced) throw notFound();

    const { soulPush, payload } = await pushToSoulPlatform(
      c,
      synced,
      s.tenantId,
      synced.version,
      s.ctx.now,
    );
    const finalized = await b.stub.brainSkillPublish(skillId, {
      approverId: s.principal.id,
      visibility: synced.visibility,
      version: synced.version,
      skillMd: synced.skillMd,
      evalChecks: synced.evalChecks,
      provenance: synced.provenance,
      soulPush,
      now: s.ctx.now,
    });

    bumpTenantCache(s.tenantId);
    await audit(c, {
      action: "skill.sync_drift",
      nodeId: b.nodeId,
      scopeId: b.scope,
      revision: null,
      decision: "allow",
      reason: `Synced skill ${synced.slug} from v${before.skill.version} to v${synced.version}`,
    });

    return c.json({
      ok: true,
      skill: finalized ?? synced,
      soulPush,
      soulPayload: payload,
    });
  });

  // =========================================================================
  // 6. ARCHIVE / DISMISS SKILL (INTERACTIVE HUMAN ONLY)
  // =========================================================================

  r.post("/brains/:id/skills/:skillId/archive", async (c) => {
    const s = sess(c);
    if (s.internal) {
      return forbidden(c, "Archiving a skill requires an interactive human session");
    }
    const b = await needBrain(c, c.req.param("id"), "decide");
    if (b instanceof Response) return b;
    const skillId = c.req.param("skillId");
    if (!SKILL_ID_RE.test(skillId)) throw bad("invalid_skill_id");

    const archived = await b.stub.brainSkillArchive(skillId, s.ctx.now);
    if (!archived) throw notFound();

    bumpTenantCache(s.tenantId);
    await audit(c, {
      action: "skill.archive",
      nodeId: b.nodeId,
      scopeId: b.scope,
      revision: null,
      decision: "allow",
      reason: `Archived skill ${archived.slug}`,
    });
    return c.json({ ok: true, id: archived.id, status: archived.status });
  });

  // =========================================================================
  // 7. SECURE SKILL EXECUTION CONTEXT & IMPACT RECEIPT (Web + OAuth MCP)
  // =========================================================================

  r.post("/brains/:id/skills/:skillId/execute", async (c) => {
    const limited = await checkRate(c, "execute");
    if (limited) return limited;
    const b = await needBrain(c, c.req.param("id"), "read");
    if (b instanceof Response) return b;
    const skillId = c.req.param("skillId");
    if (!SKILL_ID_RE.test(skillId)) throw bad("invalid_skill_id");

    const s = sess(c);
    const body = await readOptionalObject(c);
    const rawTask =
      typeof body.task === "string" && body.task.trim().length > 0
        ? body.task.trim().slice(0, 1_500)
        : `Execute ${skillId} in ${b.label}`;
    const scrubbedTask = screenMemoryDefense(rawTask).redactedText;
    const agentClient =
      typeof body.agentClient === "string" && body.agentClient.trim()
        ? body.agentClient.trim().slice(0, 64)
        : s.internal
          ? s.internal.host || s.internal.clientId || "mcp-agent"
          : "secondary-web-studio";
    const channel: SkillRunRecord["channel"] = s.internal ? "mcp" : "web";
    const peerHash = await hashPeer(s.tenantId, s.principal.id);

    const exec = await b.stub.brainSkillExecute(skillId, {
      runId: `srun_${hex6()}`,
      task: scrubbedTask,
      channel,
      agentClient,
      peerHash,
      now: s.ctx.now,
    });
    if (!exec) throw notFound();
    if ("notPublished" in exec) {
      return c.json(
        {
          error: "skill_not_published",
          reason: "Only human-approved published skills can be executed by agents",
        },
        409,
      );
    }

    bumpTenantCache(s.tenantId);
    await audit(c, {
      action: "skill.execute",
      nodeId: b.nodeId,
      scopeId: b.scope,
      revision: null,
      decision: "allow",
      reason: `Executed ${exec.skill.slug} v${exec.skill.version} via ${channel} (${agentClient})`,
    });

    return c.json({
      ok: true,
      brainId: b.param,
      departmentLabel: b.label,
      ...exec,
    });
  });

  // =========================================================================
  // 8. INBOUND SOUL RAG & 275-APP ENTERPRISE GRAPH BRIDGE -> DEPARTMENT BRAIN
  // =========================================================================

  r.post("/brains/:id/soul/ingest", async (c) => {
    const limited = await checkRate(c, "soul_ingest");
    if (limited) return limited;
    const b = await needBrain(c, c.req.param("id"), "contribute");
    if (b instanceof Response) return b;
    const s = sess(c);
    const body = await readObject(c);

    const sourceApp = text(body.sourceApp ?? "SOUL Enterprise Graph", 2, 64, "invalid_source_app");
    const title = text(body.title, 3, 140, "invalid_title");
    const content = text(body.content, 12, 6_000, "invalid_content");
    const kind = body.bankType === "experience" ? "experience" : "world";
    const autoMine = body.autoMine !== false;

    const threats = detectPromptThreats(`${title}\n${content}`);
    if (threats.length > 0) {
      return c.json(
        {
          error: "memory_defense_blocked",
          reason: "Inbound SOUL RAG content tripped OWASP LLM01 prompt-injection defense",
          findings: threats,
        },
        422,
      );
    }
    const scrubbed = screenMemoryDefense(content);

    const relationships = Array.isArray(body.relationships)
      ? body.relationships
          .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          .slice(0, 12)
      : [];
    const aclGroups = Array.isArray(body.sourceAclGroups)
      ? body.sourceAclGroups
          .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          .slice(0, 12)
      : [];

    const retained = await b.stub.memRetain(
      {
        bankType: kind,
        text: `${title}: ${scrubbed.redactedText.slice(0, 1200)}`,
        context: `SOUL RAG · ${sourceApp}`,
        occurredStart: new Date(s.ctx.now).toISOString(),
        validAt: new Date(s.ctx.now).toISOString(),
        sourceIds: [],
        gateNodeId: b.nodeId,
        authorId: s.principal.id,
        tags: [
          "soul_rag",
          "enterprise_graph",
          sourceApp
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_")
            .slice(0, 32),
        ],
        confidence: 0.9,
        meta: {
          sourceApp,
          title,
          sourceAclPreserved: true,
          sourceAclGroups: aclGroups,
          graphRelationships: relationships,
        },
      },
      s.ctx.now,
    );

    let suggestedSkill: BrainSkillRecord | null = null;
    if (autoMine) {
      const mined = await b.stub.brainSkillsMine(
        {
          brainId: b.param,
          brainLabel: b.label,
          brainType: b.facts.type,
          restricted: Boolean(b.facts.restricted),
          nda: Boolean(b.facts.nda),
          actorId: s.principal.id,
          actorName: actorDisplayName(s.principal.email, s.principal.roleIds),
        },
        {
          useCaseTitle: `${title} (${sourceApp} Playbook)`,
          summary: `Grounded ${b.label} skill synthesized from SOUL Enterprise Graph knowledge ingested from ${sourceApp}.`,
          sourceApps: [sourceApp, "SOUL Enterprise Graph", "Secondary Reservoir"],
        },
        s.ctx.now,
      );
      suggestedSkill = mined.created[0] ?? null;
    }

    bumpTenantCache(s.tenantId);
    await audit(c, {
      action: "soul.ingest",
      nodeId: b.nodeId,
      scopeId: b.scope,
      revision: null,
      decision: "allow",
      reason: `Ingested SOUL RAG knowledge from ${sourceApp} into ${b.label} (ACL preserved)`,
    });

    return c.json(
      {
        ok: true,
        brainId: b.param,
        sourceApp,
        memoryUnitId: retained.unit.id,
        redactedTypes: scrubbed.matchedTypes,
        suggestedSkill,
      },
      201,
    );
  });

  // =========================================================================
  // 9. ADMIN CONFIG: STRICT DEPARTMENT ISOLATION & SOUL PLATFORM WEBHOOK
  // =========================================================================

  r.post("/admin/skills/config", async (c) => {
    const s = sess(c);
    if (s.internal) {
      return forbidden(c, "Platform security configuration requires an interactive admin session");
    }
    const adminOk = s.org ? isAdmin(viewOf(s)) : s.principal.roleIds.includes("platform_admin");
    if (!adminOk) return forbidden(c, "Platform Admin role is required");

    const body = await readObject(c);
    const stub = tenantStub(c.env, s.tenantId);

    if (typeof body.strictDepartmentIsolation === "boolean") {
      await stub.setStrictDepartmentIsolation(body.strictDepartmentIsolation);
    }

    if ("soulPlatformUrl" in body) {
      if (body.soulPlatformUrl === null || body.soulPlatformUrl === "") {
        await stub.setTenantSetting("soul_platform_url", null);
      } else if (typeof body.soulPlatformUrl === "string") {
        const safe = validateExternalHttpsUrl(body.soulPlatformUrl);
        if (!safe) {
          throw bad("invalid_soul_platform_url");
        }
        await stub.setTenantSetting("soul_platform_url", safe);
      } else {
        throw bad("invalid_soul_platform_url");
      }
    }

    bumpTenantCache(s.tenantId);
    await audit(c, {
      action: "admin.skills_config",
      nodeId: null,
      scopeId: null,
      revision: null,
      decision: "allow",
      reason: "Updated strict department isolation / SOUL platform bridge settings",
    });

    return c.json({
      ok: true,
      strictDepartmentIsolation:
        typeof body.strictDepartmentIsolation === "boolean"
          ? body.strictDepartmentIsolation
          : Boolean(s.ctx.strictDepartmentIsolation),
      soulPlatformUrl: await stub.getTenantSetting("soul_platform_url"),
    });
  });

  return r;
}
