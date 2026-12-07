// Comprehensive tests for the Hybrid Hindsight-Grade Enterprise Brain Memory Engine:
// 1. Pure algorithms (Memory Defense + Luhn, pg_trgm entity resolution + number guard,
//    temporal window extraction, TEMPR RRF + Interleave fusion + rank-space boosts)
// 2. End-to-end DO memory lifecycle (retain, 4-way TEMPR recall, bi-temporal asOf supersession,
//    consolidation with proof counts & history, standing mental models, directives, reflect, Ask)
// 3. Zero-trust RBAC, NDA/no-AI external Hindsight bridge walls, credential exfiltration guard,
//    and live external `hindsightai/hindsight` REST bridge federation + PAT scope boundaries.

import { beforeAll, describe, expect, it } from "vitest";
import {
  extractTemporalWindow,
  interleaveFusion,
  reciprocalRankFusion,
  screenMemoryDefense,
  temporalProximityScore,
  tokensCompatible,
  trigramSimilarity,
} from "../src/memory/engine.ts";
import { as, call, json, type Loose, seed } from "./helpers.ts";

const BID = "head_bid@mantu.test";
const CEO = "ceo@mantu.test";
const ADMIN = "platform_admin@mantu.test";

describe("1. Pure Hindsight + Bi-Temporal + Memory Defense Algorithms", () => {
  it("Memory Defense redacts secrets and Luhn-valid cards while leaving benign numbers intact", () => {
    const fakeGhToken = `${"ghp"}_1234567890abcdefghijklmnopqrstuvwxyz1234`;
    const raw = [
      `Config leaked ${fakeGhToken}`,
      "and token sec_pat_tenant_mantu_synthetic.0123456789abcdef0123456789abcdef0123456789abcdef",
      "and card 4532-0151-1283-0366",
      "but ticket ID 4532-0151-1283-0367 is not a valid card.",
    ].join(" ");
    const res = screenMemoryDefense(raw);
    expect(res.clean).toBe(false);
    expect(res.matchedTypes).toContain("github_token");
    expect(res.matchedTypes).toContain("secondary_pat");
    expect(res.matchedTypes).toContain("credit_card");
    expect(res.redactedText).toContain("[REDACTED:github_token]");
    expect(res.redactedText).toContain("[REDACTED:secondary_pat]");
    expect(res.redactedText).toContain("[REDACTED:credit_card]");
    expect(res.redactedText).not.toContain(fakeGhToken.slice(0, 8));
    // Luhn-invalid ticket ID must remain untouched
    expect(res.redactedText).toContain("4532-0151-1283-0367");
  });

  it("Entity resolution merges variants while rejecting conflicting numbers and lookalike people", () => {
    expect(tokensCompatible("Acme Corp", "Acme Corporation")).toBe(true);
    expect(trigramSimilarity("Acme Corp", "Acme Corporation")).toBeGreaterThanOrEqual(0.5);
    expect(tokensCompatible("Q3 earnings", "Q3 2026 earnings")).toBe(true);
    // Hindsight number & multi-word guards
    expect(tokensCompatible("Room 101", "Room 102")).toBe(false);
    expect(tokensCompatible("UA123", "UA124")).toBe(false);
    expect(tokensCompatible("John Smith", "Jane Smith")).toBe(false);
  });

  it("Extracts natural-language temporal windows and computes interval proximity", () => {
    const ref = Date.parse("2026-06-15T12:00:00Z");
    const q1 = extractTemporalWindow("What happened in Q1 2026?", ref);
    expect(q1).not.toBeNull();
    if (!q1) return;
    expect(q1.start.startsWith("2026-01-01")).toBe(true);
    expect(q1.end.startsWith("2026-03-31")).toBe(true);
    expect(temporalProximityScore("2026-02-15T10:00:00Z", null, q1)).toBeGreaterThan(0.7);
    expect(temporalProximityScore("2025-01-01T10:00:00Z", null, q1)).toBe(0);

    const lastWeek = extractTemporalWindow("Show decisions from last 7 days", ref);
    expect(lastWeek?.label).toBe("last 7 days");
  });

  it("Fuses multi-arm results via RRF + rank-space boosts and Interleave Fusion", () => {
    const semantic = [
      { id: "m_sem_1", arm: "semantic" as const, score: 0.95 },
      { id: "m_shared", arm: "semantic" as const, score: 0.7 },
    ];
    const bm25 = [
      { id: "m_shared", arm: "bm25" as const, score: 4.5 },
      { id: "m_bm25_2", arm: "bm25" as const, score: 2.1 },
    ];
    const graph = [
      { id: "m_graph_1", arm: "graph" as const, score: 2.0 },
      { id: "m_shared", arm: "graph" as const, score: 1.5 },
    ];

    const rrf = reciprocalRankFusion([semantic, bm25, graph], { boosts: { graph: "high" } });
    expect(rrf[0]?.id).toBe("m_shared"); // appears in all 3 arms!
    expect(rrf.find((x) => x.id === "m_graph_1")?.boostedScore).toBeGreaterThan(
      rrf.find((x) => x.id === "m_graph_1")?.rrfScore ?? 0,
    );

    // Interleave Fusion guarantees semantic #1 is always placed first (dedup safety)
    const inter = interleaveFusion([semantic, bm25, graph]);
    expect(inter[0]?.id).toBe("m_sem_1");
    expect(inter[1]?.id).toBe("m_shared");
    expect(inter[2]?.id).toBe("m_graph_1");
  });
});

describe("2. End-to-End Hybrid Brain Memory, Bi-Temporal asOf, Consolidation, Ask & Hindsight Bridge", () => {
  beforeAll(async () => {
    await seed();
  });

  it("retains with Memory Defense & entity resolution, runs 4-way TEMPR + bi-temporal asOf recall, consolidates observations & mental models, reflects, and answers Ask", async () => {
    // 1. Add a brain directive on c_bid
    const dirRes = await as("head_bid", "/v1/brains/c_bid/memory/directives", {
      email: BID,
      body: {
        title: "Bid accuracy rule",
        text: "Always highlight pricing approval deadlines and client SLA impact.",
      },
    });
    expect(dirRes.status).toBe(201);

    // 2. Retain an initial Q1 2026 world fact WITH a leaked GitHub token (Memory Defense MUST redact it!)
    const fakeGhToken2 = `${"ghp"}_9876543210abcdefghijklmnopqrstuvwxyz1234`;
    const r1 = await as("head_bid", "/v1/brains/c_bid/memory/retain", {
      email: BID,
      body: {
        type: "world",
        content: `Project Helios pricing cap is EUR 450k for Q1 2026 using key ${fakeGhToken2}.`,
        context: "Q1 steering committee",
        occurredStart: "2026-02-10T09:00:00Z",
        validAt: "2026-02-10T09:00:00Z",
      },
    });
    expect(r1.status).toBe(201);
    const d1 = await json<Loose>(r1);
    expect(d1.defense.redactedTypes).toContain("github_token");
    expect(d1.unit.text).toContain("[REDACTED:github_token]");
    expect(d1.unit.text).not.toContain(fakeGhToken2.slice(0, 8));
    const firstUnitId = d1.unit.id as string;

    // 3. Retain a causal Q2 experience superseding the pricing cap + linking via caused_by
    const r2 = await as("head_bid", "/v1/brains/c_bid/memory/retain", {
      email: BID,
      body: {
        type: "experience",
        content:
          "Project Helios pricing cap increased to EUR 520k because of expanded cloud migration scope.",
        context: "Q2 scope revision",
        occurredStart: "2026-05-12T14:00:00Z",
        validAt: "2026-05-12T14:00:00Z",
        causedByUnitId: firstUnitId,
        causalRelation: "caused_by",
        supersedesUnitId: firstUnitId,
      },
    });
    expect(r2.status).toBe(201);
    const d2 = await json<Loose>(r2);
    expect(d2.linksCreated).toBeGreaterThan(0);

    // 4. Current 4-way TEMPR recall returns the NEW EUR 520k memory + causal link + multiple arms
    const recNow = await json<Loose>(
      await as("head_bid", "/v1/brains/c_bid/memory/recall", {
        email: BID,
        body: { query: "Project Helios pricing cap scope" },
      }),
    );
    expect(recNow.results.length).toBeGreaterThan(0);
    expect(recNow.results[0].unit.text).toContain("EUR 520k");
    expect(recNow.armCounts.semantic).toBeGreaterThan(0);
    expect(recNow.armCounts.bm25).toBeGreaterThan(0);
    expect(recNow.results[0].causalLinks.length).toBeGreaterThan(0);

    // 5. Bi-temporal point-in-time `asOf` query returns the historical Q1 EUR 450k truth!
    const recPast = await json<Loose>(
      await as("head_bid", "/v1/brains/c_bid/memory/recall", {
        email: BID,
        body: { query: "Project Helios pricing cap", asOf: "2026-03-01T00:00:00Z" },
      }),
    );
    expect(recPast.results.some((x: Loose) => String(x.unit.text).includes("EUR 450k"))).toBe(true);
    expect(recPast.results.some((x: Loose) => String(x.unit.text).includes("EUR 520k"))).toBe(
      false,
    );

    // 6. Create a standing Mental Model & run Consolidation -> hydrates observations + mental model
    const mmRes = await as("head_bid", "/v1/brains/c_bid/memory/mental-models", {
      email: BID,
      body: {
        name: "Helios Commercial Status",
        question: "What is the current Project Helios pricing cap and scope?",
      },
    });
    expect(mmRes.status).toBe(201);
    const mmData = await json<Loose>(mmRes);
    expect(mmData.mentalModel.text).toContain("EUR 520k");

    const consRes = await json<Loose>(
      await as("head_bid", "/v1/brains/c_bid/memory/consolidate", {
        email: BID,
        body: {},
      }),
    );
    expect(consRes.observationsCreated + consRes.observationsRefined).toBeGreaterThan(0);
    expect(consRes.mentalModelsRefreshed).toBeGreaterThanOrEqual(1);

    // 7. Disposition-aware Reflect pulls Directives + Mental Models + Observations + Recall
    const refRes = await json<Loose>(
      await as("head_bid", "/v1/brains/c_bid/memory/reflect", {
        email: BID,
        body: {
          query: "What should I know about Project Helios pricing?",
          disposition: { skepticism: 4, literalism: 5, empathy: 3 },
        },
      }),
    );
    expect(refRes.answer).toContain("EUR 520k");
    expect(refRes.answer).toContain("Standing Mental Models");
    expect(refRes.answer).toContain("Active brain directives applied");
    expect(refRes.basedOn.directives.length).toBeGreaterThan(0);

    // 8. POST /v1/ask automatically uses TEMPR brain memory even when no wiki page exists on Helios!
    const askRes = await as("head_bid", "/v1/ask", {
      email: BID,
      body: { q: "What is the Project Helios pricing cap?", scope: "c_bid" },
    });
    expect(askRes.status).toBe(200);
    const sse = await askRes.text();
    expect(sse).toContain("event: memory_citation");
    expect(sse).toContain("EUR 520k");
    expect(sse).toContain('"unknown":false');
  });

  it("enforces NDA/no-AI walls, credential exfiltration protection, PAT scope bounds, and live external hindsightai/hindsight federation", async () => {
    // 1. Unauthorized callers (including Platform Admin without named NDA grant) get 404 on NDA a_calypso!
    const ndaUnauth = await as("head_bid", "/v1/brains/a_calypso/memory", { email: BID });
    expect(ndaUnauth.status).toBe(404);
    const adminNdaDenied = await as("platform_admin", "/v1/brains/a_calypso/memory/config", {
      email: ADMIN,
      method: "PUT",
      body: { hindsightUrl: "https://hindsight.example.com", hindsightBankId: "calypso_bank" },
    });
    expect(adminNdaDenied.status).toBe(404);

    // 2. On a no-AI client account (a_alpen: AI use with client = "not allowed"), external Hindsight is forbidden!
    const alpenMem = await json<Loose>(
      await as("ceo", "/v1/brains/a_alpen/memory", { email: "ceo@mantu.test" }),
    );
    expect(alpenMem.config.hindsight.allowed).toBe(false);
    expect(String(alpenMem.config.hindsight.blockedReason)).toContain("Client contract");

    // 3. When mcp_external kill switch is paused, configuring external Hindsight returns 403 external_memory_forbidden!
    await as("platform_admin", "/v1/admin/switches", {
      email: ADMIN,
      body: { switch: "mcp_external", enabled: false },
    });
    const switchBlocked = await as("head_bid", "/v1/brains/c_bid/memory/config", {
      email: BID,
      method: "PUT",
      body: { hindsightUrl: "https://hindsight.example.com", hindsightBankId: "mantu_c_bid" },
    });
    expect(switchBlocked.status).toBe(403);
    expect((await json<Loose>(switchBlocked)).error).toBe("external_memory_forbidden");
    await as("platform_admin", "/v1/admin/switches", {
      email: ADMIN,
      body: { switch: "mcp_external", enabled: true },
    });

    // 4. Connect an external `hindsightai/hindsight` server to non-NDA c_bid with stubbed Hindsight REST server
    const calls: string[] = [];
    const mockFetch = (async (input: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${input}`);
      if (input.endsWith("/health")) {
        return new Response(JSON.stringify({ status: "healthy" }), { status: 200 });
      }
      if (input.endsWith("/memories")) {
        return new Response(JSON.stringify({ success: true, items_count: 1 }), { status: 200 });
      }
      if (input.endsWith("/memories/recall")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: "hs_ext_1",
                text: "Hindsight graph insight: Solaris bid requires ISO 27001 annex by July.",
                type: "observation",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (input.endsWith("/reflect")) {
        return new Response(
          JSON.stringify({
            text: "Hindsight synthesized: prioritize ISO 27001 annex before Solaris submission.",
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const cfgOk = await as("head_bid", "/v1/brains/c_bid/memory/config", {
      email: BID,
      method: "PUT",
      fetch: mockFetch,
      body: {
        hindsightUrl: "https://hindsight.example.com",
        hindsightBankId: "mantu_c_bid",
        apiKey: "hs_secret_api_key_9999",
        testConnection: true,
      },
    });
    expect(cfgOk.status).toBe(200);
    const cfgBody = await json<Loose>(cfgOk);
    expect(cfgBody.config.hindsight.connected).toBe(true);
    expect(cfgBody.config.hindsight.secretHint).toBe("••••9999");
    expect(JSON.stringify(cfgBody)).not.toContain("hs_secret_api_key_9999");
    expect(cfgBody.health.ok).toBe(true);

    // Credential exfiltration guard: changing hindsightUrl without fresh apiKey is refused (400)
    const exfilAttempt = await as("head_bid", "/v1/brains/c_bid/memory/config", {
      email: BID,
      method: "PUT",
      fetch: mockFetch,
      body: { hindsightUrl: "https://evil.example.com" },
    });
    expect(exfilAttempt.status).toBe(400);
    expect((await json<Loose>(exfilAttempt)).error).toBe("credentials_required_on_url_change");

    // Retain mirrors scrubbed content to external Hindsight bank
    const extRetain = await json<Loose>(
      await as("head_bid", "/v1/brains/c_bid/memory/retain", {
        email: BID,
        fetch: mockFetch,
        body: { content: "Solaris bid submission planned for July 2026." },
      }),
    );
    expect(extRetain.externalHindsight.mirrored).toBe(true);

    // Recall & Reflect federate seamlessly with the connected Hindsight bank
    const extRecall = await json<Loose>(
      await as("head_bid", "/v1/brains/c_bid/memory/recall", {
        email: BID,
        fetch: mockFetch,
        body: { query: "Solaris bid ISO 27001" },
      }),
    );
    expect(extRecall.externalHindsight.used).toBe(true);
    expect(extRecall.externalHindsight.results[0].text).toContain("ISO 27001 annex");

    const extReflect = await json<Loose>(
      await as("head_bid", "/v1/brains/c_bid/memory/reflect", {
        email: BID,
        fetch: mockFetch,
        body: { query: "Solaris bid readiness" },
      }),
    );
    expect(extReflect.answer).toContain("Hindsight Deep Reflection");
    expect(extReflect.answer).toContain("prioritize ISO 27001 annex");
    expect(calls.some((x) => x.includes("/v1/default/banks/mantu_c_bid/memories/recall"))).toBe(
      true,
    );

    // 5. PAT Scope Enforcement: read-only PAT can recall/reflect, blocked on retain & config!
    const readTokRes = await json<Loose>(
      await as("head_bid", "/v1/me/tokens", {
        email: BID,
        body: { label: "Memory reader", scopes: ["secondary.read"], expiresInDays: 7 },
      }),
    );
    const readPat = readTokRes.token as string;
    const patRecall = await call("/v1/brains/c_bid/memory/recall", {
      token: null,
      method: "POST",
      fetch: mockFetch,
      headers: { Authorization: `Bearer ${readPat}` },
      body: { query: "Solaris bid" },
    });
    expect(patRecall.status).toBe(200);

    const patRetainDenied = await call("/v1/brains/c_bid/memory/retain", {
      token: null,
      method: "POST",
      headers: { Authorization: `Bearer ${readPat}` },
      body: { content: "Should fail under read-only token" },
    });
    expect(patRetainDenied.status).toBe(403);

    // Even a contribute+mcp PAT CANNOT mutate memory/config (interactive-session-only!)
    const writeTokRes = await json<Loose>(
      await as("head_bid", "/v1/me/tokens", {
        email: BID,
        body: {
          label: "Memory writer",
          scopes: ["secondary.read", "secondary.contribute", "secondary.mcp"],
          expiresInDays: 7,
        },
      }),
    );
    const patCfgDenied = await call("/v1/brains/c_bid/memory/config", {
      token: null,
      method: "PUT",
      headers: { Authorization: `Bearer ${writeTokRes.token as string}` },
      body: { defenseMode: "block" },
    });
    expect(patCfgDenied.status).toBe(403);

    // Disconnect bridge cleanly
    const disconnect = await as("head_bid", "/v1/brains/c_bid/memory/config", {
      email: BID,
      method: "PUT",
      body: { hindsightUrl: null },
    });
    expect(disconnect.status).toBe(200);
  });

  it("supports contradiction auto-supersede, 3-hop causal tracing, bi-temporal archive/restore undo, auto-learning on publish, and MemoryPulse GenUI", async () => {
    // 1. Entity merge: "Acme Corp" and "Acme Corporation" merge into 1 canonical entity
    const e1 = await json<Loose>(
      await as("head_bid", "/v1/brains/me/memory/retain", {
        email: BID,
        body: {
          content: "Acme Corp delivery status is on track with budget 200k EUR.",
          entities: [{ name: "Acme Corp", type: "org" }],
        },
      }),
    );
    expect(e1.unit.id).toMatch(/^mem_/);

    // 2. Contradiction detection + autoSupersede
    const e2 = await json<Loose>(
      await as("head_bid", "/v1/brains/me/memory/retain", {
        email: BID,
        body: {
          content:
            "Acme Corporation delivery status is now delayed with budget updated to 350k EUR.",
          entities: [{ name: "Acme Corporation", type: "org" }],
          autoSupersede: true,
        },
      }),
    );
    expect(e2.entities).toContain("Acme Corp");
    expect(e2.conflicts.length).toBeGreaterThanOrEqual(1);
    expect(e2.supersededIds).toContain(e1.unit.id);

    // 3. Multi-hop causal chain tracing (root -> caused_by -> hop 2)
    const c1 = await json<Loose>(
      await as("head_bid", "/v1/brains/me/memory/retain", {
        email: BID,
        body: { content: "Legacy SAP connector credentials expired in staging." },
      }),
    );
    const c2 = await json<Loose>(
      await as("head_bid", "/v1/brains/me/memory/retain", {
        email: BID,
        body: {
          content: "Nightly billing sync failed because of expired credentials.",
          causedByUnitId: c1.unit.id,
          causalRelation: "caused_by",
        },
      }),
    );
    const c3 = await json<Loose>(
      await as("head_bid", "/v1/brains/me/memory/retain", {
        email: BID,
        body: {
          content: "Finance Q2 invoice sign-off was delayed by two days.",
          causedByUnitId: c2.unit.id,
          causalRelation: "caused_by",
        },
      }),
    );
    const chain = await json<Loose>(
      await as("head_bid", `/v1/brains/me/memory/causal/${c3.unit.id as string}?depth=3`, {
        email: BID,
      }),
    );
    expect(chain.root.id).toBe(c3.unit.id);
    expect(chain.upstream.map((n: Loose) => n.unit.id)).toEqual(
      expect.arrayContaining([c2.unit.id, c1.unit.id]),
    );
    expect(chain.upstream.some((n: Loose) => n.depth === 2)).toBe(true);

    // 4. Soft bi-temporal archive + Undo restore
    const archRes = await as("head_bid", `/v1/brains/me/memory/units/${c3.unit.id as string}`, {
      email: BID,
      method: "DELETE",
    });
    expect(archRes.status).toBe(200);
    expect((await json<Loose>(archRes)).unit.status).toBe("archived");

    const restRes = await as(
      "head_bid",
      `/v1/brains/me/memory/units/${c3.unit.id as string}/restore`,
      { email: BID, method: "POST", body: {} },
    );
    expect(restRes.status).toBe(200);
    expect((await json<Loose>(restRes)).unit.status).toBe("active");

    // 5. Auto-Memory Learning Loop on Personal Brain direct publish
    const accessRes = await as("head_bid", "/v1/brains/me/access", {
      email: BID,
      method: "PUT",
      body: { publication: "direct" },
    });
    expect(accessRes.status).toBe(200);
    const pubRes = await as("head_bid", "/v1/wiki/me/propose", {
      email: BID,
      body: {
        title: "Aurora Migration Architecture",
        markdown:
          "# Aurora Migration Architecture\n\n- Aurora migrated its core analytics warehouse from Redshift to Snowflake in Q2 2026.\n- Zero downtime cutover achieved under 45 minutes.\n",
      },
    });
    expect(pubRes.status).toBe(201);
    expect((await json<Loose>(pubRes)).status).toBe("published");
    const learnedRecall = await json<Loose>(
      await as("head_bid", "/v1/brains/me/memory/recall", {
        email: BID,
        body: { query: "Aurora Snowflake Redshift migration" },
      }),
    );
    expect(learnedRecall.results.length).toBeGreaterThanOrEqual(1);
    expect(learnedRecall.results[0].unit.tags).toContain("auto_learned");

    // 6. GenUI MemoryPulse endpoint resolves viewer-scoped memory pulse cleanly
    const pulse = await json<Loose>(
      await as("head_bid", "/v1/agent/data/memory-pulse?brain=me&limit=8", { email: BID }),
    );
    expect(pulse.totals.memories).toBeGreaterThanOrEqual(4);
    expect(pulse.items.length).toBeGreaterThanOrEqual(1);
  });

  it("supports federated cross-brain recall/reflect (NDA-isolated), timeline, conflict resolution, principal-scoped Idempotency-Key, unified graph memory overlay, and MemoryPulse on Home", async () => {
    // 1. Principal-scoped Idempotency-Key replay on POST /retain
    const idemKey = "idem_test_pricing_2026_001";
    const first = await as("head_bid", "/v1/brains/c_bid/memory/retain", {
      method: "POST",
      email: BID,
      headers: { "Idempotency-Key": idemKey },
      body: {
        content: "Helios RFP pricing floor is 180k EUR with 30 days onboarding.",
        type: "world",
        context: "helios-rfp",
        timestamp: "2026-07-01T09:00:00Z",
      },
    });
    expect(first.status).toBe(201);
    const firstBody = await json<Loose>(first);

    const replayed = await as("head_bid", "/v1/brains/c_bid/memory/retain", {
      method: "POST",
      email: BID,
      headers: { "Idempotency-Key": idemKey },
      body: {
        content: "Helios RFP pricing floor is 180k EUR with 30 days onboarding.",
        type: "world",
        context: "helios-rfp",
      },
    });
    expect(replayed.status).toBe(201);
    expect(replayed.headers.get("X-Idempotency-Replayed")).toBe("true");
    expect((await json<Loose>(replayed)).unit.id).toBe(firstBody.unit.id);

    // Different principal using the SAME Idempotency-Key MUST NOT see first user's cached response!
    const otherUser = await as("ceo", "/v1/brains/c_bid/memory/retain", {
      method: "POST",
      email: CEO,
      headers: { "Idempotency-Key": idemKey },
      body: {
        content: "Helios RFP pricing floor is 215k EUR with 15 days onboarding after review.",
        type: "world",
        context: "helios-rfp",
        timestamp: "2026-07-05T09:00:00Z",
      },
    });
    expect(otherUser.status).toBe(201);
    expect(otherUser.headers.get("X-Idempotency-Replayed")).toBeNull();
    const otherBody = await json<Loose>(otherUser);
    expect(otherBody.unit.id).not.toBe(firstBody.unit.id);

    // 2. Unresolved Conflicts Queue + 1-Click Resolution (supersedes older, preserves timeline)
    const confList = await json<Loose>(
      await as("head_bid", "/v1/brains/c_bid/memory/conflicts", { email: BID }),
    );
    expect(confList.conflicts.length).toBeGreaterThanOrEqual(1);
    const heliosPair = confList.conflicts.find(
      (p: Loose) => p.newer.id === otherBody.unit.id && p.older.id === firstBody.unit.id,
    );
    expect(heliosPair).toBeTruthy();

    const resolved = await as("head_bid", "/v1/brains/c_bid/memory/conflicts/resolve", {
      method: "POST",
      email: BID,
      body: { olderId: firstBody.unit.id, newerId: otherBody.unit.id },
    });
    expect(resolved.status).toBe(200);
    const resBody = await json<Loose>(resolved);
    expect(resBody.older.status).toBe("superseded");
    expect(resBody.older.supersededBy).toBe(otherBody.unit.id);

    // 3. Bi-Temporal Timeline exposes both active newer & superseded older units
    const tl = await json<Loose>(
      await as("head_bid", "/v1/brains/c_bid/memory/timeline?limit=40", { email: BID }),
    );
    expect(
      tl.items.some((u: Loose) => u.id === firstBody.unit.id && u.status === "superseded"),
    ).toBe(true);
    expect(tl.items.some((u: Loose) => u.id === otherBody.unit.id && u.status === "active")).toBe(
      true,
    );

    // 4. Cross-Brain Federated Recall & Reflect across admitted brains (strict NDA isolation!)
    await as("head_bid", "/v1/brains/me/memory/retain", {
      method: "POST",
      email: BID,
      body: {
        content: "Personal note: Helios CFO confirmed Q3 procurement sign-off date.",
        type: "experience",
      },
    });
    // Explicitly requesting NDA account a_calypso in federated recall returns 0 brains searched & 0 hits!
    const ndaFed = await json<Loose>(
      await as("head_bid", "/v1/memory/recall", {
        method: "POST",
        email: BID,
        body: { query: "Helios", brains: ["a_calypso"] },
      }),
    );
    expect(ndaFed.brainsSearched).toEqual([]);
    expect(ndaFed.total).toBe(0);

    const fedRecall = await as("head_bid", "/v1/memory/recall", {
      method: "POST",
      email: BID,
      body: { query: "Helios RFP pricing floor CFO", limit: 10 },
    });
    expect(fedRecall.status).toBe(200);
    expect(fedRecall.headers.get("Server-Timing")).toContain("federated_recall");
    const fedData = await json<Loose>(fedRecall);
    expect(fedData.brainsSearched.length).toBeGreaterThanOrEqual(2);
    expect(fedData.results.some((r: Loose) => r.brainId === "c_bid")).toBe(true);
    expect(fedData.results.some((r: Loose) => r.brainId === "me")).toBe(true);
    expect(fedData.brainsSearched.some((b: Loose) => b.id === "a_calypso")).toBe(false);

    const fedReflect = await json<Loose>(
      await as("head_bid", "/v1/memory/reflect", {
        method: "POST",
        email: BID,
        body: { query: "What is the Helios RFP pricing floor?" },
      }),
    );
    expect(fedReflect.answer).toContain("215k EUR");
    expect(fedReflect.answer).not.toContain("TITANIUM-99");

    // 5. Unified Wiki + Memory Knowledge Graph overlay (?includeMemory=1)
    const graphRes = await json<Loose>(
      await as("head_bid", "/v1/brains/c_bid/graph?includeMemory=1", { email: BID }),
    );
    expect(graphRes.memory).toBeTruthy();
    expect(graphRes.memory.nodes.length).toBeGreaterThanOrEqual(2);

    // 6. Adaptive GenUI Home automatically includes zero-waterfall hydrated MemoryPulse!
    const homeRes = await json<Loose>(
      await as("head_bid", "/v1/agent/adaptive-home", { email: BID }),
    );
    expect(homeRes.program).toContain("MemoryPulse(");
    const pulseKeys = Object.keys(homeRes.hydrated ?? {}).filter((k) => k.startsWith("mempulse|"));
    expect(pulseKeys.length).toBeGreaterThanOrEqual(1);
  });
});
