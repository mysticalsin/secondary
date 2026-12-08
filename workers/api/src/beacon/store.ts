// Durable Object SQLite persistence for Agent Beacon cross-harness telemetry,
// AI threat detections, and review-gated memory distillation candidates.
// All data stays isolated inside each brain's EU-sovereign Workspace Durable Object,
// scrubbed on ingress via Memory Defense, and covered by GDPR M-02 wipe & pseudonymise.

import {
  type BeaconCandidateKind,
  type BeaconCategory,
  type BeaconFinding,
  type BeaconSeverity,
  type NormalizedBeaconEvent,
  normalizeBeaconEvent,
  scanBeaconEvents,
} from "./threat-rules.ts";

export const BEACON_TABLES = [
  "beacon_sessions",
  "beacon_events",
  "beacon_findings",
  "beacon_candidates",
] as const;

export type BeaconCandidateStatus = "pending" | "approved" | "rejected";

export interface BeaconSessionRecord {
  sessionId: string;
  harness: string;
  title: string;
  repository: string | null;
  branch: string | null;
  authorId: string;
  eventCount: number;
  findingCount: number;
  highestSeverity: BeaconSeverity | null;
  totalTokensIn: number;
  totalTokensOut: number;
  startedAt: string;
  endedAt: string;
  ingestedAt: number;
  seeded: boolean;
}

export interface BeaconCandidateRecord {
  id: string;
  sessionId: string | null;
  harness: string;
  kind: BeaconCandidateKind;
  title: string;
  applicability: string;
  body: string;
  tags: string[];
  evidenceEventIds: string[];
  confidence: number;
  status: BeaconCandidateStatus;
  authorId: string;
  reviewerId: string | null;
  reviewedAt: number | null;
  memoryUnitId: string | null;
  createdAt: number;
  seeded: boolean;
}

export interface BeaconIngestInput {
  sessionId?: string;
  harness?: string;
  title?: string;
  repository?: string | null;
  branch?: string | null;
  authorId: string;
  events: Record<string, unknown>[];
  now: number;
  seeded?: boolean;
}

export interface BeaconIngestResult {
  session: BeaconSessionRecord;
  eventsIngested: number;
  findings: BeaconFinding[];
  redactedTypes: string[];
}

export interface BeaconBrainSummary {
  sessions: BeaconSessionRecord[];
  findings: BeaconFinding[];
  candidates: BeaconCandidateRecord[];
  counts: {
    sessions: number;
    findings: number;
    highOrCritical: number;
    pendingCandidates: number;
    approvedCandidates: number;
  };
}

const SEVERITY_RANK: Record<BeaconSeverity, number> = {
  info: 1,
  low: 2,
  medium: 3,
  high: 4,
  critical: 5,
};

function highestSeverityOf(
  findings: readonly { severity: BeaconSeverity }[],
): BeaconSeverity | null {
  let best: BeaconSeverity | null = null;
  let bestRank = 0;
  for (const f of findings) {
    const r = SEVERITY_RANK[f.severity] ?? 0;
    if (r > bestRank) {
      bestRank = r;
      best = f.severity;
    }
  }
  return best;
}

function parseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export function initBeaconTables(sql: SqlStorage): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS beacon_sessions (
      session_id TEXT PRIMARY KEY,
      harness TEXT NOT NULL,
      title TEXT NOT NULL,
      repository TEXT,
      branch TEXT,
      author_id TEXT NOT NULL,
      event_count INTEGER NOT NULL DEFAULT 0,
      finding_count INTEGER NOT NULL DEFAULT 0,
      highest_severity TEXT,
      total_tokens_in INTEGER NOT NULL DEFAULT 0,
      total_tokens_out INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      ended_at TEXT NOT NULL,
      ingested_at INTEGER NOT NULL,
      seeded INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS beacon_sessions_recent ON beacon_sessions (ingested_at DESC);

    CREATE TABLE IF NOT EXISTS beacon_events (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      timestamp TEXT NOT NULL,
      harness TEXT NOT NULL,
      collection_method TEXT NOT NULL,
      fidelity TEXT NOT NULL,
      action TEXT NOT NULL,
      category TEXT NOT NULL,
      status TEXT NOT NULL,
      prompt_text TEXT,
      command TEXT,
      file_path TEXT,
      tool_name TEXT,
      tool_description TEXT,
      mcp_server TEXT,
      tokens_in INTEGER NOT NULL DEFAULT 0,
      tokens_out INTEGER NOT NULL DEFAULT 0,
      detail TEXT,
      redacted_types TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS beacon_events_session ON beacon_events (session_id, seq);

    CREATE TABLE IF NOT EXISTS beacon_findings (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      rule_id TEXT NOT NULL,
      title TEXT NOT NULL,
      severity TEXT NOT NULL,
      category TEXT NOT NULL,
      owasp_llm TEXT,
      mitre_atlas TEXT,
      reason TEXT NOT NULL,
      harness TEXT NOT NULL,
      event_ids TEXT NOT NULL DEFAULT '[]',
      evidence TEXT NOT NULL,
      detected_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS beacon_findings_session ON beacon_findings (session_id, detected_at DESC);

    CREATE TABLE IF NOT EXISTS beacon_candidates (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      harness TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      applicability TEXT NOT NULL,
      body TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      evidence_event_ids TEXT NOT NULL DEFAULT '[]',
      confidence REAL NOT NULL DEFAULT 0.8,
      status TEXT NOT NULL DEFAULT 'pending',
      author_id TEXT NOT NULL,
      reviewer_id TEXT,
      reviewed_at INTEGER,
      memory_unit_id TEXT,
      created_at INTEGER NOT NULL,
      seeded INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS beacon_candidates_status ON beacon_candidates (status, created_at DESC);
  `);
}

function rowToSession(r: Record<string, SqlStorageValue>): BeaconSessionRecord {
  return {
    sessionId: r.session_id as string,
    harness: r.harness as string,
    title: r.title as string,
    repository: (r.repository as string | null) ?? null,
    branch: (r.branch as string | null) ?? null,
    authorId: r.author_id as string,
    eventCount: Number(r.event_count ?? 0),
    findingCount: Number(r.finding_count ?? 0),
    highestSeverity: (r.highest_severity as BeaconSeverity | null) ?? null,
    totalTokensIn: Number(r.total_tokens_in ?? 0),
    totalTokensOut: Number(r.total_tokens_out ?? 0),
    startedAt: r.started_at as string,
    endedAt: r.ended_at as string,
    ingestedAt: Number(r.ingested_at ?? 0),
    seeded: Number(r.seeded ?? 0) === 1,
  };
}

function rowToEvent(r: Record<string, SqlStorageValue>): NormalizedBeaconEvent {
  return {
    id: r.id as string,
    sessionId: r.session_id as string,
    sequence: Number(r.seq ?? 0),
    timestamp: r.timestamp as string,
    harness: r.harness as string,
    collectionMethod: r.collection_method as NormalizedBeaconEvent["collectionMethod"],
    fidelity: r.fidelity as NormalizedBeaconEvent["fidelity"],
    repository: null,
    branch: null,
    action: r.action as string,
    category: r.category as string,
    status: r.status as NormalizedBeaconEvent["status"],
    promptText: (r.prompt_text as string | null) ?? null,
    command: (r.command as string | null) ?? null,
    filePath: (r.file_path as string | null) ?? null,
    toolName: (r.tool_name as string | null) ?? null,
    toolDescription: (r.tool_description as string | null) ?? null,
    mcpServer: (r.mcp_server as string | null) ?? null,
    tokensIn: Number(r.tokens_in ?? 0),
    tokensOut: Number(r.tokens_out ?? 0),
    detail: (r.detail as string | null) ?? null,
    redactedTypes: parseJsonArray<string>(r.redacted_types),
  };
}

function rowToFinding(r: Record<string, SqlStorageValue>): BeaconFinding {
  return {
    id: r.id as string,
    sessionId: r.session_id as string,
    ruleId: r.rule_id as string,
    title: r.title as string,
    severity: r.severity as BeaconSeverity,
    category: r.category as BeaconCategory,
    ...(r.owasp_llm ? { owaspLlm: r.owasp_llm as string } : {}),
    ...(r.mitre_atlas ? { mitreAtlas: r.mitre_atlas as string } : {}),
    reason: r.reason as string,
    harness: r.harness as string,
    eventIds: parseJsonArray<string>(r.event_ids),
    evidence: r.evidence as string,
    detectedAt: r.detected_at as string,
  };
}

function rowToCandidate(r: Record<string, SqlStorageValue>): BeaconCandidateRecord {
  return {
    id: r.id as string,
    sessionId: (r.session_id as string | null) ?? null,
    harness: r.harness as string,
    kind: r.kind as BeaconCandidateKind,
    title: r.title as string,
    applicability: r.applicability as string,
    body: r.body as string,
    tags: parseJsonArray<string>(r.tags),
    evidenceEventIds: parseJsonArray<string>(r.evidence_event_ids),
    confidence: Number(r.confidence ?? 0.8),
    status: r.status as BeaconCandidateStatus,
    authorId: r.author_id as string,
    reviewerId: (r.reviewer_id as string | null) ?? null,
    reviewedAt:
      r.reviewed_at === null || r.reviewed_at === undefined ? null : Number(r.reviewed_at),
    memoryUnitId: (r.memory_unit_id as string | null) ?? null,
    createdAt: Number(r.created_at ?? 0),
    seeded: Number(r.seeded ?? 0) === 1,
  };
}

function deriveTitle(
  explicitTitle: string | undefined,
  events: readonly NormalizedBeaconEvent[],
  harness: string,
  repo: string | null,
): string {
  if (explicitTitle?.trim()) return explicitTitle.trim().slice(0, 140);
  const prompt = events.find((e) => e.promptText)?.promptText;
  if (prompt) return prompt.replace(/\s+/g, " ").trim().slice(0, 110);
  const firstCmd = events.find((e) => e.command)?.command;
  if (firstCmd) return `${harness}: ${firstCmd.slice(0, 80)}`;
  return repo ? `${harness} session in ${repo}` : `${harness} agent session`;
}

export function beaconIngestEvents(
  sql: SqlStorage,
  storage: DurableObjectStorage,
  input: BeaconIngestInput,
): BeaconIngestResult {
  const nowIso = new Date(input.now).toISOString();
  const fallbackSessionId =
    input.sessionId?.trim().slice(0, 96) ||
    `bses_${input.now.toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
  const rawList = input.events.slice(0, 250);
  const normalized = rawList.map((raw, i) => {
    const merged: Record<string, unknown> = {
      ...(input.harness ? { harness: input.harness } : {}),
      ...(input.repository ? { repository: input.repository } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
      ...raw,
    };
    return normalizeBeaconEvent(merged, i, fallbackSessionId, nowIso);
  });

  const sessionId = normalized[0]?.sessionId ?? fallbackSessionId;
  const harness = (input.harness ?? normalized[0]?.harness ?? "claude-code").toLowerCase();
  const repository = input.repository ?? normalized.find((e) => e.repository)?.repository ?? null;
  const branch = input.branch ?? normalized.find((e) => e.branch)?.branch ?? null;
  const redactedSet = new Set<string>();
  for (const e of normalized) {
    for (const t of e.redactedTypes) redactedSet.add(t);
  }

  let sessionRecord!: BeaconSessionRecord;
  let allFindings: BeaconFinding[] = [];

  storage.transactionSync(() => {
    for (const e of normalized) {
      sql.exec(
        `INSERT INTO beacon_events (
          id, session_id, seq, timestamp, harness, collection_method, fidelity,
          action, category, status, prompt_text, command, file_path, tool_name,
          tool_description, mcp_server, tokens_in, tokens_out, detail, redacted_types
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          seq = excluded.seq,
          timestamp = excluded.timestamp,
          status = excluded.status,
          detail = excluded.detail`,
        e.id,
        sessionId,
        e.sequence,
        e.timestamp,
        e.harness,
        e.collectionMethod,
        e.fidelity,
        e.action,
        e.category,
        e.status,
        e.promptText,
        e.command,
        e.filePath,
        e.toolName,
        e.toolDescription,
        e.mcpServer,
        e.tokensIn,
        e.tokensOut,
        e.detail,
        JSON.stringify(e.redactedTypes),
      );
    }

    // Re-read the full session timeline so multi-step correlation (secret-read-then-egress)
    // works accurately even across incremental push batches.
    const fullEvents = sql
      .exec(
        "SELECT * FROM beacon_events WHERE session_id = ? ORDER BY timestamp ASC, seq ASC",
        sessionId,
      )
      .toArray()
      .map(rowToEvent);

    allFindings = scanBeaconEvents(fullEvents);

    sql.exec("DELETE FROM beacon_findings WHERE session_id = ?", sessionId);
    for (const f of allFindings) {
      const fid = `${sessionId}_${f.id}`.slice(0, 96);
      sql.exec(
        `INSERT OR REPLACE INTO beacon_findings (
          id, session_id, rule_id, title, severity, category, owasp_llm, mitre_atlas,
          reason, harness, event_ids, evidence, detected_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        fid,
        sessionId,
        f.ruleId,
        f.title,
        f.severity,
        f.category,
        f.owaspLlm ?? null,
        f.mitreAtlas ?? null,
        f.reason,
        f.harness,
        JSON.stringify(f.eventIds),
        f.evidence,
        f.detectedAt,
      );
      f.id = fid;
    }

    const totalTokensIn = fullEvents.reduce((acc, e) => acc + e.tokensIn, 0);
    const totalTokensOut = fullEvents.reduce((acc, e) => acc + e.tokensOut, 0);
    const startedAt = fullEvents[0]?.timestamp ?? nowIso;
    const endedAt = fullEvents[fullEvents.length - 1]?.timestamp ?? nowIso;
    const highest = highestSeverityOf(allFindings);
    const title = deriveTitle(input.title, fullEvents, harness, repository);

    sql.exec(
      `INSERT INTO beacon_sessions (
        session_id, harness, title, repository, branch, author_id,
        event_count, finding_count, highest_severity, total_tokens_in, total_tokens_out,
        started_at, ended_at, ingested_at, seeded
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        title = COALESCE(NULLIF(excluded.title, ''), beacon_sessions.title),
        repository = COALESCE(excluded.repository, beacon_sessions.repository),
        branch = COALESCE(excluded.branch, beacon_sessions.branch),
        event_count = excluded.event_count,
        finding_count = excluded.finding_count,
        highest_severity = excluded.highest_severity,
        total_tokens_in = excluded.total_tokens_in,
        total_tokens_out = excluded.total_tokens_out,
        ended_at = excluded.ended_at,
        ingested_at = excluded.ingested_at`,
      sessionId,
      harness,
      title,
      repository,
      branch,
      input.authorId,
      fullEvents.length,
      allFindings.length,
      highest,
      totalTokensIn,
      totalTokensOut,
      startedAt,
      endedAt,
      input.now,
      input.seeded ? 1 : 0,
    );

    const row = sql
      .exec("SELECT * FROM beacon_sessions WHERE session_id = ? LIMIT 1", sessionId)
      .toArray()[0];
    sessionRecord = rowToSession(row as Record<string, SqlStorageValue>);
  });

  return {
    session: sessionRecord,
    eventsIngested: normalized.length,
    findings: allFindings,
    redactedTypes: [...redactedSet],
  };
}

export function beaconListSessions(sql: SqlStorage, limit = 30): BeaconSessionRecord[] {
  const cap = Math.min(Math.max(limit, 1), 100);
  return sql
    .exec("SELECT * FROM beacon_sessions ORDER BY ingested_at DESC LIMIT ?", cap)
    .toArray()
    .map(rowToSession);
}

export function beaconGetSession(
  sql: SqlStorage,
  sessionId: string,
): {
  session: BeaconSessionRecord;
  events: NormalizedBeaconEvent[];
  findings: BeaconFinding[];
  candidates: BeaconCandidateRecord[];
} | null {
  const rows = sql
    .exec("SELECT * FROM beacon_sessions WHERE session_id = ? LIMIT 1", sessionId)
    .toArray();
  if (!rows.length) return null;
  const session = rowToSession(rows[0] as Record<string, SqlStorageValue>);
  const events = sql
    .exec(
      "SELECT * FROM beacon_events WHERE session_id = ? ORDER BY timestamp ASC, seq ASC",
      sessionId,
    )
    .toArray()
    .map(rowToEvent);
  const findings = sql
    .exec("SELECT * FROM beacon_findings WHERE session_id = ? ORDER BY detected_at DESC", sessionId)
    .toArray()
    .map(rowToFinding);
  const candidates = sql
    .exec(
      "SELECT * FROM beacon_candidates WHERE session_id = ? ORDER BY created_at DESC",
      sessionId,
    )
    .toArray()
    .map(rowToCandidate);
  return { session, events, findings, candidates };
}

export function beaconListFindings(sql: SqlStorage, limit = 50): BeaconFinding[] {
  const cap = Math.min(Math.max(limit, 1), 120);
  return sql
    .exec("SELECT * FROM beacon_findings ORDER BY detected_at DESC LIMIT ?", cap)
    .toArray()
    .map(rowToFinding);
}

export function beaconListCandidates(
  sql: SqlStorage,
  status?: BeaconCandidateStatus | "all",
  limit = 40,
): BeaconCandidateRecord[] {
  const cap = Math.min(Math.max(limit, 1), 100);
  if (status && status !== "all") {
    return sql
      .exec(
        "SELECT * FROM beacon_candidates WHERE status = ? ORDER BY created_at DESC LIMIT ?",
        status,
        cap,
      )
      .toArray()
      .map(rowToCandidate);
  }
  return sql
    .exec("SELECT * FROM beacon_candidates ORDER BY created_at DESC LIMIT ?", cap)
    .toArray()
    .map(rowToCandidate);
}

export function beaconGetCandidate(sql: SqlStorage, id: string): BeaconCandidateRecord | null {
  const rows = sql.exec("SELECT * FROM beacon_candidates WHERE id = ? LIMIT 1", id).toArray();
  return rows.length ? rowToCandidate(rows[0] as Record<string, SqlStorageValue>) : null;
}

export function beaconCreateCandidate(
  sql: SqlStorage,
  input: {
    id: string;
    sessionId: string | null;
    harness: string;
    kind: BeaconCandidateKind;
    title: string;
    applicability: string;
    body: string;
    tags: string[];
    evidenceEventIds: string[];
    confidence: number;
    authorId: string;
    now: number;
    seeded?: boolean;
  },
): BeaconCandidateRecord {
  sql.exec(
    `INSERT OR REPLACE INTO beacon_candidates (
      id, session_id, harness, kind, title, applicability, body, tags,
      evidence_event_ids, confidence, status, author_id, reviewer_id,
      reviewed_at, memory_unit_id, created_at, seeded
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL, NULL, NULL, ?, ?)`,
    input.id,
    input.sessionId,
    input.harness.toLowerCase(),
    input.kind,
    input.title.slice(0, 160),
    input.applicability.slice(0, 320),
    input.body.slice(0, 4000),
    JSON.stringify(input.tags.slice(0, 12)),
    JSON.stringify(input.evidenceEventIds.slice(0, 20)),
    Math.min(1, Math.max(0.1, input.confidence)),
    input.authorId,
    input.now,
    input.seeded ? 1 : 0,
  );
  return beaconGetCandidate(sql, input.id) as BeaconCandidateRecord;
}

export function beaconMarkCandidateReviewed(
  sql: SqlStorage,
  id: string,
  status: "approved" | "rejected",
  reviewerId: string,
  memoryUnitId: string | null,
  now: number,
): BeaconCandidateRecord | null {
  const existing = beaconGetCandidate(sql, id);
  if (!existing) return null;
  sql.exec(
    `UPDATE beacon_candidates
     SET status = ?, reviewer_id = ?, reviewed_at = ?, memory_unit_id = ?
     WHERE id = ?`,
    status,
    reviewerId,
    now,
    memoryUnitId,
    id,
  );
  return beaconGetCandidate(sql, id);
}

export function beaconBrainSummary(sql: SqlStorage, limit = 15): BeaconBrainSummary {
  const sessions = beaconListSessions(sql, limit);
  const findings = beaconListFindings(sql, limit * 2);
  const candidates = beaconListCandidates(sql, "all", limit * 2);
  const sessCount = Number(sql.exec("SELECT COUNT(*) AS n FROM beacon_sessions").one().n ?? 0);
  const findCount = Number(sql.exec("SELECT COUNT(*) AS n FROM beacon_findings").one().n ?? 0);
  const highOrCritical = Number(
    sql
      .exec("SELECT COUNT(*) AS n FROM beacon_findings WHERE severity IN ('high', 'critical')")
      .one().n ?? 0,
  );
  const pendingCandidates = Number(
    sql.exec("SELECT COUNT(*) AS n FROM beacon_candidates WHERE status = 'pending'").one().n ?? 0,
  );
  const approvedCandidates = Number(
    sql.exec("SELECT COUNT(*) AS n FROM beacon_candidates WHERE status = 'approved'").one().n ?? 0,
  );
  return {
    sessions,
    findings,
    candidates,
    counts: {
      sessions: sessCount,
      findings: findCount,
      highOrCritical,
      pendingCandidates,
      approvedCandidates,
    },
  };
}

export function beaconPseudonymise(sql: SqlStorage, from: string, to: string): void {
  sql.exec("UPDATE beacon_sessions SET author_id = ? WHERE author_id = ?", to, from);
  sql.exec("UPDATE beacon_candidates SET author_id = ? WHERE author_id = ?", to, from);
  sql.exec("UPDATE beacon_candidates SET reviewer_id = ? WHERE reviewer_id = ?", to, from);
}

export function beaconWipe(sql: SqlStorage): void {
  for (const t of BEACON_TABLES) {
    sql.exec(`DELETE FROM ${t}`);
  }
}
