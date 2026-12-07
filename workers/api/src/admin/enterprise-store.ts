// Enterprise tenant tables inside TenantPolicy DO:
// 1. `gov_rules` — Brain governance rules (WHEN / THEN, tighten-only hard floors, simulation).
// 2. `org_nodes` — Dynamic enterprise workspaces (departments, circles, accounts) so real tenants
//    can create, configure and govern their own brains without relying on synthetic seeding.

export const ENTERPRISE_TABLES = ["gov_rules", "org_nodes"] as const;

export const RULE_ACTIONS = [
  "propose_page",
  "propose_change",
  "mcp_ingest",
  "export",
  "promote_to_global",
  "import",
  "share_view",
] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];

export const RULE_EFFECTS = [
  "require_review",
  "require_two_approvers",
  "block",
  "allow_notify",
] as const;
export type RuleEffect = (typeof RULE_EFFECTS)[number];

export const RULE_STATUSES = ["draft", "monitor", "enforced"] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number];

export interface GovRuleWhen {
  actorType?: "any" | "human" | "agent";
  actorRoles?: string[];
  actions: RuleAction[];
  brainTypes?: ("personal" | "team" | "account" | "global")[];
  brainIds?: string[];
  hasFlags?: boolean;
}

export interface GovRule {
  id: string;
  name: string;
  description: string;
  when: GovRuleWhen;
  effect: RuleEffect;
  message: string;
  status: RuleStatus;
  version: number;
  createdBy: string;
  updatedBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface RuleEvalInput {
  actorType: "human" | "agent";
  actorRoles: string[];
  action: RuleAction;
  brainId: string;
  brainType: "personal" | "team" | "account" | "global";
  hasFlags: boolean;
}

export interface RuleEvalResult {
  action: RuleEffect;
  ruleId: string;
  version: number;
  message: string;
}

export interface CustomOrgNode {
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
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

const MAX_RULES = 100;
const MAX_CUSTOM_NODES = 200;

const parseJson = <T>(raw: unknown, fallback: T): T => {
  if (typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const toRule = (r: Record<string, SqlStorageValue>): GovRule => ({
  id: r.id as string,
  name: r.name as string,
  description: r.description as string,
  when: parseJson<GovRuleWhen>(r.when_json, { actions: [] }),
  effect: r.effect as RuleEffect,
  message: r.message as string,
  status: r.status as RuleStatus,
  version: r.version as number,
  createdBy: r.created_by as string,
  updatedBy: r.updated_by as string,
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
});

const toOrgNode = (r: Record<string, SqlStorageValue>): CustomOrgNode => ({
  id: r.id as string,
  kind: r.kind as CustomOrgNode["kind"],
  label: r.label as string,
  parentId: (r.parent_id as string | null) ?? null,
  group: (r.grp as "bl" | "cf") ?? "bl",
  restricted: (r.restricted as number) === 1,
  nda: (r.nda as number) === 1,
  sector: r.sector as string,
  country: r.country as string,
  aiProcessing: r.ai_processing as CustomOrgNode["aiProcessing"],
  status: r.status as CustomOrgNode["status"],
  createdBy: r.created_by as string,
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
});

/** Effect severity order: rules can only tighten, strictest matching enforced rule wins. */
const SEVERITY: Record<RuleEffect, number> = {
  allow_notify: 1,
  require_review: 2,
  require_two_approvers: 3,
  block: 4,
};

/** Hard-floor validator: reject any rule that attempts to loosen a non-negotiable security floor. */
export function validateRuleFloors(rule: Pick<GovRule, "when" | "effect">): string | null {
  if (rule.effect === "allow_notify") {
    const touchesShared =
      !rule.when.brainTypes?.length || rule.when.brainTypes.some((t) => t !== "personal");
    if (rule.when.actions.includes("promote_to_global")) {
      return "Cannot weaken the two-person release floor for Company Global promotions.";
    }
    if (
      touchesShared &&
      (rule.when.actorType === "agent" || rule.when.actorType === "any" || !rule.when.actorType) &&
      (rule.when.actions.includes("propose_page") ||
        rule.when.actions.includes("propose_change") ||
        rule.when.actions.includes("mcp_ingest"))
    ) {
      return "Cannot bypass human review for agent or MCP proposals in shared brains.";
    }
  }
  return null;
}

export function ruleMatches(rule: GovRule, input: RuleEvalInput): boolean {
  const w = rule.when;
  if (!w.actions.includes(input.action)) return false;
  if (w.actorType && w.actorType !== "any" && w.actorType !== input.actorType) return false;
  if (w.actorRoles?.length && !input.actorRoles.some((r) => w.actorRoles?.includes(r)))
    return false;
  if (w.brainTypes?.length && !w.brainTypes.includes(input.brainType)) return false;
  if (w.brainIds?.length && !w.brainIds.includes(input.brainId)) return false;
  if (w.hasFlags === true && !input.hasFlags) return false;
  return true;
}

export class EnterpriseStore {
  private readonly sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.sql = sql;
  }

  init(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS gov_rules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        when_json TEXT NOT NULL,
        effect TEXT NOT NULL,
        message TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft',
        version INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS org_nodes (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('department', 'circle', 'account')),
        label TEXT NOT NULL,
        parent_id TEXT,
        grp TEXT NOT NULL DEFAULT 'bl',
        restricted INTEGER NOT NULL DEFAULT 0,
        nda INTEGER NOT NULL DEFAULT 0,
        sector TEXT NOT NULL DEFAULT '',
        country TEXT NOT NULL DEFAULT '',
        ai_processing TEXT NOT NULL DEFAULT 'unknown',
        status TEXT NOT NULL DEFAULT 'active',
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  // ---- rules ----

  listRules(): GovRule[] {
    return this.sql
      .exec("SELECT * FROM gov_rules ORDER BY updated_at DESC, id")
      .toArray()
      .map(toRule);
  }

  getRule(id: string): GovRule | null {
    const r = this.sql.exec("SELECT * FROM gov_rules WHERE id = ?", id).toArray()[0];
    return r ? toRule(r) : null;
  }

  saveRule(rule: GovRule): { ok: true; rule: GovRule } | { ok: false; code: "too_many" } {
    const existing = this.getRule(rule.id);
    if (!existing) {
      const count = this.sql.exec("SELECT COUNT(*) AS n FROM gov_rules").one().n as number;
      if (count >= MAX_RULES) return { ok: false, code: "too_many" };
    }
    const version = existing ? existing.version + 1 : 1;
    const saved: GovRule = { ...rule, version };
    this.sql.exec(
      `INSERT INTO gov_rules (id, name, description, when_json, effect, message, status, version, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name, description = excluded.description, when_json = excluded.when_json,
         effect = excluded.effect, message = excluded.message, status = excluded.status,
         version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      saved.id,
      saved.name,
      saved.description,
      JSON.stringify(saved.when),
      saved.effect,
      saved.message,
      saved.status,
      saved.version,
      existing?.createdBy ?? saved.createdBy,
      saved.updatedBy,
      existing?.createdAt ?? saved.createdAt,
      saved.updatedAt,
    );
    return { ok: true, rule: saved };
  }

  deleteRule(id: string): boolean {
    return (
      this.sql.exec("DELETE FROM gov_rules WHERE id = ? RETURNING id", id).toArray().length > 0
    );
  }

  evalRule(input: RuleEvalInput): RuleEvalResult | null {
    const rules = this.listRules().filter((r) => r.status === "enforced");
    let winner: GovRule | null = null;
    for (const rule of rules) {
      if (!ruleMatches(rule, input)) continue;
      if (!winner || SEVERITY[rule.effect] > SEVERITY[winner.effect]) winner = rule;
    }
    if (!winner) return null;
    return {
      action: winner.effect,
      ruleId: `${winner.id}@v${winner.version}`,
      version: winner.version,
      message: winner.message,
    };
  }

  // ---- custom org workspaces ----

  listOrgNodes(): CustomOrgNode[] {
    return this.sql
      .exec("SELECT * FROM org_nodes WHERE status = 'active' ORDER BY kind, label")
      .toArray()
      .map(toOrgNode);
  }

  getOrgNode(id: string): CustomOrgNode | null {
    const r = this.sql.exec("SELECT * FROM org_nodes WHERE id = ?", id).toArray()[0];
    return r ? toOrgNode(r) : null;
  }

  saveOrgNode(
    node: CustomOrgNode,
  ): { ok: true; node: CustomOrgNode } | { ok: false; code: "too_many" } {
    const existing = this.getOrgNode(node.id);
    if (!existing) {
      const count = this.sql
        .exec("SELECT COUNT(*) AS n FROM org_nodes WHERE status = 'active'")
        .one().n as number;
      if (count >= MAX_CUSTOM_NODES) return { ok: false, code: "too_many" };
    }
    this.sql.exec(
      `INSERT INTO org_nodes (id, kind, label, parent_id, grp, restricted, nda, sector, country, ai_processing, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         label = excluded.label, parent_id = excluded.parent_id, grp = excluded.grp,
         restricted = excluded.restricted, nda = excluded.nda, sector = excluded.sector,
         country = excluded.country, ai_processing = excluded.ai_processing,
         status = excluded.status, updated_at = excluded.updated_at`,
      node.id,
      node.kind,
      node.label,
      node.parentId,
      node.group,
      node.restricted ? 1 : 0,
      node.nda ? 1 : 0,
      node.sector,
      node.country,
      node.aiProcessing,
      node.status,
      existing?.createdBy ?? node.createdBy,
      existing?.createdAt ?? node.createdAt,
      node.updatedAt,
    );
    return { ok: true, node };
  }

  archiveOrgNode(id: string, now: number): boolean {
    return (
      this.sql
        .exec(
          "UPDATE org_nodes SET status = 'archived', updated_at = ? WHERE id = ? RETURNING id",
          now,
          id,
        )
        .toArray().length > 0
    );
  }
}
