// Scoped Personal Access Tokens (PATs) for CLI, scripts, CI/CD, and local stdio MCP bridges.
// Raw tokens are NEVER stored: only their SHA-256 hash and a non-secret display hint live in
// TenantPolicy SQLite. Kept outside SNAPSHOT_TABLES so a backup restore can never resurrect a
// revoked token. Erased on GDPR right-to-erasure (`erasePrincipal`).

export const API_TOKEN_SCOPES = [
  "secondary.read",
  "secondary.contribute",
  "secondary.personal.write",
  "secondary.mcp",
] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

export interface ApiTokenRow {
  id: string;
  principalId: string;
  email: string;
  persona: string | null;
  label: string;
  hint: string;
  scopes: ApiTokenScope[];
  createdAt: number;
  expiresAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface VerifiedApiToken {
  id: string;
  principalId: string;
  email: string;
  persona: string | null;
  scopes: ApiTokenScope[];
}

const MAX_ACTIVE_TOKENS = 10;
const LAST_USED_THROTTLE_MS = 60_000;

const parseScopes = (raw: unknown): ApiTokenScope[] => {
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is ApiTokenScope =>
        typeof x === "string" && (API_TOKEN_SCOPES as readonly string[]).includes(x),
    );
  } catch {
    return [];
  }
};

const toRow = (r: Record<string, SqlStorageValue>): ApiTokenRow => ({
  id: r.id as string,
  principalId: r.principal_id as string,
  email: r.email as string,
  persona: (r.persona as string | null) ?? null,
  label: r.label as string,
  hint: r.hint as string,
  scopes: parseScopes(r.scopes_json),
  createdAt: r.created_at as number,
  expiresAt: r.expires_at as number,
  lastUsedAt: (r.last_used_at as number | null) ?? null,
  revokedAt: (r.revoked_at as number | null) ?? null,
});

export class ApiTokenStore {
  private readonly sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.sql = sql;
  }

  init(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS api_tokens (
        id TEXT PRIMARY KEY,
        principal_id TEXT NOT NULL,
        email TEXT NOT NULL,
        persona TEXT,
        label TEXT NOT NULL,
        hint TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        scopes_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        last_used_at INTEGER,
        revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_api_tokens_principal ON api_tokens(principal_id);
      CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash);
    `);
  }

  list(principalId: string): ApiTokenRow[] {
    return this.sql
      .exec(
        "SELECT id, principal_id, email, persona, label, hint, scopes_json, created_at, expires_at, last_used_at, revoked_at FROM api_tokens WHERE principal_id = ? ORDER BY created_at DESC",
        principalId,
      )
      .toArray()
      .map(toRow);
  }

  create(input: {
    id: string;
    principalId: string;
    email: string;
    persona: string | null;
    label: string;
    hint: string;
    tokenHash: string;
    scopes: ApiTokenScope[];
    now: number;
    expiresAt: number;
  }): { ok: true; row: ApiTokenRow } | { ok: false; code: "too_many" } {
    const active = this.sql
      .exec(
        "SELECT COUNT(*) AS n FROM api_tokens WHERE principal_id = ? AND revoked_at IS NULL AND expires_at > ?",
        input.principalId,
        input.now,
      )
      .one().n as number;
    if (active >= MAX_ACTIVE_TOKENS) return { ok: false, code: "too_many" };

    this.sql.exec(
      `INSERT INTO api_tokens (id, principal_id, email, persona, label, hint, token_hash, scopes_json, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.principalId,
      input.email.toLowerCase(),
      input.persona,
      input.label,
      input.hint,
      input.tokenHash,
      JSON.stringify(input.scopes),
      input.now,
      input.expiresAt,
    );
    return {
      ok: true,
      row: {
        id: input.id,
        principalId: input.principalId,
        email: input.email.toLowerCase(),
        persona: input.persona,
        label: input.label,
        hint: input.hint,
        scopes: input.scopes,
        createdAt: input.now,
        expiresAt: input.expiresAt,
        lastUsedAt: null,
        revokedAt: null,
      },
    };
  }

  /** Verify a hashed bearer token. Returns null if unknown, revoked, or expired. */
  verify(tokenHash: string, now: number): VerifiedApiToken | null {
    const r = this.sql
      .exec(
        `SELECT id, principal_id, email, persona, scopes_json, last_used_at
         FROM api_tokens
         WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
        tokenHash,
        now,
      )
      .toArray()[0];
    if (!r) return null;
    const last = (r.last_used_at as number | null) ?? 0;
    if (now - last >= LAST_USED_THROTTLE_MS) {
      this.sql.exec("UPDATE api_tokens SET last_used_at = ? WHERE id = ?", now, r.id as string);
    }
    return {
      id: r.id as string,
      principalId: r.principal_id as string,
      email: r.email as string,
      persona: (r.persona as string | null) ?? null,
      scopes: parseScopes(r.scopes_json),
    };
  }

  revoke(principalId: string, id: string, now: number): boolean {
    const res = this.sql.exec(
      "UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND principal_id = ? AND revoked_at IS NULL",
      now,
      id,
      principalId,
    );
    return res.rowsWritten > 0;
  }

  revokeAll(principalId: string, now: number): number {
    const res = this.sql.exec(
      "UPDATE api_tokens SET revoked_at = ? WHERE principal_id = ? AND revoked_at IS NULL",
      now,
      principalId,
    );
    return res.rowsWritten;
  }

  /** GDPR erasure: delete every token row belonging to this principal or email. */
  erasePrincipal(principalId: string, email?: string): number {
    const a = this.sql.exec("DELETE FROM api_tokens WHERE principal_id = ?", principalId);
    const b = email
      ? this.sql.exec("DELETE FROM api_tokens WHERE email = ?", email.toLowerCase())
      : { rowsWritten: 0 };
    return a.rowsWritten + b.rowsWritten;
  }

  /** Dev reseed cleanup. */
  clearAll(): void {
    this.sql.exec("DELETE FROM api_tokens");
  }
}
