// Stand-ins for the two service bindings, running in the Vitest host process.
// The API stub verifies the internal HMAC exactly as workers/api must (shared helper), then answers
// with small synthetic payloads shaped like docs/API-CONTRACT.md. Synthetic data only.

import { parseReceipt } from "../../../packages/contracts/src/audit-receipt.ts";
import { verifyOpsRequest } from "../../../packages/contracts/src/ops-auth.ts";
import { type InternalPrincipal, verifyInternalRequest } from "../src/internal-auth.ts";

export const TEST_HMAC_KEY = "test-only-internal-hmac-key-0123456789abcdef";

interface Call {
  method: string;
  path: string;
  principal: InternalPrincipal | null;
  body: unknown;
  hasAuthorization: boolean;
}
const calls: Call[] = [];
export const TEST_AUDIT_KEY = "test-audit-key-mcp-0123456789abcdef0123";
const audit: Record<string, unknown>[] = [];
let auditDown = false;
let mcpSwitchOn = true;
/** The API says every connection was revoked (what workers/api answers after a revoke). */
let connectionsRevoked = false;

const hub = (id: string, label: string, access: "full" | "partial" | "locked") => ({
  id,
  label,
  kind: "department",
  access,
  counts: access === "locked" ? null : { items: 12, topics: 4, open: 2, gaps: 1, stars: 3 },
  children: [],
});

const node = (id: string) => ({
  node: {
    id,
    label: id === "a_acme" ? "Acme" : "Pricing models",
    kind: id === "a_acme" ? "account" : "topic",
    plane: id === "a_acme" ? "ACCOUNT_RESTRICTED" : "TEAM_RESTRICTED",
    access: "full",
    counts: { items: 2, topics: 1, open: 1, gaps: 0, stars: 1 },
    freshnessDays: 9,
    signals: { open: true, star: false, gap: false },
    facts: { owner: "Bid desk" },
    badges: ["reviewed"],
    children: [
      {
        id: "c_bid:pricing-models:1",
        label: "Rate cards",
        kind: "topic",
        plane: "TEAM_RESTRICTED",
        access: "full",
        counts: { items: 5, open: 0, gaps: 1 },
        freshnessDays: 3,
      },
      {
        id: "c_bid:pricing-models:2",
        label: "Discount rules",
        kind: "topic",
        plane: "TEAM_RESTRICTED",
        access: "locked",
        counts: null,
        freshnessDays: null,
      },
    ],
  },
  items: [
    {
      title: "Rate card 2026",
      source: "synthetic",
      ownerRole: "Bid desk",
      revision: 3,
      evidence: "supported",
      plane: "TEAM_RESTRICTED",
      reviewedBy2: true,
    },
    {
      title: "Margin floor note",
      source: "synthetic",
      ownerRole: "Bid desk",
      revision: 1,
      evidence: "partial",
      plane: "TEAM_RESTRICTED",
      reviewedBy2: false,
    },
  ],
  backlinks: [],
  actions: [],
});

function route(method: string, path: string, query: URLSearchParams): Response {
  const j = (data: unknown, status = 200) => Response.json(data, { status });
  if (method === "GET") {
    if (path === "/v1/me") {
      return j({
        principal: { id: "u1", email: "alice@example.invalid", roleIds: ["consultant"] },
        persona: "consultant",
        describe: { see: ["x"], do: ["y"], never: ["z"] },
        env: "dev",
      });
    }
    if (path === "/v1/search") {
      return j({
        results: [
          {
            id: "c_bid:pricing-models",
            label: `Pricing models (${query.get("q")})`,
            kind: "topic",
            plane: "TEAM_RESTRICTED",
          },
        ],
      });
    }
    if (path === "/v1/map") {
      return j({
        lens: query.get("lens"),
        viewerScopeHash: "h",
        core: { id: "core", label: "Secondary", topicCount: 3 },
        hubs: [hub("d_bid", "Bid & Pre-sales", "full"), hub("d_hr", "People", "locked")],
        links: [],
      });
    }
    const m = /^\/v1\/(nodes|accounts)\/(.+)$/.exec(path);
    if (m?.[2]) {
      const id = decodeURIComponent(m[2]);
      if (id === "denied") return j({ reason: "not admitted" }, 403);
      if (id === "missing") return j({ reason: "not found" }, 404);
      if (m[1] === "accounts")
        return j({
          label: "Acme",
          sections: [
            { title: "Relationship", items: [{ title: "Exec sponsor" }, { title: "QBR cadence" }] },
            { title: "Use cases", count: 4, items: [] },
          ],
        });
      return j(node(id));
    }
    if (path === "/v1/governances") {
      return j({
        governances: [
          { id: "g1", label: "Data & AI", stages: { idea: 3, pilot: 2, scaled: 1 } },
          { id: "g2", label: "Cyber", stages: [{ stage: "idea", count: 1 }] },
        ],
      });
    }
    if (/^\/v1\/wiki\/[^/]+\/search$/.test(path))
      return j({
        results: [
          {
            ws: "a_acme",
            pageId: "decision-log",
            title: "Decision log",
            lines: [],
            query: query.get("q"),
          },
        ],
      });
    if (/^\/v1\/wiki\/[^/]+\/pages\/[^/]+$/.test(path)) {
      if (path.includes("denied")) return j({ reason: "not admitted" }, 404);
      return j({
        id: "decision-log",
        title: "Decision log",
        markdown: "- A claim {src:s1}",
        citations: {},
      });
    }
    if (/^\/v1\/brains\/[^/]+\/guide$/.test(path))
      return j({
        brain: { id: "c_bid", type: "team", name: "Bid & Pre-sales", template: "team" },
        publication: "review",
        collections: [{ type: "topic", label: "Topics", required: ["Summary"], count: 2 }],
        tone: "Factual",
        fields: [],
        conventions: ["Cite every claim"],
        howToPropose: "wiki_propose",
      });
    if (path === "/v1/brains")
      return j({
        brains: [
          {
            id: "me",
            type: "personal",
            name: "My Secondary",
            template: "personal",
            readers: 1,
            manages: true,
            restricted: false,
            publication: "review",
            role: "owner",
            pages: 3,
            health: { score: 80 },
            lastActivityAt: null,
          },
          {
            id: "c_bid",
            type: "team",
            name: "Bid & Pre-sales",
            template: "team",
            readers: 4,
            manages: false,
            restricted: false,
            publication: "review",
            role: "contributor",
            pages: 9,
            health: { score: 71 },
            lastActivityAt: "2026-11-05T10:00:00.000Z",
          },
        ],
      });
    if (path === "/v1/agent/profile")
      return j({
        primaryDomain: "business",
        secondaryDomain: "client",
        hybrid: true,
        affinities: {
          business: 82,
          delivery: 60,
          client: 74,
          engineering: 45,
          executive: 30,
          governance: 25,
          personal: 50,
        },
        counts: { brains: 4, pages: 24, pendingReviews: 2, knowledgeGaps: 3 },
      });
    if (/^\/v1\/brains\/[^/]+\/gaps$/.test(path)) {
      if (path.includes("denied")) return j({ reason: "not admitted" }, 404);
      return j({
        brainId: "c_bid",
        gaps: [
          { id: "gap1", question: "What is our EU AI Act clause?", asks: 3, status: "open" },
          { id: "gap2", question: "Cloud landing zone SLA tier?", asks: 1, status: "open" },
        ],
      });
    }
    if (path === "/v1/mcp-hub/connections")
      return j({
        connections: [
          {
            id: "mcp_0123456789ab",
            name: "Salesforce CRM MCP",
            scope: "brain",
            lastStatus: "ok",
            discoveredTools: [{ name: "list_deals", description: "List active opportunities" }],
          },
        ],
      });
    if (/^\/v1\/brains\/[^/]+\/memory$/.test(path)) {
      if (path.includes("denied")) return j({ reason: "not admitted" }, 404);
      return j({
        brainId: "c_bid",
        stats: {
          counts: { world: 4, experience: 2, observation: 2, mental_model: 1, directive: 1 },
          entities: 5,
          links: 7,
          superseded: 0,
        },
        mentalModels: [{ id: "mm1", text: "Active bid risks", proofCount: 3 }],
        observations: [{ id: "obs1", text: "Acme Corp prioritizes EU residency", proofCount: 2 }],
        directives: [{ id: "dir1", text: "Always cite source IDs" }],
        memories: [],
        entities: [],
      });
    }
    if (path === "/v1/agent/data/excom-brief")
      return j({
        focus: "all",
        generatedAt: "2026-12-07T10:00:00.000Z",
        kpis: {
          portfolioHealth: 76,
          brainsCount: 2,
          exposedBrains: 1,
          openRisks: 2,
          truthConflicts: 1,
          pendingReviews: 1,
          knowledgeGaps: 2,
          decisionsTracked: 1,
          driftingDecisions: 0,
          uncorroboratedClaims: 1,
        },
        exposureRadar: [
          {
            brainId: "c_bid",
            brainName: "Bid & Pre-sales",
            brainType: "team",
            health: 71,
            pages: 9,
            risks: 2,
            conflicts: 1,
            gaps: 2,
            pending: 1,
            exposureScore: 46,
            severity: "elevated",
            reasons: ["1 truth conflict", "2 open risks"],
          },
        ],
        truthConflicts: [],
        strategicRisks: [],
        openCommitments: [],
        decisionLedger: [],
        blindSpots: [],
        guardrails: {
          aiRestrictedBrains: 0,
          ndaScopedBrains: 0,
          activeDirectives: 1,
          writableBrains: [{ id: "c_bid", name: "Bid & Pre-sales", type: "team" }],
        },
      });
    if (path === "/v1/review") return j({ candidates: [{ id: "cand1", title: "Pricing FAQ" }] });
    if (path === "/v1/beacon/overview")
      return j({
        engine: { rustWasm: true, version: 100, rulesActive: 11 },
        counts: { sessions: 2, findings: 1, highOrCritical: 1, pendingCandidates: 1 },
        sessions: [
          {
            sessionId: "bses_1",
            brainId: "c_bid",
            harness: "claude-code",
            title: "Rust WASM edge build",
            eventCount: 5,
            findingCount: 0,
          },
        ],
        findings: [],
        candidates: [],
      });
    if (/^\/v1\/brains\/[^/]+\/beacon\/sessions$/.test(path)) {
      if (path.includes("denied")) return j({ reason: "not admitted" }, 404);
      return j({
        brainId: "c_bid",
        sessions: [
          {
            sessionId: "bses_1",
            harness: "claude-code",
            title: "Rust WASM edge build",
            eventCount: 5,
            findingCount: 0,
          },
        ],
        findings: [],
      });
    }
    if (/^\/v1\/brains\/[^/]+\/beacon\/skills\/[^/]+$/.test(path)) {
      if (path.includes("denied")) return j({ reason: "not admitted" }, 404);
      return j({
        ok: true,
        brainId: "c_bid",
        memoryId: "mem_1",
        slug: "eu-residency-check",
        path: ".agents/skills/eu-residency-check/SKILL.md",
        content: "---\nname: eu-residency-check\n---\n\n# EU Residency Check\n",
      });
    }
    if (path === "/v1/skills/registry") {
      return j({
        summary: { published: 1, suggested: 1, drifted: 0, strictDepartmentIsolation: true },
        skills: [
          {
            id: "skill_bid_rfp",
            slug: "bid-rfp-sovereign-brand-engine",
            name: "RFP Sovereign Response & Brand Engine",
            departmentId: "c_bid",
            status: "published",
            version: "1.0.0",
            impactScore: 94,
          },
        ],
      });
    }
    if (/^\/v1\/brains\/[^/]+\/skills\/[^/]+$/.test(path)) {
      if (path.includes("denied")) return j({ reason: "not admitted" }, 404);
      return j({
        brain: { id: "c_bid", label: "Bid & Pre-sales" },
        skill: {
          id: "skill_bid_rfp",
          slug: "bid-rfp-sovereign-brand-engine",
          version: "1.0.0",
          skillMd: "---\nname: bid-rfp-sovereign-brand-engine\n---\n# RFP Engine",
        },
        drift: { drifted: false },
        soulPayload: { schema: "soul.skill.v1", slug: "bid-rfp-sovereign-brand-engine" },
      });
    }
  }
  if (method === "POST") {
    if (/^\/v1\/brains\/[^/]+\/skills\/[^/]+\/execute$/.test(path)) {
      if (path.includes("denied")) return j({ reason: "not admitted" }, 404);
      return j({
        ok: true,
        brainId: "c_bid",
        skill: { id: "skill_bid_rfp", slug: "bid-rfp-sovereign-brand-engine", invocations: 13 },
        preflight: { passed: true, results: [] },
        drift: { drifted: false },
        directives: [{ id: "dir1", title: "485k EUR Floor", text: "Minimum 485k EUR floor" }],
        recalledMemories: [],
      });
    }
    if (/^\/v1\/brains\/[^/]+\/skills\/mine$/.test(path)) {
      if (path.includes("denied")) return j({ reason: "not admitted" }, 404);
      return j(
        {
          ok: true,
          brainId: "c_bid",
          createdCount: 1,
          created: [
            {
              id: "skill_sugg_01",
              slug: "bid-rfp-security-annex",
              status: "suggested",
              visibility: "department_private",
            },
          ],
        },
        201,
      );
    }
    if (/^\/v1\/brains\/[^/]+\/beacon\/candidates$/.test(path)) {
      if (path.includes("denied")) return j({ reason: "not admitted" }, 404);
      return j(
        {
          ok: true,
          brainId: "c_bid",
          candidate: {
            id: "bcand_new01",
            kind: "debugging_pattern",
            title: "Fix wasm32 target",
            status: "pending",
          },
        },
        201,
      );
    }
    if (path === "/v1/agent/excom/stress-test") {
      return j({
        proposal: "Move enterprise tier-1 SLA to 45 days",
        verdict: "needs_alignment",
        confidence: 34,
        summary: "Hold ratification: 1 active contradiction detected across 2 admitted brains.",
        supporting: [],
        conflicts: [
          {
            brainId: "c_bid",
            brainName: "Bid & Pre-sales",
            unitId: "mem_1",
            text: "Enterprise tier-1 SLA is 20 days",
            bankType: "world",
            reason: "numeric_value_change",
            similarity: 0.72,
            validAt: "2026-06-01T00:00:00.000Z",
            proofCount: 2,
          },
        ],
        risks: [],
        directives: [],
        blindSpots: [],
        recommendedNextSteps: ["Reconcile 1 conflicting ground-truth memory before ratifying."],
        brainsEvaluated: [{ id: "c_bid", name: "Bid & Pre-sales", type: "team" }],
        latencyMs: 5,
      });
    }
    if (path === "/v1/memory/recall") {
      return j({
        query: "EU residency",
        brainsSearched: [
          { id: "c_bid", name: "Bid & Pre-sales" },
          { id: "me", name: "Personal Brain" },
        ],
        total: 1,
        latencyMs: 6,
        results: [
          {
            brainId: "c_bid",
            brainName: "Bid & Pre-sales",
            unit: { id: "mem_1", bankType: "world", text: "Acme requires EU residency" },
          },
        ],
      });
    }
    if (/^\/v1\/brains\/[^/]+\/memory\/recall$/.test(path)) {
      if (path.includes("denied")) return j({ reason: "not admitted" }, 404);
      return j({
        brainId: "c_bid",
        results: [{ unit: { id: "mem_1", bankType: "world", text: "Acme requires EU residency" } }],
        armCounts: { semantic: 1, bm25: 1, graph: 0, temporal: 0, external: 0 },
        tokensUsed: 24,
      });
    }
    if (/^\/v1\/brains\/[^/]+\/memory\/reflect$/.test(path)) {
      if (path.includes("denied")) return j({ reason: "not admitted" }, 404);
      return j({
        brainId: "c_bid",
        answer: "Based on standing mental models, Acme requires EU residency.",
        basedOn: { mentalModels: 1, observations: 1, recalled: 1, directives: 1 },
      });
    }
    if (/^\/v1\/brains\/[^/]+\/memory\/retain$/.test(path)) {
      if (path.includes("denied")) return j({ reason: "not admitted" }, 404);
      return j(
        {
          unit: { id: "mem_new", bankType: "world", text: "Retained fact" },
          entities: ["Acme Corp"],
          linksCreated: 1,
          conflicts: [],
        },
        201,
      );
    }
    if (/^\/v1\/brains\/[^/]+\/memory\/consolidate$/.test(path)) {
      if (path.includes("denied")) return j({ reason: "not admitted" }, 404);
      return j({
        observationsCreated: 1,
        observationsRefined: 0,
        mentalModelsRefreshed: 1,
        unitsProcessed: 4,
      });
    }
    if (/^\/v1\/mcp-hub\/connections\/[^/]+\/invoke$/.test(path)) {
      if (path.includes("deadbeef")) return j({ reason: "not found" }, 404);
      return j({
        ok: true,
        tool: "list_deals",
        text: "# Enterprise Deals\n- Acme Cloud Modernization",
      });
    }
    if (/^\/v1\/brains\/[^/]+\/coach\/propose$/.test(path)) {
      if (path.includes("denied")) return j({ reason: "You cannot manage this brain" }, 403);
      return j({
        proposalId: "coach-0123456789ab",
        hash: "h",
        template: "team",
        collections: [{ type: "topic", label: "Topics", required: ["Summary"], action: "keep" }],
        rationale: "r",
        expiresAt: "2026-11-05T12:00:00.000Z",
      });
    }
    const push = /^\/v1\/brains\/([^/]+)\/push\/(page|change|session-report)$/.exec(path);
    if (push) {
      if (push[1]?.includes("denied")) return j({ error: "not_found" }, 404);
      return j(
        {
          ok: true,
          brainId: push[1],
          pageId: "p1",
          proposalId: "cand:c_bid:00000002",
          status: "candidate",
          ...(push[2] === "session-report"
            ? { folder: ["Sources", "Session reports", "Alice"] }
            : {}),
        },
        201,
      );
    }
    if (path === "/v1/personal/items") return j({ ok: true, id: "pb:u1:n1" });
    if (/^\/v1\/wiki\/[^/]+\/propose$/.test(path))
      return j({ ok: true, proposalId: "cand:a_acme:00000001", status: "candidate" }, 201);
    if (/^\/v1\/personal\/items\/[^/]+\/contribute$/.test(path))
      return j({ ok: true, receiptId: "r1" });
  }
  return j({ reason: "no such route" }, 404);
}

export async function apiStub(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/__calls") {
    if (request.method === "DELETE") calls.length = 0;
    return Response.json(calls);
  }
  // Kill switch state, as workers/api answers it to workers/mcp (signed with the ops scheme).
  if (url.pathname === "/__switch") {
    mcpSwitchOn = request.method !== "PUT";
    return Response.json({ mcpSwitchOn });
  }
  if (url.pathname === "/__revoked") {
    connectionsRevoked = request.method === "PUT";
    return Response.json({ connectionsRevoked });
  }
  if (url.pathname === "/v1/internal/mcp/switches") {
    if (!(await verifyOpsRequest(request, TEST_HMAC_KEY)))
      return Response.json({ error: "unauthorized" }, { status: 401 });
    return Response.json({
      switches: { mcp: mcpSwitchOn, connector: true, ai: true, contribute: true, lp: true },
    });
  }
  const bodyText = await request.clone().text();
  const verified = await verifyInternalRequest(request, TEST_HMAC_KEY);
  if (!verified.ok) {
    calls.push({
      method: request.method,
      path: url.pathname,
      principal: null,
      body: { rejected: verified.reason },
      hasAuthorization: request.headers.has("authorization"),
    });
    return Response.json({ reason: verified.reason }, { status: 401 });
  }
  calls.push({
    method: request.method,
    path: url.pathname + url.search,
    principal: verified.principal,
    body: bodyText ? JSON.parse(bodyText) : null,
    hasAuthorization: request.headers.has("authorization"),
  });
  if (connectionsRevoked) return Response.json({ error: "connection_revoked" }, { status: 403 });
  return route(request.method, url.pathname, url.searchParams);
}

export async function auditStub(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/events") {
    if (request.method === "DELETE") audit.length = 0;
    return Response.json(audit);
  }
  if (url.pathname === "/down") {
    auditDown = request.method === "PUT";
    return Response.json({ auditDown });
  }
  if (auditDown) return new Response("down", { status: 503 });
  // Behave like workers/audit: it needs the MCP append key and parses with the real shared parser,
  // so a receipt it would refuse (400) is refused here too.
  if (request.headers.get("x-audit-key") !== TEST_AUDIT_KEY)
    return Response.json({ error: "unauthorized" }, { status: 401 });
  const receipt = parseReceipt(await request.json(), "mcp");
  if (!receipt) return Response.json({ error: "invalid_receipt" }, { status: 400 });
  audit.push(receipt as unknown as Record<string, unknown>);
  return Response.json({ ok: true }, { status: 202 });
}
