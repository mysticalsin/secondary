// Renderers for all 10 adaptive enterprise GenUI components:
// StatusStrip, FactBoard, CollectionFeed, ReviewQueue, KnowledgeGaps, McpFeed, RadarChart,
// ActionQueue, TopicCloud, and HealthMatrix.
// Every component hydrates synchronously from /v1/agent/adaptive-home (0 waterfalls) and provides
// an accessible table twin.
import type { ActionEventValue } from "@secondary/contracts/agent-ui";
import {
  AlertTriangle,
  ArrowUpRight,
  Brain,
  CheckCircle2,
  ClipboardCheck,
  Compass,
  Flame,
  FolderKanban,
  Hash,
  HelpCircle,
  LayoutGrid,
  Plug,
  RefreshCw,
  Scale,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../api";
import { useI18n } from "../i18n";
import { InsightCard, TwinTable } from "../insights/InsightCard";
import { brainLink, pageLink } from "../lib/links";
import { swrInvalidate } from "../lib/swr";
import { ago } from "../lib/time";
import { useApp } from "../state";
import { ux2 } from "../uxv2/api";
import { memoryApi } from "../views/mcp/api";
import {
  adaptiveHomeApi,
  cached,
  clearResolveCache,
  leafKeys,
  type MemoryRemediationStep,
  type RadarSeries,
  type Resolved,
  useResolved,
} from "./resolve";

export interface LeafHelpers {
  inCard: boolean;
  table: boolean;
  single: boolean;
  forceTable: boolean;
  onTurn?: (e: ActionEventValue, label: string) => void;
  renderLeaf: <T>(res: Resolved<T>, children: (d: T) => ReactNode) => ReactNode;
  renderFrame: (props: {
    icon: ReactNode;
    title: string;
    summary: string;
    chart: ReactNode;
    table: ReactNode;
    testId: string;
    heading?: boolean;
  }) => ReactNode;
}

// ---- 1. StatusStrip ----

export function StatusStripLeaf({ p, h }: { p: { scope?: string }; h: LeafHelpers }) {
  const { t } = useI18n();
  const scope = p.scope ?? "all";
  const res = useResolved(leafKeys.status(scope), () => adaptiveHomeApi.status(scope));
  return h.renderLeaf(res, (d) => {
    const pills: { label: string; value: string | number; tone?: string; to?: string }[] = [
      { label: t("ent.genui.status.brains"), value: d.brains, to: "/brains" },
      { label: t("ent.genui.status.pages"), value: d.pages },
      {
        label: t("ent.genui.status.health"),
        value: `${d.avgHealth}%`,
        tone: d.avgHealth >= 75 ? "good" : d.avgHealth >= 50 ? "warn" : "bad",
      },
      {
        label: t("ent.genui.status.reviews"),
        value: d.pendingReviews,
        tone: d.pendingReviews > 0 ? "warn" : "good",
        to: "/waiting",
      },
      {
        label: t("ent.genui.status.risks"),
        value: d.openRisks,
        tone: d.openRisks > 0 ? "bad" : "good",
      },
      { label: t("ent.genui.status.commitments"), value: d.openCommitments },
      { label: t("ent.genui.status.gaps"), value: d.openGaps },
      {
        label: t("ent.genui.status.mcp"),
        value: d.mcpCount,
        tone: d.mcpCount > 0 ? "accent" : undefined,
        to: "/connectors",
      },
    ];
    return (
      <div
        className="ag-status-strip"
        role="region"
        aria-label={t("ent.home.adaptive")}
        data-testid="agent-status-strip"
      >
        {pills.map((pill) => {
          const inner = (
            <>
              <span className="ag-pill-v">{pill.value}</span>
              <span className="ag-pill-l">{pill.label}</span>
            </>
          );
          return pill.to ? (
            <Link key={pill.label} className={`ag-pill ${pill.tone ?? ""}`} to={pill.to}>
              {inner}
            </Link>
          ) : (
            <div key={pill.label} className={`ag-pill ${pill.tone ?? ""}`}>
              {inner}
            </div>
          );
        })}
      </div>
    );
  });
}

// ---- 2. FactBoard (Risks, Decisions, Commitments, All) ----

export function FactBoardLeaf({
  p,
  h,
}: {
  p: { category: "risks" | "decisions" | "commitments" | "all"; brain?: string; limit?: number };
  h: LeafHelpers;
}) {
  const { t } = useI18n();
  const limit = p.limit ?? 10;
  const res = useResolved(leafKeys.facts(p.category, p.brain, limit), () =>
    adaptiveHomeApi.facts(p.category, p.brain, limit),
  );
  const labelMap = {
    risks: "Risks",
    decisions: "Decisions",
    commitments: "Commitments",
    all: "Facts",
  };
  return h.renderLeaf(res, (d) => {
    const title = labelMap[p.category];
    const rows = d.items.map((x) => [
      x.title,
      x.kind,
      x.brainName,
      x.status,
      x.severity ?? x.due ?? "-",
      `${Math.round(x.confidence * 100)}%`,
    ]);
    return h.renderFrame({
      testId: "agent-factboard",
      icon: <AlertTriangle size={20} />,
      title,
      summary: `${title}: ${d.items.length} of ${d.total}.`,
      chart: d.items.length ? (
        <ul className="ag-facts">
          {d.items.map((f) => (
            <li key={f.key} className={`ag-fact ag-fact-${f.kind}`}>
              <div className="ag-fact-main">
                <span className={`ag-badge ag-b-${f.kind}`}>{f.kind}</span>
                {f.severity ? (
                  <span className={`ag-badge ag-sev-${f.severity.toLowerCase()}`}>
                    {f.severity}
                  </span>
                ) : null}
                <strong className="ag-fact-t">{f.title}</strong>
              </div>
              <div className="ag-fact-meta">
                <Link className="ag-link-subtle" to={brainLink(f.brainId)}>
                  {f.brainName}
                </Link>
                <span>{f.status}</span>
                {f.owner ? <span>{f.owner}</span> : null}
                {f.due ? <span>{f.due}</span> : null}
                {f.verified ? (
                  <span className="ag-verified">
                    <ShieldCheck size={12} aria-hidden /> {t("ent.genui.facts.verified")}
                  </span>
                ) : null}
                <span>
                  {t("ent.genui.facts.confidence", { n: Math.round(f.confidence * 100) })}
                </span>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="icard-empty">{t("ent.genui.facts.empty")}</p>
      ),
      table: (
        <TwinTable
          caption={title}
          head={["Fact", "Type", "Brain", "Status", "Severity / Due", "Confidence"]}
          rows={rows}
        />
      ),
    });
  });
}

// ---- 3. CollectionFeed ----

const COLLECTION_TITLES: Record<string, string> = {
  opportunity: "Opportunities",
  bid: "Bids",
  client: "Clients",
  project: "Projects",
  method: "Methods",
  offer: "Offers",
  success_story: "Win Stories",
  expertise: "Expertise",
  interaction: "Interactions",
  stakeholders: "Stakeholders",
  topic: "Topics",
};

export function CollectionFeedLeaf({
  p,
  h,
}: {
  p: { collection: string; brain?: string; limit?: number };
  h: LeafHelpers;
}) {
  const { t } = useI18n();
  const limit = p.limit ?? 8;
  const res = useResolved(leafKeys.collection(p.collection, p.brain, limit), () =>
    adaptiveHomeApi.collection(p.collection, p.brain, limit),
  );
  const title = COLLECTION_TITLES[p.collection] ?? p.collection;
  return h.renderLeaf(res, (d) =>
    h.renderFrame({
      testId: "agent-collection",
      icon: <FolderKanban size={20} />,
      title,
      summary: `${title}: ${d.items.length} pages.`,
      chart: d.items.length ? (
        <ul className="ag-feed">
          {d.items.map((item) => (
            <li key={`${item.brainId}:${item.pageId}`} className="ag-feed-row">
              <div className="ag-feed-body">
                <Link className="ag-feed-link" to={pageLink(item.brainId, item.pageId)}>
                  {item.title}
                </Link>
                {item.summary ? <p className="ag-feed-sum">{item.summary}</p> : null}
              </div>
              <div className="ag-feed-side">
                <span className="ag-chip">{item.brainName}</span>
                <span className="ag-age">{ago(item.updatedAt)}</span>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="icard-empty">{t("ent.genui.col.empty")}</p>
      ),
      table: (
        <TwinTable
          caption={title}
          head={["Page", "Brain", "Summary", "Updated"]}
          rows={d.items.map((x) => [x.title, x.brainName, x.summary, ago(x.updatedAt)])}
        />
      ),
    }),
  );
}

// ---- 4. ReviewQueue ----

export function ReviewQueueLeaf({
  p,
  h,
}: {
  p: { brain?: string; limit?: number };
  h: LeafHelpers;
}) {
  const { t } = useI18n();
  const limit = p.limit ?? 8;
  const qKey = leafKeys.questions(p.brain);
  const res = useResolved(qKey, () =>
    cached(qKey, () => ux2.questions(p.brain ? { brain: p.brain } : {})),
  );
  return h.renderLeaf(res, (items) => {
    const slice = items.slice(0, limit);
    return h.renderFrame({
      testId: "agent-review-queue",
      icon: <ClipboardCheck size={20} />,
      title: t("v4.waiting"),
      summary: `${slice.length} waiting for review.`,
      chart: slice.length ? (
        <div className="ag-rq">
          <ul className="ag-feed">
            {slice.map((q) => {
              const ageHours = (Date.now() - Date.parse(q.createdAt)) / 3_600_000;
              const pri =
                ageHours >= 48
                  ? "urgent"
                  : ageHours >= 24 || q.kind === "release"
                    ? "high"
                    : "normal";
              return (
                <li key={q.id} className="ag-feed-row">
                  <div className="ag-feed-body">
                    <Link className="ag-feed-link" to={`/waiting/${encodeURIComponent(q.id)}`}>
                      {q.title}
                    </Link>
                    {q.summary ? <p className="ag-feed-sum">{q.summary}</p> : null}
                  </div>
                  <div className="ag-feed-side">
                    <span className={`ag-badge ag-pri-${pri}`}>{pri}</span>
                    <span className="ag-age">{ago(q.createdAt)}</span>
                  </div>
                </li>
              );
            })}
          </ul>
          <Link className="ag-more" to="/waiting">
            {t("ent.genui.review.open")} →
          </Link>
        </div>
      ) : (
        <p className="icard-empty">
          <CheckCircle2 size={15} aria-hidden /> {t("ent.genui.review.empty")}
        </p>
      ),
      table: (
        <TwinTable
          caption={t("v4.waiting")}
          head={["Proposal", "Kind", "Brain", "Age"]}
          rows={slice.map((q) => [q.title, q.kind, q.workspaceId, ago(q.createdAt)])}
        />
      ),
    });
  });
}

// ---- 5. KnowledgeGaps ----

export function KnowledgeGapsLeaf({
  p,
  h,
}: {
  p: { brain?: string; limit?: number };
  h: LeafHelpers;
}) {
  const { t } = useI18n();
  const limit = p.limit ?? 8;
  const res = useResolved(leafKeys.gaps(p.brain, limit), () =>
    adaptiveHomeApi.gaps(p.brain, limit),
  );
  return h.renderLeaf(res, (d) =>
    h.renderFrame({
      testId: "agent-gaps",
      icon: <HelpCircle size={20} />,
      title: t("ent.gaps.title"),
      summary: `${d.items.length} knowledge gaps.`,
      chart: d.items.length ? (
        <ul className="ag-feed">
          {d.items.map((g) => (
            <li key={g.id} className="ag-feed-row">
              <div className="ag-feed-body">
                <strong className="ag-fact-t">{g.question}</strong>
                <p className="ag-feed-sum">
                  {g.brainName} ·{" "}
                  {g.kind === "unanswered_query"
                    ? t("ent.genui.gaps.hits", { n: g.hits })
                    : "Template coverage"}
                </p>
              </div>
              <div className="ag-feed-side">
                <Link className="btn soft sm" to={`${brainLink(g.brainId)}?tab=gaps`}>
                  {t("ent.genui.gaps.capture")}
                </Link>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="icard-empty">{t("ent.genui.gaps.empty")}</p>
      ),
      table: (
        <TwinTable
          caption={t("ent.gaps.title")}
          head={["Gap", "Brain", "Hits", "Type"]}
          rows={d.items.map((g) => [g.question, g.brainName, g.hits, g.kind])}
        />
      ),
    }),
  );
}

// ---- 6. McpFeed ----

export function McpFeedLeaf({
  p,
  h,
}: {
  p: { connectionId: string; tool?: string; limit?: number };
  h: LeafHelpers;
}) {
  const { t } = useI18n();
  const limit = p.limit ?? 8;
  const res = useResolved(leafKeys.mcpFeed(p.connectionId, limit), () =>
    adaptiveHomeApi.mcpFeed(p.connectionId, limit),
  );
  return h.renderLeaf(res, (d) => {
    const conn = d.connection;
    const tools = p.tool
      ? conn.discoveredTools.filter((x) => x.name === p.tool)
      : conn.discoveredTools.slice(0, 6);
    return h.renderFrame({
      testId: "agent-mcp-feed",
      icon: <Plug size={20} />,
      title: conn.name,
      summary: `${conn.name}: ${conn.lastStatus}, ${conn.discoveredTools.length} tools.`,
      chart: (
        <div className="ag-mcp">
          <div className="ag-mcp-head">
            <span className={`ag-dot ag-dot-${conn.lastStatus}`} />
            <strong>{conn.name}</strong>
            <span className="ag-chip">{conn.scope}</span>
            <span className="ag-chip">
              {t("ent.genui.mcp.tools", { n: conn.discoveredTools.length })}
            </span>
            {conn.lastLatencyMs !== null ? (
              <span className="ag-age">{conn.lastLatencyMs} ms</span>
            ) : null}
          </div>
          {conn.description ? <p className="ag-feed-sum">{conn.description}</p> : null}
          {tools.length ? (
            <div className="ag-tool-pills">
              {tools.map((tl) => (
                <span key={tl.name} className="ag-tool-pill" title={tl.description}>
                  {tl.name}
                </span>
              ))}
            </div>
          ) : null}
          {d.logs.length ? (
            <ul className="ag-mcp-logs">
              {d.logs.slice(0, 5).map((l) => (
                <li key={l.id}>
                  <span>{l.toolOrUri}</span>
                  <span className={`ag-badge ag-st-${l.status}`}>{l.status}</span>
                  <span className="ag-age">{ago(l.at)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="icard-empty">{t("ent.genui.mcp.empty")}</p>
          )}
          <Link className="ag-more" to="/connectors">
            {t("ent.genui.mcp.manage")} →
          </Link>
        </div>
      ),
      table: (
        <TwinTable
          caption={conn.name}
          head={["Tool / Target", "Action", "Status", "Latency", "Stored"]}
          rows={d.logs.map((l) => [
            l.toolOrUri,
            l.action,
            l.status,
            `${l.latencyMs}ms`,
            l.itemsStored,
          ])}
        />
      ),
    });
  });
}

// ---- 7. RadarChart (6-Axis Brain Quality Profile — strictly Brains, NEVER people!) ----

function RadarSvg({ primary, compare }: { primary: RadarSeries; compare: RadarSeries | null }) {
  const cx = 135;
  const cy = 118;
  const R = 82;
  const n = primary.axes.length;
  const point = (idx: number, pct: number): [number, number] => {
    const angle = (Math.PI * 2 * idx) / n - Math.PI / 2;
    const rad = (Math.max(0, Math.min(100, pct)) / 100) * R;
    return [cx + Math.cos(angle) * rad, cy + Math.sin(angle) * rad];
  };
  const poly = (series: RadarSeries) =>
    series.axes
      .map((a, i) => {
        const [x, y] = point(i, a.value);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

  return (
    <div className="ag-radar-wrap">
      <svg className="ag-radar-svg" viewBox="0 0 270 236" role="img" aria-label={primary.name}>
        {[25, 50, 75, 100].map((ring) => (
          <polygon
            key={ring}
            className="ag-radar-ring"
            points={primary.axes
              .map((_, i) => {
                const [x, y] = point(i, ring);
                return `${x.toFixed(1)},${y.toFixed(1)}`;
              })
              .join(" ")}
          />
        ))}
        {primary.axes.map((a, i) => {
          const [x, y] = point(i, 100);
          const [lx, ly] = point(i, 122);
          return (
            <g key={a.key}>
              <line className="ag-radar-spoke" x1={cx} y1={cy} x2={x} y2={y} />
              <text
                className="ag-radar-lbl"
                x={lx}
                y={ly}
                textAnchor="middle"
                dominantBaseline="central"
              >
                {a.label}
              </text>
            </g>
          );
        })}
        {compare ? <polygon className="ag-radar-cmp" points={poly(compare)} /> : null}
        <polygon className="ag-radar-pri" points={poly(primary)} />
        {primary.axes.map((a, i) => {
          const [x, y] = point(i, a.value);
          return <circle key={a.key} className="ag-radar-pt" cx={x} cy={y} r={3.5} />;
        })}
      </svg>
      <div className="ag-radar-leg">
        <span className="ag-leg-item">
          <i className="ag-swatch-pri" /> {primary.name}
        </span>
        {compare ? (
          <span className="ag-leg-item">
            <i className="ag-swatch-cmp" /> {compare.name}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function RadarChartLeaf({
  p,
  h,
}: {
  p: { brain: string; compareBrain?: string };
  h: LeafHelpers;
}) {
  const { t } = useI18n();
  const res = useResolved(leafKeys.radar(p.brain, p.compareBrain), () =>
    adaptiveHomeApi.radar(p.brain, p.compareBrain),
  );
  return h.renderLeaf(res, (d) => {
    const title = d.compare
      ? `${d.primary.name} vs ${d.compare.name}`
      : `${d.primary.name}: ${t("ent.genui.radar.title")}`;
    const head = d.compare ? ["Axis", d.primary.name, d.compare.name] : ["Axis", d.primary.name];
    const rows = d.primary.axes.map((a, i) =>
      d.compare
        ? [a.label, `${a.value}%`, `${d.compare.axes[i]?.value ?? 0}%`]
        : [a.label, `${a.value}%`],
    );
    const body = <RadarSvg primary={d.primary} compare={d.compare} />;
    const tbl = <TwinTable caption={title} head={head} rows={rows} />;
    if (!h.inCard) {
      return (
        <InsightCard
          className="ag-loose"
          testId="agent-radar"
          icon={<Compass size={20} />}
          title={title}
          summary={t("ent.genui.radar.summary")}
          {...(h.forceTable ? {} : { table: tbl })}
        >
          {h.forceTable ? tbl : body}
        </InsightCard>
      );
    }
    return h.renderFrame({
      testId: "agent-radar",
      icon: <Compass size={20} />,
      title,
      summary: t("ent.genui.radar.summary"),
      chart: body,
      table: tbl,
    });
  });
}

// ---- 8. ActionQueue (Prioritized non-destructive Next Best Actions) ----

export function ActionQueueLeaf({
  p,
  h,
}: {
  p: { scope?: string; limit?: number };
  h: LeafHelpers;
}) {
  const { t } = useI18n();
  const scope = p.scope ?? "all";
  const limit = p.limit ?? 6;
  const res = useResolved(leafKeys.actions(scope, limit), () =>
    adaptiveHomeApi.actions(scope, limit),
  );
  return h.renderLeaf(res, (d) =>
    h.renderFrame({
      testId: "agent-action-queue",
      icon: <Flame size={20} />,
      title: t("ent.genui.actions.title"),
      summary: `${d.items.length} prioritized actions.`,
      chart: d.items.length ? (
        <ul className="ag-feed">
          {d.items.map((a) => (
            <li key={a.id} className="ag-feed-row">
              <div className="ag-feed-body">
                <div className="ag-fact-main">
                  <span className={`ag-badge ag-pri-${a.priority}`}>{a.priority}</span>
                  <span className={`ag-badge ag-act-${a.kind}`}>{a.kind}</span>
                  <Link className="ag-feed-link" to={a.href}>
                    {a.title}
                  </Link>
                </div>
                <p className="ag-feed-sum">{a.detail}</p>
              </div>
              <div className="ag-feed-side">
                {a.ageAt ? <span className="ag-age">{ago(a.ageAt)}</span> : null}
                <Link className="btn soft sm" to={a.href}>
                  {t("ent.genui.actions.open")}
                </Link>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="icard-empty">
          <CheckCircle2 size={15} aria-hidden /> {t("ent.genui.actions.empty")}
        </p>
      ),
      table: (
        <TwinTable
          caption={t("ent.genui.actions.title")}
          head={["Priority", "Kind", "Action", "Detail"]}
          rows={d.items.map((a) => [a.priority, a.kind, a.title, a.detail])}
        />
      ),
    }),
  );
}

// ---- 9. TopicCloud (Interactive dominant knowledge themes) ----

export function TopicCloudLeaf({
  p,
  h,
}: {
  p: { brain?: string; limit?: number };
  h: LeafHelpers;
}) {
  const { t } = useI18n();
  const limit = p.limit ?? 16;
  const res = useResolved(leafKeys.topics(p.brain, limit), () =>
    adaptiveHomeApi.topics(p.brain, limit),
  );
  return h.renderLeaf(res, (d) => {
    const maxCount = Math.max(1, ...d.items.map((x) => x.count));
    return h.renderFrame({
      testId: "agent-topic-cloud",
      icon: <Hash size={20} />,
      title: t("ent.genui.topics.title"),
      summary: `${d.items.length} dominant topics.`,
      chart: d.items.length ? (
        <div className="ag-topics">
          {d.items.map((item) => {
            const weight = Math.max(1, Math.min(3, Math.ceil((item.count / maxCount) * 3)));
            return h.onTurn ? (
              <button
                key={item.topic}
                type="button"
                className={`ag-topic-pill w-${weight}`}
                title={`${item.count} pages`}
                onClick={() =>
                  h.onTurn?.({ action: "ask", values: { text: item.topic } }, item.topic)
                }
              >
                <span>{item.topic}</span>
                <span className="ag-topic-n">{item.count}</span>
              </button>
            ) : (
              <Link
                key={item.topic}
                className={`ag-topic-pill w-${weight}`}
                to={`/search?q=${encodeURIComponent(item.topic)}`}
              >
                <span>{item.topic}</span>
                <span className="ag-topic-n">{item.count}</span>
              </Link>
            );
          })}
        </div>
      ) : (
        <p className="icard-empty">{t("ent.genui.topics.empty")}</p>
      ),
      table: (
        <TwinTable
          caption={t("ent.genui.topics.title")}
          head={["Topic", "Pages", "Brains"]}
          rows={d.items.map((x) => [x.topic, x.count, x.brains.length])}
        />
      ),
    });
  });
}

// ---- 10. HealthMatrix (Multi-brain quality heatmap — strictly brains, NEVER people!) ----

const heatTone = (v: number): string => (v >= 75 ? "good" : v >= 50 ? "warn" : "bad");

export function HealthMatrixLeaf({
  p,
  h,
}: {
  p: { scope?: string; limit?: number };
  h: LeafHelpers;
}) {
  const { t } = useI18n();
  const scope = p.scope ?? "all";
  const limit = p.limit ?? 12;
  const res = useResolved(leafKeys.matrix(scope, limit), () =>
    adaptiveHomeApi.matrix(scope, limit),
  );
  return h.renderLeaf(res, (d) =>
    h.renderFrame({
      testId: "agent-health-matrix",
      icon: <LayoutGrid size={20} />,
      title: t("ent.genui.matrix.title"),
      summary: `${d.items.length} brains in quality matrix.`,
      chart: d.items.length ? (
        <div className="ag-matrix-wrap">
          <table className="ag-matrix">
            <thead>
              <tr>
                <th>{t("ent.genui.matrix.brain")}</th>
                <th>{t("ent.genui.status.pages")}</th>
                <th>{t("ent.genui.matrix.freshness")}</th>
                <th>{t("ent.genui.matrix.evidence")}</th>
                <th>{t("ent.genui.matrix.confidence")}</th>
                <th>{t("ent.genui.matrix.coverage")}</th>
                <th>{t("ent.genui.status.reviews")}</th>
              </tr>
            </thead>
            <tbody>
              {d.items.map((row) => (
                <tr key={row.brainId}>
                  <td>
                    <Link className="ag-feed-link" to={brainLink(row.brainId)}>
                      {row.brainId === "me" ? t("v4.personal") : row.name}
                    </Link>
                  </td>
                  <td className="num">{row.pages}</td>
                  <td>
                    <span className={`ag-heat ${heatTone(row.freshness)}`}>{row.freshness}%</span>
                  </td>
                  <td>
                    <span className={`ag-heat ${heatTone(row.evidence)}`}>{row.evidence}%</span>
                  </td>
                  <td>
                    <span className={`ag-heat ${heatTone(row.confidence)}`}>{row.confidence}%</span>
                  </td>
                  <td>
                    <span className={`ag-heat ${heatTone(row.coverage)}`}>{row.coverage}%</span>
                  </td>
                  <td className="num">{row.pendingReviews}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="icard-empty">{t("ent.genui.matrix.empty")}</p>
      ),
      table: (
        <TwinTable
          caption={t("ent.genui.matrix.title")}
          head={[
            "Brain",
            "Pages",
            "Health",
            "Freshness",
            "Evidence",
            "Confidence",
            "Coverage",
            "Pending",
          ]}
          rows={d.items.map((r) => [
            r.name,
            r.pages,
            `${r.health}%`,
            `${r.freshness}%`,
            `${r.evidence}%`,
            `${r.confidence}%`,
            `${r.coverage}%`,
            r.pendingReviews,
          ])}
        />
      ),
    }),
  );
}

// ---- 11. MemoryPulse (Standing Mental Models, Observations & Hybrid Brain Memory) ----

export function MemoryPulseLeaf({
  p,
  h,
}: {
  p: { brain?: string; limit?: number };
  h: LeafHelpers;
}) {
  const { t } = useI18n();
  const { say } = useApp();
  const limit = p.limit ?? 8;
  const res = useResolved(leafKeys.memoryPulse(p.brain, limit), () =>
    adaptiveHomeApi.memoryPulse(p.brain, limit),
  );
  const [busyStep, setBusyStep] = useState<string | null>(null);

  const runRemediation = async (step: MemoryRemediationStep) => {
    if (busyStep || step.actionType !== "consolidate") return;
    setBusyStep(step.id);
    try {
      const out = await memoryApi.consolidate(step.brainId);
      clearResolveCache();
      swrInvalidate();
      say(
        `Consolidated ${out.unitsProcessed} memories in ${step.brainName}: ${out.observationsCreated} observations created.`,
      );
      res.retry();
    } catch (ex) {
      say(ex instanceof ApiError ? ex.reason : "Could not run memory consolidation.");
    } finally {
      setBusyStep(null);
    }
  };

  return h.renderLeaf(res, (d) => {
    const health = d.health;
    const plan = d.remediationPlan ?? [];
    const healthTone =
      !health || health.status === "healthy"
        ? "good"
        : health.status === "degraded"
          ? "warn"
          : "bad";
    const healthLabel =
      !health || health.status === "healthy"
        ? "Healthy"
        : health.status === "degraded"
          ? "Needs attention"
          : "Low health";

    return h.renderFrame({
      icon: <Brain size={20} />,
      title: "Living Memory & Mental Models",
      summary: health
        ? `Memory health ${health.score}% (${healthLabel}) · ${d.totals.mentalModels} mental models, ${d.totals.observations} observations, ${d.totals.memories} facts`
        : `${d.totals.mentalModels} mental models, ${d.totals.observations} observations, ${d.totals.memories} memories`,
      testId: "agent-memory-pulse",
      chart: (
        <div className="ag-mem-pulse">
          {health ? (
            <div
              className={`mem-health-panel tone-${healthTone}`}
              data-testid="memory-health-panel"
            >
              <div className="mem-health-head">
                <div className="mem-health-score-wrap">
                  <span className={`mem-health-score tabular-nums tone-${healthTone}`}>
                    {health.score}%
                  </span>
                  <div>
                    <strong className="mem-health-title">Memory Health · {healthLabel}</strong>
                    <p className="mem-health-sub">
                      {health.score < health.threshold
                        ? `Below ${health.threshold}% threshold. Follow the remediation plan below to restore recall trust.`
                        : health.issues.unresolvedConflicts > 0
                          ? `${health.issues.unresolvedConflicts} unresolved truth conflict${health.issues.unresolvedConflicts === 1 ? "" : "s"} detected across admitted brains.`
                          : "Memory consistency, consolidation, and coverage are on target."}
                    </p>
                  </div>
                </div>
                <span className={`ag-heat ${healthTone}`}>{healthLabel}</span>
              </div>
              <div className="mem-health-bars" role="group" aria-label="Memory health dimensions">
                {(
                  [
                    ["Consistency", health.breakdown.consistency],
                    ["Consolidation", health.breakdown.consolidation],
                    ["Corroboration", health.breakdown.corroboration],
                    ["Coverage", health.breakdown.coverage],
                  ] as const
                ).map(([lbl, val]) => (
                  <div key={lbl} className="mem-hb-item">
                    <div className="mem-hb-top">
                      <span>{lbl}</span>
                      <span className="tabular-nums">{val}%</span>
                    </div>
                    <div className="mem-hb-track" aria-hidden>
                      <div
                        className={`mem-hb-fill ${heatTone(val)}`}
                        style={{ width: `${Math.max(4, val)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {health?.needsRemediation && plan.length > 0 ? (
            <div
              className={`mem-rem-box tone-${healthTone}`}
              data-testid="memory-remediation-plan"
              role="region"
              aria-label="Memory remediation plan"
            >
              <div className="mem-rem-head">
                <div className="mem-rem-title">
                  <Wrench size={14} aria-hidden />
                  <strong>
                    Memory Remediation Plan ({plan.length} step{plan.length === 1 ? "" : "s"})
                  </strong>
                </div>
                <span className="ag-age tabular-nums">Target: {health.threshold}%+</span>
              </div>
              <ol className="mem-rem-list">
                {plan.slice(0, 4).map((step) => (
                  <li key={step.id} className="mem-rem-row">
                    <div className="mem-rem-body">
                      <div className="mem-rem-line">
                        <span className={`mem-rem-pri pri-${step.priority}`}>{step.priority}</span>
                        <strong>{step.title}</strong>
                        <span className="mem-rem-gain tabular-nums">+{step.impactPts} pts</span>
                      </div>
                      <p className="ag-feed-sum">{step.reason}</p>
                    </div>
                    {step.actionType === "consolidate" ? (
                      <button
                        type="button"
                        className="btn primary sm"
                        disabled={busyStep !== null}
                        onClick={() => void runRemediation(step)}
                        data-testid={`rem-consolidate-${step.brainId}`}
                      >
                        <RefreshCw size={12} aria-hidden />{" "}
                        {busyStep === step.id ? "Running..." : step.actionLabel}
                      </button>
                    ) : (
                      <Link className="btn soft sm" to={step.href}>
                        {step.actionLabel} <ArrowUpRight size={12} aria-hidden />
                      </Link>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          <div className="ag-status-strip ag-strip-compact">
            <div className="ag-pill accent">
              <span className="ag-pill-v tabular-nums">{d.totals.mentalModels}</span>
              <span className="ag-pill-l">Mental models</span>
            </div>
            <div className="ag-pill good">
              <span className="ag-pill-v tabular-nums">{d.totals.observations}</span>
              <span className="ag-pill-l">Observations</span>
            </div>
            <div className="ag-pill">
              <span className="ag-pill-v tabular-nums">{d.totals.memories}</span>
              <span className="ag-pill-l">Facts &amp; events</span>
            </div>
            <div className="ag-pill">
              <span className="ag-pill-v tabular-nums">{d.totals.entities}</span>
              <span className="ag-pill-l">Entities</span>
            </div>
          </div>

          {d.items.length ? (
            <ul className="ag-feed-list">
              {d.items.slice(0, 4).map((item) => (
                <li key={item.id} className="ag-feed-item">
                  <div className="ag-feed-top">
                    <span className="ag-badge">{item.bankType.replace("_", " ")}</span>
                    <Link className="ag-feed-link" to={`${brainLink(item.brainId)}?tab=memory`}>
                      {item.title}
                    </Link>
                    <span className="ag-age tabular-nums">
                      {item.brainId === "me" ? t("v4.personal") : item.brainName} · proof{" "}
                      {item.proofCount}
                    </span>
                  </div>
                  <p className="ag-feed-sum">{item.text}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="icard-empty">
              No retained memories yet. Publish pages or open a brain&apos;s Memory tab to build
              standing mental models.
            </p>
          )}
        </div>
      ),
      table: (
        <TwinTable
          caption="Living Memory & Mental Models"
          head={["Type", "Brain", "Title", "Proof", "Excerpt"]}
          rows={d.items.map((item) => [
            item.bankType,
            item.brainName,
            item.title,
            item.proofCount,
            item.text.slice(0, 120),
          ])}
        />
      ),
    });
  });
}

// ---- 12. ExcomBrief (Executive Committee BLUF Decision Intelligence) ----

export function ExcomBriefLeaf({
  p,
  h,
}: {
  p: { focus?: "all" | "risks" | "conflicts" | "decisions"; limit?: number };
  h: LeafHelpers;
}) {
  const focus = p.focus ?? "all";
  const limit = p.limit ?? 6;
  const res = useResolved(leafKeys.excomBrief(focus, limit), () =>
    adaptiveHomeApi.excomBrief(focus, limit),
  );
  return h.renderLeaf(res, (d) =>
    h.renderFrame({
      icon: <Scale size={20} />,
      title: "ExCom Decision Brief",
      summary: `Portfolio health ${d.kpis.portfolioHealth}%, ${d.kpis.exposedBrains} exposed brains, ${d.kpis.truthConflicts} truth conflicts, ${d.kpis.openRisks} open risks.`,
      testId: "agent-excom-brief",
      chart: (
        <div className="ag-excom-leaf">
          <div className="ag-status-strip ag-strip-compact">
            <div className={`ag-pill ${d.kpis.portfolioHealth >= 75 ? "good" : "warn"}`}>
              <span className="ag-pill-v tabular-nums">{d.kpis.portfolioHealth}%</span>
              <span className="ag-pill-l">Portfolio health</span>
            </div>
            <div className={`ag-pill ${d.kpis.exposedBrains > 0 ? "warn" : "good"}`}>
              <span className="ag-pill-v tabular-nums">{d.kpis.exposedBrains}</span>
              <span className="ag-pill-l">Exposed brains</span>
            </div>
            <div className={`ag-pill ${d.kpis.truthConflicts > 0 ? "warn" : "good"}`}>
              <span className="ag-pill-v tabular-nums">{d.kpis.truthConflicts}</span>
              <span className="ag-pill-l">Truth conflicts</span>
            </div>
            <div className="ag-pill accent">
              <span className="ag-pill-v tabular-nums">{d.kpis.decisionsTracked}</span>
              <span className="ag-pill-l">
                Decisions{d.kpis.driftingDecisions ? ` (${d.kpis.driftingDecisions} drift)` : ""}
              </span>
            </div>
          </div>

          {d.exposureRadar.length ? (
            <ul className="ag-feed-list">
              {d.exposureRadar.slice(0, 4).map((r) => (
                <li key={r.brainId} className="ag-feed-item">
                  <div className="ag-feed-top">
                    <span className={`ex-sev ex-sev-${r.severity}`}>{r.severity}</span>
                    <Link className="ag-feed-link" to={brainLink(r.brainId)}>
                      {r.brainName}
                    </Link>
                    <span className="ag-age tabular-nums">
                      Exposure {r.exposureScore}/100 · Health {r.health}%
                    </span>
                  </div>
                  <p className="ag-feed-sum">{r.reasons.join(" · ")}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="icard-empty">No brains admitted in this view yet.</p>
          )}

          <div className="ag-excom-cta-row">
            <span className="ag-age">
              {d.kpis.uncorroboratedClaims} single-source claim
              {d.kpis.uncorroboratedClaims === 1 ? "" : "s"} · {d.guardrails.activeDirectives}{" "}
              standing directive{d.guardrails.activeDirectives === 1 ? "" : "s"}
            </span>
            <Link className="btn sm primary" to="/excom">
              Open Decision Room <ArrowUpRight size={14} aria-hidden />
            </Link>
          </div>
        </div>
      ),
      table: (
        <TwinTable
          caption="ExCom Exposure Radar"
          head={["Brain", "Severity", "Exposure", "Health", "Risks", "Conflicts", "Reasons"]}
          rows={d.exposureRadar.map((r) => [
            r.brainName,
            r.severity,
            `${r.exposureScore}/100`,
            `${r.health}%`,
            r.risks,
            r.conflicts,
            r.reasons.join("; "),
          ])}
        />
      ),
    }),
  );
}
