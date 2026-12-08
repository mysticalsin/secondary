// Cloudflare Worker isolate-level Rust WebAssembly compute engine (@secondary/rust-core).
// Cloudflare Workers pre-compiles static `.wasm` imports into a `WebAssembly.Module` at deploy
// time, so instantiation takes <0.2ms with zero runtime eval and zero CSP impact.

import {
  fnv1a32,
  instantiateRustCore,
  type RustCoreEngine,
  type RustExposureResult,
  type RustMemoryHealthResult,
} from "../../../../packages/rust-core/src/index.ts";
import wasmModule from "../../../../packages/rust-core/wasm/secondary_core.wasm";

let cached: RustCoreEngine | null | undefined;

export function getRustEngine(): RustCoreEngine | null {
  if (cached !== undefined) return cached;
  try {
    cached = instantiateRustCore(wasmModule);
  } catch {
    cached = null;
  }
  return cached;
}

export function rustEngineInfo(): { active: boolean; version: number } {
  const eng = getRustEngine();
  return eng ? { active: true, version: eng.version } : { active: false, version: 0 };
}

export function rustTrigramSimilarity(a: string, b: string): number | null {
  const eng = getRustEngine();
  if (!eng) return null;
  return eng.trigramSimilarity(a, b);
}

export function rustCosineF32(a: ArrayLike<number>, b: ArrayLike<number>): number | null {
  const eng = getRustEngine();
  if (!eng) return null;
  return eng.cosineF32(a, b);
}

export function rustScoreMemoryHealth(input: {
  activeFacts: number;
  activeObs: number;
  activeModels: number;
  activeDirs: number;
  unresolvedConflicts: number;
  weakFacts: number;
  openGaps: number;
  activeBrains: number;
  consolidatedBrains: number;
  totalBrains: number;
}): RustMemoryHealthResult | null {
  const eng = getRustEngine();
  if (!eng) return null;
  return eng.scoreMemoryHealth(input);
}

export function rustScoreExposure(input: {
  health: number;
  conflicts: number;
  risks: number;
  highRisks: number;
  gaps: number;
  pending: number;
}): RustExposureResult | null {
  const eng = getRustEngine();
  if (!eng) return null;
  return eng.scoreExposure(input);
}

export function rustLcsLineDiff(
  aLines: readonly string[],
  bLines: readonly string[],
): Uint8Array | null {
  const eng = getRustEngine();
  if (!eng) return null;
  const aHash = new Uint32Array(aLines.length);
  for (let i = 0; i < aLines.length; i++) aHash[i] = fnv1a32(aLines[i] ?? "");
  const bHash = new Uint32Array(bLines.length);
  for (let i = 0; i < bLines.length; i++) bHash[i] = fnv1a32(bLines[i] ?? "");
  return eng.lcsDiffU32(aHash, bHash);
}

export function rustScanInvisibleSmuggling(text: string): number | null {
  const eng = getRustEngine();
  if (!eng) return null;
  return eng.scanInvisibleSmuggling(text);
}

const CANVAS_W = 1040;
const CANVAS_H = 600;

function hashNorm(s: string): number {
  return fnv1a32(s) / 4294967295;
}

/**
 * Pre-computes deterministic Force Cluster coordinates (`fx`, `fy`) for Knowledge Graph nodes
 * directly inside native Rust WebAssembly at the Cloudflare edge (~0.3ms for 190 nodes).
 */
export function rustPrecomputeGraphLayout<
  N extends {
    id: string;
    kind: string;
    degree: number;
    departmentName?: string;
    brainName?: string;
  },
  E extends { from: string; to: string; kind: string },
>(
  nodes: readonly N[],
  edges: readonly E[],
): { coords: { fx: number; fy: number }[]; ms: number } | null {
  const eng = getRustEngine();
  if (!eng || !nodes.length) return null;

  const t0 = performance.now();
  const n = nodes.length;
  const cx = CANVAS_W / 2;
  const cy = CANVAS_H / 2;

  const depts = [...new Set(nodes.map((nd) => nd.departmentName || nd.brainName || "core"))].sort();
  const useKindGroups = depts.length <= 1;
  const groupKeys = useKindGroups ? [...new Set(nodes.map((nd) => nd.kind))].sort() : depts;
  const groupIndex = new Map(groupKeys.map((g, i) => [g, i]));
  const groupCount = Math.max(1, groupKeys.length);

  const positions = new Float32Array(n * 2);
  const anchors = new Float32Array(n * 2);
  const radii = new Float32Array(n);
  const idxById = new Map<string, number>();

  for (let i = 0; i < n; i++) {
    const nd = nodes[i] as N;
    idxById.set(nd.id, i);
    const gk = useKindGroups ? nd.kind : nd.departmentName || nd.brainName || "core";
    const gi = groupIndex.get(gk) ?? 0;
    const angle = (Math.PI * 2 * gi) / groupCount - Math.PI / 2;
    const dist = groupCount === 1 ? 0 : Math.min(205, 110 + groupCount * 9);
    const gx = cx + Math.cos(angle) * dist;
    const gy = cy + Math.sin(angle) * dist;
    const jA = hashNorm(nd.id) * Math.PI * 2;
    const jR = 24 + hashNorm(`${nd.id}:r`) * 74;
    const x = Math.max(44, Math.min(CANVAS_W - 44, gx + Math.cos(jA) * jR));
    const y = Math.max(36, Math.min(CANVAS_H - 36, gy + Math.sin(jA) * jR));
    positions[i * 2] = x;
    positions[i * 2 + 1] = y;
    anchors[i * 2] = x;
    anchors[i * 2 + 1] = y;
    radii[i] = Math.min(19, 7.5 + Math.sqrt(nd.degree + 1) * 2.3);
  }

  const validEdges: [number, number, number][] = [];
  for (const e of edges) {
    const ia = idxById.get(e.from);
    const ib = idxById.get(e.to);
    if (ia !== undefined && ib !== undefined && ia !== ib) {
      const w =
        e.kind === "causal" || e.kind === "contradicts"
          ? 0.085
          : e.kind === "cross_brain_entity"
            ? 0.03
            : 0.055;
      validEdges.push([ia, ib, w]);
    }
  }

  const edgeIdx = new Uint32Array(validEdges.length * 2);
  const edgeW = new Float32Array(validEdges.length);
  for (let i = 0; i < validEdges.length; i++) {
    const [ia, ib, w] = validEdges[i] as [number, number, number];
    edgeIdx[i * 2] = ia;
    edgeIdx[i * 2 + 1] = ib;
    edgeW[i] = w;
  }

  eng.forceLayout({
    positions,
    anchors,
    radii,
    edges: edgeIdx,
    edgeWeights: edgeW,
    iters: n > 140 ? 28 : 42,
    width: CANVAS_W,
    height: CANVAS_H,
  });

  const coords: { fx: number; fy: number }[] = new Array(n);
  for (let i = 0; i < n; i++) {
    coords[i] = {
      fx: Math.round((positions[i * 2] ?? cx) * 10) / 10,
      fy: Math.round((positions[i * 2 + 1] ?? cy) * 10) / 10,
    };
  }
  return { coords, ms: Math.max(0.1, Number((performance.now() - t0).toFixed(2))) };
}
