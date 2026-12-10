// Workspace: one Durable Object per scope (personal:<userId>, global, or a department, circle,
// account or region id), named per tenant. SQLite holds the items with revision and conflict
// detection, comments, review candidates, approvals, a label search index (FTS5) and an outbox.
// It makes no access decisions about who may call it: the API checks packages/policy first and
// only addresses workspaces the caller's admitted view reaches. It does enforce the invariants
// that belong to the data: exact revision, one approval per person, no self-approval.

import {
  BEACON_TABLES,
  type BeaconCandidateStatus,
  type BeaconIngestInput,
  beaconBrainSummary,
  beaconCreateCandidate,
  beaconGetCandidate,
  beaconGetSession,
  beaconIngestEvents,
  beaconListCandidates,
  beaconListFindings,
  beaconListSessions,
  beaconMarkCandidateReviewed,
  beaconPseudonymise,
  beaconWipe,
  initBeaconTables,
} from "./beacon/store.ts";
import { MEMORY_SNAPSHOT_TABLES, MEMORY_TABLES, MemoryBase } from "./memory/store.ts";
import { exportTables, replaceTables, type Snapshot } from "./ops-snapshot.ts";
import { personalKindOf } from "./personal-kind.ts";
import type { SensitivityFlag } from "./sensitivity.ts";
import {
  bumpMinorVersion,
  type CustomSkillIdea,
  compileSkillMarkdown,
  computeSourceRevisionHash,
  evaluateSkillDrift,
  type LiveDirectiveBrief,
  type LivePageBrief,
  mineBrainSkillDrafts,
  runSkillPreflightChecks,
} from "./skills/miner.ts";
import {
  type BrainSkillRecord,
  initSkillTables,
  SKILL_TABLES,
  type SkillRunRecord,
  type SkillSoulPushInfo,
  type SkillVisibility,
  skillArchive,
  skillCount,
  skillGet,
  skillList,
  skillListRuns,
  skillPseudonymise,
  skillPublish,
  skillRecordRun,
  skillUpsert,
  skillWipe,
} from "./skills/store.ts";
import type { SeedMemorySpec } from "./wiki/seed-memory.ts";
import { WIKI_TABLES, type WikiBase } from "./wiki/store.ts";
import { isWikiKind } from "./wiki/types.ts";

export type Origin = "seed" | "personal" | "candidate" | "record";
export type ReleaseTarget = "scope" | "global";
export type UserValidated = { by: string; at: string; revision: number };

export type SeedRow = {
  id: string;
  label: string;
  kind: string;
  plane: string;
  status: string;
  revision: number;
  authorId: string | null;
  tags: string[];
  reviewedBy2: boolean;
};

export type ItemRecord = {
  id: string;
  label: string;
  kind: string;
  plane: string;
  origin: Origin;
  status: string;
  revision: number;
  authorId: string | null;
  tags: string[];
  body: string | null;
  targetNode: string | null;
  releaseTarget: ReleaseTarget;
  userValidated: UserValidated | null;
  sensitivityFlags: SensitivityFlag[];
  reviewedBy2: boolean;
  /** Distinct approvers of the current revision, and how many the release needs. */
  approvals: number;
  required: number;
  createdAt: number;
  updatedAt: number;
};

export type NewItem = {
  id: string;
  label: string;
  kind: string;
  plane: string;
  origin: Exclude<Origin, "seed">;
  status: string;
  authorId: string;
  body: string | null;
  tags?: string[];
  targetNode?: string | null;
  releaseTarget?: ReleaseTarget;
  userValidated?: UserValidated | null;
  sensitivityFlags?: SensitivityFlag[];
};

export type RecentEntry = {
  id: string;
  label: string;
  revision: number;
  at: number;
  targetNode: string | null;
  kind: string;
};

/** A file synced from a connector (SharePoint/OneDrive). Text extract only for UTF-8 text and Markdown. */
export type SourceItem = {
  id: string;
  sourceId: string;
  /** Policy node a reader needs at content level before the item is even considered. */
  gateNodeId: string;
  plane: string;
  title: string;
  body: string | null;
  webUrl: string | null;
  mime: string | null;
  size: number;
  eTag: string;
  syncedAt: number;
};
export type RevisionEntry = {
  revision: number;
  label: string;
  body: string | null;
  actorId: string | null;
  at: number;
};
export type DecisionEntry = { actorId: string; kind: string; verdict: string | null; at: number };

export type Comment = { id: number; itemId: string; authorId: string; text: string; at: number };

export type Fail = {
  ok: false;
  code:
    | "not_found"
    | "conflict"
    | "self_approval"
    | "not_author"
    | "not_pending"
    | "already_done"
    | "revision_required"
    | "generated_page"
    | "exists";
  message: string;
  currentRevision?: number;
};
export type EditResult = { ok: true; revision: number; status: string } | Fail;
export type ReviewResult = { ok: true; revision: number } | Fail;
export type ApproveResult =
  | { ok: true; released: boolean; approvals: number; required: number; revision: number }
  | Fail;

/** Tables that make up a Workspace snapshot. The search index is included so a restore matches the original. */
const SNAPSHOT_TABLES = [
  "items",
  "items_fts",
  "comments",
  "approvals",
  "edits",
  "contributions",
  "outbox",
  ...WIKI_TABLES,
  ...MEMORY_SNAPSHOT_TABLES,
  ...BEACON_TABLES,
  ...SKILL_TABLES,
] as const;

const requiredFor = (releaseTarget: string, plane: string): number =>
  releaseTarget === "global" || plane === "GLOBAL_NONPERSONAL" ? 2 : 1;

export class Workspace extends MemoryBase {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS items (
          id TEXT PRIMARY KEY, label TEXT NOT NULL, kind TEXT NOT NULL, plane TEXT NOT NULL,
          origin TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER NOT NULL,
          author_id TEXT, tags TEXT NOT NULL DEFAULT '[]', body TEXT,
          target_node TEXT, release_target TEXT NOT NULL DEFAULT 'scope',
          user_validated TEXT, sensitivity_flags TEXT NOT NULL DEFAULT '[]',
          reviewed_by_2 INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS items_status ON items (status, origin);
        CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(label, id UNINDEXED);
        CREATE TABLE IF NOT EXISTS comments (
          id INTEGER PRIMARY KEY AUTOINCREMENT, item_id TEXT NOT NULL, author_id TEXT NOT NULL,
          text TEXT NOT NULL, at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS comments_item ON comments (item_id);
        CREATE TABLE IF NOT EXISTS approvals (
          item_id TEXT NOT NULL, revision INTEGER NOT NULL, actor_id TEXT NOT NULL,
          kind TEXT NOT NULL, at INTEGER NOT NULL, verdict TEXT,
          PRIMARY KEY (item_id, revision, actor_id, kind));
        CREATE TABLE IF NOT EXISTS edits (
          item_id TEXT NOT NULL, revision INTEGER NOT NULL, actor_id TEXT NOT NULL, at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS edits_item ON edits (item_id, actor_id);
        CREATE TABLE IF NOT EXISTS contributions (
          item_id TEXT NOT NULL, scope_id TEXT NOT NULL, candidate_id TEXT NOT NULL, at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS contributions_item ON contributions (item_id);
        CREATE TABLE IF NOT EXISTS source_items (
          id TEXT PRIMARY KEY, source_id TEXT NOT NULL, gate_node_id TEXT NOT NULL, plane TEXT NOT NULL,
          title TEXT NOT NULL, body TEXT, web_url TEXT, mime TEXT, size INTEGER NOT NULL,
          etag TEXT NOT NULL, synced_at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS source_items_source ON source_items (source_id);
        CREATE VIRTUAL TABLE IF NOT EXISTS source_fts USING fts5(title, body, id UNINDEXED);
        CREATE TABLE IF NOT EXISTS revisions (
          item_id TEXT NOT NULL, revision INTEGER NOT NULL, label TEXT NOT NULL, body TEXT,
          actor_id TEXT, at INTEGER NOT NULL, PRIMARY KEY (item_id, revision));
        CREATE TABLE IF NOT EXISTS outbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, payload TEXT NOT NULL,
          created_at INTEGER NOT NULL, dispatched INTEGER NOT NULL DEFAULT 0);
      `);
      initBeaconTables(this.sql);
      initSkillTables(this.sql);
    });
  }

  // ---- seeding ----

  /** Upsert seed rows. With `reset`, every table is emptied first (dev seed). */
  seed(rows: SeedRow[], reset: boolean, now: number): number {
    this.ctx.storage.transactionSync(() => {
      if (reset)
        for (const t of [
          "items",
          "items_fts",
          "comments",
          "approvals",
          "edits",
          "outbox",
          "contributions",
          "revisions",
        ])
          this.sql.exec(`DELETE FROM ${t}`);
      if (reset) {
        this.wikiReset();
        for (const t of MEMORY_TABLES) this.sql.exec(`DELETE FROM ${t}`);
        beaconWipe(this.sql);
        skillWipe(this.sql);
      }
      for (const r of rows) {
        this.sql.exec(
          `INSERT INTO items (id, label, kind, plane, origin, status, revision, author_id, tags,
             reviewed_by_2, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'seed', ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET label = excluded.label, kind = excluded.kind,
             plane = excluded.plane, status = excluded.status, revision = excluded.revision,
             author_id = excluded.author_id, tags = excluded.tags,
             reviewed_by_2 = excluded.reviewed_by_2, updated_at = excluded.updated_at`,
          r.id,
          r.label,
          r.kind,
          r.plane,
          r.status,
          r.revision,
          r.authorId,
          JSON.stringify(r.tags),
          r.reviewedBy2 ? 1 : 0,
          now,
          now,
        );
        this.reindex(r.id, r.label);
      }
    });
    return rows.length;
  }

  private reindex(id: string, label: string): void {
    this.sql.exec("DELETE FROM items_fts WHERE id = ?", id);
    this.sql.exec("INSERT INTO items_fts (label, id) VALUES (?, ?)", label, id);
  }

  // ---- connector items (source-backed, read-time permission checked by the API) ----

  /** Idempotent upsert keyed by item id. An unchanged eTag is a no-op, so a replayed sync page changes nothing. */
  sourceUpsert(rows: SourceItem[]): number {
    let changed = 0;
    this.ctx.storage.transactionSync(() => {
      for (const r of rows) {
        const cur = this.sql
          .exec("SELECT etag, source_id FROM source_items WHERE id = ?", r.id)
          .toArray()[0];
        if (cur && cur.etag === r.eTag && cur.source_id === r.sourceId) continue;
        this.sql.exec(
          `INSERT INTO source_items (id, source_id, gate_node_id, plane, title, body, web_url, mime, size, etag, synced_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET source_id = excluded.source_id, gate_node_id = excluded.gate_node_id,
             plane = excluded.plane, title = excluded.title, body = excluded.body, web_url = excluded.web_url,
             mime = excluded.mime, size = excluded.size, etag = excluded.etag, synced_at = excluded.synced_at`,
          r.id,
          r.sourceId,
          r.gateNodeId,
          r.plane,
          r.title,
          r.body,
          r.webUrl,
          r.mime,
          r.size,
          r.eTag,
          r.syncedAt,
        );
        this.sql.exec("DELETE FROM source_fts WHERE id = ?", r.id);
        this.sql.exec(
          "INSERT INTO source_fts (title, body, id) VALUES (?, ?, ?)",
          r.title,
          r.body ?? "",
          r.id,
        );
        changed++;
      }
    });
    return changed;
  }

  /** Deletion propagation: the row and its search entry go together. */
  sourceDelete(ids: string[]): number {
    let n = 0;
    this.ctx.storage.transactionSync(() => {
      for (const id of ids) {
        n += this.sql
          .exec("DELETE FROM source_items WHERE id = ? RETURNING id", id)
          .toArray().length;
        this.sql.exec("DELETE FROM source_fts WHERE id = ?", id);
      }
      // Derived knowledge goes with its source (M-02).
      this.wikiForgetSources(ids, Date.now());
      this.memForgetSources(ids);
    });
    return n;
  }

  /** A source was removed or disabled: drop everything it put here. */
  sourcePurge(sourceId: string): number {
    const ids = this.sql
      .exec("SELECT id FROM source_items WHERE source_id = ?", sourceId)
      .toArray()
      .map((r) => r.id as string);
    return this.sourceDelete(ids);
  }

  private sourceRow(r: Record<string, SqlStorageValue>): SourceItem {
    return {
      id: r.id as string,
      sourceId: r.source_id as string,
      gateNodeId: r.gate_node_id as string,
      plane: r.plane as string,
      title: r.title as string,
      body: (r.body as string | null) ?? null,
      webUrl: (r.web_url as string | null) ?? null,
      mime: (r.mime as string | null) ?? null,
      size: r.size as number,
      eTag: r.etag as string,
      syncedAt: r.synced_at as number,
    };
  }

  sourceGet(id: string): SourceItem | null {
    const row = this.sql.exec("SELECT * FROM source_items WHERE id = ?", id).toArray()[0];
    return row ? this.sourceRow(row) : null;
  }

  /** `match` is an FTS5 expression built by the API from sanitised tokens. Never returns bodies. */
  sourceSearch(
    match: string,
    limit: number,
    offset = 0,
  ): { id: string; rank: number; title: string; plane: string; gateNodeId: string }[] {
    return this.sql
      .exec(
        `SELECT f.id AS id, bm25(source_fts) AS rank, s.title AS title, s.plane AS plane, s.gate_node_id AS gate
         FROM source_fts f JOIN source_items s ON s.id = f.id
         WHERE source_fts MATCH ? ORDER BY rank, f.id LIMIT ? OFFSET ?`,
        match,
        limit,
        offset,
      )
      .toArray()
      .map((r) => ({
        id: r.id as string,
        rank: r.rank as number,
        title: r.title as string,
        plane: r.plane as string,
        gateNodeId: r.gate as string,
      }));
  }

  // ---- reads ----

  /** `match` is an FTS5 expression built by the API from sanitised tokens. */
  search(match: string, limit: number, offset = 0): { id: string; rank: number }[] {
    return this.sql
      .exec(
        `SELECT id, bm25(items_fts) AS rank FROM items_fts WHERE items_fts MATCH ?
         ORDER BY rank, id LIMIT ? OFFSET ?`,
        match,
        limit,
        offset,
      )
      .toArray()
      .map((r) => ({ id: r.id as string, rank: r.rank as number }));
  }

  private record(r: Record<string, SqlStorageValue>): ItemRecord {
    const id = r.id as string;
    const revision = r.revision as number;
    const releaseTarget = r.release_target as ReleaseTarget;
    const approvals = this.sql
      .exec(
        "SELECT COUNT(*) AS n FROM approvals WHERE item_id = ? AND revision = ? AND kind = 'approve'",
        id,
        revision,
      )
      .one().n as number;
    return {
      id,
      label: r.label as string,
      kind: r.kind as string,
      plane: r.plane as string,
      origin: r.origin as Origin,
      status: r.status as string,
      revision,
      authorId: (r.author_id as string | null) ?? null,
      tags: JSON.parse(r.tags as string) as string[],
      body: (r.body as string | null) ?? null,
      targetNode: (r.target_node as string | null) ?? null,
      releaseTarget,
      userValidated: r.user_validated
        ? (JSON.parse(r.user_validated as string) as UserValidated)
        : null,
      sensitivityFlags: JSON.parse(r.sensitivity_flags as string) as SensitivityFlag[],
      reviewedBy2: r.reviewed_by_2 === 1,
      approvals,
      required: requiredFor(releaseTarget, r.plane as string),
      createdAt: r.created_at as number,
      updatedAt: r.updated_at as number,
    };
  }

  get(id: string): ItemRecord | null {
    const row = this.sql.exec("SELECT * FROM items WHERE id = ?", id).toArray()[0];
    return row ? this.record(row) : null;
  }

  listByKind(kind: string, limit: number): ItemRecord[] {
    return this.sql
      .exec("SELECT * FROM items WHERE kind = ? ORDER BY created_at DESC, id LIMIT ?", kind, limit)
      .toArray()
      .map((r) => this.record(r));
  }

  /** Items waiting for review or release: seeded candidates and contributed ones. */
  pending(limit: number): ItemRecord[] {
    return this.sql
      .exec(
        "SELECT * FROM items WHERE status = 'candidate' AND origin != 'personal' ORDER BY created_at, id LIMIT ?",
        limit,
      )
      .toArray()
      .map((r) => this.record(r));
  }

  comments(itemId: string, limit: number): Comment[] {
    return this.sql
      .exec("SELECT * FROM comments WHERE item_id = ? ORDER BY id DESC LIMIT ?", itemId, limit)
      .toArray()
      .map((r) => ({
        id: r.id as number,
        itemId: r.item_id as string,
        authorId: r.author_id as string,
        text: r.text as string,
        at: r.at as number,
      }));
  }

  // ---- writes ----

  create(n: NewItem, now: number): ItemRecord | Fail {
    if (this.sql.exec("SELECT 1 FROM items WHERE id = ?", n.id).toArray().length)
      return { ok: false, code: "exists", message: "Item id already exists" };
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        `INSERT INTO items (id, label, kind, plane, origin, status, revision, author_id, body,
           target_node, release_target, user_validated, sensitivity_flags, tags, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        n.id,
        n.label,
        n.kind,
        n.plane,
        n.origin,
        n.status,
        n.authorId,
        n.body,
        n.targetNode ?? null,
        n.releaseTarget ?? "scope",
        n.userValidated ? JSON.stringify(n.userValidated) : null,
        JSON.stringify(n.sensitivityFlags ?? []),
        JSON.stringify(n.tags ?? []),
        now,
        now,
      );
      this.snapshot(n.id, 1, n.label, n.body, n.authorId, now);
      if (n.origin === "candidate")
        this.outbox("candidate.created", { id: n.id, target: n.targetNode ?? null }, now);
    });
    return this.get(n.id) as ItemRecord;
  }

  // ---- revision history (B2 UX) ----

  private snapshot(
    id: string,
    revision: number,
    label: string,
    body: string | null,
    actor: string | null,
    now: number,
  ): void {
    this.sql.exec(
      `INSERT OR REPLACE INTO revisions (item_id, revision, label, body, actor_id, at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      revision,
      label,
      body,
      actor,
      now,
    );
  }

  /** Keep the state being replaced, so seeded items have a "before" the first time they change. */
  private keepPrevious(rec: ItemRecord): void {
    this.sql.exec(
      `INSERT OR IGNORE INTO revisions (item_id, revision, label, body, actor_id, at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      rec.id,
      rec.revision,
      rec.label,
      rec.body,
      rec.authorId,
      rec.updatedAt,
    );
  }

  /** Every stored revision of an item, newest first. Seeded items have none until they are edited. */
  history(id: string): RevisionEntry[] {
    return this.sql
      .exec("SELECT * FROM revisions WHERE item_id = ? ORDER BY revision DESC", id)
      .toArray()
      .map((r) => ({
        revision: r.revision as number,
        label: r.label as string,
        body: (r.body as string | null) ?? null,
        actorId: (r.actor_id as string | null) ?? null,
        at: r.at as number,
      }));
  }

  /**
   * UX write path for owner items and account records: a new revision (with a snapshot) for a
   * title, body, status or tag change. No author rules here, the API has already decided who may
   * call it. The expected revision still guards against a stale tab.
   */
  update(
    id: string,
    expected: number,
    patch: { title?: string; body?: string; status?: string; tags?: string[] },
    now: number,
    actorId: string,
  ): EditResult {
    const rec = this.load(id, expected);
    if ("ok" in rec) return rec;
    const label = patch.title ?? rec.label;
    const body = patch.body ?? rec.body;
    const status = patch.status ?? rec.status;
    const tags = patch.tags ?? rec.tags;
    const revision = rec.revision + 1;
    this.ctx.storage.transactionSync(() => {
      this.keepPrevious(rec);
      this.sql.exec(
        `UPDATE items SET label = ?, body = ?, status = ?, tags = ?, revision = ?, reviewed_by_2 = 0, updated_at = ?
         WHERE id = ?`,
        label,
        body,
        status,
        JSON.stringify(tags),
        revision,
        now,
        id,
      );
      this.snapshot(id, revision, label, body, actorId, now);
      this.outbox("record.updated", { id, revision }, now);
    });
    return { ok: true, revision, status };
  }

  /**
   * Working copies (drafts, preferences): replace in place, no revision. Never a candidate, never
   * listed with the owner's notes (their own kind).
   */
  scratch(n: NewItem, now: number): ItemRecord {
    this.ctx.storage.transactionSync(() => {
      const had = this.sql.exec("SELECT 1 FROM items WHERE id = ?", n.id).toArray().length > 0;
      if (had)
        this.sql.exec(
          "UPDATE items SET label = ?, body = ?, tags = ?, updated_at = ? WHERE id = ?",
          n.label,
          n.body,
          JSON.stringify(n.tags ?? []),
          now,
          n.id,
        );
      else this.create(n, now);
    });
    return this.get(n.id) as ItemRecord;
  }

  /** Tags are metadata. Changing them is not a new revision. */
  retag(id: string, tags: string[]): boolean {
    const had = this.sql.exec("SELECT 1 FROM items WHERE id = ?", id).toArray().length > 0;
    if (had) this.sql.exec("UPDATE items SET tags = ? WHERE id = ?", JSON.stringify(tags), id);
    return had;
  }

  /** Delete one item and everything that hangs off it in this workspace. */
  remove(id: string): boolean {
    const had = this.sql.exec("SELECT 1 FROM items WHERE id = ?", id).toArray().length > 0;
    if (!had) return false;
    this.ctx.storage.transactionSync(() => {
      for (const t of ["comments", "approvals", "edits", "contributions", "revisions"])
        this.sql.exec(`DELETE FROM ${t} WHERE item_id = ?`, id);
      this.sql.exec("DELETE FROM items_fts WHERE id = ?", id);
      this.sql.exec("DELETE FROM items WHERE id = ?", id);
      this.wikiForgetSources([id], Date.now());
      this.memForgetSources([id]);
    });
    return true;
  }

  /** Reviewer decisions on one revision (request changes) and approvals, for the review thread. */
  decisions(id: string, revision: number): DecisionEntry[] {
    return this.sql
      .exec(
        "SELECT actor_id, kind, verdict, at FROM approvals WHERE item_id = ? AND revision = ? ORDER BY at",
        id,
        revision,
      )
      .toArray()
      .map((r) => ({
        actorId: r.actor_id as string,
        kind: r.kind as string,
        verdict: (r.verdict as string | null) ?? null,
        at: r.at as number,
      }));
  }

  private outbox(kind: string, payload: Record<string, unknown>, now: number): void {
    this.sql.exec(
      "INSERT INTO outbox (kind, payload, created_at) VALUES (?, ?, ?)",
      kind,
      JSON.stringify(payload),
      now,
    );
  }

  /** Personal Brain: remember where an item was contributed (the candidate id, never the content). */
  addContribution(itemId: string, scopeId: string, candidateId: string, now: number): void {
    this.sql.exec(
      "INSERT INTO contributions (item_id, scope_id, candidate_id, at) VALUES (?, ?, ?, ?)",
      itemId,
      scopeId,
      candidateId,
      now,
    );
  }

  contributions(itemId: string): { scopeId: string; candidateId: string; at: number }[] {
    return this.sql
      .exec(
        "SELECT scope_id, candidate_id, at FROM contributions WHERE item_id = ? ORDER BY at",
        itemId,
      )
      .toArray()
      .map((r) => ({
        scopeId: r.scope_id as string,
        candidateId: r.candidate_id as string,
        at: r.at as number,
      }));
  }

  /** Recent edits and releases, newest first. Contributions awaiting review are not activity. */
  recent(limit: number): RecentEntry[] {
    return this.sql
      .exec(
        `SELECT o.id AS oid, o.kind AS okind, o.created_at AS at, i.id, i.label, i.revision, i.target_node
         FROM outbox o JOIN items i ON i.id = json_extract(o.payload, '$.id')
         WHERE o.kind IN ('item.released', 'item.edited') ORDER BY o.id DESC LIMIT ?`,
        limit,
      )
      .toArray()
      .map((r) => ({
        id: r.id as string,
        label: r.label as string,
        revision: r.revision as number,
        at: r.at as number,
        targetNode: (r.target_node as string | null) ?? null,
        kind: r.okind as string,
      }));
  }

  outboxPending(limit: number): { id: number; kind: string; payload: string }[] {
    return this.sql
      .exec("SELECT id, kind, payload FROM outbox WHERE dispatched = 0 ORDER BY id LIMIT ?", limit)
      .toArray()
      .map((r) => ({ id: r.id as number, kind: r.kind as string, payload: r.payload as string }));
  }

  /** Comments hang off any node id the API has already admitted; they need no item row. */
  comment(itemId: string, authorId: string, text: string, now: number): Comment {
    const id = this.sql
      .exec(
        "INSERT INTO comments (item_id, author_id, text, at) VALUES (?, ?, ?, ?) RETURNING id",
        itemId,
        authorId,
        text,
        now,
      )
      .one().id as number;
    return { id, itemId, authorId, text, at: now };
  }

  private load(id: string, expected: number): ItemRecord | Fail {
    const rec = this.get(id);
    if (!rec) return { ok: false, code: "not_found", message: "No such item" };
    // Wiki proposals are decided through the wiki review (it applies the diff), never as plain items.
    if (isWikiKind(rec.kind))
      return {
        ok: false,
        code: "not_pending",
        message: "Wiki proposals are decided in the wiki review",
      };
    if (rec.revision !== expected)
      return {
        ok: false,
        code: "conflict",
        message: "The item changed. Reload and retry with the current revision",
        currentRevision: rec.revision,
      };
    return rec;
  }

  /** Edit with `expected_previous_revision`. An edit starts a new revision with no approvals. */
  edit(
    id: string,
    expectedPreviousRevision: number,
    patch: { title?: string; body?: string },
    now: number,
    actorId: string,
  ): EditResult {
    const rec = this.load(id, expectedPreviousRevision);
    if ("ok" in rec) return rec;
    // H1: only the contributor changes a candidate. Anyone else comments or requests changes, so a
    // steward cannot rewrite a colleague's contribution and then release it.
    if (rec.origin === "candidate" && rec.authorId !== actorId)
      return {
        ok: false,
        code: "not_author",
        message: "Only the contributor can edit a candidate. Comment or request changes instead.",
      };
    // An approved item that changes goes back to review. Drafts and candidates keep their status.
    const status = rec.status === "approved" ? "candidate" : rec.status;
    const label = patch.title ?? rec.label;
    const body = patch.body ?? rec.body;
    const revision = rec.revision + 1;
    this.ctx.storage.transactionSync(() => {
      this.keepPrevious(rec);
      this.sql.exec(
        `UPDATE items SET label = ?, body = ?, status = ?, revision = ?, reviewed_by_2 = 0, updated_at = ?
         WHERE id = ?`,
        label,
        body,
        status,
        revision,
        now,
        id,
      );
      this.sql.exec(
        "INSERT INTO edits (item_id, revision, actor_id, at) VALUES (?, ?, ?, ?)",
        id,
        revision,
        actorId,
        now,
      );
      if (rec.origin === "seed") this.reindex(id, label);
      this.snapshot(id, revision, label, body, actorId, now);
      this.outbox("item.edited", { id, revision }, now);
    });
    return { ok: true, revision, status };
  }

  /** The contributor and anyone who edited the item count as its authors, on every revision. */
  private authored(rec: ItemRecord, ids: string[]): boolean {
    if (rec.authorId !== null && ids.includes(rec.authorId)) return true;
    return (
      this.sql
        .exec(
          `SELECT 1 FROM edits WHERE item_id = ? AND actor_id IN (${ids.map(() => "?").join(",")}) LIMIT 1`,
          rec.id,
          ...ids,
        )
        .toArray().length > 0
    );
  }

  review(
    id: string,
    expected: number,
    actorId: string,
    verdict: string,
    now: number,
    /** Every principal id of the same human (N-01). */
    sameHuman: string[] = [],
  ): ReviewResult {
    const rec = this.load(id, expected);
    if ("ok" in rec) return rec;
    if (this.authored(rec, [actorId, ...sameHuman]))
      return {
        ok: false,
        code: "self_approval",
        message: "You wrote or edited this item, so you cannot review it",
      };
    if (rec.status !== "candidate")
      return { ok: false, code: "not_pending", message: "The item is not awaiting review" };
    this.sql.exec(
      `INSERT INTO approvals (item_id, revision, actor_id, kind, at, verdict) VALUES (?, ?, ?, 'review', ?, ?)
       ON CONFLICT(item_id, revision, actor_id, kind) DO UPDATE SET at = excluded.at, verdict = excluded.verdict`,
      id,
      rec.revision,
      actorId,
      now,
      verdict,
    );
    return { ok: true, revision: rec.revision };
  }

  /**
   * Approve one exact revision. The contributor never counts. A release needs distinct approvers:
   * one for a scope release, two when the item is released to Company Global.
   */
  approve(
    id: string,
    expected: number,
    actorId: string,
    now: number,
    /** Every principal id of the same human, so one person cannot count as two approvers (N-01). */
    sameHuman: string[] = [],
  ): ApproveResult {
    const rec = this.load(id, expected);
    if ("ok" in rec) return rec;
    const ids = [actorId, ...sameHuman];
    if (this.authored(rec, ids))
      return {
        ok: false,
        code: "self_approval",
        message:
          "Self-approval blocked: you wrote or edited this item, so a different person must approve it",
      };
    if (rec.status !== "candidate")
      return { ok: false, code: "not_pending", message: "The item is not awaiting release" };
    if (
      this.sql
        .exec(
          `SELECT 1 FROM approvals WHERE item_id = ? AND revision = ? AND kind = 'approve'
           AND actor_id IN (${ids.map(() => "?").join(",")}) LIMIT 1`,
          id,
          rec.revision,
          ...ids,
        )
        .toArray().length
    )
      return { ok: false, code: "already_done", message: "You already approved this revision" };
    const inserted = this.sql
      .exec(
        `INSERT OR IGNORE INTO approvals (item_id, revision, actor_id, kind, at) VALUES (?, ?, ?, 'approve', ?)
         RETURNING actor_id`,
        id,
        rec.revision,
        actorId,
        now,
      )
      .toArray();
    if (!inserted.length)
      return { ok: false, code: "already_done", message: "You already approved this revision" };
    const approvals = rec.approvals + 1;
    const released = approvals >= rec.required;
    if (released) {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec(
          "UPDATE items SET status = 'approved', reviewed_by_2 = ?, updated_at = ? WHERE id = ?",
          approvals >= 2 ? 1 : 0,
          now,
          id,
        );
        this.outbox("item.released", { id, revision: rec.revision, approvals }, now);
      });
    }
    return { ok: true, released, approvals, required: rec.required, revision: rec.revision };
  }

  // ---- operations: snapshots, rights, retention ----

  exportAll(): Snapshot {
    return exportTables(this.sql, SNAPSHOT_TABLES);
  }

  /** Replace everything in this workspace from a snapshot. All or nothing. */
  importAll(data: unknown): number {
    return replaceTables(this.ctx.storage, SNAPSHOT_TABLES, data);
  }

  /** Everything a person authored here, for the data subject export. */
  authoredBy(principalId: string): {
    items: ItemRecord[];
    comments: Comment[];
    approvals: { itemId: string; revision: number; kind: string; at: number }[];
    edits: { itemId: string; revision: number; at: number }[];
    wiki: ReturnType<WikiBase["wikiAuthoredBy"]>;
  } {
    return {
      wiki: this.wikiAuthoredBy(principalId),
      items: this.sql
        .exec("SELECT * FROM items WHERE author_id = ? ORDER BY created_at, id", principalId)
        .toArray()
        .map((r) => this.record(r)),
      comments: this.sql
        .exec("SELECT * FROM comments WHERE author_id = ? ORDER BY id", principalId)
        .toArray()
        .map((r) => ({
          id: r.id as number,
          itemId: r.item_id as string,
          authorId: r.author_id as string,
          text: r.text as string,
          at: r.at as number,
        })),
      approvals: this.sql
        .exec(
          "SELECT item_id, revision, kind, at FROM approvals WHERE actor_id = ? ORDER BY at",
          principalId,
        )
        .toArray()
        .map((r) => ({
          itemId: r.item_id as string,
          revision: r.revision as number,
          kind: r.kind as string,
          at: r.at as number,
        })),
      edits: this.sql
        .exec("SELECT item_id, revision, at FROM edits WHERE actor_id = ? ORDER BY at", principalId)
        .toArray()
        .map((r) => ({
          itemId: r.item_id as string,
          revision: r.revision as number,
          at: r.at as number,
        })),
    };
  }

  /**
   * Replace a person's id with a pseudonym everywhere this workspace stores it, and drop the search
   * index entries of the items they authored (seeded items stay indexed: they are not personal data).
   */
  pseudonymise(
    from: string,
    to: string,
    aliases: string[] = [],
  ): { items: number; comments: number; approvals: number; edits: number } {
    let out = { items: 0, comments: 0, approvals: 0, edits: 0 };
    this.ctx.storage.transactionSync(() => {
      for (const r of this.sql
        .exec("SELECT id FROM items WHERE author_id = ? AND origin != 'seed'", from)
        .toArray())
        this.sql.exec("DELETE FROM items_fts WHERE id = ?", r.id as string);
      const count = (t: string, col: string) =>
        this.sql.exec(`SELECT COUNT(*) AS n FROM ${t} WHERE ${col} = ?`, from).one().n as number;
      out = {
        items: count("items", "author_id"),
        comments: count("comments", "author_id"),
        approvals: count("approvals", "actor_id"),
        edits: count("edits", "actor_id"),
      };
      this.sql.exec("UPDATE items SET author_id = ? WHERE author_id = ?", to, from);
      this.sql.exec("UPDATE comments SET author_id = ? WHERE author_id = ?", to, from);
      this.sql.exec("UPDATE approvals SET actor_id = ? WHERE actor_id = ?", to, from);
      this.sql.exec("UPDATE edits SET actor_id = ? WHERE actor_id = ?", to, from);
      this.wikiPseudonymise(from, to, aliases);
      this.memPseudonymise(from, to, aliases);
      beaconPseudonymise(this.sql, from, to);
      skillPseudonymise(this.sql, from, to);
      for (const r of this.sql
        .exec("SELECT id, user_validated FROM items WHERE user_validated IS NOT NULL")
        .toArray()) {
        const uv = JSON.parse(r.user_validated as string) as UserValidated;
        if (uv.by === from)
          this.sql.exec(
            "UPDATE items SET user_validated = ? WHERE id = ?",
            JSON.stringify({ ...uv, by: to }),
            r.id as string,
          );
      }
    });
    return out;
  }

  /** Delete everything in this workspace (a person's Personal Brain). Returns the number of items removed. */
  wipe(): number {
    let n = 0;
    this.ctx.storage.transactionSync(() => {
      n = this.sql.exec("SELECT COUNT(*) AS n FROM items").one().n as number;
      for (const t of SNAPSHOT_TABLES) this.sql.exec(`DELETE FROM ${t}`);
      for (const t of MEMORY_TABLES) this.sql.exec(`DELETE FROM ${t}`);
    });
    return n;
  }

  /**
   * Retention: delete Personal Brain items of the given kinds that were last changed before the
   * cutoff for their kind. `cutoffs` maps a kind (draft, brief) to a timestamp in ms.
   */
  purgeExpired(cutoffs: Record<string, number>): number {
    let n = 0;
    const purged: string[] = [];
    this.ctx.storage.transactionSync(() => {
      const rows = this.sql
        .exec("SELECT id, label, tags, updated_at FROM items WHERE kind = 'personalitem'")
        .toArray();
      for (const r of rows) {
        const kind = personalKindOf(r.label as string, JSON.parse(r.tags as string) as string[]);
        const cutoff = cutoffs[kind];
        if (cutoff === undefined || (r.updated_at as number) >= cutoff) continue;
        const id = r.id as string;
        purged.push(id);
        for (const [t, col] of [
          ["items", "id"],
          ["items_fts", "id"],
          ["comments", "item_id"],
          ["approvals", "item_id"],
          ["edits", "item_id"],
          ["contributions", "item_id"],
        ] as const)
          this.sql.exec(`DELETE FROM ${t} WHERE ${col} = ?`, id);
        n++;
      }
      // What the personal wiki learned from a purged note goes with it (M-02).
      this.wikiForgetSources(purged, Date.now());
      this.memForgetSources(purged);
    });
    return n;
  }

  // ---- Composite single-RPC bundles (slash cross-DO fan-out by 4x-15x) ----

  /** Replaces 4 parallel DO RPCs per brain in `seeBrains`. */
  brainSeeBundle(now: number) {
    return {
      pages: this.wikiPages(),
      config: this.brainConfig(),
      meta: this.wikiMeta(),
      health: this.wikiHealth(now),
    };
  }

  /** Replaces 10 parallel DO RPCs per brain in `/v1/brains/showcase`. */
  brainShowcaseBundle(humanIds: string[], now: number, since: number) {
    return {
      role: humanIds.length ? this.brainRoleOf(humanIds) : null,
      pages: this.wikiPages(),
      config: this.brainConfig(),
      meta: this.wikiMeta(),
      health: this.wikiHealth(now),
      members: this.brainMembers(),
      memStats: this.memStats(),
      conflicts: this.memConflicts(16),
      gaps: this.gapList("open", 30),
      changes: this.brainChangesSince(since, 20),
    };
  }

  /** Replaces 3 parallel DO RPCs per brain in `buildProfileSnapshot`. */
  brainProfileBundle(canDecide: boolean) {
    return {
      facts: this.wikiFacts({ validOnly: true, limit: 300 }),
      pending: canDecide ? this.pending(100) : [],
      gaps: this.gapList("open", 30),
    };
  }

  /** Replaces 3 parallel DO RPCs per brain in `resolveExcomBriefFromSnap`. */
  brainExcomMemBundle() {
    return {
      stats: this.memStats(),
      conflicts: this.memConflicts(16),
      timeline: this.memTimeline(60),
    };
  }

  /** Replaces 2 parallel DO RPCs per brain in `/v1/graph`. */
  brainGraphBundle(memCap: number, includeHistory: boolean, includeConflicts: boolean) {
    return {
      graph: this.memGraphSummary(memCap, includeHistory),
      conflicts: includeConflicts ? this.memConflicts(16) : [],
    };
  }

  /** Replaces 2 parallel DO RPCs per brain in `/v1/brains/changes`. */
  brainChangesBundle(since: number, limit: number) {
    return {
      rows: this.brainRecentChangesWithContext(since, limit),
      pages: this.wikiPages(),
    };
  }

  /** Single DO RPC for Memory Health & Remediation Plan diagnostics in `resolveMemoryPulse`. */
  brainMemoryHealthBundle(limit = 24) {
    return {
      stats: this.memStats(),
      units: this.memList({ limit }),
      conflicts: this.memConflicts(16),
      gaps: this.gapList("open", 20),
    };
  }

  /** Replaces 3 sequential DO RPCs (`brainRoleOf` + `brainSeeBundle` + `brainMembers`) for `/v1/brains/nav` & `/v1/brains`. */
  brainCardBundle(humanIds: string[], now: number) {
    return {
      role: humanIds.length ? this.brainRoleOf(humanIds) : null,
      pages: this.wikiPages(),
      config: this.brainConfig(),
      meta: this.wikiMeta(),
      health: this.wikiHealth(now),
      members: this.brainMembers(),
    };
  }

  /**
   * Mega-composite single DO RPC collapsing 4 sequential waves (`brainRoleOf` + `brainSeeBundle`
   * + `brainProfileBundle` + optional `brainExcomMemBundle`/`brainMemoryHealthBundle`) into 1 RPC.
   */
  brainMasterBundle(humanIds: string[], now: number, includeMem: boolean, includePending: boolean) {
    return {
      role: humanIds.length ? this.brainRoleOf(humanIds) : null,
      pages: this.wikiPages(),
      config: this.brainConfig(),
      meta: this.wikiMeta(),
      health: this.wikiHealth(now),
      facts: this.wikiFacts({ validOnly: true, limit: 300 }),
      pending: includePending ? this.pending(100) : [],
      gaps: this.gapList("open", 30),
      mem: includeMem
        ? {
            stats: this.memStats(),
            units: this.memList({ limit: 24 }),
            conflicts: this.memConflicts(16),
            timeline: this.memTimeline(60),
          }
        : null,
    };
  }

  // ---- Agent Beacon Telemetry, Threat Detections & Distilled Memory Candidates ----

  beaconIngest(input: BeaconIngestInput) {
    return beaconIngestEvents(this.sql, this.ctx.storage, input);
  }

  beaconSessions(limit = 30) {
    return beaconListSessions(this.sql, limit);
  }

  beaconSession(sessionId: string) {
    return beaconGetSession(this.sql, sessionId);
  }

  beaconFindings(limit = 50) {
    return beaconListFindings(this.sql, limit);
  }

  beaconCandidates(status?: BeaconCandidateStatus | "all", limit = 40) {
    return beaconListCandidates(this.sql, status, limit);
  }

  beaconCandidate(id: string) {
    return beaconGetCandidate(this.sql, id);
  }

  beaconCreateCandidate(input: Parameters<typeof beaconCreateCandidate>[1]) {
    return beaconCreateCandidate(this.sql, input);
  }

  beaconReviewCandidate(
    id: string,
    decision: "approved" | "rejected",
    reviewerId: string,
    memoryUnitId: string | null,
    now: number,
  ) {
    return beaconMarkCandidateReviewed(this.sql, id, decision, reviewerId, memoryUnitId, now);
  }

  brainBeaconBundle(limit = 15) {
    return beaconBrainSummary(this.sql, limit);
  }

  // ---- Centralized Enterprise Skills Engine (Isolated per Department Durable Object) ----

  private collectLiveSkillInputs(): {
    pages: LivePageBrief[];
    directives: LiveDirectiveBrief[];
    memories: {
      id: string;
      bankType: string;
      text: string;
      context: string;
      tags: string[];
      confidence: number;
    }[];
    gaps: { id: string; question: string; asks: number; status: string }[];
    beaconSessions: { sessionId: string; harness: string; title: string; eventCount: number }[];
  } {
    const pages: LivePageBrief[] = this.wikiPages()
      .filter((p) => p.status === "published")
      .slice(0, 40)
      .map((p) => ({
        id: p.id,
        title: p.title,
        type: p.type,
        revision: p.revision,
        markdown: p.markdown.slice(0, 1500),
        updatedAt: p.updatedAt,
      }));
    const dirRows = this.memList({ types: ["directive"], limit: 30 });
    const directives: LiveDirectiveBrief[] = dirRows.map((d) => ({
      id: d.id,
      title:
        (typeof d.meta?.title === "string" && d.meta.title.trim()) ||
        d.context ||
        "Standing Directive",
      text: d.text,
      active: d.status === "active",
    }));
    const memRows = this.memList({ types: ["world", "experience", "observation"], limit: 40 });
    const memories = memRows.map((m) => ({
      id: m.id,
      bankType: m.bankType,
      text: m.text,
      context: m.context,
      tags: m.tags,
      confidence: m.confidence,
    }));
    const gaps = this.gapList("open", 20).map((g) => ({
      id: g.id,
      question: g.question,
      asks: g.hits,
      status: g.status,
    }));
    const beaconSessions = beaconListSessions(this.sql, 15).map((s) => ({
      sessionId: s.sessionId,
      harness: s.harness,
      title: s.title,
      eventCount: s.eventCount,
    }));
    return { pages, directives, memories, gaps, beaconSessions };
  }

  brainSkillsBundle(
    meta: {
      brainId: string;
      brainLabel: string;
      brainType: "personal" | "team" | "account" | "global";
      restricted: boolean;
      nda: boolean;
      actorId: string;
      actorName: string;
    },
    autoMine: boolean,
    now: number,
  ) {
    const live = this.collectLiveSkillInputs();
    if (autoMine && skillCount(this.sql) === 0) {
      const drafts = mineBrainSkillDrafts(
        {
          ...meta,
          ...live,
          now,
        },
        new Set(),
        { allowAutoPublish: true },
      );
      for (const d of drafts) skillUpsert(this.sql, d);
    }

    const rawSkills = skillList(this.sql, 50);
    const skills = rawSkills.map((sk) => ({
      ...sk,
      drift: evaluateSkillDrift(sk, live.pages, live.directives, now),
    }));
    const runs = skillListRuns(this.sql, null, 15);
    const published = skills.filter((s) => s.status === "published");
    const suggested = skills.filter((s) => s.status === "suggested");
    const drifted = published.filter((s) => s.drift.drifted);
    return {
      skills,
      runs,
      counts: {
        published: published.length,
        suggested: suggested.length,
        drifted: drifted.length,
        totalInvocations: skills.reduce((n, s) => n + s.invocations, 0),
        weeklyHoursSaved: published.reduce(
          (n, s) => n + (s.repetitiveSignal.weeklyHoursSaved ?? 0),
          0,
        ),
      },
    };
  }

  brainSkillGet(idOrSlug: string, now: number) {
    const sk = skillGet(this.sql, idOrSlug);
    if (!sk) return null;
    const live = this.collectLiveSkillInputs();
    const drift = evaluateSkillDrift(sk, live.pages, live.directives, now);
    const runs = skillListRuns(this.sql, sk.id, 20);
    return {
      skill: sk,
      drift,
      runs,
      liveDirectives: live.directives.filter((d) => d.active),
    };
  }

  brainSkillsMine(
    meta: {
      brainId: string;
      brainLabel: string;
      brainType: "personal" | "team" | "account" | "global";
      restricted: boolean;
      nda: boolean;
      actorId: string;
      actorName: string;
    },
    customIdea: CustomSkillIdea | undefined,
    now: number,
  ) {
    const live = this.collectLiveSkillInputs();
    const existing = skillList(this.sql, 60);
    const existingSlugs = new Set(existing.map((s) => s.slug));
    const drafts = mineBrainSkillDrafts(
      {
        ...meta,
        ...live,
        now,
      },
      existingSlugs,
      { allowAutoPublish: false, ...(customIdea ? { customIdea } : {}) },
    );
    const created: BrainSkillRecord[] = [];
    for (const d of drafts) {
      created.push(skillUpsert(this.sql, d));
    }
    const all = skillList(this.sql, 50).map((sk) => ({
      ...sk,
      drift: evaluateSkillDrift(sk, live.pages, live.directives, now),
    }));
    return { created, skills: all };
  }

  brainSkillPublish(
    idOrSlug: string,
    opts: {
      approverId: string;
      visibility: SkillVisibility;
      version: string;
      skillMd?: string;
      evalChecks?: BrainSkillRecord["evalChecks"];
      provenance?: BrainSkillRecord["provenance"];
      soulPush: SkillSoulPushInfo;
      now: number;
    },
  ) {
    return skillPublish(this.sql, idOrSlug, opts);
  }

  brainSkillSyncDrift(
    idOrSlug: string,
    meta: {
      brainId: string;
      brainLabel: string;
      brainType: "personal" | "team" | "account" | "global";
      restricted: boolean;
      nda: boolean;
      actorId: string;
      actorName: string;
    },
    approverId: string,
    now: number,
  ) {
    const cur = skillGet(this.sql, idOrSlug);
    if (!cur) return null;
    const live = this.collectLiveSkillInputs();
    const activeDirs = live.directives.filter((d) => d.active);
    const citedIds = new Set(cur.provenance.wikiPages.map((p) => p.id));
    const refreshedPages = live.pages.filter((p) => citedIds.has(p.id));
    const pagesToUse = refreshedPages.length ? refreshedPages : live.pages.slice(0, 6);
    const nextVersion = bumpMinorVersion(cur.version);
    const nextHash = computeSourceRevisionHash(pagesToUse, activeDirs);

    // Refresh eval checks to include any new active standing directives
    const dirChecks = activeDirs.slice(0, 5).map((d) => ({
      id: `chk_dir_${d.id.slice(0, 12)}`,
      rule: `Enforce directive "${d.title}": ${d.text.slice(0, 220)}`,
      severity: "critical" as const,
      sourceRef: `directive:${d.id}`,
    }));
    const nonDirChecks = cur.evalChecks.filter((c) => !c.sourceRef.startsWith("directive:"));
    const evalChecks = [...dirChecks, ...nonDirChecks].slice(0, 8);

    const compiled = compileSkillMarkdown({
      slug: cur.slug,
      name: cur.name,
      summary: cur.summary,
      version: nextVersion,
      departmentId: cur.departmentId,
      departmentLabel: meta.brainLabel,
      visibility: cur.visibility,
      rainmakerName: cur.rainmakerName,
      sourceRevisionHash: nextHash,
      steps: [
        `Verify all latest ${meta.brainLabel} Standing Directives and updated wiki revisions before executing.`,
        `Execute "${cur.repetitiveSignal.useCaseTitle || cur.name}" with live citations and brand compliance.`,
        "Validate every critical compliance guardrail prior to returning the final output.",
      ],
      brandRules: [`Synchronized to live ${meta.brainLabel} provenance hash ${nextHash}.`],
      pages: pagesToUse,
      directives: activeDirs,
      memories: live.memories.slice(0, 5),
      gaps: live.gaps.slice(0, 3),
      evalChecks,
    });

    const nextProvenance = {
      ...cur.provenance,
      sourceRevisionHash: nextHash,
      wikiPages: pagesToUse.map((p) => ({ id: p.id, title: p.title, revision: p.revision })),
      directives: activeDirs.map((d) => ({ id: d.id, title: d.title })),
      memoryDefenseClean: compiled.memoryDefenseClean,
    };

    return skillPublish(this.sql, cur.id, {
      approverId,
      visibility: cur.visibility,
      version: nextVersion,
      skillMd: compiled.markdown,
      evalChecks,
      provenance: nextProvenance,
      soulPush: cur.soulPush ?? {
        pushedAt: now,
        targetPlatform: "Secondary Central MCP + SOUL Reservoir",
        externalId: `soul_${cur.departmentId}_${cur.slug}`,
        versionPushed: nextVersion,
        status: "synced_local_mcp",
        signatureAlg: "HMAC-SHA256",
        receiptId: `rcpt_${nextHash.slice(-10)}`,
      },
      now,
    });
  }

  brainSkillArchive(idOrSlug: string, now: number) {
    return skillArchive(this.sql, idOrSlug, now);
  }

  brainSkillExecute(
    idOrSlug: string,
    input: {
      runId: string;
      task: string;
      channel: SkillRunRecord["channel"];
      agentClient: string;
      peerHash: string;
      now: number;
    },
  ) {
    const sk = skillGet(this.sql, idOrSlug);
    if (!sk) return null;
    if (sk.status !== "published") return { notPublished: true as const };

    const live = this.collectLiveSkillInputs();
    const drift = evaluateSkillDrift(sk, live.pages, live.directives, input.now);
    const preflight = runSkillPreflightChecks(input.task, sk.evalChecks);
    const recalled = this.memRecall(
      {
        query: input.task,
        types: ["world", "experience", "observation"],
        limit: 5,
        bumpRecall: true,
      },
      input.now,
    );

    const outcome: SkillRunRecord["outcome"] = !preflight.passed
      ? "guardrail_flagged"
      : drift.drifted
        ? "drift_warning"
        : "completed";

    const recorded = skillRecordRun(this.sql, {
      id: input.runId,
      skillId: sk.id,
      channel: input.channel,
      agentClient: input.agentClient,
      taskSummary: input.task,
      evalPassed: preflight.passed,
      outcome,
      peerHash: input.peerHash,
      now: input.now,
    });

    return {
      skill: recorded?.skill ?? sk,
      run: recorded?.run ?? null,
      drift,
      preflight,
      directives: live.directives.filter((d) => d.active),
      recalledMemories: recalled.hits.map((r) => ({
        id: r.unit.id,
        bankType: r.unit.bankType,
        text: r.unit.text,
        context: r.unit.context,
        confidence: r.unit.confidence,
        score: r.finalScore,
      })),
    };
  }

  /**
   * Dev-only single-RPC idempotent seed for Living Memory, Directives, Mental Models,
   * Open Knowledge Gaps, Pending Review Proposal, Revision #2 Markdown diffs, and Agent Beacon traces.
   * Replaces ~15-25 sequential DO RPCs per brain with 1 single RPC.
   */
  async wikiSeedEnterprise(
    spec: SeedMemorySpec,
    nodeId: string,
    plane: string,
    now: number,
  ): Promise<
    | { refused: true }
    | {
        seeded: boolean;
        memoriesCreated: number;
        gapsCreated: number;
        proposalsCreated: number;
        revisionsCreated: number;
      }
  > {
    if (this.env.ENVIRONMENT !== "dev") return { refused: true };
    const DAY_MS = 86_400_000;
    const isoOffset = (daysAgo: number) => new Date(now - daysAgo * DAY_MS).toISOString();
    const GENERATED_TYPES = new Set(["decision_log", "commitments", "risk_register", "journal"]);

    let seeded = false;
    let memoriesCreated = 0;
    let gapsCreated = 0;
    let proposalsCreated = 0;
    let revisionsCreated = 0;

    const timeline = this.memTimeline(80);
    const alreadySeeded = timeline.some((u) => u.tags.includes("seed") || u.meta.seeded === true);

    if (!alreadySeeded) {
      seeded = true;
      for (const d of spec.directives) {
        this.memRetain(
          {
            bankType: "directive",
            text: d.text,
            context: d.title,
            occurredStart: isoOffset(30),
            validAt: isoOffset(30),
            sourceIds: [],
            gateNodeId: nodeId,
            authorId: "u_ceo",
            tags: ["directive", "seed"],
            confidence: 1.0,
            meta: { title: d.title, seeded: true },
          },
          now - 30 * DAY_MS,
        );
        memoriesCreated++;
      }

      const keyToUnitId = new Map<string, string>();
      for (const m of spec.memories) {
        const ts = isoOffset(m.daysAgo);
        const res = this.memRetain(
          {
            bankType: m.bankType,
            text: m.text,
            context: m.context,
            occurredStart: ts,
            validAt: ts,
            sourceIds: [],
            gateNodeId: nodeId,
            authorId: "u_head_bid",
            tags: [...(m.tags ?? []), "seed"],
            resolveEntities: true,
            confidence: m.confidence ?? 0.88,
            causedByUnitId: m.causedByKey ? (keyToUnitId.get(m.causedByKey) ?? null) : null,
            causalRelation: m.causedByKey ? "caused_by" : null,
            autoSupersede: false,
            meta: { ...(m.meta ?? {}), seeded: true },
          },
          now - m.daysAgo * DAY_MS,
        );
        if (m.key) keyToUnitId.set(m.key, res.unit.id);
        memoriesCreated++;
      }

      for (const mm of spec.mentalModels) {
        this.memRetain(
          {
            bankType: "mental_model",
            text: mm.question,
            context: mm.name,
            occurredStart: isoOffset(1),
            validAt: isoOffset(1),
            sourceIds: [],
            gateNodeId: nodeId,
            authorId: "u_ceo",
            tags: ["mental_model", "seed"],
            confidence: 0.92,
            meta: { name: mm.name, question: mm.question, seeded: true },
          },
          now - DAY_MS,
        );
        memoriesCreated++;
      }

      try {
        this.memConsolidate(now);
      } catch {
        // consolidation best-effort during seed
      }
    }

    const existingGaps = this.gapList("open", 5);
    if (existingGaps.length === 0) {
      for (const g of spec.gaps) {
        for (let i = 0; i < g.asks; i++) {
          this.gapRecord(g.question, now - (g.asks - i) * DAY_MS);
        }
        gapsCreated++;
      }
    }

    if (spec.pendingProposal) {
      const prop = spec.pendingProposal;
      const existingPending = this.pending(20);
      const existingPages = this.wikiPages();
      const hasSeedProposal =
        existingPending.some((p) => p.label === prop.title) ||
        existingPages.some((p) => p.id === prop.pageId);
      if (!hasSeedProposal) {
        try {
          const res = await this.wikiPropose(
            {
              kind: "wiki_ingest",
              title: prop.title,
              origin: "human",
              rationale: prop.rationale,
              findingKey: null,
              sources: [],
              facts: [],
              invalidate: [],
              confirm: [],
              archive: [],
              reingest: [],
              pages: [
                {
                  pageId: prop.pageId,
                  type: prop.pageType,
                  title: prop.title,
                  baseRevision: null,
                  markdown: prop.markdown,
                },
              ],
            },
            "u_consultant",
            now - 2 * DAY_MS,
            { plane, autoAccept: false },
          );
          if (res.ok && res.created) proposalsCreated++;
        } catch {
          // proposal seed best-effort
        }
      }
    }

    if (spec.revisions?.length) {
      const pages = this.wikiPages();
      const eligible = pages
        .filter(
          (p) => p.status === "published" && p.origin === "seed" && !GENERATED_TYPES.has(p.type),
        )
        .sort((a, z) => a.id.localeCompare(z.id));
      for (const rev of spec.revisions) {
        const target = rev.pageId ? eligible.find((p) => p.id === rev.pageId) : eligible[0];
        if (target?.revision !== 1) continue;
        let nextMd = target.markdown;
        if (rev.replace && nextMd.includes(rev.replace[0])) {
          nextMd = nextMd.replace(rev.replace[0], rev.replace[1]);
        }
        nextMd = `${nextMd.trimEnd()}\n${rev.appendLines.join("\n")}\n`;
        const out = this.wikiSeedRevision(target.id, nextMd, rev.actor, now - rev.daysAgo * DAY_MS);
        if (out.updated) revisionsCreated++;
      }
    }

    // Idempotent Agent Beacon seed (cross-harness sessions, threat findings, review candidates)
    if (spec.beaconSessions?.length) {
      const existingBeacon = beaconListSessions(this.sql, 50);
      const existingIds = new Set(existingBeacon.map((s) => s.sessionId));
      for (const bses of spec.beaconSessions) {
        if (existingIds.has(bses.sessionId)) continue;
        const baseMs = now - bses.hoursAgo * 3_600_000;
        const events = bses.events.map((ev, idx) => ({
          ...ev,
          sessionId: bses.sessionId,
          harness: bses.harness,
          repository: bses.repository ?? null,
          branch: bses.branch ?? null,
          sequence: idx + 1,
          timestamp: new Date(baseMs + idx * 45_000).toISOString(),
        }));
        beaconIngestEvents(this.sql, this.ctx.storage, {
          sessionId: bses.sessionId,
          harness: bses.harness,
          title: bses.title,
          repository: bses.repository ?? null,
          branch: bses.branch ?? null,
          authorId: bses.authorId ?? "u_consultant",
          events,
          now: baseMs + events.length * 45_000,
          seeded: true,
        });
      }
    }

    if (spec.beaconCandidates?.length) {
      const existingCands = beaconListCandidates(this.sql, "all", 50);
      const existingCandIds = new Set(existingCands.map((c) => c.id));
      for (const cand of spec.beaconCandidates) {
        if (existingCandIds.has(cand.id)) continue;
        beaconCreateCandidate(this.sql, {
          id: cand.id,
          sessionId: cand.sessionId ?? null,
          harness: cand.harness,
          kind: cand.kind,
          title: cand.title,
          applicability: cand.applicability,
          body: cand.body,
          tags: cand.tags,
          evidenceEventIds: cand.evidenceEventIds,
          confidence: cand.confidence,
          authorId: cand.authorId ?? "u_consultant",
          now: now - cand.hoursAgo * 3_600_000,
          seeded: true,
        });
      }
    }

    return { seeded, memoriesCreated, gapsCreated, proposalsCreated, revisionsCreated };
  }
}
