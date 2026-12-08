// Enterprise Web UI tests:
// - Adaptive Knowledge-Driven Home rendering & Vision Lens switching (Business / Delivery / Executive)
// - Universal External MCP Connector Hub listing, Add MCP Server modal & Workbench
// - Command Palette (Ctrl+K open, filter, navigate, Escape close)
// - Upgraded Review Desk (KPIs, priority badges, filter chips)
// - EN/FR i18n parity and zero em-dash invariant on enterprise copy

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { entEn, entFr } from "../i18n/enterprise";
import { AppProvider } from "../state";
import { installTestApi } from "./http-stub";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function mountApp(initialEntry = "/", role: "ceo" | "head_bid" | "consultant" = "head_bid") {
  installTestApi(role);
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AppProvider>
        <App />
      </AppProvider>
    </MemoryRouter>,
  );
}

describe("Adaptive Knowledge-Driven Home & GenUI", () => {
  it("renders a Business-adapted home with 8 lenses, Explainability Drawer, Quick Capture, and switches to Delivery lens", async () => {
    mountApp("/", "head_bid");

    // Business domain badge + StatusStrip + ActionQueue + TopicCloud render cleanly
    expect(await screen.findByTestId("adaptive-domain")).toHaveTextContent(/Business/i);
    expect(await screen.findByTestId("agent-status-strip")).toBeInTheDocument();
    expect(await screen.findByTestId("adaptive-workspace")).toBeInTheDocument();

    // All 8 vision lenses are present (Auto + 7 enterprise domains)
    const lensNav = screen.getByTestId("lens-switcher");
    expect(lensNav.querySelectorAll("button").length).toBe(8);

    // Open "Why this vision?" explainability drawer
    fireEvent.click(screen.getByTestId("why-vision-btn"));
    expect(await screen.findByTestId("explain-drawer")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("why-vision-btn"));
    await waitFor(() => {
      expect(screen.queryByTestId("explain-drawer")).not.toBeInTheDocument();
    });

    // Open Quick Capture modal and dismiss
    fireEvent.click(screen.getByTestId("quick-capture-btn"));
    expect(await screen.findByText(/Quick capture to Second Brain/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Cancel/i }));

    // Click Delivery lens button -> workspace adapts to Delivery (FactBoard + KnowledgeGaps)
    const deliveryBtn = lensNav.querySelectorAll("button")[2];
    expect(deliveryBtn).toBeDefined();
    fireEvent.click(deliveryBtn as HTMLButtonElement);

    await waitFor(() => {
      expect(screen.getByTestId("adaptive-domain")).toHaveTextContent(/Delivery/i);
    });
    const factBoards = await screen.findAllByTestId("agent-factboard");
    expect(factBoards.length).toBeGreaterThanOrEqual(2);
  });

  it("renders an Executive-adapted home with RadarChart, HealthMatrix, Memory Health, and interactive Remediation Plan for CEO", async () => {
    mountApp("/", "ceo");
    expect(await screen.findByTestId("adaptive-domain")).toHaveTextContent(/Executive/i);
    expect(await screen.findByTestId("agent-radar")).toBeInTheDocument();
    expect(await screen.findByTestId("agent-health-matrix")).toBeInTheDocument();

    // Memory Health panel & Remediation Plan surface prominently when health < 75%
    const healthPanel = await screen.findByTestId("memory-health-panel");
    expect(healthPanel).toHaveTextContent("58%");
    const remPlan = await screen.findByTestId("memory-remediation-plan");
    expect(remPlan).toHaveTextContent(/Resolve 2 conflicting beliefs in Bid & Pre-sales/i);

    // 1-click remediation runs live consolidation and announces confirmation toast
    fireEvent.click(screen.getByTestId("rem-consolidate-c_bid"));
    expect(
      await screen.findByText(/Consolidated 5 memories in Bid & Pre-sales/i),
    ).toBeInTheDocument();
  });
});

describe("Interactive Brain Knowledge Graph Explorer", () => {
  it("renders the SVG knowledge graph, node inspector, and table view toggle", async () => {
    mountApp("/brains/c_bid?tab=graph", "head_bid");
    expect(await screen.findByTestId("brain-graph-tab")).toBeInTheDocument();
    // Accessible table toggle switches between SVG and TwinTable
    const tableBtn = await screen.findByRole("button", { name: /Table view/i });
    fireEvent.click(tableBtn);
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });
});

describe("Universal External MCP Connector Hub UI", () => {
  it("lists external MCP servers, shows Enterprise Templates in Add modal, and opens Explore & Store with Governed Preview", async () => {
    mountApp("/connectors", "head_bid");

    expect(await screen.findByText("Salesforce CRM MCP")).toBeInTheDocument();
    expect(screen.getByText(/••••7f9a/)).toBeInTheDocument();

    // Open Add MCP server modal -> click Jira preset template -> pre-fills Display name
    fireEvent.click(screen.getByRole("button", { name: /Add MCP server/i }));
    const nameInput = (await screen.findByLabelText(/Display name/i)) as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: "Jira" }));
    expect(nameInput.value).toBe("Jira Delivery");
    fireEvent.click(screen.getByRole("button", { name: /Cancel/i }));

    // Open Explore & Store workbench
    fireEvent.click(screen.getByRole("button", { name: /Explore & Store/i }));
    expect(await screen.findByText(/Store governed knowledge into a Brain/i)).toBeInTheDocument();
    expect(screen.getByText(/Per-tool permission matrix/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Governed preview/i })).toBeInTheDocument();
  });
});

describe("Command Palette & Review Desk Upgrades", () => {
  it("opens Command Palette on Ctrl+K, filters commands, and closes on Escape", async () => {
    mountApp("/", "head_bid");
    await screen.findByTestId("adaptive-domain");

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const dialog = await screen.findByTestId("command-palette");
    expect(dialog).toBeInTheDocument();

    const input = screen.getByPlaceholderText(/Jump to a brain/i);
    fireEvent.change(input, { target: { value: "Connectors" } });
    expect(await screen.findByRole("option", { name: /Connectors & MCP/i })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("command-palette")).not.toBeInTheDocument();
    });
  });

  it("renders Review Desk KPIs, priority badges, and filter chips", async () => {
    mountApp("/waiting", "head_bid");

    expect(
      await screen.findByRole("heading", { name: "Update pricing guidelines" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Global releases" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Contradictions" })).toBeInTheDocument();

    // Filter to Contradictions -> hides the review item cleanly
    fireEvent.click(screen.getByRole("button", { name: "Contradictions" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("heading", { name: "Update pricing guidelines" }),
      ).not.toBeInTheDocument();
    });
  });
});

describe("Enterprise i18n parity & copy hygiene", () => {
  it("has identical EN/FR key sets and zero em dashes", () => {
    const enKeys = Object.keys(entEn).sort();
    const frKeys = Object.keys(entFr).sort();
    expect(frKeys).toEqual(enKeys);
    for (const [k, v] of [...Object.entries(entEn), ...Object.entries(entFr)]) {
      expect(v, `key ${k} must not contain an em dash`).not.toContain("—");
    }
  });
});

describe("Living Brain Memory Workbench, Undo-over-Confirm & Keyboard Shortcuts", () => {
  it("renders Memory tab, shows contradiction alerts, traces multi-hop causal chains, and offers non-blocking Undo", async () => {
    mountApp("/brains/c_bid?tab=memory", "head_bid");
    expect(await screen.findByTestId("memory-tab")).toBeInTheDocument();
    expect(await screen.findByText(/Acme Corp approved EU hosting/i)).toBeInTheDocument();

    // Trace multi-hop causal chain
    fireEvent.click(screen.getByRole("button", { name: /^Trace$/i }));
    const chain = await screen.findByTestId("causal-chain");
    expect(chain).toHaveTextContent(/GDPR compliance review required EU-only storage/i);

    // Save a conflicting memory -> shows conflict alert AND Undo button in toast
    const bodyInput = screen.getByLabelText(/Memory content/i);
    fireEvent.change(bodyInput, {
      target: { value: "Acme Corp migrated EU hosting from Frankfurt to Paris." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save memory/i }));
    expect(await screen.findByTestId("memory-conflicts")).toBeInTheDocument();
    const undoBtn = await screen.findByRole("button", { name: /Undo/i });
    expect(undoBtn).toBeInTheDocument();
    fireEvent.click(undoBtn);
  });

  it("opens Keyboard Shortcuts cheat sheet on ? key and closes on Escape", async () => {
    mountApp("/", "head_bid");
    await screen.findByTestId("adaptive-domain");

    fireEvent.keyDown(window, { key: "?" });
    expect(await screen.findByTestId("shortcuts-modal")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("shortcuts-modal")).not.toBeInTheDocument();
    });
  });

  it("renders Memory Timeline with Restore and resolves Contradictions with Undo toast", async () => {
    mountApp("/brains/c_bid?tab=memory", "head_bid");
    expect(await screen.findByTestId("memory-tab")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("memory-subtab-timeline"));
    expect(await screen.findByTestId("memory-timeline-panel")).toBeInTheDocument();
    const restoreBtn = await screen.findByTestId("restore-unit-mem_old_1");
    fireEvent.click(restoreBtn);

    fireEvent.click(screen.getByTestId("memory-subtab-conflicts"));
    expect(await screen.findByTestId("memory-conflicts-panel")).toBeInTheDocument();
    const resolveBtn = await screen.findByTestId("resolve-conflict-mem_new_1__mem_old_1");
    fireEvent.click(resolveBtn);
    expect(await screen.findByRole("button", { name: /Undo/i })).toBeInTheDocument();
  });

  it("opens Quick Capture on N shortcut and saves directly to Brain Memory", async () => {
    mountApp("/", "head_bid");
    await screen.findByTestId("adaptive-domain");

    fireEvent.keyDown(window, { key: "n" });
    const memModeBtn = await screen.findByTestId("qc-mode-memory");
    fireEvent.click(memModeBtn);
    fireEvent.change(screen.getByLabelText(/Fact or outcome to remember/i), {
      target: { value: "Acme confirmed Q4 renewal target." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save memory/i }));
    expect(await screen.findByRole("button", { name: /Undo/i })).toBeInTheDocument();
  });

  it("renders ExCom Decision Room, runs pre-mortem stress-test, and records a ratified decision with Undo toast", async () => {
    mountApp("/excom", "ceo");
    expect(await screen.findByTestId("excom-room")).toBeInTheDocument();
    expect(await screen.findByText(/ExCom Decision Intelligence/i)).toBeInTheDocument();
    expect(await screen.findByText(/54\/100/i)).toBeInTheDocument();

    // Run Pre-Mortem Decision Simulator
    fireEvent.change(screen.getByLabelText(/Proposed executive decision/i), {
      target: { value: "Move enterprise tier-1 SLA guarantee to 45 days across EU accounts." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Run pre-mortem/i }));

    const result = await screen.findByTestId("excom-stress-result");
    expect(result).toHaveTextContent(/Hold: needs alignment/i);
    expect(result).toHaveTextContent(/Enterprise tier-1 SLA is 15 days/i);

    // Open Ratify drawer from simulation result and record audited ExCom decision -> Undo toast!
    fireEvent.click(screen.getByRole("button", { name: /Ratify & record decision/i }));
    const submitButtons = screen.getAllByRole("button", { name: /Ratify & record decision/i });
    const submitBtn = submitButtons[submitButtons.length - 1];
    expect(submitBtn).toBeDefined();
    if (submitBtn) fireEvent.click(submitBtn);

    const undoBtn = await screen.findByRole("button", { name: /Undo/i });
    expect(undoBtn).toBeInTheDocument();

    // Verify Decision Ledger tab shows drift watch badge
    fireEvent.click(screen.getByRole("tab", { name: /Decision Ledger/i }));
    expect(await screen.findByText("DRIFT")).toBeInTheDocument();
  });

  it("renders Department Brains & 433-Use-Case Showcase with Security Posture and live Governance drill-down", async () => {
    mountApp("/brains", "ceo");
    expect(await screen.findByTestId("department-showcase-page")).toBeInTheDocument();
    expect(await screen.findByTestId("dept-card-d_amaris")).toBeInTheDocument();
    expect(screen.getByText(/Zero-Trace NDA Isolation/i)).toBeInTheDocument();
    expect(screen.getAllByText(/433/).length).toBeGreaterThanOrEqual(2);

    // Switch to All Use Cases tab and inspect Governance drill-down
    fireEvent.click(screen.getByRole("tab", { name: /All Use Cases/i }));
    expect(await screen.findByText(/Live Interactive End-to-End Workflows/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Browse all 55/i }));
    expect(await screen.findByText(/RFP Sovereign Compliance Assistant/i)).toBeInTheDocument();
  });

  it("renders Hindsight Knowledge Graph Explorer (/graph) with bi-temporal slider, layout modes, and cross-brain bridges", async () => {
    mountApp("/graph", "ceo");
    expect(await screen.findByTestId("graph-explorer-page")).toBeInTheDocument();
    expect(await screen.findByText(/Enterprise Knowledge Graph/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Cross-Brain Bridges/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByLabelText(/Scrub bi-temporal knowledge graph date/i)).toBeInTheDocument();

    // Switch to Temporal Flow layout and Table view
    fireEvent.click(screen.getByRole("tab", { name: /Temporal Flow/i }));
    fireEvent.click(screen.getByRole("button", { name: /Table view/i }));
    expect(await screen.findByText(/Tier-1 SLA guarantee is 15 days/i)).toBeInTheDocument();
  });

  it("renders Changes & Markdown Diffs (/changes) with Unified/Side-by-Side visual diffs and GitHub Repo .md tracker", async () => {
    mountApp("/changes", "ceo");
    expect(await screen.findByTestId("changes-page")).toBeInTheDocument();
    const card = await screen.findByTestId("chg-item-bid-playbook");
    expect(card).toHaveTextContent(/485k EUR/i);
    expect(card).toHaveTextContent(/420k EUR/i);

    // Toggle to Side-by-side split diff mode
    fireEvent.click(screen.getByRole("tab", { name: /Side-by-side/i }));
    expect(card).toHaveTextContent(/420k EUR/i);

    // Switch to GitHub Repo .md Commits tab
    fireEvent.click(screen.getByTestId("changes-tab-repo"));
    expect(await screen.findByText(/DESIGN-V9-TUFFUI\.md/i)).toBeInTheDocument();
    expect(screen.getByText(/ee38c22/i)).toBeInTheDocument();
  });

  it("renders a calm Access Gate with signedInAs and fires zero cascading API calls when /v1/me returns 403", async () => {
    const calledUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
      calledUrls.push(url);
      return new Response(
        JSON.stringify({
          error: "forbidden",
          reason: "Access is restricted to invited users",
          signedInAs: "uninvited.viewer@example.invalid",
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppProvider>
          <App />
        </AppProvider>
      </MemoryRouter>,
    );

    const gate = await screen.findByTestId("access-gate");
    expect(gate).toHaveTextContent(/Access is restricted to invited users/i);
    expect(screen.getByTestId("gate-signed-in-as")).toHaveTextContent(
      "uninvited.viewer@example.invalid",
    );
    expect(screen.getByRole("button", { name: /Sign out & switch account/i })).toBeInTheDocument();
    // Crucial stability invariant: no sidebar/home/widget requests cascade after 403
    expect(calledUrls).toEqual(["/v1/me"]);
  });

  it("renders Agent Beacon Console (/beacon) with Rust WASM status, trace replay, human candidate approval -> SKILL.md modal, and live scanner", async () => {
    mountApp("/beacon", "ceo");
    expect(await screen.findByTestId("beacon-hub")).toBeInTheDocument();
    expect(await screen.findByText(/Rust WASM v100/i)).toBeInTheDocument();
    expect(
      await screen.findByText(/pnpm --filter @secondary\/rust-core build/i),
    ).toBeInTheDocument();

    // Switch to Review-Gated Learning tab and approve a candidate into Living Memory -> opens SKILL.md modal
    fireEvent.click(screen.getByRole("tab", { name: /Review-Gated Learning/i }));
    expect(
      await screen.findByText(/Run Rust WASM inside Workers edge via CompiledWasm/i),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Approve to Living Memory/i }));
    const modal = await screen.findByTestId("beacon-skill-modal");
    expect(modal).toHaveTextContent(/run-rust-wasm-via-compiledwasm/i);

    // Close modal, open Threat Detections & Scanner tab, and run dry-run Rust WASM scan
    fireEvent.click(screen.getByRole("button", { name: /Close/i }));
    fireEvent.click(screen.getByRole("tab", { name: /Threat Detections & Scanner/i }));
    fireEvent.click(screen.getByRole("button", { name: /Dry-Run Scan \(Rust WASM\)/i }));
    const scanOut = await screen.findByTestId("beacon-scan-result");
    expect(scanOut).toHaveTextContent(/mcp-poisoned-tool-description/i);
  });
});
