// Executive Committee (ExCom) Decision Room (/excom).
//
// Turn raw enterprise knowledge & Hindsight-grade living memory into high-signal decisions:
//   1. BLUF Executive Strip (strictly brains, risks, conflicts & decisions - NEVER people!)
//   2. Interactive Pre-Mortem Decision Simulator (POST /v1/agent/excom/stress-test)
//   3. Audited ExCom Decision Recording (POST /v1/agent/excom/decisions + Undo-over-Confirm toast)
//   4. Exposure Radar, Truth Conflicts, Strategic Risks, Decision Ledger + Drift Watch, Blind Spots
//   5. 1-click Board Pack Markdown export (strictly scoped to caller's admitted view)

import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ClipboardCopy,
  Download,
  EyeOff,
  FileCheck2,
  FlaskConical,
  GitCompare,
  Plus,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import {
  clearResolveCache,
  type ExcomBriefData,
  type ExcomStressTestResult,
  excomApi,
} from "../../agent/resolve";
import { ApiError } from "../../api";
import { Empty, ErrorBox, Skeleton } from "../../components/ui";
import { brainLink } from "../../lib/links";
import { swrInvalidate } from "../../lib/swr";
import { useApp } from "../../state";
import { useApi } from "../../useApi";
import { memoryApi } from "../mcp/api";

type AgendaTab = "radar" | "conflicts" | "risks" | "decisions" | "blindspots";

function makeIdemKey(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 16)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function buildBoardPackMarkdown(
  brief: ExcomBriefData,
  stress: ExcomStressTestResult | null,
): string {
  const lines: string[] = [
    "# ExCom Decision Pack",
    "",
    `Generated: ${brief.generatedAt}`,
    `Scope: Caller-admitted brains only (${brief.kpis.brainsCount} brains evaluated).`,
    "",
    "## Executive BLUF",
    `- Portfolio health: ${brief.kpis.portfolioHealth}%`,
    `- Exposed brains requiring attention: ${brief.kpis.exposedBrains}`,
    `- Unresolved truth conflicts: ${brief.kpis.truthConflicts}`,
    `- Open strategic risks: ${brief.kpis.openRisks}`,
    `- Decisions tracked: ${brief.kpis.decisionsTracked} (${brief.kpis.driftingDecisions} drifting)`,
    `- Open knowledge gaps: ${brief.kpis.knowledgeGaps}`,
    `- Uncorroborated single-source claims: ${brief.kpis.uncorroboratedClaims}`,
    `- Pending human reviews: ${brief.kpis.pendingReviews}`,
    "",
  ];

  if (stress) {
    lines.push(
      "## Pre-Mortem Simulation",
      `- Proposal: ${stress.proposal}`,
      `- Verdict: ${stress.verdict.toUpperCase()} (confidence ${stress.confidence}%)`,
      `- Assessment: ${stress.summary}`,
      "",
    );
    if (stress.conflicts.length) {
      lines.push("### Conflicting Memories");
      for (const c of stress.conflicts) {
        lines.push(`- [${c.brainName} | ${c.reason}] ${c.text}`);
      }
      lines.push("");
    }
    if (stress.recommendedNextSteps.length) {
      lines.push("### Recommended Next Steps");
      for (const step of stress.recommendedNextSteps) {
        lines.push(`- ${step}`);
      }
      lines.push("");
    }
  }

  lines.push("## Exposure & Attention Radar");
  if (!brief.exposureRadar.length) {
    lines.push("- No admitted brains in scope.");
  } else {
    for (const r of brief.exposureRadar) {
      lines.push(
        `- **${r.brainName}** (${r.severity.toUpperCase()}, exposure ${r.exposureScore}/100, health ${r.health}%): ${r.reasons.join("; ")}`,
      );
    }
  }
  lines.push("");

  lines.push("## Unresolved Truth Conflicts");
  if (!brief.truthConflicts.length) {
    lines.push("- Zero active truth conflicts detected.");
  } else {
    for (const c of brief.truthConflicts) {
      lines.push(
        `- **${c.brainName}** (${c.reason}, similarity ${Math.round(c.similarity * 100)}%)`,
      );
      lines.push(`  - Newer (${c.newer.validAt.slice(0, 10)}): ${c.newer.text}`);
      lines.push(`  - Older (${c.older.validAt.slice(0, 10)}): ${c.older.text}`);
    }
  }
  lines.push("");

  lines.push("## Strategic Risks");
  if (!brief.strategicRisks.length) {
    lines.push("- No open strategic risks recorded.");
  } else {
    for (const r of brief.strategicRisks) {
      const meta = [r.severity, r.status, r.owner ? `owner: ${r.owner}` : null]
        .filter(Boolean)
        .join(", ");
      lines.push(`- **${r.brainName}**: ${r.title}${meta ? ` (${meta})` : ""}`);
    }
  }
  lines.push("");

  lines.push("## Decision Ledger & Drift Watch");
  if (!brief.decisionLedger.length) {
    lines.push("- No decisions tracked yet.");
  } else {
    for (const d of brief.decisionLedger) {
      const driftNote = d.drift ? ` [DRIFT: ${d.driftReason ?? "review required"}]` : "";
      lines.push(`- **${d.title}** (${d.brainName}, ${d.recordedAt.slice(0, 10)})${driftNote}`);
    }
  }
  lines.push("");

  lines.push("## Blind Spots & Guardrails");
  lines.push(
    `- Standing directives: ${brief.guardrails.activeDirectives} | AI-restricted brains: ${brief.guardrails.aiRestrictedBrains} | NDA-scoped admitted brains: ${brief.guardrails.ndaScopedBrains}`,
  );
  for (const b of brief.blindSpots.slice(0, 6)) {
    lines.push(`- [${b.kind}] **${b.brainName}**: ${b.title} (${b.detail})`);
  }

  return lines.join("\n");
}

function verdictLabel(v: ExcomStressTestResult["verdict"]): string {
  if (v === "ready") return "Ready to ratify";
  if (v === "needs_alignment") return "Hold: needs alignment";
  return "Proceed with guardrails";
}

export function ExcomRoom() {
  const { say } = useApp();
  const brief = useApi(() => excomApi.brief("all", 10), [], { swrKey: "excom-brief" });

  const [tab, setTab] = useState<AgendaTab>("radar");
  const [proposal, setProposal] = useState("");
  const [scopeBrain, setScopeBrain] = useState("");
  const [asOf, setAsOf] = useState("");
  const [stressBusy, setStressBusy] = useState(false);
  const [stressErr, setStressErr] = useState<string | null>(null);
  const [stress, setStress] = useState<ExcomStressTestResult | null>(null);

  const [showDecide, setShowDecide] = useState(false);
  const [decBrain, setDecBrain] = useState("");
  const [decTitle, setDecTitle] = useState("");
  const [decText, setDecText] = useState("");
  const [decRationale, setDecRationale] = useState("");
  const [decOwner, setDecOwner] = useState("");
  const [decReviewDate, setDecReviewDate] = useState("");
  const [decAutoSupersede, setDecAutoSupersede] = useState(false);
  const [decBusy, setDecBusy] = useState(false);
  const [decErr, setDecErr] = useState<string | null>(null);

  const data = brief.data;
  const writableBrains = data?.guardrails.writableBrains ?? [];

  const runStressTest = async (overrideText?: string) => {
    const q = (overrideText ?? proposal).trim();
    if (q.length < 8) {
      setStressErr("Enter a clear decision proposal (at least 8 characters).");
      return;
    }
    setStressBusy(true);
    setStressErr(null);
    try {
      const res = await excomApi.stressTest({
        proposal: q,
        ...(scopeBrain ? { brainIds: [scopeBrain] } : {}),
        ...(asOf.trim() ? { asOf: asOf.trim() } : {}),
      });
      setStress(res);
    } catch (e) {
      setStressErr(e instanceof ApiError ? e.reason : "Could not run pre-mortem simulation.");
    } finally {
      setStressBusy(false);
    }
  };

  const openRatifyDrawer = (fromStress?: ExcomStressTestResult | null) => {
    if (!decBrain && writableBrains[0]) {
      setDecBrain(writableBrains[0].id);
    }
    if (fromStress) {
      setDecTitle(fromStress.proposal.slice(0, 96));
      setDecText(fromStress.proposal);
      setDecRationale(fromStress.summary);
      setDecAutoSupersede(fromStress.conflicts.length > 0);
    }
    setDecErr(null);
    setShowDecide(true);
  };

  const submitDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetBrain = decBrain || writableBrains[0]?.id || "";
    if (!targetBrain) {
      setDecErr("No writable brain is available for your role.");
      return;
    }
    if (decTitle.trim().length < 3 || decText.trim().length < 6) {
      setDecErr("Provide both a decision title and decision statement.");
      return;
    }
    setDecBusy(true);
    setDecErr(null);
    try {
      const res = await excomApi.recordDecision(
        {
          brainId: targetBrain,
          title: decTitle.trim(),
          decision: decText.trim(),
          ...(decRationale.trim() ? { rationale: decRationale.trim() } : {}),
          ...(decOwner.trim() ? { owner: decOwner.trim() } : {}),
          ...(decReviewDate.trim() ? { reviewDate: decReviewDate.trim() } : {}),
          autoSupersede: decAutoSupersede,
          tags: ["excom_room"],
        },
        makeIdemKey("excom"),
      );
      setShowDecide(false);
      setDecTitle("");
      setDecText("");
      setDecRationale("");
      setDecOwner("");
      setDecReviewDate("");
      clearResolveCache();
      swrInvalidate();
      brief.reload();
      say(`ExCom decision recorded in ${res.brainName}.`, {
        undoLabel: "Undo",
        undo: async () => {
          await memoryApi.archiveUnit(res.brainId, res.unit.id);
          clearResolveCache();
          swrInvalidate();
          brief.reload();
          say("Decision archived from Living Memory.");
        },
      });
    } catch (err) {
      setDecErr(err instanceof ApiError ? err.reason : "Could not record ExCom decision.");
    } finally {
      setDecBusy(false);
    }
  };

  const exportBoardPack = () => {
    if (!data) return;
    const md = buildBoardPackMarkdown(data, stress);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `excom-board-pack-${new Date().toISOString().slice(0, 10)}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    say("ExCom Board Pack exported as Markdown.");
  };

  const copyBoardPack = async () => {
    if (!data) return;
    const md = buildBoardPackMarkdown(data, stress);
    try {
      await navigator.clipboard.writeText(md);
      say("ExCom brief copied to clipboard.");
    } catch {
      say("Clipboard unavailable in this browser context.");
    }
  };

  return (
    <div className="page v4page ex-page" data-testid="excom-room">
      <header className="ex-head">
        <div>
          <span className="ex-eyebrow">
            <Scale size={14} aria-hidden /> Executive Decision Room
          </span>
          <h1>ExCom Decision Intelligence</h1>
          <p className="ex-sub">
            Cross-brain portfolio exposure, live truth conflicts, pre-mortem decision simulation,
            and audited decision drift tracking. Strictly scoped to your admitted brains.
          </p>
        </div>
        <div className="ex-head-actions">
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              clearResolveCache();
              swrInvalidate();
              brief.reload();
            }}
            disabled={brief.loading}
          >
            <RefreshCw size={14} aria-hidden /> Refresh
          </button>
          <button type="button" className="btn sm" onClick={copyBoardPack} disabled={!data}>
            <ClipboardCopy size={14} aria-hidden /> Copy brief
          </button>
          <button type="button" className="btn sm" onClick={exportBoardPack} disabled={!data}>
            <Download size={14} aria-hidden /> Export Board Pack
          </button>
          {writableBrains.length > 0 ? (
            <button type="button" className="btn sm primary" onClick={() => openRatifyDrawer(null)}>
              <Plus size={14} aria-hidden /> Record decision
            </button>
          ) : null}
        </div>
      </header>

      {brief.error ? <ErrorBox message={brief.error} onRetry={brief.reload} /> : null}

      {brief.loading && !data ? (
        <Skeleton n={4} />
      ) : data ? (
        <>
          {/* 1. BLUF Executive Strip */}
          <section className="ex-kpi-grid" aria-label="Executive BLUF metrics">
            <div className={`ex-kpi ${data.kpis.portfolioHealth >= 75 ? "good" : "warn"}`}>
              <span className="ex-kpi-val tabular-nums">{data.kpis.portfolioHealth}%</span>
              <span className="ex-kpi-lbl">Portfolio health</span>
              <span className="ex-kpi-meta tabular-nums">
                {data.kpis.brainsCount} admitted brains
              </span>
            </div>
            <div className={`ex-kpi ${data.kpis.exposedBrains > 0 ? "warn" : "good"}`}>
              <span className="ex-kpi-val tabular-nums">{data.kpis.exposedBrains}</span>
              <span className="ex-kpi-lbl">Exposed brains</span>
              <span className="ex-kpi-meta">Exposure score 35+</span>
            </div>
            <div className={`ex-kpi ${data.kpis.truthConflicts > 0 ? "danger" : "good"}`}>
              <span className="ex-kpi-val tabular-nums">{data.kpis.truthConflicts}</span>
              <span className="ex-kpi-lbl">Truth conflicts</span>
              <span className="ex-kpi-meta">Active contradictions</span>
            </div>
            <div className={`ex-kpi ${data.kpis.openRisks > 0 ? "warn" : "good"}`}>
              <span className="ex-kpi-val tabular-nums">{data.kpis.openRisks}</span>
              <span className="ex-kpi-lbl">Strategic risks</span>
              <span className="ex-kpi-meta tabular-nums">{data.kpis.pendingReviews} in review</span>
            </div>
            <div className={`ex-kpi ${data.kpis.driftingDecisions > 0 ? "warn" : "accent"}`}>
              <span className="ex-kpi-val tabular-nums">{data.kpis.decisionsTracked}</span>
              <span className="ex-kpi-lbl">Decisions tracked</span>
              <span className="ex-kpi-meta tabular-nums">
                {data.kpis.driftingDecisions} drifting
              </span>
            </div>
            <div className="ex-kpi">
              <span className="ex-kpi-val tabular-nums">
                {data.kpis.knowledgeGaps + data.kpis.uncorroboratedClaims}
              </span>
              <span className="ex-kpi-lbl">Blind spots</span>
              <span className="ex-kpi-meta tabular-nums">
                {data.kpis.knowledgeGaps} gaps · {data.kpis.uncorroboratedClaims} single-source
              </span>
            </div>
          </section>

          {/* 2. Interactive Decision Pre-Mortem Simulator */}
          <section className="ex-card ex-sim" aria-label="Decision pre-mortem simulator">
            <div className="ex-card-head">
              <div>
                <h2>
                  <FlaskConical size={18} aria-hidden /> Stress-Test a Decision (Pre-Mortem)
                </h2>
                <p className="ex-muted">
                  Test any proposed commitment against live cross-brain memory, active
                  contradictions, standing directives, open risks, and knowledge gaps before
                  ratifying.
                </p>
              </div>
              <div className="ex-presets">
                <button
                  type="button"
                  className="btn xs"
                  onClick={() => {
                    const text =
                      "Standardize enterprise tier-1 SLA at 45 days across EU client contracts";
                    setProposal(text);
                    void runStressTest(text);
                  }}
                >
                  <Sparkles size={12} aria-hidden /> Test SLA change
                </button>
                <button
                  type="button"
                  className="btn xs"
                  onClick={() => {
                    const text =
                      "Expand AI-assisted delivery playbooks across all active key accounts";
                    setProposal(text);
                    void runStressTest(text);
                  }}
                >
                  <Sparkles size={12} aria-hidden /> Test AI rollout
                </button>
              </div>
            </div>

            <form
              className="ex-sim-form"
              onSubmit={(ev) => {
                ev.preventDefault();
                void runStressTest();
              }}
            >
              <label className="sr-only" htmlFor="ex-proposal">
                Proposed executive decision
              </label>
              <textarea
                id="ex-proposal"
                className="ex-textarea"
                rows={2}
                placeholder="Describe a decision to stress-test (e.g. Commit 30-day delivery SLA on Tier-1 accounts, or adopt a new pricing floor)..."
                value={proposal}
                onChange={(e) => setProposal(e.target.value)}
              />
              <div className="ex-sim-controls">
                <select
                  aria-label="Brain scope"
                  className="ex-select"
                  value={scopeBrain}
                  onChange={(e) => setScopeBrain(e.target.value)}
                >
                  <option value="">All admitted brains ({data.kpis.brainsCount})</option>
                  {data.exposureRadar.map((b) => (
                    <option key={b.brainId} value={b.brainId}>
                      {b.brainName}
                    </option>
                  ))}
                </select>
                <input
                  type="date"
                  aria-label="As of date (bi-temporal)"
                  className="ex-input"
                  value={asOf}
                  onChange={(e) => setAsOf(e.target.value)}
                />
                <button type="submit" className="btn primary" disabled={stressBusy}>
                  {stressBusy ? "Simulating..." : "Run pre-mortem"}
                </button>
              </div>
            </form>

            {stressErr ? <p className="ex-err">{stressErr}</p> : null}

            {stress ? (
              <div className="ex-sim-result" data-testid="excom-stress-result">
                <div className={`ex-verdict ex-verdict-${stress.verdict}`}>
                  <div className="ex-verdict-main">
                    <span className="ex-verdict-badge">{verdictLabel(stress.verdict)}</span>
                    <strong className="tabular-nums">Confidence {stress.confidence}%</strong>
                    <span className="ex-muted tabular-nums">
                      {stress.brainsEvaluated.length} brains · {stress.latencyMs} ms
                    </span>
                  </div>
                  <p className="ex-verdict-summary">{stress.summary}</p>
                  <div className="ex-verdict-footer">
                    <ul className="ex-steps">
                      {stress.recommendedNextSteps.map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ul>
                    {writableBrains.length > 0 ? (
                      <button
                        type="button"
                        className="btn sm primary"
                        onClick={() => openRatifyDrawer(stress)}
                      >
                        <FileCheck2 size={14} aria-hidden /> Ratify &amp; record decision
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="ex-evidence-grid">
                  <div className="ex-ev-box">
                    <h3>
                      <ShieldAlert size={15} aria-hidden /> Contradicting memories (
                      {stress.conflicts.length})
                    </h3>
                    {stress.conflicts.length ? (
                      <ul className="ex-list">
                        {stress.conflicts.map((c) => (
                          <li key={c.unitId} className="ex-list-item ex-list-danger">
                            <div className="ex-item-top">
                              <span className="ex-chip danger">{c.reason}</span>
                              <Link to={`${brainLink(c.brainId)}?tab=memory`}>{c.brainName}</Link>
                              <span className="ex-muted tabular-nums">
                                {Math.round(c.similarity * 100)}% match
                              </span>
                            </div>
                            <p>{c.text}</p>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="ex-muted">Zero active memories contradict this proposal.</p>
                    )}
                  </div>

                  <div className="ex-ev-box">
                    <h3>
                      <CheckCircle2 size={15} aria-hidden /> Corroborating evidence (
                      {stress.supporting.length})
                    </h3>
                    {stress.supporting.length ? (
                      <ul className="ex-list">
                        {stress.supporting.slice(0, 5).map((s) => (
                          <li key={s.unitId} className="ex-list-item">
                            <div className="ex-item-top">
                              <span className="ex-chip">{s.bankType.replace("_", " ")}</span>
                              <Link to={`${brainLink(s.brainId)}?tab=memory`}>{s.brainName}</Link>
                              <span className="ex-muted tabular-nums">
                                proof {s.proofCount} · {s.arms.join("+")}
                              </span>
                            </div>
                            <p>{s.text}</p>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="ex-muted">No corroborating memories matched this topic yet.</p>
                    )}
                  </div>

                  <div className="ex-ev-box">
                    <h3>
                      <AlertTriangle size={15} aria-hidden /> Directives &amp; linked risks (
                      {stress.directives.length + stress.risks.length})
                    </h3>
                    {stress.directives.length || stress.risks.length ? (
                      <ul className="ex-list">
                        {stress.directives.map((d) => (
                          <li key={d.unitId} className="ex-list-item">
                            <div className="ex-item-top">
                              <span className="ex-chip accent">directive</span>
                              <span>{d.brainName}</span>
                            </div>
                            <p>{d.text}</p>
                          </li>
                        ))}
                        {stress.risks.map((r) => (
                          <li key={`${r.brainId}:${r.title}`} className="ex-list-item">
                            <div className="ex-item-top">
                              <span className="ex-chip warn">{r.severity ?? "risk"}</span>
                              <span>{r.brainName}</span>
                            </div>
                            <p>{r.title}</p>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="ex-muted">No active directives or linked wiki risks flagged.</p>
                    )}
                  </div>

                  <div className="ex-ev-box">
                    <h3>
                      <EyeOff size={15} aria-hidden /> Blind spots ({stress.blindSpots.length})
                    </h3>
                    {stress.blindSpots.length ? (
                      <ul className="ex-list">
                        {stress.blindSpots.map((b, i) => (
                          <li key={`${b.brainId}:${i}`} className="ex-list-item">
                            <div className="ex-item-top">
                              <span className="ex-chip">{b.kind.replace("_", " ")}</span>
                              <span>{b.brainName}</span>
                            </div>
                            <p>{b.text}</p>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="ex-muted">No open blind spots detected for this scope.</p>
                    )}
                  </div>
                </div>
              </div>
            ) : null}
          </section>

          {/* 3. Record Audited ExCom Decision Panel */}
          {showDecide ? (
            <section className="ex-card ex-decide" aria-label="Record ExCom decision">
              <div className="ex-card-head">
                <div>
                  <h2>
                    <FileCheck2 size={18} aria-hidden /> Record Audited ExCom Decision
                  </h2>
                  <p className="ex-muted">
                    Retains a high-confidence experience memory tagged <code>excom_decision</code>{" "}
                    with Memory Defense scanning, R-110/R-111 scrubbing, and an immutable audit
                    receipt.
                  </p>
                </div>
                <button type="button" className="btn xs" onClick={() => setShowDecide(false)}>
                  Cancel
                </button>
              </div>
              <form className="ex-decide-form" onSubmit={submitDecision}>
                <div className="ex-form-row">
                  <label>
                    Target brain
                    <select
                      className="ex-select"
                      value={decBrain || writableBrains[0]?.id || ""}
                      onChange={(e) => setDecBrain(e.target.value)}
                    >
                      {writableBrains.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.type})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Decision title
                    <input
                      className="ex-input"
                      type="text"
                      required
                      placeholder="e.g. Standardize EU data residency clause"
                      value={decTitle}
                      onChange={(e) => setDecTitle(e.target.value)}
                    />
                  </label>
                </div>
                <label>
                  Decision statement
                  <textarea
                    className="ex-textarea"
                    rows={3}
                    required
                    placeholder="Exact decision ratified by ExCom..."
                    value={decText}
                    onChange={(e) => setDecText(e.target.value)}
                  />
                </label>
                <div className="ex-form-row three">
                  <label>
                    Rationale (optional)
                    <input
                      className="ex-input"
                      type="text"
                      placeholder="Key trade-off or evidence basis"
                      value={decRationale}
                      onChange={(e) => setDecRationale(e.target.value)}
                    />
                  </label>
                  <label>
                    Executive sponsor / owner (optional)
                    <input
                      className="ex-input"
                      type="text"
                      placeholder="e.g. Delivery Leadership"
                      value={decOwner}
                      onChange={(e) => setDecOwner(e.target.value)}
                    />
                  </label>
                  <label>
                    Review date (optional)
                    <input
                      className="ex-input"
                      type="date"
                      value={decReviewDate}
                      onChange={(e) => setDecReviewDate(e.target.value)}
                    />
                  </label>
                </div>
                <label className="ex-check">
                  <input
                    type="checkbox"
                    checked={decAutoSupersede}
                    onChange={(e) => setDecAutoSupersede(e.target.checked)}
                  />
                  Automatically supersede directly conflicting older memories in this brain
                </label>
                {decErr ? <p className="ex-err">{decErr}</p> : null}
                <div className="ex-form-actions">
                  <button type="submit" className="btn primary" disabled={decBusy}>
                    {decBusy ? "Recording..." : "Ratify & record decision"}
                  </button>
                </div>
              </form>
            </section>
          ) : null}

          {/* 4. Decision Agenda Tabs */}
          <section className="ex-card" aria-label="ExCom decision agenda">
            <div className="ex-tabs" role="tablist" aria-label="ExCom agenda sections">
              {(
                [
                  ["radar", `Exposure Radar (${data.exposureRadar.length})`],
                  ["conflicts", `Truth Conflicts (${data.truthConflicts.length})`],
                  [
                    "risks",
                    `Risks & Commitments (${data.strategicRisks.length + data.openCommitments.length})`,
                  ],
                  ["decisions", `Decision Ledger (${data.decisionLedger.length})`],
                  ["blindspots", `Blind Spots & Guardrails (${data.blindSpots.length})`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  className={`ex-tab ${tab === id ? "active" : ""}`}
                  onClick={() => setTab(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            {tab === "radar" ? (
              data.exposureRadar.length ? (
                <div className="ex-radar-list">
                  {data.exposureRadar.map((r) => (
                    <div key={r.brainId} className="ex-radar-row">
                      <div className="ex-radar-main">
                        <div className="ex-item-top">
                          <span className={`ex-sev ex-sev-${r.severity}`}>{r.severity}</span>
                          <Link className="ex-brain-link" to={brainLink(r.brainId)}>
                            {r.brainName} <ArrowUpRight size={13} aria-hidden />
                          </Link>
                          <span className="ex-muted">{r.brainType}</span>
                        </div>
                        <p className="ex-muted">{r.reasons.join(" · ")}</p>
                      </div>
                      <div className="ex-radar-metrics tabular-nums">
                        <div className="ex-meter-wrap" title={`Exposure ${r.exposureScore}/100`}>
                          <div className="ex-meter-track">
                            <div
                              className={`ex-meter-fill ex-sev-${r.severity}`}
                              style={{ width: `${Math.max(4, r.exposureScore)}%` }}
                            />
                          </div>
                          <strong>{r.exposureScore}/100</strong>
                        </div>
                        <span className="ex-muted">
                          Health {r.health}% · {r.risks} risks · {r.conflicts} conflicts · {r.gaps}{" "}
                          gaps
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <Empty title="No admitted brains yet">
                  Create or join a brain to monitor portfolio exposure.
                </Empty>
              )
            ) : null}

            {tab === "conflicts" ? (
              data.truthConflicts.length ? (
                <ul className="ex-conflict-list">
                  {data.truthConflicts.map((c) => (
                    <li key={c.id} className="ex-conflict-card">
                      <div className="ex-item-top">
                        <GitCompare size={15} aria-hidden />
                        <strong>{c.brainName}</strong>
                        <span className="ex-chip danger">{c.reason}</span>
                        <span className="ex-muted tabular-nums">
                          {Math.round(c.similarity * 100)}% overlap
                        </span>
                        <Link
                          className="btn xs"
                          style={{ marginLeft: "auto" }}
                          to={`${brainLink(c.brainId)}?tab=memory`}
                        >
                          Resolve in Memory <ArrowUpRight size={12} aria-hidden />
                        </Link>
                      </div>
                      <div className="ex-conflict-pair">
                        <div className="ex-conflict-side newer">
                          <span className="ex-side-lbl tabular-nums">
                            Newer ({c.newer.validAt.slice(0, 10)} · proof {c.newer.proofCount})
                          </span>
                          <p>{c.newer.text}</p>
                        </div>
                        <div className="ex-conflict-side older">
                          <span className="ex-side-lbl tabular-nums">
                            Older ({c.older.validAt.slice(0, 10)} · proof {c.older.proofCount})
                          </span>
                          <p>{c.older.text}</p>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="Zero active truth conflicts">
                  Active memories across your admitted brains are internally consistent.
                </Empty>
              )
            ) : null}

            {tab === "risks" ? (
              <div className="ex-split">
                <div>
                  <h3 className="ex-subhead">Strategic risks ({data.strategicRisks.length})</h3>
                  {data.strategicRisks.length ? (
                    <ul className="ex-list">
                      {data.strategicRisks.map((r) => (
                        <li key={r.key} className="ex-list-item">
                          <div className="ex-item-top">
                            <span className="ex-chip warn">{r.severity ?? r.status}</span>
                            <Link to={brainLink(r.brainId)}>{r.brainName}</Link>
                            {r.owner ? <span className="ex-muted">Owner: {r.owner}</span> : null}
                            {r.due ? (
                              <span className="ex-muted tabular-nums">Due {r.due}</span>
                            ) : null}
                          </div>
                          <p>{r.title}</p>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="ex-muted">No open strategic risks recorded.</p>
                  )}
                </div>
                <div>
                  <h3 className="ex-subhead">Open commitments ({data.openCommitments.length})</h3>
                  {data.openCommitments.length ? (
                    <ul className="ex-list">
                      {data.openCommitments.map((c) => (
                        <li key={c.key} className="ex-list-item">
                          <div className="ex-item-top">
                            <span className="ex-chip accent">{c.status}</span>
                            <Link to={brainLink(c.brainId)}>{c.brainName}</Link>
                            {c.owner ? <span className="ex-muted">Owner: {c.owner}</span> : null}
                            {c.due ? (
                              <span className="ex-muted tabular-nums">Due {c.due}</span>
                            ) : null}
                          </div>
                          <p>{c.title}</p>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="ex-muted">No open commitments recorded.</p>
                  )}
                </div>
              </div>
            ) : null}

            {tab === "decisions" ? (
              data.decisionLedger.length ? (
                <ul className="ex-list">
                  {data.decisionLedger.map((d) => (
                    <li
                      key={`${d.source}:${d.id}`}
                      className={`ex-list-item ${d.drift ? "ex-list-danger" : ""}`}
                    >
                      <div className="ex-item-top">
                        <span className={`ex-chip ${d.drift ? "danger" : "accent"}`}>
                          {d.drift ? "DRIFT" : d.source}
                        </span>
                        <strong>{d.title}</strong>
                        <Link to={`${brainLink(d.brainId)}?tab=memory`}>{d.brainName}</Link>
                        <span className="ex-muted tabular-nums">
                          {d.recordedAt.slice(0, 10)} · {d.status}
                        </span>
                      </div>
                      <p>{d.text}</p>
                      {d.driftReason ? (
                        <p className="ex-drift-note">
                          <AlertTriangle size={13} aria-hidden /> {d.driftReason}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="No ExCom decisions recorded yet">
                  Use &ldquo;Record decision&rdquo; or run a pre-mortem simulation to start your
                  audited decision ledger.
                </Empty>
              )
            ) : null}

            {tab === "blindspots" ? (
              <div className="ex-blind-wrap">
                <div className="ex-guardrails-bar">
                  <span>
                    <ShieldCheck size={15} aria-hidden /> Standing directives:{" "}
                    <strong className="tabular-nums">{data.guardrails.activeDirectives}</strong>
                  </span>
                  <span>
                    AI-restricted admitted brains:{" "}
                    <strong className="tabular-nums">{data.guardrails.aiRestrictedBrains}</strong>
                  </span>
                  <span>
                    NDA-scoped admitted brains:{" "}
                    <strong className="tabular-nums">{data.guardrails.ndaScopedBrains}</strong>
                  </span>
                </div>
                {data.blindSpots.length ? (
                  <ul className="ex-list">
                    {data.blindSpots.map((b) => (
                      <li key={b.id} className="ex-list-item">
                        <div className="ex-item-top">
                          <span className="ex-chip">
                            {b.kind === "gap" ? "Unanswered gap" : "Single-source"}
                          </span>
                          <Link to={brainLink(b.brainId)}>{b.brainName}</Link>
                          <span className="ex-muted tabular-nums">{b.ageDays}d old</span>
                        </div>
                        <strong>{b.title}</strong>
                        <p className="ex-muted">{b.detail}</p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Empty title="Zero flagged blind spots">
                    Every open question is answered and claims are corroborated.
                  </Empty>
                )}
              </div>
            ) : null}
          </section>
        </>
      ) : null}
    </div>
  );
}
