import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { AppProvider } from "../state";
import { installTestApi } from "./http-stub";

const MOCK_REGISTRY = {
  generatedAt: "2026-12-10T16:00:00.000Z",
  summary: {
    published: 1,
    suggested: 1,
    drifted: 0,
    totalSkills: 2,
    totalInvocations: 14,
    weeklyHoursSaved: 18,
    admittedDepartments: 2,
    strictDepartmentIsolation: true,
  },
  departments: [
    {
      id: "c_bid",
      label: "Bid & Pre-sales",
      type: "team",
      restricted: false,
      nda: false,
      canContribute: true,
      canDecide: true,
      publishedCount: 1,
      suggestedCount: 1,
      driftedCount: 0,
    },
  ],
  skills: [
    {
      id: "skill_bid_rfp",
      slug: "bid-rfp-sovereign-brand-engine",
      name: "RFP Sovereign Response & Brand Engine",
      summary: "Synthesizes sovereign EU RFP responses enforcing brand voice and 485k EUR floor.",
      departmentId: "c_bid",
      departmentLabel: "Bid & Pre-sales",
      category: "rfp_bid",
      status: "published",
      visibility: "department_private",
      version: "1.0.0",
      impactScore: 94,
      repetitiveSignal: {
        useCaseTitle: "Tier-1 EU Enterprise RFP Drafting",
        occurrences: 14,
        weeklyHoursSaved: 18,
        pagesCount: 6,
        directivesCount: 2,
        memoriesCount: 5,
        gapsCount: 2,
        beaconCount: 1,
        sourceApps: ["SharePoint", "Salesforce", "SOUL Enterprise Graph"],
        evidenceSummary: "Detected 14 recurring RFP workflow signals.",
      },
      rainmakerId: "rainmaker_c_bid",
      rainmakerName: "Head of Bid & Pre-sales",
      skillMd: "---\nname: bid-rfp-sovereign-brand-engine\n---\n# RFP Sovereign Response",
      evalChecks: [
        {
          id: "chk_1",
          rule: "Enforce 485k EUR floor",
          severity: "critical",
          sourceRef: "directive:d1",
        },
      ],
      provenance: {
        sourceBrainId: "c_bid",
        sourceRevisionHash: "sha256-like:1234abcd",
        wikiPages: [{ id: "rfp-playbook", title: "RFP Playbook", revision: 2 }],
        directives: [{ id: "d1", title: "485k EUR Floor" }],
        memoryIds: ["m1"],
        beaconIds: [],
        memoryDefenseClean: true,
        ndaExcluded: true,
      },
      soulPush: null,
      invocations: 14,
      distinctPeers: 5,
      lastInvokedAt: 1796918000000,
      approvedBy: "u_head_bid",
      approvedAt: 1796910000000,
      createdAt: 1796900000000,
      updatedAt: 1796918000000,
      drift: {
        drifted: false,
        detectedAt: null,
        changedPages: [],
        addedDirectives: [],
        summary: null,
      },
      canDecide: true,
      canContribute: true,
      brainType: "team",
      ndaLocked: false,
    },
    {
      id: "skill_bid_floor",
      slug: "bid-pricing-floor-sla-validator",
      name: "Bid Pricing Floor & SLA Guardrail Validator",
      summary: "Audits proposals against active gross margin floors and SLA caps.",
      departmentId: "c_bid",
      departmentLabel: "Bid & Pre-sales",
      category: "finance_ops",
      status: "suggested",
      visibility: "department_private",
      version: "1.0.0",
      impactScore: 86,
      repetitiveSignal: {
        useCaseTitle: "Pre-submission Margin & SLA Preflight Check",
        occurrences: 9,
        weeklyHoursSaved: 9,
        pagesCount: 3,
        directivesCount: 2,
        memoriesCount: 3,
        gapsCount: 1,
        beaconCount: 0,
        sourceApps: ["Salesforce", "SOUL Enterprise Graph"],
        evidenceSummary: "Detected 9 recurring pricing review signals.",
      },
      rainmakerId: "rainmaker_c_bid",
      rainmakerName: "Bid Commercial Desk",
      skillMd: "---\nname: bid-pricing-floor-sla-validator\n---\n# Pricing Guardrail",
      evalChecks: [],
      provenance: {
        sourceBrainId: "c_bid",
        sourceRevisionHash: "sha256-like:5678ef90",
        wikiPages: [],
        directives: [],
        memoryIds: [],
        beaconIds: [],
        memoryDefenseClean: true,
        ndaExcluded: true,
      },
      soulPush: null,
      invocations: 0,
      distinctPeers: 0,
      lastInvokedAt: null,
      approvedBy: null,
      approvedAt: null,
      createdAt: 1796900000000,
      updatedAt: 1796918000000,
      drift: {
        drifted: false,
        detectedAt: null,
        changedPages: [],
        addedDirectives: [],
        summary: null,
      },
      canDecide: true,
      canContribute: true,
      brainType: "team",
      ndaLocked: false,
    },
  ],
  recentRuns: [],
  platform: {
    mcpEndpoint: "https://secondary-mcp-dev.tony-walteur.workers.dev/mcp",
    mcpTools: ["skills_registry", "skills_get", "skills_execute", "skills_suggest"],
    soulPlatformUrl: null,
    soulBridgeMode: "central_mcp_ready",
    strictDepartmentIsolation: true,
    canAdminConfig: false,
    enterpriseIntegrations: {
      soulEnterpriseGraphApps: 275,
      m365GroupAclSupported: true,
      googleWorkspaceConnectorReady: true,
      euSovereignDo: true,
      antiSurveillanceEnforced: true,
    },
  },
};

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("Centralized Enterprise Skills Platform & SOUL Bridge UI (/skills)", () => {
  it("renders department-scoped published skills, switches to Suggestions, MCP, and SOUL 275-App Bridge tabs", async () => {
    installTestApi("head_bid");
    const stubFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/v1/skills/registry")) {
        return new Response(JSON.stringify(MOCK_REGISTRY), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return stubFetch(input, init);
    });

    render(
      <MemoryRouter initialEntries={["/skills"]}>
        <AppProvider>
          <App />
        </AppProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Enterprise Skills Platform & MCP Hub/i)).toBeInTheDocument();
    expect(await screen.findByText(/Strict Department-Only Isolation Active/i)).toBeInTheDocument();
    expect(await screen.findByText(/RFP Sovereign Response & Brand Engine/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /Skill Suggestions/i }));
    expect(
      await screen.findByText(/Bid Pricing Floor & SLA Guardrail Validator/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /Secure MCP & Agents/i }));
    expect(await screen.findByText(/Centralized Secure MCP Server/i)).toBeInTheDocument();
    expect(screen.getAllByText("skills_execute").length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole("tab", { name: /SOUL RAG & 275-App Bridge/i }));
    expect(
      await screen.findByText(/Inbound SOUL RAG & 275-App Enterprise Graph Bridge/i),
    ).toBeInTheDocument();
  });
});
