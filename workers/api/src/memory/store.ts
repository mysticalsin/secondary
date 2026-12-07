// Per-brain Durable Object SQLite Memory Store (MemoryBase sits between BrainBase and Workspace).
// Combines Hindsight's biomimetic 4-layer memory network (world, experience, observation,
// mental_model) + Letta/MemGPT directives + Graphiti/Zep bi-temporal validity + 4-way TEMPR
// retrieval (semantic sparse cosine + FTS5 BM25 + entity/semantic/causal link expansion +
// temporal window proximity) + ACT-R reinforcement, with full GDPR erasure & snapshot support.

import { BrainBase } from "../brains/store.ts";
import { matchOfTokens } from "../wiki/text.ts";
import {
  type ArmHit,
  type BoostLevel,
  buildSparseVector,
  type CausalRelation,
  cosineSimilarity,
  DEFAULT_DISPOSITION,
  type Disposition,
  detectCausalRelation,
  detectContradiction,
  epistemicStrength,
  extractEntities,
  extractTemporalWindow,
  type FusedCandidate,
  interleaveFusion,
  type MemoryLinkType,
  type MemoryType,
  normalizeDisposition,
  type RetrievalArm,
  reciprocalRankFusion,
  type SparseVector,
  type TemporalWindow,
  temporalProximityScore,
  tokensCompatible,
  trigramSet,
  trigramSetSimilarity,
} from "./engine.ts";

export const MEMORY_SNAPSHOT_TABLES = [
  "mem_units",
  "mem_fts",
  "mem_entities",
  "mem_unit_entities",
  "mem_links",
] as const;

export const MEMORY_TABLES = [...MEMORY_SNAPSHOT_TABLES, "mem_config"] as const;

export interface MemoryHistoryEntry {
  at: string;
  previousText: string;
  reason: string;
}

export type MemoryMetaValue = string | number | boolean | string[] | null;
export type MemoryMeta = Record<string, MemoryMetaValue>;

export interface MemoryUnitRow {
  id: string;
  bankType: MemoryType;
  text: string;
  context: string;
  occurredStart: string;
  occurredEnd: string | null;
  validAt: string;
  invalidAt: string | null;
  mentionedAt: string;
  recordedAt: string;
  sourceIds: string[];
  gateNodeId: string;
  authorId: string | null;
  tags: string[];
  entities: string[];
  proofCount: number;
  confidence: number;
  recallCount: number;
  lastRecalledAt: number | null;
  history: MemoryHistoryEntry[];
  meta: MemoryMeta;
  status: "active" | "archived" | "superseded";
  supersededBy: string | null;
}

export interface MemoryEntityRow {
  id: string;
  canonicalName: string;
  entityType: string;
  aliases: string[];
  mentionCount: number;
  firstSeenAt: number;
  lastSeenAt: number;
}

export interface MemoryConfigRow {
  disposition: Disposition;
  defenseMode: "redact" | "block";
  hindsightUrl: string | null;
  hindsightBankId: string | null;
  hindsightCredEnc: string | null;
  hindsightHint: string | null;
  updatedAt: number;
}

export interface RetainMemoryInput {
  id?: string;
  bankType: MemoryType;
  text: string;
  context?: string;
  occurredStart?: string;
  occurredEnd?: string | null;
  validAt?: string;
  sourceIds?: string[];
  gateNodeId: string;
  authorId: string | null;
  tags?: string[];
  entities?: { name: string; type?: string }[];
  resolveEntities?: boolean;
  confidence?: number;
  causedByUnitId?: string | null;
  causalRelation?: CausalRelation | null;
  supersedesUnitId?: string | null;
  autoSupersede?: boolean;
  skipDuplicate?: boolean;
  meta?: MemoryMeta;
}

export interface MemoryConflictHint {
  unitId: string;
  text: string;
  reason: string;
  similarity: number;
  superseded: boolean;
}

export interface MemoryCausalNode {
  unit: MemoryUnitRow;
  depth: number;
  relation: string;
}

export interface MemoryCausalEdge {
  fromId: string;
  toId: string;
  linkType: string;
  relation: string;
  weight: number;
}

export interface MemoryCausalChainResult {
  root: MemoryUnitRow | null;
  upstream: MemoryCausalNode[];
  downstream: MemoryCausalNode[];
  edges: MemoryCausalEdge[];
}

export interface MemoryConflictPair {
  id: string;
  newer: MemoryUnitRow;
  older: MemoryUnitRow;
  reason: string;
  similarity: number;
}

export interface MemoryGraphSummary {
  entities: MemoryEntityRow[];
  units: MemoryUnitRow[];
  unitEntities: { unitId: string; entityId: string }[];
  links: MemoryCausalEdge[];
}

export interface RecallMemoryOptions {
  query: string;
  types?: MemoryType[];
  limit?: number;
  asOf?: string | null;
  after?: string | null;
  before?: string | null;
  fusion?: "rrf" | "interleave";
  boosts?: Partial<Record<RetrievalArm, BoostLevel>>;
  bumpRecall?: boolean;
}

export interface RecallMemoryHit {
  unit: MemoryUnitRow;
  rrfScore: number;
  finalScore: number;
  strength: number;
  ranks: Partial<Record<RetrievalArm, number>>;
  armScores: Partial<Record<RetrievalArm, number>>;
  causalLinks: { fromId: string; toId: string; relation: string }[];
}

export interface RecallMemoryResult {
  hits: RecallMemoryHit[];
  temporalWindow: TemporalWindow | null;
  armCounts: { semantic: number; bm25: number; graph: number; temporal: number };
}

export interface ConsolidateResult {
  observationsCreated: number;
  observationsRefined: number;
  mentalModelsRefreshed: number;
  unitsProcessed: number;
}

const MAX_CANDIDATE_SCAN = 400;
const SEMANTIC_LINK_MIN_COSINE = 0.22;
const SEMANTIC_LINK_TOP_K = 5;
const ENTITY_MERGE_TRIGRAM_MIN = 0.48;

function hexId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `${prefix}_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function safeJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToUnit(r: Record<string, SqlStorageValue>): MemoryUnitRow {
  return {
    id: r.id as string,
    bankType: r.bank_type as MemoryType,
    text: r.text as string,
    context: (r.context as string) ?? "",
    occurredStart: r.occurred_start as string,
    occurredEnd: (r.occurred_end as string | null) ?? null,
    validAt: r.valid_at as string,
    invalidAt: (r.invalid_at as string | null) ?? null,
    mentionedAt: r.mentioned_at as string,
    recordedAt: r.recorded_at as string,
    sourceIds: safeJson<string[]>(r.source_ids, []),
    gateNodeId: r.gate_node_id as string,
    authorId: (r.author_id as string | null) ?? null,
    tags: safeJson<string[]>(r.tags, []),
    entities: ((r.entities_text as string) ?? "")
      .split("|")
      .map((x) => x.trim())
      .filter(Boolean),
    proofCount: Number(r.proof_count ?? 1),
    confidence: Number(r.confidence ?? 0.8),
    recallCount: Number(r.recall_count ?? 0),
    lastRecalledAt: r.last_recalled_at === null ? null : Number(r.last_recalled_at),
    history: safeJson<MemoryHistoryEntry[]>(r.history, []),
    meta: safeJson<MemoryMeta>(r.meta, {}),
    status: (r.status as "active" | "archived" | "superseded") ?? "active",
    supersededBy: (r.superseded_by as string | null) ?? null,
  };
}

function queryTokensForFts(query: string): string[] {
  return (
    query
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
    .filter((t) => t.length >= 2 && t.length <= 40)
    .slice(0, 10);
}

export abstract class MemoryBase extends BrainBase {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS mem_units (
          id TEXT PRIMARY KEY,
          bank_type TEXT NOT NULL,
          text TEXT NOT NULL,
          context TEXT NOT NULL DEFAULT '',
          occurred_start TEXT NOT NULL,
          occurred_end TEXT,
          valid_at TEXT NOT NULL,
          invalid_at TEXT,
          mentioned_at TEXT NOT NULL,
          recorded_at TEXT NOT NULL,
          source_ids TEXT NOT NULL DEFAULT '[]',
          gate_node_id TEXT NOT NULL,
          author_id TEXT,
          tags TEXT NOT NULL DEFAULT '[]',
          entities_text TEXT NOT NULL DEFAULT '',
          sparse_vec TEXT NOT NULL DEFAULT '{}',
          proof_count INTEGER NOT NULL DEFAULT 1,
          confidence REAL NOT NULL DEFAULT 0.8,
          recall_count INTEGER NOT NULL DEFAULT 0,
          last_recalled_at INTEGER,
          history TEXT NOT NULL DEFAULT '[]',
          meta TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'active',
          superseded_by TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_mem_units_type_status ON mem_units (bank_type, status, recorded_at DESC);
        CREATE INDEX IF NOT EXISTS idx_mem_units_valid ON mem_units (valid_at, invalid_at);
        CREATE VIRTUAL TABLE IF NOT EXISTS mem_fts USING fts5(text, context, entities_text, id UNINDEXED);
        CREATE TABLE IF NOT EXISTS mem_entities (
          id TEXT PRIMARY KEY,
          canonical_name TEXT NOT NULL,
          entity_type TEXT NOT NULL DEFAULT 'concept',
          aliases TEXT NOT NULL DEFAULT '[]',
          mention_count INTEGER NOT NULL DEFAULT 1,
          first_seen_at INTEGER NOT NULL,
          last_seen_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_mem_entities_name ON mem_entities (canonical_name);
        CREATE TABLE IF NOT EXISTS mem_unit_entities (
          unit_id TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          PRIMARY KEY (unit_id, entity_id)
        );
        CREATE INDEX IF NOT EXISTS idx_mem_ue_entity ON mem_unit_entities (entity_id, unit_id);
        CREATE TABLE IF NOT EXISTS mem_links (
          from_unit_id TEXT NOT NULL,
          to_unit_id TEXT NOT NULL,
          link_type TEXT NOT NULL,
          relation TEXT NOT NULL DEFAULT '',
          weight REAL NOT NULL DEFAULT 1.0,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (from_unit_id, to_unit_id, link_type, relation)
        );
        CREATE INDEX IF NOT EXISTS idx_mem_links_to ON mem_links (to_unit_id, link_type);
        CREATE TABLE IF NOT EXISTS mem_config (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          disposition_json TEXT NOT NULL,
          defense_mode TEXT NOT NULL DEFAULT 'redact',
          hindsight_url TEXT,
          hindsight_bank_id TEXT,
          hindsight_cred_enc TEXT,
          hindsight_hint TEXT,
          updated_at INTEGER NOT NULL
        );
      `);
    });
  }

  // ---- Config (Disposition + Memory Defense + External Hindsight Bridge) ----

  memGetConfig(): MemoryConfigRow {
    const row = this.sql.exec("SELECT * FROM mem_config WHERE id = 1").toArray()[0];
    if (!row) {
      return {
        disposition: { ...DEFAULT_DISPOSITION },
        defenseMode: "redact",
        hindsightUrl: null,
        hindsightBankId: null,
        hindsightCredEnc: null,
        hindsightHint: null,
        updatedAt: 0,
      };
    }
    return {
      disposition: normalizeDisposition(safeJson<Partial<Disposition>>(row.disposition_json, {})),
      defenseMode: row.defense_mode === "block" ? "block" : "redact",
      hindsightUrl: (row.hindsight_url as string | null) ?? null,
      hindsightBankId: (row.hindsight_bank_id as string | null) ?? null,
      hindsightCredEnc: (row.hindsight_cred_enc as string | null) ?? null,
      hindsightHint: (row.hindsight_hint as string | null) ?? null,
      updatedAt: Number(row.updated_at ?? 0),
    };
  }

  memSetConfig(
    patch: {
      disposition?: Partial<Disposition>;
      defenseMode?: "redact" | "block";
      hindsightUrl?: string | null;
      hindsightBankId?: string | null;
      hindsightCredEnc?: string | null;
      hindsightHint?: string | null;
    },
    now: number,
  ): MemoryConfigRow {
    const cur = this.memGetConfig();
    const next: MemoryConfigRow = {
      disposition: patch.disposition
        ? normalizeDisposition({ ...cur.disposition, ...patch.disposition })
        : cur.disposition,
      defenseMode: patch.defenseMode ?? cur.defenseMode,
      hindsightUrl: patch.hindsightUrl !== undefined ? patch.hindsightUrl : cur.hindsightUrl,
      hindsightBankId:
        patch.hindsightBankId !== undefined ? patch.hindsightBankId : cur.hindsightBankId,
      hindsightCredEnc:
        patch.hindsightCredEnc !== undefined ? patch.hindsightCredEnc : cur.hindsightCredEnc,
      hindsightHint: patch.hindsightHint !== undefined ? patch.hindsightHint : cur.hindsightHint,
      updatedAt: now,
    };
    this.sql.exec(
      `INSERT INTO mem_config (id, disposition_json, defense_mode, hindsight_url, hindsight_bank_id, hindsight_cred_enc, hindsight_hint, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         disposition_json = excluded.disposition_json,
         defense_mode = excluded.defense_mode,
         hindsight_url = excluded.hindsight_url,
         hindsight_bank_id = excluded.hindsight_bank_id,
         hindsight_cred_enc = excluded.hindsight_cred_enc,
         hindsight_hint = excluded.hindsight_hint,
         updated_at = excluded.updated_at`,
      JSON.stringify(next.disposition),
      next.defenseMode,
      next.hindsightUrl,
      next.hindsightBankId,
      next.hindsightCredEnc,
      next.hindsightHint,
      now,
    );
    return next;
  }

  // ---- Entity Resolution (Hindsight pg_trgm + token/number compatibility) ----

  private resolveOrCreateEntity(
    rawName: string,
    entityType: string,
    resolve: boolean,
    now: number,
  ): { id: string; canonicalName: string } {
    const clean = rawName.trim().replace(/\s+/g, " ");
    const lower = clean.toLowerCase();
    const existing = this.sql
      .exec("SELECT id, canonical_name, aliases, mention_count FROM mem_entities LIMIT 500")
      .toArray();

    // Exact match on canonical name or alias first
    for (const r of existing) {
      const cname = r.canonical_name as string;
      const aliases = safeJson<string[]>(r.aliases, []);
      if (cname.toLowerCase() === lower || aliases.some((a) => a.toLowerCase() === lower)) {
        this.sql.exec(
          "UPDATE mem_entities SET mention_count = mention_count + 1, last_seen_at = ? WHERE id = ?",
          now,
          r.id as string,
        );
        return { id: r.id as string, canonicalName: cname };
      }
    }

    // Fuzzy pg_trgm + number-preserving token compatibility resolution (Hindsight entity_resolver)
    if (resolve) {
      const targetTrgm = trigramSet(clean);
      let best: { id: string; canonicalName: string; aliases: string[]; sim: number } | null = null;
      for (const r of existing) {
        const cname = r.canonical_name as string;
        if (!tokensCompatible(clean, cname)) continue;
        const sim = trigramSetSimilarity(targetTrgm, trigramSet(cname));
        if (sim >= ENTITY_MERGE_TRIGRAM_MIN && (!best || sim > best.sim)) {
          best = {
            id: r.id as string,
            canonicalName: cname,
            aliases: safeJson<string[]>(r.aliases, []),
            sim,
          };
        }
      }
      if (best) {
        const nextAliases = best.aliases.includes(clean)
          ? best.aliases
          : [...best.aliases.slice(0, 15), clean];
        this.sql.exec(
          "UPDATE mem_entities SET aliases = ?, mention_count = mention_count + 1, last_seen_at = ? WHERE id = ?",
          JSON.stringify(nextAliases),
          now,
          best.id,
        );
        return { id: best.id, canonicalName: best.canonicalName };
      }
    }

    const id = hexId("ent");
    this.sql.exec(
      `INSERT INTO mem_entities (id, canonical_name, entity_type, aliases, mention_count, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, '[]', 1, ?, ?)`,
      id,
      clean,
      entityType,
      now,
      now,
    );
    return { id, canonicalName: clean };
  }

  private upsertLink(
    fromId: string,
    toId: string,
    linkType: MemoryLinkType,
    relation: string,
    weight: number,
    now: number,
  ): void {
    if (fromId === toId) return;
    this.sql.exec(
      `INSERT INTO mem_links (from_unit_id, to_unit_id, link_type, relation, weight, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(from_unit_id, to_unit_id, link_type, relation) DO UPDATE SET
         weight = MAX(weight, excluded.weight)`,
      fromId,
      toId,
      linkType,
      relation,
      Math.round(weight * 1000) / 1000,
      now,
    );
  }

  // ---- Retain ----

  memRetain(
    input: RetainMemoryInput,
    now: number,
  ): {
    unit: MemoryUnitRow;
    entities: string[];
    linksCreated: number;
    conflicts: MemoryConflictHint[];
    supersededIds: string[];
    deduplicated: boolean;
  } {
    const id = input.id && /^mem_[a-z0-9_-]{4,48}$/.test(input.id) ? input.id : hexId("mem");
    const nowIso = new Date(now).toISOString();
    const occurredStart = input.occurredStart ?? nowIso;
    const occurredEnd = input.occurredEnd ?? null;
    const validAt = input.validAt ?? occurredStart;
    const context = (input.context ?? "").trim().slice(0, 400);
    const text = input.text.trim().slice(0, 4_000);
    const extracted = extractEntities(`${text}\n${context}`, input.entities ?? []);
    const resolveEntities = input.resolveEntities !== false;
    const sparse = buildSparseVector(`${text}\n${context}`);
    let linksCreated = 0;
    const canonicalNames: string[] = [];
    const conflicts: MemoryConflictHint[] = [];
    const supersededIds: string[] = [];

    // Optional near-duplicate skip (for automatic learning hooks from page/MCP publish)
    if (input.skipDuplicate) {
      const recent = this.sql
        .exec(
          `SELECT * FROM mem_units WHERE status = 'active' AND bank_type = ?
           ORDER BY recorded_at DESC LIMIT 80`,
          input.bankType,
        )
        .toArray();
      for (const r of recent) {
        const sim = cosineSimilarity(sparse, safeJson<SparseVector>(r.sparse_vec, {}));
        if (sim >= 0.88) {
          const dup = rowToUnit(r);
          return {
            unit: dup,
            entities: dup.entities,
            linksCreated: 0,
            conflicts: [],
            supersededIds: [],
            deduplicated: true,
          };
        }
      }
    }

    this.ctx.storage.transactionSync(() => {
      const entityIds: string[] = [];
      for (const e of extracted) {
        const res = this.resolveOrCreateEntity(e.name, e.type, resolveEntities, now);
        entityIds.push(res.id);
        if (!canonicalNames.includes(res.canonicalName)) canonicalNames.push(res.canonicalName);
      }

      const entitiesText = canonicalNames.join(" | ");
      this.sql.exec(
        `INSERT INTO mem_units (
          id, bank_type, text, context, occurred_start, occurred_end, valid_at, invalid_at,
          mentioned_at, recorded_at, source_ids, gate_node_id, author_id, tags, entities_text,
          sparse_vec, proof_count, confidence, recall_count, last_recalled_at, history, meta,
          status, superseded_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 0, NULL, '[]', ?, 'active', NULL)`,
        id,
        input.bankType,
        text,
        context,
        occurredStart,
        occurredEnd,
        validAt,
        nowIso,
        nowIso,
        JSON.stringify(input.sourceIds ?? []),
        input.gateNodeId,
        input.authorId,
        JSON.stringify(input.tags ?? []),
        entitiesText,
        JSON.stringify(sparse),
        Math.max(0.1, Math.min(1, input.confidence ?? 0.85)),
        JSON.stringify(input.meta ?? {}),
      );

      this.sql.exec(
        "INSERT INTO mem_fts (text, context, entities_text, id) VALUES (?, ?, ?, ?)",
        text,
        context,
        entitiesText,
        id,
      );

      for (const eid of entityIds) {
        this.sql.exec(
          "INSERT OR IGNORE INTO mem_unit_entities (unit_id, entity_id) VALUES (?, ?)",
          id,
          eid,
        );
      }

      // 1. Semantic kNN links (top-K existing active units >= threshold)
      const existing = this.sql
        .exec(
          `SELECT id, bank_type, sparse_vec, text FROM mem_units
           WHERE id != ? AND status = 'active'
           ORDER BY recorded_at DESC LIMIT ?`,
          id,
          MAX_CANDIDATE_SCAN,
        )
        .toArray();
      const sims: { otherId: string; bankType: string; text: string; sim: number }[] = [];
      for (const r of existing) {
        const otherVec = safeJson<SparseVector>(r.sparse_vec, {});
        const sim = cosineSimilarity(sparse, otherVec);
        if (sim >= SEMANTIC_LINK_MIN_COSINE) {
          sims.push({
            otherId: r.id as string,
            bankType: r.bank_type as string,
            text: r.text as string,
            sim,
          });
        }
      }
      sims.sort((a, b) => b.sim - a.sim);
      for (const s of sims.slice(0, SEMANTIC_LINK_TOP_K)) {
        this.upsertLink(id, s.otherId, "semantic", "similar", s.sim, now);
        linksCreated++;
      }

      // 2. Causal links (explicit causedByUnitId OR detected causal phrase linked to strongest semantic/entity match)
      const detectedCausal = input.causalRelation ?? detectCausalRelation(text);
      if (input.causedByUnitId) {
        const rel = detectedCausal ?? "caused_by";
        this.upsertLink(id, input.causedByUnitId, "causal", rel, 1.0, now);
        linksCreated++;
      } else if (detectedCausal && sims[0] && sims[0].sim >= 0.28) {
        this.upsertLink(
          id,
          sims[0].otherId,
          "causal",
          detectedCausal,
          Math.min(1, sims[0].sim + 0.35),
          now,
        );
        linksCreated++;
      }

      // 3. Explicit bi-temporal supersession (marks old unit invalid_at = validAt, preserves full history)
      if (input.supersedesUnitId) {
        this.sql.exec(
          `UPDATE mem_units SET status = 'superseded', invalid_at = ?, superseded_by = ?
           WHERE id = ? AND status = 'active'`,
          validAt,
          id,
          input.supersedesUnitId,
        );
        this.upsertLink(id, input.supersedesUnitId, "supersedes", "supersedes", 1.0, now);
        supersededIds.push(input.supersedesUnitId);
        linksCreated++;
      }

      // 4. Contradiction & belief-revision detection across active world/experience memories
      if (input.bankType === "world" || input.bankType === "experience") {
        for (const s of sims.slice(0, 8)) {
          if (s.otherId === input.supersedesUnitId) continue;
          if (s.bankType !== "world" && s.bankType !== "experience") continue;
          const check = detectContradiction(text, s.text, s.sim);
          if (!check.conflict) continue;
          let autoSuperseded = false;
          if (input.autoSupersede && conflicts.length === 0) {
            this.sql.exec(
              `UPDATE mem_units SET status = 'superseded', invalid_at = ?, superseded_by = ?
               WHERE id = ? AND status = 'active'`,
              validAt,
              id,
              s.otherId,
            );
            this.upsertLink(id, s.otherId, "supersedes", "supersedes", 1.0, now);
            supersededIds.push(s.otherId);
            linksCreated++;
            autoSuperseded = true;
          }
          conflicts.push({
            unitId: s.otherId,
            text: s.text.slice(0, 260),
            reason: check.reason,
            similarity: Math.round(s.sim * 1000) / 1000,
            superseded: autoSuperseded,
          });
          if (conflicts.length >= 3) break;
        }
      }
    });

    const saved = this.sql.exec("SELECT * FROM mem_units WHERE id = ?", id).one();
    return {
      unit: rowToUnit(saved),
      entities: canonicalNames,
      linksCreated,
      conflicts,
      supersededIds,
      deduplicated: false,
    };
  }

  // ---- 4-Way TEMPR Recall (Semantic + BM25 + Entity/Semantic/Causal Graph + Temporal) ----

  memRecall(opts: RecallMemoryOptions, now: number): RecallMemoryResult {
    const limit = Math.max(1, Math.min(60, opts.limit ?? 12));
    const types = opts.types?.length ? opts.types : null;
    const asOf = opts.asOf ?? null;
    const qVec = buildSparseVector(opts.query);
    const detectedWindow = extractTemporalWindow(opts.query, now);
    const temporalWindow: TemporalWindow | null =
      opts.after || opts.before
        ? {
            start: opts.after ?? new Date(0).toISOString(),
            end: opts.before ?? new Date(now + 365 * 86_400_000).toISOString(),
            label: "explicit range",
          }
        : detectedWindow;

    // Load eligible units respecting bi-temporal point-in-time `asOf` (Graphiti/Zep)
    const where: string[] = [];
    const args: SqlStorageValue[] = [];
    if (asOf) {
      where.push("valid_at <= ? AND (invalid_at IS NULL OR invalid_at > ?)");
      args.push(asOf, asOf);
    } else {
      where.push("status = 'active'");
    }
    if (types) {
      where.push(`bank_type IN (${types.map(() => "?").join(",")})`);
      args.push(...types);
    }

    const rows = this.sql
      .exec(
        `SELECT * FROM mem_units WHERE ${where.join(" AND ")} ORDER BY recorded_at DESC LIMIT ?`,
        ...args,
        MAX_CANDIDATE_SCAN,
      )
      .toArray();
    const byId = new Map<string, { unit: MemoryUnitRow; vec: SparseVector }>();
    for (const r of rows) {
      const unit = rowToUnit(r);
      byId.set(unit.id, { unit, vec: safeJson<SparseVector>(r.sparse_vec, {}) });
    }
    if (!byId.size) {
      return {
        hits: [],
        temporalWindow,
        armCounts: { semantic: 0, bm25: 0, graph: 0, temporal: 0 },
      };
    }

    // ARM 1: Semantic (sparse char-trigram + word cosine similarity)
    const semanticHits: ArmHit[] = [];
    for (const [id, { vec }] of byId) {
      const sim = cosineSimilarity(qVec, vec);
      if (sim >= 0.08) semanticHits.push({ id, arm: "semantic", score: sim });
    }
    semanticHits.sort((a, b) => b.score - a.score);
    const topSemantic = semanticHits.slice(0, 40);

    // ARM 2: BM25 Keyword (SQLite FTS5)
    const bm25Hits: ArmHit[] = [];
    const tokens = queryTokensForFts(opts.query);
    if (tokens.length) {
      const match = matchOfTokens(tokens);
      if (match) {
        try {
          const ftsRows = this.sql
            .exec(
              "SELECT id, bm25(mem_fts) AS rank FROM mem_fts WHERE mem_fts MATCH ? ORDER BY rank LIMIT 40",
              match,
            )
            .toArray();
          for (const r of ftsRows) {
            const id = r.id as string;
            if (!byId.has(id)) continue;
            // FTS5 bm25() is negative (lower = better); convert to positive magnitude
            bm25Hits.push({ id, arm: "bm25", score: Math.max(0.01, -Number(r.rank ?? -1)) });
          }
        } catch {
          // Ignore malformed FTS syntax; semantic/graph/temporal arms still serve
        }
      }
    }

    // ARM 3: Multi-Signal Graph Link Expansion (Hindsight link_expansion.py: entity + semantic kNN + causal +1.0 + supports)
    const seedIds = [
      ...new Set([...topSemantic.slice(0, 10), ...bm25Hits.slice(0, 10)].map((h) => h.id)),
    ];
    const graphScores = new Map<string, number>();
    const causalEdgesByUnit = new Map<
      string,
      { fromId: string; toId: string; relation: string }[]
    >();

    if (seedIds.length) {
      const ph = seedIds.map(() => "?").join(",");
      // 3a. Shared entity expansion via mem_unit_entities
      const entNeighbors = this.sql
        .exec(
          `SELECT ue2.unit_id AS target_id, COUNT(DISTINCT ue1.entity_id) AS shared
           FROM mem_unit_entities ue1
           JOIN mem_unit_entities ue2 ON ue1.entity_id = ue2.entity_id
           WHERE ue1.unit_id IN (${ph}) AND ue2.unit_id NOT IN (${ph})
           GROUP BY ue2.unit_id
           ORDER BY shared DESC LIMIT 40`,
          ...seedIds,
          ...seedIds,
        )
        .toArray();
      for (const r of entNeighbors) {
        const tid = r.target_id as string;
        if (!byId.has(tid)) continue;
        graphScores.set(tid, (graphScores.get(tid) ?? 0) + Number(r.shared ?? 1) * 0.65);
      }

      // 3b. Direct mem_links expansion (semantic, causal boosted +1.0, supports, supersedes) in both directions
      const linkRows = this.sql
        .exec(
          `SELECT from_unit_id, to_unit_id, link_type, relation, weight
           FROM mem_links
           WHERE from_unit_id IN (${ph}) OR to_unit_id IN (${ph})
           LIMIT 120`,
          ...seedIds,
          ...seedIds,
        )
        .toArray();
      const seedSet = new Set(seedIds);
      for (const r of linkRows) {
        const fromId = r.from_unit_id as string;
        const toId = r.to_unit_id as string;
        const lt = r.link_type as MemoryLinkType;
        const rel = (r.relation as string) ?? "";
        const weight = Number(r.weight ?? 1);
        const neighbor = seedSet.has(fromId) ? toId : fromId;
        if (lt === "causal") {
          for (const uid of [fromId, toId]) {
            const arr = causalEdgesByUnit.get(uid) ?? [];
            arr.push({ fromId, toId, relation: rel || "caused_by" });
            causalEdgesByUnit.set(uid, arr);
          }
        }
        if (!byId.has(neighbor)) continue;
        // Causal links boosted by +1.0 (Hindsight link_expansion.py highest-quality signal!)
        const bonus = lt === "causal" ? weight + 1.0 : lt === "supports" ? weight + 0.5 : weight;
        graphScores.set(neighbor, (graphScores.get(neighbor) ?? 0) + bonus);
      }
    }
    const graphHits: ArmHit[] = [...graphScores.entries()]
      .map(([id, score]) => ({ id, arm: "graph" as const, score }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 40);

    // ARM 4: Temporal proximity arm
    const temporalHits: ArmHit[] = [];
    if (temporalWindow) {
      for (const [id, { unit }] of byId) {
        const score = temporalProximityScore(unit.occurredStart, unit.occurredEnd, temporalWindow);
        if (score > 0.05) temporalHits.push({ id, arm: "temporal", score });
      }
      temporalHits.sort((a, b) => b.score - a.score);
    }
    const topTemporal = temporalHits.slice(0, 40);

    // Fuse all 4 arms with RRF (+ Hindsight rank-space boosts) or Interleave Fusion
    const arms: ArmHit[][] = [topSemantic, bm25Hits, graphHits, topTemporal].filter(
      (a) => a.length > 0,
    );
    const fused: FusedCandidate[] =
      opts.fusion === "interleave"
        ? interleaveFusion(arms)
        : reciprocalRankFusion(arms, {
            k: 60,
            ...(opts.boosts ? { boosts: opts.boosts } : {}),
          });

    // Apply ACT-R epistemic strength + flat stage-2 temporal bump when temporal arm matched
    const hits: RecallMemoryHit[] = [];
    for (const f of fused) {
      const rec = byId.get(f.id);
      if (!rec) continue;
      const recordedMs = Date.parse(rec.unit.recordedAt) || now;
      const strength = epistemicStrength({
        proofCount: rec.unit.proofCount,
        confidence: rec.unit.confidence,
        recallCount: rec.unit.recallCount,
        recordedAtMs: recordedMs,
        nowMs: now,
      });
      const temporalBonus =
        opts.boosts?.temporal && f.ranks.temporal !== undefined
          ? opts.boosts.temporal === "high"
            ? 0.015
            : opts.boosts.temporal === "medium"
              ? 0.008
              : 0.003
          : 0;
      const finalScore =
        Math.round((f.boostedScore * (0.75 + 0.25 * strength) + temporalBonus) * 100_000) / 100_000;
      hits.push({
        unit: rec.unit,
        rrfScore: Math.round(f.rrfScore * 100_000) / 100_000,
        finalScore,
        strength,
        ranks: f.ranks,
        armScores: f.armScores,
        causalLinks: (causalEdgesByUnit.get(f.id) ?? []).slice(0, 6),
      });
    }
    hits.sort((a, b) => b.finalScore - a.finalScore);
    const out = hits.slice(0, limit);

    // ACT-R recall reinforcement (update recall_count & last_recalled_at on recalled units)
    if (opts.bumpRecall !== false && out.length) {
      this.ctx.storage.transactionSync(() => {
        for (const h of out) {
          this.sql.exec(
            "UPDATE mem_units SET recall_count = recall_count + 1, last_recalled_at = ? WHERE id = ?",
            now,
            h.unit.id,
          );
        }
      });
    }

    return {
      hits: out,
      temporalWindow,
      armCounts: {
        semantic: topSemantic.length,
        bm25: bm25Hits.length,
        graph: graphHits.length,
        temporal: topTemporal.length,
      },
    };
  }

  // ---- Consolidation (Observations with Proof Counts & History + Mental Model Refresh) ----

  memConsolidate(now: number): ConsolidateResult {
    const nowIso = new Date(now).toISOString();
    const rawRows = this.sql
      .exec(
        `SELECT * FROM mem_units
         WHERE bank_type IN ('world', 'experience') AND status = 'active'
         ORDER BY occurred_start ASC LIMIT 250`,
      )
      .toArray();
    const units = rawRows.map((r) => ({
      unit: rowToUnit(r),
      vec: safeJson<SparseVector>(r.sparse_vec, {}),
    }));

    let observationsCreated = 0;
    let observationsRefined = 0;
    let mentalModelsRefreshed = 0;

    // Group raw units by canonical primary entity (or fallback to topic cluster)
    const clusters = new Map<string, { entity: string; items: typeof units }>();
    for (const item of units) {
      const primary = item.unit.entities[0] ?? item.unit.context.split(/\s+/)[0] ?? "General";
      const key = primary.toLowerCase();
      const bucket = clusters.get(key) ?? { entity: primary, items: [] };
      bucket.items.push(item);
      clusters.set(key, bucket);
    }

    this.ctx.storage.transactionSync(() => {
      for (const [, cluster] of clusters) {
        if (!cluster.items.length) continue;
        // Find existing observation for this entity using Hindsight interleave-style dedup
        const existingObs = this.sql
          .exec(
            `SELECT * FROM mem_units
             WHERE bank_type = 'observation' AND status = 'active' AND LOWER(entities_text) LIKE ?
             ORDER BY recorded_at DESC LIMIT 5`,
            `%${cluster.entity.toLowerCase()}%`,
          )
          .toArray();

        const newest = cluster.items[cluster.items.length - 1];
        const oldest = cluster.items[0];
        if (!newest || !oldest) continue;
        const allSources = [...new Set(cluster.items.flatMap((x) => x.unit.sourceIds))].slice(
          0,
          40,
        );
        const earliestStart = oldest.unit.occurredStart;
        const latestEnd = newest.unit.occurredEnd ?? newest.unit.occurredStart;
        const gateNode = newest.unit.gateNodeId;
        const summaryLines = cluster.items
          .slice(-4)
          .map((x) => x.unit.text.replace(/\s+/g, " ").trim())
          .filter((v, i, a) => a.indexOf(v) === i);
        const synthesized =
          summaryLines.length === 1
            ? `${cluster.entity}: ${summaryLines[0]}`
            : `${cluster.entity} (${cluster.items.length} corroborated signals): ${summaryLines.join(" | ")}`;
        const clipped = synthesized.slice(0, 1_500);
        const sparse = buildSparseVector(clipped);

        const matchRow = existingObs[0];
        if (matchRow) {
          const prev = rowToUnit(matchRow);
          const mergedSources = [...new Set([...prev.sourceIds, ...allSources])].slice(0, 50);
          const nextHistory: MemoryHistoryEntry[] =
            prev.text !== clipped
              ? [
                  ...prev.history.slice(-9),
                  { at: nowIso, previousText: prev.text, reason: "refined_by_consolidation" },
                ]
              : prev.history;
          const nextProof = Math.max(prev.proofCount, cluster.items.length);
          const nextConf = Math.min(0.98, 0.72 + Math.min(0.25, Math.log2(nextProof + 1) * 0.08));
          const mergedStart =
            earliestStart.localeCompare(prev.occurredStart) < 0
              ? earliestStart
              : prev.occurredStart;
          this.sql.exec(
            `UPDATE mem_units SET
              text = ?, occurred_start = ?, occurred_end = ?, mentioned_at = ?,
              source_ids = ?, sparse_vec = ?, proof_count = ?, confidence = ?, history = ?
             WHERE id = ?`,
            clipped,
            mergedStart,
            latestEnd,
            nowIso,
            JSON.stringify(mergedSources),
            JSON.stringify(sparse),
            nextProof,
            nextConf,
            JSON.stringify(nextHistory),
            prev.id,
          );
          this.sql.exec("DELETE FROM mem_fts WHERE id = ?", prev.id);
          this.sql.exec(
            "INSERT INTO mem_fts (text, context, entities_text, id) VALUES (?, ?, ?, ?)",
            clipped,
            prev.context,
            cluster.entity,
            prev.id,
          );
          for (const src of cluster.items) {
            this.upsertLink(src.unit.id, prev.id, "supports", "supports", 1.0, now);
          }
          observationsRefined++;
        } else {
          const obsId = hexId("obs");
          const proof = cluster.items.length;
          const conf = Math.min(0.95, 0.7 + Math.min(0.22, Math.log2(proof + 1) * 0.08));
          this.sql.exec(
            `INSERT INTO mem_units (
              id, bank_type, text, context, occurred_start, occurred_end, valid_at, invalid_at,
              mentioned_at, recorded_at, source_ids, gate_node_id, author_id, tags, entities_text,
              sparse_vec, proof_count, confidence, recall_count, last_recalled_at, history, meta,
              status, superseded_by
            ) VALUES (?, 'observation', ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, '["consolidated"]', ?, ?, ?, ?, 0, NULL, '[]', '{}', 'active', NULL)`,
            obsId,
            clipped,
            `Consolidated observation for ${cluster.entity}`,
            earliestStart,
            latestEnd,
            earliestStart,
            nowIso,
            nowIso,
            JSON.stringify(allSources),
            gateNode,
            cluster.entity,
            JSON.stringify(sparse),
            proof,
            conf,
          );
          this.sql.exec(
            "INSERT INTO mem_fts (text, context, entities_text, id) VALUES (?, ?, ?, ?)",
            clipped,
            `Consolidated observation for ${cluster.entity}`,
            cluster.entity,
            obsId,
          );
          for (const src of cluster.items) {
            this.upsertLink(src.unit.id, obsId, "supports", "supports", 1.0, now);
          }
          observationsCreated++;
        }
      }

      // Auto-refresh standing Mental Models (living pre-computed answers!)
      const models = this.sql
        .exec(
          "SELECT * FROM mem_units WHERE bank_type = 'mental_model' AND status = 'active' LIMIT 30",
        )
        .toArray()
        .map(rowToUnit);
      for (const model of models) {
        const question = String(model.meta.question ?? model.context ?? model.text);
        const recalled = this.memRecall(
          {
            query: question,
            types: ["observation", "world", "experience"],
            limit: 6,
            bumpRecall: false,
          },
          now,
        );
        if (!recalled.hits.length) continue;
        const bullets = recalled.hits.map(
          (h) => `- [${h.unit.bankType}, proof:${h.unit.proofCount}] ${h.unit.text}`,
        );
        const refreshedText = `${question}\n\n${bullets.join("\n")}`.slice(0, 3_500);
        const mergedSources = [...new Set(recalled.hits.flatMap((h) => h.unit.sourceIds))].slice(
          0,
          50,
        );
        const nextHistory: MemoryHistoryEntry[] =
          model.text !== refreshedText
            ? [
                ...model.history.slice(-5),
                { at: nowIso, previousText: model.text, reason: "mental_model_refresh" },
              ]
            : model.history;
        const sparse = buildSparseVector(refreshedText);
        this.sql.exec(
          `UPDATE mem_units SET
            text = ?, mentioned_at = ?, source_ids = ?, sparse_vec = ?,
            proof_count = ?, history = ?, meta = ?
           WHERE id = ?`,
          refreshedText,
          nowIso,
          JSON.stringify(mergedSources),
          JSON.stringify(sparse),
          recalled.hits.reduce((sum, h) => sum + h.unit.proofCount, 0),
          JSON.stringify(nextHistory),
          JSON.stringify({ ...model.meta, question, refreshedAt: nowIso }),
          model.id,
        );
        this.sql.exec("DELETE FROM mem_fts WHERE id = ?", model.id);
        this.sql.exec(
          "INSERT INTO mem_fts (text, context, entities_text, id) VALUES (?, ?, ?, ?)",
          refreshedText,
          model.context,
          model.entities.join(" | "),
          model.id,
        );
        mentalModelsRefreshed++;
      }
    });

    return {
      observationsCreated,
      observationsRefined,
      mentalModelsRefreshed,
      unitsProcessed: units.length,
    };
  }

  // ---- Listing, Mental Models, Directives & Stats ----

  memList(
    opts: { types?: MemoryType[]; limit?: number; includeSuperseded?: boolean } = {},
  ): MemoryUnitRow[] {
    const limit = Math.max(1, Math.min(200, opts.limit ?? 80));
    const where: string[] = [];
    const args: SqlStorageValue[] = [];
    if (!opts.includeSuperseded) where.push("status = 'active'");
    if (opts.types?.length) {
      where.push(`bank_type IN (${opts.types.map(() => "?").join(",")})`);
      args.push(...opts.types);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    return this.sql
      .exec(`SELECT * FROM mem_units ${clause} ORDER BY recorded_at DESC LIMIT ?`, ...args, limit)
      .toArray()
      .map(rowToUnit);
  }

  memEntities(limit = 50): MemoryEntityRow[] {
    return this.sql
      .exec(
        "SELECT * FROM mem_entities ORDER BY mention_count DESC, last_seen_at DESC LIMIT ?",
        limit,
      )
      .toArray()
      .map((r) => ({
        id: r.id as string,
        canonicalName: r.canonical_name as string,
        entityType: (r.entity_type as string) ?? "concept",
        aliases: safeJson<string[]>(r.aliases, []),
        mentionCount: Number(r.mention_count ?? 1),
        firstSeenAt: Number(r.first_seen_at ?? 0),
        lastSeenAt: Number(r.last_seen_at ?? 0),
      }));
  }

  memStats(): {
    counts: Record<MemoryType, number>;
    entities: number;
    links: number;
    superseded: number;
  } {
    const counts: Record<MemoryType, number> = {
      world: 0,
      experience: 0,
      observation: 0,
      mental_model: 0,
      directive: 0,
    };
    for (const r of this.sql
      .exec(
        "SELECT bank_type, COUNT(*) AS n FROM mem_units WHERE status = 'active' GROUP BY bank_type",
      )
      .toArray()) {
      const k = r.bank_type as MemoryType;
      if (k in counts) counts[k] = Number(r.n ?? 0);
    }
    const entities = Number(this.sql.exec("SELECT COUNT(*) AS n FROM mem_entities").one().n ?? 0);
    const links = Number(this.sql.exec("SELECT COUNT(*) AS n FROM mem_links").one().n ?? 0);
    const superseded = Number(
      this.sql.exec("SELECT COUNT(*) AS n FROM mem_units WHERE status = 'superseded'").one().n ?? 0,
    );
    return { counts, entities, links, superseded };
  }

  // ---- Unit Lookup, Multi-Hop Causal Chain Tracing & Soft Bi-Temporal Invalidation/Restore ----

  memGetUnit(unitId: string): MemoryUnitRow | null {
    const row = this.sql.exec("SELECT * FROM mem_units WHERE id = ?", unitId).toArray()[0];
    return row ? rowToUnit(row) : null;
  }

  memCausalChain(unitId: string, maxDepth = 3): MemoryCausalChainResult {
    const root = this.memGetUnit(unitId);
    if (!root) return { root: null, upstream: [], downstream: [], edges: [] };
    const depthCap = Math.max(1, Math.min(4, maxDepth));

    const links = this.sql
      .exec(
        "SELECT from_unit_id, to_unit_id, link_type, relation, weight FROM mem_links WHERE link_type IN ('causal', 'supersedes')",
      )
      .toArray()
      .map((r) => ({
        fromId: r.from_unit_id as string,
        toId: r.to_unit_id as string,
        linkType: r.link_type as string,
        relation: (r.relation as string) || (r.link_type as string),
        weight: Number(r.weight ?? 1),
      }));

    // Upstream: what caused / enabled / preceded this unit
    const upstreamIds = new Map<string, { depth: number; relation: string }>();
    const downstreamIds = new Map<string, { depth: number; relation: string }>();
    const usedEdges = new Map<string, MemoryCausalEdge>();

    const bfs = (dir: "up" | "down", target: Map<string, { depth: number; relation: string }>) => {
      const visited = new Set<string>([unitId]);
      let frontier = [unitId];
      for (let d = 1; d <= depthCap && frontier.length > 0; d++) {
        const next: string[] = [];
        for (const cur of frontier) {
          for (const e of links) {
            let neighbor: string | null = null;
            if (dir === "up") {
              if (e.fromId === cur && (e.relation === "caused_by" || e.linkType === "supersedes")) {
                neighbor = e.toId;
              } else if (
                e.toId === cur &&
                (e.relation === "causes" || e.relation === "enables" || e.relation === "prevents")
              ) {
                neighbor = e.fromId;
              }
            } else {
              if (e.toId === cur && (e.relation === "caused_by" || e.linkType === "supersedes")) {
                neighbor = e.fromId;
              } else if (
                e.fromId === cur &&
                (e.relation === "causes" || e.relation === "enables" || e.relation === "prevents")
              ) {
                neighbor = e.toId;
              }
            }
            if (!neighbor || visited.has(neighbor)) continue;
            visited.add(neighbor);
            target.set(neighbor, { depth: d, relation: e.relation });
            usedEdges.set(`${e.fromId}->${e.toId}:${e.relation}`, e);
            next.push(neighbor);
          }
        }
        frontier = next.slice(0, 20);
      }
    };

    bfs("up", upstreamIds);
    bfs("down", downstreamIds);

    const loadNodes = (m: Map<string, { depth: number; relation: string }>): MemoryCausalNode[] => {
      const out: MemoryCausalNode[] = [];
      for (const [id, info] of m) {
        const u = this.memGetUnit(id);
        if (u) out.push({ unit: u, depth: info.depth, relation: info.relation });
      }
      out.sort((a, b) => a.depth - b.depth || b.unit.recordedAt.localeCompare(a.unit.recordedAt));
      return out;
    };

    return {
      root,
      upstream: loadNodes(upstreamIds),
      downstream: loadNodes(downstreamIds),
      edges: [...usedEdges.values()],
    };
  }

  memInvalidateUnit(
    unitId: string,
    now: number,
    reason = "archived_by_user",
  ): MemoryUnitRow | null {
    const cur = this.memGetUnit(unitId);
    if (!cur) return null;
    const nowIso = new Date(now).toISOString();
    const nextHistory: MemoryHistoryEntry[] = [
      ...cur.history.slice(-9),
      { at: nowIso, previousText: cur.text, reason: reason.slice(0, 120) },
    ];
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "UPDATE mem_units SET status = 'archived', invalid_at = ?, history = ? WHERE id = ?",
        nowIso,
        JSON.stringify(nextHistory),
        unitId,
      );
      this.sql.exec("DELETE FROM mem_fts WHERE id = ?", unitId);
    });
    return this.memGetUnit(unitId);
  }

  memRestoreUnit(unitId: string, now: number): MemoryUnitRow | null {
    const cur = this.memGetUnit(unitId);
    if (!cur) return null;
    const nowIso = new Date(now).toISOString();
    const nextHistory: MemoryHistoryEntry[] = [
      ...cur.history.slice(-9),
      { at: nowIso, previousText: cur.text, reason: "restored_by_user" },
    ];
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "UPDATE mem_units SET status = 'active', invalid_at = NULL, superseded_by = NULL, history = ? WHERE id = ?",
        JSON.stringify(nextHistory),
        unitId,
      );
      this.sql.exec("DELETE FROM mem_fts WHERE id = ?", unitId);
      this.sql.exec(
        "INSERT INTO mem_fts (text, context, entities_text, id) VALUES (?, ?, ?, ?)",
        cur.text,
        cur.context,
        cur.entities.join(" | "),
        unitId,
      );
    });
    return this.memGetUnit(unitId);
  }

  /** Full chronological bi-temporal belief timeline (active, superseded, and archived units). */
  memTimeline(limit = 80): MemoryUnitRow[] {
    const cap = Math.max(1, Math.min(200, limit));
    const rows = this.sql
      .exec(
        `SELECT * FROM mem_units
         ORDER BY recorded_at DESC
         LIMIT ?`,
        cap,
      )
      .toArray();
    return rows.map((r) => rowToUnit(r as Record<string, SqlStorageValue>));
  }

  /** Detect unresolved contradictions among currently active world/experience memories. */
  memConflicts(limit = 30): MemoryConflictPair[] {
    const cap = Math.max(1, Math.min(60, limit));
    const rows = this.sql
      .exec(
        `SELECT * FROM mem_units
         WHERE status = 'active' AND bank_type IN ('world', 'experience')
         ORDER BY recorded_at DESC
         LIMIT 90`,
      )
      .toArray();
    const units = rows.map((r) => rowToUnit(r as Record<string, SqlStorageValue>));
    const vecs = units.map((u) => buildSparseVector(`${u.text} ${u.context}`));
    const out: MemoryConflictPair[] = [];
    const seenPairs = new Set<string>();
    for (let i = 0; i < units.length && out.length < cap; i++) {
      const newer = units[i] as MemoryUnitRow;
      const vecNew = vecs[i] as SparseVector;
      for (let j = i + 1; j < units.length && out.length < cap; j++) {
        const older = units[j] as MemoryUnitRow;
        const pairKey = `${newer.id}|${older.id}`;
        if (seenPairs.has(pairKey)) continue;
        const sim = cosineSimilarity(vecNew, vecs[j] as SparseVector);
        if (sim < 0.24) continue;
        const c = detectContradiction(newer.text, older.text, sim);
        if (c.conflict) {
          seenPairs.add(pairKey);
          out.push({
            id: `${newer.id}__${older.id}`,
            newer,
            older,
            reason: c.reason,
            similarity: Number(sim.toFixed(3)),
          });
        }
      }
    }
    return out;
  }

  /** Losslessly supersede an older conflicting memory with a newer winning memory. */
  memSupersedeUnit(
    olderId: string,
    newerId: string,
    now: number,
  ): { older: MemoryUnitRow; newer: MemoryUnitRow } | null {
    if (olderId === newerId) return null;
    const older = this.memGetUnit(olderId);
    const newer = this.memGetUnit(newerId);
    if (!older || !newer) return null;
    const nowIso = new Date(now).toISOString();
    const nextHistory: MemoryHistoryEntry[] = [
      ...older.history.slice(-9),
      { at: nowIso, previousText: older.text, reason: `superseded_by:${newerId}` },
    ];
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        `UPDATE mem_units
         SET status = 'superseded', invalid_at = ?, superseded_by = ?, history = ?
         WHERE id = ?`,
        nowIso,
        newerId,
        JSON.stringify(nextHistory),
        olderId,
      );
      this.sql.exec("DELETE FROM mem_fts WHERE id = ?", olderId);
      this.sql.exec(
        `INSERT OR REPLACE INTO mem_links (from_unit_id, to_unit_id, link_type, relation, weight, created_at)
         VALUES (?, ?, 'supersedes', 'supersedes', 1.0, ?)`,
        newerId,
        olderId,
        now,
      );
    });
    const nextOlder = this.memGetUnit(olderId);
    const nextNewer = this.memGetUnit(newerId);
    if (!nextOlder || !nextNewer) return null;
    return { older: nextOlder, newer: nextNewer };
  }

  /** Memory entities, active units, unit-entity links, and causal/supersedes edges for unified graph rendering. */
  memGraphSummary(limit = 40, includeHistory = false): MemoryGraphSummary {
    const cap = Math.max(4, Math.min(80, limit));
    const entities = this.memEntities(cap);
    const statusSql = includeHistory ? "status IN ('active', 'superseded')" : "status = 'active'";
    const unitRows = this.sql
      .exec(
        `SELECT * FROM mem_units
         WHERE ${statusSql} AND bank_type IN ('world', 'experience', 'observation', 'mental_model', 'directive')
         ORDER BY proof_count DESC, recorded_at DESC
         LIMIT ?`,
        cap,
      )
      .toArray();
    const units = unitRows.map((r) => rowToUnit(r as Record<string, SqlStorageValue>));
    const unitIds = new Set(units.map((u) => u.id));
    const entIds = new Set(entities.map((e) => e.id));

    const ueRows = this.sql
      .exec("SELECT unit_id, entity_id FROM mem_unit_entities LIMIT 300")
      .toArray();
    const unitEntities: { unitId: string; entityId: string }[] = [];
    for (const r of ueRows) {
      const uid = r.unit_id as string;
      const eid = r.entity_id as string;
      if (unitIds.has(uid) && entIds.has(eid)) unitEntities.push({ unitId: uid, entityId: eid });
    }

    const linkRows = this.sql
      .exec(
        `SELECT from_unit_id, to_unit_id, link_type, relation, weight
         FROM mem_links
         WHERE link_type IN ('causal', 'supersedes', 'semantic')
         ORDER BY weight DESC
         LIMIT 120`,
      )
      .toArray();
    const links: MemoryCausalEdge[] = [];
    for (const r of linkRows) {
      const fromId = r.from_unit_id as string;
      const toId = r.to_unit_id as string;
      if (!unitIds.has(fromId) || !unitIds.has(toId)) continue;
      links.push({
        fromId,
        toId,
        linkType: String(r.link_type ?? "causal"),
        relation: String(r.relation ?? r.link_type ?? "related"),
        weight: Number(r.weight ?? 0.5),
      });
    }

    return { entities, units, unitEntities, links };
  }

  // ---- GDPR Right-to-Erasure & Source Forgetting ----

  memPseudonymise(from: string, to: string, aliases: readonly string[] = []): number {
    const needles = [
      ...new Set([from, ...aliases].map((s) => s.trim()).filter((s) => s.length >= 2)),
    ];
    const scrub = (raw: string): { text: string; changed: boolean } => {
      let cur = raw;
      let changed = false;
      for (const n of needles) {
        const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp(escaped, "gi");
        if (re.test(cur)) {
          cur = cur.replace(re, to);
          changed = true;
        }
      }
      return { text: cur, changed };
    };

    let touched = 0;
    const rows = this.sql
      .exec("SELECT id, author_id, text, context, entities_text, history, meta FROM mem_units")
      .toArray();
    for (const r of rows) {
      const uid = r.id as string;
      const authorChanged = r.author_id === from;
      const t = scrub((r.text as string) ?? "");
      const ctx = scrub((r.context as string) ?? "");
      const ent = scrub((r.entities_text as string) ?? "");
      const hist = scrub((r.history as string) ?? "[]");
      const meta = scrub((r.meta as string) ?? "{}");
      if (
        !authorChanged &&
        !t.changed &&
        !ctx.changed &&
        !ent.changed &&
        !hist.changed &&
        !meta.changed
      ) {
        continue;
      }
      this.sql.exec(
        `UPDATE mem_units
         SET author_id = ?, text = ?, context = ?, entities_text = ?, history = ?, meta = ?
         WHERE id = ?`,
        authorChanged ? to : (r.author_id as string | null),
        t.text,
        ctx.text,
        ent.text,
        hist.text,
        meta.text,
        uid,
      );
      this.sql.exec("DELETE FROM mem_fts WHERE id = ?", uid);
      this.sql.exec(
        "INSERT INTO mem_fts (text, context, entities_text, id) VALUES (?, ?, ?, ?)",
        t.text,
        ctx.text,
        ent.text,
        uid,
      );
      touched++;
    }

    const ents = this.sql.exec("SELECT id, canonical_name, aliases FROM mem_entities").toArray();
    for (const e of ents) {
      const cn = scrub((e.canonical_name as string) ?? "");
      const al = scrub((e.aliases as string) ?? "[]");
      if (!cn.changed && !al.changed) continue;
      this.sql.exec(
        "UPDATE mem_entities SET canonical_name = ?, aliases = ? WHERE id = ?",
        cn.text,
        al.text,
        e.id as string,
      );
      touched++;
    }
    return touched;
  }

  memForgetSources(sourceIds: string[]): number {
    if (!sourceIds.length) return 0;
    const drop = new Set(sourceIds);
    const rows = this.sql.exec("SELECT id, source_ids FROM mem_units").toArray();
    let removed = 0;
    for (const r of rows) {
      const ids = safeJson<string[]>(r.source_ids, []);
      if (!ids.some((s) => drop.has(s))) continue;
      const uid = r.id as string;
      // Fail-closed GDPR erasure: any memory unit derived from a deleted source is erased in full.
      this.sql.exec("DELETE FROM mem_units WHERE id = ?", uid);
      this.sql.exec("DELETE FROM mem_fts WHERE id = ?", uid);
      this.sql.exec("DELETE FROM mem_unit_entities WHERE unit_id = ?", uid);
      this.sql.exec("DELETE FROM mem_links WHERE from_unit_id = ? OR to_unit_id = ?", uid, uid);
      removed++;
    }
    if (removed > 0) {
      // Prune orphaned canonical entities so no deleted source text survives inside mem_entities.
      this.sql.exec(
        "DELETE FROM mem_entities WHERE id NOT IN (SELECT DISTINCT entity_id FROM mem_unit_entities)",
      );
    }
    return removed;
  }
}
