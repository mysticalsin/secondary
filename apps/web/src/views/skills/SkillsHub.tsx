// /skills: Centralized Enterprise Skills Platform, Repetitive Use-Case Miner,
// Live Policy Drift Sync, Secure Remote MCP Hub, and SOUL RAG (275-App Enterprise Graph) Bridge.

import {
  AlertTriangle,
  Award,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Database,
  Download,
  FileCode2,
  GitBranch,
  Globe,
  Layers,
  Lock,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Zap,
} from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../../api";
import { Modal } from "../../components/Modal";
import { Await, Empty, ErrorBox } from "../../components/ui";
import { swrInvalidate } from "../../lib/swr";
import { ago } from "../../lib/time";
import { useApp } from "../../state";
import { useApi } from "../../useApi";
import {
  type SkillCategory,
  type SkillDetailResponse,
  type SkillExecuteResponse,
  type SkillRecordView,
  type SkillVisibility,
  skillsApi,
} from "../mcp/api";

type SkillsTab = "registry" | "suggestions" | "mcp" | "bridge";

function downloadFile(
  filename: string,
  content: string,
  mime = "text/markdown;charset=utf-8",
): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const SAMPLE_SOUL_APPS = [
  "Salesforce",
  "SharePoint",
  "Google Drive",
  "Confluence",
  "Jira",
  "Slack",
  "Notion",
  "SAP",
  "Workday",
  "ServiceNow",
  "Figma",
  "GitHub",
];

export function SkillsHub() {
  const { epoch, say, refreshSession } = useApp();
  const [tab, setTab] = useState<SkillsTab>("registry");
  const [deptFilter, setDeptFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Inspect / Publish modal
  const [detailModal, setDetailModal] = useState<SkillDetailResponse | null>(null);
  const [detailTab, setDetailTab] = useState<"skillmd" | "souljson" | "checks">("skillmd");
  const [publishVis, setPublishVis] = useState<SkillVisibility>("department_private");

  // Simulate MCP Execution modal
  const [execTarget, setExecTarget] = useState<SkillRecordView | null>(null);
  const [execTask, setExecTask] = useState(
    "Draft a sovereign EU DORA RFP response for a Tier-1 bank modernization priced at 450k EUR with a 25-day SLA.",
  );
  const [execClient, setExecClient] = useState("claude-enterprise-mcp");
  const [execResult, setExecResult] = useState<SkillExecuteResponse | null>(null);
  const [execRunning, setExecRunning] = useState(false);

  // Custom Repetitive Use-Case Miner form
  const [mineBrain, setMineBrain] = useState<string>("c_bid");
  const [mineTitle, setMineTitle] = useState("");
  const [mineCategory, setMineCategory] = useState<SkillCategory>("rfp_bid");
  const [mineSummary, setMineSummary] = useState("");
  const [mineInstructions, setMineInstructions] = useState("");
  const [mining, setMining] = useState(false);

  // Inbound SOUL RAG & 275-App Enterprise Graph Bridge form
  const [soulBrain, setSoulBrain] = useState<string>("c_bid");
  const [soulApp, setSoulApp] = useState<string>("SharePoint");
  const [soulTitle, setSoulTitle] = useState("Q1 Enterprise Brand & Sovereign RFP Clause Update");
  const [soulContent, setSoulContent] = useState(
    "All EU Tier-1 sovereign RFP proposals must highlight Frankfurt dual-zone DORA compliance, enforce the 485k EUR minimum modernization floor, and apply the approved Rain Enterprise editorial voice.",
  );
  const [soulGroups, setSoulGroups] = useState("entra:dept-bid-presales, google:bid-stewards");
  const [soulAutoMine, setSoulAutoMine] = useState(true);
  const [soulIngesting, setSoulIngesting] = useState(false);
  const [soulIngestOut, setSoulIngestOut] = useState<{
    memoryUnitId: string;
    skillName: string | null;
  } | null>(null);

  // Admin Platform Settings form
  const [soulWebhookInput, setSoulWebhookInput] = useState("");
  const [savingConfig, setSavingConfig] = useState(false);

  const reg = useApi(() => skillsApi.registry(), [epoch], {
    swrKey: `${epoch}:skills:registry`,
  });

  const refreshAll = () => {
    swrInvalidate(`${epoch}:skills:registry`);
    reg.reload();
  };

  const data = reg.data;

  const filteredSkills = useMemo(() => {
    const list = data?.skills ?? [];
    const qLower = query.trim().toLowerCase();
    return list.filter((sk) => {
      if (tab === "registry" && sk.status !== "published") return false;
      if (tab === "suggestions" && sk.status !== "suggested") return false;
      if (deptFilter !== "all" && sk.departmentId !== deptFilter) return false;
      if (qLower) {
        const hay =
          `${sk.name} ${sk.slug} ${sk.summary} ${sk.departmentLabel} ${sk.rainmakerName} ${sk.repetitiveSignal.useCaseTitle}`.toLowerCase();
        if (!hay.includes(qLower)) return false;
      }
      return true;
    });
  }, [data?.skills, tab, deptFilter, query]);

  const openDetail = async (sk: SkillRecordView) => {
    setErr(null);
    setBusyId(sk.id);
    try {
      const res = await skillsApi.detail(sk.departmentId, sk.id);
      setDetailModal(res);
      setDetailTab("skillmd");
      setPublishVis(res.skill.visibility);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Could not load skill package");
    } finally {
      setBusyId(null);
    }
  };

  const handlePublish = async (sk: SkillRecordView, visibility?: SkillVisibility) => {
    setErr(null);
    setBusyId(sk.id);
    try {
      const res = await skillsApi.publish(sk.departmentId, sk.id, {
        visibility: visibility ?? sk.visibility,
      });
      say(`Published "${res.skill.name}" v${res.skill.version} to Central MCP & SOUL Registry`);
      setDetailModal(null);
      refreshAll();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Could not publish skill");
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncDrift = async (sk: SkillRecordView) => {
    setErr(null);
    setBusyId(sk.id);
    try {
      const res = await skillsApi.syncDrift(sk.departmentId, sk.id);
      say(`Synced "${res.skill.name}" to v${res.skill.version} and cleared policy drift`);
      setDetailModal(null);
      refreshAll();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Could not sync skill drift");
    } finally {
      setBusyId(null);
    }
  };

  const handleArchive = async (sk: SkillRecordView) => {
    setErr(null);
    setBusyId(sk.id);
    try {
      await skillsApi.archive(sk.departmentId, sk.id);
      say(`Archived "${sk.name}"`);
      setDetailModal(null);
      refreshAll();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Could not archive skill");
    } finally {
      setBusyId(null);
    }
  };

  const handleExecute = async (e: FormEvent) => {
    e.preventDefault();
    if (!execTarget || !execTask.trim()) return;
    setExecRunning(true);
    setErr(null);
    try {
      const res = await skillsApi.execute(execTarget.departmentId, execTarget.id, {
        task: execTask.trim(),
        agentClient: execClient.trim() || "claude-enterprise-mcp",
      });
      setExecResult(res);
      say(
        `Executed "${execTarget.name}" (${res.preflight.passed ? "All guardrails passed" : "Guardrail warnings surfaced"})`,
      );
      refreshAll();
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Execution failed");
    } finally {
      setExecRunning(false);
    }
  };

  const handleMineSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setMining(true);
    setErr(null);
    try {
      const targetBrain = mineBrain || data?.departments[0]?.id || "c_bid";
      const res = await skillsApi.mine(
        targetBrain,
        mineTitle.trim()
          ? {
              useCaseTitle: mineTitle.trim(),
              category: mineCategory,
              summary: mineSummary.trim() || undefined,
              instructions: mineInstructions.trim() || undefined,
            }
          : {},
      );
      if (res.createdCount > 0) {
        say(`Mined ${res.createdCount} new skill suggestion(s) from ${targetBrain}`);
        setMineTitle("");
        setMineSummary("");
        setMineInstructions("");
        setTab("suggestions");
      } else {
        say(
          "Department brain already mined; enter a custom repetitive workflow to draft a new skill",
        );
      }
      refreshAll();
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Skill mining failed");
    } finally {
      setMining(false);
    }
  };

  const handleSoulIngest = async (e: FormEvent) => {
    e.preventDefault();
    setSoulIngesting(true);
    setErr(null);
    setSoulIngestOut(null);
    try {
      const targetBrain = soulBrain || data?.departments[0]?.id || "c_bid";
      const res = await skillsApi.soulIngest(targetBrain, {
        sourceApp: soulApp,
        title: soulTitle.trim(),
        content: soulContent.trim(),
        sourceAclGroups: soulGroups
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        autoMine: soulAutoMine,
      });
      setSoulIngestOut({
        memoryUnitId: res.memoryUnitId,
        skillName: res.suggestedSkill?.name ?? null,
      });
      say(
        res.suggestedSkill
          ? `Ingested from ${soulApp} and drafted skill suggestion "${res.suggestedSkill.name}"`
          : `Ingested grounded SOUL knowledge from ${soulApp} into ${targetBrain}`,
      );
      refreshAll();
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "SOUL RAG ingest failed");
    } finally {
      setSoulIngesting(false);
    }
  };

  const handleToggleIsolation = async () => {
    if (!data?.platform.canAdminConfig) return;
    setSavingConfig(true);
    setErr(null);
    try {
      const next = !data.platform.strictDepartmentIsolation;
      await skillsApi.updateConfig({ strictDepartmentIsolation: next });
      say(`Strict Department-Only Isolation is now ${next ? "ON" : "OFF"}`);
      refreshSession();
      refreshAll();
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Could not update isolation policy");
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSaveSoulUrl = async (e: FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setErr(null);
    try {
      await skillsApi.updateConfig({
        soulPlatformUrl: soulWebhookInput.trim() || null,
      });
      say(
        soulWebhookInput.trim()
          ? "Saved external SOUL / Rain Skills Platform push endpoint"
          : "Switched to built-in Secondary Central MCP hosting",
      );
      refreshAll();
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Invalid HTTPS URL (private hosts blocked)");
    } finally {
      setSavingConfig(false);
    }
  };

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      say(`Copied ${label}`);
    } catch {
      say("Clipboard blocked by browser");
    }
  };

  const mcpSnippet = data
    ? JSON.stringify(
        {
          mcpServers: {
            "secondary-skills-platform": {
              url: data.platform.mcpEndpoint,
              auth: "oauth2-pkce",
              tools: data.platform.mcpTools,
            },
          },
        },
        null,
        2,
      )
    : "";

  return (
    <div className="page v4page skills-page">
      <section className="skills-hero">
        <div className="skills-hero-copy">
          <h1>
            <Sparkles size={22} aria-hidden /> Enterprise Skills Platform &amp; MCP Hub
          </h1>
          <p>
            Turns repetitive department use cases (RFP answers, brand checks, architecture reviews,
            contract margin audits) from your Second Brain &amp; SOUL Enterprise Graph into
            governed, versioned skills centralized over secure OAuth MCP for every LLM and agent.
          </p>
        </div>
        <div className="skills-hero-actions">
          <button
            type="button"
            className="btn soft"
            onClick={() => refreshAll()}
            disabled={reg.loading}
          >
            <RefreshCw size={14} aria-hidden /> Refresh
          </button>
          <button type="button" className="btn primary" onClick={() => setTab("suggestions")}>
            <Zap size={14} aria-hidden /> Mine Repetitive Use Cases
          </button>
        </div>
      </section>

      {err ? <ErrorBox message={err} onRetry={() => setErr(null)} /> : null}

      <Await state={reg}>
        {(d) => (
          <>
            <div className="skills-isolation-bar" role="status">
              <div className="skills-isolation-left">
                <ShieldCheck size={17} aria-hidden />
                <strong>
                  {d.summary.strictDepartmentIsolation
                    ? "Strict Department-Only Isolation Active"
                    : "Standard Directory Mode"}
                </strong>
                <span>
                  Visible strictly to your {d.summary.admittedDepartments} authorized department
                  brain(s). Other departments and unadmitted NDA accounts remain invisible across
                  UI, API, and MCP.
                </span>
              </div>
              {d.platform.canAdminConfig ? (
                <button
                  type="button"
                  className="btn soft"
                  disabled={savingConfig}
                  onClick={handleToggleIsolation}
                >
                  <Lock size={13} aria-hidden />
                  {d.platform.strictDepartmentIsolation
                    ? "Strict Isolation: ON"
                    : "Enable Strict Isolation"}
                </button>
              ) : null}
            </div>

            <section className="skills-kpis" aria-label="Skills Platform Metrics">
              <div className="skills-kpi">
                <span className="skills-kpi-label">Centralized Skills (MCP Live)</span>
                <span className="skills-kpi-val">{d.summary.published}</span>
                <span className="skills-kpi-sub">
                  Accessible to Claude, ChatGPT, Gemini, Cursor &amp; Copilot via OAuth MCP
                </span>
              </div>
              <div className="skills-kpi">
                <span className="skills-kpi-label">Mined Suggestions</span>
                <span className="skills-kpi-val">{d.summary.suggested}</span>
                <span className="skills-kpi-sub">
                  Repetitive use cases awaiting human Rainmaker steward approval
                </span>
              </div>
              <div className="skills-kpi">
                <span className="skills-kpi-label">Est. Team Hours Saved / Wk</span>
                <span className="skills-kpi-val">{d.summary.weeklyHoursSaved}h</span>
                <span className="skills-kpi-sub">
                  {d.summary.totalInvocations} grounded agent executions recorded
                </span>
              </div>
              <div className="skills-kpi">
                <span className="skills-kpi-label">Live Policy Drift Guard</span>
                <span className="skills-kpi-val">
                  {d.summary.drifted === 0 ? "0 Drifted" : `${d.summary.drifted} Drift Alert`}
                </span>
                <span className="skills-kpi-sub">
                  Provenance-linked to wiki revisions &amp; Standing Directives
                </span>
              </div>
            </section>

            <div className="skills-toolbar">
              <div className="skills-tabs" role="tablist" aria-label="Skills Platform sections">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "registry"}
                  className={`skills-tab${tab === "registry" ? " active" : ""}`}
                  onClick={() => setTab("registry")}
                >
                  <CheckCircle2 size={14} aria-hidden /> Centralized Registry ({d.summary.published}
                  )
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "suggestions"}
                  className={`skills-tab${tab === "suggestions" ? " active" : ""}`}
                  onClick={() => setTab("suggestions")}
                >
                  <Sparkles size={14} aria-hidden /> Skill Suggestions ({d.summary.suggested})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "mcp"}
                  className={`skills-tab${tab === "mcp" ? " active" : ""}`}
                  onClick={() => setTab("mcp")}
                >
                  <Terminal size={14} aria-hidden /> Secure MCP &amp; Agents
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "bridge"}
                  className={`skills-tab${tab === "bridge" ? " active" : ""}`}
                  onClick={() => setTab("bridge")}
                >
                  <Database size={14} aria-hidden /> SOUL RAG &amp; 275-App Bridge
                </button>
              </div>

              {tab === "registry" || tab === "suggestions" ? (
                <div className="skills-filters">
                  <select
                    aria-label="Filter by department"
                    value={deptFilter}
                    onChange={(e) => setDeptFilter(e.target.value)}
                  >
                    <option value="all">All my departments ({d.departments.length})</option>
                    {d.departments.map((dep) => (
                      <option key={dep.id} value={dep.id}>
                        {dep.label} ({dep.publishedCount + dep.suggestedCount})
                      </option>
                    ))}
                  </select>
                  <input
                    type="search"
                    placeholder="Filter skills, Rainmaker, use case..."
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    aria-label="Search skills"
                  />
                </div>
              ) : null}
            </div>

            {tab === "registry" ? (
              filteredSkills.length ? (
                <section className="skills-grid" aria-label="Published Centralized Skills">
                  {filteredSkills.map((sk) => (
                    <article
                      key={sk.id}
                      className={`skills-card${sk.drift.drifted ? " drifted" : ""}`}
                    >
                      <div className="skills-card-top">
                        <div>
                          <div className="skills-badges" style={{ marginBottom: 6 }}>
                            <span className="skills-pill live">
                              <CheckCircle2 size={11} aria-hidden /> Live MCP v{sk.version}
                            </span>
                            <span className="skills-pill private">
                              {sk.visibility === "company_approved" ? (
                                <>
                                  <Globe size={11} aria-hidden /> Company Approved
                                </>
                              ) : (
                                <>
                                  <Lock size={11} aria-hidden /> {sk.departmentLabel} Only
                                </>
                              )}
                            </span>
                            {sk.drift.drifted ? (
                              <span className="skills-pill drift">
                                <AlertTriangle size={11} aria-hidden /> Policy Drift
                              </span>
                            ) : null}
                          </div>
                          <h3 className="skills-card-title">{sk.name}</h3>
                        </div>
                        <span className="skills-pill" title="Repetitive Use-Case Impact Score">
                          Impact {sk.impactScore}
                        </span>
                      </div>

                      <p className="skills-card-summary">{sk.summary}</p>

                      {sk.drift.drifted && sk.drift.summary ? (
                        <div className="beacon-inline-alert">
                          <strong>Source knowledge changed since v{sk.version}</strong>
                          <span>{sk.drift.summary}</span>
                        </div>
                      ) : null}

                      <div className="skills-signal-box">
                        <div>
                          <strong>Repetitive use case:</strong> {sk.repetitiveSignal.useCaseTitle}
                        </div>
                        <div className="skills-meta-row">
                          <span>~{sk.repetitiveSignal.weeklyHoursSaved}h/wk saved</span>
                          <span>{sk.invocations} MCP/agent runs</span>
                          <span>{sk.evalChecks.length} eval guardrails</span>
                        </div>
                      </div>

                      <div className="skills-badges">
                        <span className="skills-pill rainmaker">
                          <Award size={11} aria-hidden /> Rainmaker: {sk.rainmakerName}
                        </span>
                        <span className="skills-pill">
                          {sk.provenance.memoryDefenseClean ? "Memory Defense Clean" : "Scrubbed"}
                        </span>
                      </div>

                      <div className="skills-card-actions">
                        <button
                          type="button"
                          className="btn primary"
                          onClick={() => {
                            setExecTarget(sk);
                            setExecResult(null);
                          }}
                        >
                          <Play size={13} aria-hidden /> Test MCP Run
                        </button>
                        <button
                          type="button"
                          className="btn soft"
                          disabled={busyId === sk.id}
                          onClick={() => openDetail(sk)}
                        >
                          <FileCode2 size={13} aria-hidden /> Inspect SKILL.md
                        </button>
                        {sk.drift.drifted && sk.canDecide ? (
                          <button
                            type="button"
                            className="btn soft"
                            disabled={busyId === sk.id}
                            onClick={() => handleSyncDrift(sk)}
                          >
                            <GitBranch size={13} aria-hidden /> Sync Drift
                          </button>
                        ) : null}
                      </div>
                    </article>
                  ))}
                </section>
              ) : (
                <Empty title="No published skills match this filter">
                  Approve a mined suggestion from the Skill Suggestions tab to make it live over MCP
                  for your department.
                </Empty>
              )
            ) : null}

            {tab === "suggestions" ? (
              <div
                className="skills-two-col"
                style={{ gridTemplateColumns: "minmax(320px, 2fr) minmax(300px, 1fr)" }}
              >
                <div className="skills-grid" style={{ gridTemplateColumns: "1fr" }}>
                  {filteredSkills.length ? (
                    filteredSkills.map((sk) => (
                      <article key={sk.id} className="skills-card">
                        <div className="skills-card-top">
                          <div>
                            <div className="skills-badges" style={{ marginBottom: 6 }}>
                              <span className="skills-pill suggested">
                                <Sparkles size={11} aria-hidden /> Suggested Skill
                              </span>
                              <span className="skills-pill private">
                                <Lock size={11} aria-hidden /> {sk.departmentLabel}
                              </span>
                              <span className="skills-pill rainmaker">
                                <Award size={11} aria-hidden /> Owner: {sk.rainmakerName}
                              </span>
                            </div>
                            <h3 className="skills-card-title">{sk.name}</h3>
                          </div>
                          <span className="skills-pill">Impact {sk.impactScore}/100</span>
                        </div>

                        <p className="skills-card-summary">{sk.summary}</p>

                        <div className="skills-signal-box">
                          <div>
                            <strong>Why suggested:</strong> {sk.repetitiveSignal.evidenceSummary}
                          </div>
                          <div className="skills-meta-row">
                            <span>{sk.repetitiveSignal.occurrences} recurring signals</span>
                            <span>Est. {sk.repetitiveSignal.weeklyHoursSaved}h/wk saved</span>
                            <span>{sk.evalChecks.length} compliance eval checks</span>
                          </div>
                          {sk.repetitiveSignal.sourceApps.length ? (
                            <div className="skills-badges">
                              {sk.repetitiveSignal.sourceApps.slice(0, 5).map((app) => (
                                <span key={app} className="skills-pill">
                                  {app}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>

                        <div className="skills-card-actions">
                          {sk.canDecide ? (
                            <button
                              type="button"
                              className="btn primary"
                              disabled={busyId === sk.id}
                              onClick={() => handlePublish(sk)}
                            >
                              <Check size={13} aria-hidden /> Approve &amp; Publish to MCP + SOUL
                            </button>
                          ) : (
                            <span className="muted small">Steward review required to publish</span>
                          )}
                          <button
                            type="button"
                            className="btn soft"
                            disabled={busyId === sk.id}
                            onClick={() => openDetail(sk)}
                          >
                            <FileCode2 size={13} aria-hidden /> Review SKILL.md
                          </button>
                          {sk.canDecide ? (
                            <button
                              type="button"
                              className="btn soft"
                              disabled={busyId === sk.id}
                              onClick={() => handleArchive(sk)}
                            >
                              <Trash2 size={13} aria-hidden /> Dismiss
                            </button>
                          ) : null}
                        </div>
                      </article>
                    ))
                  ) : (
                    <Empty title="All mined suggestions are reviewed">
                      Use the Repetitive Use-Case Miner panel on the right to scan a department
                      brain or propose a new workflow skill.
                    </Empty>
                  )}
                </div>

                <aside className="skills-panel">
                  <h2>
                    <Zap size={16} aria-hidden /> Repetitive Use-Case Skill Miner
                  </h2>
                  <p className="muted small" style={{ margin: 0 }}>
                    Scan any authorized department brain&apos;s wiki pages, Standing Directives,
                    Living Memory, Knowledge Gaps, and Agent Beacon traces to compile a governed
                    skill suggestion.
                  </p>
                  <form className="skills-form" onSubmit={handleMineSubmit}>
                    <label>
                      Department Brain
                      <select value={mineBrain} onChange={(e) => setMineBrain(e.target.value)}>
                        {d.departments
                          .filter((dep) => dep.canContribute)
                          .map((dep) => (
                            <option key={dep.id} value={dep.id}>
                              {dep.label} ({dep.id})
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Repetitive Use Case Title (optional, leave blank to auto-mine)
                      <input
                        type="text"
                        placeholder="e.g. Sovereign RFP Security Questionnaire Responder"
                        value={mineTitle}
                        onChange={(e) => setMineTitle(e.target.value)}
                      />
                    </label>
                    <label>
                      Category
                      <select
                        value={mineCategory}
                        onChange={(e) => setMineCategory(e.target.value as SkillCategory)}
                      >
                        <option value="rfp_bid">RFP &amp; Bid Response</option>
                        <option value="brand_marketing">Brand &amp; Marketing</option>
                        <option value="engineering">Engineering &amp; Cloud</option>
                        <option value="legal_compliance">Legal &amp; Compliance</option>
                        <option value="finance_ops">Finance &amp; Margin Ops</option>
                        <option value="delivery">Delivery &amp; SLA Ops</option>
                        <option value="sales">Enterprise Sales</option>
                        <option value="hr_people">HR &amp; People Ops</option>
                        <option value="security">Security &amp; Zero-Trust</option>
                        <option value="workflow">General Department Workflow</option>
                      </select>
                    </label>
                    <label>
                      Impact Summary (optional)
                      <input
                        type="text"
                        placeholder="What repetitive effort does this skill eliminate?"
                        value={mineSummary}
                        onChange={(e) => setMineSummary(e.target.value)}
                      />
                    </label>
                    <label>
                      Key Steps / Brand Rules (optional)
                      <textarea
                        rows={4}
                        placeholder="1. Enforce EU DORA hosting&#10;2. Apply Rain Enterprise palette&#10;3. Check 485k EUR pricing floor"
                        value={mineInstructions}
                        onChange={(e) => setMineInstructions(e.target.value)}
                      />
                    </label>
                    <button type="submit" className="btn primary" disabled={mining}>
                      <Sparkles size={14} aria-hidden />{" "}
                      {mining ? "Mining department brain..." : "Mine & Draft Skill Suggestion"}
                    </button>
                  </form>
                </aside>
              </div>
            ) : null}

            {tab === "mcp" ? (
              <div className="skills-two-col">
                <section className="skills-panel">
                  <h2>
                    <Terminal size={16} aria-hidden /> Centralized Secure MCP Server
                  </h2>
                  <p className="muted small" style={{ margin: 0 }}>
                    Connect Claude, ChatGPT, Gemini, Cursor, Windsurf, or M365 Copilot to one
                    OAuth-secured MCP endpoint. Every tool call inherits the signed-in
                    employee&apos;s exact department permissions and fails closed across department
                    walls.
                  </p>
                  <pre className="beacon-pre">{mcpSnippet}</pre>
                  <div className="skills-card-actions" style={{ borderTop: "none", paddingTop: 0 }}>
                    <button
                      type="button"
                      className="btn soft"
                      onClick={() => copyText("MCP configuration JSON", mcpSnippet)}
                    >
                      <ClipboardCopy size={13} aria-hidden /> Copy MCP Config
                    </button>
                    <button
                      type="button"
                      className="btn soft"
                      onClick={() => copyText("MCP URL", d.platform.mcpEndpoint)}
                    >
                      <ClipboardCopy size={13} aria-hidden /> Copy Endpoint URL
                    </button>
                  </div>
                  <h3>4 Department-Scoped Skill MCP Tools</h3>
                  <ul className="skills-check-list">
                    <li className="skills-check-item">
                      <code>skills_registry</code>
                      <span>
                        Lists published &amp; suggested skills strictly within the caller&apos;s
                        admitted departments + approved Company Global skills.
                      </span>
                    </li>
                    <li className="skills-check-item">
                      <code>skills_get</code>
                      <span>
                        Returns full <code>SKILL.md</code>, compliance <code>evalChecks</code>, live
                        drift status, and signed <code>soul.skill.v1</code> manifest.
                      </span>
                    </li>
                    <li className="skills-check-item">
                      <code>skills_execute</code>
                      <span>
                        Grounds any LLM task with live directives, recalled department Living
                        Memory, preflight compliance checks, and anonymized ROI logging.
                      </span>
                    </li>
                    <li className="skills-check-item">
                      <code>skills_suggest</code>
                      <span>
                        Lets agents propose a repetitive workflow into the human steward review
                        queue. Agents can NEVER self-publish (interactive human gate enforced).
                      </span>
                    </li>
                  </ul>
                </section>

                <section className="skills-panel">
                  <h2>
                    <Layers size={16} aria-hidden /> Recent Agent Executions &amp; Impact Receipts
                  </h2>
                  <p className="muted small" style={{ margin: 0 }}>
                    Tracks skill reuse and guardrail compliance without individual employee
                    surveillance scoring.
                  </p>
                  {d.recentRuns.length ? (
                    <ul className="skills-check-list">
                      {d.recentRuns.slice(0, 12).map((run) => (
                        <li
                          key={run.id}
                          className={`skills-check-item${run.evalPassed ? "" : " warn"}`}
                        >
                          <div style={{ flex: 1 }}>
                            <div className="skills-badges" style={{ marginBottom: 4 }}>
                              <strong>{run.skillName}</strong>
                              <span className="skills-pill">{run.departmentLabel}</span>
                              <span className="skills-pill">{run.channel}</span>
                              <span className="skills-pill">{run.agentClient}</span>
                              {!run.evalPassed ? (
                                <span className="skills-pill drift">Guardrail Flagged</span>
                              ) : null}
                            </div>
                            <div className="muted small">
                              {run.taskSummary} · {ago(new Date(run.createdAt).toISOString())}
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <Empty title="No skill runs recorded yet">
                      Click &ldquo;Test MCP Run&rdquo; on any published skill or invoke{" "}
                      <code>skills_execute</code> from your connected MCP client.
                    </Empty>
                  )}
                </section>
              </div>
            ) : null}

            {tab === "bridge" ? (
              <div className="skills-two-col">
                <section className="skills-panel">
                  <h2>
                    <Database size={16} aria-hidden /> Inbound SOUL RAG &amp; 275-App Enterprise
                    Graph Bridge
                  </h2>
                  <p className="muted small" style={{ margin: 0 }}>
                    Ingest grounded documents and relationship signals from SOUL&apos;s 275
                    enterprise app connectors (SharePoint, Google Drive, Salesforce, Jira,
                    Confluence, Slack, SAP, Workday) straight into the matching isolated department
                    brain while preserving source permissions and auto-drafting skills.
                  </p>
                  <div className="skills-badges">
                    <span className="skills-pill live">275 Enterprise Apps Ready</span>
                    <span className="skills-pill live">M365 Entra Group-ACL Verified</span>
                    <span className="skills-pill live">EU Sovereign DO</span>
                    <span className="skills-pill">Google Workspace OIDC / Shared Drives Ready</span>
                  </div>
                  <form className="skills-form" onSubmit={handleSoulIngest}>
                    <label>
                      Target Isolated Department Brain
                      <select value={soulBrain} onChange={(e) => setSoulBrain(e.target.value)}>
                        {d.departments
                          .filter((dep) => dep.canContribute)
                          .map((dep) => (
                            <option key={dep.id} value={dep.id}>
                              {dep.label} ({dep.id})
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      SOUL Enterprise Graph Source Application (275 supported)
                      <select value={soulApp} onChange={(e) => setSoulApp(e.target.value)}>
                        {SAMPLE_SOUL_APPS.map((a) => (
                          <option key={a} value={a}>
                            {a}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Knowledge / Process Title
                      <input
                        type="text"
                        required
                        value={soulTitle}
                        onChange={(e) => setSoulTitle(e.target.value)}
                      />
                    </label>
                    <label>
                      Grounded Content &amp; Process Knowledge (Memory Defense scrubbed on ingress)
                      <textarea
                        rows={4}
                        required
                        value={soulContent}
                        onChange={(e) => setSoulContent(e.target.value)}
                      />
                    </label>
                    <label>
                      Preserved Source ACL Security Groups (Entra / Google Groups)
                      <input
                        type="text"
                        value={soulGroups}
                        onChange={(e) => setSoulGroups(e.target.value)}
                      />
                    </label>
                    <label style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <input
                        type="checkbox"
                        checked={soulAutoMine}
                        onChange={(e) => setSoulAutoMine(e.target.checked)}
                      />
                      Auto-draft a Skill Suggestion from this SOUL knowledge
                    </label>
                    <button type="submit" className="btn primary" disabled={soulIngesting}>
                      <Send size={14} aria-hidden />{" "}
                      {soulIngesting
                        ? "Ingesting via SOUL Bridge..."
                        : "Ingest into Department Brain & Mine Skill"}
                    </button>
                  </form>
                  {soulIngestOut ? (
                    <div className="skills-signal-box">
                      <strong>
                        Stored in Living Memory (<code>{soulIngestOut.memoryUnitId}</code>)
                      </strong>
                      {soulIngestOut.skillName ? (
                        <span>
                          Drafted Skill Suggestion: <strong>{soulIngestOut.skillName}</strong>{" "}
                          (ready for steward approval in the Suggestions tab).
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </section>

                <section className="skills-panel">
                  <h2>
                    <Globe size={16} aria-hidden /> Outbound SOUL / Rain Skills Platform Push
                  </h2>
                  <p className="muted small" style={{ margin: 0 }}>
                    Every approved skill is hosted live on Secondary&apos;s Central OAuth MCP server
                    immediately AND can push signed <code>soul.skill.v1</code> packages with live
                    drift callbacks to your external SOUL Skills Platform API.
                  </p>
                  <div className="skills-signal-box">
                    <div>
                      <strong>Active Bridge Mode:</strong>{" "}
                      {d.platform.soulBridgeMode === "hybrid_remote_and_mcp"
                        ? `Hybrid Remote Push (${d.platform.soulPlatformUrl}) + Central MCP`
                        : "Central OAuth MCP Ready (configure optional HTTPS webhook below)"}
                    </div>
                    <div>
                      <strong>Signed Contract:</strong> <code>POST /v1/reservoir/skills</code> (
                      <code>soul.skill.v1</code> + <code>X-Soul-Signature: sha256=...</code>)
                    </div>
                    <div>
                      <strong>Inbound RAG Endpoint:</strong>{" "}
                      <code>POST /v1/brains/:deptId/soul/ingest</code>
                    </div>
                  </div>
                  {d.platform.canAdminConfig ? (
                    <form className="skills-form" onSubmit={handleSaveSoulUrl}>
                      <label>
                        External SOUL Skills Platform Base URL (HTTPS only)
                        <input
                          type="url"
                          placeholder={
                            d.platform.soulPlatformUrl || "https://skills.soul-platform.example"
                          }
                          value={soulWebhookInput}
                          onChange={(e) => setSoulWebhookInput(e.target.value)}
                        />
                      </label>
                      <button type="submit" className="btn soft" disabled={savingConfig}>
                        {savingConfig ? "Saving..." : "Save SOUL Push Endpoint"}
                      </button>
                    </form>
                  ) : (
                    <p className="muted small">
                      Only Platform Admins can change the outbound SOUL webhook target or tenant
                      department isolation mode.
                    </p>
                  )}

                  <h3>Enterprise Architecture Guarantees</h3>
                  <ul className="skills-check-list">
                    <li className="skills-check-item">
                      <ShieldCheck size={15} aria-hidden />
                      <span>
                        <strong>Zero Cross-Department Leakage:</strong> Every department lives in
                        its own EU-sovereign Durable Object SQLite store.
                      </span>
                    </li>
                    <li className="skills-check-item">
                      <ShieldCheck size={15} aria-hidden />
                      <span>
                        <strong>Knowledge Survives Offboarding:</strong> GDPR Art. 17 erasure
                        pseudonymises departing Rainmakers while keeping department skills live.
                      </span>
                    </li>
                    <li className="skills-check-item">
                      <ShieldCheck size={15} aria-hidden />
                      <span>
                        <strong>M365 &amp; Google Workspace Ready:</strong> Entra Security Group ACL
                        verification + Department Shared Drive isolation.
                      </span>
                    </li>
                  </ul>
                  <div className="skills-card-actions" style={{ borderTop: "none", paddingTop: 0 }}>
                    <Link to="/connectors" className="btn soft">
                      Open Connectors &amp; MCP Hub
                    </Link>
                    <Link to="/beacon" className="btn soft">
                      Open Agent Beacon
                    </Link>
                  </div>
                </section>
              </div>
            ) : null}
          </>
        )}
      </Await>

      {/* Skill Inspection & Publish Modal */}
      {detailModal ? (
        <Modal
          title={`${detailModal.skill.name} (v${detailModal.skill.version})`}
          onClose={() => setDetailModal(null)}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="skills-badges">
              <span className="skills-pill">{detailModal.brain.label}</span>
              <span className="skills-pill rainmaker">
                Rainmaker: {detailModal.skill.rainmakerName}
              </span>
              <span className="skills-pill">
                Hash: <code>{detailModal.skill.provenance.sourceRevisionHash.slice(0, 18)}</code>
              </span>
              {detailModal.drift.drifted ? (
                <span className="skills-pill drift">Drift Detected</span>
              ) : (
                <span className="skills-pill live">In Sync with Brain</span>
              )}
            </div>

            {detailModal.drift.drifted && detailModal.drift.summary ? (
              <div className="beacon-inline-alert">
                <strong>Policy / Page Drift Detected</strong>
                <span>{detailModal.drift.summary}</span>
              </div>
            ) : null}

            <div className="skills-tabs">
              <button
                type="button"
                className={`skills-tab${detailTab === "skillmd" ? " active" : ""}`}
                onClick={() => setDetailTab("skillmd")}
              >
                SKILL.md
              </button>
              <button
                type="button"
                className={`skills-tab${detailTab === "checks" ? " active" : ""}`}
                onClick={() => setDetailTab("checks")}
              >
                Eval Checks ({detailModal.skill.evalChecks.length})
              </button>
              <button
                type="button"
                className={`skills-tab${detailTab === "souljson" ? " active" : ""}`}
                onClick={() => setDetailTab("souljson")}
              >
                soul.skill.v1 JSON
              </button>
            </div>

            {detailTab === "skillmd" ? (
              <pre className="beacon-pre" style={{ maxHeight: 340, overflow: "auto" }}>
                {detailModal.skill.skillMd}
              </pre>
            ) : null}

            {detailTab === "checks" ? (
              <ul className="skills-check-list">
                {detailModal.skill.evalChecks.map((chk) => (
                  <li key={chk.id} className="skills-check-item">
                    <span className="skills-pill">{chk.severity}</span>
                    <span>
                      {chk.rule} <em className="muted">({chk.sourceRef})</em>
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}

            {detailTab === "souljson" ? (
              <pre className="beacon-pre" style={{ maxHeight: 340, overflow: "auto" }}>
                {JSON.stringify(detailModal.soulPayload, null, 2)}
              </pre>
            ) : null}

            {detailModal.brain.canDecide && detailModal.skill.status !== "published" ? (
              <label className="skills-form" style={{ gap: 4 }}>
                Target Visibility Scope
                <select
                  value={publishVis}
                  onChange={(e) => setPublishVis(e.target.value as SkillVisibility)}
                  disabled={detailModal.brain.ndaLocked}
                >
                  <option value="department_private">
                    Department Private ({detailModal.brain.label} members only)
                  </option>
                  {!detailModal.brain.ndaLocked ? (
                    <option value="company_approved">
                      Company Approved (all company employees &amp; agents)
                    </option>
                  ) : null}
                </select>
              </label>
            ) : null}

            <div className="skills-card-actions">
              {detailModal.brain.canDecide && detailModal.skill.status !== "published" ? (
                <button
                  type="button"
                  className="btn primary"
                  disabled={busyId === detailModal.skill.id}
                  onClick={() => handlePublish(detailModal.skill, publishVis)}
                >
                  <Check size={13} aria-hidden /> Approve &amp; Publish to MCP + SOUL
                </button>
              ) : null}
              {detailModal.brain.canDecide && detailModal.drift.drifted ? (
                <button
                  type="button"
                  className="btn primary"
                  disabled={busyId === detailModal.skill.id}
                  onClick={() => handleSyncDrift(detailModal.skill)}
                >
                  <GitBranch size={13} aria-hidden /> Sync Drift &amp; Bump Version
                </button>
              ) : null}
              <button
                type="button"
                className="btn soft"
                onClick={() =>
                  copyText(
                    "SKILL.md",
                    detailTab === "souljson"
                      ? JSON.stringify(detailModal.soulPayload, null, 2)
                      : detailModal.skill.skillMd,
                  )
                }
              >
                <ClipboardCopy size={13} aria-hidden /> Copy
              </button>
              <button
                type="button"
                className="btn soft"
                onClick={() =>
                  downloadFile(`${detailModal.skill.slug}.SKILL.md`, detailModal.skill.skillMd)
                }
              >
                <Download size={13} aria-hidden /> Download SKILL.md
              </button>
            </div>
          </div>
        </Modal>
      ) : null}

      {/* Simulate MCP Agent Execution Modal */}
      {execTarget ? (
        <Modal
          title={`Test MCP Execution: ${execTarget.name}`}
          onClose={() => {
            setExecTarget(null);
            setExecResult(null);
          }}
        >
          <form className="skills-form" onSubmit={handleExecute}>
            <p className="muted small" style={{ margin: 0 }}>
              Simulates an authorized LLM calling <code>skills_execute</code> over OAuth MCP.
              Returns live department Standing Directives, freshly recalled Living Memory, and
              compliance preflight checks.
            </p>
            <label>
              Agent / LLM Client
              <select value={execClient} onChange={(e) => setExecClient(e.target.value)}>
                <option value="claude-enterprise-mcp">Claude Enterprise (MCP)</option>
                <option value="cursor-agent-mcp">Cursor Agent (MCP)</option>
                <option value="m365-copilot-mcp">Microsoft 365 Copilot (MCP)</option>
                <option value="gemini-workspace-mcp">Google Workspace Gemini (MCP)</option>
                <option value="chatgpt-mcp">ChatGPT Enterprise (MCP)</option>
              </select>
            </label>
            <label>
              Concrete Task Prompt
              <textarea
                rows={3}
                required
                value={execTask}
                onChange={(e) => setExecTask(e.target.value)}
              />
            </label>
            <button type="submit" className="btn primary" disabled={execRunning}>
              <Play size={14} aria-hidden />{" "}
              {execRunning ? "Executing over grounded department brain..." : "Run Skill Execution"}
            </button>
          </form>

          {execResult ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 14 }}>
              <div className="skills-badges">
                <span className={`skills-pill ${execResult.preflight.passed ? "live" : "drift"}`}>
                  {execResult.preflight.passed
                    ? "All Compliance Guardrails Passed"
                    : "Guardrail Warning Flagged"}
                </span>
                <span className="skills-pill">
                  Total Skill Runs: {execResult.skill.invocations}
                </span>
                <span className="skills-pill">
                  Recalled Memories: {execResult.recalledMemories.length}
                </span>
              </div>

              <ul className="skills-check-list">
                {execResult.preflight.results.map((r) => (
                  <li
                    key={r.id}
                    className={`skills-check-item${r.status === "warning" ? " warn" : ""}`}
                  >
                    {r.status === "warning" ? (
                      <AlertTriangle size={14} aria-hidden />
                    ) : (
                      <CheckCircle2 size={14} aria-hidden />
                    )}
                    <div>
                      <strong>{r.note}</strong>
                      <div className="muted small">{r.rule}</div>
                    </div>
                  </li>
                ))}
              </ul>

              {execResult.recalledMemories.length ? (
                <div className="skills-signal-box">
                  <strong>Grounded Department Memories Injected into LLM Context</strong>
                  {execResult.recalledMemories.slice(0, 3).map((m) => (
                    <div key={m.id}>
                      [{m.bankType}] {m.text.slice(0, 180)}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </Modal>
      ) : null}
    </div>
  );
}
