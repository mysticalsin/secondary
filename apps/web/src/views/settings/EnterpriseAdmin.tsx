// Enterprise Admin Sections for Settings:
// 1. WorkspacesSection  — Dynamic Departments, Circles, Client Accounts (NDA / AI Contract)
// 2. RulesSection       — Tighten-only Brain Governance Rules + Live Receipt Simulation
// 3. OperateSection     — Platform Readiness, MCP & AI Telemetry, Emergency Kill Switches
import { Activity, Building2, Play, Plus, Power, ShieldAlert, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { ApiError } from "../../api";
import { Await, Empty, ErrorBox } from "../../components/ui";
import { useI18n } from "../../i18n";
import { ago } from "../../lib/time";
import { useApp } from "../../state";
import { useApi } from "../../useApi";
import { enterpriseApi, type GovernanceRule } from "../mcp/api";

// ---- 1. Dynamic Enterprise Workspaces ----

export function WorkspacesSection() {
  const { t } = useI18n();
  const { say } = useApp();
  const list = useApi(() => enterpriseApi.workspaces(), []);
  const [kind, setKind] = useState<"department" | "circle" | "account">("account");
  const [label, setLabel] = useState("");
  const [sector, setSector] = useState("");
  const [country, setCountry] = useState("France");
  const [nda, setNda] = useState(false);
  const [restricted, setRestricted] = useState(false);
  const [aiProcessing, setAiProcessing] = useState<"allowed" | "unknown" | "not allowed">(
    "unknown",
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await enterpriseApi.createWorkspace({
        kind,
        label: label.trim(),
        sector: sector.trim(),
        country: country.trim(),
        nda,
        restricted,
        aiProcessing,
      });
      say(`Created workspace ${r.workspace.label} (${r.workspace.id})`);
      setLabel("");
      setSector("");
      list.reload();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : t("common.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stack" aria-labelledby="ws-h">
      <div>
        <h2 id="ws-h" className="sec-title">
          <Building2 size={18} aria-hidden /> {t("ent.ws.title")}
        </h2>
        <p className="muted">{t("ent.ws.lead")}</p>
      </div>

      <form className="setcard stack" onSubmit={create}>
        <div className="mcp-store-grid">
          <div className="field">
            <label htmlFor="ws-kind">Type</label>
            <select
              id="ws-kind"
              className="select"
              value={kind}
              onChange={(e) => setKind(e.target.value as "department" | "circle" | "account")}
            >
              <option value="account">Client Account</option>
              <option value="circle">Team / Circle</option>
              <option value="department">Department</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="ws-label">Name</label>
            <input
              id="ws-label"
              className="input"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Global Pharma Corp / Cloud Practice"
              required
            />
          </div>
          {kind === "account" ? (
            <>
              <div className="field">
                <label htmlFor="ws-sector">Sector</label>
                <input
                  id="ws-sector"
                  className="input"
                  value={sector}
                  onChange={(e) => setSector(e.target.value)}
                  placeholder="Life Sciences / Financial Services"
                />
              </div>
              <div className="field">
                <label htmlFor="ws-country">Country</label>
                <input
                  id="ws-country"
                  className="input"
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="ws-ai">Client AI Contract</label>
                <select
                  id="ws-ai"
                  className="select"
                  value={aiProcessing}
                  onChange={(e) =>
                    setAiProcessing(e.target.value as "allowed" | "unknown" | "not allowed")
                  }
                >
                  <option value="unknown">Unknown (AI blocked)</option>
                  <option value="allowed">Allowed</option>
                  <option value="not allowed">Not allowed</option>
                </select>
              </div>
            </>
          ) : null}
        </div>
        <div className="row">
          {kind === "account" ? (
            <label className="mcp-check-row">
              <input type="checkbox" checked={nda} onChange={(e) => setNda(e.target.checked)} />
              <span>Strict NDA (named grant required)</span>
            </label>
          ) : null}
          {kind === "circle" ? (
            <label className="mcp-check-row">
              <input
                type="checkbox"
                checked={restricted}
                onChange={(e) => setRestricted(e.target.checked)}
              />
              <span>Restricted circle</span>
            </label>
          ) : null}
        </div>
        {err ? <ErrorBox message={err} /> : null}
        <div>
          <button type="submit" className="btn primary sm" disabled={busy || !label.trim()}>
            <Plus size={14} aria-hidden /> {t("ent.ws.create")}
          </button>
        </div>
      </form>

      <Await state={list} skeleton={2}>
        {({ workspaces }) =>
          workspaces.length ? (
            <ul className="rows">
              {workspaces.map((w) => (
                <li key={w.id} className="rowline">
                  <div>
                    <strong>{w.label}</strong> <code className="muted small">{w.id}</code>
                    <p className="muted small">
                      {w.kind}
                      {w.sector ? ` · ${w.sector}` : ""}
                      {w.country ? ` · ${w.country}` : ""}
                      {w.nda ? " · NDA" : ""}
                      {w.restricted ? " · Restricted" : ""}
                      {w.kind === "account" ? ` · AI: ${w.aiProcessing}` : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={async () => {
                      await enterpriseApi.archiveWorkspace(w.id);
                      say(`Archived ${w.label}`);
                      list.reload();
                    }}
                  >
                    <Trash2 size={14} aria-hidden /> {t("ent.ws.archive")}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No custom workspaces yet">
              Create your first department, circle, or client account above.
            </Empty>
          )
        }
      </Await>
    </section>
  );
}

// ---- 2. Governance Rules Engine ----

export function RulesSection() {
  const { t } = useI18n();
  const { say } = useApp();
  const list = useApi(() => enterpriseApi.rules(), []);
  const [name, setName] = useState("");
  const [action, setAction] = useState("mcp_ingest");
  const [brainType, setBrainType] = useState("account");
  const [effect, setEffect] = useState<GovernanceRule["effect"]>("require_review");
  const [status, setStatus] = useState<GovernanceRule["status"]>("monitor");
  const [message, setMessage] = useState("");
  const [simResult, setSimResult] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      await enterpriseApi.createRule({
        name: name.trim(),
        when: {
          actorType: "any",
          actions: [action],
          brainTypes: brainType === "any" ? undefined : [brainType],
        },
        effect,
        status,
        message: message.trim(),
      });
      say("Rule saved.");
      setName("");
      setMessage("");
      list.reload();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : t("common.failed"));
    }
  };

  const simulate = async (r: GovernanceRule) => {
    try {
      const res = await enterpriseApi.simulateRule(r.id, [
        {
          actorType: "human",
          action: r.when.actions[0] ?? "mcp_ingest",
          brainId: "a_acme",
          brainType: "account",
        },
        {
          actorType: "agent",
          action: r.when.actions[0] ?? "propose_page",
          brainId: "c_bid",
          brainType: "team",
        },
      ]);
      setSimResult(
        `${r.name}: evaluated ${res.evaluated} events, matched ${res.matched} (block=${res.wouldBlock}, review=${res.wouldRequireReview}, 2-person=${res.wouldRequireTwoApprovers})`,
      );
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : t("common.failed"));
    }
  };

  return (
    <section className="stack" aria-labelledby="ru-h">
      <div>
        <h2 id="ru-h" className="sec-title">
          <ShieldAlert size={18} aria-hidden /> {t("ent.rules.title")}
        </h2>
        <p className="muted">{t("ent.rules.lead")}</p>
      </div>

      <form className="setcard stack" onSubmit={create}>
        <div className="mcp-store-grid">
          <div className="field">
            <label htmlFor="ru-name">Rule name</label>
            <input
              id="ru-name"
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Block external MCP ingest to NDA accounts"
              required
            />
          </div>
          <div className="field">
            <label htmlFor="ru-act">When action</label>
            <select
              id="ru-act"
              className="select"
              value={action}
              onChange={(e) => setAction(e.target.value)}
            >
              <option value="mcp_ingest">External MCP ingest</option>
              <option value="propose_page">Propose new page</option>
              <option value="propose_change">Propose page change</option>
              <option value="promote_to_global">Promote to Global</option>
              <option value="export">Export brain</option>
              <option value="share_view">Share GenUI view</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="ru-bt">Brain type</label>
            <select
              id="ru-bt"
              className="select"
              value={brainType}
              onChange={(e) => setBrainType(e.target.value)}
            >
              <option value="any">Any brain</option>
              <option value="account">Client Account</option>
              <option value="team">Team / Circle</option>
              <option value="global">Company Global</option>
              <option value="personal">Personal Brain</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="ru-eff">Then effect</label>
            <select
              id="ru-eff"
              className="select"
              value={effect}
              onChange={(e) => setEffect(e.target.value as GovernanceRule["effect"])}
            >
              <option value="require_review">Require human review</option>
              <option value="require_two_approvers">Require two approvers</option>
              <option value="block">Block action</option>
              <option value="allow_notify">Allow + notify</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="ru-st">Lifecycle</label>
            <select
              id="ru-st"
              className="select"
              value={status}
              onChange={(e) => setStatus(e.target.value as GovernanceRule["status"])}
            >
              <option value="draft">Draft</option>
              <option value="monitor">Monitor</option>
              <option value="enforced">Enforced</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="ru-msg">User-facing reason</label>
            <input
              id="ru-msg"
              className="input"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Client account policy prohibits external capture."
            />
          </div>
        </div>
        {err ? <ErrorBox message={err} /> : null}
        <div>
          <button type="submit" className="btn primary sm" disabled={!name.trim()}>
            <Plus size={14} aria-hidden /> {t("ent.rules.create")}
          </button>
        </div>
      </form>

      {simResult ? (
        <div className="banner" role="status">
          <strong>Simulation:</strong> {simResult}
        </div>
      ) : null}

      <Await state={list} skeleton={2}>
        {({ rules }) =>
          rules.length ? (
            <ul className="rows">
              {rules.map((r) => (
                <li key={r.id} className="rowline">
                  <div>
                    <strong>{r.name}</strong> <span className="tag outline">{r.status}</span>{" "}
                    <span className="tag outline">{r.effect}</span>
                    <p className="muted small">
                      Actions: {r.when.actions.join(", ")}
                      {r.when.brainTypes?.length
                        ? ` · Brains: ${r.when.brainTypes.join(", ")}`
                        : ""}{" "}
                      · v{r.version}
                    </p>
                  </div>
                  <div className="row">
                    <button type="button" className="btn soft sm" onClick={() => simulate(r)}>
                      <Play size={13} aria-hidden /> {t("ent.rules.simulate")}
                    </button>
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={async () => {
                        const next = r.status === "enforced" ? "monitor" : "enforced";
                        await enterpriseApi.updateRule(r.id, { status: next });
                        say(`${r.name}: ${next}`);
                        list.reload();
                      }}
                    >
                      {r.status === "enforced" ? "Pause" : "Enforce"}
                    </button>
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={async () => {
                        await enterpriseApi.deleteRule(r.id);
                        list.reload();
                      }}
                    >
                      <Trash2 size={13} aria-hidden />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No custom rules yet">
              Hard security floors are always active. Add tighten-only rules above.
            </Empty>
          )
        }
      </Await>
    </section>
  );
}

// ---- 3. Operate & Platform Health Console ----

export function OperateSection() {
  const { t } = useI18n();
  const { say } = useApp();
  const op = useApi(() => enterpriseApi.operate(), []);
  const [busySw, setBusySw] = useState<string | null>(null);

  const toggleSwitch = async (name: string, enabled: boolean) => {
    setBusySw(name);
    try {
      const r = await enterpriseApi.setSwitch(name, enabled);
      say(
        r.status === "pending"
          ? `Switch "${name}" re-enable queued for second Platform Admin confirmation.`
          : `Switch "${name}" is now ${enabled ? "ON" : "OFF"}.`,
      );
      op.reload();
    } catch (e) {
      say(e instanceof ApiError ? e.reason : t("common.failed"));
    } finally {
      setBusySw(null);
    }
  };

  return (
    <section className="stack" aria-labelledby="op-h">
      <div>
        <h2 id="op-h" className="sec-title">
          <Activity size={18} aria-hidden /> {t("ent.operate.title")}
        </h2>
        <p className="muted">{t("ent.operate.lead")}</p>
      </div>

      <Await state={op} skeleton={3}>
        {(d) => (
          <div className="stack">
            <div className="op-kpis">
              <div className="setcard">
                <span className="muted small">Readiness</span>
                <strong>{d.readiness.ok ? "Healthy" : "Degraded"}</strong>
                <span className="muted small">Env: {d.environment}</span>
              </div>
              <div className="setcard">
                <span className="muted small">AI Engine</span>
                <strong>{d.ai.enabled ? d.ai.model : "Deterministic"}</strong>
                <span className="muted small">
                  {d.ai.enabled
                    ? `${d.ai.dailyBudgetTokens?.toLocaleString()} tok/day`
                    : d.ai.reason}
                </span>
              </div>
              <div className="setcard">
                <span className="muted small">External MCP</span>
                <strong>
                  {d.mcpExternal.healthy}/{d.mcpExternal.total} healthy
                </strong>
                <span className="muted small">
                  {d.mcpExternal.avgLatencyMs !== null
                    ? `Avg ${d.mcpExternal.avgLatencyMs} ms`
                    : "No calls yet"}
                </span>
              </div>
              <div className="setcard">
                <span className="muted small">Inbound MCP Agents</span>
                <strong>{d.mcpInbound.active} active</strong>
                <span className="muted small">{d.mcpInbound.totalCalls} calls</span>
              </div>
            </div>

            <div className="setcard stack">
              <h3>
                <Power size={15} aria-hidden /> {t("ent.operate.switches")}
              </h3>
              <ul className="setlist">
                {Object.entries(d.switches).map(([name, info]) => (
                  <li key={name}>
                    <div>
                      <strong>{name}</strong>
                      <span className="muted small">
                        {" "}
                        · {info.enabled ? "Active" : "PAUSED"}
                        {d.pendingSwitchReenables.some((p) => p.switch === name)
                          ? " (awaiting 2nd admin)"
                          : ""}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={`btn sm ${info.enabled ? "danger" : "primary"}`}
                      disabled={busySw === name}
                      onClick={() => toggleSwitch(name, !info.enabled)}
                    >
                      {info.enabled ? "Pause" : "Re-enable"}
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            {d.mcpExternal.recentCalls.length ? (
              <div className="setcard stack">
                <h3>Recent External MCP Calls</h3>
                <ul className="rows">
                  {d.mcpExternal.recentCalls.map((c) => (
                    <li key={c.id} className="rowline">
                      <div>
                        <code>{c.toolOrUri}</code> <span className="muted small">({c.action})</span>
                      </div>
                      <span className="muted small">
                        {c.status} · {c.latencyMs}ms · {ago(c.at)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        )}
      </Await>
    </section>
  );
}
