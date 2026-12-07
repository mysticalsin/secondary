// Universal External MCP Connector Hub end-to-end tests:
// - Streamable HTTP JSON-RPC 2.0 + SSE handshake & discovery
// - SSRF protection & URL validation
// - AES-GCM-256 credential secrecy (never returned in API or logs)
// - RBAC isolation (personal vs brain vs tenant)
// - Per-tool permission policies (deny / allow_read / allow_ingest)
// - R-110 sensitivity checks + Personal Brain direct publish vs Shared Brain human-review floor
// - Capture recipes + live sync run + emergency kill switch (mcp_external)

import { beforeAll, describe, expect, it } from "vitest";
import { ALPHA, as, json, type Loose, seed, wsOf } from "./helpers.ts";

const BID_LEAD = "mcphub.bid@example.invalid";
const CONS = "mcphub.cons@example.invalid";
const ADMIN = "mcphub.admin@example.invalid";
const BEARER_SECRET = "sk_live_super_secret_crm_token_99887766";

/** Simulated real Streamable HTTP external MCP server supporting both JSON and SSE responses. */
function makeMockMcpServer(
  opts: { sse?: boolean; expectedAuth?: string; sensitive?: boolean } = {},
) {
  const calls: { method: string; auth: string | null; body: Loose }[] = [];
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("https://crm.mcp.example")) {
      return new Response("unexpected host", { status: 502 });
    }
    const auth = new Headers(init?.headers).get("Authorization");
    if (opts.expectedAuth && auth !== opts.expectedAuth) {
      return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
    }
    const raw = typeof init?.body === "string" ? init.body : "{}";
    const rpc = JSON.parse(raw) as { id?: number | string; method: string; params?: Loose };
    calls.push({ method: rpc.method, auth, body: rpc });

    if (rpc.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }

    let result: unknown = {};
    if (rpc.method === "initialize") {
      result = {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "mock-crm-mcp", version: "1.0.0" },
      };
    } else if (rpc.method === "tools/list") {
      result = {
        tools: [
          {
            name: "list_deals",
            description: "List active enterprise commercial opportunities",
            inputSchema: { type: "object", properties: { stage: { type: "string" } } },
          },
          {
            name: "admin_drop_table",
            description: "Dangerous write operation that should be denied",
          },
        ],
      };
    } else if (rpc.method === "resources/list") {
      result = {
        resources: [
          {
            uri: "crm://deals/q4-pipeline",
            name: "Q4 Pipeline Snapshot",
            mimeType: "text/markdown",
          },
        ],
      };
    } else if (rpc.method === "tools/call") {
      const text = opts.sensitive
        ? "Enterprise Cloud Deal: contact alice.smith@acme.example or call +33 6 12 34 56 78 for contract signing."
        : [
            "# Enterprise Cloud Modernization Deal",
            "",
            "## Decisions",
            "- Decision: Use managed Kubernetes landing zone for Acme Corp",
            "",
            "## Risks",
            "- Risk: Q4 timeline slip due to security audit (severity: high, owner: Delivery Lead)",
            "",
            "## Commitments",
            "- Commitment: Deliver final pricing breakdown (due: 2026-12-15)",
          ].join("\n");
      result = { content: [{ type: "text", text }] };
    } else if (rpc.method === "resources/read") {
      result = {
        contents: [
          {
            uri: "crm://deals/q4-pipeline",
            text: "# Q4 Pipeline\n\n## Commitments\n- Commitment: Deliver final pricing by 2026-12-15.\n\n## Decisions\n- Decision: Standardize cloud landing zone offer.",
          },
        ],
      };
    }

    const payload = { jsonrpc: "2.0", id: rpc.id ?? 1, result };
    if (opts.sse) {
      return new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream",
          "Mcp-Session-Id": "sess_mock_123",
        },
      });
    }
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Mcp-Session-Id": "sess_mock_123",
      },
    });
  }) as unknown as typeof fetch;

  return { mockFetch, calls };
}

beforeAll(async () => {
  await seed();
});

describe("Universal External MCP Connector Hub", () => {
  it("blocks SSRF private/metadata/non-HTTPS endpoints in all envs and blocks loopback in prod", async () => {
    for (const badUrl of [
      "http://crm.mcp.example/mcp",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5/mcp",
      "https://192.168.1.10/mcp",
    ]) {
      const r = await as("consultant", "/v1/mcp-hub/connections", {
        email: CONS,
        body: { name: "Bad SSRF", url: badUrl, scope: "personal", authType: "none" },
      });
      expect(r.status).toBe(400);
    }
    // Loopback addresses must also be rejected when ENVIRONMENT is prod
    for (const loopUrl of ["https://127.0.0.1/mcp", "https://localhost:8080/mcp"]) {
      const r = await as("consultant", "/v1/mcp-hub/connections", {
        email: CONS,
        env: { ENVIRONMENT: "prod", MCP_CRED_KEY: "a".repeat(64) },
        body: { name: "Loopback SSRF", url: loopUrl, scope: "personal", authType: "none" },
      });
      expect(r.status).toBe(400);
    }
  });

  it("enforces RBAC: non-managers cannot register brain-scoped MCPs and non-admins cannot register tenant MCPs", async () => {
    const rBrain = await as("consultant", "/v1/mcp-hub/connections", {
      email: CONS,
      body: {
        name: "Unauthorized Brain CRM",
        url: "https://crm.mcp.example/mcp",
        scope: "brain",
        targetBrains: ["c_bid"],
        authType: "none",
      },
    });
    expect(rBrain.status).toBe(403);

    const rTenant = await as("head_bid", "/v1/mcp-hub/connections", {
      email: BID_LEAD,
      body: {
        name: "Unauthorized Tenant CRM",
        url: "https://crm.mcp.example/mcp",
        scope: "tenant",
        targetBrains: ["c_bid"],
        authType: "none",
      },
    });
    expect(rTenant.status).toBe(403);
  });

  it("encrypts Bearer credentials with AES-GCM, never leaks secrets, discovers over SSE, and enforces personal isolation", async () => {
    const srv = makeMockMcpServer({ sse: true, expectedAuth: `Bearer ${BEARER_SECRET}` });

    // Consultant creates a personal MCP server with Bearer auth
    const createRes = await as("consultant", "/v1/mcp-hub/connections", {
      email: CONS,
      body: {
        name: "My Personal CRM",
        url: "https://crm.mcp.example/mcp",
        description: "Personal commercial notes",
        scope: "personal",
        authType: "bearer",
        credentials: { token: BEARER_SECRET },
      },
    });
    expect(createRes.status).toBe(201);
    const created = await json<Loose>(createRes);
    const connId = created.connection.id as string;
    expect(connId).toMatch(/^mcp_[a-f0-9]{12}$/);
    // Secret must NEVER appear anywhere in API response
    expect(JSON.stringify(created)).not.toContain(BEARER_SECRET);
    expect(created.connection.authMeta.secretHint).toMatch(/7766$/);

    // Another user (head_bid) MUST NOT see or discover consultant's personal MCP
    const otherList = await json<Loose>(
      await as("head_bid", "/v1/mcp-hub/connections", { email: BID_LEAD }),
    );
    expect(otherList.connections.some((c: Loose) => c.id === connId)).toBe(false);
    const otherDisc = await as("head_bid", `/v1/mcp-hub/connections/${connId}/discover`, {
      email: BID_LEAD,
      method: "POST",
      fetch: srv.mockFetch,
    });
    expect(otherDisc.status).toBe(404);

    // Owner discovers tools & resources over SSE stream using decrypted Bearer token
    const discRes = await as("consultant", `/v1/mcp-hub/connections/${connId}/discover`, {
      email: CONS,
      method: "POST",
      fetch: srv.mockFetch,
    });
    expect(discRes.status).toBe(200);
    const disc = await json<Loose>(discRes);
    expect(disc.connection.lastStatus).toBe("ok");
    expect(disc.connection.discoveredTools.map((t: Loose) => t.name)).toEqual([
      "list_deals",
      "admin_drop_table",
    ]);
    expect(disc.connection.discoveredResources.length).toBe(1);
    expect(srv.calls.some((c) => c.auth === `Bearer ${BEARER_SECRET}`)).toBe(true);

    // Set consultant's Personal Brain to direct publication mode and verify direct MCP storage
    const meInfo = await json<Loose>(await as("consultant", "/v1/me", { email: CONS }));
    await as("consultant", "/v1/brains/me/access", {
      email: CONS,
      method: "PUT",
      body: { publication: "direct" },
    });

    // Enable allow_ingest on list_deals, deny on admin_drop_table
    const updRes = await as("consultant", `/v1/mcp-hub/connections/${connId}`, {
      email: CONS,
      method: "PUT",
      body: {
        toolPolicies: { list_deals: "allow_ingest", admin_drop_table: "deny" },
      },
    });
    expect(updRes.status).toBe(200);

    // Denied tool must be blocked (403)
    const deniedRes = await as("consultant", `/v1/mcp-hub/connections/${connId}/invoke`, {
      email: CONS,
      body: { kind: "tool", tool: "admin_drop_table", arguments: {} },
      fetch: srv.mockFetch,
    });
    expect(deniedRes.status).toBe(403);

    // Store into Personal Brain -> publishes directly & extracts structured facts
    const storeRes = await as("consultant", `/v1/mcp-hub/connections/${connId}/store`, {
      email: CONS,
      body: {
        kind: "tool",
        tool: "list_deals",
        arguments: { stage: "active" },
        targetBrain: "me",
        pageType: "opportunity",
        title: "Acme Cloud Deal",
      },
      fetch: srv.mockFetch,
    });
    expect(storeRes.status).toBe(201);
    const stored = await json<Loose>(storeRes);
    expect(stored.status).toBe("published");
    expect(stored.factsExtracted).toBeGreaterThan(0);

    // Page actually exists in Personal Brain DO!
    const pg = await wsOf(ALPHA, `personal:${meInfo.principal.id}`).wikiPage("acme-cloud-deal");
    expect(pg?.status).toBe("published");

    // Logs must never leak the Bearer token
    const logsRes = await json<Loose>(await as("consultant", "/v1/mcp-hub/logs", { email: CONS }));
    expect(JSON.stringify(logsRes)).not.toContain(BEARER_SECRET);
    expect(logsRes.logs.length).toBeGreaterThan(0);
  });

  it("enforces shared-brain human review floor, allow_read vs allow_ingest policy, R-110 sensitivity, recipes, and kill switch", async () => {
    const cleanSrv = makeMockMcpServer({ sse: false, sensitive: false });
    const sensSrv = makeMockMcpServer({ sse: false, sensitive: true });

    // Platform Admin creates a brain-scoped CRM connector targeting c_bid (autoStripPersonal: false to test R-110 gate)
    const regRes = await as("platform_admin", "/v1/mcp-hub/connections", {
      email: ADMIN,
      body: {
        name: "Enterprise Salesforce MCP",
        url: "https://crm.mcp.example/mcp",
        scope: "brain",
        targetBrains: ["c_bid"],
        allowedRoles: ["*"],
        authType: "none",
        autoStripPersonal: false,
      },
    });
    expect(regRes.status).toBe(201);
    const connId = (await json<Loose>(regRes)).connection.id as string;

    // Discover tools
    const disc = await as("platform_admin", `/v1/mcp-hub/connections/${connId}/discover`, {
      email: ADMIN,
      method: "POST",
      fetch: cleanSrv.mockFetch,
    });
    expect(disc.status).toBe(200);

    // Default tool policy is allow_read -> invoke succeeds, store is blocked (403)
    const readOnlyStore = await as("head_bid", `/v1/mcp-hub/connections/${connId}/store`, {
      email: BID_LEAD,
      body: {
        kind: "tool",
        tool: "list_deals",
        targetBrain: "c_bid",
        pageType: "bid",
        title: "Blocked Read Only",
      },
      fetch: cleanSrv.mockFetch,
    });
    expect(readOnlyStore.status).toBe(403);

    // Admin enables allow_ingest on list_deals
    await as("platform_admin", `/v1/mcp-hub/connections/${connId}`, {
      email: ADMIN,
      method: "PUT",
      body: { toolPolicies: { list_deals: "allow_ingest" } },
    });

    // R-110 sensitivity block: storing unredacted sensitive data into shared brain without acknowledgement -> 422
    const sensRes = await as("head_bid", `/v1/mcp-hub/connections/${connId}/store`, {
      email: BID_LEAD,
      body: {
        kind: "tool",
        tool: "list_deals",
        targetBrain: "c_bid",
        pageType: "bid",
        title: "Sensitive Deal",
      },
      fetch: sensSrv.mockFetch,
    });
    expect(sensRes.status).toBe(422);
    const sensBody = await json<Loose>(sensRes);
    expect(sensBody.error).toBe("sensitivity_flags_pending");
    expect(sensBody.sensitivity_flags.length).toBeGreaterThan(0);

    // Clean store into shared brain c_bid ALWAYS lands in human review ("candidate"), never published directly
    const sharedStore = await as("head_bid", `/v1/mcp-hub/connections/${connId}/store`, {
      email: BID_LEAD,
      body: {
        kind: "tool",
        tool: "list_deals",
        targetBrain: "c_bid",
        pageType: "bid",
        title: "Acme Managed Cloud Bid",
      },
      fetch: cleanSrv.mockFetch,
    });
    expect(sharedStore.status).toBe(201);
    const sharedBody = await json<Loose>(sharedStore);
    expect(sharedBody.status).toBe("candidate");
    expect(sharedBody.factsExtracted).toBeGreaterThan(0);

    // Create a capture recipe and run it live against MCP resource
    const recRes = await as("head_bid", `/v1/mcp-hub/connections/${connId}/recipes`, {
      email: BID_LEAD,
      body: {
        name: "Q4 Pipeline Sync",
        kind: "resource",
        resourceUri: "crm://deals/q4-pipeline",
        targetBrain: "c_bid",
        pageType: "opportunity",
        titleTemplate: "Q4 Pipeline Snapshot",
      },
    });
    expect(recRes.status).toBe(201);
    const rid = (await json<Loose>(recRes)).recipe.id as string;

    const runRes = await as("head_bid", `/v1/mcp-hub/recipes/${rid}/run`, {
      email: BID_LEAD,
      method: "POST",
      fetch: cleanSrv.mockFetch,
    });
    expect(runRes.status).toBe(200);
    const runBody = await json<Loose>(runRes);
    expect(runBody.result.status).toBe("candidate");

    // Emergency Kill Switch `mcp_external` turned OFF -> fail closed with 503
    const swOff = await as("platform_admin", "/v1/admin/switches", {
      email: ADMIN,
      method: "POST",
      body: { switch: "mcp_external", enabled: false },
    });
    expect(swOff.status).toBe(200);

    const blocked = await as("head_bid", `/v1/mcp-hub/connections/${connId}/invoke`, {
      email: BID_LEAD,
      body: { kind: "tool", tool: "list_deals" },
      fetch: cleanSrv.mockFetch,
    });
    expect(blocked.status).toBe(503);

    // Re-enable switch cleanly
    await as("platform_admin", "/v1/admin/switches", {
      email: ADMIN,
      method: "POST",
      body: { switch: "mcp_external", enabled: true },
    });
  });

  it("supports governed dry-run preview (zero writes), scheduled recipes + sync-due, and opt-in Ask live MCP federation", async () => {
    const srv = makeMockMcpServer({ sse: false, sensitive: false });

    // Create a brain-scoped connector targeting c_bid
    const regRes = await as("platform_admin", "/v1/mcp-hub/connections", {
      email: ADMIN,
      body: {
        name: "Federated CRM MCP",
        url: "https://crm.mcp.example/mcp",
        scope: "brain",
        targetBrains: ["c_bid"],
        allowedRoles: ["*"],
        authType: "none",
      },
    });
    expect(regRes.status).toBe(201);
    const connId = (await json<Loose>(regRes)).connection.id as string;

    await as("platform_admin", `/v1/mcp-hub/connections/${connId}/discover`, {
      email: ADMIN,
      method: "POST",
      fetch: srv.mockFetch,
    });
    await as("platform_admin", `/v1/mcp-hub/connections/${connId}`, {
      email: ADMIN,
      method: "PUT",
      body: { toolPolicies: { list_deals: "allow_ingest" } },
    });

    // 1. Governed Pre-Store Dry-Run Preview: extracts facts, reports publishMode="review" on shared brain, writes ZERO pages!
    const prevRes = await as("head_bid", `/v1/mcp-hub/connections/${connId}/preview`, {
      email: BID_LEAD,
      body: {
        kind: "tool",
        tool: "list_deals",
        targetBrain: "c_bid",
        pageType: "bid",
        title: "Dry Run Only Bid",
        content:
          "# Dry Run Bid\n\n## Decisions\n- Decision: Adopt multi-region failover.\n\n## Risks\n- Risk: Security review lead time (severity: high).",
      },
    });
    expect(prevRes.status).toBe(200);
    const prev = await json<Loose>(prevRes);
    expect(prev.ok).toBe(true);
    expect(prev.publishMode).toBe("review");
    expect(prev.facts.length).toBeGreaterThan(0);
    expect(prev.markdown).toContain("Dry Run Bid");
    // Confirm ZERO write occurred in Workspace DO
    const dryPage = await wsOf(ALPHA, "c_bid").wikiPage("dry-run-only-bid");
    expect(dryPage).toBeNull();

    // 2. Scheduled Capture Recipe + POST /v1/mcp-hub/sync-due
    const schedRes = await as("head_bid", `/v1/mcp-hub/connections/${connId}/recipes`, {
      email: BID_LEAD,
      body: {
        name: "Hourly Pipeline Refresh",
        kind: "resource",
        resourceUri: "crm://deals/q4-pipeline",
        targetBrain: "c_bid",
        pageType: "opportunity",
        titleTemplate: "Scheduled Pipeline Snapshot",
        scheduleInterval: "hourly",
        nextRunAt: Date.now() - 5_000,
      },
    });
    expect(schedRes.status).toBe(201);
    const schedRecipe = (await json<Loose>(schedRes)).recipe;
    expect(schedRecipe.scheduleInterval).toBe("hourly");
    expect(schedRecipe.runCount).toBe(0);

    const dueRes = await as("head_bid", "/v1/mcp-hub/sync-due", {
      email: BID_LEAD,
      method: "POST",
      fetch: srv.mockFetch,
    });
    expect(dueRes.status).toBe(200);
    const due = await json<Loose>(dueRes);
    expect(due.processed).toBeGreaterThanOrEqual(1);
    expect(due.succeeded).toBeGreaterThanOrEqual(1);
    expect(due.results.some((r: Loose) => r.recipeId === schedRecipe.id && r.status === "ok")).toBe(
      true,
    );

    // Verify runCount incremented and nextRunAt advanced into the future
    const afterRecipes = await json<Loose>(
      await as("head_bid", "/v1/mcp-hub/recipes", { email: BID_LEAD }),
    );
    const updated = afterRecipes.recipes.find((r: Loose) => r.id === schedRecipe.id);
    expect(updated.runCount).toBe(1);
    expect(updated.nextRunAt).toBeGreaterThan(Date.now());

    // 3. Opt-in Live External MCP Federation in POST /v1/ask streams event: mcp_citation
    const askRes = await as("head_bid", "/v1/ask", {
      email: BID_LEAD,
      body: {
        q: "What are the latest Acme managed cloud decisions?",
        scope: "c_bid",
        includeMcp: true,
      },
      fetch: srv.mockFetch,
    });
    expect(askRes.status).toBe(200);
    const sseBody = await askRes.text();
    expect(sseBody).toContain("event: mcp_citation");
    expect(sseBody).toContain("Federated CRM MCP");
  });
});
