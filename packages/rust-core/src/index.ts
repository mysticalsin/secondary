// TypeScript runtime bridge for @secondary/rust-core (compiled Rust wasm32-unknown-unknown).
// Uses synchronous instantiation of a precompiled `WebAssembly.Module` (supported natively in
// Cloudflare Workers and Node.js) with zero runtime eval and zero external dependencies.

export interface RustCoreExports {
  memory: WebAssembly.Memory;
  rust_engine_version: () => number;
  alloc_bytes: (len: number) => number;
  dealloc_bytes: (ptr: number, len: number) => void;
  alloc_f32: (count: number) => number;
  dealloc_f32: (ptr: number, count: number) => void;
  alloc_u32: (count: number) => number;
  dealloc_u32: (ptr: number, count: number) => void;
  trigram_similarity: (aPtr: number, aLen: number, bPtr: number, bLen: number) => number;
  cosine_f32: (aPtr: number, bPtr: number, dim: number) => number;
  force_layout: (
    n: number,
    posPtr: number,
    anchorPtr: number,
    radiusPtr: number,
    edgeCount: number,
    edgesPtr: number,
    edgeWPtr: number,
    iters: number,
    width: number,
    height: number,
  ) => void;
  score_memory_health: (
    activeFacts: number,
    activeObs: number,
    activeModels: number,
    activeDirs: number,
    unresolvedConflicts: number,
    weakFacts: number,
    openGaps: number,
    activeBrains: number,
    consolidatedBrains: number,
    totalBrains: number,
  ) => bigint;
  score_exposure: (
    health: number,
    conflicts: number,
    risks: number,
    highRisks: number,
    gaps: number,
    pending: number,
  ) => number;
  lcs_diff_u32: (
    aPtr: number,
    aLen: number,
    bPtr: number,
    bLen: number,
    outOpsPtr: number,
    outCap: number,
  ) => number;
  scan_invisible_smuggling: (ptr: number, len: number) => number;
}

export interface RustMemoryHealthResult {
  score: number;
  status: "critical" | "degraded" | "healthy";
  breakdown: {
    consistency: number;
    consolidation: number;
    corroboration: number;
    coverage: number;
  };
  needsRemediation: boolean;
}

export interface RustExposureResult {
  score: number;
  severity: "healthy" | "watch" | "elevated" | "critical";
}

export interface RustCoreEngine {
  readonly version: number;
  trigramSimilarity(a: string, b: string): number;
  cosineF32(a: ArrayLike<number>, b: ArrayLike<number>): number;
  forceLayout(opts: {
    positions: Float32Array;
    anchors: Float32Array;
    radii: Float32Array;
    edges: Uint32Array;
    edgeWeights: Float32Array;
    iters: number;
    width: number;
    height: number;
  }): void;
  scoreMemoryHealth(input: {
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
  }): RustMemoryHealthResult;
  scoreExposure(input: {
    health: number;
    conflicts: number;
    risks: number;
    highRisks: number;
    gaps: number;
    pending: number;
  }): RustExposureResult;
  lcsDiffU32(a: Uint32Array, b: Uint32Array): Uint8Array | null;
  scanInvisibleSmuggling(text: string): number;
}

const enc = new TextEncoder();

export function instantiateRustCore(module: WebAssembly.Module): RustCoreEngine {
  const instance = new WebAssembly.Instance(module, {});
  const ex = instance.exports as unknown as RustCoreExports;
  const version = ex.rust_engine_version();

  return {
    version,

    trigramSimilarity(a: string, b: string): number {
      if (!a || !b) return 0;
      const ab = enc.encode(a);
      const bb = enc.encode(b);
      if (!ab.length || !bb.length) return 0;
      const aPtr = ex.alloc_bytes(ab.length);
      const bPtr = ex.alloc_bytes(bb.length);
      if (!aPtr || !bPtr) {
        if (aPtr) ex.dealloc_bytes(aPtr, ab.length);
        if (bPtr) ex.dealloc_bytes(bPtr, bb.length);
        return 0;
      }
      try {
        const mem = new Uint8Array(ex.memory.buffer);
        mem.set(ab, aPtr);
        mem.set(bb, bPtr);
        return ex.trigram_similarity(aPtr, ab.length, bPtr, bb.length);
      } finally {
        ex.dealloc_bytes(aPtr, ab.length);
        ex.dealloc_bytes(bPtr, bb.length);
      }
    },

    cosineF32(a: ArrayLike<number>, b: ArrayLike<number>): number {
      const dim = Math.min(a.length, b.length);
      if (dim === 0) return 0;
      const aPtr = ex.alloc_f32(dim);
      const bPtr = ex.alloc_f32(dim);
      if (!aPtr || !bPtr) {
        if (aPtr) ex.dealloc_f32(aPtr, dim);
        if (bPtr) ex.dealloc_f32(bPtr, dim);
        return 0;
      }
      try {
        const viewA = new Float32Array(ex.memory.buffer, aPtr, dim);
        const viewB = new Float32Array(ex.memory.buffer, bPtr, dim);
        for (let i = 0; i < dim; i++) {
          viewA[i] = a[i] ?? 0;
          viewB[i] = b[i] ?? 0;
        }
        return ex.cosine_f32(aPtr, bPtr, dim);
      } finally {
        ex.dealloc_f32(aPtr, dim);
        ex.dealloc_f32(bPtr, dim);
      }
    },

    forceLayout({ positions, anchors, radii, edges, edgeWeights, iters, width, height }): void {
      const n = radii.length;
      if (n === 0) return;
      const edgeCount = edgeWeights.length;
      const posPtr = ex.alloc_f32(n * 2);
      const ancPtr = ex.alloc_f32(n * 2);
      const radPtr = ex.alloc_f32(n);
      const edgPtr = edgeCount > 0 ? ex.alloc_u32(edgeCount * 2) : 0;
      const wgtPtr = edgeCount > 0 ? ex.alloc_f32(edgeCount) : 0;
      try {
        new Float32Array(ex.memory.buffer, posPtr, n * 2).set(positions);
        new Float32Array(ex.memory.buffer, ancPtr, n * 2).set(anchors);
        new Float32Array(ex.memory.buffer, radPtr, n).set(radii);
        if (edgeCount > 0) {
          new Uint32Array(ex.memory.buffer, edgPtr, edgeCount * 2).set(edges);
          new Float32Array(ex.memory.buffer, wgtPtr, edgeCount).set(edgeWeights);
        }
        ex.force_layout(n, posPtr, ancPtr, radPtr, edgeCount, edgPtr, wgtPtr, iters, width, height);
        // Refresh view after WASM execution in case linear memory grew
        positions.set(new Float32Array(ex.memory.buffer, posPtr, n * 2));
      } finally {
        ex.dealloc_f32(posPtr, n * 2);
        ex.dealloc_f32(ancPtr, n * 2);
        ex.dealloc_f32(radPtr, n);
        if (edgPtr) ex.dealloc_u32(edgPtr, edgeCount * 2);
        if (wgtPtr) ex.dealloc_f32(wgtPtr, edgeCount);
      }
    },

    scoreMemoryHealth(i): RustMemoryHealthResult {
      const packed = ex.score_memory_health(
        i.activeFacts >>> 0,
        i.activeObs >>> 0,
        i.activeModels >>> 0,
        i.activeDirs >>> 0,
        i.unresolvedConflicts >>> 0,
        i.weakFacts >>> 0,
        i.openGaps >>> 0,
        i.activeBrains >>> 0,
        i.consolidatedBrains >>> 0,
        i.totalBrains >>> 0,
      );
      const byte = (shift: bigint) => Number((packed >> shift) & 0xffn);
      const statusCode = byte(8n);
      return {
        score: byte(0n),
        status: statusCode === 2 ? "healthy" : statusCode === 1 ? "degraded" : "critical",
        breakdown: {
          consistency: byte(16n),
          consolidation: byte(24n),
          corroboration: byte(32n),
          coverage: byte(40n),
        },
        needsRemediation: byte(48n) === 1,
      };
    },

    scoreExposure(i): RustExposureResult {
      const packed = ex.score_exposure(
        i.health >>> 0,
        i.conflicts >>> 0,
        i.risks >>> 0,
        i.highRisks >>> 0,
        i.gaps >>> 0,
        i.pending >>> 0,
      );
      const sev = packed & 0x3;
      return {
        score: packed >>> 2,
        severity: sev === 3 ? "critical" : sev === 2 ? "elevated" : sev === 1 ? "watch" : "healthy",
      };
    },

    lcsDiffU32(a: Uint32Array, b: Uint32Array): Uint8Array | null {
      const cap = a.length + b.length;
      if (cap === 0) return new Uint8Array(0);
      if (a.length * b.length > 250_000) return null;
      const aPtr = a.length ? ex.alloc_u32(a.length) : 0;
      const bPtr = b.length ? ex.alloc_u32(b.length) : 0;
      const outPtr = ex.alloc_bytes(cap);
      try {
        if (a.length) new Uint32Array(ex.memory.buffer, aPtr, a.length).set(a);
        if (b.length) new Uint32Array(ex.memory.buffer, bPtr, b.length).set(b);
        const written = ex.lcs_diff_u32(aPtr, a.length, bPtr, b.length, outPtr, cap);
        if (written === 0 && cap > 0) return null;
        return new Uint8Array(ex.memory.buffer, outPtr, written).slice();
      } finally {
        if (aPtr) ex.dealloc_u32(aPtr, a.length);
        if (bPtr) ex.dealloc_u32(bPtr, b.length);
        ex.dealloc_bytes(outPtr, cap);
      }
    },

    scanInvisibleSmuggling(text: string): number {
      if (!text) return 0;
      const bytes = enc.encode(text);
      if (!bytes.length) return 0;
      const ptr = ex.alloc_bytes(bytes.length);
      if (!ptr) return 0;
      try {
        new Uint8Array(ex.memory.buffer).set(bytes, ptr);
        return ex.scan_invisible_smuggling(ptr, bytes.length);
      } finally {
        ex.dealloc_bytes(ptr, bytes.length);
      }
    },
  };
}

/** Fast deterministic 32-bit FNV-1a string hash for line-level diff hashing. */
export function fnv1a32(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
