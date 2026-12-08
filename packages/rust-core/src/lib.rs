//! Zero-dependency Rust WebAssembly compute core for Secondary Enterprise Brain.
//!
//! Runs natively inside Cloudflare Workers (precompiled `WebAssembly.Module`) and Node/tests.
//! Accelerates CPU-intensive graph physics, Unicode pg_trgm similarity, dense vector cosine
//! scoring, 4-axis memory health evaluation, exposure radar scoring, and line-level LCS diffing.

use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};
use std::slice;

/// Engine ABI version (1.0.0 = 100). Exposed in Server-Timing and /v1/health telemetry.
#[no_mangle]
pub extern "C" fn rust_engine_version() -> u32 {
    100
}

// ---- Aligned linear-memory scratch allocation helpers ----

#[no_mangle]
pub extern "C" fn alloc_bytes(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    match Layout::from_size_align(len, 1) {
        Ok(layout) => unsafe { std_alloc(layout) },
        Err(_) => std::ptr::null_mut(),
    }
}

#[no_mangle]
pub extern "C" fn dealloc_bytes(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(len, 1) {
        unsafe { std_dealloc(ptr, layout) };
    }
}

#[no_mangle]
pub extern "C" fn alloc_f32(count: usize) -> *mut f32 {
    if count == 0 {
        return std::ptr::null_mut();
    }
    match Layout::array::<f32>(count) {
        Ok(layout) => unsafe { std_alloc(layout) as *mut f32 },
        Err(_) => std::ptr::null_mut(),
    }
}

#[no_mangle]
pub extern "C" fn dealloc_f32(ptr: *mut f32, count: usize) {
    if ptr.is_null() || count == 0 {
        return;
    }
    if let Ok(layout) = Layout::array::<f32>(count) {
        unsafe { std_dealloc(ptr as *mut u8, layout) };
    }
}

#[no_mangle]
pub extern "C" fn alloc_u32(count: usize) -> *mut u32 {
    if count == 0 {
        return std::ptr::null_mut();
    }
    match Layout::array::<u32>(count) {
        Ok(layout) => unsafe { std_alloc(layout) as *mut u32 },
        Err(_) => std::ptr::null_mut(),
    }
}

#[no_mangle]
pub extern "C" fn dealloc_u32(ptr: *mut u32, count: usize) {
    if ptr.is_null() || count == 0 {
        return;
    }
    if let Ok(layout) = Layout::array::<u32>(count) {
        unsafe { std_dealloc(ptr as *mut u8, layout) };
    }
}

// ---- 1. Exact pg_trgm-compatible Unicode Trigram Similarity (collision-free 63-bit packed u64) ----

#[inline]
fn pack_trigram(a: char, b: char, c: char) -> u64 {
    ((a as u64) << 42) | ((b as u64) << 21) | (c as u64)
}

fn collect_sorted_trigrams(text: &str) -> Vec<u64> {
    let mut trigrams: Vec<u64> = Vec::with_capacity(text.len().saturating_add(8));
    let mut word: Vec<char> = Vec::with_capacity(32);

    let flush_word = |w: &mut Vec<char>, out: &mut Vec<u64>| {
        if w.is_empty() {
            return;
        }
        // pg_trgm pads each word as "  <word> "
        let len = w.len();
        let mut prev2 = ' ';
        let mut prev1 = ' ';
        for i in 0..len {
            let cur = w[i];
            out.push(pack_trigram(prev2, prev1, cur));
            prev2 = prev1;
            prev1 = cur;
        }
        out.push(pack_trigram(prev2, prev1, ' '));
        w.clear();
    };

    for ch in text.chars() {
        if ch.is_alphanumeric() {
            for lc in ch.to_lowercase() {
                word.push(lc);
            }
        } else {
            flush_word(&mut word, &mut trigrams);
        }
    }
    flush_word(&mut word, &mut trigrams);

    trigrams.sort_unstable();
    trigrams.dedup();
    trigrams
}

pub fn trigram_similarity_str(a: &str, b: &str) -> f64 {
    let ta = collect_sorted_trigrams(a);
    let tb = collect_sorted_trigrams(b);
    if ta.is_empty() || tb.is_empty() {
        return 0.0;
    }
    // Two-pointer sorted intersection in O(|A| + |B|) with zero HashSet overhead
    let mut i = 0usize;
    let mut j = 0usize;
    let mut inter = 0usize;
    while i < ta.len() && j < tb.len() {
        let va = ta[i];
        let vb = tb[j];
        if va == vb {
            inter += 1;
            i += 1;
            j += 1;
        } else if va < vb {
            i += 1;
        } else {
            j += 1;
        }
    }
    let union = ta.len() + tb.len() - inter;
    if union == 0 {
        0.0
    } else {
        (inter as f64) / (union as f64)
    }
}

#[no_mangle]
pub extern "C" fn trigram_similarity(
    a_ptr: *const u8,
    a_len: usize,
    b_ptr: *const u8,
    b_len: usize,
) -> f64 {
    if a_ptr.is_null() || b_ptr.is_null() || a_len == 0 || b_len == 0 {
        return 0.0;
    }
    let a_bytes = unsafe { slice::from_raw_parts(a_ptr, a_len) };
    let b_bytes = unsafe { slice::from_raw_parts(b_ptr, b_len) };
    let a = String::from_utf8_lossy(a_bytes);
    let b = String::from_utf8_lossy(b_bytes);
    trigram_similarity_str(&a, &b)
}

// ---- 2. Dense f32 Vector Cosine Similarity (auto-vectorizable inner loop) ----

#[no_mangle]
pub extern "C" fn cosine_f32(a_ptr: *const f32, b_ptr: *const f32, dim: usize) -> f64 {
    if a_ptr.is_null() || b_ptr.is_null() || dim == 0 {
        return 0.0;
    }
    let a = unsafe { slice::from_raw_parts(a_ptr, dim) };
    let b = unsafe { slice::from_raw_parts(b_ptr, dim) };
    let mut dot = 0.0_f64;
    let mut na = 0.0_f64;
    let mut nb = 0.0_f64;
    for i in 0..dim {
        let av = a[i] as f64;
        let bv = b[i] as f64;
        dot += av * bv;
        na += av * av;
        nb += bv * bv;
    }
    let denom = na.sqrt() * nb.sqrt();
    if denom <= 1e-12 {
        0.0
    } else {
        dot / denom
    }
}

// ---- 3. Knowledge Graph Damped Spring-Repulsion Force Layout Solver ----

/// Runs the full O(N^2) force-directed graph physics solver directly in contiguous f32 memory.
/// - `pos_ptr`: `[x0, y0, x1, y1, ...]` length `2 * n` (mutated in place)
/// - `anchor_ptr`: `[ax0, ay0, ax1, ay1, ...]` length `2 * n` (cluster gravity anchors)
/// - `radius_ptr`: `[r0, r1, ...]` length `n`
/// - `edges_ptr`: `[from0, to0, from1, to1, ...]` length `2 * edge_count`
/// - `edge_w_ptr`: `[strength0, strength1, ...]` length `edge_count`
#[no_mangle]
pub extern "C" fn force_layout(
    n: usize,
    pos_ptr: *mut f32,
    anchor_ptr: *const f32,
    radius_ptr: *const f32,
    edge_count: usize,
    edges_ptr: *const u32,
    edge_w_ptr: *const f32,
    iters: u32,
    width: f32,
    height: f32,
) {
    if n == 0 || pos_ptr.is_null() || anchor_ptr.is_null() || radius_ptr.is_null() {
        return;
    }
    let pos = unsafe { slice::from_raw_parts_mut(pos_ptr, n * 2) };
    let anchor = unsafe { slice::from_raw_parts(anchor_ptr, n * 2) };
    let radius = unsafe { slice::from_raw_parts(radius_ptr, n) };
    let edges = if edge_count > 0 && !edges_ptr.is_null() {
        unsafe { slice::from_raw_parts(edges_ptr, edge_count * 2) }
    } else {
        &[]
    };
    let edge_w = if edge_count > 0 && !edge_w_ptr.is_null() {
        unsafe { slice::from_raw_parts(edge_w_ptr, edge_count) }
    } else {
        &[]
    };

    let mut vx = vec![0.0_f32; n];
    let mut vy = vec![0.0_f32; n];
    let cx = width * 0.5;
    let cy = height * 0.5;
    let min_x = 44.0_f32;
    let max_x = (width - 44.0).max(min_x);
    let min_y = 36.0_f32;
    let max_y = (height - 36.0).max(min_y);

    let total_iters = iters.max(1);
    let denom_iters = (total_iters + 6) as f32;

    for it in 0..total_iters {
        let cool = 1.0 - (it as f32) / denom_iters;

        // Pairwise short-range repulsion
        for i in 0..n {
            let ix = pos[i * 2];
            let iy = pos[i * 2 + 1];
            let ir = radius[i];
            for j in (i + 1)..n {
                let dx = pos[j * 2] - ix;
                let dy = pos[j * 2 + 1] - iy;
                let d2 = dx * dx + dy * dy + 1.0;
                if d2 > 22_000.0 {
                    continue;
                }
                let d = d2.sqrt();
                let span = ir + radius[j] + 36.0;
                let rep = (span * span / d2) * 0.65 * cool;
                let inv_d = 1.0 / d;
                let fx = dx * inv_d * rep;
                let fy = dy * inv_d * rep;
                vx[i] -= fx;
                vy[i] -= fy;
                vx[j] += fx;
                vy[j] += fy;
            }
        }

        // Spring attraction along typed edges
        for e in 0..edge_count {
            let ia = edges[e * 2] as usize;
            let ib = edges[e * 2 + 1] as usize;
            if ia >= n || ib >= n || ia == ib {
                continue;
            }
            let dx = pos[ib * 2] - pos[ia * 2];
            let dy = pos[ib * 2 + 1] - pos[ia * 2 + 1];
            let d = (dx * dx + dy * dy).sqrt().max(1.0);
            let force = (d - 82.0) * edge_w[e] * cool;
            let inv_d = 1.0 / d;
            let fx = dx * inv_d * force;
            let fy = dy * inv_d * force;
            vx[ia] += fx;
            vy[ia] += fy;
            vx[ib] -= fx;
            vy[ib] -= fy;
        }

        // Cluster gravity + gentle center bias + damped integration
        for i in 0..n {
            let px = pos[i * 2];
            let py = pos[i * 2 + 1];
            let nvx = (vx[i] + (anchor[i * 2] - px) * 0.035 + (cx - px) * 0.008) * 0.72;
            let nvy = (vy[i] + (anchor[i * 2 + 1] - py) * 0.035 + (cy - py) * 0.008) * 0.72;
            vx[i] = nvx;
            vy[i] = nvy;
            pos[i * 2] = (px + nvx.clamp(-24.0, 24.0)).clamp(min_x, max_x);
            pos[i * 2 + 1] = (py + nvy.clamp(-24.0, 24.0)).clamp(min_y, max_y);
        }
    }
}

// ---- 4. Deterministic 4-Axis Memory Health Scorer ----

/// Packs `[score, status, consistency, consolidation, corroboration, coverage, needs_remediation]`
/// into 7 bytes of a single u64 register:
/// - byte 0: score (0..=100)
/// - byte 1: status (0 = critical, 1 = degraded, 2 = healthy)
/// - byte 2: consistency (0..=100)
/// - byte 3: consolidation (0..=100)
/// - byte 4: corroboration (0..=100)
/// - byte 5: coverage (0..=100)
/// - byte 6: needs_remediation (0 or 1)
#[no_mangle]
pub extern "C" fn score_memory_health(
    active_facts: u32,
    active_obs: u32,
    active_models: u32,
    active_dirs: u32,
    unresolved_conflicts: u32,
    weak_facts: u32,
    open_gaps: u32,
    active_brains: u32,
    consolidated_brains: u32,
    total_brains: u32,
) -> u64 {
    let consistency: u32 = if unresolved_conflicts == 0 {
        100
    } else {
        100_u32.saturating_sub(unresolved_conflicts.saturating_mul(11).min(82))
    };

    let consolidation: u32 = if active_brains == 0 {
        35
    } else {
        let ratio = (consolidated_brains as f64) / (active_brains as f64);
        let model_bonus = if active_models > 0 { 12.0 } else { 0.0 };
        let obs_bonus = if active_obs > 0 { 8.0 } else { 0.0 };
        (ratio * 80.0 + model_bonus + obs_bonus).round().clamp(0.0, 100.0) as u32
    };

    let corroboration: u32 = if active_facts == 0 {
        45
    } else {
        let ratio = (weak_facts as f64) / (active_facts as f64);
        (100.0 - ratio * 115.0).round().clamp(20.0, 100.0) as u32
    };

    let coverage: u32 = if total_brains == 0 {
        50
    } else {
        let active_ratio = (active_brains as f64) / (total_brains as f64);
        let dir_bonus = if active_dirs > 0 { 16.0 } else { 0.0 };
        let gap_penalty = ((open_gaps as f64) * 2.5).min(30.0);
        (active_ratio * 84.0 + dir_bonus - gap_penalty)
            .round()
            .clamp(15.0, 100.0) as u32
    };

    let score = (consistency as f64 * 0.35
        + consolidation as f64 * 0.25
        + corroboration as f64 * 0.20
        + coverage as f64 * 0.20)
        .round()
        .clamp(0.0, 100.0) as u32;

    let status: u32 = if score >= 75 && unresolved_conflicts == 0 {
        2 // healthy
    } else if score >= 50 {
        1 // degraded
    } else {
        0 // critical
    };

    let needs_remediation: u32 =
        if score < 75 || unresolved_conflicts > 0 || (active_brains > consolidated_brains) {
            1
        } else {
            0
        };

    (score as u64)
        | ((status as u64) << 8)
        | ((consistency as u64) << 16)
        | ((consolidation as u64) << 24)
        | ((corroboration as u64) << 32)
        | ((coverage as u64) << 40)
        | ((needs_remediation as u64) << 48)
}

// ---- 5. ExCom Exposure Radar Scorer ----

/// Returns `(exposure_score << 2) | severity` where severity: 0 = healthy, 1 = watch, 2 = elevated, 3 = critical.
#[no_mangle]
pub extern "C" fn score_exposure(
    health: u32,
    conflicts: u32,
    risks: u32,
    high_risks: u32,
    gaps: u32,
    pending: u32,
) -> u32 {
    let health_pen = 100_u32.saturating_sub(health.min(100)) * 45 / 100;
    let raw = health_pen
        + conflicts.saturating_mul(22)
        + high_risks.saturating_mul(14)
        + risks.saturating_sub(high_risks).saturating_mul(6)
        + gaps.saturating_mul(5).min(20)
        + pending.saturating_mul(4).min(16);
    let score = raw.min(100);
    let sev = if score >= 65 || conflicts >= 2 {
        3
    } else if score >= 40 || conflicts >= 1 || high_risks >= 1 {
        2
    } else if score >= 20 {
        1
    } else {
        0
    };
    (score << 2) | sev
}

// ---- 6. Fast Line-Level LCS Diff over 32-bit Line Hashes ----

/// Computes exact LCS diff operations over hashed lines:
/// Writes opcodes into `out_ops_ptr`: `0 = same`, `1 = del (from A)`, `2 = add (from B)`.
/// Returns number of opcodes written (or 0 if capacity exceeded / inputs too large).
#[no_mangle]
pub extern "C" fn lcs_diff_u32(
    a_ptr: *const u32,
    a_len: usize,
    b_ptr: *const u32,
    b_len: usize,
    out_ops_ptr: *mut u8,
    out_cap: usize,
) -> u32 {
    if out_ops_ptr.is_null() || a_len + b_len > out_cap || a_len * b_len > 250_000 {
        return 0;
    }
    let a = if a_len > 0 && !a_ptr.is_null() {
        unsafe { slice::from_raw_parts(a_ptr, a_len) }
    } else {
        &[]
    };
    let b = if b_len > 0 && !b_ptr.is_null() {
        unsafe { slice::from_raw_parts(b_ptr, b_len) }
    } else {
        &[]
    };
    let out = unsafe { slice::from_raw_parts_mut(out_ops_ptr, out_cap) };

    let cols = b_len + 1;
    let mut dp = vec![0_u16; (a_len + 1) * cols];
    for i in (0..a_len).rev() {
        let row = i * cols;
        let next_row = (i + 1) * cols;
        for j in (0..b_len).rev() {
            dp[row + j] = if a[i] == b[j] {
                dp[next_row + j + 1] + 1
            } else {
                dp[next_row + j].max(dp[row + j + 1])
            };
        }
    }

    let mut i = 0usize;
    let mut j = 0usize;
    let mut k = 0usize;
    while i < a_len && j < b_len {
        if a[i] == b[j] {
            out[k] = 0; // same
            k += 1;
            i += 1;
            j += 1;
        } else if dp[(i + 1) * cols + j] >= dp[i * cols + j + 1] {
            out[k] = 1; // del
            k += 1;
            i += 1;
        } else {
            out[k] = 2; // add
            k += 1;
            j += 1;
        }
    }
    while i < a_len {
        out[k] = 1;
        k += 1;
        i += 1;
    }
    while j < b_len {
        out[k] = 2;
        k += 1;
        j += 1;
    }
    k as u32
}

// ---- 7. Beacon Invisible-Character & Bidi Smuggling Scanner (OWASP LLM01) ----

/// Counts invisible / bidirectional smuggling Unicode scalar values used to hide prompt
/// injections past human review (matches Agent Beacon `invisible-character-prompt-injection`):
/// - Unicode Tag characters: U+E0000..=U+E007F
/// - Bidi overrides & isolates: U+202A..=U+202E, U+2066..=U+2069
/// - Zero-width smuggling: U+200B (ZWSP), U+2060 (WORD JOINER), U+FEFF (BOM)
/// Intentionally excludes ZWJ (U+200D) and ZWNJ (U+200C) used in valid emoji and scripts.
pub fn scan_invisible_smuggling_str(text: &str) -> u32 {
    let mut hits = 0_u32;
    for ch in text.chars() {
        let cp = ch as u32;
        if (0xE0000..=0xE007F).contains(&cp)
            || (0x202A..=0x202E).contains(&cp)
            || (0x2066..=0x2069).contains(&cp)
            || cp == 0x200B
            || cp == 0x2060
            || cp == 0xFEFF
        {
            hits = hits.saturating_add(1);
        }
    }
    hits
}

#[no_mangle]
pub extern "C" fn scan_invisible_smuggling(ptr: *const u8, len: usize) -> u32 {
    if ptr.is_null() || len == 0 {
        return 0;
    }
    let bytes = unsafe { slice::from_raw_parts(ptr, len) };
    let text = String::from_utf8_lossy(bytes);
    scan_invisible_smuggling_str(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trigram_matches_pg_trgm() {
        assert!((trigram_similarity_str("Frankfurt", "Frankfurt") - 1.0).abs() < 1e-9);
        // Exact pg_trgm: 9 shared trigrams out of 18 union = 0.5
        assert!((trigram_similarity_str("Acme Corp", "Acme Corporation") - 0.5).abs() < 1e-9);
        assert!(trigram_similarity_str("hello world", "completely different") < 0.15);
        // Unicode French accents preserved accurately
        assert!((trigram_similarity_str("Équipe", "équipe") - 1.0).abs() < 1e-9);
    }

    #[test]
    fn memory_health_scoring_bounds() {
        let healthy = score_memory_health(20, 8, 4, 3, 0, 0, 0, 10, 10, 10);
        let score = (healthy & 0xff) as u32;
        let status = ((healthy >> 8) & 0xff) as u32;
        let needs = ((healthy >> 48) & 0xff) as u32;
        assert!(score >= 95);
        assert_eq!(status, 2);
        assert_eq!(needs, 0);

        let degraded = score_memory_health(20, 1, 0, 1, 4, 8, 6, 8, 2, 12);
        let d_score = (degraded & 0xff) as u32;
        let d_needs = ((degraded >> 48) & 0xff) as u32;
        assert!(d_score < 75);
        assert_eq!(d_needs, 1);
    }

    #[test]
    fn force_layout_separates_overlapping_nodes() {
        let mut pos = vec![500.0_f32, 300.0, 501.0, 300.0];
        let anchor = vec![500.0_f32, 300.0, 501.0, 300.0];
        let rad = vec![12.0_f32, 12.0];
        force_layout(
            2,
            pos.as_mut_ptr(),
            anchor.as_ptr(),
            rad.as_ptr(),
            0,
            std::ptr::null(),
            std::ptr::null(),
            20,
            1040.0,
            600.0,
        );
        let dx = pos[2] - pos[0];
        let dy = pos[3] - pos[1];
        let dist = (dx * dx + dy * dy).sqrt();
        assert!(dist > 20.0, "expected repulsion > 20px, got {dist}");
    }

    #[test]
    fn lcs_diff_detects_edits() {
        let a = [10_u32, 20, 30];
        let b = [10_u32, 99, 30, 40];
        let mut ops = [0_u8; 16];
        let n = lcs_diff_u32(
            a.as_ptr(),
            a.len(),
            b.as_ptr(),
            b.len(),
            ops.as_mut_ptr(),
            ops.len(),
        ) as usize;
        assert_eq!(&ops[..n], &[0, 1, 2, 0, 2]);
    }

    #[test]
    fn invisible_smuggling_detects_tags_bidi_zwsp_and_ignores_zwj() {
        assert_eq!(scan_invisible_smuggling_str("normal ASCII and Français"), 0);
        // Valid family emoji using U+200D ZWJ must not trigger false positives
        assert_eq!(scan_invisible_smuggling_str("team \u{1F469}\u{200D}\u{1F4BB}"), 0);
        // Unicode Tag characters (U+E0069), Bidi RLO (U+202E), and ZWSP (U+200B)
        let smuggled = "safe\u{E0069}\u{E0067}\u{202E}\u{200B}text";
        assert_eq!(scan_invisible_smuggling_str(smuggled), 4);
    }
}
