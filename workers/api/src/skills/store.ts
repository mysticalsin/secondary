// Durable Object SQLite persistence for Department Skill Suggestions, Published Centralized
// Skills (served over MCP & Soul Skills Platform), live provenance hashes, and anonymized
// impact/reuse receipts. Every record lives inside its own department's EU-sovereign
// Workspace Durable Object — making cross-department leakage structurally impossible.

export const SKILL_TABLES = ["brain_skills", "brain_skill_runs"] as const;

export type SkillStatus = "suggested" | "published" | "archived";
export type SkillVisibility = "personal_only" | "department_private" | "company_approved";
export type SkillCategory =
  | "rfp_bid"
  | "engineering"
  | "legal_compliance"
  | "finance_ops"
  | "delivery"
  | "sales"
  | "hr_people"
  | "brand_marketing"
  | "security"
  | "workflow";

export interface SkillEvalCheck {
  id: string;
  rule: string;
  severity: "critical" | "high" | "medium";
  sourceRef: string;
  /** Optional numeric threshold check (e.g. minimum EUR floor or SLA day cap) for live preflight checks. */
  patternHint?: string;
}

export interface SkillRepetitiveSignal {
  useCaseTitle: string;
  occurrences: number;
  weeklyHoursSaved: number;
  pagesCount: number;
  directivesCount: number;
  memoriesCount: number;
  gapsCount: number;
  beaconCount: number;
  sourceApps: string[];
  evidenceSummary: string;
}

export interface SkillProvenance {
  sourceBrainId: string;
  sourceRevisionHash: string;
  wikiPages: { id: string; title: string; revision: number }[];
  directives: { id: string; title: string }[];
  memoryIds: string[];
  beaconIds: string[];
  memoryDefenseClean: boolean;
  ndaExcluded: boolean;
}

export interface SkillSoulPushInfo {
  pushedAt: number;
  targetPlatform: string;
  externalId: string | null;
  versionPushed: string;
  status: "synced_remote" | "synced_local_mcp" | "failed";
  signatureAlg: string;
  receiptId: string;
  lastError?: string | null;
}

export interface SkillDriftInfo {
  drifted: boolean;
  detectedAt: number | null;
  changedPages: { id: string; title: string; fromRev: number; toRev: number }[];
  addedDirectives: { id: string; title: string }[];
  summary: string | null;
}

export interface BrainSkillRecord {
  id: string;
  slug: string;
  name: string;
  summary: string;
  departmentId: string;
  departmentLabel: string;
  category: SkillCategory;
  status: SkillStatus;
  visibility: SkillVisibility;
  version: string;
  impactScore: number;
  repetitiveSignal: SkillRepetitiveSignal;
  rainmakerId: string;
  rainmakerName: string;
  skillMd: string;
  evalChecks: SkillEvalCheck[];
  provenance: SkillProvenance;
  soulPush: SkillSoulPushInfo | null;
  invocations: number;
  distinctPeers: number;
  lastInvokedAt: number | null;
  approvedBy: string | null;
  approvedAt: number | null;
  createdAt: number;
  updatedAt: number;
  seeded: boolean;
}

export interface SkillRunRecord {
  id: string;
  skillId: string;
  skillSlug: string;
  skillName: string;
  channel: "mcp" | "web" | "api" | "soul_platform";
  agentClient: string;
  taskSummary: string;
  evalPassed: boolean;
  outcome: "completed" | "drift_warning" | "guardrail_flagged";
  createdAt: number;
}

const MAX_SKILLS_PER_BRAIN = 60;
const MAX_RUNS_PER_BRAIN = 400;

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function initSkillTables(sql: SqlStorage): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS brain_skills (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      summary TEXT NOT NULL,
      department_id TEXT NOT NULL,
      department_label TEXT NOT NULL,
      category TEXT NOT NULL,
      status TEXT NOT NULL,
      visibility TEXT NOT NULL,
      version TEXT NOT NULL,
      impact_score INTEGER NOT NULL,
      repetitive_signal_json TEXT NOT NULL,
      rainmaker_id TEXT NOT NULL,
      rainmaker_name TEXT NOT NULL,
      skill_md TEXT NOT NULL,
      eval_checks_json TEXT NOT NULL,
      provenance_json TEXT NOT NULL,
      soul_push_json TEXT,
      invocations INTEGER NOT NULL DEFAULT 0,
      distinct_peers_json TEXT NOT NULL DEFAULT '[]',
      last_invoked_at INTEGER,
      approved_by TEXT,
      approved_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      seeded INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS brain_skills_status_idx
      ON brain_skills (status, impact_score DESC, updated_at DESC);

    CREATE TABLE IF NOT EXISTS brain_skill_runs (
      id TEXT PRIMARY KEY,
      skill_id TEXT NOT NULL,
      skill_slug TEXT NOT NULL,
      skill_name TEXT NOT NULL,
      channel TEXT NOT NULL,
      agent_client TEXT NOT NULL,
      task_summary TEXT NOT NULL,
      eval_passed INTEGER NOT NULL,
      outcome TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS brain_skill_runs_time_idx
      ON brain_skill_runs (created_at DESC);
    CREATE INDEX IF NOT EXISTS brain_skill_runs_skill_idx
      ON brain_skill_runs (skill_id, created_at DESC);
  `);
}

function rowToSkill(r: Record<string, SqlStorageValue>): BrainSkillRecord {
  const peers = parseJson<string[]>(r.distinct_peers_json, []);
  return {
    id: r.id as string,
    slug: r.slug as string,
    name: r.name as string,
    summary: r.summary as string,
    departmentId: r.department_id as string,
    departmentLabel: r.department_label as string,
    category: r.category as SkillCategory,
    status: r.status as SkillStatus,
    visibility: r.visibility as SkillVisibility,
    version: r.version as string,
    impactScore: r.impact_score as number,
    repetitiveSignal: parseJson<SkillRepetitiveSignal>(r.repetitive_signal_json, {
      useCaseTitle: "",
      occurrences: 1,
      weeklyHoursSaved: 2,
      pagesCount: 0,
      directivesCount: 0,
      memoriesCount: 0,
      gapsCount: 0,
      beaconCount: 0,
      sourceApps: [],
      evidenceSummary: "",
    }),
    rainmakerId: r.rainmaker_id as string,
    rainmakerName: r.rainmaker_name as string,
    skillMd: r.skill_md as string,
    evalChecks: parseJson<SkillEvalCheck[]>(r.eval_checks_json, []),
    provenance: parseJson<SkillProvenance>(r.provenance_json, {
      sourceBrainId: r.department_id as string,
      sourceRevisionHash: "",
      wikiPages: [],
      directives: [],
      memoryIds: [],
      beaconIds: [],
      memoryDefenseClean: true,
      ndaExcluded: true,
    }),
    soulPush: parseJson<SkillSoulPushInfo | null>(r.soul_push_json, null),
    invocations: (r.invocations as number) ?? 0,
    distinctPeers: peers.length,
    lastInvokedAt: (r.last_invoked_at as number | null) ?? null,
    approvedBy: (r.approved_by as string | null) ?? null,
    approvedAt: (r.approved_at as number | null) ?? null,
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number,
    seeded: Boolean(r.seeded),
  };
}

function rowToRun(r: Record<string, SqlStorageValue>): SkillRunRecord {
  return {
    id: r.id as string,
    skillId: r.skill_id as string,
    skillSlug: r.skill_slug as string,
    skillName: r.skill_name as string,
    channel: r.channel as SkillRunRecord["channel"],
    agentClient: r.agent_client as string,
    taskSummary: r.task_summary as string,
    evalPassed: Boolean(r.eval_passed),
    outcome: r.outcome as SkillRunRecord["outcome"],
    createdAt: r.created_at as number,
  };
}

export function skillCount(sql: SqlStorage): number {
  const row = sql.exec("SELECT COUNT(*) AS n FROM brain_skills").toArray()[0];
  return Number(row?.n ?? 0);
}

export function skillList(sql: SqlStorage, limit = 50): BrainSkillRecord[] {
  return sql
    .exec(
      "SELECT * FROM brain_skills WHERE status != 'archived' ORDER BY CASE status WHEN 'published' THEN 0 WHEN 'suggested' THEN 1 ELSE 2 END, impact_score DESC, updated_at DESC LIMIT ?",
      Math.min(Math.max(limit, 1), MAX_SKILLS_PER_BRAIN),
    )
    .toArray()
    .map(rowToSkill);
}

export function skillGet(sql: SqlStorage, idOrSlug: string): BrainSkillRecord | null {
  const row = sql
    .exec("SELECT * FROM brain_skills WHERE id = ? OR slug = ? LIMIT 1", idOrSlug, idOrSlug)
    .toArray()[0];
  return row ? rowToSkill(row) : null;
}

export function skillUpsert(sql: SqlStorage, rec: BrainSkillRecord): BrainSkillRecord {
  const existing = sql
    .exec(
      "SELECT id, invocations, distinct_peers_json, last_invoked_at FROM brain_skills WHERE slug = ?",
      rec.slug,
    )
    .toArray()[0];

  const existingPeers = existing ? (existing.distinct_peers_json as string) : "[]";
  const invocations = existing
    ? Math.max(rec.invocations, Number(existing.invocations ?? 0))
    : rec.invocations;
  const lastInvokedAt = existing
    ? ((existing.last_invoked_at as number | null) ?? rec.lastInvokedAt)
    : rec.lastInvokedAt;
  const targetId = existing ? (existing.id as string) : rec.id;

  sql.exec(
    `INSERT INTO brain_skills (
      id, slug, name, summary, department_id, department_label, category, status, visibility,
      version, impact_score, repetitive_signal_json, rainmaker_id, rainmaker_name, skill_md,
      eval_checks_json, provenance_json, soul_push_json, invocations, distinct_peers_json,
      last_invoked_at, approved_by, approved_at, created_at, updated_at, seeded
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET
      name = excluded.name,
      summary = excluded.summary,
      category = excluded.category,
      status = excluded.status,
      visibility = excluded.visibility,
      version = excluded.version,
      impact_score = excluded.impact_score,
      repetitive_signal_json = excluded.repetitive_signal_json,
      rainmaker_id = excluded.rainmaker_id,
      rainmaker_name = excluded.rainmaker_name,
      skill_md = excluded.skill_md,
      eval_checks_json = excluded.eval_checks_json,
      provenance_json = excluded.provenance_json,
      soul_push_json = excluded.soul_push_json,
      approved_by = excluded.approved_by,
      approved_at = excluded.approved_at,
      updated_at = excluded.updated_at`,
    targetId,
    rec.slug,
    rec.name,
    rec.summary,
    rec.departmentId,
    rec.departmentLabel,
    rec.category,
    rec.status,
    rec.visibility,
    rec.version,
    rec.impactScore,
    JSON.stringify(rec.repetitiveSignal),
    rec.rainmakerId,
    rec.rainmakerName,
    rec.skillMd,
    JSON.stringify(rec.evalChecks),
    JSON.stringify(rec.provenance),
    rec.soulPush ? JSON.stringify(rec.soulPush) : null,
    invocations,
    existingPeers,
    lastInvokedAt,
    rec.approvedBy,
    rec.approvedAt,
    rec.createdAt,
    rec.updatedAt,
    rec.seeded ? 1 : 0,
  );

  // Enforce cap by archiving oldest suggested entries if over limit
  const total = skillCount(sql);
  if (total > MAX_SKILLS_PER_BRAIN) {
    sql.exec(
      `DELETE FROM brain_skills WHERE id IN (
        SELECT id FROM brain_skills WHERE status = 'archived' ORDER BY updated_at ASC LIMIT ?
      )`,
      total - MAX_SKILLS_PER_BRAIN,
    );
  }
  return skillGet(sql, targetId) as BrainSkillRecord;
}

export function skillPublish(
  sql: SqlStorage,
  idOrSlug: string,
  opts: {
    approverId: string;
    visibility: SkillVisibility;
    version: string;
    skillMd?: string;
    evalChecks?: SkillEvalCheck[];
    provenance?: SkillProvenance;
    soulPush: SkillSoulPushInfo;
    now: number;
  },
): BrainSkillRecord | null {
  const cur = skillGet(sql, idOrSlug);
  if (!cur) return null;
  sql.exec(
    `UPDATE brain_skills
     SET status = 'published',
         visibility = ?,
         version = ?,
         skill_md = ?,
         eval_checks_json = ?,
         provenance_json = ?,
         soul_push_json = ?,
         approved_by = ?,
         approved_at = ?,
         updated_at = ?
     WHERE id = ?`,
    opts.visibility,
    opts.version,
    opts.skillMd ?? cur.skillMd,
    JSON.stringify(opts.evalChecks ?? cur.evalChecks),
    JSON.stringify(opts.provenance ?? cur.provenance),
    JSON.stringify(opts.soulPush),
    opts.approverId,
    opts.now,
    opts.now,
    cur.id,
  );
  return skillGet(sql, cur.id);
}

export function skillArchive(
  sql: SqlStorage,
  idOrSlug: string,
  now: number,
): BrainSkillRecord | null {
  const cur = skillGet(sql, idOrSlug);
  if (!cur) return null;
  sql.exec("UPDATE brain_skills SET status = 'archived', updated_at = ? WHERE id = ?", now, cur.id);
  return { ...cur, status: "archived", updatedAt: now };
}

export function skillRecordRun(
  sql: SqlStorage,
  input: {
    id: string;
    skillId: string;
    channel: SkillRunRecord["channel"];
    agentClient: string;
    taskSummary: string;
    evalPassed: boolean;
    outcome: SkillRunRecord["outcome"];
    peerHash: string;
    now: number;
  },
): { skill: BrainSkillRecord; run: SkillRunRecord } | null {
  const row = sql
    .exec(
      "SELECT * FROM brain_skills WHERE id = ? OR slug = ? LIMIT 1",
      input.skillId,
      input.skillId,
    )
    .toArray()[0];
  if (!row) return null;
  const skill = rowToSkill(row);
  const peers = new Set(parseJson<string[]>(row.distinct_peers_json, []));
  if (input.peerHash) peers.add(input.peerHash);
  const peerArr = [...peers].slice(0, 500);

  sql.exec(
    `UPDATE brain_skills
     SET invocations = invocations + 1,
         distinct_peers_json = ?,
         last_invoked_at = ?,
         updated_at = ?
     WHERE id = ?`,
    JSON.stringify(peerArr),
    input.now,
    input.now,
    skill.id,
  );

  sql.exec(
    `INSERT INTO brain_skill_runs (
      id, skill_id, skill_slug, skill_name, channel, agent_client, task_summary, eval_passed, outcome, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.id,
    skill.id,
    skill.slug,
    skill.name,
    input.channel,
    input.agentClient.slice(0, 80),
    input.taskSummary.slice(0, 220),
    input.evalPassed ? 1 : 0,
    input.outcome,
    input.now,
  );

  // Trim old runs beyond cap
  sql.exec(
    `DELETE FROM brain_skill_runs WHERE id NOT IN (
      SELECT id FROM brain_skill_runs ORDER BY created_at DESC LIMIT ?
    )`,
    MAX_RUNS_PER_BRAIN,
  );

  const updated = skillGet(sql, skill.id) as BrainSkillRecord;
  return {
    skill: updated,
    run: {
      id: input.id,
      skillId: skill.id,
      skillSlug: skill.slug,
      skillName: skill.name,
      channel: input.channel,
      agentClient: input.agentClient.slice(0, 80),
      taskSummary: input.taskSummary.slice(0, 220),
      evalPassed: input.evalPassed,
      outcome: input.outcome,
      createdAt: input.now,
    },
  };
}

export function skillListRuns(
  sql: SqlStorage,
  skillId?: string | null,
  limit = 20,
): SkillRunRecord[] {
  const n = Math.min(Math.max(limit, 1), 100);
  const rows = skillId
    ? sql
        .exec(
          "SELECT * FROM brain_skill_runs WHERE skill_id = ? ORDER BY created_at DESC LIMIT ?",
          skillId,
          n,
        )
        .toArray()
    : sql.exec("SELECT * FROM brain_skill_runs ORDER BY created_at DESC LIMIT ?", n).toArray();
  return rows.map(rowToRun);
}

/** GDPR Art. 17 erasure: keep institutional skills alive while pseudonymising departing employee id. */
export function skillPseudonymise(sql: SqlStorage, fromId: string, toId: string): number {
  let n = 0;
  const r1 = sql.exec(
    "UPDATE brain_skills SET rainmaker_id = ?, rainmaker_name = 'Former Rainmaker (Pseudonymised)' WHERE rainmaker_id = ?",
    toId,
    fromId,
  );
  n += r1.rowsWritten;
  const r2 = sql.exec(
    "UPDATE brain_skills SET approved_by = ? WHERE approved_by = ?",
    toId,
    fromId,
  );
  n += r2.rowsWritten;
  return n;
}

export function skillWipe(sql: SqlStorage): void {
  sql.exec("DELETE FROM brain_skill_runs");
  sql.exec("DELETE FROM brain_skills");
}
