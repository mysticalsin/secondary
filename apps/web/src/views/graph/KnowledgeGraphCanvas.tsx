// Hindsight-Grade Interactive Enterprise Knowledge Graph Canvas (zero external dependencies).
// Features:
// - 3 layout modes: Force Cluster (damped spring relaxation), Department Rings, Causal & Temporal Flow
// - Interactive pan, zoom (buttons + wheel + fit), and individual node dragging
// - 7 semantic node shapes (wiki, entity, world, experience/ExCom, observation, mental_model, directive)
// - 7 typed edge styles (causal arrows, pulsing contradicts, supersedes, cross_brain_entity bridges, etc.)
// - Live multi-hop Causal Chain Tracer via GET /v1/brains/:id/memory/causal/:unitId
// - Rich side Inspector, Export JSON, and accessible Table view
import {
  AlertTriangle,
  Brain,
  Download,
  ExternalLink,
  GitBranch,
  Maximize2,
  Network,
  RotateCcw,
  Search,
  Sparkles,
  Table2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "react-router-dom";
import { TwinTable } from "../../insights/InsightCard";
import { pageLink } from "../../lib/links";
import { ago } from "../../lib/time";
import {
  type FederatedGraphEdge,
  type FederatedGraphNode,
  type HindsightEdgeKind,
  type HindsightNodeKind,
  memoryApi,
} from "../mcp/api";

export type GraphLayoutMode = "force" | "rings" | "causal";

export const KIND_META: Record<HindsightNodeKind, { label: string; color: string; short: string }> =
  {
    entity: { label: "Entity", color: "#d97706", short: "Entity" },
    world: { label: "World Fact", color: "#0d9488", short: "Fact" },
    experience: { label: "Experience / ExCom", color: "#db2777", short: "Experience" },
    observation: { label: "Observation", color: "#0284c7", short: "Observation" },
    mental_model: { label: "Mental Model", color: "#7c3aed", short: "Mental Model" },
    directive: { label: "Directive", color: "#b45309", short: "Directive" },
    wiki: { label: "Wiki Page", color: "#2563eb", short: "Wiki" },
  };

export const EDGE_META: Record<
  HindsightEdgeKind,
  { label: string; color: string; dash?: string; width: number }
> = {
  causal: { label: "Causal", color: "#d97706", width: 2.2 },
  contradicts: { label: "Contradicts", color: "#dc2626", dash: "5 3", width: 2.4 },
  supersedes: { label: "Supersedes", color: "#7c3aed", dash: "4 3", width: 1.9 },
  cross_brain_entity: { label: "Cross-Brain Bridge", color: "#0891b2", dash: "6 3", width: 2.1 },
  entity_mention: { label: "Mentions", color: "#94a3b8", width: 1.1 },
  wikilink: { label: "Wiki Link", color: "#3b82f6", width: 1.4 },
  shared_source: { label: "Shared Source", color: "#64748b", dash: "2 3", width: 1.1 },
  semantic: { label: "Semantic", color: "#8b5cf6", dash: "2 2", width: 1.3 },
};

const CANVAS_W = 1040;
const CANVAS_H = 600;

interface PosNode extends FederatedGraphNode {
  x: number;
  y: number;
  r: number;
  color: string;
}

/** Deterministic string hash for reproducible initial jitter. */
function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

/** Compute deterministic Force Cluster, Department Rings, or Bi-Temporal Causal Flow layout. */
function computeLayout(
  nodes: readonly FederatedGraphNode[],
  edges: readonly FederatedGraphEdge[],
  mode: GraphLayoutMode,
): PosNode[] {
  if (!nodes.length) return [];

  // Fast path: adopt server-side Rust WebAssembly Force Cluster coordinates directly (0ms browser physics!)
  if (
    mode === "force" &&
    nodes.every((n) => typeof n.fx === "number" && typeof n.fy === "number")
  ) {
    return nodes.map((n) => ({
      ...n,
      x: Math.max(44, Math.min(CANVAS_W - 44, n.fx as number)),
      y: Math.max(36, Math.min(CANVAS_H - 36, n.fy as number)),
      r: Math.min(19, 7.5 + Math.sqrt(n.degree + 1) * 2.3),
      color: KIND_META[n.kind]?.color ?? "#2563eb",
    }));
  }

  const cx = CANVAS_W / 2;
  const cy = CANVAS_H / 2;

  if (mode === "causal") {
    const rowOrder: HindsightNodeKind[] = [
      "directive",
      "world",
      "experience",
      "observation",
      "mental_model",
      "entity",
      "wiki",
    ];
    const times = nodes.map((n) => Date.parse(n.validAt || n.updatedAt) || Date.now());
    const minT = Math.min(...times);
    const maxT = Math.max(...times);
    const span = Math.max(1, maxT - minT);

    const bucketCounts = new Map<string, number>();
    return nodes.map((n, idx) => {
      const rowIdx = Math.max(0, rowOrder.indexOf(n.kind));
      const tVal = times[idx] ?? maxT;
      const xNorm = span > 60_000 ? (tVal - minT) / span : hashStr(n.id);
      const baseX = 76 + xNorm * (CANVAS_W - 152);
      const baseY = 58 + (rowIdx / Math.max(1, rowOrder.length - 1)) * (CANVAS_H - 116);
      const bucketKey = `${rowIdx}:${Math.round(baseX / 52)}`;
      const slot = bucketCounts.get(bucketKey) ?? 0;
      bucketCounts.set(bucketKey, slot + 1);
      const offsetY = (slot % 2 === 0 ? 1 : -1) * Math.ceil(slot / 2) * 16;
      const r = Math.min(18, 7.5 + Math.sqrt(n.degree + 1) * 2.2);
      return {
        ...n,
        x: Math.max(44, Math.min(CANVAS_W - 44, baseX + (hashStr(n.id) - 0.5) * 24)),
        y: Math.max(36, Math.min(CANVAS_H - 36, baseY + offsetY)),
        r,
        color: KIND_META[n.kind]?.color ?? "#2563eb",
      };
    });
  }

  // Group by department (or kind when single brain)
  const depts = [...new Set(nodes.map((n) => n.departmentName || n.brainName))].sort();
  const useKindGroups = depts.length <= 1;
  const groupKeys = useKindGroups ? [...new Set(nodes.map((n) => n.kind))].sort() : depts;

  const groupIndex = new Map(groupKeys.map((g, i) => [g, i]));
  const groupCount = Math.max(1, groupKeys.length);

  // Initial clustered radial placement
  const pos: PosNode[] = nodes.map((n) => {
    const gk = useKindGroups ? n.kind : n.departmentName || n.brainName;
    const gi = groupIndex.get(gk) ?? 0;
    const angle = (Math.PI * 2 * gi) / groupCount - Math.PI / 2;
    const dist = groupCount === 1 ? 0 : Math.min(205, 110 + groupCount * 9);
    const gx = cx + Math.cos(angle) * dist;
    const gy = cy + Math.sin(angle) * dist;
    const jA = hashStr(n.id) * Math.PI * 2;
    const jR = 24 + hashStr(`${n.id}:r`) * (mode === "rings" ? 68 : 74);
    const r = Math.min(19, 7.5 + Math.sqrt(n.degree + 1) * 2.3);
    return {
      ...n,
      x: Math.max(44, Math.min(CANVAS_W - 44, gx + Math.cos(jA) * jR)),
      y: Math.max(36, Math.min(CANVAS_H - 36, gy + Math.sin(jA) * jR)),
      r,
      color: KIND_META[n.kind]?.color ?? "#2563eb",
    };
  });

  if (mode === "rings") {
    // Light overlap separation only so rings stay crisp
    for (let iter = 0; iter < 18; iter++) {
      for (let i = 0; i < pos.length; i++) {
        const a = pos[i] as PosNode;
        for (let j = i + 1; j < pos.length; j++) {
          const b = pos[j] as PosNode;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d2 = dx * dx + dy * dy + 0.1;
          const minD = a.r + b.r + 14;
          if (d2 < minD * minD) {
            const d = Math.sqrt(d2);
            const push = (minD - d) * 0.35;
            const ux = dx / d;
            const uy = dy / d;
            a.x -= ux * push;
            a.y -= uy * push;
            b.x += ux * push;
            b.y += uy * push;
          }
        }
      }
    }
    return pos.map((p) => ({
      ...p,
      x: Math.max(44, Math.min(CANVAS_W - 44, p.x)),
      y: Math.max(36, Math.min(CANVAS_H - 36, p.y)),
    }));
  }

  // Force Cluster mode: damped spring-repulsion relaxation with gentle cluster gravity
  const idxById = new Map(pos.map((p, i) => [p.id, i]));
  const anchorX = pos.map((p) => p.x);
  const anchorY = pos.map((p) => p.y);
  const vx = new Float64Array(pos.length);
  const vy = new Float64Array(pos.length);

  const edgePairs: [number, number, number][] = [];
  for (const e of edges) {
    const ia = idxById.get(e.from);
    const ib = idxById.get(e.to);
    if (ia !== undefined && ib !== undefined && ia !== ib) {
      const strength =
        e.kind === "causal" || e.kind === "contradicts"
          ? 0.085
          : e.kind === "cross_brain_entity"
            ? 0.03
            : 0.055;
      edgePairs.push([ia, ib, strength]);
    }
  }

  const iters = pos.length > 140 ? 28 : 42;
  for (let it = 0; it < iters; it++) {
    const cool = 1 - it / (iters + 6);
    // Repulsion between nodes
    for (let i = 0; i < pos.length; i++) {
      const a = pos[i] as PosNode;
      for (let j = i + 1; j < pos.length; j++) {
        const b = pos[j] as PosNode;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = dx * dx + dy * dy + 1;
        if (d2 > 22_000) continue;
        const d = Math.sqrt(d2);
        const rep = ((a.r + b.r + 36) ** 2 / d2) * 0.65 * cool;
        const fx = (dx / d) * rep;
        const fy = (dy / d) * rep;
        vx[i] = (vx[i] ?? 0) - fx;
        vy[i] = (vy[i] ?? 0) - fy;
        vx[j] = (vx[j] ?? 0) + fx;
        vy[j] = (vy[j] ?? 0) + fy;
      }
    }
    // Spring attraction along edges
    for (const [ia, ib, strength] of edgePairs) {
      const a = pos[ia] as PosNode;
      const b = pos[ib] as PosNode;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const target = 82;
      const force = (d - target) * strength * cool;
      const fx = (dx / d) * force;
      const fy = (dy / d) * force;
      vx[ia] = (vx[ia] ?? 0) + fx;
      vy[ia] = (vy[ia] ?? 0) + fy;
      vx[ib] = (vx[ib] ?? 0) - fx;
      vy[ib] = (vy[ib] ?? 0) - fy;
    }
    // Gentle cluster gravity + center bias + velocity integration
    for (let i = 0; i < pos.length; i++) {
      const p = pos[i] as PosNode;
      vx[i] = ((vx[i] ?? 0) + ((anchorX[i] ?? cx) - p.x) * 0.035 + (cx - p.x) * 0.008) * 0.72;
      vy[i] = ((vy[i] ?? 0) + ((anchorY[i] ?? cy) - p.y) * 0.035 + (cy - p.y) * 0.008) * 0.72;
      p.x = Math.max(44, Math.min(CANVAS_W - 44, p.x + (vx[i] ?? 0)));
      p.y = Math.max(36, Math.min(CANVAS_H - 36, p.y + (vy[i] ?? 0)));
    }
  }

  return pos;
}

/** Render distinct Hindsight geometric node glyphs by semantic kind. */
function NodeGlyph({
  node,
  active,
  highlighted,
}: {
  node: PosNode;
  active: boolean;
  highlighted: boolean;
}) {
  const { r, color, kind, status, tags } = node;
  const stroke = active ? "var(--ink)" : highlighted ? "#f59e0b" : "var(--bg)";
  const strokeW = active ? 2.6 : highlighted ? 2.2 : 1.5;
  const isExcom = tags.includes("excom_decision");
  const fillOpacity = status === "superseded" ? 0.42 : 0.92;

  return (
    <g>
      {active || highlighted || isExcom ? (
        <circle
          r={r + (active ? 6 : 4)}
          fill="none"
          stroke={highlighted ? "#f59e0b" : color}
          strokeWidth={active ? 1.8 : 1.2}
          strokeOpacity={active ? 0.7 : 0.45}
          strokeDasharray={isExcom && !active ? "3 2" : undefined}
        />
      ) : null}
      {kind === "entity" ? (
        <circle
          r={r}
          fill={color}
          fillOpacity={fillOpacity}
          stroke={stroke}
          strokeWidth={strokeW}
        />
      ) : kind === "world" ? (
        <polygon
          points={`0,${-r * 1.15} ${r * 1.15},0 0,${r * 1.15} ${-r * 1.15},0`}
          fill={color}
          fillOpacity={fillOpacity}
          stroke={stroke}
          strokeWidth={strokeW}
        />
      ) : kind === "experience" ? (
        <polygon
          points={Array.from({ length: 6 }, (_, i) => {
            const a = (Math.PI / 3) * i - Math.PI / 6;
            return `${(Math.cos(a) * r * 1.1).toFixed(1)},${(Math.sin(a) * r * 1.1).toFixed(1)}`;
          }).join(" ")}
          fill={color}
          fillOpacity={fillOpacity}
          stroke={stroke}
          strokeWidth={strokeW}
        />
      ) : kind === "observation" ? (
        <polygon
          points={Array.from({ length: 8 }, (_, i) => {
            const a = (Math.PI / 4) * i + Math.PI / 8;
            return `${(Math.cos(a) * r * 1.08).toFixed(1)},${(Math.sin(a) * r * 1.08).toFixed(1)}`;
          }).join(" ")}
          fill={color}
          fillOpacity={fillOpacity}
          stroke={stroke}
          strokeWidth={strokeW}
        />
      ) : kind === "mental_model" ? (
        <polygon
          points={Array.from({ length: 10 }, (_, i) => {
            const a = (Math.PI / 5) * i - Math.PI / 2;
            const rad = i % 2 === 0 ? r * 1.25 : r * 0.62;
            return `${(Math.cos(a) * rad).toFixed(1)},${(Math.sin(a) * rad).toFixed(1)}`;
          }).join(" ")}
          fill={color}
          fillOpacity={fillOpacity}
          stroke={stroke}
          strokeWidth={strokeW}
        />
      ) : kind === "directive" ? (
        <path
          d={`M 0 ${-r * 1.18} L ${r * 1.02} ${-r * 0.55} L ${r * 0.85} ${r * 0.55} L 0 ${r * 1.2} L ${-r * 0.85} ${r * 0.55} L ${-r * 1.02} ${-r * 0.55} Z`}
          fill={color}
          fillOpacity={fillOpacity}
          stroke={stroke}
          strokeWidth={strokeW}
        />
      ) : (
        <rect
          x={-r * 0.95}
          y={-r * 0.95}
          width={r * 1.9}
          height={r * 1.9}
          rx={4}
          fill={color}
          fillOpacity={fillOpacity}
          stroke={stroke}
          strokeWidth={strokeW}
        />
      )}
    </g>
  );
}

export function KnowledgeGraphCanvas({
  nodes,
  edges,
  title = "Enterprise Knowledge Graph",
  showDepartmentBadge = true,
  defaultLayout = "force",
}: {
  nodes: readonly FederatedGraphNode[];
  edges: readonly FederatedGraphEdge[];
  title?: string;
  showDepartmentBadge?: boolean;
  defaultLayout?: GraphLayoutMode;
}) {
  const [layout, setLayout] = useState<GraphLayoutMode>(defaultLayout);
  const [filter, setFilter] = useState("");
  const [activeKind, setActiveKind] = useState<HindsightNodeKind | null>(null);
  const [activeEdge, setActiveEdge] = useState<HindsightEdgeKind | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusHops, setFocusHops] = useState<0 | 1 | 2>(1);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [asTable, setAsTable] = useState(false);
  const [dragOverrides, setDragOverrides] = useState<Record<string, { x: number; y: number }>>({});
  const [causalHighlight, setCausalHighlight] = useState<{
    unitNodeId: string;
    nodeIds: Set<string>;
    summary: string;
  } | null>(null);
  const [tracingCausal, setTracingCausal] = useState(false);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragState = useRef<
    | { mode: "pan"; startX: number; startY: number; origX: number; origY: number }
    | { mode: "node"; nodeId: string; startX: number; startY: number; origX: number; origY: number }
    | null
  >(null);

  // Reset overrides when node set or layout changes
  const nodesKey = useMemo(
    () => `${layout}:${nodes.length}:${nodes[0]?.id ?? ""}:${nodes.at(-1)?.id ?? ""}`,
    [layout, nodes],
  );
  useEffect(() => {
    setDragOverrides({});
    setCausalHighlight(null);
  }, [nodesKey]);

  const baseLayout = useMemo(() => computeLayout(nodes, edges, layout), [nodes, edges, layout]);

  const positioned = useMemo(
    () =>
      baseLayout.map((n) => {
        const ov = dragOverrides[n.id];
        return ov ? { ...n, x: ov.x, y: ov.y } : n;
      }),
    [baseLayout, dragOverrides],
  );

  const byId = useMemo(() => new Map(positioned.map((n) => [n.id, n])), [positioned]);

  const kindCounts = useMemo(() => {
    const m = new Map<HindsightNodeKind, number>();
    for (const n of nodes) m.set(n.kind, (m.get(n.kind) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [nodes]);

  const edgeCounts = useMemo(() => {
    const m = new Map<HindsightEdgeKind, number>();
    for (const e of edges) m.set(e.kind, (m.get(e.kind) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [edges]);

  const term = filter.trim().toLowerCase();
  const matchesNode = (n: PosNode) =>
    (!activeKind || n.kind === activeKind) &&
    (!term ||
      n.label.toLowerCase().includes(term) ||
      n.summary.toLowerCase().includes(term) ||
      n.brainName.toLowerCase().includes(term) ||
      n.departmentName.toLowerCase().includes(term) ||
      n.tags.some((t) => t.toLowerCase().includes(term)));

  const selected =
    (selectedId ? byId.get(selectedId) : null) ?? positioned.find(matchesNode) ?? null;

  // Compute 1-hop and 2-hop neighborhood around selected node
  const { hop1Ids, hop2Ids, neighborEdges } = useMemo(() => {
    const h1 = new Set<string>();
    const h2 = new Set<string>();
    const relEdges: { edge: FederatedGraphEdge; other: PosNode; dir: "out" | "in" }[] = [];
    if (!selected) return { hop1Ids: h1, hop2Ids: h2, neighborEdges: relEdges };
    for (const e of edges) {
      if (e.from === selected.id) {
        h1.add(e.to);
        const other = byId.get(e.to);
        if (other) relEdges.push({ edge: e, other, dir: "out" });
      } else if (e.to === selected.id) {
        h1.add(e.from);
        const other = byId.get(e.from);
        if (other) relEdges.push({ edge: e, other, dir: "in" });
      }
    }
    if (focusHops === 2) {
      for (const e of edges) {
        if (h1.has(e.from) && e.to !== selected.id) h2.add(e.to);
        if (h1.has(e.to) && e.from !== selected.id) h2.add(e.from);
      }
    }
    return { hop1Ids: h1, hop2Ids: h2, neighborEdges: relEdges };
  }, [selected, edges, byId, focusHops]);

  const traceCausalChain = async (node: PosNode) => {
    if (node.kind === "wiki" || node.kind === "entity") return;
    setTracingCausal(true);
    try {
      const res = await memoryApi.causalChain(node.brainId, node.rawId, 4);
      const ids = new Set<string>([node.id]);
      const allUnits = [
        res.root,
        ...res.upstream.map((x) => x.unit),
        ...res.downstream.map((x) => x.unit),
      ];
      for (const u of allUnits) {
        const prefixed = `mu:${node.brainId}:${u.id}`;
        const local = `mu:${u.id}`;
        if (byId.has(prefixed)) ids.add(prefixed);
        if (byId.has(local)) ids.add(local);
      }
      setCausalHighlight({
        unitNodeId: node.id,
        nodeIds: ids,
        summary: `Traced ${res.upstream.length} upstream cause${res.upstream.length === 1 ? "" : "s"} and ${res.downstream.length} downstream effect${res.downstream.length === 1 ? "" : "s"} across ${res.edges.length} causal/revision link${res.edges.length === 1 ? "" : "s"}.`,
      });
    } catch {
      setCausalHighlight({
        unitNodeId: node.id,
        nodeIds: new Set([node.id]),
        summary: "No upstream or downstream causal chain found for this unit.",
      });
    } finally {
      setTracingCausal(false);
    }
  };

  const exportGraphJson = () => {
    const payload = JSON.stringify({ exportedAt: new Date().toISOString(), nodes, edges }, null, 2);
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "secondary-knowledge-graph.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setDragOverrides({});
    setCausalHighlight(null);
  };

  const vbW = CANVAS_W / zoom;
  const vbH = CANVAS_H / zoom;
  const vbX = (CANVAS_W - vbW) / 2 - pan.x;
  const vbY = (CANVAS_H - vbH) / 2 - pan.y;

  const clientToSvg = (clientX: number, clientY: number) => {
    const el = svgRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: vbX + ((clientX - rect.left) / Math.max(1, rect.width)) * vbW,
      y: vbY + ((clientY - rect.top) / Math.max(1, rect.height)) * vbH,
    };
  };

  const onSvgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if ((e.target as HTMLElement).closest("[data-node-id]")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragState.current = {
      mode: "pan",
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  };

  const onNodePointerDown = (e: ReactPointerEvent<SVGGElement>, n: PosNode) => {
    e.stopPropagation();
    setSelectedId(n.id);
    svgRef.current?.setPointerCapture(e.pointerId);
    const pt = clientToSvg(e.clientX, e.clientY);
    dragState.current = {
      mode: "node",
      nodeId: n.id,
      startX: pt.x,
      startY: pt.y,
      origX: n.x,
      origY: n.y,
    };
  };

  const onSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const ds = dragState.current;
    if (!ds) return;
    if (ds.mode === "pan") {
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect) return;
      const scaleX = vbW / Math.max(1, rect.width);
      const scaleY = vbH / Math.max(1, rect.height);
      setPan({
        x: ds.origX + (e.clientX - ds.startX) * scaleX,
        y: ds.origY + (e.clientY - ds.startY) * scaleY,
      });
    } else if (ds.mode === "node") {
      const pt = clientToSvg(e.clientX, e.clientY);
      setDragOverrides((prev) => ({
        ...prev,
        [ds.nodeId]: {
          x: Math.max(30, Math.min(CANVAS_W - 30, ds.origX + (pt.x - ds.startX))),
          y: Math.max(30, Math.min(CANVAS_H - 30, ds.origY + (pt.y - ds.startY))),
        },
      }));
    }
  };

  const onSvgPointerUp = () => {
    dragState.current = null;
  };

  return (
    <div className="kg-shell">
      {/* Toolbar */}
      <div className="kg-toolbar">
        <div className="sfield kg-search">
          <Search size={14} aria-hidden />
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter entities, facts, directives, departments..."
            aria-label="Filter knowledge graph nodes"
          />
        </div>

        <div className="kg-seg" role="tablist" aria-label="Graph layout mode">
          {(
            [
              ["force", "Force Cluster"],
              ["rings", "Department Rings"],
              ["causal", "Temporal Flow"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={layout === id}
              className={`kg-seg-btn${layout === id ? " active" : ""}`}
              onClick={() => setLayout(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="kg-seg" role="group" aria-label="Neighborhood focus hops">
          {([0, 1, 2] as const).map((h) => (
            <button
              key={h}
              type="button"
              className={`kg-seg-btn${focusHops === h ? " active" : ""}`}
              onClick={() => setFocusHops(h)}
              title={h === 0 ? "Show all nodes at full opacity" : `Highlight ${h}-hop neighborhood`}
            >
              {h === 0 ? "All" : `${h}-hop`}
            </button>
          ))}
        </div>

        <div className="kg-actions">
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => setZoom((z) => Math.max(0.45, Number((z - 0.25).toFixed(2))))}
            aria-label="Zoom out"
          >
            <ZoomOut size={14} aria-hidden />
          </button>
          <span className="kg-zoom-lbl tabular-nums">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => setZoom((z) => Math.min(2.75, Number((z + 0.25).toFixed(2))))}
            aria-label="Zoom in"
          >
            <ZoomIn size={14} aria-hidden />
          </button>
          <button
            type="button"
            className="btn ghost sm"
            onClick={resetView}
            title="Reset zoom, pan and dragged positions"
            aria-label="Fit and reset graph"
          >
            <Maximize2 size={14} aria-hidden />
          </button>
          <button
            type="button"
            className={`btn sm${asTable ? " primary" : " ghost"}`}
            onClick={() => setAsTable((v) => !v)}
          >
            <Table2 size={14} aria-hidden /> {asTable ? "Graph view" : "Table view"}
          </button>
          <button
            type="button"
            className="btn ghost sm"
            onClick={exportGraphJson}
            title="Export visible graph JSON"
          >
            <Download size={14} aria-hidden />
          </button>
        </div>
      </div>

      {/* Node Kind Legend */}
      <div className="kg-legends">
        <div className="graph-legend" role="group" aria-label="Filter by node kind">
          <button
            type="button"
            className={`graph-leg-btn${activeKind === null ? " active" : ""}`}
            onClick={() => setActiveKind(null)}
          >
            All nodes ({nodes.length})
          </button>
          {kindCounts.map(([k, count]) => (
            <button
              key={k}
              type="button"
              className={`graph-leg-btn${activeKind === k ? " active" : ""}`}
              onClick={() => setActiveKind((cur) => (cur === k ? null : k))}
            >
              <span className="graph-dot" style={{ background: KIND_META[k].color }} aria-hidden />
              {KIND_META[k].label} ({count})
            </button>
          ))}
        </div>

        <div className="graph-legend" role="group" aria-label="Filter by relationship kind">
          <button
            type="button"
            className={`graph-leg-btn${activeEdge === null ? " active" : ""}`}
            onClick={() => setActiveEdge(null)}
          >
            All edges ({edges.length})
          </button>
          {edgeCounts.map(([ek, count]) => (
            <button
              key={ek}
              type="button"
              className={`graph-leg-btn${activeEdge === ek ? " active" : ""}`}
              onClick={() => setActiveEdge((cur) => (cur === ek ? null : ek))}
            >
              <span
                className="kg-edge-swatch"
                style={{
                  borderTopColor: EDGE_META[ek].color,
                  borderTopStyle: EDGE_META[ek].dash ? "dashed" : "solid",
                }}
                aria-hidden
              />
              {EDGE_META[ek].label} ({count})
            </button>
          ))}
        </div>
      </div>

      {causalHighlight ? (
        <div className="kg-causal-banner" role="status">
          <GitBranch size={15} aria-hidden />
          <span>{causalHighlight.summary}</span>
          <button type="button" className="btn ghost sm" onClick={() => setCausalHighlight(null)}>
            <RotateCcw size={12} aria-hidden /> Clear trace
          </button>
        </div>
      ) : null}

      {asTable ? (
        <TwinTable
          caption={`${title} (${nodes.length} nodes)`}
          head={["Label", "Kind", "Brain", "Links", "Confidence", "Updated"]}
          rows={positioned
            .filter(matchesNode)
            .sort((a, b) => b.degree - a.degree)
            .map((n) => [
              n.label,
              KIND_META[n.kind].label,
              n.brainName,
              String(n.degree),
              `${Math.round(n.confidence * 100)}%`,
              ago(n.updatedAt),
            ])}
        />
      ) : (
        <div className="kg-layout">
          <div className="kg-canvas-wrap">
            <svg
              ref={svgRef}
              className="kg-svg"
              viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
              role="img"
              aria-label={`${title}: ${nodes.length} nodes, ${edges.length} edges`}
              onPointerDown={onSvgPointerDown}
              onPointerMove={onSvgPointerMove}
              onPointerUp={onSvgPointerUp}
              onPointerLeave={onSvgPointerUp}
              onWheel={(e) => {
                if (!e.ctrlKey && !e.metaKey) return;
                e.preventDefault();
                const delta = e.deltaY > 0 ? -0.15 : 0.15;
                setZoom((z) => Math.max(0.45, Math.min(2.75, Number((z + delta).toFixed(2)))));
              }}
            >
              <defs>
                <marker
                  id="kg-arrow-causal"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#d97706" />
                </marker>
                <marker
                  id="kg-arrow-supersedes"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#7c3aed" />
                </marker>
                <marker
                  id="kg-arrow-wiki"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="5"
                  markerHeight="5"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 2 L 8 5 L 0 8 z" fill="#3b82f6" />
                </marker>
                <pattern id="kg-dots" width="28" height="28" patternUnits="userSpaceOnUse">
                  <circle cx="2" cy="2" r="0.9" fill="currentColor" opacity="0.1" />
                </pattern>
              </defs>

              <rect
                x={vbX - 400}
                y={vbY - 400}
                width={vbW + 800}
                height={vbH + 800}
                fill="url(#kg-dots)"
              />

              {/* Temporal swimlane labels in Causal Flow mode */}
              {layout === "causal" ? (
                <g className="kg-lanes" aria-hidden>
                  {(
                    [
                      ["directive", "Directives"],
                      ["world", "World Facts"],
                      ["experience", "Experiences & ExCom"],
                      ["observation", "Observations"],
                      ["mental_model", "Mental Models"],
                      ["entity", "Entities"],
                      ["wiki", "Wiki Pages"],
                    ] as const
                  ).map(([k, lbl], idx) => {
                    const y = 58 + (idx / 6) * (CANVAS_H - 116);
                    return (
                      <g key={k}>
                        <line
                          x1={20}
                          y1={y}
                          x2={CANVAS_W - 20}
                          y2={y}
                          stroke="var(--line)"
                          strokeDasharray="3 5"
                          strokeOpacity={0.55}
                        />
                        <text x={24} y={y - 8} className="kg-lane-lbl">
                          {lbl}
                        </text>
                      </g>
                    );
                  })}
                </g>
              ) : null}

              {/* Edges */}
              <g>
                {edges.map((e, i) => {
                  if (activeEdge && e.kind !== activeEdge) return null;
                  const a = byId.get(e.from);
                  const b = byId.get(e.to);
                  if (!a || !b) return null;
                  const meta = EDGE_META[e.kind];
                  const inCausal = Boolean(
                    causalHighlight?.nodeIds.has(a.id) && causalHighlight.nodeIds.has(b.id),
                  );
                  const touchesSelected =
                    selected !== null &&
                    (a.id === selected.id ||
                      b.id === selected.id ||
                      (focusHops === 2 && (hop1Ids.has(a.id) || hop1Ids.has(b.id))));
                  const dimmed =
                    (causalHighlight !== null && !inCausal) ||
                    (focusHops > 0 && selected !== null && !touchesSelected && !inCausal);

                  // Shorten line end slightly so arrowheads don't hide inside target node
                  const dx = b.x - a.x;
                  const dy = b.y - a.y;
                  const dist = Math.sqrt(dx * dx + dy * dy) || 1;
                  const ex = b.x - (dx / dist) * (b.r + 3);
                  const ey = b.y - (dy / dist) * (b.r + 3);

                  const markerEnd =
                    e.kind === "causal"
                      ? "url(#kg-arrow-causal)"
                      : e.kind === "supersedes"
                        ? "url(#kg-arrow-supersedes)"
                        : e.kind === "wikilink"
                          ? "url(#kg-arrow-wiki)"
                          : undefined;

                  return (
                    <line
                      key={`${e.from}-${e.to}-${e.kind}-${i}`}
                      x1={a.x}
                      y1={a.y}
                      x2={ex}
                      y2={ey}
                      stroke={inCausal ? "#f59e0b" : meta.color}
                      strokeWidth={inCausal ? 2.8 : touchesSelected ? meta.width + 0.7 : meta.width}
                      strokeDasharray={meta.dash}
                      strokeOpacity={dimmed ? 0.1 : touchesSelected || inCausal ? 0.92 : 0.45}
                      markerEnd={markerEnd}
                      className={e.kind === "contradicts" ? "kg-edge-conflict" : undefined}
                    />
                  );
                })}
              </g>

              {/* Nodes */}
              <g>
                {positioned.map((n) => {
                  const isMatch = matchesNode(n);
                  const isSel = selected?.id === n.id;
                  const isNeighbor = hop1Ids.has(n.id) || hop2Ids.has(n.id);
                  const inCausal = causalHighlight?.nodeIds.has(n.id) ?? false;
                  const dimmed =
                    !isMatch ||
                    (causalHighlight !== null && !inCausal) ||
                    (focusHops > 0 && selected !== null && !isSel && !isNeighbor && !inCausal);
                  const showLabel =
                    isSel ||
                    inCausal ||
                    isNeighbor ||
                    n.kind === "entity" ||
                    n.kind === "directive" ||
                    n.kind === "mental_model" ||
                    n.degree >= 4 ||
                    positioned.length <= 28;

                  return (
                    <g
                      key={n.id}
                      data-node-id={n.id}
                      transform={`translate(${n.x},${n.y})`}
                      className={`kg-node${isSel ? " is-sel" : ""}`}
                      style={{ opacity: dimmed ? 0.16 : 1, cursor: "grab" }}
                      onPointerDown={(ev) => onNodePointerDown(ev, n)}
                      onClick={() => setSelectedId(n.id)}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter" || ev.key === " ") {
                          ev.preventDefault();
                          setSelectedId(n.id);
                        }
                      }}
                      role="button"
                      tabIndex={0}
                      aria-label={`${n.label} (${KIND_META[n.kind].label}, ${n.brainName})`}
                    >
                      <title>
                        {`${n.label} · ${KIND_META[n.kind].label} · ${n.brainName} (${n.degree} links)`}
                      </title>
                      <NodeGlyph node={n} active={isSel} highlighted={inCausal} />
                      {showLabel ? (
                        <text
                          y={n.r + 13}
                          textAnchor="middle"
                          className={`kg-node-lbl${isSel ? " is-sel" : ""}`}
                        >
                          {n.label.length > 26 ? `${n.label.slice(0, 24)}...` : n.label}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </g>
            </svg>
            <p className="kg-hint muted small">
              Drag background to pan · Drag any node to reposition · Click a node to inspect & trace
              causal chains
            </p>
          </div>

          {/* Side Inspector */}
          <aside className="kg-inspector" aria-label="Node inspector">
            {selected ? (
              <div className="stack">
                <div className="kg-ins-head">
                  <span
                    className="kg-kind-pill"
                    style={{
                      background: `${selected.color}1a`,
                      color: selected.color,
                      borderColor: `${selected.color}44`,
                    }}
                  >
                    {KIND_META[selected.kind].label}
                  </span>
                  {selected.status === "superseded" ? (
                    <span className="chip t-attn">Superseded</span>
                  ) : null}
                  {selected.tags.includes("excom_decision") ? (
                    <span className="chip t-progress">ExCom Decision</span>
                  ) : null}
                </div>

                <h3 className="kg-ins-title">{selected.label}</h3>

                <div className="kg-ins-meta muted small tabular-nums">
                  <span>{selected.brainName}</span>
                  {showDepartmentBadge && selected.departmentName !== selected.brainName ? (
                    <span>· {selected.departmentName}</span>
                  ) : null}
                  <span>· {selected.degree} links</span>
                  <span>· {Math.round(selected.confidence * 100)}% conf</span>
                </div>

                <p className="kg-ins-body">{selected.summary}</p>

                <div className="kg-ins-dates small muted tabular-nums">
                  <span>Valid from: {selected.validAt.slice(0, 10)}</span>
                  {selected.invalidAt ? (
                    <span>Superseded: {selected.invalidAt.slice(0, 10)}</span>
                  ) : null}
                  <span>Updated: {ago(selected.updatedAt)}</span>
                </div>

                {selected.tags.length > 0 ? (
                  <div className="row" style={{ flexWrap: "wrap", gap: 4 }}>
                    {selected.tags.slice(0, 6).map((tag) => (
                      <span key={tag} className="chip">
                        #{tag}
                      </span>
                    ))}
                  </div>
                ) : null}

                <div className="kg-ins-actions">
                  {selected.kind === "wiki" ? (
                    <Link
                      className="btn primary sm"
                      to={pageLink(selected.brainId, selected.rawId)}
                    >
                      Open Markdown Page <ExternalLink size={13} aria-hidden />
                    </Link>
                  ) : (
                    <>
                      {selected.kind !== "entity" ? (
                        <button
                          type="button"
                          className="btn primary sm"
                          disabled={tracingCausal}
                          onClick={() => traceCausalChain(selected)}
                        >
                          <GitBranch size={13} aria-hidden />{" "}
                          {tracingCausal ? "Tracing..." : "Trace Causal Chain"}
                        </button>
                      ) : null}
                      <Link
                        className="btn soft sm"
                        to={`/brains/${encodeURIComponent(selected.brainId)}?tab=memory`}
                      >
                        <Brain size={13} aria-hidden /> Open in Brain Memory
                      </Link>
                    </>
                  )}
                </div>

                <div className="kg-ins-neighbors">
                  <h4>
                    <Network size={13} aria-hidden /> Connected ({neighborEdges.length})
                  </h4>
                  {neighborEdges.length ? (
                    <ul className="kg-nb-list">
                      {neighborEdges.slice(0, 14).map(({ edge, other, dir }, idx) => (
                        <li key={`${other.id}-${edge.kind}-${idx}`}>
                          <button
                            type="button"
                            className="kg-nb-btn"
                            onClick={() => setSelectedId(other.id)}
                          >
                            <span
                              className="graph-dot"
                              style={{ background: other.color }}
                              aria-hidden
                            />
                            <span className="kg-nb-main">
                              <span className="kg-nb-label">{other.label}</span>
                              <span className="kg-nb-rel">
                                {edge.kind === "contradicts" ? (
                                  <AlertTriangle size={11} aria-hidden />
                                ) : edge.kind === "cross_brain_entity" ? (
                                  <Sparkles size={11} aria-hidden />
                                ) : null}
                                {dir === "out" ? "->" : "<-"} {EDGE_META[edge.kind].label} (
                                {edge.relation})
                                {other.brainId !== selected.brainId ? ` · ${other.brainName}` : ""}
                              </span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted small">
                      Standalone node with no visible links in this slice.
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <p className="muted small">
                Click any node on the canvas to inspect provenance and relationships.
              </p>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
