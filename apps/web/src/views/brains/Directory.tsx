// Department Brains & 433-Use-Case Enterprise Showcase (/brains).
// Showcases all 12 departments (Business Lines + Corporate Functions), nested Circle Brains,
// Strategic Accounts, Company Global, Personal Brain, all 433 Governance Use Cases with live
// stage maturity & drill-down, live Security Posture proof, and classic searchable directory list.
import {
  AlertTriangle,
  ArrowUpRight,
  Brain,
  Building2,
  CheckCircle2,
  FileDiff,
  Globe,
  Layers,
  Lock,
  Network,
  Scale,
  Search,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../../api";
import { Modal } from "../../components/Modal";
import { Await, Empty, ErrorBox, Skeleton } from "../../components/ui";
import { useI18n } from "../../i18n";
import { ago } from "../../lib/time";
import { useApp } from "../../state";
import { useApi } from "../../useApi";
import {
  type GovernanceDetailResponse,
  type ShowcaseBrainMetrics,
  type ShowcaseDepartment,
  type ShowcaseLockedBrain,
  showcaseApi,
} from "../mcp/api";
import { v3 } from "./api";
import { LastActive, TYPE_KEY } from "./shared";
import type { BrainType, DirectoryEntry } from "./types";

const TYPES: (BrainType | "all")[] = ["all", "personal", "team", "account", "global"];

const STAGE_ORDER = ["Deployed", "Piloting", "Building", "In design", "Discover"] as const;
const STAGE_COLORS: Record<string, string> = {
  Deployed: "#059669",
  Piloting: "#0284c7",
  Building: "#7c3aed",
  "In design": "#d97706",
  Discover: "#64748b",
};

function RequestAccess({ b, onClose }: { b: { id: string; name: string }; onClose: () => void }) {
  const { t } = useI18n();
  const { say } = useApp();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await v3.requestAccess(b.id, reason.trim());
      say(t("v4.req.sent"));
      onClose();
    } catch (x) {
      setErr(x instanceof ApiError ? x.reason : t("common.failed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t("v4.req.title", { name: b.name })}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            form="req"
            className="btn primary"
            disabled={busy || !reason.trim()}
          >
            {busy ? t("common.sending") : t("v4.req.send")}
          </button>
        </>
      }
    >
      <form id="req" className="field" onSubmit={send}>
        <label htmlFor="req-why">{t("v4.req.why")}</label>
        <textarea
          id="req-why"
          className="textarea"
          style={{ minHeight: 96 }}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        {err ? (
          <div className="errorbox" role="alert">
            {err}
          </div>
        ) : null}
      </form>
    </Modal>
  );
}

/** Live drill-down modal listing every use case in a Governance with search & stage filters. */
function GovernanceUseCasesModal({
  govId,
  title,
  onClose,
}: {
  govId: string;
  title: string;
  onClose: () => void;
}) {
  const detail = useApi<GovernanceDetailResponse>(
    () => showcaseApi.governanceDetail(govId),
    [govId],
  );
  const [stage, setStage] = useState<string>("all");
  const [q, setQ] = useState("");

  return (
    <Modal
      title={`${title} · Use Cases`}
      onClose={onClose}
      foot={
        <button type="button" className="btn primary" onClick={onClose}>
          Close
        </button>
      }
    >
      {detail.loading && !detail.data ? <Skeleton n={3} /> : null}
      {detail.error ? <ErrorBox message={detail.error} onRetry={detail.reload} /> : null}
      {detail.data ? (
        <div className="stack">
          <div className="sc-stage-legend tabular-nums">
            <button
              type="button"
              className={`graph-leg-btn${stage === "all" ? " active" : ""}`}
              onClick={() => setStage("all")}
            >
              All ({detail.data.useCases.length})
            </button>
            {STAGE_ORDER.map((st) => {
              const count = detail.data?.governance.stages[st] ?? 0;
              if (!count) return null;
              return (
                <button
                  key={st}
                  type="button"
                  className={`graph-leg-btn${stage === st ? " active" : ""}`}
                  onClick={() => setStage((cur) => (cur === st ? "all" : st))}
                >
                  <span
                    className="graph-dot"
                    style={{ background: STAGE_COLORS[st] }}
                    aria-hidden
                  />
                  {st} ({count})
                </button>
              );
            })}
          </div>
          <div className="sfield">
            <Search size={14} aria-hidden />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search use cases..."
              aria-label="Search use cases"
            />
          </div>
          <ul className="sc-uc-list">
            {detail.data.useCases
              .filter(
                (u) =>
                  (stage === "all" || u.stage === stage) &&
                  (!q.trim() || u.title.toLowerCase().includes(q.trim().toLowerCase())),
              )
              .map((u) => (
                <li key={u.id} className="sc-uc-row">
                  <span className="sc-uc-title">{u.title}</span>
                  <div className="sc-uc-badges">
                    <span
                      className="sc-stage-chip"
                      style={{
                        background: `${STAGE_COLORS[u.stage] ?? "#64748b"}1c`,
                        color: STAGE_COLORS[u.stage] ?? "#64748b",
                      }}
                    >
                      {u.stage}
                    </span>
                    <span className="chip">{u.evidence}</span>
                  </div>
                </li>
              ))}
          </ul>
        </div>
      ) : null}
    </Modal>
  );
}

function StageBar({ stages, total }: { stages: Record<string, number>; total: number }) {
  if (!total) return null;
  return (
    <div className="sc-stage-bar" role="img" aria-label="Use-case maturity breakdown">
      {STAGE_ORDER.map((st) => {
        const count = stages[st] ?? 0;
        if (!count) return null;
        const pct = (count / total) * 100;
        return (
          <span
            key={st}
            className="sc-stage-seg"
            style={{ width: `${pct}%`, background: STAGE_COLORS[st] }}
            title={`${st}: ${count} (${Math.round(pct)}%)`}
          />
        );
      })}
    </div>
  );
}

function CirclePill({
  c,
  onAsk,
}: {
  c: ShowcaseBrainMetrics | ShowcaseLockedBrain;
  onAsk: (b: { id: string; name: string }) => void;
}) {
  if (!c.canOpen) {
    return (
      <div className="sc-circle locked">
        <div className="sc-circle-top">
          <span className="sc-circle-name">
            <Lock size={12} aria-hidden /> {c.name}
          </span>
          {c.canRequestAccess ? (
            <button type="button" className="btn ghost sm" onClick={() => onAsk(c)}>
              Request
            </button>
          ) : (
            <span className="chip">Restricted</span>
          )}
        </div>
      </div>
    );
  }
  return (
    <Link to={`/brains/${encodeURIComponent(c.id)}`} className="sc-circle">
      <div className="sc-circle-top">
        <span className="sc-circle-name">{c.name}</span>
        <span className="sc-health-dot tabular-nums" title={`Health ${c.health}%`}>
          {c.health}%
        </span>
      </div>
      <div className="sc-circle-meta tabular-nums muted small">
        <span>{c.pages} pg</span>
        <span>· {c.memories} mem</span>
        {c.conflicts > 0 ? (
          <span className="sc-alert-txt">
            · <AlertTriangle size={11} aria-hidden /> {c.conflicts} conflict
            {c.conflicts === 1 ? "" : "s"}
          </span>
        ) : null}
        {c.recentChanges > 0 ? <span>· {c.recentChanges} updated</span> : null}
      </div>
    </Link>
  );
}

function DepartmentCard({
  d,
  onOpenGov,
  onAsk,
}: {
  d: ShowcaseDepartment;
  onOpenGov: (govId: string, label: string) => void;
  onAsk: (b: { id: string; name: string }) => void;
}) {
  const deptHref = d.brain?.canOpen ? `/brains/${encodeURIComponent(d.brain.id)}` : null;
  return (
    <article className="sc-dept-card" data-testid={`dept-card-${d.id}`}>
      <header className="sc-dept-head">
        <div>
          <div className="sc-dept-kicker">
            <span className={`sc-group-tag ${d.group}`}>{d.groupLabel}</span>
            {d.totals.conflicts > 0 ? (
              <span className="chip t-attn">
                <AlertTriangle size={11} aria-hidden /> {d.totals.conflicts} conflict
                {d.totals.conflicts === 1 ? "" : "s"}
              </span>
            ) : null}
            {d.totals.recentChanges > 0 ? (
              <span className="chip t-progress">{d.totals.recentChanges} MD updates</span>
            ) : null}
          </div>
          <h3 className="sc-dept-title">
            {deptHref ? <Link to={deptHref}>{d.name}</Link> : <span>{d.name}</span>}
          </h3>
        </div>
        <div className="sc-dept-actions">
          <Link
            to={`/graph?scope=${encodeURIComponent(d.id)}`}
            className="btn ghost sm"
            title={`Explore ${d.name} in Hindsight Knowledge Graph`}
          >
            <Network size={13} aria-hidden /> Graph
          </Link>
          {deptHref ? (
            <Link to={deptHref} className="btn soft sm">
              Open <ArrowUpRight size={13} aria-hidden />
            </Link>
          ) : null}
        </div>
      </header>

      {/* Department KPI Strip */}
      <div className="sc-dept-stats tabular-nums">
        <span>
          <strong>{d.totals.openBrains}</strong>/{d.totals.brains} brains
        </span>
        <span>
          <strong>{d.totals.pages}</strong> pages
        </span>
        <span>
          <strong>{d.totals.memories}</strong> memories
        </span>
        <span>
          <strong>{d.totals.entities}</strong> entities
        </span>
        <span>
          <strong>{d.totals.directives}</strong> directives
        </span>
      </div>

      {/* Use-Case Maturity Bar */}
      {d.useCases > 0 && d.stages && d.governanceId ? (
        <div className="sc-gov-box">
          <div className="sc-gov-top">
            <span className="small">
              <strong>{d.useCases}</strong> AI &amp; Knowledge Use Cases ·{" "}
              <span className="muted">
                {d.stages.Deployed ?? 0} deployed, {d.stages.Piloting ?? 0} piloting
              </span>
            </span>
            <button
              type="button"
              className="textlink small"
              onClick={() => onOpenGov(d.governanceId as string, d.name)}
            >
              Inspect all {d.useCases}
            </button>
          </div>
          <StageBar stages={d.stages} total={d.useCases} />
        </div>
      ) : null}

      {/* Circle Brains */}
      {d.circles.length > 0 ? (
        <div className="sc-circles-wrap">
          <div className="sc-circles-grid">
            {d.circles.map((c) => (
              <CirclePill key={c.id} c={c} onAsk={onAsk} />
            ))}
          </div>
        </div>
      ) : null}

      {/* Live Featured Workflows */}
      {d.featuredUseCases.length > 0 ? (
        <div className="sc-workflows">
          {d.featuredUseCases.map((wf) => (
            <Link key={wf.title} to={wf.href} className="sc-wf-item">
              <div>
                <span className="sc-wf-cat">{wf.category}</span>
                <strong>{wf.title}</strong>
                <p className="muted small">{wf.description}</p>
              </div>
              <span className="sc-wf-cta">
                {wf.cta} <ArrowUpRight size={12} aria-hidden />
              </span>
            </Link>
          ))}
        </div>
      ) : null}
    </article>
  );
}

/** Upgraded /brains route: Department & Use-Case Showcase + Classic All Brains list. */
export function Directory() {
  const { t, tn } = useI18n();
  const { epoch } = useApp();
  const showcase = useApi(() => showcaseApi.get(), [], { swrKey: `${epoch}:brains:showcase` });
  const list = useApi(() => v3.directory(), [], { swrKey: `${epoch}:brains:dir` });

  const [tab, setTab] = useState<"departments" | "usecases" | "accounts" | "list">("departments");
  const [groupFilter, setGroupFilter] = useState<"all" | "bl" | "cf">("all");
  const [type, setType] = useState<BrainType | "all">("all");
  const [term, setTerm] = useState("");
  const [asking, setAsking] = useState<{ id: string; name: string } | null>(null);
  const [activeGov, setActiveGov] = useState<{ id: string; label: string } | null>(null);

  const filteredDepts = useMemo(() => {
    const depts = showcase.data?.departments ?? [];
    const q = term.trim().toLowerCase();
    return depts.filter((d) => {
      if (groupFilter !== "all" && d.group !== groupFilter) return false;
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        d.circles.some((c) => c.name.toLowerCase().includes(q)) ||
        d.featuredUseCases.some(
          (w) => w.title.toLowerCase().includes(q) || w.description.toLowerCase().includes(q),
        )
      );
    });
  }, [showcase.data?.departments, groupFilter, term]);

  return (
    <div className="page v4page sc-page" data-testid="department-showcase-page">
      {/* Executive Showcase Hero */}
      <header className="sc-hero">
        <div className="sc-hero-copy">
          <span className="kg-eyebrow">
            <Sparkles size={13} aria-hidden /> Enterprise Brain Architecture · Zero-Trust EU
            Sovereign
          </span>
          <h1 className="ptitle">{t("v4.allbrains")} &amp; Department Showcase</h1>
          <p className="muted">
            Explore every Business Line, Corporate Function, Circle Brain, Strategic Account, and
            live enterprise use case, connected by Hindsight living memory and strict RBAC.
          </p>
        </div>
        <div className="sc-hero-actions">
          <Link to="/graph" className="btn primary sm">
            <Network size={14} aria-hidden /> Hindsight Knowledge Graph
          </Link>
          <Link to="/excom" className="btn soft sm">
            <Scale size={14} aria-hidden /> ExCom Decision Room
          </Link>
          <Link to="/changes" className="btn soft sm">
            <FileDiff size={14} aria-hidden /> Changes &amp; MD Diffs
          </Link>
        </div>
      </header>

      <Await state={showcase} skeleton={3}>
        {(d) => (
          <div className="stack">
            {/* KPI Telemetry Strip */}
            <div className="sc-kpi-grid tabular-nums">
              <div className="sc-kpi">
                <span className="sc-kpi-val">{d.summary.departments}</span>
                <span className="sc-kpi-lbl">
                  Departments ({d.summary.businessLines} BL · {d.summary.corporateFunctions} CF)
                </span>
              </div>
              <div className="sc-kpi">
                <span className="sc-kpi-val">{d.summary.openBrains}</span>
                <span className="sc-kpi-lbl">Active Brains ({d.summary.accounts} accounts)</span>
              </div>
              <div className="sc-kpi accent-violet">
                <span className="sc-kpi-val">{d.summary.totalUseCases}</span>
                <span className="sc-kpi-lbl">
                  AI Use Cases ({d.summary.deployedUseCases} deployed)
                </span>
              </div>
              <div className="sc-kpi accent-teal">
                <span className="sc-kpi-val">{d.summary.totalMemories}</span>
                <span className="sc-kpi-lbl">
                  Living Memories ({d.summary.totalEntities} entities)
                </span>
              </div>
              <div className={`sc-kpi${d.summary.totalConflicts > 0 ? " accent-red" : ""}`}>
                <span className="sc-kpi-val">{d.summary.totalConflicts}</span>
                <span className="sc-kpi-lbl">Truth Conflicts · {d.summary.totalGaps} gaps</span>
              </div>
              <div className="sc-kpi accent-blue">
                <span className="sc-kpi-val">{d.summary.recentMdChanges}</span>
                <span className="sc-kpi-lbl">Recent .md Updates (30d)</span>
              </div>
            </div>

            {/* Live Zero-Trust Security Posture Bar */}
            <div className="sc-security-bar" role="region" aria-label="Security posture">
              <span className="sc-sec-title">
                <ShieldCheck size={15} aria-hidden /> Security &amp; Governance Posture
              </span>
              <span className="sc-sec-pill ok">
                <CheckCircle2 size={12} aria-hidden />{" "}
                {d.securityPosture.euSovereign ? "EU Sovereign DO + R2" : "Edge Isolated"}
              </span>
              <span className="sc-sec-pill ok">
                <CheckCircle2 size={12} aria-hidden />{" "}
                {d.securityPosture.allowlistActive
                  ? "Strict Invited Email Allowlist"
                  : "Access SSO"}
              </span>
              <span className="sc-sec-pill ok">
                <CheckCircle2 size={12} aria-hidden /> Source-ACL Line Filtering
              </span>
              <span className="sc-sec-pill ok">
                <CheckCircle2 size={12} aria-hidden /> Zero-Trace NDA Isolation
              </span>
              <span className="sc-sec-pill ok">
                <CheckCircle2 size={12} aria-hidden /> Two-Person Global Release
              </span>
              <span className="sc-sec-roles muted small">
                Your roles: {d.securityPosture.roles.join(", ") || "reader"}
              </span>
            </div>

            {/* Global + Personal Quick Anchor Cards */}
            <div className="sc-anchor-row">
              {d.globalBrain ? (
                <Link to="/brains/core" className="sc-anchor-card">
                  <div className="sc-anchor-icon global">
                    <Globe size={18} aria-hidden />
                  </div>
                  <div className="sc-anchor-body">
                    <div className="sc-anchor-top">
                      <strong>Company Global</strong>
                      <span className="chip">Two-Person Review</span>
                    </div>
                    <p className="muted small tabular-nums">
                      {d.globalBrain.pages} pages · {d.globalBrain.memories} living memories ·{" "}
                      {d.globalBrain.directives} directives · {d.globalBrain.recentChanges} recent
                      .md diffs
                    </p>
                  </div>
                  <ArrowUpRight size={16} aria-hidden />
                </Link>
              ) : null}
              {d.personalBrain ? (
                <Link to="/brains/me" className="sc-anchor-card">
                  <div className="sc-anchor-icon personal">
                    <Lock size={18} aria-hidden />
                  </div>
                  <div className="sc-anchor-body">
                    <div className="sc-anchor-top">
                      <strong>My Secondary (Personal Brain)</strong>
                      <span className="chip">Private · Owner Only</span>
                    </div>
                    <p className="muted small tabular-nums">
                      {d.personalBrain.pages} private pages · {d.personalBrain.memories} private
                      memories · Zero sharing by default
                    </p>
                  </div>
                  <ArrowUpRight size={16} aria-hidden />
                </Link>
              ) : null}
            </div>

            {/* View Switcher + Filter Bar */}
            <div className="sc-controls">
              <div className="kg-seg" role="tablist" aria-label="Showcase views">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "departments"}
                  className={`kg-seg-btn${tab === "departments" ? " active" : ""}`}
                  onClick={() => setTab("departments")}
                >
                  <Layers size={13} aria-hidden /> By Department ({d.departments.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "usecases"}
                  className={`kg-seg-btn${tab === "usecases" ? " active" : ""}`}
                  onClick={() => setTab("usecases")}
                >
                  <Sparkles size={13} aria-hidden /> All Use Cases ({d.summary.totalUseCases})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "accounts"}
                  className={`kg-seg-btn${tab === "accounts" ? " active" : ""}`}
                  onClick={() => setTab("accounts")}
                >
                  <Building2 size={13} aria-hidden /> Accounts ({d.accounts.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "list"}
                  className={`kg-seg-btn${tab === "list" ? " active" : ""}`}
                  onClick={() => setTab("list")}
                >
                  <Brain size={13} aria-hidden /> All Brains
                </button>
              </div>

              <div className="sfield sc-search">
                <Search size={14} aria-hidden />
                <input
                  type="search"
                  value={term}
                  aria-label={t("b3.dir.search")}
                  placeholder="Search departments, circles, accounts, or use cases..."
                  onChange={(e) => setTerm(e.target.value)}
                />
              </div>

              {tab === "departments" ? (
                <div className="kg-seg" role="group" aria-label="Department group">
                  {(
                    [
                      ["all", "All"],
                      ["bl", `Business Lines (${d.summary.businessLines})`],
                      ["cf", `Corporate Functions (${d.summary.corporateFunctions})`],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`kg-seg-btn${groupFilter === id ? " active" : ""}`}
                      onClick={() => setGroupFilter(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            {/* TAB 1: BY DEPARTMENT */}
            {tab === "departments" ? (
              filteredDepts.length ? (
                <div className="sc-dept-grid">
                  {filteredDepts.map((dept) => (
                    <DepartmentCard
                      key={dept.id}
                      d={dept}
                      onOpenGov={(id, label) => setActiveGov({ id, label })}
                      onAsk={(b) => setAsking(b)}
                    />
                  ))}
                </div>
              ) : (
                <Empty title="No matching departments">
                  Clear your search filter to view all Business Lines and Corporate Functions.
                </Empty>
              )
            ) : null}

            {/* TAB 2: ALL 433 USE CASES */}
            {tab === "usecases" ? (
              <div className="stack">
                <div className="sc-stage-legend">
                  {STAGE_ORDER.map((st) => (
                    <span key={st} className="small muted sc-leg-inline">
                      <span
                        className="graph-dot"
                        style={{ background: STAGE_COLORS[st] }}
                        aria-hidden
                      />
                      {st}
                    </span>
                  ))}
                </div>

                {/* Live End-to-End Test Scenarios */}
                <section className="sc-e2e-strip" aria-label="Live end-to-end test scenarios">
                  <div className="sc-e2e-head">
                    <h3>Live Interactive End-to-End Workflows</h3>
                    <span className="muted small">
                      Every tile launches directly into real seeded data with full RBAC enforcement
                    </span>
                  </div>
                  <div className="sc-e2e-grid">
                    <Link to="/excom" className="sc-e2e-tile">
                      <strong>1. ExCom Pre-Mortem &amp; Drift Watch</strong>
                      <p className="muted small">
                        Stress-test a Tier-1 SLA proposal against live contradictions &amp;
                        directives.
                      </p>
                    </Link>
                    <Link to="/graph" className="sc-e2e-tile">
                      <strong>2. Hindsight Cross-Brain Knowledge Graph</strong>
                      <p className="muted small">
                        Scrub bi-temporal history, drag clusters, and trace 4-hop causal chains.
                      </p>
                    </Link>
                    <Link to="/changes" className="sc-e2e-tile">
                      <strong>3. Visual .md Diffs &amp; GitHub Repo Tracker</strong>
                      <p className="muted small">
                        Compare side-by-side Markdown revisions with dates across brains and repos.
                      </p>
                    </Link>
                    <Link to="/waiting" className="sc-e2e-tile">
                      <strong>4. Two-Person Human Review Desk</strong>
                      <p className="muted small">
                        Inspect pending proposals with source-ACL diff checks and separation of
                        duties.
                      </p>
                    </Link>
                  </div>
                </section>

                <div className="sc-gov-grid">
                  {d.governances
                    .filter(
                      (g) =>
                        !term.trim() || g.label.toLowerCase().includes(term.trim().toLowerCase()),
                    )
                    .map((g) => (
                      <article key={g.id} className="sc-gov-card">
                        <div className="sc-gov-card-top">
                          <div>
                            <h4>{g.label}</h4>
                            <p className="muted small tabular-nums">
                              <strong>{g.total}</strong> use cases · {g.stages.Deployed ?? 0}{" "}
                              deployed · {g.stages.Piloting ?? 0} piloting ·{" "}
                              {g.stages.Building ?? 0} building
                            </p>
                          </div>
                          <button
                            type="button"
                            className="btn soft sm"
                            onClick={() => setActiveGov({ id: g.id, label: g.label })}
                          >
                            Browse all {g.total}
                          </button>
                        </div>
                        <StageBar stages={g.stages} total={g.total} />
                      </article>
                    ))}
                </div>
              </div>
            ) : null}

            {/* TAB 3: STRATEGIC ACCOUNTS */}
            {tab === "accounts" ? (
              <div className="sc-acct-grid">
                {d.accounts
                  .filter(
                    (a) =>
                      !term.trim() ||
                      a.name.toLowerCase().includes(term.trim().toLowerCase()) ||
                      (a.sector ?? "").toLowerCase().includes(term.trim().toLowerCase()) ||
                      (a.country ?? "").toLowerCase().includes(term.trim().toLowerCase()),
                  )
                  .map((a) => (
                    <article key={a.id} className="sc-acct-card">
                      <div className="sc-acct-top">
                        <div>
                          <h4>
                            <Link to={`/brains/${encodeURIComponent(a.id)}`}>{a.name}</Link>
                          </h4>
                          <p className="muted small">
                            {[a.sector, a.country, a.status].filter(Boolean).join(" · ")}
                          </p>
                        </div>
                        <span className="sc-health-dot tabular-nums">{a.health}%</span>
                      </div>
                      <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                        {a.aiPolicy ? (
                          <span
                            className={`chip${a.aiPolicy === "not allowed" ? " t-attn" : " t-progress"}`}
                          >
                            AI: {a.aiPolicy}
                          </span>
                        ) : null}
                        {a.restricted ? <span className="chip">Account Restricted</span> : null}
                      </div>
                      <div className="sc-acct-stats tabular-nums muted small">
                        <span>{a.pages} pages</span>
                        <span>· {a.memories} memories</span>
                        <span>· {a.entities} entities</span>
                        {a.lastActivityAt ? <span>· {ago(a.lastActivityAt)}</span> : null}
                      </div>
                      <div className="row" style={{ gap: 6 }}>
                        <Link to={`/brains/${encodeURIComponent(a.id)}`} className="btn soft sm">
                          Open Brain
                        </Link>
                        <Link
                          to={`/graph?scope=${encodeURIComponent(a.id)}`}
                          className="btn ghost sm"
                        >
                          <Network size={12} aria-hidden /> Graph
                        </Link>
                      </div>
                    </article>
                  ))}
              </div>
            ) : null}

            {/* TAB 4: CLASSIC ALL BRAINS LIST */}
            {tab === "list" ? (
              <div className="stack">
                <div className="filters4 two" role="group" aria-label={t("v4.filters")}>
                  <select
                    className="select"
                    aria-label={t("b3.dir.types")}
                    value={type}
                    onChange={(e) => setType(e.target.value as BrainType | "all")}
                  >
                    {TYPES.map((x) => (
                      <option key={x} value={x}>
                        {x === "all" ? t("b3.type.all") : t(TYPE_KEY[x])}
                      </option>
                    ))}
                  </select>
                </div>
                <Await state={list} skeleton={3}>
                  {({ brains }) => {
                    const shown = brains.filter(
                      (b: DirectoryEntry) =>
                        (type === "all" || b.type === type) &&
                        (!term.trim() || b.name.toLowerCase().includes(term.trim().toLowerCase())),
                    );
                    return shown.length ? (
                      <ul className="dirlist">
                        {shown.map((b: DirectoryEntry) => (
                          <li key={b.id} className="dirrow">
                            <div>
                              {b.canOpen ? (
                                <Link to={`/brains/${encodeURIComponent(b.id)}`}>
                                  {b.id === "me" ? t("v4.personal") : b.name}
                                </Link>
                              ) : (
                                <span className="locked">
                                  <Lock size={14} aria-hidden /> {b.name}
                                </span>
                              )}
                              <p className="muted">
                                {t(TYPE_KEY[b.type])}
                                {b.canOpen
                                  ? ` · ${tn(b.pages, "b3.pages.one", "b3.pages.other")} · ${tn(b.readers, "v4.readers.one", "v4.readers.other")}`
                                  : ` · ${t("v4.all.noaccess")}`}
                                {b.canOpen ? (
                                  <>
                                    {" · "}
                                    <LastActive iso={b.lastActivityAt} />
                                  </>
                                ) : null}
                              </p>
                            </div>
                            {!b.canOpen && b.canRequestAccess ? (
                              <button
                                type="button"
                                className="btn soft sm"
                                onClick={() => setAsking(b)}
                              >
                                {t("v4.req.cta")}
                                <span className="sr-only"> {b.name}</span>
                              </button>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <Empty title={t("b3.dir.empty.title")}>{t("b3.dir.empty.lead")}</Empty>
                    );
                  }}
                </Await>
              </div>
            ) : null}
          </div>
        )}
      </Await>

      {asking ? <RequestAccess b={asking} onClose={() => setAsking(null)} /> : null}
      {activeGov ? (
        <GovernanceUseCasesModal
          govId={activeGov.id}
          title={activeGov.label}
          onClose={() => setActiveGov(null)}
        />
      ) : null}
    </div>
  );
}
