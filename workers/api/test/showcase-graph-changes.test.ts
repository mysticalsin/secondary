// End-to-end & Red-Team Security verification for:
// 1. Department Brains & 433-Use-Case Showcase (GET /v1/brains/showcase)
// 2. Hindsight-Grade Federated Knowledge Graph (GET /v1/graph + bi-temporal asOf + cross-brain bridges)
// 3. Cross-Brain Visual Markdown Changes (GET /v1/brains/changes) & SSRF-Safe Repo .md Tracker (GET /v1/brains/repo-changes)
// 4. Expanded 14-department synthetic seed (WIKI_SEED_VERSION = 3) & multi-revision .md histories

import { beforeAll, describe, expect, it } from "vitest";
import { WIKI_SEED_VERSION } from "../src/wiki/seed-content.ts";
import { as, call, json, type Loose, SEED_TOKEN } from "./helpers.ts";

const ON = { WIKI_SEED: "on" };

describe("Department Showcase, Hindsight Knowledge Graph & Visual Markdown Changes", () => {
  let seedWiki: Loose;

  beforeAll(async () => {
    const res = await call("/v1/admin/seed", {
      email: "seeder@example.invalid",
      body: {},
      headers: { "X-Seed-Token": SEED_TOKEN },
      env: ON,
    });
    expect(res.status).toBe(200);
    seedWiki = (await json<Loose>(res)).wiki;
  }, 300_000);

  it("seeds all 14 department/circle/account brains, cross-brain memories, and multi-revision MD diffs", () => {
    expect(seedWiki.status).toBe("seeded");
    expect(seedWiki.version).toBe(WIKI_SEED_VERSION);
    expect(seedWiki.memories).toBeGreaterThanOrEqual(45);
    expect(seedWiki.gaps).toBeGreaterThanOrEqual(12);
    expect(seedWiki.proposals).toBeGreaterThanOrEqual(2);
    expect(seedWiki.revisions).toBeGreaterThanOrEqual(7);
  });

  it("serves Department Showcase with all 12 departments, 433 use cases, security posture, and zero NDA leakage", async () => {
    const res = await as("ceo", "/v1/brains/showcase", { env: ON });
    expect(res.status).toBe(200);
    expect(res.headers.get("server-timing") ?? "").toContain("showcase;dur=");
    const data = await json<Loose>(res);

    expect(data.summary.departments).toBe(12);
    expect(data.summary.businessLines).toBe(5);
    expect(data.summary.corporateFunctions).toBe(7);
    expect(data.summary.totalUseCases).toBe(433);
    expect(data.summary.totalMemories).toBeGreaterThanOrEqual(40);
    expect(data.summary.totalEntities).toBeGreaterThanOrEqual(15);
    expect(data.summary.totalConflicts).toBeGreaterThanOrEqual(3);
    expect(data.summary.recentMdChanges).toBeGreaterThanOrEqual(6);
    expect(data.securityPosture.euSovereign).toBe(true);
    expect(data.securityPosture.ndaIsolation).toBe("zero_trace");

    // Zero-trace NDA isolation: a_calypso must NEVER appear anywhere in showcase output
    expect(JSON.stringify(data)).not.toContain("a_calypso");
    expect(JSON.stringify(data)).not.toContain("Calypso");

    // Governance detail drill-down works for all 12 governances
    const govRes = await as("ceo", "/v1/governances/g_lbc", { env: ON });
    expect(govRes.status).toBe(200);
    const gov = await json<Loose>(govRes);
    expect(gov.useCases.length).toBe(92);

    // Consultant RBAC: only sees admitted circles, never unauthorized accounts like a_acme or NDA a_calypso
    const consRes = await as("consultant", "/v1/brains/showcase", { env: ON });
    expect(consRes.status).toBe(200);
    const cons = await json<Loose>(consRes);
    expect((cons.accounts as { id: string }[]).map((a) => a.id)).not.toContain("a_acme");
    expect(JSON.stringify(cons)).not.toContain("Calypso");
  });

  it("serves Hindsight Federated Knowledge Graph with directives, conflicts, causal chains, cross-brain bridges, time travel, and NDA 404", async () => {
    const res = await as(
      "ceo",
      "/v1/graph?scope=all&includeWiki=1&includeMemory=1&includeConflicts=1",
      {
        env: ON,
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("server-timing") ?? "").toContain("federated_graph;dur=");
    const g = await json<Loose>(res);

    expect(g.brainsScanned).toBeGreaterThanOrEqual(10);
    expect(g.stats.nodes).toBeGreaterThanOrEqual(30);
    expect(g.stats.edges).toBeGreaterThanOrEqual(20);
    expect(g.stats.byKind.directive).toBeGreaterThanOrEqual(4);
    expect(g.stats.byKind.entity).toBeGreaterThanOrEqual(5);
    expect(g.stats.causalLinks).toBeGreaterThanOrEqual(3);
    expect(g.stats.conflicts).toBeGreaterThanOrEqual(2);
    expect(g.stats.crossBrainBridges).toBeGreaterThanOrEqual(1);

    // Zero-trace NDA isolation across entire federated graph
    expect(JSON.stringify(g)).not.toContain("a_calypso");
    expect(JSON.stringify(g)).not.toContain("Calypso");

    // Explicit NDA scope -> fail-closed 404
    const ndaGraph = await as("ceo", "/v1/graph?scope=a_calypso", { env: ON });
    expect(ndaGraph.status).toBe(404);

    // Department scope works (d_amaris includes c_bid, c_sales, c_delivery, c_eng)
    const deptRes = await as("ceo", "/v1/graph?scope=d_amaris", { env: ON });
    expect(deptRes.status).toBe(200);
    const dg = await json<Loose>(deptRes);
    expect(dg.brainsScanned).toBeGreaterThanOrEqual(4);
    expect(dg.stats.conflicts).toBeGreaterThanOrEqual(2);

    // Bi-temporal Time Travel: 60 days ago has fewer memories than Today
    const pastIso = new Date(Date.now() - 60 * 86_400_000).toISOString();
    const pastRes = await as(
      "ceo",
      `/v1/graph?scope=c_bid&asOf=${encodeURIComponent(pastIso)}&includeWiki=0`,
      { env: ON },
    );
    expect(pastRes.status).toBe(200);
    const pastG = await json<Loose>(pastRes);
    const nowBidRes = await as("ceo", "/v1/graph?scope=c_bid&includeWiki=0", { env: ON });
    const nowBid = await json<Loose>(nowBidRes);
    expect(pastG.stats.nodes).toBeLessThan(nowBid.stats.nodes);
  });

  it("serves visual Markdown diffs with dates, enforces NDA 404, blocks SSRF on repo-changes, and enforces PAT boundaries", async () => {
    const chRes = await as("ceo", "/v1/brains/changes?days=90&limit=40", { env: ON });
    expect(chRes.status).toBe(200);
    const ch = await json<Loose>(chRes);
    expect(ch.updatedCount).toBeGreaterThanOrEqual(6);
    const updated = (ch.items as Loose[]).filter((x) => x.change === "updated");
    expect(updated.length).toBeGreaterThanOrEqual(6);
    for (const item of updated.slice(0, 5)) {
      expect(item.revision).toBeGreaterThanOrEqual(2);
      expect(item.added).toBeGreaterThan(0);
      expect(Date.parse(item.at as string)).toBeGreaterThan(0);
      expect(Array.isArray(item.diff)).toBe(true);
    }

    // Zero NDA leakage on /v1/brains/changes
    expect(JSON.stringify(ch)).not.toContain("a_calypso");
    const ndaCh = await as("ceo", "/v1/brains/changes?brain=a_calypso", { env: ON });
    expect(ndaCh.status).toBe(404);

    // SSRF & traversal attempts on /v1/brains/repo-changes -> strict 400
    for (const badRepo of [
      "http://169.254.169.254/latest/meta-data",
      "../../etc/passwd",
      "owner/repo?evil=1",
      "onlyonepart",
    ]) {
      const r = await as("ceo", `/v1/brains/repo-changes?repo=${encodeURIComponent(badRepo)}`, {
        env: ON,
      });
      expect(r.status, badRepo).toBe(400);
    }
    const badBranch = await as(
      "ceo",
      "/v1/brains/repo-changes?repo=mysticalsin/secondary&branch=a..b",
      {
        env: ON,
      },
    );
    expect(badBranch.status).toBe(400);

    // Scoped PAT boundary: secondary.read PAT CAN call /v1/brains/showcase, /v1/graph, /v1/brains/changes,
    // but MUST be refused (403) on /v1/brains/repo-changes (interactive browser only)!
    const patRes = await as("ceo", "/v1/me/tokens", {
      method: "POST",
      body: { label: "Showcase Graph CLI", scopes: ["secondary.read"], expiresInDays: 7 },
      env: ON,
    });
    expect(patRes.status).toBe(201);
    const pat = (await json<Loose>(patRes)).token as string;
    const patHeaders = { Authorization: `Bearer ${pat}` };

    expect(
      (await call("/v1/brains/showcase", { token: null, headers: patHeaders, env: ON })).status,
    ).toBe(200);
    expect(
      (await call("/v1/graph?scope=core", { token: null, headers: patHeaders, env: ON })).status,
    ).toBe(200);
    expect(
      (await call("/v1/brains/changes?brain=core", { token: null, headers: patHeaders, env: ON }))
        .status,
    ).toBe(200);
    expect(
      (
        await call("/v1/brains/repo-changes?repo=mysticalsin/secondary", {
          token: null,
          headers: patHeaders,
          env: ON,
        })
      ).status,
    ).toBe(403);
  });
});
