// Interactive Hindsight-Grade Brain Knowledge + Memory Graph Tab (inside a single Brain).
// Reuses KnowledgeGraphCanvas with Unified | Wiki | Memory layer tabs, bi-temporal controls,
// and direct jump to the Cross-Department Enterprise Knowledge Graph (/graph).
import { Brain, ExternalLink, Layers } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Await, Empty } from "../../components/ui";
import { useI18n } from "../../i18n";
import { useApi } from "../../useApi";
import { KnowledgeGraphCanvas } from "../graph/KnowledgeGraphCanvas";
import {
  type BrainGraphNode,
  brainExtraApi,
  type FederatedGraphEdge,
  type FederatedGraphNode,
} from "../mcp/api";

export function GraphTab({ brainId }: { brainId: string }) {
  const { t } = useI18n();
  const [layer, setLayer] = useState<"wiki" | "unified" | "memory">("unified");
  const includeMemory = layer !== "wiki";
  const graph = useApi(
    () => brainExtraApi.graph(brainId, includeMemory, { includeHistory: true }),
    [brainId, includeMemory],
    { swrKey: `graph:${brainId}:${includeMemory ? "mem" : "wiki"}` },
  );

  const { nodes, edges } = useMemo(() => {
    if (!graph.data) {
      return { nodes: [] as FederatedGraphNode[], edges: [] as FederatedGraphEdge[] };
    }
    const d = graph.data;
    const wikiNodes: FederatedGraphNode[] =
      layer === "memory"
        ? []
        : d.nodes.map((n: BrainGraphNode) => ({
            id: n.id,
            rawId: n.id,
            kind: "wiki",
            label: n.title,
            summary: n.summary,
            brainId: d.brainId,
            brainName: d.brainName,
            departmentId: null,
            departmentName: d.brainName,
            degree: n.degree,
            confidence: 1,
            proofCount: n.sources,
            status: "published",
            validAt: n.updatedAt,
            invalidAt: null,
            updatedAt: n.updatedAt,
            tags: [n.type],
            pageType: n.type,
            revision: n.revision,
          }));

    const memNodes: FederatedGraphNode[] =
      layer === "wiki" || !d.memory
        ? []
        : d.memory.nodes.map((m) => ({
            id: m.id,
            rawId: m.id.replace(/^(mu|me):/, ""),
            kind: m.kind,
            label: m.label,
            summary: m.summary,
            brainId: d.brainId,
            brainName: d.brainName,
            departmentId: null,
            departmentName: d.brainName,
            degree: m.degree,
            confidence: m.confidence ?? 0.9,
            proofCount: m.proofCount,
            status: m.status ?? "active",
            validAt: m.validAt ?? m.updatedAt,
            invalidAt: m.invalidAt ?? null,
            updatedAt: m.updatedAt,
            tags: m.tags ?? [],
          }));

    const wikiEdges: FederatedGraphEdge[] =
      layer === "memory"
        ? []
        : d.edges.map((e) => ({
            from: e.from,
            to: e.to,
            kind: e.kind,
            relation: e.kind === "wikilink" ? "links_to" : "shared_source",
            weight: 0.7,
            brainId: d.brainId,
          }));

    const memEdges: FederatedGraphEdge[] =
      layer === "wiki" || !d.memory
        ? []
        : d.memory.edges.map((e) => ({
            from: e.from,
            to: e.to,
            kind: e.kind,
            relation: e.relation,
            weight: e.weight,
            brainId: d.brainId,
          }));

    return { nodes: [...wikiNodes, ...memNodes], edges: [...wikiEdges, ...memEdges] };
  }, [graph.data, layer]);

  return (
    <section className="graph-tab" aria-label={t("ent.graph.title")} data-testid="brain-graph-tab">
      <Await state={graph} skeleton={3}>
        {(d) => (
          <div className="stack">
            <div className="kg-subbar">
              <div className="graph-layer-bar" role="tablist" aria-label="Graph layers">
                <button
                  type="button"
                  role="tab"
                  aria-selected={layer === "unified"}
                  className={`graph-leg-btn${layer === "unified" ? " active" : ""}`}
                  onClick={() => setLayer("unified")}
                  data-testid="graph-layer-unified"
                >
                  <Layers size={12} aria-hidden /> Unified (
                  {d.nodes.length + (d.memory?.nodes.length ?? 0)})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={layer === "wiki"}
                  className={`graph-leg-btn${layer === "wiki" ? " active" : ""}`}
                  onClick={() => setLayer("wiki")}
                >
                  Wiki ({d.nodes.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={layer === "memory"}
                  className={`graph-leg-btn${layer === "memory" ? " active" : ""}`}
                  onClick={() => setLayer("memory")}
                  data-testid="graph-layer-memory"
                >
                  <Brain size={12} aria-hidden /> Memory ({d.memory?.nodes.length ?? 0})
                </button>
              </div>

              <Link to={`/graph?scope=${encodeURIComponent(brainId)}`} className="btn soft sm">
                Open Fullscreen Hindsight Graph <ExternalLink size={12} aria-hidden />
              </Link>
            </div>

            {nodes.length ? (
              <KnowledgeGraphCanvas
                nodes={nodes}
                edges={edges}
                title={d.brainName}
                showDepartmentBadge={false}
              />
            ) : (
              <Empty title={t("ent.graph.empty")}>{t("ent.graph.empty.lead")}</Empty>
            )}
          </div>
        )}
      </Await>
    </section>
  );
}
