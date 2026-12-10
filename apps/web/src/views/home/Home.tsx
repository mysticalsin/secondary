// Adaptive Knowledge-Driven Home Vision.
// Loads the viewer's inferred Knowledge Profile, domain-adapted GenUI workspace, brains summary,
// recent changes, and FULL server-hydrated leaf bundle in ONE HTTP round-trip (0 waterfalls!).
import type { ActiveLensId, DomainLensId } from "@secondary/contracts/agent-ui";
import {
  ArrowRight,
  Bookmark,
  Brain,
  Briefcase,
  Building2,
  Code2,
  Compass,
  Cpu,
  FileText,
  Info,
  Layers,
  Pin,
  Plus,
  ShieldCheck,
  Sparkles,
  User,
  Zap,
} from "lucide-react";
import { type FormEvent, lazy, Suspense, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AgentRender } from "../../agent/Renderer";
import { type AdaptiveHomeResponse, adaptiveHomeApi, clearResolveCache } from "../../agent/resolve";
import { viewsApi } from "../../agent/views";
import { ApiError } from "../../api";
import { Modal } from "../../components/Modal";
import { Await, Empty } from "../../components/ui";
import { type Key, useI18n } from "../../i18n";
import { useDraft } from "../../lib/autosave";
import { pageLink } from "../../lib/links";
import { displayName } from "../../lib/people";
import { swrInvalidate } from "../../lib/swr";
import { ago } from "../../lib/time";
import { useApp } from "../../state";
import { useApi } from "../../useApi";
import { Ask } from "../ask/Ask";
import { v3 } from "../brains/api";
import { memoryApi } from "../mcp/api";
import { QUESTIONS_CHANGED } from "../waiting/events";

const PinnedGrid = lazy(() => import("../../agent/PinnedGrid"));

const LENS_STORAGE_KEY = "secondary.home.lens";

const LENS_OPTIONS: { id: DomainLensId; icon: typeof Sparkles; labelKey: Key }[] = [
  { id: "auto", icon: Sparkles, labelKey: "ent.home.lens.auto" },
  { id: "business", icon: Briefcase, labelKey: "ent.home.lens.business" },
  { id: "delivery", icon: Cpu, labelKey: "ent.home.lens.delivery" },
  { id: "client", icon: Building2, labelKey: "ent.home.lens.client" },
  { id: "engineering", icon: Code2, labelKey: "ent.home.lens.engineering" },
  { id: "executive", icon: Compass, labelKey: "ent.home.lens.executive" },
  { id: "governance", icon: ShieldCheck, labelKey: "ent.home.lens.governance" },
  { id: "personal", icon: User, labelKey: "ent.home.lens.personal" },
];

const LENS_SET = new Set<string>(LENS_OPTIONS.map((l) => l.id));

function readStoredLens(): DomainLensId {
  try {
    const saved = window.localStorage.getItem(LENS_STORAGE_KEY);
    if (saved && LENS_SET.has(saved)) return saved as DomainLensId;
  } catch {
    // storage unavailable
  }
  return "auto";
}

function QuickCaptureModal({
  brains,
  onClose,
  onSaved,
}: {
  brains: AdaptiveHomeResponse["brains"];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const { say } = useApp();
  const [target, setTarget] = useState<"page" | "memory">("page");
  const [brainId, setBrainId] = useState(brains[0]?.id ?? "me");
  const [kind, setKind] = useState<"note" | "decision" | "risk" | "commitment">("note");
  const [memType, setMemType] = useState<"world" | "experience">("world");
  const [autoSupersede, setAutoSupersede] = useState(true);
  const titleDraft = useDraft("home.capture.title", "");
  const bodyDraft = useDraft("home.capture.body", "");
  const title = titleDraft.value;
  const setTitle = titleDraft.setValue;
  const body = bodyDraft.value;
  const setBody = bodyDraft.setValue;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (target === "page" && !title.trim()) return;
    if (target === "memory" && !(body.trim() || title.trim())) return;
    setBusy(true);
    setErr(null);
    try {
      if (target === "memory") {
        const content = body.trim()
          ? title.trim()
            ? `${title.trim()}: ${body.trim()}`
            : body.trim()
          : title.trim();
        const res = await memoryApi.retain(brainId, {
          content,
          type: memType,
          context: title.trim() || "Quick capture",
          autoSupersede,
        });
        titleDraft.clearDraft();
        bodyDraft.clearDraft();
        clearResolveCache();
        swrInvalidate();
        say(
          res.supersededIds.length
            ? `Saved memory and updated ${res.supersededIds.length} older fact.`
            : "Saved to brain memory.",
          {
            undoLabel: "Undo",
            undo: async () => {
              await memoryApi.archiveUnit(brainId, res.unit.id);
              clearResolveCache();
              swrInvalidate();
              onSaved();
            },
          },
        );
        onSaved();
        onClose();
        return;
      }

      const cleanTitle = title.trim();
      const prefix =
        kind === "decision"
          ? `Decision: ${cleanTitle}\n\n`
          : kind === "risk"
            ? `Risk: ${cleanTitle} (severity: high)\n\n`
            : kind === "commitment"
              ? `Commitment: ${cleanTitle}\n\n`
              : "";
      const markdown = `# ${cleanTitle}\n\n${prefix}${body.trim() || cleanTitle}\n`;
      const res = await v3.pushPage(brainId, {
        title: cleanTitle,
        markdown,
        type: "topic",
      });
      titleDraft.clearDraft();
      bodyDraft.clearDraft();
      say(res.status === "published" ? t("v4.newpage.published") : t("v4.newpage.sent"));
      window.dispatchEvent(new Event(QUESTIONS_CHANGED));
      clearResolveCache();
      swrInvalidate();
      onSaved();
      onClose();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : t("common.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t("ent.home.capture.title")}
      onClose={onClose}
      foot={
        <>
          {titleDraft.restored || bodyDraft.restored ? (
            <span className="draft-pill" style={{ marginRight: "auto" }}>
              Draft restored
            </span>
          ) : null}
          <button type="button" className="btn" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            form="quick-capture-form"
            className="btn primary"
            disabled={busy || (target === "page" ? !title.trim() : !(body.trim() || title.trim()))}
          >
            {busy
              ? t("common.sending")
              : target === "memory"
                ? "Save memory"
                : t("ent.home.capture.save")}
          </button>
        </>
      }
    >
      <form id="quick-capture-form" className="stack" onSubmit={submit}>
        <div className="qc-mode-bar" role="tablist" aria-label="Capture destination">
          <button
            type="button"
            role="tab"
            aria-selected={target === "page"}
            className={`qc-mode-btn${target === "page" ? " active" : ""}`}
            onClick={() => setTarget("page")}
          >
            <FileText size={14} aria-hidden /> Wiki Page
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={target === "memory"}
            className={`qc-mode-btn${target === "memory" ? " active" : ""}`}
            onClick={() => setTarget("memory")}
            data-testid="qc-mode-memory"
          >
            <Brain size={14} aria-hidden /> Brain Memory Fact
          </button>
        </div>
        <div className="mcp-store-grid">
          <div className="field">
            <label htmlFor="qc-brain">{t("ent.home.capture.brain")}</label>
            <select
              id="qc-brain"
              className="select"
              value={brainId}
              onChange={(e) => setBrainId(e.target.value)}
            >
              {brains.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.id === "me" ? t("v4.personal") : b.name} ({b.type})
                </option>
              ))}
            </select>
          </div>
          {target === "page" ? (
            <div className="field">
              <label htmlFor="qc-kind">{t("ent.home.capture.kind")}</label>
              <select
                id="qc-kind"
                className="select"
                value={kind}
                onChange={(e) =>
                  setKind(e.target.value as "note" | "decision" | "risk" | "commitment")
                }
              >
                <option value="note">{t("ent.home.capture.kind.note")}</option>
                <option value="decision">{t("ent.home.capture.kind.decision")}</option>
                <option value="risk">{t("ent.home.capture.kind.risk")}</option>
                <option value="commitment">{t("ent.home.capture.kind.commitment")}</option>
              </select>
            </div>
          ) : (
            <div className="field">
              <label htmlFor="qc-memtype">Memory type</label>
              <select
                id="qc-memtype"
                className="select"
                value={memType}
                onChange={(e) => setMemType(e.target.value as "world" | "experience")}
              >
                <option value="world">World fact</option>
                <option value="experience">Experience / decision</option>
              </select>
            </div>
          )}
        </div>
        <div className="field">
          <label htmlFor="qc-title">
            {target === "memory" ? "Topic / context (optional)" : t("v4.newpage.title")}
          </label>
          <input
            id="qc-title"
            className="input"
            value={title}
            maxLength={120}
            placeholder={
              target === "memory" ? "e.g. Q3 Pricing Cap" : t("ent.home.capture.titlePh")
            }
            onChange={(e) => setTitle(e.target.value)}
            required={target === "page"}
          />
        </div>
        <div className="field">
          <label htmlFor="qc-body">
            {target === "memory" ? "Fact or outcome to remember" : t("v4.newpage.body")}
          </label>
          <textarea
            id="qc-body"
            className="textarea"
            rows={4}
            value={body}
            placeholder={
              target === "memory"
                ? "Enter a concrete fact, commitment, or decision. Secrets are redacted automatically."
                : t("ent.home.capture.bodyPh")
            }
            onChange={(e) => setBody(e.target.value)}
            required={target === "memory"}
          />
        </div>
        {target === "memory" ? (
          <label className="mem-check">
            <input
              type="checkbox"
              checked={autoSupersede}
              onChange={(e) => setAutoSupersede(e.target.checked)}
            />
            <span>Automatically supersede conflicting older facts (preserves history)</span>
          </label>
        ) : (
          <p className="muted small">{t("v4.newpage.note")}</p>
        )}
        {err ? (
          <div className="errorbox" role="alert">
            {err}
          </div>
        ) : null}
      </form>
    </Modal>
  );
}

function ExplainDrawer({
  data,
  domainLabel,
}: {
  data: AdaptiveHomeResponse;
  domainLabel: (d: ActiveLensId) => string;
}) {
  const { t } = useI18n();
  const entries = (Object.entries(data.profile.affinities) as [ActiveLensId, number][]).sort(
    (a, b) => b[1] - a[1],
  );
  const topCols = Object.entries(data.profile.collectionCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);

  return (
    <section
      className="ah-explain"
      aria-label={t("ent.home.why.title")}
      data-testid="explain-drawer"
    >
      <div className="ah-explain-grid">
        <div>
          <h4>{t("ent.home.why.affinities")}</h4>
          <ul className="ah-aff-bars">
            {entries.map(([dom, score]) => (
              <li key={dom}>
                <span className="ah-aff-lbl">{domainLabel(dom)}</span>
                <div className="ah-aff-track" aria-hidden>
                  <div
                    className={`ah-aff-fill${dom === data.activeLens ? " primary" : dom === data.secondaryLens ? " secondary" : ""}`}
                    style={{ width: `${Math.max(4, score)}%` }}
                  />
                </div>
                <span className="ah-aff-num">{score}%</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="stack">
          <div>
            <h4>{t("ent.home.why.signals")}</h4>
            <ul className="ah-signal-list">
              {data.profile.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
              {data.profile.roleLabels.length ? (
                <li>
                  {t("ent.home.why.roles")}: {data.profile.roleLabels.join(", ")}
                </li>
              ) : null}
            </ul>
          </div>
          {topCols.length ? (
            <div>
              <h4>{t("ent.home.why.collections")}</h4>
              <div className="ah-col-chips">
                {topCols.map(([col, cnt]) => (
                  <span key={col} className="ag-chip">
                    {col}: {cnt}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}

export function Home() {
  const { t, lang } = useI18n();
  const { me, epoch, say } = useApp();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const [pinning, setPinning] = useState(false);
  const [showWhy, setShowWhy] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [showAllBrains, setShowAllBrains] = useState(false);

  // Keyboard shortcut: press `N` on Home to open Quick Capture immediately.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== "n") return;
      const el = e.target;
      if (
        el instanceof HTMLElement &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      setCapturing(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const paramLens = sp.get("lens");
  const lens: DomainLensId =
    paramLens && LENS_SET.has(paramLens) ? (paramLens as DomainLensId) : readStoredLens();

  const pickLens = (next: DomainLensId) => {
    try {
      window.localStorage.setItem(LENS_STORAGE_KEY, next);
    } catch {
      // storage unavailable
    }
    const nextSp = new URLSearchParams(sp);
    if (next === "auto") nextSp.delete("lens");
    else nextSp.set("lens", next);
    setSp(nextSp, { replace: true });
  };

  const home = useApi(() => adaptiveHomeApi.home(lens, lang), [lens, lang, epoch], {
    swrKey: `${epoch}:home:${lens}:${lang}`,
  });
  const name = displayName(me).split(" ")[0] ?? "";

  const pinCurrent = async () => {
    const d = home.data;
    if (!d?.program || pinning) return;
    setPinning(true);
    try {
      await viewsApi.create({ name: d.title.slice(0, 60), program: d.program, pin: "home" });
      say(t("ent.home.pinned"));
    } catch (e) {
      say(e instanceof ApiError ? e.reason : t("common.failed"));
    } finally {
      setPinning(false);
    }
  };

  const domainLabel = (d: ActiveLensId) => t(`ent.home.lens.${d}` as Key);

  const prioritizedBrains = (brains: AdaptiveHomeResponse["brains"]) => {
    const priority = ["core", "c_bid", "a_acme", "c_sales", "c_delivery", "c_eng", "d_af", "me"];
    const rank = (id: string) => {
      const idx = priority.indexOf(id);
      return idx === -1 ? 99 : idx;
    };
    return [...brains].sort(
      (a, z) =>
        rank(a.id) - rank(z.id) ||
        z.pending - a.pending ||
        z.gaps - a.gaps ||
        z.pages - a.pages ||
        a.name.localeCompare(z.name),
    );
  };

  return (
    <div className="page v4page wide home4 adaptive-home">
      <header className="ah-hero">
        <div className="ah-hero-top">
          <div className="ah-hero-intro">
            <h1 className="ptitle">{name ? t("v4.home.hello", { name }) : t("v4.home")}</h1>
            {home.data ? (
              <div className="ah-context">
                <span className="ah-domain-pill" data-testid="adaptive-domain">
                  <Sparkles size={13} aria-hidden />
                  {home.data.hybrid && home.data.secondaryLens
                    ? t("ent.home.hybridFor", {
                        primary: domainLabel(home.data.activeLens),
                        secondary: domainLabel(home.data.secondaryLens),
                      })
                    : t("ent.home.adaptedFor", { domain: domainLabel(home.data.activeLens) })}
                </span>
                <button
                  type="button"
                  className={`ah-why-btn${showWhy ? " active" : ""}`}
                  aria-expanded={showWhy}
                  onClick={() => setShowWhy((v) => !v)}
                  data-testid="why-vision-btn"
                >
                  <Info size={13} aria-hidden /> {t("ent.home.why.btn")}
                </button>
                {home.data.timingMs ? (
                  <span className="ah-speed-badge" title="Single round-trip server hydration">
                    <Zap size={11} aria-hidden /> {Math.round(home.data.timingMs.total)} ms
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="ah-hero-actions">
            {home.data ? (
              <>
                <button
                  type="button"
                  className="btn primary sm"
                  onClick={() => setCapturing(true)}
                  data-testid="quick-capture-btn"
                >
                  <Plus size={14} aria-hidden /> {t("ent.home.capture.btn")}
                </button>
                <Link to="/skills" className="btn soft sm" data-testid="home-skills-btn">
                  <Sparkles size={14} aria-hidden />{" "}
                  {lang === "fr" ? "Skills & MCP" : "Skills & MCP"}
                </Link>
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={pinning}
                  onClick={pinCurrent}
                >
                  <Pin size={14} aria-hidden /> {t("ent.home.pinVision")}
                </button>
              </>
            ) : null}
            <Link className="btn soft sm" to="/graph">
              Knowledge Graph
            </Link>
            <Link className="btn soft sm" to="/agent">
              <Sparkles size={14} aria-hidden /> {t("ent.home.customize")}
            </Link>
          </div>
        </div>

        {showWhy && home.data ? <ExplainDrawer data={home.data} domainLabel={domainLabel} /> : null}

        <nav className="ah-lenses" aria-label={t("ent.home.adaptive")} data-testid="lens-switcher">
          {LENS_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = lens === opt.id;
            const aff =
              opt.id !== "auto" && home.data
                ? home.data.profile.affinities[opt.id as ActiveLensId]
                : null;
            return (
              <button
                key={opt.id}
                type="button"
                className={`ah-lens-btn${active ? " active" : ""}`}
                aria-pressed={active}
                onClick={() => pickLens(opt.id)}
              >
                <Icon size={14} aria-hidden />
                <span>{t(opt.labelKey)}</span>
                {aff !== null && aff >= 60 ? (
                  <span className="ah-aff" title="Knowledge affinity">
                    {aff}%
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>
      </header>

      <Await state={home} skeleton={3}>
        {(d) => {
          const orderedBrains = prioritizedBrains(d.brains);
          const visibleBrains = showAllBrains ? orderedBrains : orderedBrains.slice(0, 8);
          return (
            <>
              <section
                className="ah-workspace"
                aria-label={d.title}
                data-testid="adaptive-workspace"
              >
                <div className="sec-head">
                  <h2>
                    <Layers size={17} aria-hidden /> {d.title}
                  </h2>
                  {d.profile.pendingReviews > 0 ? (
                    <Link className="reviewlink" to="/waiting">
                      {d.profile.pendingReviews} {t("v4.waiting").toLowerCase()} →
                    </Link>
                  ) : null}
                </div>
                <AgentRender
                  root={d.tree}
                  onTurn={(ev) => {
                    if (ev.action === "focus" && ev.values.brain) {
                      nav(`/brains/${encodeURIComponent(ev.values.brain)}`);
                    } else if (ev.action === "ask" && ev.values.text) {
                      nav(`/agent?q=${encodeURIComponent(ev.values.text)}`);
                    } else {
                      nav("/agent");
                    }
                  }}
                />
              </section>

              <Suspense fallback={null}>
                <PinnedGrid />
              </Suspense>

              <section className="hsec" aria-labelledby="hb-h">
                <div className="sec-head">
                  <h2 id="hb-h">
                    {t("v4.home.yourbrains")}{" "}
                    <span className="cnt tabular-nums">({d.brains.length})</span>
                  </h2>
                  <div className="row" style={{ gap: 12 }}>
                    {d.brains.length > 8 ? (
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() => setShowAllBrains((v) => !v)}
                      >
                        {showAllBrains ? "Show top 8" : `Show all ${d.brains.length}`}
                      </button>
                    ) : null}
                    <Link className="textlink" to="/brains">
                      {t("v4.allbrains")} <ArrowRight size={14} aria-hidden />
                    </Link>
                  </div>
                </div>
                {visibleBrains.length ? (
                  <ul className="bgrid">
                    {visibleBrains.map((b) => {
                      const tone = b.health >= 75 ? "good" : b.health >= 50 ? "warn" : "bad";
                      return (
                        <li key={b.id}>
                          <Link className="bcard4" to={`/brains/${encodeURIComponent(b.id)}`}>
                            <div className="bcard4-head">
                              <b>{b.id === "me" ? t("v4.personal") : b.name}</b>
                              <span className={`ag-heat ${tone}`}>{b.health}%</span>
                            </div>
                            <span className="muted tabular-nums">
                              {b.pages} {t("ent.genui.status.pages").toLowerCase()} · {b.type}
                            </span>
                            <span className="muted tabular-nums">
                              {b.pending > 0 ? `${b.pending} waiting` : "Up to date"}
                              {b.gaps > 0 ? ` · ${b.gaps} gaps` : ""}
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <Empty title={t("v4.home.nobrains")}>{t("v4.home.nobrains.lead")}</Empty>
                )}
              </section>

              <section className="hsec" aria-labelledby="hr-h">
                <div className="sec-head">
                  <h2 id="hr-h">
                    <Bookmark size={16} aria-hidden /> {t("v4.home.recent")}
                  </h2>
                  <Link className="textlink" to="/changes">
                    Visual MD Diffs <ArrowRight size={14} aria-hidden />
                  </Link>
                </div>
                {d.recentChanges.length ? (
                  <ul className="rows">
                    {d.recentChanges.slice(0, 6).map((c) => (
                      <li key={`${c.brainId}-${c.pageId}`} className="rowline">
                        <div>
                          <Link to={pageLink(c.brainId, c.pageId)}>{c.title}</Link>
                          <p className="muted">
                            {c.brainId === "me" ? t("v4.personal") : c.brainName} · {c.type}
                          </p>
                        </div>
                        <span className="muted tabular-nums">{ago(c.updatedAt)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">{t("v4.home.recent.none")}</p>
                )}
              </section>
            </>
          );
        }}
      </Await>

      <details className="quietcard" id="ask" open={sp.has("ask") || undefined}>
        <summary>
          <b>{t("v4.ask.title")}</b> <span className="muted">{t("v4.ask.lead")}</span>
        </summary>
        <Ask />
      </details>

      {capturing && home.data ? (
        <QuickCaptureModal
          brains={home.data.brains}
          onClose={() => setCapturing(false)}
          onSaved={home.reload}
        />
      ) : null}
    </div>
  );
}
