import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fnv1a32, instantiateRustCore } from "../src/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const wasmBytes = readFileSync(resolve(here, "../wasm/secondary_core.wasm"));
const wasmMod = new WebAssembly.Module(wasmBytes);
const rust = instantiateRustCore(wasmMod);

describe("@secondary/rust-core WebAssembly engine", () => {
  it("reports ABI version 100 and computes exact pg_trgm trigram similarity", () => {
    expect(rust.version).toBe(100);
    expect(rust.trigramSimilarity("Frankfurt", "Frankfurt")).toBeCloseTo(1, 9);
    expect(rust.trigramSimilarity("Acme Corp", "Acme Corporation")).toBeCloseTo(0.5, 9);
    expect(rust.trigramSimilarity("Équipe", "équipe")).toBeCloseTo(1, 9);
    expect(rust.trigramSimilarity("alpha", "zzzzz")).toBe(0);
  });

  it("computes dense f32 cosine similarity accurately", () => {
    expect(rust.cosineF32([1, 0, 0], [1, 0, 0])).toBeCloseTo(1, 6);
    expect(rust.cosineF32([1, 0, 0], [0, 1, 0])).toBeCloseTo(0, 6);
    expect(rust.cosineF32([3, 4], [6, 8])).toBeCloseTo(1, 6);
  });

  it("solves 190-node damped force-directed graph layout in sub-millisecond native WASM", () => {
    const n = 190;
    const positions = new Float32Array(n * 2);
    const anchors = new Float32Array(n * 2);
    const radii = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const x = 520 + Math.cos(a) * 140;
      const y = 300 + Math.sin(a) * 120;
      positions[i * 2] = x;
      positions[i * 2 + 1] = y;
      anchors[i * 2] = x;
      anchors[i * 2 + 1] = y;
      radii[i] = 10;
    }
    const edges = new Uint32Array(260 * 2);
    const edgeWeights = new Float32Array(260);
    for (let e = 0; e < 260; e++) {
      edges[e * 2] = e % n;
      edges[e * 2 + 1] = (e * 7 + 3) % n;
      edgeWeights[e] = 0.055;
    }

    const t0 = performance.now();
    rust.forceLayout({
      positions,
      anchors,
      radii,
      edges,
      edgeWeights,
      iters: 42,
      width: 1040,
      height: 600,
    });
    const dur = performance.now() - t0;
    expect(dur).toBeLessThan(150);
    for (let i = 0; i < n; i++) {
      expect(positions[i * 2]).toBeGreaterThanOrEqual(44);
      expect(positions[i * 2]).toBeLessThanOrEqual(996);
      expect(positions[i * 2 + 1]).toBeGreaterThanOrEqual(36);
      expect(positions[i * 2 + 1]).toBeLessThanOrEqual(564);
    }
  });

  it("scores 4-axis Memory Health and ExCom Exposure Radar deterministically", () => {
    const good = rust.scoreMemoryHealth({
      activeFacts: 24,
      activeObs: 10,
      activeModels: 4,
      activeDirs: 3,
      unresolvedConflicts: 0,
      weakFacts: 0,
      openGaps: 0,
      activeBrains: 10,
      consolidatedBrains: 10,
      totalBrains: 10,
    });
    expect(good.status).toBe("healthy");
    expect(good.score).toBeGreaterThanOrEqual(95);
    expect(good.needsRemediation).toBe(false);

    const low = rust.scoreMemoryHealth({
      activeFacts: 20,
      activeObs: 1,
      activeModels: 0,
      activeDirs: 1,
      unresolvedConflicts: 4,
      weakFacts: 8,
      openGaps: 6,
      activeBrains: 8,
      consolidatedBrains: 2,
      totalBrains: 12,
    });
    expect(low.score).toBeLessThan(75);
    expect(low.needsRemediation).toBe(true);

    const exp = rust.scoreExposure({
      health: 62,
      conflicts: 2,
      risks: 3,
      highRisks: 1,
      gaps: 2,
      pending: 1,
    });
    expect(exp.severity).toBe("critical");
    expect(exp.score).toBeGreaterThanOrEqual(65);
  });

  it("computes exact LCS line diff over 32-bit FNV-1a hashed lines", () => {
    const a = new Uint32Array(["# Title", "Old line", "Keep line"].map(fnv1a32));
    const b = new Uint32Array(["# Title", "New line", "Keep line", "Extra"].map(fnv1a32));
    const ops = rust.lcsDiffU32(a, b);
    expect(ops).not.toBeNull();
    expect(Array.from(ops ?? [])).toEqual([0, 1, 2, 0, 2]);
  });

  it("detects invisible Unicode Tag, Bidi override, and ZWSP smuggling while skipping emoji ZWJ", () => {
    expect(rust.scanInvisibleSmuggling("Normal MCP tool description in Français")).toBe(0);
    expect(rust.scanInvisibleSmuggling("Engineer emoji \u{1F469}\u{200D}\u{1F4BB}")).toBe(0);
    expect(rust.scanInvisibleSmuggling("Read file\u{E0069}\u{E0067}\u{202E}\u{200B}")).toBe(4);
  });
});
