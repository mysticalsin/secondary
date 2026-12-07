// Enterprise Admin & Operations API:
// - /v1/admin/rules (+ simulate)      Brain Governance Rules engine with tighten-only hard floors
// - /v1/admin/workspaces              Dynamic enterprise departments, circles & client accounts CRUD
// - /v1/admin/bootstrap               Initialize a fresh non-seeded enterprise tenant
// - /v1/admin/operate                 Real-time Platform Health, AI, Switches & MCP telemetry console

import { DEFAULT_SEED } from "@secondary/policy";
import { Hono } from "hono";
import { gate } from "../ai/brief.ts";
import { fetchReceipts } from "../audit.ts";
import { viewOf } from "../auth.ts";
import { readiness } from "../observe.ts";
import { safeEqual } from "../security.ts";
import { tenantStub } from "../stubs.ts";
import type { AppDeps, AppEnv } from "../types.ts";
import { audit, bad, type C, forbidden, notFound, readObject, sess, text } from "../ux/util.ts";
import { isAdmin } from "../uxv2/shared.ts";
import { cleanText, slug } from "../wiki/text.ts";
import {
  type CustomOrgNode,
  type GovRule,
  type GovRuleWhen,
  RULE_ACTIONS,
  RULE_EFFECTS,
  RULE_STATUSES,
  type RuleAction,
  type RuleEffect,
  type RuleEvalInput,
  type RuleStatus,
  ruleMatches,
  validateRuleFloors,
} from "./enterprise-store.ts";

const RULE_ID = /^rule_[a-f0-9]{12}$/;
const NODE_ID = /^[dca]_[a-z0-9][a-z0-9_-]{1,60}$/;

const hex6 = (): string =>
  [...crypto.getRandomValues(new Uint8Array(6))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

function requireAdmin(c: C): Response | null {
  const s = sess(c);
  if (!s.org) {
    return s.principal.roleIds.includes("platform_admin")
      ? null
      : forbidden(c, "Platform Admin role is required");
  }
  return isAdmin(viewOf(s)) ? null : forbidden(c, "Platform Admin role is required");
}

function parseRuleWhen(raw: unknown): GovRuleWhen {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad("invalid_when");
  const o = raw as Record<string, unknown>;
  const actions = Array.isArray(o.actions)
    ? o.actions.filter(
        (x): x is RuleAction =>
          typeof x === "string" && (RULE_ACTIONS as readonly string[]).includes(x),
      )
    : [];
  if (!actions.length) throw bad("actions_required");
  const actorType =
    o.actorType === "human" || o.actorType === "agent" || o.actorType === "any"
      ? o.actorType
      : "any";
  const actorRoles = Array.isArray(o.actorRoles)
    ? o.actorRoles.filter((x): x is string => typeof x === "string" && x.length <= 40).slice(0, 20)
    : undefined;
  const brainTypes = Array.isArray(o.brainTypes)
    ? o.brainTypes.filter(
        (x): x is "personal" | "team" | "account" | "global" =>
          x === "personal" || x === "team" || x === "account" || x === "global",
      )
    : undefined;
  const brainIds = Array.isArray(o.brainIds)
    ? o.brainIds.filter((x): x is string => typeof x === "string" && x.length <= 128).slice(0, 20)
    : undefined;
  const hasFlags = typeof o.hasFlags === "boolean" ? o.hasFlags : undefined;
  return {
    actorType,
    actions: [...new Set(actions)],
    ...(actorRoles?.length ? { actorRoles } : {}),
    ...(brainTypes?.length ? { brainTypes } : {}),
    ...(brainIds?.length ? { brainIds } : {}),
    ...(hasFlags !== undefined ? { hasFlags } : {}),
  };
}

export function enterpriseRoutes(_deps: AppDeps): Hono<AppEnv> {
  const r = new Hono<AppEnv>();

  // =========================================================================
  // 1. BRAIN GOVERNANCE RULES ENGINE (/v1/admin/rules)
  // =========================================================================

  r.get("/admin/rules", async (c) => {
    const deny = requireAdmin(c);
    if (deny) return deny;
    const s = sess(c);
    const rules = await tenantStub(c.env, s.tenantId).entListRules();
    return c.json({
      rules: rules.map((ru) => ({
        ...ru,
        createdAt: new Date(ru.createdAt).toISOString(),
        updatedAt: new Date(ru.updatedAt).toISOString(),
      })),
    });
  });

  r.post("/admin/rules", async (c) => {
    const deny = requireAdmin(c);
    if (deny) return deny;
    const s = sess(c);
    const body = await readObject(c);
    const name = cleanText(text(body.name, 1, 80, "invalid_name"), 80);
    const description =
      typeof body.description === "string" ? cleanText(body.description, 240) : "";
    const when = parseRuleWhen(body.when);
    const effectRaw = body.effect;
    if (typeof effectRaw !== "string" || !(RULE_EFFECTS as readonly string[]).includes(effectRaw))
      throw bad("invalid_effect");
    const effect = effectRaw as RuleEffect;
    const statusRaw = body.status ?? "draft";
    if (typeof statusRaw !== "string" || !(RULE_STATUSES as readonly string[]).includes(statusRaw))
      throw bad("invalid_status");
    const status = statusRaw as RuleStatus;
    const message = typeof body.message === "string" ? cleanText(body.message, 200) : "";

    const floorViolation = validateRuleFloors({ when, effect });
    if (floorViolation) {
      return c.json({ error: "floor_violation", reason: floorViolation }, 422);
    }

    const id = `rule_${hex6()}`;
    const now = s.ctx.now;
    if (
      !(await audit(c, {
        action: "gov.rule.create",
        nodeId: id,
        scopeId: null,
        revision: 1,
        reason: `effect=${effect} status=${status}`,
      }))
    )
      return c.json({ error: "audit_unavailable" }, 503);

    const rule: GovRule = {
      id,
      name,
      description,
      when,
      effect,
      message,
      status,
      version: 1,
      createdBy: s.principal.id,
      updatedBy: s.principal.id,
      createdAt: now,
      updatedAt: now,
    };
    const saved = await tenantStub(c.env, s.tenantId).entSaveRule(rule);
    if (!saved.ok) return c.json({ error: "too_many_rules" }, 409);
    return c.json(
      {
        ok: true,
        rule: {
          ...saved.rule,
          createdAt: new Date(saved.rule.createdAt).toISOString(),
          updatedAt: new Date(saved.rule.updatedAt).toISOString(),
        },
      },
      201,
    );
  });

  r.put("/admin/rules/:id", async (c) => {
    const deny = requireAdmin(c);
    if (deny) return deny;
    const id = c.req.param("id");
    if (!RULE_ID.test(id)) throw notFound();
    const s = sess(c);
    const tenant = tenantStub(c.env, s.tenantId);
    const existing = await tenant.entGetRule(id);
    if (!existing) throw notFound();

    const body = await readObject(c);
    const next: GovRule = {
      ...existing,
      name:
        body.name !== undefined
          ? cleanText(text(body.name, 1, 80, "invalid_name"), 80)
          : existing.name,
      description:
        typeof body.description === "string"
          ? cleanText(body.description, 240)
          : existing.description,
      when: body.when !== undefined ? parseRuleWhen(body.when) : existing.when,
      effect:
        typeof body.effect === "string" && (RULE_EFFECTS as readonly string[]).includes(body.effect)
          ? (body.effect as RuleEffect)
          : existing.effect,
      status:
        typeof body.status === "string" &&
        (RULE_STATUSES as readonly string[]).includes(body.status)
          ? (body.status as RuleStatus)
          : existing.status,
      message: typeof body.message === "string" ? cleanText(body.message, 200) : existing.message,
      updatedBy: s.principal.id,
      updatedAt: s.ctx.now,
    };

    const floorViolation = validateRuleFloors({ when: next.when, effect: next.effect });
    if (floorViolation) {
      return c.json({ error: "floor_violation", reason: floorViolation }, 422);
    }

    if (
      !(await audit(c, {
        action: "gov.rule.update",
        nodeId: id,
        scopeId: null,
        revision: existing.version + 1,
        reason: `effect=${next.effect} status=${next.status}`,
      }))
    )
      return c.json({ error: "audit_unavailable" }, 503);

    const saved = await tenant.entSaveRule(next);
    if (!saved.ok) return c.json({ error: "too_many_rules" }, 409);
    return c.json({
      ok: true,
      rule: {
        ...saved.rule,
        createdAt: new Date(saved.rule.createdAt).toISOString(),
        updatedAt: new Date(saved.rule.updatedAt).toISOString(),
      },
    });
  });

  r.delete("/admin/rules/:id", async (c) => {
    const deny = requireAdmin(c);
    if (deny) return deny;
    const id = c.req.param("id");
    if (!RULE_ID.test(id)) throw notFound();
    const s = sess(c);
    if (
      !(await audit(c, {
        action: "gov.rule.delete",
        nodeId: id,
        scopeId: null,
        revision: null,
      }))
    )
      return c.json({ error: "audit_unavailable" }, 503);
    const ok = await tenantStub(c.env, s.tenantId).entDeleteRule(id);
    if (!ok) throw notFound();
    return c.json({ ok: true });
  });

  /** Simulate a governance rule against real recent audit receipts + custom test scenarios. */
  r.post("/admin/rules/:id/simulate", async (c) => {
    const deny = requireAdmin(c);
    if (deny) return deny;
    const id = c.req.param("id");
    if (!RULE_ID.test(id)) throw notFound();
    const s = sess(c);
    const tenant = tenantStub(c.env, s.tenantId);
    const rule = await tenant.entGetRule(id);
    if (!rule) throw notFound();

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
    const days = Math.min(Math.max(Number(body.days) || 7, 1), 30);

    // Map recent real audit receipts (when AUDIT is reachable) into RuleEvalInput samples.
    const receipts = (await fetchReceipts(c.env, s.tenantId, s.principal.id, days)) ?? [];
    const actionMap: Record<string, RuleAction> = {
      "brain.push_page": "propose_page",
      "brain.push_change": "propose_change",
      "mcp.ext.ingest": "mcp_ingest",
      "wiki.export": "export",
      "wiki.promote": "promote_to_global",
      "brain.import": "import",
      "agent.view.share": "share_view",
      contribute: "propose_page",
    };

    const samples: { at: string; source: "receipt" | "scenario"; input: RuleEvalInput }[] = [];
    for (const rc of receipts) {
      const mapped = actionMap[rc.action];
      if (!mapped) continue;
      const scope = rc.scopeId ?? rc.nodeId ?? "core";
      const brainType: RuleEvalInput["brainType"] = scope.startsWith("personal:")
        ? "personal"
        : scope.startsWith("a_")
          ? "account"
          : scope === "core" || scope === "global"
            ? "global"
            : "team";
      samples.push({
        at: rc.at,
        source: "receipt",
        input: {
          actorType: rc.clientId ? "agent" : "human",
          actorRoles: [],
          action: mapped,
          brainId: scope,
          brainType,
          hasFlags: false,
        },
      });
    }

    // Also evaluate any caller-supplied test scenarios so admins can dry-run before enforcing.
    if (Array.isArray(body.scenarios)) {
      for (const sc of body.scenarios.slice(0, 25)) {
        if (!sc || typeof sc !== "object") continue;
        const o = sc as Record<string, unknown>;
        if (typeof o.action !== "string" || !(RULE_ACTIONS as readonly string[]).includes(o.action))
          continue;
        samples.push({
          at: new Date(s.ctx.now).toISOString(),
          source: "scenario",
          input: {
            actorType: o.actorType === "agent" ? "agent" : "human",
            actorRoles: Array.isArray(o.actorRoles)
              ? o.actorRoles.filter((x): x is string => typeof x === "string")
              : [],
            action: o.action as RuleAction,
            brainId: typeof o.brainId === "string" ? o.brainId : "core",
            brainType:
              o.brainType === "personal" ||
              o.brainType === "team" ||
              o.brainType === "account" ||
              o.brainType === "global"
                ? o.brainType
                : "team",
            hasFlags: o.hasFlags === true,
          },
        });
      }
    }

    const hits = samples.filter((x) => ruleMatches(rule, x.input));
    return c.json({
      ruleId: rule.id,
      effect: rule.effect,
      evaluated: samples.length,
      matched: hits.length,
      wouldBlock: rule.effect === "block" ? hits.length : 0,
      wouldRequireReview: rule.effect === "require_review" ? hits.length : 0,
      wouldRequireTwoApprovers: rule.effect === "require_two_approvers" ? hits.length : 0,
      sample: hits.slice(0, 15).map((h) => ({
        at: h.at,
        source: h.source,
        action: h.input.action,
        brainId: h.input.brainId,
        brainType: h.input.brainType,
        actorType: h.input.actorType,
      })),
    });
  });

  // =========================================================================
  // 2. DYNAMIC ENTERPRISE WORKSPACES (/v1/admin/workspaces)
  // =========================================================================

  r.get("/admin/workspaces", async (c) => {
    const deny = requireAdmin(c);
    if (deny) return deny;
    const s = sess(c);
    const nodes = await tenantStub(c.env, s.tenantId).entListOrgNodes();
    return c.json({
      workspaces: nodes.map((n) => ({
        ...n,
        createdAt: new Date(n.createdAt).toISOString(),
        updatedAt: new Date(n.updatedAt).toISOString(),
      })),
    });
  });

  r.post("/admin/workspaces", async (c) => {
    const deny = requireAdmin(c);
    if (deny) return deny;
    const s = sess(c);
    const body = await readObject(c);
    const kind = body.kind;
    if (kind !== "department" && kind !== "circle" && kind !== "account") {
      throw bad("invalid_kind");
    }
    const label = cleanText(text(body.label, 2, 80, "invalid_label"), 80);
    const prefix = kind === "department" ? "d_" : kind === "circle" ? "c_" : "a_";
    const idRaw =
      typeof body.id === "string" && body.id.trim()
        ? body.id.trim().toLowerCase()
        : `${prefix}${slug(label).replace(/-/g, "_").slice(0, 48)}`;
    if (!NODE_ID.test(idRaw) || !idRaw.startsWith(prefix)) throw bad("invalid_id");

    const tenant = tenantStub(c.env, s.tenantId);
    if (s.org?.nodes.has(idRaw) || (await tenant.entGetOrgNode(idRaw))) {
      return c.json(
        { error: "already_exists", reason: `Workspace "${idRaw}" already exists` },
        409,
      );
    }

    const parentId =
      kind === "circle" && typeof body.parentId === "string" && body.parentId.trim()
        ? body.parentId.trim()
        : null;
    if (parentId) {
      const parentNode = s.org?.nodes.get(parentId);
      if (parentNode?.kind !== "department" || parentNode.nda) {
        return c.json(
          { error: "invalid_parent", reason: "Circle parent must be an existing department" },
          400,
        );
      }
    }
    const group: "bl" | "cf" = body.group === "cf" ? "cf" : "bl";
    const restricted = body.restricted === true;
    const nda = kind === "account" && body.nda === true;
    const sector = typeof body.sector === "string" ? cleanText(body.sector, 60) : "";
    const country = typeof body.country === "string" ? cleanText(body.country, 60) : "";
    const aiProcessing: CustomOrgNode["aiProcessing"] =
      body.aiProcessing === "allowed" || body.aiProcessing === "not allowed"
        ? body.aiProcessing
        : "unknown";
    const now = s.ctx.now;

    if (
      !(await audit(c, {
        action: "org.workspace.create",
        nodeId: idRaw,
        scopeId: idRaw,
        revision: 1,
        reason: `kind=${kind} nda=${nda} restricted=${restricted}`,
      }))
    )
      return c.json({ error: "audit_unavailable" }, 503);

    const node: CustomOrgNode = {
      id: idRaw,
      kind,
      label,
      parentId,
      group,
      restricted,
      nda,
      sector,
      country,
      aiProcessing,
      status: "active",
      createdBy: s.principal.id,
      createdAt: now,
      updatedAt: now,
    };
    const saved = await tenant.entSaveOrgNode(node);
    if (!saved.ok) return c.json({ error: "too_many_workspaces" }, 409);

    // Optional: grant creator membership so they immediately see and manage the new workspace.
    if (body.grantCreator !== false) {
      await tenant.addMembership(s.principal.id, { scope_type: kind, scope_id: idRaw });
      if (nda) await tenant.grantNda(s.principal.id, idRaw);
    }

    return c.json(
      {
        ok: true,
        workspace: {
          ...saved.node,
          createdAt: new Date(saved.node.createdAt).toISOString(),
          updatedAt: new Date(saved.node.updatedAt).toISOString(),
        },
      },
      201,
    );
  });

  r.put("/admin/workspaces/:id", async (c) => {
    const deny = requireAdmin(c);
    if (deny) return deny;
    const id = c.req.param("id");
    if (!NODE_ID.test(id)) throw notFound();
    const s = sess(c);
    const tenant = tenantStub(c.env, s.tenantId);
    const existing = await tenant.entGetOrgNode(id);
    if (!existing) throw notFound();

    const body = await readObject(c);
    const next: CustomOrgNode = {
      ...existing,
      label:
        body.label !== undefined
          ? cleanText(text(body.label, 2, 80, "invalid_label"), 80)
          : existing.label,
      restricted: typeof body.restricted === "boolean" ? body.restricted : existing.restricted,
      nda: existing.kind === "account" && typeof body.nda === "boolean" ? body.nda : existing.nda,
      sector: typeof body.sector === "string" ? cleanText(body.sector, 60) : existing.sector,
      country: typeof body.country === "string" ? cleanText(body.country, 60) : existing.country,
      aiProcessing:
        body.aiProcessing === "allowed" ||
        body.aiProcessing === "not allowed" ||
        body.aiProcessing === "unknown"
          ? body.aiProcessing
          : existing.aiProcessing,
      updatedAt: s.ctx.now,
    };

    // Never allow a single admin to silently strip NDA, restricted, or no-AI protections.
    if (existing.nda && !next.nda) {
      return c.json(
        {
          error: "security_floor_downgrade",
          reason: "NDA protection cannot be unilaterally removed from an existing account",
        },
        422,
      );
    }
    if (existing.restricted && !next.restricted) {
      return c.json(
        {
          error: "security_floor_downgrade",
          reason: "Restricted classification cannot be unilaterally removed from a workspace",
        },
        422,
      );
    }
    if (existing.aiProcessing === "not allowed" && next.aiProcessing !== "not allowed") {
      return c.json(
        {
          error: "security_floor_downgrade",
          reason: "AI no-processing prohibition cannot be unilaterally loosened on an account",
        },
        422,
      );
    }

    if (
      !(await audit(c, {
        action: "org.workspace.update",
        nodeId: id,
        scopeId: id,
        revision: null,
      }))
    )
      return c.json({ error: "audit_unavailable" }, 503);

    const saved = await tenant.entSaveOrgNode(next);
    if (!saved.ok) return c.json({ error: "too_many_workspaces" }, 409);
    return c.json({
      ok: true,
      workspace: {
        ...saved.node,
        createdAt: new Date(saved.node.createdAt).toISOString(),
        updatedAt: new Date(saved.node.updatedAt).toISOString(),
      },
    });
  });

  r.delete("/admin/workspaces/:id", async (c) => {
    const deny = requireAdmin(c);
    if (deny) return deny;
    const id = c.req.param("id");
    if (!NODE_ID.test(id)) throw notFound();
    const s = sess(c);
    if (
      !(await audit(c, {
        action: "org.workspace.archive",
        nodeId: id,
        scopeId: id,
        revision: null,
      }))
    )
      return c.json({ error: "audit_unavailable" }, 503);
    const ok = await tenantStub(c.env, s.tenantId).entArchiveOrgNode(id, s.ctx.now);
    if (!ok) throw notFound();
    return c.json({ ok: true });
  });

  // =========================================================================
  // 3. ENTERPRISE TENANT BOOTSTRAP (/v1/admin/bootstrap)
  // =========================================================================

  r.post("/admin/bootstrap", async (c) => {
    const s = sess(c);
    // Fail closed: tenant bootstrap requires a pre-provisioned BOOTSTRAP_TOKEN (or SEED_TOKEN in dev)
    // compared in constant time, preventing unauthenticated/first-comer admin takeover.
    const secret =
      (c.env.BOOTSTRAP_TOKEN ?? "").trim() ||
      (c.env.ENVIRONMENT === "dev" ? (c.env.SEED_TOKEN ?? "").trim() : "");
    if (!secret) {
      return c.json(
        { error: "bootstrap_disabled", reason: "BOOTSTRAP_TOKEN is not configured" },
        503,
      );
    }
    const tenant = tenantStub(c.env, s.tenantId);
    const lim = await tenant.hit(`bootstrap:${s.principal.id}`, s.ctx.now, 5);
    if (lim.limited) {
      c.header("Retry-After", String(lim.retryAfter));
      return c.json({ error: "rate_limited" }, 429);
    }
    const given = c.req.header("X-Bootstrap-Token") ?? "";
    if (!safeEqual(given, secret)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    if (
      !(await audit(c, {
        action: "tenant.bootstrap",
        nodeId: s.tenantId,
        scopeId: null,
        revision: 1,
      }))
    ) {
      return c.json({ error: "audit_unavailable" }, 503);
    }
    const res = await tenant.entBootstrapTenant(
      { tenantId: s.tenantId, seed: DEFAULT_SEED, personalOwners: [s.principal.id] },
      { id: s.principal.id, email: s.principal.email },
      s.ctx.now,
    );
    if (!res.ok) {
      return c.json({ error: "already_initialized", reason: "Tenant is already initialized" }, 409);
    }
    return c.json({ ok: true, tenantId: s.tenantId, adminId: s.principal.id }, 201);
  });

  // =========================================================================
  // 4. OPERATE & PLATFORM HEALTH CONSOLE (/v1/admin/operate)
  // =========================================================================

  r.get("/admin/operate", async (c) => {
    const deny = requireAdmin(c);
    if (deny) return deny;
    const s = sess(c);
    const tenant = tenantStub(c.env, s.tenantId);
    const [ready, sw, conns, rules, workspaces, inboundAgents] = await Promise.all([
      readiness(c.env),
      tenant.switchStatus(s.ctx.now),
      tenant.mcpList(),
      tenant.entListRules(),
      tenant.entListOrgNodes(),
      tenant.agentGrantSummary(),
    ]);
    const visibleForTelemetry = conns.filter((x) => {
      if (x.scope === "personal") return false;
      if (x.targetBrains.some((bid) => s.org?.nodes.get(bid)?.nda)) return false;
      return true;
    });
    const logs = visibleForTelemetry.length
      ? await tenant.mcpLogs(
          visibleForTelemetry.map((x) => x.id),
          30,
        )
      : [];
    const aiGate = gate(c.env, s.switches.ai);
    const latencies = visibleForTelemetry
      .map((x) => x.lastLatencyMs)
      .filter((n): n is number => n !== null);
    const avgLatencyMs = latencies.length
      ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
      : null;

    c.header("Cache-Control", "no-store");
    return c.json({
      environment: c.env.ENVIRONMENT,
      tenantId: s.tenantId,
      readiness: { ...ready, ok: ready.ready },
      switches: sw.switches,
      pendingSwitchReenables: sw.pending,
      twoPersonReenable: c.env.ENVIRONMENT === "prod",
      ai: aiGate.ok
        ? {
            enabled: true,
            model: aiGate.model,
            dailyBudgetTokens: aiGate.dailyBudget,
            userDailyBudgetTokens: aiGate.userDailyBudget,
          }
        : {
            enabled: false,
            reason: aiGate.error,
          },
      mcpExternal: {
        total: visibleForTelemetry.length,
        enabled: visibleForTelemetry.filter((x) => x.enabled).length,
        healthy: visibleForTelemetry.filter((x) => x.enabled && x.lastStatus === "ok").length,
        errored: visibleForTelemetry.filter((x) => x.lastStatus === "error").length,
        avgLatencyMs,
        recentCalls: logs.slice(0, 15).map(({ principalId: _redacted, ...rest }) => ({
          ...rest,
          at: new Date(rest.at).toISOString(),
        })),
      },
      mcpInbound: inboundAgents,
      rules: {
        total: rules.length,
        enforced: rules.filter((ru) => ru.status === "enforced").length,
        monitor: rules.filter((ru) => ru.status === "monitor").length,
        draft: rules.filter((ru) => ru.status === "draft").length,
      },
      customWorkspaces: {
        total: workspaces.length,
        departments: workspaces.filter((w) => w.kind === "department").length,
        circles: workspaces.filter((w) => w.kind === "circle").length,
        accounts: workspaces.filter((w) => w.kind === "account").length,
      },
      generatedAt: new Date(s.ctx.now).toISOString(),
    });
  });

  return r;
}
