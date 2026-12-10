// Values that are not in wrangler.jsonc (secrets and local-only vars), so `wrangler types` cannot see them.
interface Env {
  /** Secret. Required by POST /v1/admin/seed. */
  SEED_TOKEN?: string;
  /** Secret (at least 32 characters). Required by POST /v1/admin/bootstrap in non-dev environments. */
  BOOTSTRAP_TOKEN?: string;
  /** Secret (at least 32 characters). Shared with workers/mcp to verify signed internal calls. */
  INTERNAL_HMAC_KEY?: string;
  /** Vars. Key id of INTERNAL_HMAC_KEY (default k1) and, during a rotation, the previous key and its id (default k0). */
  INTERNAL_HMAC_KID?: string;
  INTERNAL_HMAC_KEY_PREVIOUS?: string;
  INTERNAL_HMAC_KID_PREVIOUS?: string;
  /** Secret (at least 32 characters). Held by this worker only: signs the proof of a generated brief (N-04). Without it no proof is minted and no brief can be saved. */
  BRIEF_PROOF_KEY?: string;
  /** Secret (at least 32 characters). Shared with workers/ops only, never with the MCP worker. Signs the full export, restore and retention calls. */
  OPS_HMAC_KEY?: string;
  OPS_HMAC_KID?: string;
  OPS_HMAC_KEY_PREVIOUS?: string;
  OPS_HMAC_KID_PREVIOUS?: string;
  CONNECTOR_HMAC_KID?: string;
  CONNECTOR_HMAC_KEY_PREVIOUS?: string;
  CONNECTOR_HMAC_KID_PREVIOUS?: string;
  /** Secrets (at least 32 characters). Authenticate this worker to workers/audit. */
  AUDIT_KEY_API?: string;
  AUDIT_KEY_READ?: string;
  /** Secret (at least 32 characters). Keys the pseudonyms that replace a person's id on erasure. */
  PSEUDONYM_KEY?: string;
  /** Secret (at least 32 characters). Lets this worker ask workers/audit to pseudonymise receipts. */
  AUDIT_KEY_ERASE?: string;
  /** Local-dev only. Honoured for localhost hosts in ENVIRONMENT=dev. */
  DEV_AUTH_BYPASS_EMAIL?: string;
  /** Var. `access` (default), `entra` or `both`: which identity sources are accepted. */
  AUTH_MODE?: string;
  /** Vars. Entra ID app registration (GUIDs). Entra sign-in is off unless all three are set. */
  ENTRA_TENANT_ID?: string;
  ENTRA_CLIENT_ID?: string;
  /** Secret. The Entra app client secret. */
  ENTRA_CLIENT_SECRET?: string;
  /** Secret (at least 32 characters). Bearer token Entra presents to /scim/v2. SCIM is off without it. */
  SCIM_TOKEN?: string;
  /** Var. Tenant that owns the SCIM directory and pre-login state. Defaults to DEFAULT_TENANT_ID. */
  SCIM_TENANT_ID?: string;
  /** Var. "yes" lets Entra B2B guests sign in. Default: guests are refused. */
  ENTRA_ALLOW_GUESTS?: string;
  /** Var. Comma separated emails whose Access/MCP identity may use an Entra-bound principal. */
  ACCESS_LINKED_EMAILS?: string;
  /** Secret (at least 32 characters). Shared with workers/connector: signs calls in both directions. */
  CONNECTOR_HMAC_KEY?: string;
  /** Secret. Anthropic API key. Unset means the AI processor is off ("AI processor not configured"). */
  ANTHROPIC_API_KEY?: string;
  /** Var. Explicit enable: the AI processor is off unless this is "true" (or yes, 1, on). */
  AI_ENABLED?: string;
  /** Var. Must be exactly "approved" (the Anthropic processor contract is signed off) before any AI call. */
  AI_PROCESSOR_CONTRACT?: string;
  /** Var. Model id. Default claude-sonnet-5-5. */
  AI_MODEL?: string;
  /** Var. Tokens per tenant per UTC day. Default 200000. */
  AI_DAILY_TOKEN_BUDGET?: string;
  /** Var. Tokens per person per UTC day. Default 40000. */
  AI_USER_DAILY_TOKEN_BUDGET?: string;
  /** Var. Per-attempt timeout in ms. Default 30000. */
  AI_TIMEOUT_MS?: string;
  /** Var. "off" stops wiki jobs from scheduling Durable Object alarms (jobs then run through POST /v1/wiki/:ws/run). */
  WIKI_ALARMS?: string;
  /** Dev only: "off" stops the synthetic wiki seed (tests set it). */
  WIKI_SEED?: string;
  /** Var. Wiki searches per person and minute (default 30), and wiki writes per person and minute (default 30). */
  WIKI_SEARCH_PER_MIN?: string;
  WIKI_WRITE_PER_MIN?: string;
  /** Secret (at least 32 characters). Encrypts external MCP connector credentials at rest (AES-GCM-256). */
  MCP_CRED_KEY?: string;
  /** Secret/Var. Optional comma-separated allowlist of emails permitted to access this deployment (fail-closed 403 for all others). */
  ALLOWED_EMAILS?: string;
  /** Secret. Optional JSON map of bootstrap roles/memberships provisioned once on first sign-in when a principal has no roles yet. */
  BOOTSTRAP_GRANTS?: string;
  /** Secret. Optional GitHub read-only token for repo Markdown change inspection (falls back to public API when unset). */
  GITHUB_TOKEN?: string;
  /** Var. "true" enforces strict department-only isolation (zero cross-department shells, no everyone-reader on departments). */
  STRICT_DEPARTMENT_ISOLATION?: string;
  /** Var. Optional external Soul / Rain Skills Platform webhook origin (e.g. https://skills.soul.example) for signed soul.skill.v1 push. */
  SOUL_PLATFORM_URL?: string;
  /** Secret. Optional HMAC-SHA256 signing key for outbound Soul / Rain Skills Platform pushes. */
  SOUL_PLATFORM_SECRET?: string;
}
