// Hybrid Enterprise Brain Memory Workbench (lazy-loaded inside BrainPage).
// Combines Hindsight biomimetic memory networks (World, Experience, Observation, Mental Models),
// MemGPT/Letta Directives, Graphiti bi-temporal `asOf` queries & belief revision, 4-way TEMPR
// recall telemetry, multi-hop causal tracing, Memory Defense, SWR instant load, Draft Autosave,
// Undo-over-Confirm, and optional external `hindsightai/hindsight` bridge config.

import {
  AlertTriangle,
  Archive,
  Brain,
  Clock,
  Cpu,
  Download,
  FileCode2,
  GitBranch,
  History,
  Layers,
  Link2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  Sparkles,
} from "lucide-react";
import { type FormEvent, useState } from "react";
import { ApiError } from "../../api";
import { Modal } from "../../components/Modal";
import { Await, Empty, ErrorBox } from "../../components/ui";
import { useDraft } from "../../lib/autosave";
import { swrInvalidate } from "../../lib/swr";
import { ago } from "../../lib/time";
import { useApp } from "../../state";
import { useApi } from "../../useApi";
import {
  type BeaconSkillExport,
  beaconApi,
  type MemoryCausalChainResponse,
  type MemoryConflictHintView,
  type MemoryConflictPairView,
  type MemoryRecallResponse,
  type MemoryReflectResponse,
  type MemoryUnitView,
  memoryApi,
} from "../mcp/api";

function downloadTextFile(filename: string, content: string, mime: string): void {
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

export function MemoryTab({ brainId }: { brainId: string }) {
  const { say } = useApp();
  const [subView, setSubView] = useState<"overview" | "timeline" | "conflicts">("overview");
  const [skillPreview, setSkillPreview] = useState<BeaconSkillExport | null>(null);
  const [exportingSkillId, setExportingSkillId] = useState<string | null>(null);
  const overview = useApi(() => memoryApi.overview(brainId), [brainId], {
    swrKey: `memory:${brainId}`,
  });

  const onExportSkill = async (unitId: string) => {
    setExportingSkillId(unitId);
    try {
      const skill = await beaconApi.exportSkill(brainId, unitId);
      setSkillPreview(skill);
    } catch (ex) {
      say(ex instanceof ApiError ? ex.reason : "Could not export Agent Skill.");
    } finally {
      setExportingSkillId(null);
    }
  };

  // Lazy-loaded Timeline & Conflicts panels
  const [timelineItems, setTimelineItems] = useState<MemoryUnitView[] | null>(null);
  const [loadingTimeline, setLoadingTimeline] = useState(false);
  const [conflictPairs, setConflictPairs] = useState<MemoryConflictPairView[] | null>(null);
  const [canResolveConflicts, setCanResolveConflicts] = useState(false);
  const [loadingConflicts, setLoadingConflicts] = useState(false);

  const loadTimeline = async () => {
    setLoadingTimeline(true);
    setErr(null);
    try {
      const r = await memoryApi.timeline(brainId, 120);
      setTimelineItems(r.items);
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Could not load memory timeline.");
    } finally {
      setLoadingTimeline(false);
    }
  };

  const loadConflicts = async () => {
    setLoadingConflicts(true);
    setErr(null);
    try {
      const r = await memoryApi.conflicts(brainId);
      setConflictPairs(r.conflicts);
      setCanResolveConflicts(r.canResolve);
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Could not check memory conflicts.");
    } finally {
      setLoadingConflicts(false);
    }
  };

  const switchSubView = (next: "overview" | "timeline" | "conflicts") => {
    setSubView(next);
    if (next === "timeline") void loadTimeline();
    if (next === "conflicts") void loadConflicts();
  };

  const onRestoreUnit = async (unitId: string) => {
    setErr(null);
    try {
      await memoryApi.restoreUnit(brainId, unitId);
      swrInvalidate(`memory:${brainId}`);
      say("Memory restored to active recall.");
      overview.reload();
      if (subView === "timeline") void loadTimeline();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Could not restore memory.");
    }
  };

  const onResolveConflict = async (pair: MemoryConflictPairView) => {
    setErr(null);
    try {
      await memoryApi.resolveConflict(brainId, pair.older.id, pair.newer.id);
      setConflictPairs((prev) => (prev ? prev.filter((p) => p.id !== pair.id) : prev));
      swrInvalidate(`memory:${brainId}`);
      overview.reload();
      say("Kept newer fact and superseded older belief (history preserved).", {
        undoLabel: "Undo",
        undo: async () => {
          await memoryApi.restoreUnit(brainId, pair.older.id);
          swrInvalidate(`memory:${brainId}`);
          overview.reload();
          void loadConflicts();
        },
      });
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Could not resolve conflict.");
    }
  };

  const onExport = async (format: "md" | "json") => {
    setErr(null);
    try {
      const [ov, tl] = await Promise.all([
        memoryApi.overview(brainId),
        memoryApi.timeline(brainId, 200),
      ]);
      if (format === "json") {
        downloadTextFile(
          `secondary-memory-${brainId}.json`,
          `${JSON.stringify({ brainId, overview: ov, timeline: tl }, null, 2)}\n`,
          "application/json",
        );
      } else {
        const md = [
          `# Brain Memory Export: ${tl.brainName}`,
          "",
          ...tl.items.map(
            (u) =>
              `- **${u.bankType}** (${u.status}, ${u.recordedAt.slice(0, 10)}, proof:${u.proofCount}, \`${u.id}\`): ${u.text}`,
          ),
        ].join("\n");
        downloadTextFile(`secondary-memory-${brainId}.md`, `${md}\n`, "text/markdown");
      }
      say(`Exported ${tl.items.length} memory records as ${format.toUpperCase()}.`);
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Export failed.");
    }
  };

  // Retain state with zero-lost-work draft autosave
  const contentDraft = useDraft(`mem.retain.${brainId}`, "");
  const content = contentDraft.value;
  const setContent = contentDraft.setValue;
  const [memType, setMemType] = useState<"world" | "experience">("world");
  const [context, setContext] = useState("");
  const [autoSupersede, setAutoSupersede] = useState(false);
  const [retaining, setRetaining] = useState(false);
  const [conflicts, setConflicts] = useState<MemoryConflictHintView[]>([]);

  // Recall / Reflect / Causal Chain state
  const [query, setQuery] = useState("");
  const [asOf, setAsOf] = useState("");
  const [searching, setSearching] = useState(false);
  const [recallRes, setRecallRes] = useState<MemoryRecallResponse | null>(null);
  const [reflectRes, setReflectRes] = useState<
    (MemoryReflectResponse & { processor?: "anthropic" | "deterministic" }) | null
  >(null);
  const [causalChain, setCausalChain] = useState<MemoryCausalChainResponse | null>(null);
  const [tracingId, setTracingId] = useState<string | null>(null);

  // Mental Model & Directive composers
  const [mmName, setMmName] = useState("");
  const [mmQuestion, setMmQuestion] = useState("");
  const [dirText, setDirText] = useState("");
  const [consolidating, setConsolidating] = useState(false);

  // Hindsight External Bridge config
  const [showBridge, setShowBridge] = useState(false);
  const [hsUrl, setHsUrl] = useState("");
  const [hsBank, setHsBank] = useState("");
  const [hsKey, setHsKey] = useState("");
  const [defenseMode, setDefenseMode] = useState<"redact" | "block">("redact");
  const [savingCfg, setSavingCfg] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const onRetain = async (e: FormEvent) => {
    e.preventDefault();
    if (content.trim().length < 3 || retaining) return;
    setRetaining(true);
    setErr(null);
    setConflicts([]);
    try {
      const r = await memoryApi.retain(brainId, {
        content: content.trim(),
        type: memType,
        ...(context.trim() ? { context: context.trim() } : {}),
        ...(autoSupersede ? { autoSupersede: true } : {}),
      });
      contentDraft.clearDraft();
      setContext("");
      setConflicts(r.conflicts ?? []);
      swrInvalidate(`memory:${brainId}`);
      const redacted = r.defense.redactedTypes.length
        ? ` (Memory Defense scrubbed: ${r.defense.redactedTypes.join(", ")})`
        : "";
      const ext = r.externalHindsight.mirrored ? " + synced to Hindsight" : "";
      const sup = r.supersededIds?.length ? ` · superseded ${r.supersededIds.length} older` : "";
      say(
        `Saved ${memType} memory (${r.entities.length} entities, ${r.linksCreated} links${sup}${redacted}${ext}).`,
        {
          undoLabel: "Undo",
          undo: async () => {
            await memoryApi.archiveUnit(brainId, r.unit.id);
            swrInvalidate(`memory:${brainId}`);
            overview.reload();
          },
        },
      );
      overview.reload();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Could not save memory.");
    } finally {
      setRetaining(false);
    }
  };

  const onArchiveUnit = async (unitId: string) => {
    setErr(null);
    try {
      await memoryApi.archiveUnit(brainId, unitId);
      setConflicts((list) => list.filter((c) => c.unitId !== unitId));
      overview.reload();
      say("Memory archived (still queryable via point-in-time history).", {
        undoLabel: "Undo",
        undo: async () => {
          await memoryApi.restoreUnit(brainId, unitId);
          overview.reload();
        },
      });
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Could not archive memory.");
    }
  };

  const onTraceCausal = async (unitId: string) => {
    setTracingId(unitId);
    setErr(null);
    try {
      const chain = await memoryApi.causalChain(brainId, unitId, 3);
      setCausalChain(chain);
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Could not trace causal chain.");
    } finally {
      setTracingId(null);
    }
  };

  const onRecall = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!query.trim() || searching) return;
    setSearching(true);
    setErr(null);
    setReflectRes(null);
    try {
      const r = await memoryApi.recall(brainId, {
        query: query.trim(),
        ...(asOf.trim() ? { asOf: asOf.trim() } : {}),
      });
      setRecallRes(r);
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Search failed.");
    } finally {
      setSearching(false);
    }
  };

  const onReflect = async () => {
    if (!query.trim() || searching) return;
    setSearching(true);
    setErr(null);
    try {
      const r = await memoryApi.reflect(brainId, {
        query: query.trim(),
        ...(asOf.trim() ? { asOf: asOf.trim() } : {}),
      });
      setReflectRes(r);
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Synthesis failed.");
    } finally {
      setSearching(false);
    }
  };

  const onConsolidate = async () => {
    if (consolidating) return;
    setConsolidating(true);
    setErr(null);
    try {
      const r = await memoryApi.consolidate(brainId);
      say(
        `Consolidated ${r.unitsProcessed} memories: ${r.observationsCreated} new observations, ${r.observationsRefined} refined, ${r.mentalModelsRefreshed} mental models refreshed.`,
      );
      overview.reload();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Consolidation failed.");
    } finally {
      setConsolidating(false);
    }
  };

  const onAddModel = async (e: FormEvent) => {
    e.preventDefault();
    if (!mmName.trim() || !mmQuestion.trim()) return;
    setErr(null);
    try {
      await memoryApi.addMentalModel(brainId, { name: mmName.trim(), question: mmQuestion.trim() });
      setMmName("");
      setMmQuestion("");
      say("Standing mental model created and hydrated.");
      overview.reload();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Could not create mental model.");
    }
  };

  const onAddDirective = async (e: FormEvent) => {
    e.preventDefault();
    if (dirText.trim().length < 5) return;
    setErr(null);
    try {
      await memoryApi.addDirective(brainId, { text: dirText.trim() });
      setDirText("");
      say("Brain directive saved.");
      overview.reload();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Could not add directive.");
    }
  };

  const onSaveBridge = async (e: FormEvent) => {
    e.preventDefault();
    setSavingCfg(true);
    setErr(null);
    try {
      const r = await memoryApi.updateConfig(brainId, {
        defenseMode,
        hindsightUrl: hsUrl.trim() || null,
        hindsightBankId: hsBank.trim() || null,
        ...(hsKey.trim() ? { apiKey: hsKey.trim() } : {}),
        testConnection: Boolean(hsUrl.trim()),
      });
      setHsKey("");
      const healthMsg = r.health
        ? r.health.ok
          ? ` Hindsight reachable (${r.health.latencyMs} ms).`
          : ` Warning: Hindsight check returned ${r.health.detail ?? r.health.status}.`
        : "";
      say(`Memory settings saved.${healthMsg}`);
      setShowBridge(false);
      overview.reload();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Could not update memory settings.");
    } finally {
      setSavingCfg(false);
    }
  };

  return (
    <section className="stack" aria-label="Enterprise Brain Memory" data-testid="memory-tab">
      <div className="sec-head">
        <div>
          <h2>
            <Brain size={18} aria-hidden /> Living Brain Memory
          </h2>
          <p className="muted small">
            Structured facts, experiences, consolidated observations, standing mental models,
            point-in-time history, and automatic secret screening.
          </p>
        </div>
        <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
          {overview.data?.canContribute ? (
            <button
              type="button"
              className="btn soft sm"
              disabled={consolidating}
              onClick={onConsolidate}
            >
              <RefreshCw size={14} aria-hidden />{" "}
              {consolidating ? "Consolidating..." : "Consolidate"}
            </button>
          ) : null}
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => void onExport("md")}
            title="Download portable Markdown bundle"
            data-testid="memory-export-md"
          >
            <Download size={14} aria-hidden /> Export MD
          </button>
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => void onExport("json")}
            title="Download portable JSON bundle"
          >
            <Download size={14} aria-hidden /> JSON
          </button>
          {overview.data?.canManage ? (
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                if (overview.data) {
                  setHsUrl(overview.data.config.hindsight.url ?? "");
                  setHsBank(overview.data.config.hindsight.bankId ?? "");
                  setDefenseMode(overview.data.config.defenseMode);
                }
                setShowBridge((v) => !v);
              }}
            >
              <Cpu size={14} aria-hidden /> Hindsight Bridge
            </button>
          ) : null}
        </div>
      </div>

      {/* Sub-view switcher: Overview & Recall | Timeline & History | Conflicts */}
      <div className="mem-subtabs" role="tablist" aria-label="Memory views">
        <button
          type="button"
          role="tab"
          aria-selected={subView === "overview"}
          className={`mem-subtab${subView === "overview" ? " active" : ""}`}
          onClick={() => switchSubView("overview")}
        >
          <Layers size={14} aria-hidden /> Overview & Recall
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subView === "timeline"}
          className={`mem-subtab${subView === "timeline" ? " active" : ""}`}
          onClick={() => switchSubView("timeline")}
          data-testid="memory-subtab-timeline"
        >
          <History size={14} aria-hidden /> Timeline & History
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subView === "conflicts"}
          className={`mem-subtab${subView === "conflicts" ? " active" : ""}`}
          onClick={() => switchSubView("conflicts")}
          data-testid="memory-subtab-conflicts"
        >
          <AlertTriangle size={14} aria-hidden /> Contradictions
          {conflictPairs && conflictPairs.length > 0 ? (
            <span className="ag-badge tabular-nums">{conflictPairs.length}</span>
          ) : null}
        </button>
      </div>

      {err ? <ErrorBox message={err} /> : null}

      {subView === "timeline" ? (
        <div className="card stack" data-testid="memory-timeline-panel">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h3 style={{ margin: 0 }}>
              <History size={16} aria-hidden /> Bi-Temporal Belief Timeline
            </h3>
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => void loadTimeline()}
              disabled={loadingTimeline}
            >
              <RefreshCw size={13} aria-hidden /> Refresh
            </button>
          </div>
          <p className="muted small" style={{ margin: 0 }}>
            Every active, superseded, and archived memory in chronological order. Restore any past
            belief to active recall at any time.
          </p>
          {loadingTimeline && !timelineItems ? (
            <div className="stack">
              <div className="skel skel-row" />
              <div className="skel skel-row" />
            </div>
          ) : timelineItems && timelineItems.length > 0 ? (
            <ol className="mem-timeline">
              {timelineItems.map((u) => (
                <li key={u.id} className={`mem-tl-item mem-tl-${u.status}`}>
                  <div className="mem-tl-head">
                    <span className="tag outline">{u.bankType.replace("_", " ")}</span>
                    <span className={`ag-badge mem-status-${u.status}`}>{u.status}</span>
                    <span className="muted small tabular-nums">
                      recorded {u.recordedAt.slice(0, 10)}
                      {u.invalidAt ? ` · ended ${u.invalidAt.slice(0, 10)}` : ""}
                    </span>
                    <span className="mem-unit-actions">
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() => void onTraceCausal(u.id)}
                      >
                        <GitBranch size={12} aria-hidden /> Trace
                      </button>
                      {u.status !== "active" ? (
                        <button
                          type="button"
                          className="btn soft sm"
                          onClick={() => void onRestoreUnit(u.id)}
                          data-testid={`restore-unit-${u.id}`}
                        >
                          <RotateCcw size={12} aria-hidden /> Restore
                        </button>
                      ) : null}
                    </span>
                  </div>
                  <p style={{ margin: "6px 0 2px" }}>{u.text}</p>
                  {u.supersededBy ? (
                    <p className="muted small" style={{ margin: 0 }}>
                      Superseded by <code>{u.supersededBy}</code>
                    </p>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : (
            <Empty title="No timeline history yet">
              Save a memory or publish a wiki page to begin recording bi-temporal belief history.
            </Empty>
          )}
        </div>
      ) : null}

      {subView === "conflicts" ? (
        <div className="card stack" data-testid="memory-conflicts-panel">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h3 style={{ margin: 0 }}>
              <AlertTriangle size={16} aria-hidden /> Unresolved Belief Contradictions
            </h3>
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => void loadConflicts()}
              disabled={loadingConflicts}
            >
              <RefreshCw size={13} aria-hidden /> Scan
            </button>
          </div>
          {loadingConflicts && !conflictPairs ? (
            <div className="stack">
              <div className="skel skel-row" />
              <div className="skel skel-row" />
            </div>
          ) : conflictPairs && conflictPairs.length > 0 ? (
            <ul className="stack" style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {conflictPairs.map((pair) => (
                <li key={pair.id} className="mem-conflict-pair">
                  <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                    <span className="muted small">
                      Signal: <strong>{pair.reason}</strong> (overlap{" "}
                      {Math.round(pair.similarity * 100)}%)
                    </span>
                    {canResolveConflicts ? (
                      <button
                        type="button"
                        className="btn primary sm"
                        onClick={() => void onResolveConflict(pair)}
                        data-testid={`resolve-conflict-${pair.id}`}
                      >
                        Keep newer & supersede older
                      </button>
                    ) : null}
                  </div>
                  <div className="mem-conflict-compare">
                    <div className="mem-conflict-side newer">
                      <span className="ag-badge">Newer ({pair.newer.recordedAt.slice(0, 10)})</span>
                      <p>{pair.newer.text}</p>
                    </div>
                    <div className="mem-conflict-side older">
                      <span className="tag outline">
                        Older ({pair.older.recordedAt.slice(0, 10)})
                      </span>
                      <p>{pair.older.text}</p>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No active contradictions">
              All active facts and experiences in this brain are mutually consistent.
            </Empty>
          )}
        </div>
      ) : null}

      {/* Contradiction / Belief-Revision Alert */}
      {conflicts.length > 0 ? (
        <div className="mem-conflict-box stack" role="status" data-testid="memory-conflicts">
          <div className="row" style={{ gap: 8 }}>
            <AlertTriangle size={15} aria-hidden />
            <strong>Possible update to existing memory detected</strong>
          </div>
          <ul className="rows">
            {conflicts.map((cf) => (
              <li key={cf.unitId} className="rowline">
                <div style={{ flex: 1 }}>
                  <p style={{ margin: 0 }}>{cf.text}</p>
                  <p className="muted small" style={{ margin: "2px 0 0" }}>
                    Signal: {cf.reason} ·{" "}
                    {cf.superseded ? "Automatically superseded" : "Still active"}
                  </p>
                </div>
                {!cf.superseded ? (
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => void onArchiveUnit(cf.unitId)}
                  >
                    <Archive size={13} aria-hidden /> Archive older
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Multi-Hop Causal Chain Inspector */}
      {causalChain ? (
        <div
          className="mem-causal-box stack"
          role="region"
          aria-label="Causal chain inspector"
          data-testid="causal-chain"
        >
          <div className="row" style={{ justifyContent: "space-between" }}>
            <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <GitBranch size={15} aria-hidden /> Causal & History Chain
            </strong>
            <button type="button" className="btn ghost sm" onClick={() => setCausalChain(null)}>
              Close
            </button>
          </div>
          {causalChain.upstream.length ? (
            <div>
              <p className="muted small" style={{ margin: "0 0 4px" }}>
                Upstream causes & prior versions ({causalChain.upstream.length})
              </p>
              <ul className="rows">
                {causalChain.upstream.map((n) => (
                  <li key={n.unit.id} className="rowline">
                    <span className="ag-badge">
                      hop {n.depth} · {n.relation}
                    </span>{" "}
                    {n.unit.text}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="card" style={{ padding: "8px 12px" }}>
            <span className="tag outline">{causalChain.root.bankType}</span>{" "}
            <strong>Selected memory:</strong> {causalChain.root.text}
          </div>
          {causalChain.downstream.length ? (
            <div>
              <p className="muted small" style={{ margin: "0 0 4px" }}>
                Downstream effects ({causalChain.downstream.length})
              </p>
              <ul className="rows">
                {causalChain.downstream.map((n) => (
                  <li key={n.unit.id} className="rowline">
                    <span className="ag-badge ag-b-commitment">
                      hop {n.depth} · {n.relation}
                    </span>{" "}
                    {n.unit.text}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {!causalChain.upstream.length && !causalChain.downstream.length ? (
            <p className="muted small" style={{ margin: 0 }}>
              No linked upstream causes or downstream effects recorded for this memory yet.
            </p>
          ) : null}
        </div>
      ) : null}

      <Await state={overview} skeleton={3}>
        {(d) => (
          <>
            {/* 4-Layer Memory Stats Strip */}
            <div className="ag-status-strip">
              <div className="ag-pill">
                <span className="ag-pill-v tabular-nums">{d.stats.counts.mental_model}</span>
                <span className="ag-pill-l">Mental models</span>
              </div>
              <div className="ag-pill good">
                <span className="ag-pill-v tabular-nums">{d.stats.counts.observation}</span>
                <span className="ag-pill-l">Observations</span>
              </div>
              <div className="ag-pill accent">
                <span className="ag-pill-v tabular-nums">
                  {d.stats.counts.world + d.stats.counts.experience}
                </span>
                <span className="ag-pill-l">Facts & events</span>
              </div>
              <div className="ag-pill">
                <span className="ag-pill-v tabular-nums">{d.stats.entities}</span>
                <span className="ag-pill-l">Entities</span>
              </div>
              <div className="ag-pill">
                <span className="ag-pill-v tabular-nums">{d.stats.links}</span>
                <span className="ag-pill-l">Linked signals</span>
              </div>
              <div className="ag-pill">
                <span className="ag-pill-v tabular-nums">{d.stats.counts.directive}</span>
                <span className="ag-pill-l">Directives</span>
              </div>
            </div>

            {(() => {
              const facts = d.stats.counts.world + d.stats.counts.experience;
              const obs = d.stats.counts.observation;
              const models = d.stats.counts.mental_model;
              const dirs = d.stats.counts.directive;
              const weakClaims = d.memories.filter(
                (u) =>
                  (u.bankType === "world" || u.bankType === "experience") &&
                  u.proofCount <= 1 &&
                  u.confidence < 0.78,
              ).length;
              const activeConflicts =
                (conflictPairs?.length ?? 0) + conflicts.filter((c) => !c.superseded).length;
              const consistency = Math.max(0, 100 - activeConflicts * 15);
              const consolidation =
                facts === 0 ? 45 : obs > 0 ? Math.min(100, 75 + (models > 0 ? 25 : 0)) : 35;
              const corroboration =
                facts === 0
                  ? 50
                  : Math.max(30, Math.round(100 - (weakClaims / Math.max(1, facts)) * 120));
              const governance = dirs > 0 ? 100 : facts > 0 ? 55 : 40;
              const brainMemScore = Math.round(
                consistency * 0.35 + consolidation * 0.25 + corroboration * 0.2 + governance * 0.2,
              );
              const planSteps: {
                id: string;
                priority: "critical" | "high" | "medium";
                title: string;
                reason: string;
                actionLabel: string;
                onRun: () => void;
              }[] = [];
              if (activeConflicts > 0) {
                planSteps.push({
                  id: "conflicts",
                  priority: "critical",
                  title: `Resolve ${activeConflicts} active contradiction${activeConflicts === 1 ? "" : "s"}`,
                  reason: "Conflicting beliefs lower consistency and can produce split answers.",
                  actionLabel: "Open Contradictions",
                  onRun: () => switchSubView("conflicts"),
                });
              }
              if (facts >= 3 && obs === 0 && d.canContribute) {
                planSteps.push({
                  id: "consolidate",
                  priority: "high",
                  title: `Consolidate ${facts} retained facts into observations`,
                  reason:
                    "Synthesizing facts builds entity links and refreshes standing mental models.",
                  actionLabel: consolidating ? "Consolidating..." : "Run consolidation",
                  onRun: () => void onConsolidate(),
                });
              }
              if (weakClaims > 0) {
                planSteps.push({
                  id: "corroborate",
                  priority: "medium",
                  title: `Corroborate ${weakClaims} single-source claim${weakClaims === 1 ? "" : "s"}`,
                  reason: "Low-confidence facts benefit from a second source or reviewer check.",
                  actionLabel: "Open Timeline",
                  onRun: () => switchSubView("timeline"),
                });
              }
              if (dirs === 0 && d.canManage) {
                planSteps.push({
                  id: "directive",
                  priority: "medium",
                  title: "Define a standing directive for this brain",
                  reason: "Directives enforce policy guardrails during recall and reflection.",
                  actionLabel: "Add directive below",
                  onRun: () => document.getElementById("mem-dir-input")?.focus(),
                });
              }
              if (brainMemScore >= 80 && planSteps.length === 0) return null;
              const tone = brainMemScore >= 80 ? "good" : brainMemScore >= 55 ? "warn" : "bad";
              return (
                <div className={`mem-rem-box tone-${tone}`} data-testid="brain-memory-remediation">
                  <div className="mem-rem-head">
                    <div className="mem-rem-title">
                      <AlertTriangle size={15} aria-hidden />
                      <strong>
                        Memory Health {brainMemScore}%{" "}
                        {brainMemScore < 75 ? "· Remediation Plan" : "· Recommended Maintenance"}
                      </strong>
                    </div>
                    <span className="muted small tabular-nums">Target: 75%+</span>
                  </div>
                  <ol className="mem-rem-list">
                    {planSteps.map((st) => (
                      <li key={st.id} className="mem-rem-row">
                        <div className="mem-rem-body">
                          <div className="mem-rem-line">
                            <span className={`mem-rem-pri pri-${st.priority}`}>{st.priority}</span>
                            <strong>{st.title}</strong>
                          </div>
                          <p className="muted small">{st.reason}</p>
                        </div>
                        <button
                          type="button"
                          className="btn soft sm"
                          disabled={st.id === "consolidate" && consolidating}
                          onClick={st.onRun}
                        >
                          {st.actionLabel}
                        </button>
                      </li>
                    ))}
                  </ol>
                </div>
              );
            })()}

            {/* External Hindsight Server Bridge Panel */}
            {showBridge && d.canManage ? (
              <form className="card stack" onSubmit={onSaveBridge}>
                <h3>
                  <Cpu size={16} aria-hidden /> External Hindsight AI Bridge & Memory Defense
                </h3>
                {!d.config.hindsight.allowed ? (
                  <p className="muted small">
                    <Shield size={13} aria-hidden />{" "}
                    {d.config.hindsight.blockedReason ??
                      "External Hindsight server bridge is disabled by policy on this brain. Native EU Durable Object memory stays 100% active."}
                  </p>
                ) : (
                  <>
                    <p className="muted small">
                      Connect a self-hosted <code>hindsightai/hindsight</code> server (run{" "}
                      <code>scripts/setup-hindsight.sh</code>) or Hindsight Cloud bank to pair
                      vector + cross-encoder recall with Secondary&apos;s governed memory engine.
                    </p>
                    <div className="mcp-store-grid">
                      <div className="field">
                        <label htmlFor="hs-url">Hindsight API URL</label>
                        <input
                          id="hs-url"
                          className="input"
                          value={hsUrl}
                          placeholder="https://api.hindsight.ai or http://localhost:8888"
                          onChange={(e) => setHsUrl(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="hs-bank">Hindsight Bank ID</label>
                        <input
                          id="hs-bank"
                          className="input"
                          value={hsBank}
                          placeholder={`${brainId}_bank`}
                          onChange={(e) => setHsBank(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="mcp-store-grid">
                      <div className="field">
                        <label htmlFor="hs-key">
                          API Key{" "}
                          {d.config.hindsight.secretHint
                            ? `(saved ${d.config.hindsight.secretHint})`
                            : "(optional)"}
                        </label>
                        <input
                          id="hs-key"
                          type="password"
                          className="input"
                          value={hsKey}
                          placeholder="Leave blank to keep existing"
                          onChange={(e) => setHsKey(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="hs-def">Memory Defense mode</label>
                        <select
                          id="hs-def"
                          className="select"
                          value={defenseMode}
                          onChange={(e) => setDefenseMode(e.target.value as "redact" | "block")}
                        >
                          <option value="redact">Redact secrets & cards in place</option>
                          <option value="block">Block writes containing secrets</option>
                        </select>
                      </div>
                    </div>
                  </>
                )}
                <div className="row">
                  <button type="submit" className="btn primary sm" disabled={savingCfg}>
                    {savingCfg ? "Saving..." : "Save settings"}
                  </button>
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => setShowBridge(false)}
                  >
                    Close
                  </button>
                </div>
              </form>
            ) : null}

            {/* Memory Search & Synthesis */}
            <div className="card stack">
              <h3>
                <Search size={16} aria-hidden /> Search & Synthesize Memory
              </h3>
              <form className="row" onSubmit={onRecall}>
                <input
                  className="input"
                  value={query}
                  placeholder='Ask or search (e.g. "What risks happened in Q1 2026?" or "What caused the delay?")'
                  aria-label="Memory search query"
                  onChange={(e) => setQuery(e.target.value)}
                />
                <input
                  className="input"
                  style={{ maxWidth: 190 }}
                  value={asOf}
                  placeholder="As of YYYY-MM-DD"
                  aria-label="Point-in-time date"
                  onChange={(e) => setAsOf(e.target.value)}
                />
                <button
                  type="submit"
                  className="btn primary sm"
                  disabled={searching || !query.trim()}
                >
                  <Search size={14} aria-hidden /> Search
                </button>
                <button
                  type="button"
                  className="btn soft sm"
                  disabled={searching || !query.trim()}
                  onClick={onReflect}
                >
                  <Sparkles size={14} aria-hidden /> Synthesize
                </button>
              </form>

              {reflectRes ? (
                <div className="stack">
                  <div className="row">
                    <span className="ag-badge ag-st-ok">Synthesized Brief</span>
                    <span className="muted small tabular-nums">
                      Skepticism {reflectRes.disposition.skepticism}/5 · Literalism{" "}
                      {reflectRes.disposition.literalism}/5 · Empathy{" "}
                      {reflectRes.disposition.empathy}/5
                    </span>
                    {reflectRes.basedOn.externalHindsightUsed ? (
                      <span className="ag-badge">Hindsight Federated</span>
                    ) : null}
                  </div>
                  <pre className="mcp-pre" style={{ whiteSpace: "pre-wrap" }}>
                    {reflectRes.answer}
                  </pre>
                </div>
              ) : null}

              {recallRes ? (
                <div className="stack">
                  <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
                    <span className="muted small tabular-nums">
                      {recallRes.results.length} matched · {recallRes.tokensUsed} tokens
                    </span>
                    {recallRes.temporalWindow ? (
                      <span className="ag-badge">
                        <Clock size={11} aria-hidden /> {recallRes.temporalWindow.label}
                      </span>
                    ) : null}
                    <details className="muted small">
                      <summary style={{ cursor: "pointer" }}>Retrieval breakdown</summary>
                      <span className="tabular-nums">
                        semantic={recallRes.armCounts.semantic} · keyword=
                        {recallRes.armCounts.bm25} · graph={recallRes.armCounts.graph} · temporal=
                        {recallRes.armCounts.temporal}
                        {recallRes.armCounts.external > 0
                          ? ` · hindsight=${recallRes.armCounts.external}`
                          : ""}
                      </span>
                    </details>
                  </div>
                  {recallRes.results.length ? (
                    <ul className="rows">
                      {recallRes.results.map((h) => (
                        <li key={h.unit.id} className="rowline">
                          <div style={{ flex: 1 }}>
                            <div className="row" style={{ gap: 6, marginBottom: 4 }}>
                              <span className="tag outline">{h.unit.bankType}</span>
                              {h.causalLinks.length ? (
                                <span className="ag-badge ag-b-commitment">
                                  <Link2 size={11} aria-hidden /> {h.causalLinks[0]?.relation}
                                </span>
                              ) : null}
                              <span className="mem-unit-actions">
                                <button
                                  type="button"
                                  className="btn ghost sm"
                                  disabled={tracingId === h.unit.id}
                                  onClick={() => void onTraceCausal(h.unit.id)}
                                >
                                  <GitBranch size={12} aria-hidden /> Trace causes
                                </button>
                                {d.canContribute ? (
                                  <button
                                    type="button"
                                    className="btn ghost sm"
                                    aria-label="Archive memory"
                                    onClick={() => void onArchiveUnit(h.unit.id)}
                                  >
                                    <Archive size={12} aria-hidden />
                                  </button>
                                ) : null}
                              </span>
                            </div>
                            <p>{h.unit.text}</p>
                            <p className="muted small tabular-nums">
                              proof {h.unit.proofCount} · confidence{" "}
                              {Math.round(h.unit.confidence * 100)}% ·{" "}
                              {h.unit.occurredStart.slice(0, 10)}
                              {h.unit.entities.length ? ` · ${h.unit.entities.join(", ")}` : ""}
                            </p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted small">No memories matched this query yet.</p>
                  )}
                </div>
              ) : null}
            </div>

            {/* Retain Composer with Autosave & Auto-Supersede */}
            {d.canContribute ? (
              <form className="card stack" onSubmit={onRetain}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <h3 style={{ margin: 0 }}>
                    <Plus size={16} aria-hidden /> Save Memory
                  </h3>
                  {contentDraft.restored ? (
                    <span className="draft-pill">Draft restored</span>
                  ) : null}
                </div>
                <div className="mcp-store-grid">
                  <div className="field">
                    <label htmlFor="mem-type">Memory type</label>
                    <select
                      id="mem-type"
                      className="select"
                      value={memType}
                      onChange={(e) => setMemType(e.target.value as "world" | "experience")}
                    >
                      <option value="world">World fact (objective knowledge)</option>
                      <option value="experience">Experience (event, decision, outcome)</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="mem-ctx">Context (optional)</label>
                    <input
                      id="mem-ctx"
                      className="input"
                      value={context}
                      placeholder="e.g. Q2 steering committee, client call"
                      onChange={(e) => setContext(e.target.value)}
                    />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="mem-body">Memory content</label>
                  <textarea
                    id="mem-body"
                    className="textarea"
                    rows={3}
                    value={content}
                    placeholder="Capture a fact, causal chain, or experience. Secrets and payment cards are automatically screened."
                    onChange={(e) => setContent(e.target.value)}
                  />
                </div>
                <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
                  <button
                    type="submit"
                    className="btn primary sm"
                    disabled={retaining || content.trim().length < 3}
                  >
                    {retaining ? "Saving..." : "Save memory"}
                  </button>
                  <label className="row muted small" style={{ gap: 6, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={autoSupersede}
                      onChange={(e) => setAutoSupersede(e.target.checked)}
                    />
                    Auto-supersede conflicting older facts
                  </label>
                  <span className="muted small">
                    <Shield size={12} aria-hidden /> Defense: {d.config.defenseMode}
                    {d.config.hindsight.connected
                      ? ` · Hindsight bank: ${d.config.hindsight.bankId}`
                      : ""}
                  </span>
                </div>
              </form>
            ) : null}

            {/* Standing Mental Models & Directives */}
            <div className="mcp-store-grid">
              <div className="card stack">
                <h3>
                  <Layers size={16} aria-hidden /> Standing Mental Models ({d.mentalModels.length})
                </h3>
                {d.mentalModels.length ? (
                  <ul className="rows">
                    {d.mentalModels.map((mm) => (
                      <li key={mm.id} className="rowline">
                        <div>
                          <strong>{String(mm.meta.name ?? mm.context ?? "Mental model")}</strong>
                          <p className="muted small" style={{ whiteSpace: "pre-wrap" }}>
                            {mm.text}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted small">
                    Define a standing question once; Secondary keeps its answer fresh whenever you
                    consolidate.
                  </p>
                )}
                {d.canContribute ? (
                  <form className="stack" onSubmit={onAddModel}>
                    <input
                      className="input"
                      value={mmName}
                      placeholder="Model name (e.g. Top Delivery Risks)"
                      onChange={(e) => setMmName(e.target.value)}
                    />
                    <div className="row">
                      <input
                        className="input"
                        value={mmQuestion}
                        placeholder="Standing question to keep answered..."
                        onChange={(e) => setMmQuestion(e.target.value)}
                      />
                      <button
                        type="submit"
                        className="btn soft sm"
                        disabled={!mmName.trim() || mmQuestion.trim().length < 5}
                      >
                        Add model
                      </button>
                    </div>
                  </form>
                ) : null}
              </div>

              <div className="card stack">
                <h3>
                  <Shield size={16} aria-hidden /> Brain Directives ({d.directives.length})
                </h3>
                {d.directives.length ? (
                  <ul className="rows">
                    {d.directives.map((dir) => (
                      <li key={dir.id} className="rowline">
                        <div>
                          <p>{dir.text}</p>
                          <p className="muted small tabular-nums">{ago(dir.recordedAt)}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted small">
                    Always-on rules applied whenever this brain synthesizes or answers.
                  </p>
                )}
                {d.canManage || brainId === "me" ? (
                  <form className="row" onSubmit={onAddDirective}>
                    <input
                      id="mem-dir-input"
                      className="input"
                      value={dirText}
                      placeholder="Add rule (e.g. Always verify SLA impact before quoting timelines)"
                      onChange={(e) => setDirText(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="btn soft sm"
                      disabled={dirText.trim().length < 5}
                    >
                      Add rule
                    </button>
                  </form>
                ) : null}
              </div>
            </div>

            {/* Recent World & Experience Memories (with Trace Causes + Archive/Undo) */}
            {d.memories.length ? (
              <div className="card stack">
                <h3>Recent Facts & Experiences ({d.memories.length})</h3>
                <ul className="rows">
                  {d.memories.slice(0, 12).map((u) => (
                    <li key={u.id} className="rowline">
                      <div style={{ flex: 1 }}>
                        <div className="row" style={{ gap: 6, marginBottom: 4 }}>
                          <span className="tag outline">{u.bankType}</span>
                          {u.tags.includes("auto_learned") ? (
                            <span className="ag-badge">auto-learned</span>
                          ) : null}
                          <span className="mem-unit-actions">
                            <button
                              type="button"
                              className="btn ghost sm"
                              disabled={tracingId === u.id}
                              onClick={() => void onTraceCausal(u.id)}
                            >
                              <GitBranch size={12} aria-hidden /> Trace
                            </button>
                            <button
                              type="button"
                              className="btn ghost sm"
                              disabled={exportingSkillId === u.id}
                              onClick={() => void onExportSkill(u.id)}
                              title="Compile this memory into a portable .agents/skills/<slug>/SKILL.md file"
                            >
                              <FileCode2 size={12} aria-hidden />{" "}
                              {exportingSkillId === u.id ? "..." : "SKILL.md"}
                            </button>
                            {d.canContribute ? (
                              <button
                                type="button"
                                className="btn ghost sm"
                                aria-label="Archive memory"
                                onClick={() => void onArchiveUnit(u.id)}
                              >
                                <Archive size={12} aria-hidden />
                              </button>
                            ) : null}
                          </span>
                        </div>
                        <p style={{ margin: "2px 0" }}>{u.text}</p>
                        <p className="muted small tabular-nums" style={{ margin: 0 }}>
                          {u.occurredStart.slice(0, 10)} · confidence{" "}
                          {Math.round(u.confidence * 100)}%
                          {u.entities.length ? ` · ${u.entities.join(", ")}` : ""}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* Consolidated Observations & Canonical Entities */}
            <div className="card stack">
              <h3>Consolidated Observations ({d.observations.length})</h3>
              {d.observations.length ? (
                <ul className="rows">
                  {d.observations.map((obs) => (
                    <li key={obs.id} className="rowline">
                      <div>
                        <p>{obs.text}</p>
                        <p className="muted small tabular-nums">
                          proof {obs.proofCount} · confidence {Math.round(obs.confidence * 100)}% ·
                          revisions {obs.history.length}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="No consolidated observations yet">
                  Save facts or experiences and run Consolidate to build evidence-backed beliefs.
                </Empty>
              )}
            </div>

            {d.entities.length ? (
              <div className="card stack">
                <h3>Canonical Entities ({d.entities.length})</h3>
                <div className="ah-col-chips">
                  {d.entities.slice(0, 24).map((ent) => (
                    <span
                      key={ent.id}
                      className="ag-chip tabular-nums"
                      title={ent.aliases.join(", ") || ent.entityType}
                    >
                      {ent.canonicalName} ({ent.mentionCount})
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        )}
      </Await>

      {skillPreview ? (
        <Modal
          title={`Portable Agent Skill: ${skillPreview.path}`}
          onClose={() => setSkillPreview(null)}
        >
          <div className="stack" style={{ gap: 10 }}>
            <p className="muted small" style={{ margin: 0 }}>
              Generated from verified {skillPreview.brainLabel} memory via Agent Beacon compiler.
            </p>
            <pre className="beacon-pre" style={{ maxHeight: 340, overflow: "auto" }}>
              {skillPreview.content}
            </pre>
            <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
              <button
                type="button"
                className="btn primary sm"
                onClick={() =>
                  downloadTextFile(
                    `${skillPreview.slug}-SKILL.md`,
                    skillPreview.content,
                    "text/markdown;charset=utf-8",
                  )
                }
              >
                <Download size={14} aria-hidden /> Download SKILL.md
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}
