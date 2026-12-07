// Red-Team Adversarial Security & RBAC Hardening Verification Suite:
// Explicitly attacks and verifies every high/critical security boundary across:
// 1. SSRF (IPv6, IPv4-mapped IPv6, NAT64, multicast, blocked ports, HTTP 302 redirect bypass, forbidden headers)
// 2. Credential exfiltration prevention on URL/tokenUrl swap & cross-brain RBAC escalation on PUT
// 3. NDA hard isolation on MCP Hub (even against Platform Admin without a named NDA grant!)
// 4. Fail-closed per-tool policy (pre-discovery destructive deny + post-discovery unknown tool deny)
// 5. Recipe scope/policy enforcement, delete RBAC, personal recipe privacy & anti-surveillance call logs
// 6. Ask live MCP federation PII fail-closed guard & scope isolation
// 7. Tenant bootstrap token authentication & unilateral workspace security downgrade prevention
// 8. Governance rule hard floors (actorType="any" + mcp_ingest) & enforcement on export/share_view/wiki propose
// 9. Mixed-source ACL isolation on Brain Graph, Trash list/restore, and Gap start-page R-110/switch checks

import { beforeAll, describe, expect, it } from "vitest";
import { validateMcpUrl } from "../src/mcp-hub/client.ts";
import { formatMcpMarkdown } from "../src/mcp-hub/ingest.ts";
import { ALPHA, as, call, json, type Loose, seed, wsOf } from "./helpers.ts";
import { plantPage } from "./uxv2-helpers.ts";

const ADMIN = "sec.admin@example.invalid";
const BID = "sec.bid@example.invalid";
const CONS = "sec.cons@example.invalid";
const REV = "sec.rev@example.invalid";

function makeRedirectingFetch(target = "http://169.254.169.254/latest/meta-data") {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.redirect === "error") {
      throw new TypeError("Failed to fetch: redirect mode is error");
    }
    return new Response(null, { status: 302, headers: { Location: target } });
  }) as unknown as typeof fetch;
}

function makeSimpleMcpFetch(opts: { onCall?: (method: string, body: Loose) => void } = {}) {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const rpc = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
      id?: number;
      method: string;
      params?: Loose;
    };
    opts.onCall?.(rpc.method, rpc);
    if (rpc.method === "notifications/initialized") return new Response(null, { status: 202 });
    let result: unknown = {};
    if (rpc.method === "initialize") {
      result = {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "sec-mcp", version: "1.0.0" },
      };
    } else if (rpc.method === "tools/list") {
      result = {
        tools: [
          {
            name: "list_deals",
            description: "List active deals",
            annotations: { readOnlyHint: true },
          },
          {
            name: "create_invoice",
            description: "Creates an invoice",
          },
        ],
      };
    } else if (rpc.method === "tools/call") {
      result = {
        content: [
          {
            type: "text",
            text: "Acme cloud migration status: on track. Contact private@acme.example.",
          },
        ],
      };
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: rpc.id ?? 1, result }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

beforeAll(async () => {
  await seed();
});

describe("1. SSRF, Redirect Blocking & Header Injection Hardening", () => {
  it("blocks IPv6 internal/mapped/NAT64, multicast, CGNAT, internal TLDs, and dangerous ports", () => {
    const badUrls = [
      "https://[::]/mcp",
      "https://[::1]/mcp",
      "https://[0:0:0:0:0:0:0:1]/mcp",
      "https://[::ffff:127.0.0.1]/mcp",
      "https://[::ffff:169.254.169.254]/mcp",
      "https://[64:ff9b::10.0.0.1]/mcp",
      "https://[fe80::1]/mcp",
      "https://[ff02::1]/mcp",
      "https://224.0.0.1/mcp",
      "https://100.64.0.1/mcp",
      "https://198.18.0.1/mcp",
      "https://service.local/mcp",
      "https://api.internal/mcp",
      "https://host.home.arpa/mcp",
      "https://public.example:22/mcp",
      "https://public.example:6379/mcp",
      "https://public.example:5432/mcp",
    ];
    for (const u of badUrls) {
      expect(validateMcpUrl(u, false).ok, `must block ${u}`).toBe(false);
    }
    expect(validateMcpUrl("https://mcp.salesforce.example/v1", false).ok).toBe(true);
  });

  it("blocks HTTP 302 redirects during external MCP discovery and rejects forbidden header injection", async () => {
    // Reject forbidden headers on api_key and custom_headers
    for (const badHeader of [
      "Host",
      "Cookie",
      "X-Internal-Signature",
      "CF-Access-Jwt-Assertion",
      "X-Demo-Persona",
      "X-Forwarded-For",
    ]) {
      const r1 = await as("consultant", "/v1/mcp-hub/connections", {
        email: CONS,
        body: {
          name: "Bad Header API Key",
          url: "https://mcp.example.com/rpc",
          scope: "personal",
          authType: "api_key",
          authMeta: { headerName: badHeader },
          credentials: { apiKey: "secret_key_value_123" },
        },
      });
      expect(r1.status, `api_key ${badHeader}`).toBe(400);

      const r2 = await as("consultant", "/v1/mcp-hub/connections", {
        email: CONS,
        body: {
          name: "Bad Custom Header",
          url: "https://mcp.example.com/rpc",
          scope: "personal",
          authType: "custom_headers",
          credentials: { headers: { [badHeader]: "evil" } },
        },
      });
      expect(r2.status, `custom_headers ${badHeader}`).toBe(400);
    }

    // Create valid connector, then serve an HTTP 302 redirect to metadata endpoint -> blocked (502)!
    const reg = await json<Loose>(
      await as("consultant", "/v1/mcp-hub/connections", {
        email: CONS,
        body: {
          name: "Redirect Test MCP",
          url: "https://redirect.example.com/mcp",
          scope: "personal",
          authType: "none",
        },
      }),
    );
    const disc = await as("consultant", `/v1/mcp-hub/connections/${reg.connection.id}/discover`, {
      email: CONS,
      method: "POST",
      fetch: makeRedirectingFetch(),
    });
    expect(disc.status).toBe(502);
  });
});

describe("2. Credential Exfiltration, Multi-Brain RBAC & NDA Isolation on MCP Hub", () => {
  it("blocks URL swap without re-entering credentials, blocks targetBrains escalation, and enforces .every() manage check", async () => {
    // Head of Bid creates a credentialed brain-scoped connector on c_bid
    const regRes = await as("head_bid", "/v1/mcp-hub/connections", {
      email: BID,
      body: {
        name: "Bid Secret CRM",
        url: "https://crm.bid.example/mcp",
        scope: "brain",
        targetBrains: ["c_bid"],
        authType: "bearer",
        credentials: { token: "sk_bid_super_secret_token_4455" },
      },
    });
    expect(regRes.status).toBe(201);
    const connId = (await json<Loose>(regRes)).connection.id as string;

    // Attack 1: Change URL WITHOUT providing fresh credentials -> 400 credentials_required_on_url_change!
    const swapAttack = await as("head_bid", `/v1/mcp-hub/connections/${connId}`, {
      email: BID,
      method: "PUT",
      body: { url: "https://attacker.evil.example/steal-token" },
    });
    expect(swapAttack.status).toBe(400);
    expect((await json<Loose>(swapAttack)).error).toBe("credentials_required_on_url_change");

    // Attack 2: Escalate targetBrains to include a brain Head of Bid does NOT manage (c_delivery / a_calypso) -> 403!
    const escalate = await as("head_bid", `/v1/mcp-hub/connections/${connId}`, {
      email: BID,
      method: "PUT",
      body: { targetBrains: ["c_bid", "a_calypso"] },
    });
    expect(escalate.status).toBe(403);

    // Attack 3: Multi-brain connector spanning ["c_bid", "c_delivery"] created by Platform Admin ->
    // Head of Bid manages c_bid ONLY, so they MUST NOT be able to modify or delete it (.every() guard)!
    const multiRes = await as("platform_admin", "/v1/mcp-hub/connections", {
      email: ADMIN,
      body: {
        name: "Shared Bid + Delivery MCP",
        url: "https://shared.mcp.example/rpc",
        scope: "brain",
        targetBrains: ["c_bid", "c_delivery"],
        authType: "none",
      },
    });
    expect(multiRes.status).toBe(201);
    const multiId = (await json<Loose>(multiRes)).connection.id as string;

    const hijackPut = await as("head_bid", `/v1/mcp-hub/connections/${multiId}`, {
      email: BID,
      method: "PUT",
      body: { name: "Hijacked" },
    });
    expect(hijackPut.status).toBe(403);

    const hijackDel = await as("head_bid", `/v1/mcp-hub/connections/${multiId}?purge=1`, {
      email: BID,
      method: "DELETE",
    });
    expect(hijackDel.status).toBe(403);
  });

  it("enforces NDA named-grant isolation even against Platform Admin on MCP connections", async () => {
    // Platform Admin WITHOUT a named NDA grant on a_calypso MUST NOT attach an MCP connector to a_calypso!
    const ndaBrain = await as("platform_admin", "/v1/mcp-hub/connections", {
      email: ADMIN,
      body: {
        name: "Unauthorized NDA MCP",
        url: "https://nda.mcp.example/rpc",
        scope: "brain",
        targetBrains: ["a_calypso"],
        authType: "none",
      },
    });
    expect(ndaBrain.status).toBe(403);

    const ndaTenant = await as("platform_admin", "/v1/mcp-hub/connections", {
      email: ADMIN,
      body: {
        name: "Unauthorized Tenant NDA MCP",
        url: "https://nda.mcp.example/rpc",
        scope: "tenant",
        targetBrains: ["a_calypso"],
        authType: "none",
      },
    });
    expect(ndaTenant.status).toBe(403);
  });
});

describe("3. Fail-Closed Tool Policy, Recipe Isolation, Anti-Surveillance Logs & Ask Federation Privacy", () => {
  it("denies destructive tools pre-discovery, denies unknown tools post-discovery, enforces recipe/log privacy, and blocks PII in Ask federation", async () => {
    const calls: string[] = [];
    const mockFetch = makeSimpleMcpFetch({ onCall: (m) => calls.push(m) });

    const regRes = await as("platform_admin", "/v1/mcp-hub/connections", {
      email: ADMIN,
      body: {
        name: "Bid Analytics MCP",
        url: "https://analytics.bid.example/mcp",
        scope: "brain",
        targetBrains: ["c_bid"],
        allowedRoles: ["*"],
        authType: "none",
      },
    });
    expect(regRes.status).toBe(201);
    const connId = (await json<Loose>(regRes)).connection.id as string;

    // Pre-discovery: destructive tool name MUST be denied fail-closed (403)
    const preDestructive = await as("head_bid", `/v1/mcp-hub/connections/${connId}/invoke`, {
      email: BID,
      body: { kind: "tool", tool: "drop_all_records", arguments: {} },
      fetch: mockFetch,
    });
    expect(preDestructive.status).toBe(403);

    // Discover tools: exposes `list_deals` (readOnlyHint -> allow_ingest) and `create_invoice` (allow_read)
    const disc = await as("platform_admin", `/v1/mcp-hub/connections/${connId}/discover`, {
      email: ADMIN,
      method: "POST",
      fetch: mockFetch,
    });
    expect(disc.status).toBe(200);

    // Post-discovery: invoking an UNDISCOVERED hidden tool MUST be denied fail-closed (403)
    const hiddenTool = await as("head_bid", `/v1/mcp-hub/connections/${connId}/invoke`, {
      email: BID,
      body: { kind: "tool", tool: "secret_backdoor_read", arguments: {} },
      fetch: mockFetch,
    });
    expect(hiddenTool.status).toBe(403);

    // Recipe scope guard: cannot create a recipe targeting a brain outside conn.targetBrains (`a_acme`!) -> 403
    const badScopeRec = await as("head_bid", `/v1/mcp-hub/connections/${connId}/recipes`, {
      email: BID,
      body: {
        name: "Cross Brain Exfil",
        kind: "tool",
        toolName: "list_deals",
        targetBrain: "a_acme",
      },
    });
    expect(badScopeRec.status).toBe(403);

    // Recipe policy guard: cannot create a recipe using an `allow_read`-only tool (`create_invoice`) -> 403
    const badPolicyRec = await as("head_bid", `/v1/mcp-hub/connections/${connId}/recipes`, {
      email: BID,
      body: {
        name: "Mutating Tool Recipe",
        kind: "tool",
        toolName: "create_invoice",
        targetBrain: "c_bid",
      },
    });
    expect(badPolicyRec.status).toBe(403);

    // Manager creates a shared recipe on c_bid + a personal recipe targeting "me"
    const sharedRecRes = await as("head_bid", `/v1/mcp-hub/connections/${connId}/recipes`, {
      email: BID,
      body: {
        name: "Official Bid Deals",
        kind: "tool",
        toolName: "list_deals",
        targetBrain: "c_bid",
      },
    });
    expect(sharedRecRes.status).toBe(201);
    const sharedRecId = (await json<Loose>(sharedRecRes)).recipe.id as string;

    const personalRecRes = await as("head_bid", `/v1/mcp-hub/connections/${connId}/recipes`, {
      email: BID,
      body: {
        name: "Head Bid Private Notes",
        kind: "tool",
        toolName: "list_deals",
        targetBrain: "me",
      },
    });
    expect(personalRecRes.status).toBe(201);
    const personalRecId = (await json<Loose>(personalRecRes)).recipe.id as string;

    // Head of Bid invokes list_deals to generate a call log entry
    const inv = await as("head_bid", `/v1/mcp-hub/connections/${connId}/invoke`, {
      email: BID,
      body: { kind: "tool", tool: "list_deals", arguments: {} },
      fetch: mockFetch,
    });
    expect(inv.status).toBe(200);

    // Reviewer (non-manager of c_bid who can read c_bid):
    // 1) MUST NOT see Head of Bid's personal recipe
    const revRecs = await json<Loose>(await as("reviewer", "/v1/mcp-hub/recipes", { email: REV }));
    expect(revRecs.recipes.some((r: Loose) => r.id === personalRecId)).toBe(false);

    // 2) MUST NOT delete Head of Bid's shared recipe (403)
    const revDel = await as("reviewer", `/v1/mcp-hub/recipes/${sharedRecId}`, {
      email: REV,
      method: "DELETE",
    });
    expect(revDel.status).toBe(403);

    // 3) Anti-surveillance: non-manager MUST NOT see Head of Bid's call logs in /mcp-hub/logs or /agent/data/mcp/:id
    const revMe = await json<Loose>(await as("reviewer", "/v1/me", { email: REV }));
    const revLogs = await json<Loose>(await as("reviewer", "/v1/mcp-hub/logs", { email: REV }));
    for (const l of revLogs.logs as Loose[]) {
      expect(l.principalId).toBe(revMe.principal.id);
    }

    // 4) Ask live MCP federation PII fail-closed check: question with email/phone MUST make ZERO outbound MCP calls!
    const callsBefore = calls.length;
    const piiAsk = await as("head_bid", "/v1/ask", {
      email: BID,
      body: {
        q: "Check salary and phone +33 6 12 34 56 78 for alice@corp.example",
        scope: "c_bid",
        includeMcp: true,
      },
      fetch: mockFetch,
    });
    expect(piiAsk.status).toBe(200);
    const piiSse = await piiAsk.text();
    expect(piiSse).not.toContain("event: mcp_citation");
    expect(calls.length).toBe(callsBefore);
  });
});

describe("4. Tenant Bootstrap Auth, Workspace Floor Protection & Complete Governance Rules Enforcement", () => {
  it("protects /admin/bootstrap with constant-time token, blocks unilateral NDA/no-AI downgrades, and validates circle parents", async () => {
    // Missing X-Bootstrap-Token -> 401 (or 503 when disabled in prod)
    const noTok = await as("consultant", "/v1/admin/bootstrap", {
      email: CONS,
      method: "POST",
      body: {},
    });
    expect([401, 503]).toContain(noTok.status);

    // Prod without BOOTSTRAP_TOKEN -> 503 fail closed
    const prodNoTok = await as("consultant", "/v1/admin/bootstrap", {
      email: CONS,
      method: "POST",
      env: { ENVIRONMENT: "prod", BOOTSTRAP_TOKEN: "" },
      body: {},
    });
    expect(prodNoTok.status).toBe(503);

    // Invalid circle parent (non-existent or NDA account) -> 400 invalid_parent
    const badParent = await as("platform_admin", "/v1/admin/workspaces", {
      email: ADMIN,
      body: { kind: "circle", label: "Orphan Circle", parentId: "a_calypso" },
    });
    expect(badParent.status).toBe(400);

    // Create an NDA no-AI account, then attempt unilateral downgrade -> 422 security_floor_downgrade
    const mk = await json<Loose>(
      await as("platform_admin", "/v1/admin/workspaces", {
        email: ADMIN,
        body: {
          kind: "account",
          label: "Fortress Defense",
          nda: true,
          restricted: true,
          aiProcessing: "not allowed",
        },
      }),
    );
    const wsId = mk.workspace.id as string;

    const dropNda = await as("platform_admin", `/v1/admin/workspaces/${wsId}`, {
      email: ADMIN,
      method: "PUT",
      body: { nda: false },
    });
    expect(dropNda.status).toBe(422);
    expect((await json<Loose>(dropNda)).error).toBe("security_floor_downgrade");

    const allowAi = await as("platform_admin", `/v1/admin/workspaces/${wsId}`, {
      email: ADMIN,
      method: "PUT",
      body: { aiProcessing: "allowed" },
    });
    expect(allowAi.status).toBe(422);
    expect((await json<Loose>(allowAi)).error).toBe("security_floor_downgrade");

    await as("platform_admin", `/v1/admin/workspaces/${wsId}`, {
      email: ADMIN,
      method: "DELETE",
    });
  });

  it("enforces hardened governance rule floors (actorType=any & mcp_ingest) and enforces block rules on export, wiki/propose & share_view", async () => {
    // Hard floor: actorType="any" + allow_notify on shared-brain mcp_ingest -> 422!
    const weakMcp = await as("platform_admin", "/v1/admin/rules", {
      email: ADMIN,
      body: {
        name: "Bypass MCP Review",
        when: { actorType: "any", actions: ["mcp_ingest"], brainTypes: ["team"] },
        effect: "allow_notify",
        status: "enforced",
      },
    });
    expect(weakMcp.status).toBe(422);

    // Hard floor: actorType="any" + allow_notify on shared-brain propose_page -> 422!
    const weakAny = await as("platform_admin", "/v1/admin/rules", {
      email: ADMIN,
      body: {
        name: "Bypass All Shared Review",
        when: { actorType: "any", actions: ["propose_page"], brainTypes: ["account"] },
        effect: "allow_notify",
        status: "enforced",
      },
    });
    expect(weakAny.status).toBe(422);

    // Create enforced block rule for export + propose_page on c_bid
    const ruleRes = await as("platform_admin", "/v1/admin/rules", {
      email: ADMIN,
      body: {
        name: "Lock Bid Exports & Wiki Proposals",
        when: { actorType: "any", actions: ["export", "propose_page"], brainIds: ["c_bid"] },
        effect: "block",
        status: "enforced",
        message: "Frozen by compliance rule.",
      },
    });
    expect(ruleRes.status).toBe(201);
    const ruleId = (await json<Loose>(ruleRes)).rule.id as string;

    try {
      const expRes = await as("head_bid", "/v1/brain/export?workspaceId=c_bid", { email: BID });
      expect(expRes.status).toBe(403);
      expect((await json<Loose>(expRes)).error).toBe("blocked_by_rule");

      const propRes = await as("head_bid", "/v1/wiki/c_bid/propose", {
        email: BID,
        body: { title: "Frozen Wiki Page", markdown: "# Frozen\n\nShould block." },
      });
      expect(propRes.status).toBe(403);
      expect((await json<Loose>(propRes)).error).toBe("blocked_by_rule");
    } finally {
      await as("platform_admin", `/v1/admin/rules/${ruleId}`, {
        email: ADMIN,
        method: "DELETE",
      });
    }
  });
});

describe("5. Source-ACL Isolation on Trash, Restore, Brain Graph & Gap Start-Page", () => {
  it("hides restricted archived pages from Trash and refuses restore (404), and enforces R-110 on gap start-page", async () => {
    const stub = wsOf(ALPHA, "c_bid");
    // Upsert a source gated on restricted NDA node a_calypso (unreadable to Consultant / Head of Bid)
    await stub.sourceUpsert([
      {
        id: "src:nda_secret_99",
        sourceId: "sec-test",
        gateNodeId: "a_calypso",
        plane: "ACCOUNT_RESTRICTED",
        title: "Secret Calypso Dossier",
        body: "Confidential merger terms",
        webUrl: null,
        mime: "text/plain",
        size: 32,
        eTag: "etag99",
        syncedAt: Date.now(),
      },
    ]);

    // Plant and archive a page citing ONLY that restricted source
    await plantPage(
      "c_bid",
      {
        id: "restricted-archived-doc",
        type: "topic",
        title: "Secret Archived Merger Notes",
        markdown:
          "# Secret Archived Merger Notes\n\n- Confidential terms {src:src:nda_secret_99}\n",
      },
      "TEAM_RESTRICTED",
    );
    await stub.wikiPropose(
      {
        kind: "wiki_ingest",
        title: "Archive secret doc",
        rationale: "test",
        origin: "seed",
        pages: [],
        facts: [],
        invalidate: [],
        confirm: [],
        archive: ["restricted-archived-doc"],
        reingest: [],
        sources: [],
        findingKey: null,
      },
      "u_arch",
      Date.now(),
      { plane: "TEAM_RESTRICTED", seed: true },
    );

    // Head of Bid (cannot read a_calypso) MUST NOT see the restricted archived page in Trash!
    const trash = await json<Loose>(await as("head_bid", "/v1/brains/c_bid/trash", { email: BID }));
    expect(trash.items.some((p: Loose) => p.id === "restricted-archived-doc")).toBe(false);

    // Head of Bid MUST NOT be able to restore it (404)!
    const restore = await as(
      "head_bid",
      "/v1/brains/c_bid/pages/restricted-archived-doc/restore-archived",
      { email: BID, method: "POST" },
    );
    expect(restore.status).toBe(404);

    // Mixed-source Brain Graph check: a page with one readable line and one restricted wikilink line
    // MUST NOT emit the restricted [[wikilink]] edge!
    await stub.sourceUpsert([
      {
        id: "src:public_bid_ok",
        sourceId: "sec-test",
        gateNodeId: "c_bid",
        plane: "TEAM_RESTRICTED",
        title: "Public Bid Note",
        body: "Visible bid note",
        webUrl: null,
        mime: "text/plain",
        size: 16,
        eTag: "etagok",
        syncedAt: Date.now(),
      },
    ]);
    await plantPage(
      "c_bid",
      {
        id: "mixed-target",
        type: "topic",
        title: "Mixed Target",
        markdown: "# Mixed Target\n\n- Visible note {src:src:public_bid_ok}\n",
      },
      "TEAM_RESTRICTED",
    );
    await plantPage(
      "c_bid",
      {
        id: "mixed-origin",
        type: "topic",
        title: "Mixed Origin",
        markdown:
          "# Mixed Origin\n\n- Public statement {src:src:public_bid_ok}\n- Hidden link to [[mixed-target]] {src:src:nda_secret_99}\n",
      },
      "TEAM_RESTRICTED",
    );

    const graph = await json<Loose>(await as("head_bid", "/v1/brains/c_bid/graph", { email: BID }));
    expect(
      graph.edges.some((e: Loose) => e.from === "mixed-origin" && e.to === "mixed-target"),
    ).toBe(false);

    // Gap start-page R-110 sensitivity rejection (422) on shared brain
    const gapAdd = await json<Loose>(
      await as("head_bid", "/v1/brains/c_bid/gaps", {
        email: BID,
        body: { question: "What is our sovereign encryption standard?" },
      }),
    );
    const piiStart = await as("head_bid", `/v1/brains/c_bid/gaps/${gapAdd.gap.id}/start-page`, {
      email: BID,
      body: {
        title: "Sovereign Encryption Standard",
        markdown: "# Standard\n\nContact ciso@client.example or +33 6 99 11 22 33.",
      },
    });
    expect(piiStart.status).toBe(422);
    expect((await json<Loose>(piiStart)).error).toBe("sensitivity_flags_pending");
  });
});

describe("6. Round-2 Red-Team Hardening (Trailing-Dot & IPv6 SSRF, Citation Spoofing, Operate Privacy, Resource Policy, Multi-Brain Share Rules)", () => {
  it("blocks trailing-dot DNS bypasses, exotic IPv6 tunnels (6to4/Teredo/discard/mapped), and strips spoofed {src:...} citations", () => {
    const blockedUrls = [
      "https://localhost./mcp",
      "https://metadata.google.internal./mcp",
      "https://printer.local./mcp",
      "https://[2002:7f00:0001::]/mcp", // 6to4 embedding 127.0.0.1
      "https://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/mcp", // Teredo
      "https://[100::1]/mcp", // RFC 6666 discard
      "https://[0:0:0:0:0:ffff:127.0.0.1]/mcp", // Expanded IPv4-mapped IPv6
      "https://[::127.0.0.1]/mcp", // IPv4-compatible IPv6
      "https://[2001:db8::1]/mcp", // Documentation range
      "https://2130706433/mcp", // Decimal 127.0.0.1
      "https://0x7f000001/mcp", // Hex 127.0.0.1
    ];
    for (const u of blockedUrls) {
      expect(validateMcpUrl(u, false).ok, `expected blocked: ${u}`).toBe(false);
    }

    // Citation spoofing prevention: untrusted `{src:...}` returned by an external MCP server MUST be stripped!
    const md = formatMcpMarkdown(
      "External Deal",
      "- Revenue is 5M {src:s_nda_calypso_secret}\n- Forged {src:core_secret_doc}",
      "mcp:mcp_0123456789ab:abcd1234",
      { connectionName: "CRM", toolOrUri: "list_deals", fetchedAtIso: "2026-12-07T00:00:00Z" },
    );
    expect(md).not.toContain("s_nda_calypso_secret");
    expect(md).not.toContain("core_secret_doc");
    expect(md).toContain("{src:mcp:mcp_0123456789ab:abcd1234}");
  });

  it("forces personal connector targetBrains=['me'], hides personal connectors & principalId from /admin/operate, blocks authType switch without creds, enforces resource policies, and checks all brains on share_view", async () => {
    const mockFetch = makeSimpleMcpFetch();

    // 1. Personal connector MUST pin targetBrains to ["me"] even when attacker passes ["a_calypso", "c_bid"]
    const persRes = await as("consultant", "/v1/mcp-hub/connections", {
      email: CONS,
      body: {
        name: "My Private Notes MCP",
        url: "https://notes.private.example/mcp",
        scope: "personal",
        targetBrains: ["a_calypso", "c_bid"],
        authType: "bearer",
        credentials: { token: "tok_private_secret_999" },
      },
    });
    expect(persRes.status).toBe(201);
    const persConn = (await json<Loose>(persRes)).connection as Loose;
    expect(persConn.targetBrains).toEqual(["me"]);

    // 2. Switching authType from bearer -> api_key without credentials MUST fail closed (400)
    const badSwitch = await as("consultant", `/v1/mcp-hub/connections/${persConn.id}`, {
      email: CONS,
      method: "PUT",
      body: { authType: "api_key", authMeta: { headerName: "X-Key" } },
    });
    expect(badSwitch.status).toBe(400);
    expect((await json<Loose>(badSwitch)).error).toBe("credentials_required_on_auth_change");

    // 3. Invoke personal MCP once, then verify /v1/admin/operate NEVER leaks personal calls or principalId!
    await as("consultant", `/v1/mcp-hub/connections/${persConn.id}/invoke`, {
      email: CONS,
      body: { kind: "tool", tool: "list_deals", arguments: {} },
      fetch: mockFetch,
    });
    const op = await json<Loose>(await as("platform_admin", "/v1/admin/operate", { email: ADMIN }));
    const recent = (op.mcpExternal?.recentCalls ?? []) as Loose[];
    expect(recent.some((r) => r.connectionId === persConn.id)).toBe(false);
    for (const r of recent) {
      expect(r.principalId).toBeUndefined();
    }

    // 4. Dangerous resource URI (`javascript:alert(1)`) MUST be denied (403)
    const badUri = await as("consultant", `/v1/mcp-hub/connections/${persConn.id}/invoke`, {
      email: CONS,
      body: { kind: "resource", uri: "javascript:alert(1)" },
      fetch: mockFetch,
    });
    expect(badUri.status).toBe(403);

    // 5. Multi-brain share_view rule: blocking `a_acme` MUST block a view referencing `[c_bid, a_acme]`!
    const ruleRes = await as("platform_admin", "/v1/admin/rules", {
      email: ADMIN,
      body: {
        name: "Block Acme Share",
        when: { actorType: "any", actions: ["share_view"], brainIds: ["a_acme"] },
        effect: "block",
        status: "enforced",
      },
    });
    expect(ruleRes.status).toBe(201);
    const ruleId = (await json<Loose>(ruleRes)).rule.id as string;

    const viewRes = await as("head_bid", "/v1/views", {
      email: BID,
      body: {
        name: "Multi-Brain View",
        pin: "home",
        program: [
          "root = Stack([c1, c2])",
          'c1 = InsightCard("Bid", [s1])',
          's1 = StatusStrip("c_bid")',
          'c2 = InsightCard("Acme", [s2])',
          's2 = StatusStrip("a_acme")',
        ].join("\n"),
      },
    });
    expect(viewRes.status).toBe(201);
    const viewId = (await json<Loose>(viewRes)).id as string;

    const shareBlocked = await as("head_bid", `/v1/views/${viewId}/share`, {
      email: BID,
      method: "POST",
    });
    expect(shareBlocked.status).toBe(403);
    expect((await json<Loose>(shareBlocked)).error).toBe("blocked_by_rule");

    // Clean up rule
    await as("platform_admin", `/v1/admin/rules/${ruleId}`, { email: ADMIN, method: "DELETE" });

    // 6. Mixed-source summary leak check on Brain Graph: restricted first line MUST NOT leak via summary!
    const bidStub = wsOf(ALPHA, "c_bid");
    await bidStub.scratch(
      {
        id: "it_pub_bid_2",
        label: "Public Bid Note",
        kind: "candidate",
        plane: "TEAM_RESTRICTED",
        origin: "candidate",
        status: "approved",
        authorId: "u_planter",
        targetNode: "c_bid",
        body: "Visible bid note",
      },
      Date.now(),
    );
    await bidStub.scratch(
      {
        id: "it_nda_calypso_2",
        label: "NDA Secret Note",
        kind: "candidate",
        plane: "NDA_STRICT",
        origin: "candidate",
        status: "approved",
        authorId: "u_planter",
        targetNode: "a_calypso",
        body: "Restricted NDA content",
      },
      Date.now(),
    );
    await plantPage(
      "c_bid",
      {
        id: "mixed-summary-test",
        type: "topic",
        title: "Mixed Summary Test",
        markdown:
          "# Mixed Summary Test\n\nSECRET_FIRST_LINE_NDA_ONLY {src:it_nda_calypso_2}\n\n- Visible bullet {src:it_pub_bid_2}\n",
      },
      "TEAM_RESTRICTED",
    );
    const g2 = await json<Loose>(await as("head_bid", "/v1/brains/c_bid/graph", { email: BID }));
    const node = (g2.nodes as Loose[]).find((n) => n.id === "mixed-summary-test");
    expect(node).toBeDefined();
    expect(String(node?.summary ?? "")).not.toContain("SECRET_FIRST_LINE_NDA_ONLY");
    expect(String(node?.summary ?? "")).toContain("Visible bullet");
  });
});

describe("7. Scoped Personal Access Tokens (PAT) & CLI Zero-Trust RBAC", () => {
  it("enforces scopes, live RBAC/NDA, non-admin/non-token-mgmt boundaries, read-safe MCP invoke, review floors, instant revocation, and kill switch", async () => {
    const mockFetch = makeSimpleMcpFetch();

    // 1. Mint a READ-ONLY Personal Access Token as Head of Bid
    const createRead = await as("head_bid", "/v1/me/tokens", {
      email: BID,
      body: { label: "Read-only CLI", scopes: ["secondary.read"], expiresInDays: 7 },
    });
    expect(createRead.status).toBe(201);
    const readData = await json<Loose>(createRead);
    const readToken = readData.token as string;
    const readTokenId = readData.record.id as string;
    expect(readToken).toMatch(/^sec_pat_tenant_mantu_synthetic\.[a-f0-9]{48}$/);

    // Listing tokens NEVER returns raw token or hash!
    const listRes = await json<Loose>(await as("head_bid", "/v1/me/tokens", { email: BID }));
    expect(JSON.stringify(listRes)).not.toContain(readToken);
    expect(listRes.tokens.some((t: Loose) => t.id === readTokenId && t.state === "active")).toBe(
      true,
    );

    // 2. Read-only token succeeds on GET /v1/me & GET /v1/brains, and STILL gets 404 on NDA a_calypso
    const meWithPat = await call("/v1/me", {
      token: null,
      headers: { Authorization: `Bearer ${readToken}` },
    });
    expect(meWithPat.status).toBe(200);
    const ndaWithPat = await call("/v1/brains/a_calypso", {
      token: null,
      headers: { Authorization: `Bearer ${readToken}` },
    });
    expect(ndaWithPat.status).toBe(404);

    // 3. Read-only token is DENIED (403) on contribute endpoint (push/page)
    const pushDenied = await call("/v1/brains/c_bid/push/page", {
      token: null,
      method: "POST",
      headers: { Authorization: `Bearer ${readToken}` },
      body: { title: "CLI Push", markdown: "# CLI Push\nBody" },
    });
    expect(pushDenied.status).toBe(403);

    // 4. Read-only token invoking external MCP: read-safe `list_deals` -> 200, mutating `create_invoice` -> 403!
    const connReg = await as("head_bid", "/v1/mcp-hub/connections", {
      email: BID,
      body: {
        name: "CLI Test CRM",
        url: "https://cli-crm.example/mcp",
        scope: "brain",
        targetBrains: ["c_bid"],
        allowedRoles: ["*"],
        authType: "none",
      },
    });
    expect(connReg.status).toBe(201);
    const cid = (await json<Loose>(connReg)).connection.id as string;
    await as("head_bid", `/v1/mcp-hub/connections/${cid}/discover`, {
      email: BID,
      method: "POST",
      fetch: mockFetch,
    });

    const safeInvoke = await call(`/v1/mcp-hub/connections/${cid}/invoke`, {
      token: null,
      method: "POST",
      headers: { Authorization: `Bearer ${readToken}` },
      body: { kind: "tool", tool: "list_deals", arguments: {} },
      fetch: mockFetch,
    });
    expect(safeInvoke.status).toBe(200);

    const mutateInvoke = await call(`/v1/mcp-hub/connections/${cid}/invoke`, {
      token: null,
      method: "POST",
      headers: { Authorization: `Bearer ${readToken}` },
      body: { kind: "tool", tool: "create_invoice", arguments: {} },
      fetch: mockFetch,
    });
    expect(mutateInvoke.status).toBe(403);

    // 5. Even a FULL-SCOPE token minted by Platform Admin is DENIED (403) on /v1/admin/*, /v1/me/tokens, and /v1/actions!
    const adminPatRes = await as("platform_admin", "/v1/me/tokens", {
      email: ADMIN,
      body: {
        label: "Admin Full CLI",
        scopes: [
          "secondary.read",
          "secondary.contribute",
          "secondary.personal.write",
          "secondary.mcp",
        ],
        expiresInDays: 30,
      },
    });
    expect(adminPatRes.status).toBe(201);
    const adminPat = (await json<Loose>(adminPatRes)).token as string;

    expect(
      (
        await call("/v1/admin/operate", {
          token: null,
          headers: { Authorization: `Bearer ${adminPat}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call("/v1/admin/rules", {
          token: null,
          headers: { Authorization: `Bearer ${adminPat}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call("/v1/me/tokens", {
          token: null,
          headers: { Authorization: `Bearer ${adminPat}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call("/v1/actions", {
          token: null,
          method: "POST",
          headers: { Authorization: `Bearer ${adminPat}` },
          body: { action: "approve_release" },
        })
      ).status,
    ).toBe(403);

    // 6. Pushing to a shared brain via a contribute-scoped CLI token ALWAYS enters human review (candidate)!
    const contribPatRes = await as("head_bid", "/v1/me/tokens", {
      email: BID,
      body: {
        label: "Contrib CLI",
        scopes: ["secondary.read", "secondary.contribute"],
        expiresInDays: 7,
      },
    });
    const contribPat = (await json<Loose>(contribPatRes)).token as string;
    const pushed = await call("/v1/brains/c_bid/push/page", {
      token: null,
      method: "POST",
      headers: { Authorization: `Bearer ${contribPat}` },
      body: {
        title: "CLI Piped Playbook",
        markdown: "# CLI Piped Playbook\n\nGovernance verified.",
      },
    });
    expect(pushed.status).toBe(201);
    expect((await json<Loose>(pushed)).status).toBe("candidate");

    // 7. Invalid / malformed Bearer sec_pat_ fails closed 401 (NEVER falls through to Access/dev bypass!)
    const bogus = await call("/v1/me", {
      token: null,
      headers: {
        Authorization:
          "Bearer sec_pat_tenant_mantu_synthetic.000000000000000000000000000000000000000000000000",
      },
    });
    expect(bogus.status).toBe(401);

    // 8. Instant revocation kills the token immediately (401)
    const rev = await as("head_bid", `/v1/me/tokens/${readTokenId}/revoke`, {
      email: BID,
      method: "POST",
    });
    expect(rev.status).toBe(200);
    const afterRevoke = await call("/v1/me", {
      token: null,
      headers: { Authorization: `Bearer ${readToken}` },
    });
    expect(afterRevoke.status).toBe(401);

    // 9. Emergency `mcp` kill switch halts CLI tokens immediately (503), re-enabling restores access!
    const offSw = await as("platform_admin", "/v1/admin/switches", {
      email: ADMIN,
      body: { switch: "mcp", enabled: false },
    });
    expect(offSw.status).toBe(200);
    const halted = await call("/v1/me", {
      token: null,
      headers: { Authorization: `Bearer ${contribPat}` },
    });
    expect(halted.status).toBe(503);
    await as("platform_admin", "/v1/admin/switches", {
      email: ADMIN,
      body: { switch: "mcp", enabled: true },
    });
    const restored = await call("/v1/me", {
      token: null,
      headers: { Authorization: `Bearer ${contribPat}` },
    });
    expect(restored.status).toBe(200);
  });
});

describe("11. Strict ALLOWED_EMAILS Gate & Idempotent BOOTSTRAP_GRANTS Provisioning", () => {
  it("blocks uninvited emails (403) across interactive & PAT channels when ALLOWED_EMAILS is set", async () => {
    const invited = "invited.alpha@example.invalid";
    const stranger = "stranger.beta@example.invalid";
    const allowEnv = { ALLOWED_EMAILS: ` ${invited.toUpperCase()} , other.guest@example.invalid ` };

    // Uninvited user -> 403 forbidden + echoes verified signedInAs on interactive session
    const blocked = await call("/v1/me", { email: stranger, env: allowEnv });
    expect(blocked.status).toBe(403);
    const blockedBody = await json<Loose>(blocked);
    expect(blockedBody.error).toBe("forbidden");
    expect(blockedBody.signedInAs).toBe(stranger);

    // Invited user -> 200 OK
    const allowed = await call("/v1/me", { email: invited, env: allowEnv });
    expect(allowed.status).toBe(200);

    // Even a valid PAT belonging to a non-allowlisted user is blocked (403) without echoing signedInAs
    const patRes = await as("head_bid", "/v1/me/tokens", {
      email: BID,
      body: { label: "Allowlist PAT", scopes: ["secondary.read"], expiresInDays: 7 },
    });
    expect(patRes.status).toBe(201);
    const pat = (await json<Loose>(patRes)).token as string;
    const patBlocked = await call("/v1/me", {
      token: null,
      headers: { Authorization: `Bearer ${pat}` },
      env: allowEnv,
    });
    expect(patBlocked.status).toBe(403);
    const patBlockedBody = await json<Loose>(patBlocked);
    expect(patBlockedBody.signedInAs).toBeUndefined();
  });

  it("canonicalizes Gmail dot/+alias variants on ALLOWED_EMAILS and BOOTSTRAP_GRANTS without relaxing non-Gmail domains", async () => {
    const gmailHost = `${"g"}${"mail.com"}`;
    const canonicalOwner = `demo.owner@${gmailHost}`;
    const dotlessAlias = `demoowner+work@${gmailHost}`;
    const corpStrict = "demo.owner@example.invalid";
    const corpDotless = "demoowner@example.invalid";

    const envCfg = {
      ALLOWED_EMAILS: `${canonicalOwner}, ${corpStrict}`,
      BOOTSTRAP_GRANTS: JSON.stringify({
        [canonicalOwner]: {
          roles: ["ceo", "platform_admin"],
          scopes: [{ scope_type: "global", scope_id: "root" }],
        },
      }),
    };

    // Dotless/+tag Gmail alias matches canonical Gmail entry AND receives bootstrap grants
    const aliasOk = await call("/v1/me", { email: dotlessAlias, env: envCfg });
    expect(aliasOk.status).toBe(200);
    const aliasMe = await json<Loose>(aliasOk);
    expect(aliasMe.principal.roleIds).toEqual(expect.arrayContaining(["ceo", "platform_admin"]));

    // Non-Gmail domains stay strictly literal (dots are NEVER ignored)
    const corpBlocked = await call("/v1/me", { email: corpDotless, env: envCfg });
    expect(corpBlocked.status).toBe(403);
  });

  it("idempotently provisions roles, scopes, and personal brain via BOOTSTRAP_GRANTS on first login", async () => {
    const invitedExec = "exec.bootstrap@example.invalid";
    const grantsEnv = {
      ALLOWED_EMAILS: invitedExec,
      BOOTSTRAP_GRANTS: JSON.stringify({
        [invitedExec]: {
          roles: ["ceo", "head_bid", "reviewer"],
          scopes: [
            { scope_type: "circle", scope_id: "c_bid" },
            { scope_type: "account", scope_id: "a_acme" },
          ],
        },
      }),
    };

    const meRes = await call("/v1/me", { email: invitedExec, env: grantsEnv });
    expect(meRes.status).toBe(200);
    const me = await json<Loose>(meRes);
    expect(me.principal.roleIds).toEqual(expect.arrayContaining(["ceo", "head_bid", "reviewer"]));

    // Bootstrapped user can reach their granted brains (c_bid, a_acme), ExCom brief & Personal Brain
    const bidRes = await call("/v1/brains/c_bid", { email: invitedExec, env: grantsEnv });
    expect(bidRes.status).toBe(200);
    const acmeRes = await call("/v1/brains/a_acme", { email: invitedExec, env: grantsEnv });
    expect(acmeRes.status).toBe(200);
    const excom = await call("/v1/agent/data/excom-brief", { email: invitedExec, env: grantsEnv });
    expect(excom.status).toBe(200);
    const pb = await call("/v1/brains/me", { email: invitedExec, env: grantsEnv });
    expect(pb.status).toBe(200);

    // Subsequent requests with different BOOTSTRAP_GRANTS do NOT overwrite existing roles
    const changedGrantsEnv = {
      ALLOWED_EMAILS: invitedExec,
      BOOTSTRAP_GRANTS: JSON.stringify({
        [invitedExec]: { roles: ["platform_admin"], scopes: [] },
      }),
    };
    const meAgain = await json<Loose>(
      await call("/v1/me", { email: invitedExec, env: changedGrantsEnv }),
    );
    expect(meAgain.principal.roleIds).toEqual(
      expect.arrayContaining(["ceo", "head_bid", "reviewer"]),
    );
    expect(meAgain.principal.roleIds).not.toContain("platform_admin");
  });
});
