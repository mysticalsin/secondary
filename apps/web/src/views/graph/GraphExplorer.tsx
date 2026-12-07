// Dedicated Enterprise Hindsight Knowledge Graph Explorer (/graph).
// Supports cross-department federated graph, single-department or single-brain slices,
// bi-temporal Time-Travel scrubber (asOf), conflict overlays, and cross-brain entity bridges.
import {
  AlertTriangle,
  Brain,
  Clock,
  GitBranch,
  Layers,
  Network,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Await, Empty } from "../../components/ui";
import { useApp } from "../../state";
import { useApi } from "../../useApi";
import { federatedGraphApi } from "../mcp/api";
import { KnowledgeGraphCanvas } from "./KnowledgeGraphCanvas";

const DAY_MS = 86_400_000;

export function GraphExplorer() {
  const { epoch } = useApp();
  const [params, setParams] = useSearchParams();
  const scope = params.get("scope") || "all";

  const [includeWiki, setIncludeWiki] = useState(true);
  const [includeMemory, setIncludeMemory] = useState(true);
  const [includeConflicts, setIncludeConflicts] = useState(true);
  const [includeHistory, setIncludeHistory] = useState(true);
  // 0 = Today (live), 1..60 = days ago for bi-temporal time travel
  const [daysBack, setDaysBack] = useState(0);

  const asOfIso = useMemo(() => {
    if (daysBack <= 0) return undefined;
    const d = new Date(Date.now() - daysBack * DAY_MS);
    d.setUTCHours(23, 59, 59, 0);
    return d.toISOString();
  }, [daysBack]);

  const graph = useApi(
    () =>
      federatedGraphApi.get({
        scope,
        asOf: asOfIso,
        includeWiki,
        includeMemory,
        includeConflicts,
        includeHistory,
        limit: 190,
      }),
    [scope, asOfIso, includeWiki, includeMemory, includeConflicts, includeHistory],
    {
      swrKey: `${epoch}:graph:${scope}:${asOfIso ?? "now"}:${includeWiki ? 1 : 0}:${includeMemory ? 1 : 0}:${includeConflicts ? 1 : 0}:${includeHistory ? 1 : 0}`,
    },
  );

  const setScope = (next: string) => {
    const p = new URLSearchParams(params);
    if (next === "all") p.delete("scope");
    else p.set("scope", next);
    setParams(p, { replace: true });
  };

  return (
    <div className="page v4page kg-page" data-testid="graph-explorer-page">
      <header className="kg-hero">
        <div>
          <span className="kg-eyebrow">
            <Sparkles size={13} aria-hidden /> Hindsight Bi-Temporal Enterprise Graph
          </span>
          <h1 className="ptitle">Enterprise Knowledge Graph</h1>
          <p className="muted">
            Traverse entities, world facts, ExCom decisions, standing directives, causal chains, and
            unresolved conflicts across every department you are authorized to access.
          </p>
        </div>
        <div className="kg-hero-links">
          <Link to="/brains" className="btn soft sm">
            Department Showcase
          </Link>
          <Link to="/excom" className="btn soft sm">
            ExCom Room
          </Link>
          <Link to="/changes" className="btn soft sm">
            Changes &amp; MD Diffs
          </Link>
        </div>
      </header>

      {/* Scope + Bi-Temporal Controls */}
      <section className="kg-controls-card" aria-label="Graph scope and time travel controls">
        <div className="kg-ctrl-row">
          <div className="field kg-scope-field">
            <label htmlFor="kg-scope-select">Scope (Department or Brain)</label>
            <select
              id="kg-scope-select"
              className="select"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
            >
              <option value="all">All Admitted Departments (Cross-Brain Bridges)</option>
              <option value="core">Company Global</option>
              {graph.data?.scopes.departments.length ? (
                <optgroup label="Departments">
                  {graph.data.scopes.departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label} ({d.group})
                    </option>
                  ))}
                </optgroup>
              ) : null}
              {graph.data?.scopes.brains.length ? (
                <optgroup label="Individual Brains">
                  {graph.data.scopes.brains.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label}
                    </option>
                  ))}
                </optgroup>
              ) : null}
            </select>
          </div>

          <div className="kg-layer-toggles" role="group" aria-label="Graph data layers">
            <button
              type="button"
              className={`kg-toggle-pill${includeMemory ? " active" : ""}`}
              onClick={() => setIncludeMemory((v) => !v)}
            >
              <Brain size={13} aria-hidden /> Memory &amp; Entities
            </button>
            <button
              type="button"
              className={`kg-toggle-pill${includeWiki ? " active" : ""}`}
              onClick={() => setIncludeWiki((v) => !v)}
            >
              <Layers size={13} aria-hidden /> Wiki Pages
            </button>
            <button
              type="button"
              className={`kg-toggle-pill${includeConflicts ? " active" : ""}`}
              onClick={() => setIncludeConflicts((v) => !v)}
            >
              <AlertTriangle size={13} aria-hidden /> Conflicts
            </button>
            <button
              type="button"
              className={`kg-toggle-pill${includeHistory ? " active" : ""}`}
              onClick={() => setIncludeHistory((v) => !v)}
            >
              <GitBranch size={13} aria-hidden /> Superseded History
            </button>
          </div>
        </div>

        {/* Bi-Temporal Time Travel Slider */}
        <div className="kg-time-bar">
          <div className="kg-time-label">
            <Clock size={14} aria-hidden />
            <strong>Bi-Temporal Time Travel:</strong>{" "}
            <span className="tabular-nums">
              {daysBack === 0
                ? "Live (Today)"
                : `${daysBack} day${daysBack === 1 ? "" : "s"} ago (${asOfIso?.slice(0, 10)})`}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={60}
            step={1}
            value={daysBack}
            aria-label="Scrub bi-temporal knowledge graph date in days ago"
            onChange={(e) => setDaysBack(Number(e.target.value))}
            className="kg-time-slider"
          />
          {daysBack > 0 ? (
            <button type="button" className="btn ghost sm" onClick={() => setDaysBack(0)}>
              Jump to Today
            </button>
          ) : (
            <span className="muted small kg-acl-note">
              <ShieldCheck size={13} aria-hidden /> Source-ACL &amp; NDA isolated
            </span>
          )}
        </div>
      </section>

      <Await state={graph} skeleton={3}>
        {(d) => (
          <div className="stack">
            <div className="kg-kpi-strip tabular-nums">
              <div className="kg-kpi">
                <span className="kg-kpi-val">{d.stats.nodes}</span>
                <span className="kg-kpi-lbl">
                  <Network size={12} aria-hidden /> Visible Nodes
                </span>
              </div>
              <div className="kg-kpi">
                <span className="kg-kpi-val">{d.stats.edges}</span>
                <span className="kg-kpi-lbl">Typed Edges</span>
              </div>
              <div className="kg-kpi accent-cyan">
                <span className="kg-kpi-val">{d.stats.crossBrainBridges}</span>
                <span className="kg-kpi-lbl">Cross-Brain Bridges</span>
              </div>
              <div className="kg-kpi accent-amber">
                <span className="kg-kpi-val">{d.stats.causalLinks}</span>
                <span className="kg-kpi-lbl">Causal Links</span>
              </div>
              <div className={`kg-kpi${d.stats.conflicts > 0 ? " accent-red" : ""}`}>
                <span className="kg-kpi-val">{d.stats.conflicts}</span>
                <span className="kg-kpi-lbl">Truth Conflicts</span>
              </div>
              <div className="kg-kpi">
                <span className="kg-kpi-val">{d.brainsScanned}</span>
                <span className="kg-kpi-lbl">Admitted Brains</span>
              </div>
            </div>

            {d.nodes.length ? (
              <KnowledgeGraphCanvas
                nodes={d.nodes}
                edges={d.edges}
                title={`Knowledge Graph (${scope})`}
                showDepartmentBadge
              />
            ) : (
              <Empty title="No nodes match this slice">
                Adjust the bi-temporal date slider or enable Memory &amp; Wiki layers to inspect
                this scope.
              </Empty>
            )}
          </div>
        )}
      </Await>
    </div>
  );
}
