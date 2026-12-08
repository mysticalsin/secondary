# HANDOFF

## Live Cloudflare `dev` Update: Rust WebAssembly Core (`@secondary/rust-core`) + Agent Beacon Integration (2026-12-08)

Delivered two consecutive upgrades together, verified end to end across Rust `cargo test`, Vitest, and real multi-worker live E2E (`18/18` routes `200 OK`), and deployed live to Cloudflare:

- `secondary-api-dev`: Version `70b5e84a-1d9c-46ea-91bf-a944a6ef5363` (`40` newly uploaded SPA assets including `BeaconHub-d42UffCH.js`, compiled Rust WASM bundled inside `2732.01 KiB` Worker, `38 ms` startup, all `12` secrets intact).
- `secondary-mcp-dev`: Version `1283fbe4-96e5-4d0b-9f87-cef37cc2f9d8` (`33` OAuth MCP tools, all `3` secrets intact, live `/health` `200`).

- **Rust WebAssembly Edge Acceleration (`packages/rust-core`, `workers/api/src/lib/{rust,fast-cache}.ts`, `workers/api/src/workspace.ts`, `apps/web/src/lib/swr.ts`):**
  - Built zero-dependency `@secondary/rust-core` compiled to `wasm32-unknown-unknown` (`wasm/secondary_core.wasm`, `64.5 KiB`) and imported statically inside Cloudflare Workers as `CompiledWasm` (preserving strict browser CSP with zero `unsafe-eval`).
  - Offloaded 7 hot-path kernels to native Rust WASM (`rust_engine_version = 100`): exact Unicode `pg_trgm` trigram similarity (`trigram_similarity`), dense f32 cosine similarity (`cosine_f32`), O(N^2) damped force-directed Knowledge Graph layout (`force_layout`), 4-axis Memory Health scoring (`score_memory_health`), ExCom Exposure Radar scoring (`score_exposure`), line-level LCS diff (`lcs_diff_u32`), and OWASP LLM01 invisible/bidi Unicode smuggling scanning (`scan_invisible_smuggling`).
  - Added single-wave composite Durable Object RPCs (`Workspace.brainCardBundle`, `Workspace.brainMasterBundle`), per-principal tenant-epoch-invalidated isolate fast-cache (`workers/api/src/lib/fast-cache.ts`), edge-precomputed `fx`/`fy` graph coordinates (0ms initial paint in `KnowledgeGraphCanvas.tsx`), and per-tab `sessionStorage` SWR instant paint.
  - Cold Adaptive Home dropped from `2003 ms` to `798 ms` (`44 ms` warm isolate cache); Sidebar Nav dropped from `976 ms` to `430 ms`; Federated Knowledge Graph (190 nodes, 259 edges) runs in `298 ms`.
- **Agent Beacon Integration (`Asymptote-Labs/agent-beacon` MIT pattern adapted for Secondary):**
  - **Threat Detection Engine (`workers/api/src/beacon/threat-rules.ts`, `workers/api/src/mcp-hub/routes.ts`):** 11 deterministic OWASP LLM01 / MITRE ATLAS AML.T0051 rules including Rust WASM Unicode Tag/Bidi/ZWSP smuggling, MCP poisoned tool description detection (wired directly into External MCP Hub `defaultToolPolicy` auto-deny + `presentConnection` `poisonWarnings` + `McpHub.tsx` alerts), covert action / decode-and-execute / markdown-image exfiltration, and ordered multi-step `secret-read-then-egress` & `denied-then-executed` correlation.
  - **Durable Object Telemetry, Review-Gated Memory Loop & Portable `SKILL.md` Compiler (`workers/api/src/beacon/{store,routes}.ts`, `workers/api/src/workspace.ts`):** Per-brain SQLite tables (`beacon_sessions`, `beacon_events`, `beacon_findings`, `beacon_candidates`) covered by GDPR M-02 wipe/pseudonymise and Memory Defense secret scrubbing on ingress. Full closed loop: `POST /brains/:id/beacon/ingest` -> trace replay -> `POST .../distill` -> **interactive-human-only** `POST .../candidates/:cid/review` (strictly `403` for PAT/MCP, requires `decide` rights + `audit()` receipt) -> auto-retains into Living Memory -> `GET .../skills/:memoryId` compiles scrubbed `.agents/skills/<slug>/SKILL.md` (with `filterReadableUnits` source-ACL check).
  - **Dedicated `/beacon` Console, Remote OAuth MCP (33 Tools), `@secondary/cli` & Bundled Skills (`apps/web/src/views/beacon/BeaconHub.tsx`, `MemoryTab.tsx`, `workers/mcp/src/tools.ts`, `packages/cli/src/{cli,client,stdio-mcp}.ts`, `.agents/skills/`):**
    - Lazy-loaded `/beacon` (`BeaconHub`, `24.49 kB` / `6.72 kB` gzip; `G then T` chord + Sidebar hover prefetch) with Sessions & Trace Replay, Review-Gated Learning Queue, Threat Detections & Live Rust WASM Scanner/Ingestor, and Harness Setup. Added 1-click **SKILL.md** export directly on every Living Memory unit in `MemoryTab.tsx`.
    - Added 3 Remote OAuth MCP tools (`beacon_sessions`, `beacon_distill_candidate`, `beacon_promote_skill`; 33 tools total, mirrored in `secondary mcp serve`), CLI commands (`secondary beacon sessions|scan|push`, `secondary memory skill`), 3 portable repo skills under `.agents/skills/secondary-memory-{recall,distill,promote}/SKILL.md`, and idempotent Synthetic Seed v4 (`WIKI_SEED_VERSION = 4`) populating 5 cross-harness sessions (Claude Code, Cursor, Codex, OpenCode, Gemini CLI), 3 threat findings, and 4 review candidates.
- **Verification Passed:**
  - Rust `cargo test` (`5/5`), `@secondary/rust-core` Vitest (`6/6`), Biome 0 errors/0 warnings, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `node scripts/assert-eu.mjs dev`.
  - Tests: `@secondary/contracts`, `@secondary/fixtures` (zero PII), `@secondary/cli`, `@secondary/web` (`14/14` files, `128/128` tests), `@secondary/mcp` (`12/12` files, `106/106` tests), `@secondary/api` (`7/7` suites, `70/70` tests including `beacon.test.ts` `5/5`, `security.test.ts`, `security-hardening.test.ts`).
  - Live multi-worker E2E smoke test (`dev-all.mjs --no-build`): `18/18` routes `200 OK` verifying `rustWasmActive: true` (`version: 100`), `5` Beacon sessions, `3` threat findings, and `4` review candidates.

## Live Cloudflare `dev` Update: Main Page Visual Polish & Memory Health Remediation Plan (2026-12-07)

Shipped and deployed live to `secondary-api-dev` (Version `745ce78c-43b3-45d8-8d64-c313f86f9a4d`, 39 newly uploaded SPA assets, all 12 secrets including `ALLOWED_EMAILS` & `BOOTSTRAP_GRANTS` intact):

- **Main Page Visual Clarity, Theme Contrast & Information Hierarchy (`apps/web/src/styles/{tokens,showcase}.css`, `views/home/Home.tsx`, `agent/AdaptiveLeaves.tsx`):**
  - Defined previously missing `--surface`, `--muted`, and `--accent` semantic token aliases in `tokens.css` for both light and dark themes.
  - Refactored `.adaptive-home .icard` to crisp, clean theme-native elevated cards (eliminating dark `#1e1e22` blocks colliding with light-mode text and glaring inner white boxes), while wrapping dark-calibrated v5 SVG charts (`.dc`, `.bs`, `.act`, `.fn-svg`) in clean rounded dark chart wells so strokes stay razor sharp.
  - Defined crisp `.ag-feed-list`, `.ag-feed-item`, and `.ag-feed-top` card styles (eliminating unstyled HTML bullet lists in `ExcomBrief` and `MemoryPulse`) and hardened dark-card inner contrast on `/agent` and Insights cards.
  - Streamlined `Home.tsx`: removed the redundant hero search bar (already in topbar + `Cmd/Ctrl+K`), capped default `Your Brains` display to top 8 prioritized brains with color-coded health pills and a **Show all N** toggle, and trimmed `Recent Changes` to top 6 rows with a direct **Visual MD Diffs** link.
- **End-to-End 4-Axis Memory Health Score & Interactive Remediation Plan (`workers/api/src/workspace.ts`, `workers/api/src/agent/data.ts`, `packages/contracts/src/agent-ui/planner.ts`, `apps/web/src/agent/{resolve,AdaptiveLeaves}.tsx`, `views/brains/MemoryTab.tsx`):**
  - Added single-RPC `Workspace.brainMemoryHealthBundle()` and upgraded `resolveMemoryPulse` (`GET /v1/agent/data/memory-pulse`) to scan up to 14 prioritized admitted brains via `mapBatchedSettled(..., 8, ...)`, strictly source-ACL filter every unit and conflict pair, compute a 4-axis **Memory Health** score (`consistency`, `consolidation`, `corroboration`, `coverage`, 0-100%, `threshold: 75`), and generate a prioritized **Memory Remediation Plan** (`conflicts`, `consolidate`, `corroborate`, `gaps`, `directives`, `bootstrap`) with estimated `+N pts` recovery impact.
  - Promoted `MemoryPulse` into the top flagship 2-column row alongside `ExcomBrief` on the `executive` Home lens (`planner.ts`), displaying the live health gauge, 4 dimension progress bars, numbered prioritized remediation steps, 1-click live **`Consolidate now`** execution (`POST /v1/brains/:id/memory/consolidate` + SWR/resolve cache refresh + toast), and direct deep links to resolve contradictions/gaps/directives.
  - Added a matching per-brain **Memory Health & Remediation Plan** card directly inside each brain's `MemoryTab.tsx`.
- **Verification Passed:**
  - Biome 0 errors/0 warnings, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `node scripts/assert-eu.mjs dev`, zero em dashes in diff.
  - Tests: `@secondary/contracts`, `@secondary/web` 14/14 files (`127/127` tests including new Memory Health + 1-click Remediation Plan consolidation test), `@secondary/fixtures` (`23/23`, zero PII), `@secondary/api` (`31/31` across `adaptive-genui`, `memory-engine`, `showcase-graph-changes`, `security-hardening`).
  - Live multi-worker E2E smoke test (`dev-all.mjs --no-build`): `14/14` routes `200 OK`, verifying live seeded `/v1/agent/data/memory-pulse` returns `58%` (`degraded`, `needsRemediation: true`, `6` remediation steps) in `218 ms`.

## Live Cloudflare `dev` Stability & Access Gate Hardening (2026-12-07)

Hardened end-to-end runtime stability and access diagnostics across `secondary-api-dev` (Version `3295ea20-d55f-4912-b826-7db378f4c4c9`) and `secondary-mcp-dev` (Version `6a27db8e-ccd8-43bf-a838-574d00379e5b`):

- **Zero-Cascade Frontend Access Gate & Route-Reset ErrorBoundary (`apps/web/src/state.tsx`, `components/Shell.tsx`, `components/ErrorBoundary.tsx`, `styles/showcase.css`):**
  - `Shell` now waits for `/v1/me` to settle before mounting `Sidebar`, `ElevationBanner`, and route views, preventing 7+ cascading `403`/`401` errors across the UI when an uninvited or expired account hits the SPA.
  - Added a calm `AccessGate` screen displaying the verified `signedInAs` email (echoed ONLY on cryptographically verified interactive `403` responses, never on `401` or PAT/MCP), plus **Retry** and 1-click **Sign out & switch account** (`/cdn-cgi/access/logout`).
  - Keyed `<ErrorBoundary key={loc.pathname}>` so navigating to another route automatically resets any isolated view error.
- **Canonical Gmail Allowlist & Bootstrap Matching (`workers/api/src/auth.ts`, `workers/mcp/src/access.ts`):**
  - Added `canonicalAllowEmail` normalizing Gmail dotless/`+tag` aliases (`gmail.com` / `googlemail.com`) in `ALLOWED_EMAILS` and `BOOTSTRAP_GRANTS` while keeping corporate domains strictly literal.
  - Guarded `ensureWikiSeed` in `auth.ts` so a transient seed error can never block authentication.
- **10x+ Subrequest Fan-Out Reduction & Fault Isolation (`workers/api/src/workspace.ts`, `lib/batch.ts`, `wiki/seed-memory.ts`, `wiki/routes.ts`, `brains/{open,shared,routes,showcase,graph-api,changes}.ts`, `agent/{turn,profile,excom}.ts`):**
  - Added 7 single-RPC composite Durable Object methods on `Workspace` (`brainSeeBundle`, `brainShowcaseBundle`, `brainProfileBundle`, `brainExcomMemBundle`, `brainGraphBundle`, `brainChangesBundle`, `wikiSeedEnterprise`) paired with bounded-concurrency `mapBatched` / `mapBatchedSettled` (8-10 concurrent RPCs max) so no route triggers unbatched 500+ DO RPC storms or fails completely if one workspace glitches.
- **Verification Passed:**
  - Biome 0 errors/0 warnings, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `node scripts/assert-eu.mjs dev`.
  - Tests: `@secondary/web` 14/14 files (127/127 tests), `@secondary/mcp` 12/12 files (105/105 tests), `@secondary/fixtures` 23/23 (zero PII), `@secondary/api` (`security-hardening` 14/14, `showcase-graph-changes`, `wiki-seed`, `adaptive-genui`, `enterprise-features`, `auth`, `brains-core` - 97/97 tests).
  - Real local multi-worker E2E smoke test (`dev-all.mjs --no-build`): `200 OK` across all 13 routes spanning 62 open brains, 12 departments, 433 use cases, 140 memories, 215 entities, 190 graph nodes (27 cross-brain bridges), and 344 Markdown changes (117 edits).
  - Live Cloudflare verification: all secrets intact (`ALLOWED_EMAILS`, `BOOTSTRAP_GRANTS`), `302` Access enforcement on `secondary-api-dev`, `200` on `secondary-mcp-dev/health`.

## Live Cloudflare `dev` Update: Department & 433-Use-Case Showcase, Hindsight Knowledge Graph Explorer, Visual Markdown Diffs & Repo Tracker, Seed v3 (2026-12-07, GitHub not pushed)

Shipped and deployed live to `secondary-api-dev` (Version `f881a82b-4ee4-4963-9357-0084ac050377`, 89 SPA assets including 39 newly uploaded chunks, all 12 secrets including `ALLOWED_EMAILS` & `BOOTSTRAP_GRANTS` preserved):

- **Department Brains & 433-Use-Case Enterprise Showcase (`workers/api/src/brains/showcase.ts`, `apps/web/src/views/brains/Directory.tsx`, `styles/showcase.css`):**
  - Added fail-closed `GET /v1/brains/showcase` organizing all 12 departments (5 Business Lines + 7 Corporate Functions), nested Circle Brains, Strategic Accounts, Company Global, Personal Brain, live Living Memory / Entity / Directive / Conflict / Gap / Recent `.md` update counts, all 433 Governance Use Cases (with Discover -> Deployed maturity bars and live drill-down via `GET /v1/governances/:id`), and a Live Zero-Trust Security Posture bar (strictly zero-trace NDA isolation, zero counts for locked circles).
- **Hindsight-Grade Enterprise Knowledge Graph Explorer (`workers/api/src/brains/graph-api.ts`, `gaps.ts`, `memory/store.ts`, `apps/web/src/views/graph/{KnowledgeGraphCanvas,GraphExplorer}.tsx`, `views/brains/GraphTab.tsx`):**
  - Added fail-closed cross-brain `GET /v1/graph` (plus upgraded `/v1/brains/:id/graph?includeMemory=1`) with first-class `directive` nodes, live `contradicts` edges, bi-temporal `asOf` time travel + `includeHistory=1`, and automatic `cross_brain_entity` bridges computed strictly over caller-admitted brains.
  - Built zero-dependency interactive SVG graph (`KnowledgeGraphCanvas`) with 3 layout modes (`Force Cluster`, `Department Rings`, `Temporal Flow`), pan/zoom/node dragging, 7 Hindsight node shapes, 7 typed edge styles (pulsing conflicts, causal arrows, cyan cross-brain bridges), bi-temporal time-travel slider, 1-click multi-hop **Trace Causal Chain** (`/memory/causal/:unitId`), Export JSON, and accessible Table view; mounted at `/graph` (`G then G`) and inside every brain's Graph tab.
- **Visual Markdown Diff Studio & GitHub Repo `.md` Tracker (`workers/api/src/brains/{changes,store}.ts`, `apps/web/src/components/VisualMarkdownDiff.tsx`, `views/changes/ChangesPage.tsx`, `views/brains/{Versions,PageView,Extras}.tsx`, `views/wiki/WikiDiff.tsx`):**
  - Added source-ACL-filtered `GET /v1/brains/changes` and interactive-only SSRF-proof `GET /v1/brains/repo-changes` (strict `owner/repo` regex, hardcoded `api.github.com`, `redirect: "error"`, author emails stripped, `.md`/`.mdx` only, `403` for PAT/MCP).
  - Built `VisualMarkdownDiff` supporting **Unified** and **Side-by-Side Split** diffs with line numbers and inline word-level change highlighting; wired across `/changes` (`G then C`, with Brain `.md` History + live GitHub Repo `.md` Commits tabs), `Versions.tsx` (with arbitrary **Compare rev A vs rev B** studio), `ActivityPage`, `WikiDiff`, and `PageView.tsx` (with live **Update .md** modal + diff preview).
- **Expanded 14-Brain Synthetic Seed (`WIKI_SEED_VERSION = 3`, `workers/api/src/wiki/{seed-memory,seed-content,seed,store}.ts`):**
  - Expanded enterprise seed to 14 brains across all major departments (`core`, `c_bid`, `c_sales`, `a_acme`, `c_delivery`, `c_eng`, `d_af`, `d_hr`, `d_it`, `d_sia`, `d_lbc`, `d_eleven`, `d_mkt`, `d_sus`) with shared cross-brain entities, causal chains, unresolved conflicts, ExCom decisions, and deterministic idempotent rev-2 `.md` diffs with dates via dev-only `wikiSeedRevision`.
- **Verification Passed:** Biome 0 errors/0 warnings, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `node scripts/assert-eu.mjs dev`, `@secondary/fixtures` + zero-PII scan, `@secondary/web` (14/14 files, 126/126 tests), `showcase-graph-changes.test.ts` (4/4), `wiki-seed.test.ts` (19/19), `security-hardening.test.ts` (13/13), `adaptive-genui.test.ts` (4/4), plus live Cloudflare `302` Access probes on `/brains`, `/graph`, `/changes`, `/excom`, `/v1/brains/showcase`, `/v1/graph`, `/v1/brains/changes`.

## Live Cloudflare `dev` Update: Enterprise Synthetic Seed v2 + Fail-Closed `ALLOWED_EMAILS` & `BOOTSTRAP_GRANTS` (2026-12-07, GitHub not pushed)

Added realistic synthetic enterprise seed data across Living Memory, ExCom Decisions (including an active drifting decision), unresolved Truth Conflicts, Standing Mental Models, Directives, Knowledge Gaps, and Pending Review Proposals, alongside a zero-PII-in-git runtime allowlist and first-login role bootstrapper, and redeployed live to Cloudflare (`294885a27b3cc0a1cbe5d0ccbe38de4f`):

- **Rich Synthetic Enterprise Data (`workers/api/src/wiki/seed-memory.ts`, `seed-content.ts`, `seed.ts`, `workspace.ts`):**
  - Bumped `WIKI_SEED_VERSION = 2` so existing `dev` tenants automatically and idempotently populate rich fictional data on next authenticated request across `core`, `c_bid`, `a_acme`, `c_delivery`, and `c_eng` (skipping already-seeded memories by `"seed"` tag and existing proposals/pages so user writes stay safe; `Workspace.seed(..., reset=true)` also clears `MEMORY_TABLES`).
  - Seeds Standing Directives, 3-hop Causal Chains, Consolidated Observations, Standing Mental Models, 3 ExCom Decisions in `core` (1 deliberately drifting `16%` vs `21%` margin floor update), 2 live unresolved Truth Conflicts in `c_bid` (Tier-1 SLA `30 days` vs `15 days`, Bid floor `420k EUR` vs `485k EUR`), single-source claims for Blind Spots, unanswered Knowledge Gaps, and 2 Pending Human Review Proposals (authored by synthetic `u_consultant`) for `/waiting`.
- **Fail-Closed `ALLOWED_EMAILS` & Idempotent `BOOTSTRAP_GRANTS` (`workers/api/src/{auth,tenant-policy,env.d}.ts`, `workers/mcp/src/{access,index,env.d}.ts`):**
  - Enforced runtime `ALLOWED_EMAILS` secret (fail-closed `403` for any unlisted email across Access, Entra, PAT, and MCP `/authorize` + `/mcp` tool calls even for previously issued OAuth tokens).
  - Added idempotent `TenantPolicy.ensurePrincipalGrant()` triggered on first sign-in from runtime `BOOTSTRAP_GRANTS` when a user has zero assigned roles (also registers `config.personalOwners` so Personal Brain views work cleanly; never overwrites manual admin edits). Zero real emails committed anywhere in git.
- **Live Cloudflare Redeploy & Secrets Verified:**
  - `secondary-api-dev`: Version `c142e664-d7f4-436c-9c73-2245c2a311b3` (`ALLOWED_EMAILS` + `BOOTSTRAP_GRANTS` secrets provisioned and verified via `wrangler secret list`; `/excom` & `/v1/me` return `302` Cloudflare Access).
  - `secondary-mcp-dev`: Version `e2e0ae3e-849f-4a34-9193-cb9c486ac224` (`ALLOWED_EMAILS` secret provisioned and verified; `/health` `200`, `/.well-known/oauth-protected-resource/mcp` `200`, unauth `POST /mcp` `401`).
  - Verification passed: Biome 0 errors/0 warnings, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `node scripts/assert-eu.mjs dev`, `@secondary/fixtures` (zero PII), `@secondary/mcp`, `wiki-seed.test.ts` (19/19), `security-hardening.test.ts` (13/13), `adaptive-genui.test.ts` (4/4), and `memory-engine.test.ts`.
  - Note: The active `CLOUDFLARE_API_TOKEN` lacks Cloudflare Zero Trust Access edit scope (`code: 1010`), so the Access edge Include-Emails policy on `secondary-api-dev` and `secondary-mcp-dev` must be aligned manually in the Cloudflare Zero Trust Dashboard to match the 3 allowlisted emails.

## Live Cloudflare `dev` Deployment: All 5 Workers + SPA Assets + `MCP_CRED_KEY` Live (2026-12-07, GitHub not pushed)

Deployed all 5 Cloudflare Workers to account `294885a27b3cc0a1cbe5d0ccbe38de4f` (`dev` environment, EU Durable Objects & R2 verified via `node scripts/assert-eu.mjs dev`):

- **`secondary-audit-dev`**: Version `2c727179-3421-4776-881b-ee49a8a26fd6` (internal service binding, EU R2 `secondary-audit-dev`).
- **`secondary-api-dev`**: `https://secondary-api-dev.tony-walteur.workers.dev` — Version `60705e8a-f663-4b90-88ab-1e7070075287` (100% traffic; code + 85 SPA static assets including `ExcomRoom-B398bFmO.js`, `MemoryTab-DplkhKkV.js`, `GraphTab-D6r3vSZn.js`, `McpHub-D4C5K9QN.js`, `index-D2IFvrvQ.js`; provisioned new `MCP_CRED_KEY` secret; all 10 required API secrets verified present; Cloudflare Access `302` active on `/` and `/excom`).
- **`secondary-connector-dev`**: Version `64ad887e-20d9-4ab4-bf23-14a2bbf47d32` (cron `*/15 * * * *`, queue `secondary-sync-dev`, workflow `secondary-source-sync-dev`).
- **`secondary-mcp-dev`**: `https://secondary-mcp-dev.tony-walteur.workers.dev` — Version `ac3fe28f-5f9b-41ec-ab08-efb9181f4bc4` (all 30 OAuth MCP tools; verified live `GET /health` `200`, `/.well-known/oauth-authorization-server` `200`, `/.well-known/oauth-protected-resource/mcp` `200`, unauth `POST /mcp` `401 Bearer`).
- **`secondary-ops-dev`**: `https://secondary-ops-dev.tony-walteur.workers.dev` — Version `0a3efad5-b8f3-4463-8298-10364500edfc` (backup/retention crons, Cloudflare Access active).
- Note: `scripts/deploy.sh` stops at `r2 bucket create` when a token lacks R2 bucket admin scope (the EU buckets already existed), so the 5 workers + `MCP_CRED_KEY` secret were deployed directly via `wrangler deploy` / `wrangler secret put`. Changes are still uncommitted locally on `main` (nothing pushed to GitHub).

## ExCom Decision Intelligence & Decision Room: Pre-Mortem Simulator, Exposure Radar, Decision Drift Watch, MCP/CLI Parity & 14/14 Live E2E on `main` (2026-12-07)

Designed and shipped an end-to-end **Executive Committee (ExCom) Decision Intelligence & Decision Room** layer turning Secondary's cross-brain wikis and Hindsight-grade living memory into high-signal, zero-trust executive decision tooling, verified across all 10 workspaces (**1,402 tests passed** across verified suites) and **14/14 live multi-worker E2E checks** against real local `audit` + `api` + `mcp` Cloudflare Workers:

- **Contracts & Executive Adaptive GenUI (`packages/contracts/src/agent-ui/{schemas,library,planner}.ts`, `apps/web/src/agent/{resolve.ts,AdaptiveLeaves.tsx,Renderer.tsx}`):**
  - Added **`ExcomBrief`** GenUI leaf (`focus?: "all" | "risks" | "conflicts" | "decisions"`, `limit?: 1..12`), embedded zero-waterfall in the `executive` Adaptive Home lens (`excom-brief|focus=all&limit=6`), and added deterministic `planProgram()` routing for `excom|comex|board|executive brief|decision room|exposure|blind spot` queries.
  - Added **`ExcomBriefLeaf`** displaying BLUF KPIs, top Exposure Radar items, single-source claim & standing directive counts, and a 1-click CTA to `/excom`.
- **ExCom Decision Intelligence API (`workers/api/src/agent/excom.ts`, `workers/api/src/agent/{data,index}.ts`):**
  - `GET /v1/agent/data/excom-brief` (+ zero-waterfall `resolveExcomBriefFromSnap` inside `GET /v1/agent/adaptive-home` prioritizing `core`/global first across up to 32 admitted brains): computes strictly caller-scoped, anti-surveillance **BLUF KPIs** (strictly brains/operations, NEVER people), **Exposure & Attention Radar** (composite 0..100 score + severity + reasons), **Unresolved Truth Conflicts** (both sides `filterReadableUnits`-checked), **Strategic Risks & Open Commitments**, **ExCom Decision Ledger & Drift Watch** (flagging superseded or contradicted decisions), **Blind Spots** (unanswered knowledge gaps + single-source claims), and strictly admitted-scope **Guardrails** counts.
  - `POST /v1/agent/excom/stress-test`: **Decision Pre-Mortem & Readiness Simulator** running cross-brain TEMPR recall + direct `detectContradiction` conflict scan + standing directives check + wiki risk/gap scan across admitted brains (fail-closed `404` on unreadable NDA `brainIds`), returning deterministic `verdict` (`ready` | `caution` | `needs_alignment`), `confidence` (0..100), evidence pools, and `recommendedNextSteps`.
  - `POST /v1/agent/excom/decisions`: **Interactive-session-only** (`403` for PAT/MCP) audited ExCom decision ratification retaining an `experience` memory tagged `["excom_decision", ...]` with `Idempotency-Key` replay protection, Memory Defense secret/PII scanning, R-110/R-111 scrubbing, governance `entEvalRule`, and pre-write fail-closed `audit("excom.decision.record")`.
- **Zero-Trust Auth, Remote OAuth MCP (30 Tools) & `@secondary/cli` Parity (`workers/api/src/auth/{tokens.ts}`, `workers/api/src/auth.ts`, `workers/mcp/src/tools.ts`, `packages/cli/src/{client,cli,stdio-mcp}.ts`):**
  - Allowed read-only `GET /v1/agent/data/excom-brief` and `POST /v1/agent/excom/stress-test` under `secondary.read` for PATs and `INTERNAL_ROUTES`; permanently excluded `POST /v1/agent/excom/decisions` from both PATs and MCP.
  - Registered Remote OAuth MCP tools #29 **`excom_brief`** and #30 **`excom_stress_test`** (`readOnlyHint: true`), mirrored in local stdio MCP (`secondary mcp serve`) and CLI (`secondary excom brief`, `secondary excom stress-test "<proposal>"`).
- **Dedicated Lazy-Loaded ExCom Decision Room (`apps/web/src/views/excom/ExcomRoom.tsx`, `App.tsx`, `Sidebar.tsx`, `CommandPalette.tsx`, `ux-craft.css`):**
  - Mounted lazy chunk `ExcomRoom` (`24.26 kB` / `6.36 kB` gzip) at `/excom` with Sidebar hover SWR prefetch and `G then E` keyboard shortcut.
  - Full interactive workflow: BLUF Strip, Pre-Mortem Decision Simulator (with quick presets, brain scope, bi-temporal `asOf`, and 1-click **"Ratify & record decision"**), audited decision form with **Undo-over-Confirm toast** (archives unit via `memoryApi.archiveUnit`), 5 agenda tabs (Exposure Radar, Truth Conflicts, Risks & Commitments, Decision Ledger with `DRIFT` watch badges, Blind Spots & Guardrails), and 1-click **Export Board Pack (.md)** + **Copy brief**.
- **Gates Verified (100% Pass):**
  - `pnpm lint` (606 files, 0 errors, 0 warnings), `pnpm typecheck`, `pnpm build` across all 10 workspaces (`apps/web` main chunk `345.76 kB` / `103.82 kB` gzip; lazy `ExcomRoom` `24.26 kB` / `6.36 kB` gzip; `workers/api` `2462.34 KiB` / `525.58 KiB` gzip).
  - Tests verified: `contracts` **119/119 (5/5)**, `cli` **3/3 (1/1)**, `policy` **74/74 (4/4)**, `fixtures` **23/23 (1/1)**, `audit` **10/10 (1/1)**, `connector` **53/53 (5/5)**, `ops` **16/16 (1/1)**, `mcp` **104/104 (12/12, all 30 tools)**, `web` **123/123 (14/14)**, and `api` affected suites (`adaptive-genui.test.ts` **4/4**, `memory-engine.test.ts` **8/8**, `security-hardening.test.ts`, `agent-ai.test.ts`, `agent-turn.test.ts`).
  - **Live 3-Worker Multi-Worker E2E Smoke Test (`dev-all.mjs --seed --no-build`): 14/14 PASSED** (Check 13: Executive Home `ExcomBrief` hydration + `excom-brief` + `stress-test` `verdict=needs_alignment, conflicts=8, directives=6` + NDA `404`; Check 14: audited `POST /excom/decisions` + `Idempotency-Key` replay + PAT `403` block + live CLI `secondary excom brief` and `secondary excom stress-test`).

## Maximum-Tier Enterprise Push: Cross-Brain Federated Memory, Timeline & Contradiction Resolution, Idempotency, Governed AI Reflect, Unified Graph, Cross-Tab Live Sync & 12/12 Live E2E on `main` (2026-12-07, nothing pushed, nothing deployed)

Pushed the platform to its architectural ceiling across backend intelligence, zero-trust resilience, unified GenUI/MCP/CLI surfaces, and UX craft, verified across all 10 workspaces (**107/107 test files, 1,399/1,399 tests**) and **12/12 live multi-worker E2E checks** against real local `audit` + `api` + `mcp` Cloudflare Workers:

- **Cross-Brain Federated TEMPR Recall & Reflection (`workers/api/src/memory/routes.ts`, `workers/api/src/auth.ts`, `workers/api/src/auth/tokens.ts`, `workers/mcp/src/tools.ts`, `packages/cli/src/{client,cli,stdio-mcp}.ts`):**
  - Added `POST /v1/memory/recall` and `POST /v1/memory/reflect` fanning out in parallel across all RBAC-admitted readable brains (`admittedBrainParams` + `brainOf` + `filterReadableUnits`), with `Server-Timing: federated_recall` telemetry and fail-closed NDA isolation (explicitly passing `brains: ["a_calypso"]` returns 0 brains searched).
  - Exposed under PAT `secondary.read`, `INTERNAL_ROUTES`, Remote OAuth MCP tool #28 **`memory_recall_all`**, local stdio MCP (`secondary mcp serve`), CLI `secondary memory recall-all "<query>"`, and `CommandPalette` (replacing N per-brain requests with 1 federated call).
- **Bi-Temporal Belief Timeline, Unresolved Contradictions Queue & Bidirectional Numeric Conflict Detection (`workers/api/src/memory/{engine,store,routes}.ts`, `apps/web/src/views/brains/MemoryTab.tsx`):**
  - Upgraded `detectContradiction` to bidirectional metric differencing (`onlyInA > 0 && onlyInB > 0`) so shared quarters/years/tier IDs (e.g. `Q3 2026`, `tier-1`) never mask real numeric revisions while purely additive details avoid false positives.
  - Added `GET /v1/brains/:id/memory/timeline` (chronological active + superseded + archived units with anytime **Restore**), `GET /v1/brains/:id/memory/conflicts` (scans active facts for unresolved contradictions), and interactive-session-only `POST /v1/brains/:id/memory/conflicts/resolve` (supersedes older unit, writes `supersedes` edge, fails closed with `audit()` receipt, rejected `403` for PATs).
  - Added **Timeline & History** and **Contradictions** sub-tabs (side-by-side comparison + 1-click "Keep newer & supersede older" with Undo toast) plus **Portable Export (MD / JSON)** escape hatch in `MemoryTab.tsx` and CLI (`secondary memory timeline|conflicts|export`).
- **Principal-Scoped `Idempotency-Key` & Governed AI Memory Reflection (`workers/api/src/lib/idempotency.ts`, `workers/api/src/memory/routes.ts`, `workers/api/src/brains/push.ts`, `apps/web/src/api.ts`):**
  - Added principal- and tenant-scoped `Idempotency-Key` replay cache (`X-Idempotency-Replayed: true`, zero cross-principal leakage) on `POST /memory/retain`, `POST /memory/mental-models`, `POST /memory/directives`, and `POST /push/page`, plus transient `502`/`503`/`504` GET retry in `apps/web/src/api.ts`.
  - Upgraded `POST /v1/brains/:id/memory/reflect` with governed optional Claude synthesis (`tryAiReflection` reusing `gate`/`contractGate`/`doBudget`/R-110/R-111 scrubbing and `[M1]` citation validation; permanently skipped on Personal/NDA/no-AI brains; seamless fallback to `processor: "deterministic"`).
- **Unified Wiki + Memory Interactive Knowledge Graph & Zero-Waterfall `MemoryPulse` on Every Adaptive Home Lens (`workers/api/src/brains/gaps.ts`, `packages/contracts/src/agent-ui/planner.ts`, `apps/web/src/views/brains/GraphTab.tsx`):**
  - Extended `GET /v1/brains/:id/graph?includeMemory=1` with source-ACL-filtered Memory Entities, active Observations/Units, and Causal/Supersedes edges; added **Unified | Wiki | Memory** layer tabs, diamond memory glyphs, dashed causal/supersedes edges, and direct jump to `?tab=memory` in `GraphTab.tsx`.
  - Embedded zero-waterfall hydrated **`MemoryPulse`** across all 8 `planAdaptiveHome()` lenses (`hybrid`, `business`, `delivery`, `client`, `engineering`, `governance`, `personal`, `executive`).
- **Cross-Tab Live Sync, Supercharged `Ask`, Quick-Capture-to-Memory & Keyboard-First Navigation (`apps/web`):**
  - Wired `BroadcastChannel("secondary:sync")` + `swrSubscribe` across `swr.ts` and `useApi.ts` so mutations in Tab A immediately revalidate Tab B.
  - Upgraded `Ask.tsx` with Brain Scope selector, 1-click **Copy with citations**, **Remember in Brain Memory** (with Undo toast), and contextual **Follow-Up Chips**.
  - Upgraded `Home.tsx` `QuickCaptureModal` with **Wiki Page | Brain Memory Fact** toggle + `N` shortcut; added `/` search focus and `G H/B/M/W/A/S` chord shortcuts in `CommandPalette.tsx`; refined concentric radii & timelines in `ux-craft.css`.
- **Gates Verified (100% Pass):**
  - `pnpm lint` (604 files, 0 errors, 0 warnings), `pnpm typecheck`, `pnpm build` across all 10 workspaces (`apps/web` main chunk `341.17 kB` / `102.77 kB` gzip; lazy `MemoryTab` `27.87 kB` / `7.09 kB` gzip; lazy `GraphTab` `9.24 kB` / `3.47 kB` gzip; `workers/api` `2429.37 KiB` / `517.44 KiB` gzip).
  - Tests (**107/107 files, 1,399/1,399 tests**): `contracts` 119/119 (5/5), `cli` 3/3 (1/1), `mcp` 103/103 (12/12, all 28 tools), `web` **122/122 (14/14)**, `api` **876/876 (63/63)** (including `memory-engine.test.ts` 8/8, `adaptive-genui.test.ts` 3/3, `security-hardening.test.ts` 11/11, `wiki-hardening.test.ts` 29/29, `v4-push.test.ts` 14/14, `enterprise-features.test.ts` 5/5, `uxv2-tree-ask.test.ts` 16/16), plus unchanged `fixtures` 23/23, `policy` 74/74, `audit` 10/10, `connector` 53/53, `ops` 16/16.
  - **Live 3-Worker Multi-Worker E2E Smoke Test (`dev-all.mjs --seed --no-build`): 12/12 PASSED** (including principal-scoped Idempotency-Key replay & cross-principal isolation, contradiction queue + resolution + timeline + PAT 403 guard, 8-brain federated recall + CLI `recall-all`/`timeline`/`export`, and Unified Graph `wikiNodes=10, memNodes=47, memEdges=145` + Home `MemoryPulse` zero-waterfall hydration).

## Unlimited Enterprise Upgrade Pass: Autonomous Memory v2, Airtight GDPR M-02, Remote OAuth MCP, GenUI MemoryPulse, 15 UX Craft Pillars & Live Multi-Worker E2E on `main` (2026-12-07, nothing pushed, nothing deployed)

Delivered a full-stack unlimited upgrade pass across all 4 workstreams and verified everything both across all 10 workspaces (`107/107` test files, `1,396/1,396` tests) and live end-to-end on the real 3-worker local Cloudflare stack (`audit` + `api` + `mcp`):

- **Workstream A — Autonomous Hybrid Memory v2 & Airtight GDPR M-02 (`workers/api/src/memory/{engine,store,auto-retain,routes}.ts`, `workers/api/src/brains/push.ts`, `workers/api/src/wiki/routes.ts`, `workers/api/src/mcp-hub/ingest.ts`, `workers/api/src/workspace.ts`, `workers/api/src/auth/tokens.ts`):**
  - **Contradiction / Belief-Revision Detection + `autoSupersede`:** `detectContradiction` detects numeric/entity conflicts against active memory units on `POST /v1/brains/:id/memory/retain`; `autoSupersede: true` losslessly supersedes prior units via `invalid_at` + `supersedes` graph edges while preserving full bi-temporal `asOf` history. Entity merge calibrated (`ENTITY_MERGE_TRIGRAM_MIN = 0.48`).
  - **Multi-Hop Causal Chain Tracing (`GET /v1/brains/:id/memory/causal/:unitId`):** Traverses up to 4 hops upstream/downstream across causal/supersedes edges (`caused_by`, `causes`, `enables`, `prevents`, `supersedes`), filtered fail-closed through `readableMany` source ACLs; added to PAT `secondary.read` allowlist.
  - **Bi-Temporal Soft Archive & Restore (Undo-over-Confirm):** Added `DELETE /v1/brains/:id/memory/units/:unitId` and `POST /v1/brains/:id/memory/units/:unitId/restore` (interactive-session-only, manager or author, fail-closed `audit()` receipt, never reachable via PAT or remote MCP).
  - **Automatic Memory Learning Loop (`workers/api/src/memory/auto-retain.ts`):** Published/approved wiki pages, direct-published Personal Brain notes, and direct-published MCP captures automatically extract factual statements with exact per-line `{src:...}` provenance (`extractFactualStatementsWithSources`), run Memory Defense + R-110/R-111 scrubbing, and retain into the brain's memory bank (never on unreviewed candidates).
  - **Airtight GDPR M-02 Erasure & Pseudonymisation:** `memForgetSources(sourceIds)` deletes any unit referencing a forgotten source and prunes orphaned `mem_entities`; `memPseudonymise(from, to, aliases)` scrubs `author_id` plus every literal alias (emails/handles) from `mem_units` (`text`, `context`, `entities_text`, `history`, `meta`), rebuilds `mem_fts`, and scrubs `mem_entities`.
- **Workstream B — Unified Memory Ecosystem Across Remote OAuth MCP, GenUI, Ask UI & CLI:**
  - **Remote OAuth MCP (`workers/api/src/auth.ts`, `workers/mcp/src/tools.ts`, `workers/mcp/test/{stubs,tools}.test.ts`):** Added 6 governed memory routes to `INTERNAL_ROUTES` (permanently excluding `PUT /config` & `DELETE /units`) and registered 5 OAuth-scoped MCP tools (`memory_overview`, `memory_recall`, `memory_reflect`, `memory_retain`, `memory_consolidate`; 27 tools total) with RFC 9728 `403 insufficient_scope` challenges.
  - **GenUI `MemoryPulse` + Agent Memory Tools (`packages/contracts/src/agent-ui/{schemas,library,planner}.ts`, `workers/api/src/agent/{tools,data}.ts`, `apps/web/src/agent/{resolve.ts,AdaptiveLeaves.tsx,Renderer.tsx}`):** Added `memory_recall` & `memory_reflect` LLM agent tools, `MemoryPulse` GenUI leaf + `GET /v1/agent/data/memory-pulse`, deterministic `MemoryPulse` planner route, and zero-waterfall hydration inside `/v1/agent/adaptive-home`.
  - **Ask UI & CLI Parity (`apps/web/src/views/ask/Ask.tsx`, `apps/web/src/uxv2/types.ts`, `packages/cli/src/{client,cli}.ts`, `packages/cli/test/cli.test.ts`):** Wired live `event: memory_citation` cards into `Ask.tsx`; fixed live CLI `/v1/ask` request/response contract (`q`/`scope` + `o.markdown` + `memoryCitations`), added `secondary memory causal <brain> <unitId> [--depth N]` and `--auto-supersede` (in `BOOL_FLAGS`).
- **Workstream C — All 15 UX & Craft Pillars (`apps/web`):**
  - **Perceived Speed:** SWR cache + stale-while-revalidate (`apps/web/src/lib/swr.ts`, `useApi.ts`) + hover/focus prefetch-on-intent (`Sidebar.tsx`, `BrainPage.tsx`), shimmering skeleton loaders, zero-waterfall hydration.
  - **Error Tolerance & Trust:** Debounced `sessionStorage` draft autosave (`apps/web/src/lib/autosave.ts`) wired into `Ask.tsx`, `Home.tsx` `QuickCaptureModal`, and `MemoryTab.tsx`; non-blocking **Undo-over-Confirm** toast queue with 6s animated countdown bar (`state.tsx`, `Shell.tsx`, `MemoryTab.tsx`); global React `ErrorBoundary` + `OfflineBanner` (`apps/web/src/components/ErrorBoundary.tsx`).
  - **Navigation, Motion & Visual Craft (`CommandPalette.tsx`, `MemoryTab.tsx`, `apps/web/src/styles/ux-craft.css`):** Live TEMPR recall inside `Cmd/Ctrl+K` Command Palette + `?` Keyboard Shortcuts cheat sheet; Contradiction conflict alert + Auto-Supersede toggle + Multi-Hop Causal Chain Inspector + progressive disclosure `<details>` telemetry in `MemoryTab.tsx`; tabular numerals, ease-out popovers, plain verb-first copy (zero em dashes), and full `prefers-reduced-motion` support.
- **Gates Verified (100% Pass Across All 10 Workspaces + Live 3-Worker Stack):**
  - `pnpm exec biome check --write . && pnpm lint && pnpm typecheck && pnpm build`: **0 errors, 0 warnings** across all 10 workspaces (`apps/web` main chunk `334.18 kB` / `100.54 kB` gzip; lazy `MemoryTab` `20.73 kB` / `5.43 kB` gzip; `workers/api` bundle `2404.18 KiB` / `511.97 KiB` gzip with 84 static assets).
  - **Unit & Integration Tests (107/107 test files, 1,396/1,396 tests passed):**
    - `fixtures` 23/23 (1/1), `contracts` 119/119 (5/5), `policy` 74/74 (4/4), `cli` 3/3 (1/1), `audit` 10/10 (1/1), `connector` 53/53 (5/5), `ops` 16/16 (1/1), `mcp` **103/103 (12/12)**, `web` **120/120 (14/14)**, `api` **875/875 (63/63)** (Batch 1: 32/32 / 472 tests; Batch 2: 31/31 / 403 tests, including `test/wiki-hardening.test.ts` 29/29, `test/memory-engine.test.ts` 7/7, `test/security-hardening.test.ts` 11/11).
  - **Live Multi-Worker End-to-End Smoke Test (`dev-all.mjs --seed --no-build` against real `audit` + `api` + `mcp` Workers — 8/8 PASSED):**
    1. Boot & seed of `audit`, `api` (`:8787`), and `mcp` (`:8788`) with real local Durable Objects, SQLite, R2, and Service Bindings.
    2. Built SPA HTML & code-split JS asset delivery (`/assets/index-BmA0hRVB.js`, `200`).
    3. Role-Adaptive GenUI Home (`head_bid` -> `business` lens in `207ms`; `ceo` -> `executive` lens in `708ms`, zero-waterfall `hydrated` + `Server-Timing`).
    4. `GET /v1/agent/data/memory-pulse` (`200`).
    5. Full Hybrid Memory lifecycle on `c_bid`: Memory Defense secret redaction, contradiction detection + `autoSupersede`, 2-hop upstream causal chain tracing, consolidation, standing mental models, directives, 4-way TEMPR recall, bi-temporal `asOf` time-travel (`420k EUR` historical vs `485k EUR` current), reflection, soft archive + restore Undo, and fail-closed NDA `404` against BOTH `consultant` and `platform_admin`.
    6. Live `POST /v1/ask` SSE stream emitting `event: memory_citation` + `event: answer`.
    7. Scoped PAT minting + real `@secondary/cli` invocations (`whoami`, `brains`, `memory recall`, `memory causal`, `ask` with 3 memory citations) + `403` PAT rejection on interactive-only `DELETE /memory/units/:id`.
    8. `GET /v1/admin/operate` (`readiness.ok: true`) + MCP worker `/health` (`200`), `/.well-known/oauth-authorization-server` (`200`), and unauthenticated `POST /mcp` (`401 Bearer`).

## Hybrid Hindsight-Grade Enterprise Brain Memory Engine (`hindsightai/hindsight` + Best-in-Class Biomimetic & Bi-Temporal Stack) on `main` (2026-12-07, nothing pushed, nothing deployed)

Cloned and studied **`github.com/hindsightai/hindsight`** (`gh repo clone hindsightai/hindsight` into scratch outside the git tree) and synthesized its core biomimetic memory architecture with **Graphiti/Zep** bi-temporal validity, **Letta/MemGPT** always-on directives & hierarchical token-budget packing, **ACT-R/Ebbinghaus** epistemic reinforcement, and **Secondary's Zero-Trust Enterprise RBAC/NDA/Audit/GDPR moat**:

- **Pure Biomimetic & Hybrid Retrieval Engine (`workers/api/src/memory/engine.ts`):**
  - **4 Memory Networks (Hindsight):** `world` (objective facts), `experience` (first-person actions/outcomes), `observation` (consolidated entity-centric syntheses with `proof_count`), and `mental_model` (standing auto-refreshed query syntheses).
  - **4-Way TEMPR Parallel Retrieval + Fusion:** Sparse vector cosine similarity + SQLite FTS5 BM25 lexical search + Entity/Semantic/Causal graph link expansion (with Hindsight's causal taxonomy `caused_by`/`causes`/`enables`/`prevents` boosted `+1.0`) + Temporal window proximity scoring, fused via **Reciprocal Rank Fusion (`k=60`)**, **Interleave Fusion** (consolidation dedup), and rank-space boosts (`1 / (k + rank / divisor)`).
  - **Entity Resolution (`pg_trgm` parity):** Trigram Jaccard similarity (`trigramSet`, `trigramSimilarity`) + number-preserving token compatibility (`tokensCompatible`) preventing numeric version conflation (e.g., `Q1 2026` vs `Q2 2026`, `GPT-4` vs `GPT-5`).
  - **Deterministic Memory Defense:** 14 secret/PII scanners + Luhn credit-card validation (`screenMemoryDefense`) scrubbing credentials/secrets before persistence or external sync.
  - **Bi-Temporal Validity (Graphiti/Zep) + ACT-R Reinforcement + Letta Token Packing:** Tracks `occurred_start`/`occurred_end`, `valid_at`/`invalid_at`, `mentioned_at`/`recorded_at`, supports lossless `supersedes` history and point-in-time `asOf` recall, epistemic strength decay/reinforcement (`epistemicStrength`), `packByTokenBudget`, and Hindsight's `skepticism`/`literalism`/`empathy` disposition weighting (`normalizeDisposition`).
- **Durable Object SQLite Memory Store (`workers/api/src/memory/store.ts`, `workers/api/src/workspace.ts`):**
  - `MemoryBase extends BrainBase` (with `Workspace extends MemoryBase`) adds 6 DO SQLite tables (`mem_units`, `mem_fts`, `mem_entities`, `mem_unit_entities`, `mem_links`, `mem_config`).
  - `MEMORY_SNAPSHOT_TABLES` intentionally excludes `mem_config` so backup snapshots never export encrypted external Hindsight credentials.
  - GDPR & lifecycle wiring: `Workspace.sourceDelete`, `remove`, and `purgeExpired` call `this.memForgetSources(...)`; `Workspace.pseudonymise` calls `this.memPseudonymise(from, to)`; `Workspace.wipe` clears all 6 `MEMORY_TABLES`.
- **Zero-Trust External `hindsightai/hindsight` REST Bridge + Setup Script (`workers/api/src/memory/hindsight-bridge.ts`, `scripts/setup-hindsight.sh`, `apps/web/src/views/mcp/McpHub.tsx`):**
  - SSRF-validated (`validateMcpUrl(url, env.ENVIRONMENT === "dev")`), redirect-blocking (`redirect: "error"` + `3xx` rejection), 10s-timeout, 1 MB-bounded REST bridge targeting `hindsightai/hindsight`'s exact endpoints (`/health`, `/v1/default/banks/{bank_id}/memories`, `/memories/recall`, `/reflect`).
  - `scripts/setup-hindsight.sh` runs `gh repo clone hindsightai/hindsight` and prints Docker/API startup plus Secondary per-brain hybrid bridge and MCP Hub connection steps.
  - Added featured **"Hindsight AI Memory"** preset at #1 in `McpHub.tsx`.
- **Governed Memory API, Ask Integration, PATs, CLI & Web UI (`workers/api/src/memory/routes.ts`, `workers/api/src/uxv2/ask.ts`, `workers/api/src/auth/tokens.ts`, `packages/cli/src/{client,stdio-mcp,cli}.ts`, `apps/web/src/views/brains/{MemoryTab.tsx,BrainPage.tsx}`, `apps/web/src/views/mcp/api.ts`, `apps/web/src/i18n/enterprise.ts`):**
  - Routes mounted under `/v1/brains/:id/memory` (`GET`, `/retain`, `/recall`, `/reflect`, `/consolidate`, `/mental-models`, `/directives`, `PUT /config`).
  - **Fail-closed security invariants:** per-unit `gate_node_id` + `readableMany` source-ACL filtering; NDA named-grant `404` isolation; R-110/R-111 personal-segment redaction & contact masking on shared brains; fail-closed governance rule evaluation (`entEvalRule` with `actorRoles` + `brainType`) and pre-write `audit()` receipts; `PUT /memory/config` is interactive-session-only (never in PAT allowlist), hard-blocked (`403 external_memory_forbidden`) on NDA brains, no-AI client contracts, or paused `mcp_external` kill switch, with AES-GCM encrypted API key storage and anti-exfiltration `400 credentials_required_on_url_change`.
  - **`POST /v1/ask` (`workers/api/src/uxv2/ask.ts`):** runs source-ACL-filtered `memRecall` across admitted targets in parallel with wiki search, streams `event: memory_citation`, and answers from grounded memory hits when no wiki page matches.
  - **Scoped PATs (`workers/api/src/auth/tokens.ts`):** `/memory`, `/recall`, `/reflect` under `secondary.read`; `/retain`, `/consolidate`, `/mental-models`, `/directives` under `secondary.contribute`; `PUT /memory/config` permanently excluded.
  - **CLI & Stdio MCP (`packages/cli`):** added `secondary memory overview|retain|recall|reflect|consolidate|model|directive <brain>` plus `memory_retain`, `memory_recall`, `memory_reflect`, and `memory_consolidate` tools in `secondary mcp serve`.
  - **Web UI (`MemoryTab.tsx`):** lazy-loaded `Memory` tab (`15.24 kB` / `4.29 kB` gzip) on every Brain (`?tab=memory`) covering Retain, 4-Way TEMPR Recall (with point-in-time `asOf`), Disposition-Aware Reflect, Consolidation, Mental Models, Directives, Entity Graph, and per-brain External Hindsight Bridge configuration.
- **Gates verified (100% pass across all 10 workspaces):**
  - `pnpm exec biome check --write . && pnpm lint`: **0 errors, 0 warnings**.
  - `pnpm typecheck` & `pnpm build`: **0 errors, 0 Vite chunk-size warnings** across all 10 workspaces (`index` main chunk `318.97 kB` / `96.59 kB` gzip; lazy `MemoryTab` `15.24 kB` / `4.29 kB` gzip).
  - Tests (**107/107 test files, 1,392/1,392 tests passed**): `fixtures` 23/23 (1/1), `contracts` 119/119 (5/5), `policy` 74/74 (4/4), `cli` 3/3 (1/1), `audit` 10/10 (1/1), `connector` 53/53 (5/5), `ops` 16/16 (1/1), `mcp` 102/102 (12/12), `web` 118/118 (14/14), `api` **874/874 across 63/63 files** (Batch 1: 32/32 files / 471 tests; Batch 2: 31/31 files / 403 tests, including new `test/memory-engine.test.ts` 6/6, `test/security-hardening.test.ts` 11/11, and `test/uxv2-tree-ask.test.ts` 16/16).
  - Script & CLI smoke tests verified: `bash -n scripts/setup-hindsight.sh` (exit 0) and `pnpm secondary --help`.

## Round-2 Red-Team Security Audit & Universal MCP/CLI Connectivity on `main` (2026-12-07, nothing pushed, nothing deployed)

Re-ran a deeper adversarial security & RBAC audit, closed **15 additional vulnerabilities**, and shipped zero-trust, RBAC-governed **Connect Anything via MCP or CLI** tooling:

- **Round-2 Security & RBAC Hardening (15 fixes, covered by Suites 6 & 7 in `workers/api/test/security-hardening.test.ts`):**
  1. **Exact RFC 4291 IPv6 SSRF + Trailing-Dot DNS Rejection (`workers/api/src/mcp-hub/client.ts`):** Added full 8-group IPv6 parser (`parseIpv6Groups`, `isIpv6Loopback`, `isBlockedIpv6`) permitting ONLY public global unicast `2000::/3` minus tunnels/special prefixes (`2002::/16` 6to4, `2001::/32` Teredo, `2001:2::/48`, `2001:db8::/32`, ORCHID, `::ffff:*`, `64:ff9b::*`, `100::/64`, `fc00::/7`, `fe80::/10`, `ff00::/8`, `::1`, `::`), rejected trailing-dot internal hostnames (`localhost.`, `metadata.google.internal.`, `printer.local.`), and rejected control characters in `Mcp-Session-Id`.
  2. **Untrusted Citation Spoofing & URL Query Stripping (`workers/api/src/mcp-hub/ingest.ts`):** Added `stripSpoofedCitations` neutralizing `{src:...}` markers from external MCP responses before Markdown/JSON formatting, and stripped query strings from public `webUrl` on `SourceItem`.
  3. **Fail-Closed Resource URI Policy (`workers/api/src/mcp-hub/routes.ts`):** Added `isSafeResourceUri` (rejects `javascript:`, `data:`, `vbscript:`, `blob:`, control chars) and `effectiveResourcePolicy` (explicit `toolPolicies["resource:<uri>"]` wins; post-discovery unknown URIs default to `deny`).
  4. **Personal Connector Brain Pinning (`workers/api/src/mcp-hub/routes.ts`):** Forced `targetBrains = ["me"]` whenever `scope === "personal"` on `POST /v1/mcp-hub/connections`.
  5. **Auth-Type Switch Credential Protection & TokenURL Normalization (`workers/api/src/mcp-hub/routes.ts`):** Normalized `authMeta.tokenUrl` from `validateMcpUrl` and blocked switching between non-`none` `authType`s on `PUT` without fresh `credentials` (`400 credentials_required_on_auth_change`).
  6. **Pre-Call Fail-Closed Audit on Discover & Per-Principal Recipe Rate Limit (`workers/api/src/mcp-hub/routes.ts`):** Moved `discover` `audit()` pre-call fail-closed (`503 audit_unavailable`) and enforced `RATE_CALLS_PER_MIN` on `POST /recipes/:rid/run`.
  7. **Read-Only Scope Tool Guard on `/invoke` (`workers/api/src/mcp-hub/routes.ts`):** Internal/PAT callers without `secondary.mcp` scope are restricted to `isToolReadSafeForAgent` tools only (blocking mutating external tools under read-only tokens).
  8. **Tenant Connector `targetBrains` Boundary (`workers/api/src/mcp-hub/routes.ts`):** Enforced `conn.targetBrains` for ALL non-personal connectors (`brain` AND `tenant`) across `store`, `preview`, `recipes`, and `executeRecipe`.
  9. **Fail-Closed Governance Rules + Truthful `actorType` & Real `hasFlags`:** Removed fail-open `.catch(() => null)` across all 7 governance rule call sites (`mcp-hub/routes.ts`, `brains/push.ts`, `brains/data.ts`, `brains/gaps.ts`, `wiki/routes.ts`, `uxv2/export.ts`, `agent/views.ts`), passed truthful `actorType: s.internal ? "agent" : "human"` and real `hasFlags: detectSensitivity(...).length > 0`, and enforced `s.switches.contribute` (`503`) on `brains/push.ts` and `POST /brains/:id/gaps`.
  10. **Anti-Surveillance & Personal Privacy in `/v1/admin/operate` (`workers/api/src/admin/enterprise-routes.ts`):** Excluded `personal` and NDA connectors from `mcpExternal` admin summaries and stripped `principalId` from `recentCalls`.
  11. **Mixed-Source Summary Leak Fixed (`workers/api/src/brains/gaps.ts`, `workers/api/src/agent/data.ts`):** Removed raw `|| p.summary` fallback on mixed-source pages in `GET /brains/:id/graph`, `GET /brains/:id/trash`, and `resolveCollectionFromSnap`, always computing summaries strictly from `filterMarkdown(p.markdown, ok, canGlobal).text`.
  12. **Multi-Brain `share_view` Governance Check (`workers/api/src/agent/views.ts`):** `share()` evaluates `share_view` rules across ALL unique referenced brains plus pin (not just `refBrains[0]`).
  13. **Agent LLM Personal Connector Isolation (`workers/api/src/agent/tools.ts`):** Excluded `scope === "personal"` from LLM `mcpListConnections`/`mcpQuery`, required `isToolReadSafeForAgent`, and bounded tool descriptions.
  14. **Inherited Restricted/NDA Ancestor Guard on `directPublish` (`workers/api/src/brains/open.ts`):** Switched `directPublish` to `factsOf(type, w.vn, requireOrg(sess(c)))` so inherited restricted or NDA ancestors are never bypassed.
  15. **Global Promotion Source + Destination Rule Check (`workers/api/src/wiki/routes.ts`):** `promote_to_global` evaluates governance rules on BOTH the source account brain and the destination `global` brain.
- **Zero-Trust Scoped Personal Access Tokens (`workers/api/src/auth/token-store.ts`, `workers/api/src/auth/tokens.ts`, `workers/api/src/auth.ts`, `workers/api/src/tenant-policy.ts`, `workers/api/src/routes.ts`):**
  - Token format `sec_pat_<tenantId>.<48hex>`, SHA-256 hash-only storage in `TenantPolicy` DO (`api_tokens`, intentionally excluded from `SNAPSHOT_TABLES` so restores never resurrect revoked tokens), max 10 active/principal, GDPR erasure in `erasePrincipal()`.
  - Interactive-session-only `/v1/me/tokens` CRUD/revoke API; strict positive route allowlist (`tokenRouteVerdict`) ensuring PATs can NEVER call `/v1/admin/*`, `/v1/me/tokens*`, `/v1/actions`, approvals, or global promotions; fail-closed verification with live SCIM `active`, RBAC, NDA, shared-brain human review floor (`session.internal`), and `switches.mcp` (`503`) enforcement.
- **Universal Enterprise CLI (`packages/cli`, `@secondary/cli`, `pnpm secondary ...`):**
  - Zero runtime dependencies (runs natively on Node 22 via `node packages/cli/src/bin.ts`); `0600` credentials at `~/.config/secondary/config.json`.
  - Commands: `login`/`logout`/`whoami`, `brains`/`search`/`read`/`ask` (SSE + `--mcp` federation)/`push` (files or stdin pipes!)/`export`, `mcp list|add|import-config|discover|call|sync`, **`mcp serve`** (run Secondary itself as a local stdio MCP server for Claude Desktop/Cursor/Windsurf/VS Code/Gemini CLI/etc.), **`mcp bridge`** (invoke ANY local stdio MCP server with `shell: false` and optionally store output in a governed brain), and **`setup <client>`** (10-client ready-to-paste snippets: `cli`, `claude-code`, `claude-desktop`, `cursor`, `windsurf`, `vscode`, `codex`, `gemini`, `chatgpt`, `curl`).
- **Web UI "Connect Anything" Upgrades (`apps/web/src/views/mcp/ConnectAnything.tsx`, `apps/web/src/views/mcp/McpHub.tsx`, `apps/web/src/views/brains/Agents.tsx`):**
  - Added Scoped CLI & MCP Token manager + 9-tab 1-Click Client Setup generator in `ConnectAnything.tsx` (mounted in `Agents.tsx` inside its lazy chunk, keeping main bundle at `318.91 kB`).
  - Expanded `McpHub.tsx` templates from 8 to 16 enterprise/dev presets (added GitLab, Slack, Google Drive, SharePoint, Datadog, Sentry, Snowflake/SQL, Stripe) plus a **"Paste `mcp.json` or URL"** quick-importer with automatic `stdio` bridge command hints.
- **Gates verified (100% pass across all 10 workspaces):**
  - `pnpm lint` (`biome check .`): **0 errors, 0 warnings**.
  - `pnpm typecheck` & `pnpm build`: **0 errors, 0 Vite chunk-size warnings** across all 10 workspaces (`index` main chunk `318.91 kB` / `96.57 kB` gzip).
  - Tests (**106/106 test files, 1,386/1,386 tests passed**): `fixtures` 23/23 (1/1), `contracts` 119/119 (5/5), `policy` 74/74 (4/4), `cli` 3/3 (1/1), `audit` 10/10 (1/1), `connector` 53/53 (5/5), `ops` 16/16 (1/1), `mcp` 102/102 (12/12), `web` 118/118 (14/14), `api` **868/868 across 62/62 files** (Batch 1: 31/31 files / 465 tests; Batch 2: 31/31 files / 403 tests, including `test/security-hardening.test.ts` 11/11).
  - CLI smoke test verified: `pnpm secondary --help`, `pnpm secondary setup cli`, `pnpm secondary setup cursor`.

## Red-Team Security & RBAC Hardening Pass on `main` (2026-12-07, nothing pushed, nothing deployed)

Completed a full red-team security & RBAC audit of the enterprise feature set and closed all **18 identified vulnerabilities and authorization gaps**, backed by a new adversarial penetration test suite (`workers/api/test/security-hardening.test.ts`) and fail-closed contract tests (`packages/contracts/test/agent-ui.test.ts`):

- **SSRF, OAuth2 Isolation & Header Injection (`workers/api/src/mcp-hub/client.ts`):**
  1. Enforced `redirect: "error"` + explicit `3xx` status rejection (`ssrf_redirect_blocked` / `oauth_redirect_blocked`) on every outbound `McpClient` fetch (`oauth2_client_credentials`, `rpc()`, `notify()`), blocking HTTP 301/302/307/308 redirects to `169.254.169.254` / `127.0.0.1` / RFC1918 targets.
  2. Expanded `validateMcpUrl` to block IPv4 reserved/CGNAT/benchmark/doc/multicast ranges (`0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4`–`255/8`), IPv6 link-local/ULA/multicast/IPv4-mapped/NAT64 (`::`, `::1`, `fe80::/10`, `fc00::/7`, `ff00::/8`, `::ffff:*`, `64:ff9b::*`), internal TLDs (`.local`, `.internal`, `.localhost`, `.arpa`, `.lan`, `.intranet`), and dangerous non-HTTP ports (`22, 23, 25, 53, 110, 135, 139, 143, 445, 587, 3306, 5432, 6379, 9200, 11211, 27017`).
  3. Scoped `oauthCache` key by `tenantId|connectionId|tokenUrl|clientId|scope` (preventing cross-tenant token sharing) and bounded OAuth2 token response reads via `readBoundedText` (preventing OOM DoS).
  4. Exported `isForbiddenHeaderName` blocking protocol/proxy/spoofed headers (`host`, `content-length`, `transfer-encoding`, `cookie`, `cf-*`, `x-forwarded-*`, `x-internal-*`, `x-dev-*`, `x-demo-*`, `x-seed-*`, `x-bootstrap-*`, etc.) plus CRLF injection guards on `bearer`, `apiKey`, and `clientSecret`.
- **MCP Hub RBAC, NDA Isolation & Credential Exfiltration Prevention (`workers/api/src/mcp-hub/routes.ts`, `workers/api/src/agent/tools.ts`):**
  5. **Credential Exfiltration Blocked on URL/TokenURL Change:** `PUT /v1/mcp-hub/connections/:id` refuses changing `url` or `authMeta.tokenUrl` on a credentialed connector unless fresh `credentials` are supplied (`400 credentials_required_on_url_change`) and re-validates `tokenUrl` via `validateMcpUrl`.
  6. **NDA Named-Grant Invariant Even Against Platform Admin:** `isNdaBrain`, `connectionForbidsAi`, `canUseConnection`, `canManageConnection`, and `POST`/`PUT` `/v1/mcp-hub/connections` require named NDA admission + manage rights on every NDA target brain (matching `packages/policy/src/engine.ts`).
  7. **Multi-Brain Manage RBAC:** Changed `canManageConnection` from `.some()` to `.every()` so a partial brain manager cannot edit, rotate credentials on, or delete a multi-brain connector; `PUT` re-validates manage rights on every target brain when `targetBrains` changes.
  8. **Fail-Closed Per-Tool Policy + Tokenized Destructive Detection (`effectiveToolPolicy`, `isDestructiveToolName`):** Undiscovered tools post-discovery default to `deny`; pre-discovery destructive names (properly tokenized across `snake_case`, `camelCase`, `kebab-case`, and `dot.case`, fixing the JS `\b` vs `_` edge case) default to `deny`.
  9. **Inbound MCP & Agent LLM AI/NDA + PII Guard:** `POST /invoke` (when `s.internal`) and `workers/api/src/agent/tools.ts` (`mcpListConnections`, `mcpQuery`) block `connectionForbidsAi` connectors, enforce `effectiveToolPolicy` + `40/min` rate limit + fail-closed `audit()`, and scrub responses with `maskContacts(excludePersonalSegments(text).kept)`.
  10. **Recipe Scope/Policy/Ownership & Anti-Surveillance Logs (`filterVisibleRecipes`, `filterVisibleLogs`, `authorizedRecipesAndLogsForConnection`):** Enforced `conn.targetBrains` boundary and `allow_ingest` tool policy on recipe creation; restricted personal recipes to creator only and `DELETE /recipes/:rid` to creator or connector manager; filtered `/v1/mcp-hub/logs` and `McpFeed` so non-managers see only their own call logs.
  11. **Ask Live MCP Federation Privacy (`liveMcpQueryForAsk`, `workers/api/src/uxv2/ask.ts`):** Blocks outbound federation if the user query contains sensitive/personal signals (`detectSensitivity` / `excludePersonalSegments`), scopes connectors to Ask's `targetParams`, excludes `connectionForbidsAi` connectors, calls only explicitly read-safe tools (never falls back to arbitrary `allowed[0]`), and fails closed on `audit()`.
  12. **Fail-Closed Audit Receipts & Rate Limits:** Added pre-execution fail-closed `audit()` checks (`503 audit_unavailable`) and rate limits across `invoke`, `store`, `recipes`, and `sync-due`.
- **GenUI Lock, Profile & Source-ACL Isolation (`packages/contracts/src/agent-ui/lock.ts`, `workers/api/src/agent/{lines,profile,data}.ts`, `workers/api/src/brains/{gaps,store}.ts`):**
  13. **Fail-Closed `McpFeed` Authorization:** `lockTree` and `checkLines` default `canUseMcp` / `admittedMcps` to deny-all (`() => false` / empty set) when omitted.
  14. **Source-ACL Filtering Across Mixed-Source Pages:** `extractTopicsFromSeen` (`TopicCloud`), `resolveMatrixFromSnap` (`HealthMatrix`), `GET /brains/:id/graph` (links, citations, summaries), and `GET /brains/:id/trash` + `POST /brains/:id/pages/:pid/restore-archived` now enforce `filterMarkdown(..., seen.ok, canGlobal)` / `readableMany` + `pageVisible` (stripping restricted archived pages and refusing unauthorized restore with `404`). `buildProfileSnapshot` uses authoritative `proposalSources` and excludes caller's own authored proposals on shared brains (Separation of Duties parity with `/v1/review`), and `resolveActionsFromSnap` scopes errored MCP alerts to `brainSet`.
  15. **Gap `start-page` & `dismiss` Hardening (`workers/api/src/brains/gaps.ts`):** Enforces `s.switches.contribute` (`503`), R-110 `detectSensitivity` on shared brains (`422`), `entEvalRule` (`403`), `readableMany` on citations, and fail-closed `audit()` (`503`).
- **Tenant Bootstrap, Workspace Floors & Full Governance Rules Enforcement (`workers/api/src/admin/enterprise-{routes,store}.ts`, `workers/api/src/env.d.ts`, `workers/api/src/uxv2/export.ts`, `workers/api/src/brains/data.ts`, `workers/api/src/wiki/routes.ts`, `workers/api/src/agent/views.ts`):**
  16. **Hardened Tenant Bootstrap (`POST /v1/admin/bootstrap`):** Requires constant-time `X-Bootstrap-Token` matching `BOOTSTRAP_TOKEN` (or `SEED_TOKEN` in `dev` only); returns `503 bootstrap_disabled` when unconfigured; rate-limited (`5/min`) and fail-closed audited.
  17. **Workspace Security-Floor Immutability & Parent Validation:** `POST /v1/admin/workspaces` validates circle `parentId` is an existing non-NDA `department` (`400 invalid_parent`); `PUT /v1/admin/workspaces/:id` rejects unilateral downgrades of `nda`, `restricted`, or `aiProcessing: "not allowed"` (`422 security_floor_downgrade`).
  18. **Hardened & Complete Governance Rules:** `validateRuleFloors` rejects `allow_notify` on shared brains for `actorType: "any"` / omitted as well as `"agent"`, covering `propose_page`, `propose_change`, `mcp_ingest`, and `promote_to_global`. Wired `entEvalRule` across ALL 7 declared `RULE_ACTIONS` (`export`, `import`, `propose_page`, `propose_change`, `promote_to_global`, `share_view`, `mcp_ingest`, plus gap `start-page`).
- **Gates verified (100% pass across all 9 workspaces):**
  - `pnpm lint` (`biome check .`): **0 errors, 0 warnings** (579 files).
  - `pnpm typecheck` & `pnpm build`: **0 errors, 0 Vite chunk-size warnings** across all 9 workspaces (318.91 kB main chunk / 96.58 kB gzip).
  - Tests (**105/105 test files, 1,380/1,380 tests passed**): `fixtures` 23/23, `contracts` 119/119 (5/5 files), `policy` 74/74 (4/4 files), `audit` 10/10, `connector` 53/53 (5/5 files), `ops` 16/16, `mcp` 102/102 (12/12 files), `web` 118/118 (14/14 files), `api` **865/865 across 62/62 files** (Batch 1: 31/31 files / 465 tests; Batch 2: 31/31 files / 400 tests, including new `test/security-hardening.test.ts` 8/8).
- **Deploy note:** Set `BOOTSTRAP_TOKEN` (optional — omit in steady-state prod so `/v1/admin/bootstrap` stays `503 bootstrap_disabled`) and `MCP_CRED_KEY` (64-char hex) before staging/prod deploy.

## 1000x Enterprise Supercharge: Zero-Waterfall Hydration, 7-Domain Hybrid GenUI, Bidirectional Governed MCP & Interactive Brain Graph on `main` (2026-12-06, nothing pushed, nothing deployed)

Built on top of the enterprise-ready baseline to elevate performance, adaptive GenUI depth, bidirectional MCP governance, and visual knowledge exploration:

- **10x–100x Performance (Zero-Waterfall Hydration + Code Splitting):**
  - `GET /v1/agent/adaptive-home` (`workers/api/src/agent/data.ts`) now walks every locked GenUI leaf, hydrates canonical frontend cache keys (`status|...`, `facts|...`, `col|...`, `gaps|...`, `actions|...`, `topics|...`, `matrix|...`, `questions|...`, `radar|...`, `mcpfeed|...`) in parallel from the single-pass `ProfileSnapshot` (0 duplicate DO RPCs), returns `{ hydrated, timingMs, secondaryLens, hybrid }`, and emits `Server-Timing: profile;dur=..., hydrate;dur=..., total;dur=...`.
  - `apps/web/src/agent/resolve.ts` seeds a synchronous in-memory `values` cache immediately upon receiving `/adaptive-home` (`seedResolveCache` / `peekResolveCache`) so `useResolved` initializes synchronously with **0 waterfall requests and 0 skeleton flashes**.
  - Route-level `React.lazy()` code-splitting for all 17 secondary routes in `apps/web/src/App.tsx` + `manualChunks` (`vendor-react`, `vendor-icons`, `vendor-openui`) in `apps/web/vite.config.ts` reduced the main chunk to **318.91 kB** (96.58 kB gzip) with **0 Vite chunk-size warnings**.
- **1000x Adaptive Knowledge-Driven GenUI (7 Domains + Dynamic Hybrid Synthesis + 10 Adaptive Leaves):**
  - Expanded domain profiling (`packages/contracts/src/agent-ui/`, `workers/api/src/agent/profile.ts`) from 5 to **7 enterprise domains** (`business`, `delivery`, `client`, `engineering`, `executive`, `governance`, `personal`) + **`auto` Dynamic Hybrid Synthesis** (blends primary + secondary domain when affinity >= 70%).
  - Added 3 Zod-strict, query-only GenUI components + fail-closed data endpoints: `ActionQueue` (`/v1/agent/data/actions`), `TopicCloud` (`/v1/agent/data/topics`), and `HealthMatrix` (`/v1/agent/data/matrix` — strictly brains, NEVER people).
  - Upgraded Adaptive Home (`apps/web/src/views/home/Home.tsx`) with all 8 vision lens pills persisted in `localStorage`, Hybrid badge, `timingMs` speed badge, **"Why this vision?" Explainability Drawer**, and **Quick Capture** modal.
- **1000x Universal Bidirectional Governed MCP Hub:**
  - **Governed Pre-Store Dry-Run Preview (`POST /v1/mcp-hub/connections/:id/preview`):** pure dry-run returning formatted Markdown, extracted facts, stripped personal segments, R-110 flags, governance rule verdict, and `publishMode` (`review` vs `direct`) with zero writes.
  - **Scheduled Capture Recipes:** `scheduleInterval` (`manual` | `hourly` | `daily` | `weekly`), `nextRunAt`, `runCount`, backward-compatible SQLite `ALTER TABLE` migrations in `McpHubStore`, and fail-closed `POST /v1/mcp-hub/sync-due`.
  - **Enterprise Connector Quick-Start Templates** in Add MCP Server modal (Salesforce, HubSpot, Jira, Linear, GitHub, Confluence, Notion, ServiceNow — zero fake URLs).
  - **Opt-In Live External MCP Federation in Ask (`POST /v1/ask` with `includeMcp: true`):** streams clearly labeled `event: mcp_citation` results alongside internal wiki citations (respects `mcp_external` kill switch and blocks on NDA/no-AI account targets).
  - **Bidirectional Inbound MCP Gateway (`workers/mcp/src/tools.ts`, `workers/api/src/auth.ts`):** registered 4 new strictly read-only OAuth tools (`get_my_knowledge_profile`, `list_knowledge_gaps`, `list_external_mcp_sources`, `query_external_mcp`, total 22 contract tools), all enforcing `secondary.read` + HMAC-signed internal forwarding.
- **Interactive Brain Knowledge Graph Explorer (`GET /v1/brains/:id/graph`, `apps/web/src/views/brains/GraphTab.tsx`):**
  - Strictly source-ACL-filtered via `needBrain(c, id, "read")` + `seeBrains(c, [b])` (zero restricted page or edge leakage), bounded to 120 nodes / 260 edges (`wikilink` + `shared_source`), rendered via zero-dependency pure SVG (6.42 kB lazy chunk) with collection legend, live search highlight, zoom, node inspector panel, and accessible `TwinTable` toggle.
- **Gates verified:**
  - `pnpm lint` (`biome check .`): **0 errors, 0 warnings**.
  - `pnpm typecheck` & `pnpm build`: **0 errors**, **0 Vite chunk-size warnings** across all 9 workspaces.
  - Tests: `fixtures` 23/23, `contracts` 118/118 (5/5 files), `policy` 74/74, `audit` 10/10, `connector` 53/53, `ops` 16/16, `mcp` 102/102 (12/12 files), `web` 118/118 (14/14 files), `api` 61/61 files (Batch 1: 30/30 files passed; Batch 2: 31/31 files / 397/397 tests passed).
  - Live local stack smoke test (`node scripts/dev-all.mjs --seed --no-build`): verified `200` on `/` (code-split SPA), `GET /v1/agent/adaptive-home` (`head_bid` -> `business`, 8 brains, 10 leaves hydrated in **206 ms**, `Server-Timing: profile;dur=127, hydrate;dur=79, total;dur=206`; `ceo` -> `executive`, 62 brains, 8 leaves hydrated in **662 ms**; warm 1-brain home in **21 ms**), `/v1/agent/data/{actions,topics,matrix}`, `/v1/brains/c_bid/graph` (10 nodes, 5 edges, 4 collections) + `404` on unauthorized NDA `a_calypso`, `/v1/mcp-hub/connections`, `/v1/admin/operate` (`readinessOk: true`), and `:8788/health`.

## Enterprise Readiness, Universal External MCP Hub & Adaptive Knowledge-Driven GenUI on `main` (2026-12-06, nothing pushed, nothing deployed)

Removed all demo/mock browser baggage and shipped full end-to-end enterprise capabilities while preserving every fail-closed security invariant:

- **Demo / Mock Removal:** Deleted `prototypes/`, `apps/web/src/mock/*`, `apps/web/src/test/mock.test.ts`, `e2e/playwright.mock.config.ts`, `e2e/v4.e2e.ts`, `e2e/v5.e2e.ts`, `e2e/v6.e2e.ts`, and `workers/api/test/uxv2-mock-contract.test.ts`. Removed all `VITE_MOCK` and `X-Demo-Persona` browser UI paths (`Shell.tsx`, `Sidebar.tsx`, `api.ts`, `state.tsx`, `vite.config.ts`) and added real `Sign out` + test-only `apps/web/src/test/http-stub.ts`. Backend `ENVIRONMENT === "dev"` seams remain solely for existing security regression suites; staging/prod fail closed.
- **Universal External MCP Connector Hub (`workers/api/src/mcp-hub/`, `apps/web/src/views/mcp/`, `/connectors`):**
  - Connects any external Streamable HTTP / JSON-RPC 2.0 (+ SSE) MCP server with `none`, `bearer`, `api_key`, `oauth2_client_credentials`, or `custom_headers` auth.
  - Credentials encrypted at rest with AES-GCM-256 (`MCP_CRED_KEY`, fail-closed in prod, masked `secretHint` only, never logged or returned).
  - Strict SSRF protection (HTTPS-only, blocks private/link-local/metadata IPs; loopback blocked outside dev), 15s timeout, 2 MB cap.
  - Scope isolation (`personal`, `brain`, `tenant`), per-tool permission matrix (`allow_ingest`, `allow_read`, `deny`), governed ingestion into target brains under caller rights + R-110/R-111 sensitivity checks + `excludePersonalSegments` + deterministic fact extraction (`itemKind: "note"`), saved capture recipes + live sync, GDPR erasure on `erasePrincipal()`, and emergency kill switch `mcp_external` (503 fail-closed).
- **Adaptive Knowledge-Driven GenUI (`packages/contracts/src/agent-ui/`, `workers/api/src/agent/{profile,data}.ts`, `apps/web/src/agent/AdaptiveLeaves.tsx`, `apps/web/src/views/home/Home.tsx`):**
  - Added 7 Zod-strict, query-only GenUI components (`StatusStrip`, `FactBoard`, `CollectionFeed`, `ReviewQueue`, `KnowledgeGaps`, `McpFeed`, `RadarChart` — strictly brains, never people) and 4 read-only agent tools (`user_profile`, `knowledge_gaps`, `mcp_list_connections`, `mcp_query`), bringing the read-only agent toolset to 9.
  - Server-side `UserKnowledgeProfile` inference (`workers/api/src/agent/profile.ts`) + single batched `GET /v1/agent/adaptive-home?lens=...&lang=...` eliminates the Home N+1 request waterfall and adapts Home automatically across `business`, `delivery`, `executive`, `governance`, and `personal` lenses with interactive lens switching and MCP/brain `lockTree` enforcement.
- **Enterprise Operations, Governance, Gaps, Trash & UX:**
  - Dynamic workspaces CRUD (`/v1/admin/workspaces`, departments/circles/NDA accounts with AI contract controls overlaid in `org.ts`), Brain Governance Rules engine (`/v1/admin/rules` + `/simulate`, tighten-only hard floors enforced on push & MCP ingest), Operate & Health console (`/v1/admin/operate` + kill switches), real Knowledge Gaps workflow (`wiki_gaps`, auto-captured on unanswered `/v1/ask` with R-110 PII drop, `start-page`, `dismiss`), real Trash & archived page restore (`/v1/brains/:id/trash`, `restore-archived`), DO-level watermarked insights cache (`BrainBase.brainInsightRaw`), `⌘K`/`Ctrl+K` `CommandPalette`, and upgraded Review Desk (`Waiting.tsx` KPIs, priority badges, kind filters, `J`/`K`/`Enter` navigation).
- **Gates verified:**
  - `pnpm lint` (`biome check .`): **0 errors, 0 warnings** across 573 files (cleared all 34 pre-existing CSS `noDescendingSpecificity` warnings).
  - `pnpm build` & `pnpm typecheck`: clean across all packages, web, and all 5 workers.
  - Tests: `fixtures` 23/23, `contracts` 118/118, `policy` 74/74, `audit` 10/10, `connector` 53/53, `ops` 16/16, `mcp` 101/101, `web` 117/117 (14/14 files), `api` 61/61 files passed (including new `mcp-hub.test.ts`, `adaptive-genui.test.ts`, `enterprise-features.test.ts`).
  - Live local stack smoke test (`node scripts/dev-all.mjs --seed --no-build`): verified `200` on `/`, `/v1/health`, `/v1/agent/adaptive-home` (`head_bid` -> `business`, `consultant` -> `delivery`), `/v1/mcp-hub/connections`, `/v1/admin/operate`, `/v1/admin/workspaces`, `/v1/admin/rules`.
- **Deploy note:** Set `MCP_CRED_KEY` (64-char hex) via `scripts/deploy.sh` (already wired via `single_secret api MCP_CRED_KEY`) before staging/prod deploy.

## v6 My Agent and v5 polish on `main` (2026-11-05, Claude, nothing pushed, nothing deployed)

Design `docs/DESIGN-V6-MY-AGENT-GENUI.md` (section 6 is the UI map); shapes `docs/API-CONTRACT.md` "v6 My Agent"; spike and benchmark `docs/research/OPENUI-SPIKE.md`.

- **Spike verdict: adopt `@openuidev/lang-core` 1.1.0 (parser and prompt compiler only), hybrid.** Our Zod validation (`packages/contracts/src/agent-ui/view.ts`) is the security boundary; its runtime is never imported. Its install `postinstall` sends telemetry, so `pnpm-workspace.yaml` denies it in `allowBuilds`. Benchmark (estimate, no API key, js-tiktoken o200k): line format 26% fewer output tokens than minified ViewPlan JSON, 63% fewer than pretty JSON; prompt 22% smaller. Re-run `packages/contracts/scripts/bench-tokens.ts` with `ANTHROPIC_API_KEY` for exact counts.
- **Gotcha fixed:** the library must be built lazily (it calls `crypto.randomUUID`, forbidden in Worker global scope; unit tests in workerd did not catch it, `pnpm e2e` did). A contracts test now guards the import.
- **API:** `workers/api/src/agent/` (turn SSE with live line streaming and a `reset` event, read-only tools, saved views, shares, per-viewer `lockTree`). Deterministic planner answers when the AI gate refuses. Tokens go to Usage (capability `agent`), receipts hold ids only. Never run against the live Anthropic API (no key): the stream and tool loop are tested against a stub.
- **Web:** `apps/web/src/agent/` (lazy chunk; main bundle +5.8 kB gzip), My Agent panel (Cmd/Ctrl+J), `/agent`, `/agent/shared/:id`, pinned grid on Home, Brain My view tab, Settings My Agent (per device), FR/EN, dev mock for turn and views.
- **v5 polish:** relevance scores now spread (idf, repeats, coverage, links), name pills never touch nodes, centre, collection names or each other (`placePills`, leader lines), denser ring packing with a clear halo at the zone edge, cards in a row align. The full-page "gap" was a screenshot artefact (sticky bar stitched into an element capture); the spec now uses a tall viewport and asserts no empty band.
- **Gates at the last run:** build, typecheck clean; `biome check .` 0 errors (34 warnings, all but two in files untouched by v6); tests fixtures 23, contracts 114, policy 74, web 115, audit 10, connector 53, ops 16, api 848, mcp 101; Playwright real stack 16 passed (twice), mock stack 45 passed. Screenshots `e2e/screens/v5-*.png`, `v6-*.png` (git-ignored).
- **Open:** live Anthropic call and exact token counts; the `agent.css` specificity warning; the real-stack personal workspaces survive a reseed (v6-real cleans its own views); planner tie-break picks brains alphabetically.

## v5 Brain Insights on `main` (2026-11-05, Claude Opus, nothing pushed, nothing deployed)

Design: `docs/DESIGN-V5-BRAIN-INSIGHTS.md`; shapes: `docs/API-CONTRACT.md` "v5 Brain Insights".

- API: `GET /v1/brains/:id/insights` and `GET /v1/brains/overview` (`workers/api/src/brains/insights.ts` pure aggregation, `insights-routes.ts`, `BrainBase.brainInsightRaw` in `store.ts`). Per brain, from pages the caller can read only; proposals count only when every source their title could show is readable; Personal is the owner's; overview adds no tile for a brain the caller cannot open. Constellation zone is 85, dots bucketed above 640 pages (`legend.perDot`), five named pages kept out of buckets, seeded layout (`seed`). Extra query params beyond the design: `scoreKind`, `focus`, `window`. Tests `v5-insights.test.ts`, `v5-insights-units.test.ts`.
- Web: `apps/web/src/insights/` (InsightCard, DotConstellation with canvas above 2000 dots, FitBars, TimelineBars, ActivityGrid, Beeswarm, SegmentBar, Funnel, KpiTile, QueryChips, Segmented, FocusPanel, InsightsTab, Glance, `layout.ts` seeded geometry). Brain page has Contents and Insights tabs (`?tab=insights`); "Your brains at a glance" on Home and All brains (2+ brains). FR/EN in `i18n/v5.ts`. Mock data `mock/v5.ts` (larger page counts than the brain pages show; localStorage `secondary.mock.dots` makes `c_bid` 1500 dots for the perf check).
- Choices to know: click on a named node selects it (focus panel for that page, "Open page" in the panel), it does not navigate. Account status select files a proposal ("Account status" page via push/page) so it goes through review; the shown status is derived from the last edit. "Ask this brain" opens the Home Ask card (Ask is not brain scoped). `seenAllRate` is 100 when any approval went through review (server enforces seen changes).
- Gates: build, typecheck, biome clean. Tests: web 77, api 769, mcp 101, policy 74, contracts 91, fixtures 23, connector 53, audit 10, ops 16. Mock e2e 31 (`e2e/v5.e2e.ts`: axe 1280/400, FR+dark, keyboard, table twins, hover timing at 1500 dots p95 under 1 ms of main-thread work), real stack 13 (`e2e/v5-real.spec.ts`). Screenshots `e2e/screens/v5-*-1440.png`, `v5-insights-400.png`, `v5-insights-fr-dark.png`, `v5-real-home-*.png`; compared with the references twice (constellation radius and density, pill size, funnel taper, type size).
- Gaps: no pinned "best page" tooltip on a bucketed beeswarm; ring labels sit on one diagonal; `/v1/brains/:id/insights` is computed per request (no cache).

Updated: 2026-11-05. By: Claude (Opus, v5 insights).

## v4 UI on `main` (2026-11-05, Claude Opus, nothing pushed, nothing deployed)

Design: `docs/DESIGN-V4-BRAINS-UI.md` (normative). Shapes: `docs/API-CONTRACT.md` "v4".

- Web (`apps/web`): new light-default shell (Mantu logo from `public/brand/`, search bar, sidebar with Home, Waiting for you badge, Private, governance brains with Accounts expanding to account brains, Company Global, All brains, user menu with Settings, language, dev persona). Dark mode in Settings > Appearance (`lib/theme.ts`, tokens in `styles/tokens.css`, shell in `styles/v4.css`). Views: Home, brain page (`lib/contents.ts` builds collections, Sources > Session reports > person folders and loose pages from the wiki index), page reading, Members and access (`views/brains/Access.tsx`, `Choice.tsx`), Waiting for you (`views/waiting/`), proposal view with inline diff and change markers, Settings (`views/settings/`: Profile, Your brains, Agents with tabs, Sign-in and security, Privacy, Appearance, Usage, Members and Pilot access for admins, Journal), search, All brains with request access. FR and EN in `i18n/v4.ts`.
- Removed: Map, Today, Accounts, Governances, Review, Routines, Usage as top-level, the node drawer, palette, tour, generated views (`genui`), brief views, `Personal.tsx`. Unused CSS pruned.
- Seen changes: Approve needs `seenChanges {revisionHash, indexes}` on every path (API 409 `changes_not_seen`). The proposal view marks a change seen after it has been on screen, or from its "Mark as seen" button (keyboard and screen readers). Approve stays disabled until all are seen.
- API (earlier commits): `GET /v1/brains/nav`, `GET /v1/brains?scope=all`, MCP `list_brains`, `propose_page`, `propose_change`, `write_session_report`, cross-brain isolation tests (3 leaks fixed, see `workers/api/test/v4-isolation.test.ts`). Waiting items now carry `detail.authorId`.
- Tests: web 54, api 746, mcp 101, policy 74, contracts 91, fixtures 23, connector 53, audit 10, ops 16. Mock e2e `e2e/v4.e2e.ts` 22 tests (`pnpm --filter @secondary/web e2e:mock`). Real stack `e2e/v4-real.spec.ts` 9 tests plus `mcp.spec.ts` (`pnpm e2e`, needs `pnpm dev:all`): sidebar per persona, MCP proposal lands in the right brain's waiting list, seen-changes rule, request access loop, axe at 1280 and 400, French and dark. Screenshots in `e2e/screens/v4-*.png` (mock) and `v4-real-*.png`.
- Gaps: Trash lists nothing (the API does not expose archived pages). "Publish them" opens the waiting list for that brain (a bulk publish would skip the seen rule). Profile shows Entra claims only when `/v1/me` carries `profile` (the API does not yet, the mock does). Adding a member by e-mail resolves through `/v1/admin/principals` (stewards and admins), otherwise the typed value is sent as a principal id. The real schema lists many empty collection types, the page hides them unless the brain's template expects them. Dev mock keeps state in memory, so e2e moves inside the app after a write.
- Not done: no deploy, no push. The v3 note below still lists the dev `LandingPages` class deletion migration (applies on the next api deploy).

Updated: 2026-11-05. By: Claude (Opus, v4 UI).

## v3 brains integrated on `main`; Studio, LP and Digest removed (2026-11-05, Claude Opus, nothing pushed, nothing deployed)

Studio, LP and Digest removed by sponsor decision 2026-11-05.

- Merged `v3/api` then `v3/web` (68dac10) `--no-ff` on top of UX v2. Then removed by decision: the Studio view and rail item, Landing Page Studio (`workers/api/src/lp`, `/v1/lp/*`, MCP `lp_*` tools, `packages/lp-template`, `workers/pages`, web LP views and mocks, LP e2e specs) and the Weekly Digest (`uxv2/digest*`, the Monday ops cron, the web digest UI). Contract sections, deploy-script steps, binding inventory, backup (`kind=lp`) and rights erase entries are gone too. Also dropped the LP-only `channels` and `metric` fields of the story permission route. Web information architecture otherwise unchanged (a redesign follows, `docs/DESIGN-V4-BRAINS-UI.md`).
- Cloudflare: nothing deleted. The dev api worker still has the `LandingPages` object class and its `secondary-pages-dev` bucket and `secondary-pages-dev` worker exist. `workers/api/wrangler.jsonc` adds migration `v3` (`deleted_classes: ["LandingPages"]`) for dev; deploying the api applies it (data of that class is destroyed then). Remove the pages worker and bucket by hand after confirming.
- Gap 1, Everyone at Mantu: `Ctx.openBrains` (tenant table `open_brains`, in the tenant snapshot, set by `PUT /v1/brains/:id/access`) lifts a team or Company Global brain to content for any recognised person, `AdmittedView.lifted`, `canDoInView` allows only `view_structure` and `view_content` there. Never account, NDA, restricted, contacts, Personal, nor a node under a restricted or NDA ancestor (the engine re-checks, whatever the table says). Only `reader` is offered. Opening takes two people (M-8, `brainopen:` key); closing one. Tests: `packages/policy/test/everyone.test.ts`, `workers/api/test/brains-everyone.test.ts`.
- Gap 2, import dry run: `POST /v1/brains/:id/import?dryRun=1` returns the classifier verdicts and writes nothing; the wizard's check step shows them before the import button (`views/brains/Import.tsx`). Gap 3: `GET /v1/agents/config` returns `{mcpUrl}` from the api var `MCP_PUBLIC_URL` (dev: `https://secondary-mcp-dev.tony-walteur.workers.dev`; staging and prod empty, set per environment; `scripts/dev-all.mjs` points it at localhost); Agents uses it and guesses only on null. Gaps 4 and 5 dropped (LP only).
- Security review `V3-LP-SECURITY-REVIEW.md`, fixed with tests that failed before: H-2 stored brain role checked on Questions list, single decide and batch (`review`, `approve_release`) and on the hidden-version read (`edit`); M-3 an MCP call must carry `grant_id` (api 400 `grant_required`, mcp 403 `grant_unknown`), a bad connection id is 400, `POST /v1/agents/revoke-all {confirm:true}`; M-4 raising a field's visibility or dropping a sensitive field needs a second person bound to the exact schema; M-5 an MCP proposal never publishes directly; M-7 the zip total is counted on real bytes, overlapping entries and local-name mismatch are refused (`test/zip-craft.ts`); M-8 as above. Skipped with LP: H-1, M-1, M-2, M-6. Not done (low): L-5 journal counts for non-deciders, L-6 co-owner demotion needs no second person, L-7, L-8 (dry run `replaces` can confirm a page id).
- Tests: `workers/api/test/v3-security.test.ts` (H-2, M-4, M-5, M-7), `brains-everyone.test.ts`, `brains-agents.test.ts`, `workers/mcp/test/grant.test.ts`, `apps/web/src/test/import-wizard.test.tsx`.

Updated: 2026-11-05. By: Claude (Opus, v3 integration).

## Landing Page Studio integrated on `main` (2026-11-05, Claude Opus, nothing pushed, dev redeployed)

Merged `lp/api` (earlier) and `lp/web` (d92ecd6) `--no-ff`. Worktree `.worktrees/v3-api` untouched.

- Renderer: the premium template is now the shared package `packages/lp-template` (`@secondary/lp-template`, pure, no imports). Web preview and API both use it. `workers/api/src/lp/render.ts` keeps `LandingRenderData` and maps to it (`preview` = template mode `public`, `published` adds the consent banner and the one beacon script). Images: `/p/<slug>/i/<n>` only when published, inline `data:` otherwise; no `https:`. No inline style attribute. The pages worker CSP stays hash based (`style-src` and `script-src` by sha256, `img-src 'self'`); the template also takes a `nonce` for the style. The web frames (editor, review, list thumbs) apply the CSS as a constructed stylesheet because the app CSP has no inline style. Footer claims are real now (closing date from `expiresAt`, "reviewed by a second person"); with no references the work section is left out.
- Web and API aligned: list rows carry `stats` (`byDay` objects), drafts carry `url`, `expiresAt`, `updatedAt`, contact `title`; check `fix` is `{label, text?, removeReference?}` with slot `reference:<pageId>`; release question title "Landing page: role at company", options "Approve page"/"Ask for changes", `detail.landing = {id, draft, previous}`; `references` returns an array; reference `metric` only when the story permission carries `metric` (permission route accepts `metric:{value,label}`). Contract test `workers/api/test/lp-mock-contract.test.ts`.
- Language: one language per page. Deterministic composer and mock use theme words in the page language (the typed angle is never pasted); `clientPhrase` has sector names per language (unknown sector is left out); "the client" and contact placeholders handled; AI slots in the other language are refused (`lp/lang.ts`). Tests in `lp-integrated.test.ts`.
- Ops: `POST /v1/admin/switches {switch:"lp", enabled:false, takeOffline:true}` takes published pages offline (audited per page). Person erasure removes their pages and redacts them as contact (incl. snapshots). LP store is backup target `kind=lp`; restore re-expires and re-applies erasures. Dev reseed empties the LP store.
- Bugs found by running for real: pages worker called `crypto.getRandomValues` in global scope (workerd refuses; the worker would not start), now lazy. App CSP blocked data-URI fonts; vite no longer inlines fonts. `scripts/dev-all.mjs` now also runs the pages worker (8790) on the same local bucket; `e2e/lp-real.spec.ts` drives compose, review, publish and the public page in a browser.
- Gaps: brain pages carry no images, so the visual picker is empty on the real stack. Page copy from the brain stays in the language of its page.
- Gates: build, typecheck, biome clean. Tests: lp-template 9, fixtures 23, contracts 91, policy 57, connector 53, ops 17, audit 10, pages 14, web 72, mcp 89, api 665. Playwright real stack 54 passed, mock suite 53 passed.

Updated: 2026-11-05. By: Claude (LP integration).

## v3 brains backend, WS-A (2026-11-05, Claude Opus, branch `v3/api`, not merged, nothing deployed)

Design: `docs/DESIGN-BRAINS-V3.md`; shapes: `docs/API-CONTRACT.md` "v3 brains" (first commit 4a1eb8f, amended with what the build settled).

- policy: `packages/policy/src/brains.ts` (pure): brain type of a node, role ladder (reader to owner) mapped to policy actions, `roleAllows` (a stored role only narrows), bounds for publication mode and Everyone at Mantu. Engine untouched.
- api `workers/api/src/brains/*` (one mount line in `routes.ts`): `routes.ts` directory, home, template, access, guide, coach; `data.ts` fields, hidden versions, import, journal; `agents.ts` connections and pilot cohorts; `store.ts` `BrainBase` (between `WikiBase` and `Workspace`, tables in `WIKI_TABLES`); `importers.ts`, `unzip.ts`, `sanitize.ts`, `fields.ts`, `model.ts` (templates, health, field schema).
- Touched elsewhere, small: `wiki/routes.ts` (stored-role cap in `open()`, `publishDirect` on propose, hidden-version rules on history and `?rev=`, `fields` on the page read), `wiki/store.ts` (`publishDirect`, hidden columns in history, journal left out of lint), `wiki/engine.ts` (dreaming skips journals), `uxv2/questions.ts` (filters, `POST /questions/batch`, one `resolveQuestion` for both), `uxv2/export.ts` (`properties`, none fields only), `uxv2/digest.ts` (Journal section), `security.ts` (the import route takes zip or JSON up to 5 MB, everything else keeps 32 KB JSON), `tenant-policy.ts` (`agent_grants`, `pilot_cohorts`), `auth.ts` (records and enforces agent grants, MCP allowlist gets guide and coach propose), `internal-auth.ts` (optional `grant_id`, `host`; the two copies stay identical).
- mcp: `get_brain_guide`, `coach_propose_structure` (no tool applies a structure); every call carries the grant id and host; on `connection_revoked` the worker deletes the OAuth grant, so a revoked token is dead at both ends. `packages/contracts/src/agent-host.ts` labels the host.
- Rules worth knowing: Personal Brain publication default stays `review` (direct only when set); a stored brain role never widens; restricted brains: membership adds use the governance change (two-person), role changes use `requestSecond`; personal-sensitivity fields hold values only in a Personal Brain; confidential fields show to editors and never to an agent session; export and AI see `none` fields only; a stored `direct` is ignored the moment a brain stops allowing it; imports never publish in a shared brain.
- Open: Everyone at Mantu is stored and bounded but does not widen the admitted view (needs an engine change); a pending membership on a restricted brain keeps its stored role until the change applies (role caps nothing while not admitted); pilot invitations are matched by address, so erasure removes them only for people the directory knows; agent grants of a person with no directory row cannot be erased by address; no web yet (WS-B).
- Gates: build, typecheck, `biome check .` clean (29 old CSS warnings). Tests: fixtures 23, contracts 91, policy 63, web 62, audit 10, connector 53, ops 17, pages 13, mcp 95, api 728 (1155 in all). Not run: Playwright (no web changes here).

Updated: 2026-11-05. By: Claude (Opus, v3 WS-A).

## Landing Page Studio backend (2026-11-05, Claude, branch `lp/api`, not merged, nothing deployed)

Design: `docs/DESIGN-LP-STUDIO.md`; contract: `docs/API-CONTRACT.md` "Landing Page Studio" (including `LandingRenderData`).

- api: `workers/api/src/lp/*` (store = new Durable Object `LandingPages` `LP`, migration v2; refs, compose, checks, render, review, stats, retention, questions, routes). One mount line in `routes.ts`, export in `index.ts`, `lp` kill switch (`switches.ts`, gate in `ops-admin.ts`), MCP routes in `auth.ts`, a release question in `uxv2/questions.ts`, a digest section in `uxv2/digest.ts`, expiry in the ops retention job, optional `channels` on the story permission route (`ux/records.ts`). New bucket binding `PAGES`, var `PAGES_BASE_URL`.
- pages: new `workers/pages` (`secondary-pages-<env>`): bucket plus per-page counter only. `deploy.sh` creates the bucket and deploys it; `assert-eu.mjs` checks it.
- mcp: `lp_compose`, `lp_compose_batch`, `lp_list`.
- Open: a switch-off does not take published pages down (unpublish stays open); erasure of a person does not yet drop their landing pages (they expire at 90 days); the LP store is not in the ops backup.

Updated: 2026-11-05. By: Claude (LP backend).

## Dev wiki seed, role-aware suggestions, index-first answers (2026-11-05, Claude Opus, `main`, nothing pushed)

Problem was live: the deployed dev brain had 0 wiki pages and Ask said "unknown" to its own suggestions.

- Seed: `workers/api/src/wiki/seed-content.ts` (pure data per workspace: Company Global methods, department and circle pages, per account client, projects, opportunity, bids, internal success stories, interactions, decisions, commitments, risks, restricted contacts; three notes per persona's Personal Brain), `wiki/seed.ts` (`ensureWikiSeed`, `wikiSeedEnabled`), `Workspace.wikiSeedRun`. It goes through the ordinary ingest with `JobContext.seed` (deterministic extractor plus `seedPageDrafts` in `wiki/text.ts`), accepted at once as `origin: seed` (`verified_by seed:synthetic`; refused unless ENVIRONMENT is dev). Pages have an `origin` column (`seed` or `human`; a human edit makes it `human`), the page read returns it, export frontmatter has `origin` and `synthetic`, the reading pane shows "Synthetic seed". About 620 records and 730 pages in 69 workspaces, 2 s locally.
- Versioning: `TenantPolicy` `seed_version` plus a claim with a 2 minute lease (`seedClaim`, `seedDone`); `WIKI_SEED_VERSION` in seed-content.ts. Dev only, run from the auth middleware and from `/v1/admin/seed`; a reseed resets it. A rerun creates only missing records, never redrafts a page a person owns. `WIKI_SEED=off` disables it (vitest sets it, so other suites still start empty).
- Contacts: an item tagged `contacts` gates on `<account>:con` (`gateOfItem` in `wiki/store.ts`), so head of bid reads Acme but not its contact page.
- Ask: `GET /v1/ask/suggestions` (questions only from pages the caller can read, each worded from the page title); the web Ask uses it and falls back to the fixed list only when the request fails (mock). Deterministic answer is index first: question words minus stop words, title weighted, a list of up to 4 pages with one line and citation, then key points; unknown only when nothing readable matches.
- Tests: `workers/api/test/wiki-seed.test.ts` (18: pages per workspace, NDA, contacts and Personal Brain isolation, every persona's suggestions answer with citations, idempotent rerun, human pages kept, versioning, staging and prod never seed). e2e wiki spec no longer assumes an empty c_bid wiki and has a seeded-Ask test.
- Gates: build, typecheck, `biome check .` clean. Tests fixtures 23, contracts 91, policy 57, web 62, audit 10, connector 53, ops 17, mcp 87, api 609. Playwright real stack 51 passed, mock suite 26 passed.
- Not verified: the deployed dev tenant (behind Access, 302 from outside). Its first request after deploy runs the seed once (wait for it; if it is cut short the claim expires after 2 minutes and the next request resumes, since the run is idempotent).

Updated: 2026-11-05. By: Claude (Opus).

## UX v2 integrated on `main` (2026-11-05, Claude, nothing pushed, dev redeployed)

Merged `--no-ff`: `uxv2/api` (28e95e2), then `uxv2/web`. Worktrees `.worktrees/uxv2-*` removed (both clean). Design: `docs/DESIGN-UX-V2.md`; shapes: `docs/API-CONTRACT.md` "UX v2 endpoints".

- Client aligned to the API: `savedPct` is a fraction (0..1), shown as a percentage (`Ask.tsx`, `Usage.tsx`); contradiction `sources` are `{id,title}`; mock option actions are the API's (`prefer_incoming`, `keep_current`, lint `approve`/`reject`, release `approve`/`request_changes`); the client sends `revisionHash` from the question detail. `workers/api/test/uxv2-mock-contract.test.ts` runs the same call against the real API and the web mock (`apps/web/src/mock/uxv2.ts`) and fails when the mock has a field or JSON type the API lacks, or a `savedPct` outside 0..1.
- Bell root cause (`e2e/access-flow.spec.ts` now opens `/` again): the directory and every delivery know the seeded principal (`u_reviewer`), but since 07b1fda a dev persona signs in under its own address and so has another principal id; the bell read an inbox nobody wrote to. The old test only passed on Today because Today prints "waiting for review" itself. Fix: `admin/routes.ts` `inboxIds`, `admin/store.ts` `inbox` and `markRead` read and mark the session id plus, for a dev persona, the seeded person it stands for. Test `review-notify.test.ts` (failed on the old code).
- Weekly digest job: ops cron `23 5 * * 1` (all three environments) calls `POST /v1/internal/ops/digest` (ops-signed); `workers/api/src/uxv2/digest-job.ts` composes each directory person's digest under their own rights and stores a draft in their Personal Brain through the same `saveDraft` the manual route uses. Drafts only, no send path. The id is a hash of person and week, so a second run or a doubled cron adds nothing; a week with nothing to report makes no draft; a receipt `digest.scheduled` comes first. Tests `uxv2-digest-job.test.ts`, `ops.test.ts`; `environments.test.ts` lists the three crons.
- Gates: build, typecheck and `biome check .` clean (25 CSS `noDescendingSpecificity` warnings in `styles/uxv2.css`, left as they are). Tests fixtures 23, contracts 91, policy 57, web 62, audit 10, connector 53, ops 17, mcp 87, api 591 (991 in all). Playwright real stack 50 passed; mock suite (`e2e/playwright.uxv2.config.ts`) 26 passed. `bash scripts/deploy.sh dev` exited 0 (host behind Access, curl answers 302).
- Deploy note: the ops worker now has a third cron; deploy ops and api together.

Updated: 2026-11-05. By: Claude (UX v2 integration).

## Staging re-check items closed (2026-11-05, Claude Opus, `main`, nothing pushed, dev redeployed)

Source: `docs/security/STAGING-GO-NOGO.md` (OneDrive project). Each fix has a regression test that failed on the old code first and passes now. Nothing is left in `docs/security/ACCEPTED-RISKS.md` for these items (only the M-08 wording changed).

- N-02 `security-journal.ts`, `tenant-policy.ts` `importAll`: an append-only journal (`security_journal`, outside `SNAPSHOT_TABLES`, 90 days) records deprovisioning (`principal_status`), kill switches, NDA grants and revocations (with the console's reason and expiry), memberships and role changes. A tenant restore replays it, oldest first, and the revocation epoch never goes below the live value. Erasure drops a person's entries; a reseed clears it. Test `restore-security.test.ts`.
- N-01 `human.ts`, `TenantPolicy.humanIds` and `requestSecond(key, actor, now, email)`: one human is the Entra subject (tenant plus oid) or the normalised address. Content release and review, wiki decide, prod switch re-enable, rights export and erase, and "cannot erase self" compare it; Workspace `review`, `approve` and `wikiDecide` take the actor's other ids. Test `b2-sameperson.test.ts`.
- B2 M-02 `ops-internal.ts` `/restore`, `workers/ops/src/backup.ts`: outside dev the first request records (`ops_restore_request`, 202 `pending`), a different Access handle confirms the same snapshot within 24 h (`ops_restore`, `ops_restore_done`), the same person gets 409 `same_person`, no handle is 403 `actor_required`. Off by default (`RESTORE_ENABLED`). Tests `ops-restore-twoperson.test.ts`, `ops.test.ts`.
- N-03 `ops-admin.ts`: rights export is `POST /v1/admin/rights/export {principal}` behind the mutation guard; GET is 405. Test in `ops-rights.test.ts`.
- N-04 `ai/proof.ts`: `BRIEF_PROOF_KEY`, a secret the api alone holds (`deploy.sh` generates it with `single_secret api`, `dev-all.mjs` for local). No key, no proof. Test in `ai-routes.test.ts`, `environments.test.ts`.
- B2 M-06 `ai/routes.ts`, `ai/budget.ts` `withUserCap`: the planner writes an `ai.plan` receipt before the model call (audit down means deterministic plan), runs `contractGate` on the node's account and on any account the prompt names (unknown or not allowed means deterministic plan and a deny receipt), and briefs and planner share a per-person daily token cap (`AI_USER_DAILY_TOKEN_BUDGET`, default 40000).
- B1 M3 `packages/policy/src/engine.ts` `canDoInView(..., live?)`: `/v1/actions`, the review queue and the review decision pass the live record (author, status, revision). `own_drafts` needs author == caller and a draft or candidate status. Tests `prototype-checks.test.ts` 19b, `actions.test.ts`.
- B1 L3 `workers/mcp/src/config.ts`: `ALLOWED_REDIRECT_URIS` (exact URLs or `*` path prefixes) replaces the host list; port only on loopback, no credentials or fragment; `chat.openai.com` dropped; `/authorize` refuses a request without an S256 challenge. L4 `workers/mcp/src/rate-limit.ts`: per-address KV counters on `/register` (plus a per-address and a global daily cap), `/token`, `/authorize`; the edge rule is in `docs/runbooks/MCP-EDGE-LIMITS.md`. L5 `routes.ts` `visibleHits`: search reads pages of 50 until it has 25 visible hits (500 rows scanned at most). L6 `stubs.ts`: `DO_JURISDICTION=off` needs the local sign-in address too, and `scripts/assert-eu.mjs` stops `deploy.sh` unless the config says `eu`.
- Deploy: new secret `BRIEF_PROOF_KEY` (api only, set by `deploy.sh`, never printed). The mcp var `ALLOWED_REDIRECT_HOSTS` is now `ALLOWED_REDIRECT_URIS`. Pilot checklist item: add the Cloudflare rate limiting rule on the MCP host. Deploy all five workers together.
- Gates at the last run: build, typecheck and `biome check .` clean. Tests fixtures 23, contracts 91, policy 57, web 49, audit 10, connector 53, ops 15, mcp 87, api 515 (900 in all). Playwright 50 passed. `bash scripts/deploy.sh dev` exited 0; the api host answers 302 (Access), so `/v1/health` cannot be read back from outside.
- Not changed: N-05 and N-06 (info). The dev persona header stays dev only.

Updated: 2026-11-05. By: Claude (Opus, staging re-check items).

## B2 review, remaining findings closed (2026-11-05, Claude Opus, `main`, commits acac616 to 5f8887c, nothing pushed)

Source: `docs/security/B2-SECURITY-REVIEW.md` (OneDrive project) plus the wiki review L-07. Every finding was open in the code before this pass (checked one by one). Each fix has a regression test that failed on the old source and passes now. Accepted decisions: `docs/security/ACCEPTED-RISKS.md` (owner Tony Walteur).

- M-07 `admin/validate.ts`: manage_members, approve_release or review on `*` or a restricted scope, and any new or looser elevation, need a second approver. M-08 `admin/store.ts`: `gov_identity` remembers which address each principal id acted with; proposer, beneficiary, requester and elevation subject count as the same person under any id with that address. L-06: last-admin guard counts only holders who are not deprovisioned. I-05: inbox titles say "a restricted account" for NDA accounts. Tests `b2-governance.test.ts`. Commit acac616.
- I-01: docs and runbooks now say revocation is per request (roles and `active` are read every time); the epoch is a counter. I-03: MCP edge pre-check logs `mcp_switch_check_failed`. Commit ba2607b.
- L-03 `security.ts`: browser mutations are refused when `Sec-Fetch-Site` is not same-origin/none or `Origin` is foreign (same-site siblings included). Commit 370e089.
- M-04: the `connector` switch now stops `/v1/sources/:id`, source hits in search and wiki source reads. Commit 030536e. M-05: AI evidence checks `AI use with client` per owning account (`ai/evidence.ts` `ownerAllowsAi`). Commit 645d6b2. L-04: `/v1/briefs` returns a `proof` (HMAC, per tenant and person, 24 h) and `/v1/briefs/save` refuses a brief without it (`ai/proof.ts`). Commit e19807c.
- M-12: customer permission stores the exact external text (`permission.text`); a rewrite locks it until recorded again; `POST .../permission` takes `text`; the story form in the web app records text and permission together (e2e updated). Old permissions without `text` read as locked. Commit 07129fa.
- L-07: pending sign-ins are capped per address (10, `login_state.ip_hash`) and evicted busiest-first; a re-login deletes the session the browser held. Commits 4c9b583, 8d8ffbf. L-08: retag, prefs, first draft save and draft delete write receipts; a draft key must be `new` or an existing note. Commit 68a7af1.
- M-03, commit 68b3764: audit `/pseudonymise` lists only `<date>/<tenant>/` folders and pages by budget; the API runs the audit pass first, so a failure leaves nothing half done; each erase leaves a tombstone in `erasure_tombstones` (TenantPolicy, not in `SNAPSHOT_TABLES`, 90 days) and a tenant or workspace restore applies it again (`reapplyErasures`, `erasuresReapplied` in the restore answer); connector `userKey` is an HMAC under `CONNECTOR_HMAC_KEY` (signature `userKey(secret, email)`), `/internal/acl/forget` drops it on erase (`connectorCacheForgotten` in the summary).
- M-02 receipt, commit 2c4a707: `/v1/internal/ops/restore` writes `ops_restore` before and `ops_restore_done` after, under `ops:<handle>` (handle = SHA-256 prefix of the Access email or service token name, or `key` in dev), and returns 503 when the audit worker is down. The ops worker passes `actor=` (signed in the query).
- Wiki L-07, commit 5f8887c: each proposed fact carries `excerpt` (the source line, JSON element or record; the closest line for AI drafts), shown in the review only when the reader may read the source.
- I-02 and I-04 are accepted, not built (see ACCEPTED-RISKS). Dev reseeds clear tombstones.
- Deploy notes: no new secrets. api, audit, connector, ops and mcp must deploy together (the `userKey` change empties the ACL cache once; the erase walk and restore route changed on both sides).

Updated: 2026-11-05. By: Claude (Opus, remaining B2 review findings; earlier B3 wiki security fixes; Sonnet built B3). Earlier: tasks G0.7 and G0.8 of the roadmap.

## B3 wiki security review fixes (2026-11-05, Claude Opus, `main`, commits ac56af8 and d4f9508, dev redeployed, nothing pushed)

Source: `docs/security/B3-WIKI-SECURITY-REVIEW.md` in the OneDrive project. Regression tests: `workers/api/test/wiki-hardening.test.ts` (28 of 29 failed on the old code, all pass now). Existing wiki tests now decide as a second person and send `revisionHash`.

- H-01: `wikiDecide` refuses author, editors (`edits` table) and the author of a source (L-03). Approve needs `revisionHash` (`GET .../proposals/:id` returns `revision`, `revisionHash`, `approvals`, `required`). An edit bumps the item revision, so older approvals stop counting. Company Global proposals need 2 distinct approvers (`status: "pending"` after the first). Generated pages cannot be edited.
- H-02, M-01: every proposal carries `titleSources`; routes mask title, rationale, detail, fact text and queue rows as "restricted source" unless all are readable. Lines need every citation readable. A page with citations but none readable is hidden (index, read, history, search). The log stores ids only (`*.proposed {id, sourceIds}`); `GET .../log` looks titles up per viewer. `readableMany` in `wiki/routes.ts` batches the connector check once per request.
- M-02: `wikiForgetSources` runs from `sourceDelete`, `remove`, `purgeExpired`. `pseudonymise(from, to, aliases)` also rewrites text (email from `TenantPolicy.emailOfPrincipal`). Subject export carries the personal wiki.
- M-03: history `?limit&before` with `X-Next-Before`, 1000 line pages, coarse diff above 1000 lines, 500 pages per load. M-04: `generalise` and `residualIdentifiers` in `wiki/text.ts`, promote returns 422 when anything survives. M-05: `WIKI_SEARCH_PER_MIN`, `WIKI_WRITE_PER_MIN` (default 30), 20 hit pages per query, 10 minute ingest debounce, wiki gets 40% of the daily AI budget (own counter `wiki:<day>`).
- L-01 to L-06 done. L-07 (source excerpt beside each fact in review) not done. `wiki_jobs` gained an `attempts` column, added by a migration in the constructor.
- Dev limit: only `acme_lead` can both write and decide on `a_acme`, so the e2e wiki tests now run on circle `c_bid` (head_bid writes, reviewer decides).
- Deploy: `bash scripts/deploy.sh dev` exited 0 (audit, api, connector, mcp, ops uploaded). `https://secondary-api-dev.tony-walteur.workers.dev/v1/health` and `/v1/me` both answer 302 to the Cloudflare Access login, because an Access application now covers the whole host. `/v1/health` could therefore not be read back as 200 from outside. Check it with an Access token or from inside.
- Totals: biome clean, build and typecheck clean, tests fixtures 23, contracts 91, policy 56, web 49, audit 8, connector 50, ops 13, api 466, mcp 79, Playwright 50 passed.

## B3 Living Wiki (2026-11-05, Claude, branch `b3/wiki`, not merged, nothing deployed)

Design: `docs/DESIGN-LIVING-WIKI.md`. Contract: `docs/API-CONTRACT.md`, "Living Wiki". Code: `workers/api/src/wiki/*` (types, text, store, engine, routes, review, hooks), `apps/web/src/views/wiki/*`, MCP tools `wiki_search`, `wiki_read`, `wiki_propose`. Tests: `workers/api/test/wiki.test.ts` and `wiki-units.test.ts` (every acceptance test of the design doc), `workers/mcp/test/tools.test.ts`, `apps/web/src/test/wiki.test.tsx`, `e2e/wiki.spec.ts`.

Totals at the last full run: build, typecheck and `biome check .` clean. Tests: fixtures 23, contracts 91, policy 55, web 49, audit 8, connector 49, ops 6, api 386, mcp 79. Playwright 50 passed (axe on the wiki views, FR, 400 px).

How it is built:

- `Workspace` now extends `WikiBase` (`wiki/store.ts`): wiki tables live in the workspace's own object and are in snapshots, erasure and reseed. Review items are ordinary items of kind `wiki_ingest|wiki_lint|wiki_dream`, so `GET /v1/review` lists them (with `kind`). They are decided only through `/v1/wiki/:ws/proposals/:id/decide`, which applies the diff. `Workspace.load` refuses them for `/v1/actions`.
- Hooks (one line each): record create/update (`ux/records.ts`), Personal Brain note create/edit, connector upsert, and the new meeting record endpoint call `wikiNotify`, which queues an ingest job. A DO alarm runs jobs, lint daily and dreaming at 02:00 UTC. `WIKI_ALARMS=off` (set in the api vitest config) disables scheduling; `POST /v1/wiki/:ws/run` runs everything due. Jobs are claimed atomically, so an alarm and a manual run never take the same job.
- Ingest: triage by content hash, then the deterministic extractor (structured records, meeting records, `Decision:`/`Commitment:`/`Risk:` lines) or, when `ANTHROPIC_API_KEY` is set and the account contract says `allowed`, the model (single-source prompt, citation per claim, output validated, R-110 on input and output). Personal Brain never goes to a model.
- Promote to Global registers the released candidate in the global wiki (`wiki_promotions`), which publishes the page lazily on the next read. `submitCandidate` and `parseUserValidated` in `routes.ts` are now exported and passed into `wikiRoutes`.
- Citations are re-checked per caller on every read, search, ask and promote: the gate node must be at content level for the caller, and connector files need the connector's explicit yes (fail closed). Claims that lose all their sources are dropped.
- `workers/api/test/ops-rights.test.ts` erases the seeded `u_ceo` and reads receipts from a stub shared by all test files, so any other file that writes receipts as `u_ceo` can make it fail under parallel load (seen before B3 too). The wiki tests use their own CEO address for that reason. It passes alone.
- Do not run `biome check --write` and then `git checkout _relay/HANDOFF.md`: biome reformats this file, and the checkout throws the notes away.

Not done or not verified:

- No live model call (tests stub fetch). The AI path is exercised with a hostile fixture and a stub only.
- Briefs do not show wiki facts yet (the "unverified" badge exists in the wiki UI and API only).
- The dev mock (`pnpm --filter @secondary/web dev:mock`) has no wiki: the tab says it needs the live stack.
- Lint caps at 20 findings per kind per run. Schema editing has an object method (`wikiSetSchema`) but no route or UI.
- The Opus security review of the wiki surface is still to do (cross-workspace isolation is covered by tests, not reviewed).

## Current state

- Repo initialised on `main`, no remote, nothing pushed. pnpm workspace, TypeScript strict, Vitest, Biome, Node pinned in `.nvmrc`.
- `azure-pipelines.yml` runs install, lint, typecheck, test. It has not run on Azure DevOps yet.
- `packages/fixtures`: deterministic synthetic generator (2 tenants, 4 accounts with Calypso NDA-hidden, 12 people, 500 docs, 50 meetings, 10 transcripts with labelled personal segments in `personal-segments.json`, 16 canary tokens, 3 hostile docs). Output in `packages/fixtures/out/` (gitignored), small committed copy in `packages/fixtures/sample/`.
- Tests cover determinism, counts, canary isolation, email domain and a source guard.

## Next steps

1. Sprint 1 (identity and policy, EP-02 and EP-03): principal/tenant/membership tuples, Tenant Policy as single decision point, binding inventory test. Consume `canaries.json` for the two-tenant canary suite.
2. Contracts v1.2 landed in the OneDrive project at `spec/Secondary-PRD-v1.2-errata/` (20 schemas, 54 examples, ajv PASS re-verified 2026-11-04 by Claude Opus). Next: copy them into a `packages/contracts` package with the ajv validator as a committed test (the current validator script lives only in a temporary scratchpad), then validate fixtures against them.
3. New sponsor request: role-scoped Company Map (department radial view, CEO sees all Company Brain, department heads see their department). Design: `docs/design/COMPANY-MAP-DESIGN.md` in the OneDrive project, requirements R-112 to R-114, decisions D13 to D15. Slice 1 needs department scope in the membership/policy model only.
4. Keep domain code behind a storage interface until hosting is decided.

## Blockers

- Waiting on sponsor decisions D1 to D15 (D4 hosting blocks Sprint 1 scope; D10 fixture policy is already followed).
- Azure DevOps project and repo for the pipeline are not created; nothing is pushed.

## Notes

- Under the Claude Code sandbox, `pnpm install` fails with `ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK` (file locking blocked). Run it in a normal shell. Later pnpm commands may need `--config.verify-deps-before-run=false` inside the sandbox.
- Regenerate the sample with `pnpm --filter @secondary/fixtures generate:sample`. It rewrites `provenance.json` with a new timestamp.

## Phase 1 scaffold (B1), 2026-11-04

- Monorepo now has `apps/web` (React 18 + Vite), `workers/api` (Hono, DOs `TenantPolicy` and `Workspace`, R2, AUDIT service binding), `workers/audit`, `packages/policy`, `packages/contracts`. Root scripts: `build`, `test`, `typecheck`, `lint`, `dev`.
- pnpm is not on PATH: use `corepack pnpm` (run install unsandboxed). Worker tests use `@cloudflare/vitest-plugin` (successor of vitest-pool-workers, whose bundled workerd rejects the current compat date); the AUDIT service binding is stubbed in `workers/api/vitest.config.ts`.
- Worker typecheck runs `wrangler types` first (generated `worker-configuration.d.ts` is gitignored). `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` are empty until Access is configured.
- Nothing deployed, no Cloudflare resources created.

## B1 integration, 2026-11-05 (Claude, integrator)

State: `main` holds policy, api, mcp and web merged, security review fixes applied, web wired to the real API, local multi-worker stack and Playwright e2e working. Nothing pushed, nothing deployed, no Cloudflare resources.

Exact commands (use `corepack pnpm`; install unsandboxed; scripts call `pnpm`, so put a `pnpm` shim that runs `corepack pnpm` on PATH):

```sh
corepack pnpm install
corepack pnpm build && corepack pnpm typecheck && corepack pnpm lint && corepack pnpm test
corepack pnpm dev:all -- --seed        # api :8787 (web + /v1), mcp :8788, audit via binding; secrets in .dev/secrets.json
corepack pnpm e2e                      # Playwright (chromium: pnpm exec playwright install chromium); starts the stack if :8787 is down
corepack pnpm e2e:mcp [persona]        # scripted MCP host against :8788
corepack pnpm --filter @secondary/web dev:mock   # web with mock data
```

What changed beyond the three merges:

- Web: plane names are the policy names, lists are bare arrays, revisions are integers (shown as r3), `/v1/personal/targets`, contribute sends `user_validated` and acknowledges the server's flags (the browser scan is gone), review verdict is `changes_requested`, drawer has comment, edit and contribute forms, GenUI follows `view-plan.schema.json` (Callout uses `template`). Saved personal notes are read-only (the API has no update). Mock mode mirrors the same shapes.
- Map ring: labels at least 12 px rendered (hubs 14 px bold), the ring is fitted to the panel and refits on resize.
- Security review: C1, H1, H2, M1 to M4 fixed with regression tests (see `docs/API-CONTRACT.md`, "Integration notes"). Reviewer holds approve_release on Company Global (two distinct approvers).
- MCP and API wiring verified live: binding `API` (secondary-api-dev) and signed internal calls work, `INTERNAL_HMAC_KEY` is shared, audit keys are per caller.
- `workers/mcp/package.json` declares `@modelcontextprotocol/sdk` (optional peer of `agents`, tests failed without it).

Open items and notes:

- L1 to L6 of the review are not done (key id for HMAC rotation, redirect allowlist by path, rate limits on /register /token, search over-fetch, `DO_JURISDICTION=off` only on loopback).
- M3 second half (pass the live Workspace record into item-level decisions) is not done; `own_drafts` now needs author == caller.
- With the seeded personas only the Knowledge reviewer holds approve on Company Global, so a global release needs a second approver from another scope or a new persona.
- The Personal Brain workspaces are not wiped by a reseed (they are not part of the seed scopes).
- Deploy: routes are optional placeholders in the three wrangler configs. At deploy set secrets (`INTERNAL_HMAC_KEY`, `SEED_TOKEN`, `AUDIT_KEY_API`, `AUDIT_KEY_MCP`, `AUDIT_KEY_READ`), Access team domain and aud on api and mcp, `MCP_PUBLIC_URL`, the KV id for `OAUTH_KV`, and keep `DO_JURISDICTION=eu`.

## B3 integration, 2026-11-05 (Claude, integrator). Read this first

State: `main` holds `b3/wiki` (`--no-ff`, no textual conflicts) on top of the B2 security fixes, plus the follow-up commit below. Nothing pushed, nothing deployed. The `.worktrees/*` checkouts (b1, b2, b3) are removed; the branches are kept.

Commands are the same as in the B2 section (`corepack pnpm`, `pnpm` shim, install unsandboxed). Totals at the last run: build, typecheck and `biome check .` clean. Tests: fixtures 23, contracts 91, policy 56, web 49, audit 8, connector 50, ops 13, api 437 (three clean full runs), mcp 79. Playwright 50 passed.

Security review applied to the wiki:

- AI gate: the only wiki path that calls a model is ingest drafting (`wiki/engine.ts` `aiDraft`). It now calls `gate(env, switchOn)` with the tenant `ai` kill switch (`aiSwitchOn`, read from TenantPolicy because the job has no session; unreadable counts as off), `AI_ENABLED` and `AI_PROCESSOR_CONTRACT=approved`. When the gate refuses, the deterministic extractor runs only if `ENVIRONMENT=dev` (the synthetic org). In staging and prod the job is skipped (`ingest.skipped`, "AI not available: ...") and the source stays un-ingested. Dreaming and ask are deterministic (no model call); a test pins that.
- Wiki MCP tools use the same signed internal call as every tool (HMAC v2, key id, nonce). Tests: the wiki routes serve a v2 call once, refuse replay, v1, a missing nonce, a wrong key and a path swap.
- Promote to Global goes through the workspace two-approver release; the requester (author) is refused by `Workspace.approve` (`self_approval`), one approver cannot count twice.
- Restricted circle wikis open only with an explicit circle membership (policy H-03): a department membership gives 404, a two-person approved circle membership gives 200. The CEO still reads it through the CEO role grant.
- New tests: `workers/api/test/wiki-security.test.ts` (the AI gate tests fail on the pre-fix engine).
- Test fix: `ops-rights.test.ts` asserted that no receipt contains the substring `u_ceo`, which also matched `u_ceo_<hash>` (other CEO-like test addresses), so it failed depending on file order. It now checks the whole quoted id. `biome.json` ignores the gitignored `.dev` folder (Playwright wrote a file there that failed the formatter).

Open: the wiki ingest alarm retries nothing when AI is off in staging or prod; sources are picked up again when they change or on a forced re-ingest. The wiki screens are English and French but the brief and PrepareBrief screens stay English only.

## B2 integration, 2026-11-05 (Claude, integrator). Read this first

State: `main` holds b2/ops, id, gov, conn, ai and ux (six `--no-ff` merges, in that order) plus the gap fixes below. Nothing pushed, nothing deployed, no Cloudflare resources. The per-workstream notes after this section are history: those branches are merged.

Exact commands (`corepack pnpm`; put a `pnpm` shim on PATH that runs `corepack pnpm`; install unsandboxed):

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm build && corepack pnpm typecheck && corepack pnpm lint && corepack pnpm -r --no-bail test
corepack pnpm e2e          # Playwright incl. axe, starts the stack via scripts/dev-all.mjs --no-build (needs apps/web built); global-setup reseeds and warms the service bindings
corepack pnpm e2e:mcp ceo  # scripted MCP host against :8788
```

Totals at the last run: build, typecheck and `biome check .` clean (0 errors, 0 warnings). Tests: fixtures 23, contracts 91, policy 55, web 41, audit 8, connector 49, ops 6, api 340, mcp 76. Playwright 44 passed, axe on every view with no rule skipped.

What the integration changed:

- Conflict resolution: unions in `routes.ts`, `wrangler.jsonc`, `env.d.ts`, `types.ts`, `API-CONTRACT.md`; `AccountWorkspace.tsx` took the UX layout and re-added the AI "Prepare brief" buttons; TenantPolicy snapshots now also cover the identity (`principal_status`, `group_role_map`, `scim_*`) and `gov_*` tables, and erasure also clears the identity rows of the principal.
- Policy consumes memberships: grant condition `membership: true` (see `docs/API-CONTRACT.md`, "Memberships reach the policy"). `head_bid`, `acme_lead`, `consultant` carry three such grants. Tenants seeded earlier keep their stored role bodies until reseeded (dev) or edited in the console. Approving an access request now changes what the requester sees (tested end to end, including the two-person path). A requester whose id is not in the directory (a dev persona under a non-seeded address) can be admitted through their own request only.
- The drawer's "Request access" opens `RequestAccessForm` (governance API). Review events (contribute, request changes, approve, release, second approval needed) post content-free notices to the inbox (`workers/api/src/ux/notify.ts`, best effort). The web renders connector `source` search results (`/sources/:id`, text only).
- Admin screens are translated FR/EN (`adm.*` keys, a test keeps both dictionaries equal). Tables scroll in a focusable labelled region (`TableWrap`), so the axe skip is gone.
- The `workers/audit` typecheck passes with and without `.dev.vars` (the secrets are typed in `src/env.d.ts`).
- Dev mock: covers prefs, drafts, attention, AI status (always not configured) and one synced file ("handbook"); everything else B2 answers 501 "Not part of the dev mock" (admin console, briefs, personal edit/history, records, review detail). Documented at the top of `apps/web/src/mock/index.ts`.
- Deploy: `scripts/deploy.sh <env>` now creates the sync queue, deploys audit, then (first time only) a 503 placeholder worker under the connector's name, then api, connector, mcp, ops. That bridges the api/connector service-binding cycle. `CONNECTOR_HMAC_KEY` is shared by api and connector. The script never generates `GRAPH_CLIENT_SECRET`, `ENTRA_CLIENT_SECRET`, `SCIM_TOKEN` or `ANTHROPIC_API_KEY`. The connector has staging and prod env blocks, and the api binds the connector in every environment. Not run against a live account: the placeholder step and `wrangler deployments list --name` are unverified.
- Local stack: `dev-all.mjs` blanks the Access team and AUD (wrangler.jsonc carries the deployed dev values, which broke the loopback sign-in and the MCP e2e), writes `AUDIT_KEY_ERASE` and `PSEUDONYM_KEY`, and raises `RATE_LIMIT_PER_MIN` to 6000 (all personas share one address and one counter). The vitest configs of api and mcp do the same for Access. The connector and ops workers are not part of the local stack.

Open items and notes:

- `workers/api/test/ops-rights.test.ts` failed twice in one run under load (an erased principal id still found in a workspace export) and passed on every other run. Not reproduced; check if it recurs.
- Playwright right after a cold `wrangler dev` start can see the audit service binding not answering for a while; `e2e/global-setup.ts` now waits for the api and mcp bindings. It is a local registry artefact, not seen in unit tests.
- The brief and PrepareBrief screens are still English only (outside the admin scope asked for).
- Still not done: the Opus security review of B2, the updated threat model, SBOM wiring, the L1 to L6 items of the B1 review, the Entra, Graph and Anthropic values that need Tony or IT, and any live check of the connector, SCIM or AI against real services.

## B2 ID workstream (Entra OIDC, SCIM, sessions), 2026-11-05, branch `b2/id`

State: committed on `b2/id`, not merged, nothing deployed. New code is `workers/api/src/auth/*` and `workers/api/src/scim/*`; touched `auth.ts` (cookie-session branch, inactive check), `tenant-policy.ts` (identity store delegation, mapped roles, `active`), `index.ts` (two mount lines), `types.ts`, `env.d.ts`, wrangler comments. Tests: `test/entra.test.ts`, `test/scim.test.ts`, helpers in `test/entra-helpers.ts` (fake Entra IdP). Runbook: `docs/runbooks/ENTRA-SETUP.md` (portal steps marked to verify).

Open items: no admin route for the group to role table yet (GOV exposes `groupMapSet/List/Delete`); no UI for `/auth/providers` and sign-in/out (UX); the new vars are not in `wrangler.jsonc` `vars` (the pinned vars test stays as is; OPS adds them per environment); one tenant id only (single Entra tenant); groups overage is logged, not resolved through Graph; SCIM PUT is not implemented; manual grants stay dormant, not deleted, on deprovision.

## B2 CONN (branch b2/conn)

- New `workers/connector`, `packages/contracts/src/source-record.ts`, api additions (`connector.ts`, Workspace `source_*` tables, `/v1/sources/:id`, search).
- Api binding inventory test updated for the `CONNECTOR` service binding. Merge may conflict with ID and GOV on `routes.ts` and `wrangler.jsonc`.
- Nothing deployed. Live Graph behaviour is unverified (see the runbook).

## B2 AI workstream, 2026-11-05 (Claude, branch b2/ai)

Built `workers/api/src/ai/*` (processor, budget, evidence, R-110 segments, briefs, LLM planner, routes) mounted with one line in `routes.ts`, and `apps/web/src/views/brief/*` ("Prepare brief" on Today, account page and each meeting). Contract in `docs/API-CONTRACT.md`, "AI processor". No real key was used: tests stub fetch. Not done: a mock-mode handler for `/v1/briefs` (dev:mock shows "AI processor not configured"), live call against the Anthropic API (needs the key from Tony), Entra or Graph transcript sources (R-110 runs on any evidence body already).

## B2 security review fixes, 2026-11-05 (main, not pushed, not deployed)

Review: `docs/security/B2-SECURITY-REVIEW.md` in the vault copy. Fixed on `main` with a regression test each (new tests were run against the pre-fix code and failed there):

- H-03 `packages/policy/src/engine.ts` (department membership skips restricted nodes). H-04 `admin/store.ts` `decide` (`beneficiary_decision`). H-05/M-06 `ai/brief.ts` `gate(env, switchOn)`, `ops-admin.ts` ai gate, `ai/config.ts` (AI_ENABLED and AI_PROCESSOR_CONTRACT=approved). H-06 `ops-admin.ts` rights export is two-person.
- H-01/H-02/M-09/M-10/M-11 identity: `auth/identity-store.ts` (`principals.subject` = `tid:oid`, SCIM-managed fail closed), `auth/oidc.ts`, `auth/routes.ts`, `tenant-policy.ts`. New vars `ENTRA_ALLOW_GUESTS`, `ACCESS_LINKED_EMAILS`. Test helper: `entra-helpers.ts` gives each test user their own `oid`; SCIM_TOKEN is no longer on by default there.
- M-01/M-02/L-01/L-02/L-05: `OPS_HMAC_KEY` (api and ops only), MCP kill switch route `/v1/internal/mcp/switches`, ops behind Access (`workers/ops/src/access.ts`), staging `RESTORE_ENABLED=no`, key id and nonce on every signed call (`packages/contracts/src/signed-call.ts`, v2 wire format), replay cache in TenantPolicy and ConnectorState.
- Deploy notes: set `OPS_HMAC_KEY` on api and ops, delete `INTERNAL_HMAC_KEY` from ops, configure Access for ops before staging, set `AI_ENABLED` and `AI_PROCESSOR_CONTRACT` only when the processor contract is signed. All HMAC senders and verifiers must deploy together once (v1 to v2).
- `workers/api` tests run one file at a time (`fileParallelism: false`): the AUDIT stand-in is shared and made ops-rights flaky. e2e ports are configurable (`DEV_API_PORT`, `DEV_MCP_PORT`, `DEV_REGISTRY_PATH`) so a second stack can run beside another agent's.
- Not done: M-03, M-04, M-05, M-07, M-08, M-12, L-03, L-04, L-06 to L-08, I-01 to I-05 from the review; audit receipt for each ops restore (M-02, only a log event).
