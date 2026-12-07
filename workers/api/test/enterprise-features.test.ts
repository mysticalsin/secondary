// Enterprise Features end-to-end tests:
// 1. Dynamic Workspaces CRUD (/v1/admin/workspaces) + live NDA policy enforcement
// 2. Knowledge Gaps workflow (auto-capture from unanswered /v1/ask, R-110 PII drop, start-page, dismiss)
// 3. Archived Pages Trash list & Restore (/v1/brains/:id/trash & restore-archived)
// 4. Brain Governance Rules engine (hard-floor 422 rejection, simulation, live enforcement on push)
// 5. Operate & Health console (/v1/admin/operate)

import { beforeAll, describe, expect, it } from "vitest";
import { ALPHA, as, json, type Loose, seed, wsOf } from "./helpers.ts";
import { plantPage } from "./uxv2-helpers.ts";

const ADMIN = "ent.admin@example.invalid";
const BID = "ent.bid@example.invalid";
const CONS = "ent.cons@example.invalid";

beforeAll(async () => {
  await seed();
});

describe("Dynamic Enterprise Workspaces", () => {
  it("creates an NDA client account dynamically, enforces named-grant isolation, and archives it", async () => {
    // Non-admin is forbidden (403)
    const denied = await as("consultant", "/v1/admin/workspaces", {
      email: CONS,
      body: { kind: "account", label: "Shadow Corp", nda: true },
    });
    expect(denied.status).toBe(403);

    // Platform Admin creates a real dynamic NDA account
    const createRes = await as("platform_admin", "/v1/admin/workspaces", {
      email: ADMIN,
      body: {
        kind: "account",
        label: "Helios BioPharma",
        sector: "Life Sciences",
        country: "Switzerland",
        nda: true,
        aiProcessing: "not allowed",
      },
    });
    expect(createRes.status).toBe(201);
    const created = await json<Loose>(createRes);
    const wsId = created.workspace.id as string;
    expect(wsId).toMatch(/^a_helios_biopharma/);

    // Lists in admin workspaces
    const list = await json<Loose>(
      await as("platform_admin", "/v1/admin/workspaces", { email: ADMIN }),
    );
    expect(list.workspaces.some((w: Loose) => w.id === wsId)).toBe(true);

    // Consultant without a named NDA grant CANNOT open the newly created NDA brain (404)
    const blocked = await as("consultant", `/v1/brains/${wsId}`, { email: CONS });
    expect(blocked.status).toBe(404);

    // Archive workspace
    const del = await as("platform_admin", `/v1/admin/workspaces/${wsId}`, {
      email: ADMIN,
      method: "DELETE",
    });
    expect(del.status).toBe(200);
  });
});

describe("Knowledge Gaps & Trash Restore", () => {
  it("auto-captures clean unanswered queries, drops R-110 PII queries, starts a draft page, and dismisses gaps", async () => {
    // Ask an unanswered question with PII -> must NOT be stored as a gap (R-110 fail-closed)
    const piiAsk = await as("consultant", "/v1/ask", {
      email: CONS,
      body: {
        q: "Where is the medical record for jean.dupont@example.com phone +33 6 99 88 77 66?",
        scope: "c_delivery",
      },
    });
    expect(piiAsk.status).toBe(200);
    await piiAsk.text();

    // Ask a clean unanswered question -> auto-captured in c_delivery gaps
    const cleanQ = "What is our xyzzy-quantum-991 rollback protocol?";
    const cleanAsk = await as("consultant", "/v1/ask", {
      email: CONS,
      body: { q: cleanQ, scope: "c_delivery" },
    });
    expect(cleanAsk.status).toBe(200);
    await cleanAsk.text();

    const gapsList = await json<Loose>(
      await as("consultant", "/v1/brains/c_delivery/gaps", { email: CONS }),
    );
    const questions = gapsList.gaps.map((g: Loose) => g.question as string);
    expect(questions).toContain(cleanQ);
    expect(questions.some((q: string) => q.includes("jean.dupont@example.com"))).toBe(false);

    // Manual gap creation with PII is rejected (422)
    const badManual = await as("consultant", "/v1/brains/c_delivery/gaps", {
      email: CONS,
      body: { question: "Contact salary details for alice@corp.example" },
    });
    expect(badManual.status).toBe(422);

    // Start a draft page directly from the captured gap -> lands in review
    const capturedGap = gapsList.gaps.find((g: Loose) => g.question === cleanQ);
    const startRes = await as(
      "consultant",
      `/v1/brains/c_delivery/gaps/${capturedGap.id}/start-page`,
      {
        email: CONS,
        body: { title: "Tier-0 Rollback Procedure" },
      },
    );
    expect(startRes.status).toBe(201);
    const started = await json<Loose>(startRes);
    expect(started.status).toBe("candidate");

    // Add a second gap and dismiss it as manager (head_bid on c_bid)
    const add2 = await json<Loose>(
      await as("head_bid", "/v1/brains/c_bid/gaps", {
        email: BID,
        body: { question: "Do we offer sovereign cloud hosting in Zurich?" },
      }),
    );
    const dismissRes = await as("head_bid", `/v1/brains/c_bid/gaps/${add2.gap.id}/dismiss`, {
      email: BID,
      method: "POST",
    });
    expect(dismissRes.status).toBe(200);
  });

  it("lists archived pages in Trash and restores them cleanly", async () => {
    await plantPage(
      "c_bid",
      {
        id: "archived-playbook",
        type: "topic",
        title: "Archived Playbook",
        markdown: "# Archived Playbook\n\nRestorable enterprise knowledge.\n",
      },
      "TEAM_RESTRICTED",
    );
    // Archive the page via the real wikiPropose archive lifecycle on Workspace DO
    const stub = wsOf(ALPHA, "c_bid");
    await stub.wikiPropose(
      {
        kind: "wiki_ingest",
        title: "Archive playbook",
        rationale: "Superseded by newer playbook",
        origin: "seed",
        pages: [],
        facts: [],
        invalidate: [],
        confirm: [],
        archive: ["archived-playbook"],
        reingest: [],
        sources: [],
        findingKey: null,
      },
      "u_archiver",
      Date.now(),
      { plane: "TEAM_RESTRICTED", seed: true },
    );

    const trashRes = await json<Loose>(
      await as("head_bid", "/v1/brains/c_bid/trash", { email: BID }),
    );
    expect(trashRes.items.some((p: Loose) => p.id === "archived-playbook")).toBe(true);

    const restoreRes = await as(
      "head_bid",
      "/v1/brains/c_bid/pages/archived-playbook/restore-archived",
      {
        email: BID,
        method: "POST",
      },
    );
    expect(restoreRes.status).toBe(200);
    const restored = await stub.wikiPage("archived-playbook");
    expect(restored?.status).toBe("published");
  });
});

describe("Brain Governance Rules Engine & Operate Console", () => {
  it("rejects hard-floor weakening (422), simulates rules, enforces a block rule on push, and reports Operate health", async () => {
    // Attempting to weaken the Global two-person release floor -> 422
    const weakGlobal = await as("platform_admin", "/v1/admin/rules", {
      email: ADMIN,
      body: {
        name: "Bypass Global Release",
        when: { actorType: "any", actions: ["promote_to_global"], brainTypes: ["global"] },
        effect: "allow_notify",
        status: "enforced",
      },
    });
    expect(weakGlobal.status).toBe(422);

    // Attempting to bypass human review for agent writes in shared brains -> 422
    const weakAgent = await as("platform_admin", "/v1/admin/rules", {
      email: ADMIN,
      body: {
        name: "Auto-publish Agent Writes",
        when: { actorType: "agent", actions: ["propose_page"], brainTypes: ["team"] },
        effect: "allow_notify",
        status: "enforced",
      },
    });
    expect(weakAgent.status).toBe(422);

    // Create a valid tighten-only rule blocking propose_page on a_acme
    const ruleRes = await as("platform_admin", "/v1/admin/rules", {
      email: ADMIN,
      body: {
        name: "Freeze Acme Account Proposals",
        when: { actorType: "any", actions: ["propose_page"], brainIds: ["a_acme"] },
        effect: "block",
        status: "enforced",
        message: "Acme account is temporarily frozen during legal audit.",
      },
    });
    expect(ruleRes.status).toBe(201);
    const ruleId = (await json<Loose>(ruleRes)).rule.id as string;

    // Simulate rule against caller-supplied scenarios
    const simRes = await as("platform_admin", `/v1/admin/rules/${ruleId}/simulate`, {
      email: ADMIN,
      body: {
        scenarios: [
          { actorType: "human", action: "propose_page", brainId: "a_acme", brainType: "account" },
          { actorType: "human", action: "propose_page", brainId: "c_bid", brainType: "team" },
        ],
      },
    });
    expect(simRes.status).toBe(200);
    const sim = await json<Loose>(simRes);
    expect(sim.evaluated).toBeGreaterThanOrEqual(2);
    expect(sim.matched).toBeGreaterThanOrEqual(1);
    expect(sim.wouldBlock).toBeGreaterThanOrEqual(1);

    // Live enforcement: pushing a page to a_acme is now blocked (403) with the rule reason
    const pushBlocked = await as("head_bid", "/v1/brains/a_acme/push/page", {
      email: BID,
      body: { title: "Blocked Update", markdown: "# Blocked\n\nDuring freeze." },
    });
    expect(pushBlocked.status).toBe(403);
    const pbBody = await json<Loose>(pushBlocked);
    expect(pbBody.reason).toContain("legal audit");

    // Clean up rule so other tests are unaffected
    await as("platform_admin", `/v1/admin/rules/${ruleId}`, {
      email: ADMIN,
      method: "DELETE",
    });

    // Operate & Health console returns readiness, AI engine status, switches, and MCP telemetry
    const opRes = await as("platform_admin", "/v1/admin/operate", { email: ADMIN });
    expect(opRes.status).toBe(200);
    const op = await json<Loose>(opRes);
    expect(op.readiness.ok).toBe(true);
    expect(op.switches).toHaveProperty("mcp_external");
    expect(op.mcpExternal).toHaveProperty("total");
    expect(op.mcpInbound).toHaveProperty("active");
  });
});

describe("Interactive Brain Knowledge Graph API", () => {
  it("builds a source-ACL-filtered graph with wikilink edges and returns 404 on unauthorized NDA brains", async () => {
    await plantPage(
      "c_bid",
      {
        id: "graph-hub",
        type: "topic",
        title: "Graph Hub Page",
        markdown: "# Graph Hub\n\nLinks directly to [[graph-spoke]] for delivery context.\n",
      },
      "TEAM_RESTRICTED",
    );
    await plantPage(
      "c_bid",
      {
        id: "graph-spoke",
        type: "topic",
        title: "Graph Spoke Page",
        markdown: "# Graph Spoke\n\nDetailed bid annex.\n",
      },
      "TEAM_RESTRICTED",
    );

    const res = await as("head_bid", "/v1/brains/c_bid/graph", { email: BID });
    expect(res.status).toBe(200);
    const g = await json<Loose>(res);
    expect(g.brainId).toBe("c_bid");
    expect(g.nodes.some((n: Loose) => n.id === "graph-hub")).toBe(true);
    expect(g.nodes.some((n: Loose) => n.id === "graph-spoke")).toBe(true);
    expect(
      g.edges.some(
        (e: Loose) => e.from === "graph-hub" && e.to === "graph-spoke" && e.kind === "wikilink",
      ),
    ).toBe(true);
    expect(Array.isArray(g.collections)).toBe(true);
    expect(typeof g.totalNodes).toBe("number");
    expect(typeof g.truncated).toBe("boolean");

    // Unauthorized NDA brain -> 404 (fail-closed)
    const blocked = await as("consultant", "/v1/brains/a_calypso/graph", { email: CONS });
    expect(blocked.status).toBe(404);
  });
});
