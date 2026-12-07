// Adaptive Knowledge-Driven GenUI backend tests:
// - /v1/agent/profile infers distinct primary domains per persona (business, delivery, executive, governance)
// - /v1/agent/adaptive-home returns single-call batched profile + locked GenUI tree + brains + recentChanges
// - Lens switching (?lens=business|delivery|executive|governance|personal) and FR/EN localization
// - All 6 live data endpoints (/v1/agent/data/{status,facts,collection,gaps,radar,mcp/:id})
// - Strict fail-closed isolation: 404 on unreadable NDA/account brains and unauthorized MCP connections

import { beforeAll, describe, expect, it } from "vitest";
import { as, json, type Loose, seed } from "./helpers.ts";

const BID = "genui.bid@example.invalid";
const CONS = "genui.cons@example.invalid";
const CEO = "genui.ceo@example.invalid";
const REV = "genui.rev@example.invalid";

beforeAll(async () => {
  await seed();
});

describe("Adaptive Knowledge-Driven GenUI API", () => {
  it("adapts primaryDomain per persona: head_bid -> business, consultant -> delivery, ceo -> executive", async () => {
    const bidProf = await json<Loose>(await as("head_bid", "/v1/agent/profile", { email: BID }));
    expect(bidProf.primaryDomain).toBe("business");
    expect(bidProf.affinities.business).toBeGreaterThanOrEqual(bidProf.affinities.delivery);

    const consProf = await json<Loose>(
      await as("consultant", "/v1/agent/profile", { email: CONS }),
    );
    expect(consProf.primaryDomain).toBe("delivery");

    const ceoProf = await json<Loose>(await as("ceo", "/v1/agent/profile", { email: CEO }));
    expect(ceoProf.primaryDomain).toBe("executive");
  });

  it("GET /v1/agent/adaptive-home returns batched profile, Server-Timing, zero-waterfall hydrated bundle, and all 7 lenses", async () => {
    const bidRes = await as("head_bid", "/v1/agent/adaptive-home?lens=auto&lang=en", {
      email: BID,
    });
    expect(bidRes.status).toBe(200);
    // Server-Timing header exposes sub-stage timing telemetry
    const timing = bidRes.headers.get("server-timing") ?? "";
    expect(timing).toContain("profile;dur=");
    expect(timing).toContain("hydrate;dur=");
    expect(timing).toContain("total;dur=");

    const bidHome = await json<Loose>(bidRes);
    expect(bidHome.activeLens).toBe("business");
    expect(bidHome.tree).not.toBeNull();
    expect(bidHome.program).toContain("StatusStrip");
    expect(typeof bidHome.hybrid).toBe("boolean");
    expect(typeof bidHome.timingMs?.total).toBe("number");
    expect(Array.isArray(bidHome.brains)).toBe(true);
    expect(bidHome.brains.length).toBeGreaterThan(0);
    expect(Array.isArray(bidHome.recentChanges)).toBe(true);
    // Zero-waterfall hydrated bundle pre-populates leaf payloads using canonical cache keys
    expect(bidHome.hydrated).toBeDefined();
    const hydratedKeys = Object.keys(bidHome.hydrated as Record<string, unknown>);
    expect(hydratedKeys.some((k) => k.startsWith("status|"))).toBe(true);
    expect(hydratedKeys.length).toBeGreaterThanOrEqual(2);
    // Restricted NDA account data must never leak into the hydrated bundle
    expect(JSON.stringify(bidHome.hydrated)).not.toContain("a_calypso");

    // Switching across all 7 explicit lenses works in EN and FR
    for (const lens of [
      "business",
      "delivery",
      "client",
      "engineering",
      "executive",
      "governance",
      "personal",
    ] as const) {
      const r = await json<Loose>(
        await as("head_bid", `/v1/agent/adaptive-home?lens=${lens}&lang=fr`, { email: BID }),
      );
      expect(r.activeLens).toBe(lens);
      expect(r.tree).not.toBeNull();
      expect(Object.keys(r.hydrated ?? {}).length).toBeGreaterThan(0);
    }

    // Executive lens hydrates HealthMatrix & RadarChart; Governance includes ReviewQueue & ActionQueue
    const execHome = await json<Loose>(
      await as("ceo", "/v1/agent/adaptive-home?lens=executive&lang=en", { email: CEO }),
    );
    expect(execHome.activeLens).toBe("executive");
    expect(execHome.program).toContain("HealthMatrix");
    expect(Object.keys(execHome.hydrated).some((k) => k.startsWith("matrix|"))).toBe(true);

    const govHome = await json<Loose>(
      await as("reviewer", "/v1/agent/adaptive-home?lens=governance&lang=en", { email: REV }),
    );
    expect(govHome.activeLens).toBe("governance");
    expect(govHome.program).toContain("ReviewQueue");
  });

  it("serves all 9 live fail-closed GenUI data endpoints and returns 404 on unreadable NDA brains or unauthorized MCPs", async () => {
    // 1. StatusStrip data
    const st = await json<Loose>(
      await as("head_bid", "/v1/agent/data/status?scope=business", { email: BID }),
    );
    expect(st.brains).toBeGreaterThan(0);
    expect(typeof st.avgHealth).toBe("number");

    // Unreadable NDA account brain -> 404
    const stSecret = await as("consultant", "/v1/agent/data/status?scope=a_calypso", {
      email: CONS,
    });
    expect(stSecret.status).toBe(404);

    // 2. FactBoard data
    const facts = await json<Loose>(
      await as("consultant", "/v1/agent/data/facts?category=all&limit=10", { email: CONS }),
    );
    expect(Array.isArray(facts.items)).toBe(true);
    const factsSecret = await as(
      "consultant",
      "/v1/agent/data/facts?category=risks&brain=a_calypso",
      {
        email: CONS,
      },
    );
    expect(factsSecret.status).toBe(404);

    // 3. CollectionFeed data
    const col = await json<Loose>(
      await as("head_bid", "/v1/agent/data/collection?collection=bid&limit=6", { email: BID }),
    );
    expect(col.collection).toBe("bid");
    expect(Array.isArray(col.items)).toBe(true);
    const colSecret = await as(
      "consultant",
      "/v1/agent/data/collection?collection=bid&brain=a_calypso",
      { email: CONS },
    );
    expect(colSecret.status).toBe(404);

    // 4. KnowledgeGaps data
    const gaps = await json<Loose>(
      await as("consultant", "/v1/agent/data/gaps?limit=8", { email: CONS }),
    );
    expect(Array.isArray(gaps.items)).toBe(true);
    const gapsSecret = await as("consultant", "/v1/agent/data/gaps?brain=a_calypso", {
      email: CONS,
    });
    expect(gapsSecret.status).toBe(404);

    // 5. RadarChart data (6 axes, brains only, fail-closed on unreadable compareBrain)
    const radar = await json<Loose>(
      await as("head_bid", "/v1/agent/data/radar?brain=c_bid&compareBrain=core", { email: BID }),
    );
    expect(radar.primary.axes).toHaveLength(6);
    expect(radar.compare.axes).toHaveLength(6);
    const radarSecret = await as(
      "consultant",
      "/v1/agent/data/radar?brain=c_delivery&compareBrain=a_calypso",
      { email: CONS },
    );
    expect(radarSecret.status).toBe(404);

    // 6. McpFeed data -> 404 on unknown or unauthorized MCP connection
    const mcpMissing = await as("consultant", "/v1/agent/data/mcp/mcp_deadbeefcafe", {
      email: CONS,
    });
    expect(mcpMissing.status).toBe(404);

    // 7. ActionQueue data (fail-closed on unreadable NDA scope)
    const actions = await json<Loose>(
      await as("head_bid", "/v1/agent/data/actions?scope=all&limit=6", { email: BID }),
    );
    expect(Array.isArray(actions.items)).toBe(true);
    const actionsSecret = await as("consultant", "/v1/agent/data/actions?scope=a_calypso", {
      email: CONS,
    });
    expect(actionsSecret.status).toBe(404);

    // 8. TopicCloud data (fail-closed on unreadable NDA brain)
    const topics = await json<Loose>(
      await as("head_bid", "/v1/agent/data/topics?limit=12", { email: BID }),
    );
    expect(Array.isArray(topics.items)).toBe(true);
    const topicsSecret = await as("consultant", "/v1/agent/data/topics?brain=a_calypso", {
      email: CONS,
    });
    expect(topicsSecret.status).toBe(404);

    // 9. HealthMatrix data (strictly brains, NEVER people; fail-closed on unreadable NDA scope)
    const matrix = await json<Loose>(
      await as("ceo", "/v1/agent/data/matrix?scope=all&limit=10", { email: CEO }),
    );
    expect(Array.isArray(matrix.items)).toBe(true);
    expect(matrix.items.length).toBeGreaterThan(0);
    expect(typeof matrix.items[0]?.freshness).toBe("number");
    expect(typeof matrix.items[0]?.evidence).toBe("number");
    const matrixSecret = await as("consultant", "/v1/agent/data/matrix?scope=a_calypso", {
      email: CONS,
    });
    expect(matrixSecret.status).toBe(404);
  });

  it("delivers ExCom Decision Intelligence: Executive Home hydration, pre-mortem stress-test, audited decision recording, and PAT/NDA boundaries", async () => {
    // 1. Seed a ground-truth SLA memory + a standing directive in Bid brain so stress-test has live signals
    const retain1 = await as("head_bid", "/v1/brains/c_bid/memory/retain", {
      method: "POST",
      email: BID,
      body: {
        content: "Enterprise tier-1 SLA guarantee is 20 days for EU key accounts in Q3 2026.",
        type: "world",
        context: "Commercial terms",
      },
    });
    expect(retain1.status).toBe(201);

    const dirRes = await as("head_bid", "/v1/brains/c_bid/memory/directives", {
      method: "POST",
      email: BID,
      body: {
        title: "EU SLA Guardrail",
        text: "Never extend enterprise tier-1 SLA beyond 30 days without ExCom sign-off.",
      },
    });
    expect([200, 201]).toContain(dirRes.status);

    // 2. Executive Adaptive Home zero-waterfall hydrates ExcomBrief
    const execHome = await json<Loose>(
      await as("ceo", "/v1/agent/adaptive-home?lens=executive&lang=en", { email: CEO }),
    );
    expect(execHome.activeLens).toBe("executive");
    const hydratedBrief = execHome.hydrated["excom-brief|focus=all&limit=6"];
    expect(hydratedBrief).toBeDefined();
    expect(typeof hydratedBrief.kpis.portfolioHealth).toBe("number");
    expect(Array.isArray(hydratedBrief.exposureRadar)).toBe(true);

    // 3. Direct GET /v1/agent/data/excom-brief with Server-Timing telemetry
    const briefRes = await as("ceo", "/v1/agent/data/excom-brief?focus=all&limit=8", {
      email: CEO,
    });
    expect(briefRes.status).toBe(200);
    expect(briefRes.headers.get("server-timing") ?? "").toContain("excom_brief;dur=");
    const brief = await json<Loose>(briefRes);
    expect(brief.kpis.brainsCount).toBeGreaterThan(0);
    expect(brief.guardrails.activeDirectives).toBeGreaterThanOrEqual(1);
    // NDA isolation: consultant must NEVER see hidden NDA account a_calypso in exposure radar
    const consBrief = await json<Loose>(
      await as("consultant", "/v1/agent/data/excom-brief", { email: CONS }),
    );
    const consBrainIds = (consBrief.exposureRadar as { brainId: string }[]).map((x) => x.brainId);
    expect(consBrainIds).not.toContain("a_calypso");

    // 4. Pre-mortem stress-test detects contradiction against 20 days SLA & flags directive!
    const stressRes = await as("ceo", "/v1/agent/excom/stress-test", {
      method: "POST",
      email: CEO,
      body: {
        proposal: "Move enterprise tier-1 SLA guarantee to 45 days for EU key accounts in Q3 2026.",
        brainIds: ["c_bid"],
      },
    });
    expect(stressRes.status).toBe(200);
    expect(stressRes.headers.get("server-timing") ?? "").toContain("excom_stress;dur=");
    const stress = await json<Loose>(stressRes);
    expect(stress.verdict).toBe("needs_alignment");
    expect(stress.conflicts.length).toBeGreaterThanOrEqual(1);
    expect(stress.directives.length).toBeGreaterThanOrEqual(1);
    expect(stress.recommendedNextSteps.length).toBeGreaterThanOrEqual(1);

    // Fail-closed NDA boundary on explicit brainIds
    const stressSecret = await as("consultant", "/v1/agent/excom/stress-test", {
      method: "POST",
      email: CONS,
      body: {
        proposal: "Audit NDA account pricing clauses across Calypso.",
        brainIds: ["a_calypso"],
      },
    });
    expect(stressSecret.status).toBe(404);

    // 5. Record an audited ExCom decision in Company Global (`core`) with Idempotency-Key -> appears in decisionLedger
    const idemKey = "excom_decision_test_001";
    const dec1 = await as("ceo", "/v1/agent/excom/decisions", {
      method: "POST",
      email: CEO,
      headers: { "Idempotency-Key": idemKey },
      body: {
        brainId: "core",
        title: "Keep Tier-1 EU SLA capped at 20 days",
        decision:
          "ExCom ratifies maintaining the 20-day Tier-1 SLA guarantee for EU enterprise accounts through Q3 2026.",
        rationale: "Preserves win rate on regulated bids.",
        owner: "Delivery Leadership",
        reviewDate: "2026-09-30",
      },
    });
    expect(dec1.status).toBe(201);
    const dec1Body = await json<Loose>(dec1);
    expect(dec1Body.unit.tags).toContain("excom_decision");

    // Replaying the same Idempotency-Key returns the identical unit ID without duplicating
    const decReplay = await as("ceo", "/v1/agent/excom/decisions", {
      method: "POST",
      email: CEO,
      headers: { "Idempotency-Key": idemKey },
      body: {
        brainId: "core",
        title: "Keep Tier-1 EU SLA capped at 20 days",
        decision:
          "ExCom ratifies maintaining the 20-day Tier-1 SLA guarantee for EU enterprise accounts through Q3 2026.",
      },
    });
    expect(decReplay.status).toBe(201);
    const decReplayBody = await json<Loose>(decReplay);
    expect(decReplayBody.unit.id).toBe(dec1Body.unit.id);

    const briefAfter = await json<Loose>(
      await as("ceo", "/v1/agent/data/excom-brief?focus=decisions&limit=10", { email: CEO }),
    );
    const ledgerTitles = (briefAfter.decisionLedger as { title: string }[]).map((d) => d.title);
    expect(ledgerTitles).toContain("Keep Tier-1 EU SLA capped at 20 days");

    // 6. Scoped PAT boundary: secondary.read PAT CAN read excom-brief & run stress-test,
    //    but MUST be refused (403) on POST /v1/agent/excom/decisions!
    const patCreate = await as("ceo", "/v1/me/tokens", {
      method: "POST",
      email: CEO,
      body: { label: "ExCom CLI Read", scopes: ["secondary.read", "secondary.contribute"] },
    });
    expect(patCreate.status).toBe(201);
    const patToken = (await json<Loose>(patCreate)).token as string;

    const patBrief = await as("ceo", "/v1/agent/data/excom-brief", {
      headers: { Authorization: `Bearer ${patToken}` },
    });
    expect(patBrief.status).toBe(200);

    const patStress = await as("ceo", "/v1/agent/excom/stress-test", {
      method: "POST",
      headers: { Authorization: `Bearer ${patToken}` },
      body: {
        proposal: "Evaluate 30-day SLA option for EU enterprise bids",
        brainIds: ["c_bid"],
      },
    });
    expect(patStress.status).toBe(200);

    const patDecide = await as("ceo", "/v1/agent/excom/decisions", {
      method: "POST",
      headers: { Authorization: `Bearer ${patToken}` },
      body: {
        brainId: "core",
        title: "Unauthorized automated ExCom decision",
        decision: "PAT tokens must never ratify ExCom decisions.",
      },
    });
    expect(patDecide.status).toBe(403);
  });

  it("computes 4-axis Memory Health and actionable Remediation Plan on /v1/agent/data/memory-pulse with NDA isolation", async () => {
    // Seed a conflicting fact in Bid brain to guarantee a remediation step is produced
    const retainConflict = await as("head_bid", "/v1/brains/c_bid/memory/retain", {
      method: "POST",
      email: BID,
      body: {
        content: "Enterprise tier-1 SLA guarantee is 45 days for EU key accounts in Q3 2026.",
        type: "world",
        context: "Draft amendment",
      },
    });
    expect(retainConflict.status).toBe(201);

    const pulseRes = await as("ceo", "/v1/agent/data/memory-pulse?limit=8", { email: CEO });
    expect(pulseRes.status).toBe(200);
    const pulse = await json<Loose>(pulseRes);

    expect(pulse.health).toBeDefined();
    expect(typeof pulse.health.score).toBe("number");
    expect(pulse.health.score).toBeGreaterThanOrEqual(0);
    expect(pulse.health.score).toBeLessThanOrEqual(100);
    expect(pulse.health.threshold).toBe(75);
    expect(["healthy", "degraded", "critical"]).toContain(pulse.health.status);
    expect(typeof pulse.health.breakdown.consistency).toBe("number");
    expect(typeof pulse.health.breakdown.consolidation).toBe("number");
    expect(typeof pulse.health.breakdown.corroboration).toBe("number");
    expect(typeof pulse.health.breakdown.coverage).toBe("number");
    expect(Array.isArray(pulse.remediationPlan)).toBe(true);
    expect(pulse.remediationPlan.length).toBeGreaterThan(0);

    // Consultant must never see unreadable NDA brain a_calypso in memory-pulse or remediationPlan
    const consPulse = await json<Loose>(
      await as("consultant", "/v1/agent/data/memory-pulse?limit=8", { email: CONS }),
    );
    expect(JSON.stringify(consPulse)).not.toContain("a_calypso");
    const secretPulse = await as("consultant", "/v1/agent/data/memory-pulse?brain=a_calypso", {
      email: CONS,
    });
    expect(secretPulse.status).toBe(404);
  });
});
