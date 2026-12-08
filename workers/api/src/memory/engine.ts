// Pure Enterprise Memory Engine algorithms combining:
// 1. Hindsight (github.com/hindsightai/hindsight, MIT):
//    - 4 biomimetic memory types (world, experience, observation, mental_model) + directives
//    - TEMPR 4-way retrieval fusion (RRF k=60 + Interleave Fusion for consolidation dedup)
//    - Rank-space strategy boosts: 1/(k + rank/divisor) + flat stage-2 temporal bump
//    - pg_trgm-exact trigram similarity + number-preserving entity token compatibility
//    - Causal link extraction (caused_by, causes, enables, prevents)
//    - Deterministic Memory Defense secret & PII scanner (with Luhn card check)
// 2. Graphiti / Zep bi-temporal interval overlap & point-in-time (`asOf`) filtering
// 3. Letta / MemGPT tiered token-budget packing (directives -> mental_models -> observations -> facts)
// 4. ACT-R / Ebbinghaus epistemic reinforcement & recency decay

import { rustTrigramSimilarity } from "../lib/rust.ts";

export const MEMORY_TYPES = [
  "world",
  "experience",
  "observation",
  "mental_model",
  "directive",
] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

export const LINK_TYPES = [
  "entity",
  "semantic",
  "causal",
  "temporal",
  "supports",
  "supersedes",
] as const;
export type MemoryLinkType = (typeof LINK_TYPES)[number];

export const CAUSAL_RELATIONS = ["caused_by", "causes", "enables", "prevents"] as const;
export type CausalRelation = (typeof CAUSAL_RELATIONS)[number];

export type BoostLevel = "low" | "medium" | "high";
export type RetrievalArm = "semantic" | "bm25" | "graph" | "temporal" | "external";

export interface Disposition {
  /** 1 (trusting) to 5 (skeptical). Default 3. */
  skepticism: number;
  /** 1 (flexible) to 5 (strictly literal). Default 4 (enterprise accuracy). */
  literalism: number;
  /** 1 (detached) to 5 (high empathy). Default 3. */
  empathy: number;
}

export const DEFAULT_DISPOSITION: Disposition = {
  skepticism: 3,
  literalism: 4,
  empathy: 3,
};

export function normalizeDisposition(input: Partial<Disposition> | undefined | null): Disposition {
  const clamp = (v: unknown, fallback: number): number => {
    const n = typeof v === "number" ? Math.round(v) : Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(5, Math.max(1, n));
  };
  return {
    skepticism: clamp(input?.skepticism, DEFAULT_DISPOSITION.skepticism),
    literalism: clamp(input?.literalism, DEFAULT_DISPOSITION.literalism),
    empathy: clamp(input?.empathy, DEFAULT_DISPOSITION.empathy),
  };
}

// ---- 1. Memory Defense (deterministic secret & credential scanner + Luhn) ----

export interface DefenseHit {
  type: string;
  preview: string;
}

export interface DefenseResult {
  clean: boolean;
  matchedTypes: string[];
  hits: DefenseHit[];
  redactedText: string;
}

function luhnCheck(digits: string): boolean {
  const clean = digits.replace(/\D/g, "");
  if (clean.length < 13 || clean.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = clean.length - 1; i >= 0; i--) {
    let d = Number(clean[i]);
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

const DEFENSE_PATTERNS: readonly { type: string; re: RegExp; validate?: (m: string) => boolean }[] =
  [
    {
      type: "private_key",
      re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]{16,4000}?-----END [A-Z ]*PRIVATE KEY-----/g,
    },
    { type: "secondary_pat", re: /\bsec_pat_[a-z0-9_]{3,64}\.[a-f0-9]{48}\b/g },
    { type: "github_token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g },
    { type: "github_pat", re: /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g },
    { type: "openai_key", re: /\bsk-(?:proj-|ant-api\d+-)?[A-Za-z0-9_-]{24,}\b/g },
    { type: "aws_access_key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
    { type: "stripe_key", re: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{20,}\b/g },
    { type: "slack_token", re: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g },
    { type: "google_api_key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
    { type: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
    {
      type: "db_connection_secret",
      re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/]+:[^@\s/]{4,}@[^\s]+/gi,
    },
    { type: "bearer_header", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{24,}\b/g },
    { type: "ssn", re: /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g },
    {
      type: "credit_card",
      re: /\b(?:\d[ -]*?){13,19}\b/g,
      validate: (m) => luhnCheck(m),
    },
  ];

/**
 * Deterministic Memory Defense (Hindsight-inspired): scans content for credentials, keys,
 * tokens, and Luhn-validated payment cards before persistence. Zero LLM cost.
 */
export function screenMemoryDefense(text: string): DefenseResult {
  const hits: DefenseHit[] = [];
  const types = new Set<string>();
  let redacted = text;

  for (const pat of DEFENSE_PATTERNS) {
    pat.re.lastIndex = 0;
    redacted = redacted.replace(pat.re, (match) => {
      if (pat.validate && !pat.validate(match)) return match;
      types.add(pat.type);
      const preview = match.length <= 8 ? "***" : `${match.slice(0, 4)}...${match.slice(-2)}`;
      if (hits.length < 20) hits.push({ type: pat.type, preview });
      return `[REDACTED:${pat.type}]`;
    });
  }

  return {
    clean: types.size === 0,
    matchedTypes: [...types],
    hits,
    redactedText: redacted,
  };
}

// ---- 2. pg_trgm-exact Trigram Similarity & Entity Resolution ----

const TRGM_WORD = /[\p{L}\p{N}]+/gu;
const DIGIT_RUN = /\d+(?:\.\d+)*/g;

/** PostgreSQL pg_trgm-compatible trigram set (ported from Hindsight trigram.py). */
export function trigramSet(text: string): Set<string> {
  const out = new Set<string>();
  const words = text.toLowerCase().match(TRGM_WORD) ?? [];
  for (const word of words) {
    const padded = `  ${word} `;
    for (let i = 0; i <= padded.length - 3; i++) {
      out.add(padded.slice(i, i + 3));
    }
  }
  return out;
}

export function trigramSetSimilarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const g of small) if (big.has(g)) inter++;
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

export function trigramSimilarity(a: string, b: string): number {
  const fast = rustTrigramSimilarity(a, b);
  if (fast !== null) return fast;
  return trigramSetSimilarity(trigramSet(a), trigramSet(b));
}

function numbersIn(name: string): Set<string> {
  const nums = new Set<string>();
  for (const run of name.match(DIGIT_RUN) ?? []) {
    const parts = run.split(".");
    parts[0] = (parts[0] ?? "").replace(/^0+/, "") || "0";
    if (parts.length === 2 && !(parts[1] ?? "").replace(/0/g, "")) parts.pop();
    nums.add(parts.join("."));
  }
  return nums;
}

function lcsRatio(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  // Compact DP for short entity tokens (<= 40 chars)
  const x = a.slice(0, 40);
  const y = b.slice(0, 40);
  const prev = new Uint16Array(y.length + 1);
  const curr = new Uint16Array(y.length + 1);
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) {
      curr[j] =
        x[i - 1] === y[j - 1] ? (prev[j - 1] ?? 0) + 1 : Math.max(prev[j] ?? 0, curr[j - 1] ?? 0);
    }
    prev.set(curr);
    curr.fill(0);
  }
  return (2 * (prev[y.length] ?? 0)) / (x.length + y.length);
}

function tokensMatch(a: string, b: string): boolean {
  return a === b || a.startsWith(b) || b.startsWith(a) || lcsRatio(a, b) >= 0.6;
}

/**
 * Hindsight entity_resolver.py token-compatibility guard:
 * - Rejects conflicting numbers ("Room 101" vs "Room 102", "UA123" vs "UA124")
 * - Admits subset refinements ("Q3 earnings" vs "Q3 2026 earnings", "Python" vs "Python 3")
 * - Rejects multi-word lookalikes with incompatible tokens ("John Smith" vs "Jane Smith")
 */
export function tokensCompatible(a: string, b: string): boolean {
  const na = numbersIn(a);
  const nb = numbersIn(b);
  let aOnly = false;
  let bOnly = false;
  for (const x of na) if (!nb.has(x)) aOnly = true;
  for (const x of nb) if (!na.has(x)) bOnly = true;
  if (aOnly && bOnly) return false;

  const ta = a.toLowerCase().match(TRGM_WORD) ?? [];
  const tb = b.toLowerCase().match(TRGM_WORD) ?? [];
  if (ta.length < 2 && tb.length < 2) return true;
  const [short, rest] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  return short.every((word) => rest.some((other) => tokensMatch(word, other)));
}

export interface ExtractedEntity {
  name: string;
  type: "org" | "project" | "role" | "system" | "concept";
}

const ENTITY_STOP = new Set([
  "the",
  "this",
  "that",
  "these",
  "those",
  "there",
  "when",
  "where",
  "which",
  "while",
  "with",
  "from",
  "into",
  "after",
  "before",
  "because",
  "however",
  "decision",
  "risk",
  "commitment",
  "status",
  "owner",
  "severity",
  "summary",
  "note",
  "update",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
]);

/** Deterministic entity extractor for edge Workers (zero external NLP dependency). */
export function extractEntities(
  text: string,
  supplied: { name: string; type?: string }[] = [],
): ExtractedEntity[] {
  const out = new Map<string, ExtractedEntity>();
  const add = (rawName: string, type: ExtractedEntity["type"]) => {
    const clean = rawName.trim().replace(/\s+/g, " ");
    if (clean.length < 2 || clean.length > 64) return;
    const key = clean.toLowerCase();
    if (ENTITY_STOP.has(key)) return;
    if (!out.has(key)) out.set(key, { name: clean, type });
  };

  for (const s of supplied) {
    const t =
      s.type === "org" || s.type === "project" || s.type === "role" || s.type === "system"
        ? s.type
        : "concept";
    add(s.name, t);
  }

  // 1. Wikilinks [[slug]]
  for (const m of text.matchAll(/\[\[([^\]]{2,60})\]\]/g)) {
    add((m[1] ?? "").replace(/[-_]+/g, " "), "concept");
  }

  // 2. Explicit structured prefixes ("Acme Corp", "Project Phoenix", "Team Atlas", "API Gateway")
  for (const m of text.matchAll(
    /\b(?:Project|Account|Client|Team|Service|System|Platform)\s+([A-Z][\p{L}\p{N}-]{1,24}(?:\s+[A-Z][\p{L}\p{N}-]{1,24})?)/gu,
  )) {
    const full = m[0] ?? "";
    const kind: ExtractedEntity["type"] = /^(?:Account|Client|Team)/i.test(full)
      ? "org"
      : /^(?:Service|System|Platform)/i.test(full)
        ? "system"
        : "project";
    add(full, kind);
  }

  // 3. Multi-word Proper Nouns & Acronyms ("Salesforce", "Cloudflare Workers", "SOC 2", "ISO 27001")
  for (const m of text.matchAll(
    /\b([A-Z][a-zA-Z0-9]{1,20}(?:\s+(?:[A-Z][a-zA-Z0-9]{1,20}|\d{2,5})){0,2})\b/g,
  )) {
    const phrase = (m[1] ?? "").trim();
    if (!phrase || phrase.length < 3) continue;
    const words = phrase.split(/\s+/);
    // Keep multi-word proper nouns, all-caps acronyms (e.g. CRM, NDA, GDPR, SLA, ERP), or mid-sentence capitalized terms
    const startIdx = m.index ?? 0;
    const atSentenceStart =
      startIdx === 0 || /[.!?\n]\s*$/.test(text.slice(Math.max(0, startIdx - 3), startIdx));
    const isAcronym = /^[A-Z][A-Z0-9]{1,7}$/.test(phrase);
    if (words.length >= 2 || isAcronym || !atSentenceStart) {
      const type: ExtractedEntity["type"] = /\b(Inc|Corp|Ltd|SAS|GmbH|Bank|Group|Labs)\b/.test(
        phrase,
      )
        ? "org"
        : /\b(Lead|Head|Director|Admin|Owner|Steward|Engineer|Manager|Architect|CEO|CTO|CFO)\b/.test(
              phrase,
            )
          ? "role"
          : isAcronym
            ? "system"
            : "concept";
      add(phrase, type);
    }
  }

  return [...out.values()].slice(0, 16);
}

// ---- 3. Lightweight Edge Semantic Vectors (Normalized Word + Char-3gram TF) ----

const VEC_STOP = new Set(
  "a an and are as at be by for from has have how i in is it its of on or our that the their this to was we were what when where which who why will with you your".split(
    " ",
  ),
);

export type SparseVector = Record<string, number>;

/**
 * Builds a compact L2-normalized sparse semantic vector combining word tokens (weight 1.0)
 * and character 3-grams (weight 0.45). Handles multilingual text, typos, and morphology
 * natively in <1ms inside Cloudflare Durable Objects with zero external network calls.
 */
export function buildSparseVector(text: string, maxFeatures = 96): SparseVector {
  const counts = new Map<string, number>();
  const words = (text.normalize("NFKC").toLowerCase().match(TRGM_WORD) ?? []).filter(
    (w) => w.length >= 2 && w.length <= 40 && !VEC_STOP.has(w),
  );
  for (const w of words) {
    const tokKey = `w:${w}`;
    counts.set(tokKey, (counts.get(tokKey) ?? 0) + 1.0);
    if (w.length >= 4) {
      const padded = ` ${w} `;
      for (let i = 0; i <= padded.length - 3; i++) {
        const gKey = `g:${padded.slice(i, i + 3)}`;
        counts.set(gKey, (counts.get(gKey) ?? 0) + 0.45);
      }
    }
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, maxFeatures);
  let normSq = 0;
  for (const [, v] of top) normSq += v * v;
  const norm = Math.sqrt(normSq) || 1;
  const vec: SparseVector = {};
  for (const [k, v] of top) {
    vec[k] = Math.round((v / norm) * 10_000) / 10_000;
  }
  return vec;
}

export function cosineSimilarity(a: SparseVector, b: SparseVector): number {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (!keysA.length || !keysB.length) return 0;
  const [small, big] = keysA.length <= keysB.length ? [a, b] : [b, a];
  let dot = 0;
  for (const [k, v] of Object.entries(small)) {
    const bv = big[k];
    if (bv !== undefined) dot += v * bv;
  }
  return Math.max(0, Math.min(1, dot));
}

// ---- 4. Natural-Language Temporal Window Extraction & Proximity Scoring ----

export interface TemporalWindow {
  start: string;
  end: string;
  label: string;
}

const MONTHS: Record<string, number> = {
  jan: 0,
  january: 0,
  janvier: 0,
  feb: 1,
  february: 1,
  fevrier: 1,
  février: 1,
  mar: 2,
  march: 2,
  mars: 2,
  apr: 3,
  april: 3,
  avril: 3,
  may: 4,
  mai: 4,
  jun: 5,
  june: 5,
  juin: 5,
  jul: 6,
  july: 6,
  juillet: 6,
  aug: 7,
  august: 7,
  aout: 7,
  août: 7,
  sep: 8,
  sept: 8,
  september: 8,
  septembre: 8,
  oct: 9,
  october: 9,
  octobre: 9,
  nov: 10,
  november: 10,
  novembre: 10,
  dec: 11,
  december: 11,
  decembre: 11,
  décembre: 11,
};

const DAY_MS = 86_400_000;

/** Extracts explicit or relative temporal windows from a natural-language recall query. */
export function extractTemporalWindow(query: string, nowMs: number): TemporalWindow | null {
  const q = query.toLowerCase();
  const ref = new Date(nowMs);
  const refYear = ref.getUTCFullYear();

  // 1. Explicit ISO date range ("between 2026-01-01 and 2026-03-31" or "2026-01 to 2026-03")
  const isoRange =
    /\b(\d{4}-\d{2}(?:-\d{2})?)\s+(?:to|and|until|-)\s+(\d{4}-\d{2}(?:-\d{2})?)\b/.exec(q);
  if (isoRange?.[1] && isoRange[2]) {
    const startRaw = isoRange[1];
    const eRaw = isoRange[2];
    const s = Date.parse(
      startRaw.length === 7 ? `${startRaw}-01T00:00:00Z` : `${startRaw}T00:00:00Z`,
    );
    const e =
      eRaw.length === 7
        ? Date.UTC(Number(eRaw.slice(0, 4)), Number(eRaw.slice(5, 7)), 0, 23, 59, 59, 999)
        : Date.parse(`${eRaw}T23:59:59.999Z`);
    if (Number.isFinite(s) && Number.isFinite(e) && s <= e) {
      return {
        start: new Date(s).toISOString(),
        end: new Date(e).toISOString(),
        label: `${startRaw}..${eRaw}`,
      };
    }
  }

  // 2. "since YYYY-MM-DD" or "after YYYY-MM-DD"
  const since = /\b(?:since|after|from)\s+(\d{4}-\d{2}(?:-\d{2})?)\b/.exec(q);
  if (since?.[1]) {
    const raw = since[1];
    const s = Date.parse(raw.length === 7 ? `${raw}-01T00:00:00Z` : `${raw}T00:00:00Z`);
    if (Number.isFinite(s)) {
      return {
        start: new Date(s).toISOString(),
        end: new Date(nowMs).toISOString(),
        label: `since ${raw}`,
      };
    }
  }

  // 3. Quarter ("Q1 2026", "Q4")
  const quarter = /\bq([1-4])(?:\s+(\d{4}))?\b/.exec(q);
  if (quarter) {
    const qn = Number(quarter[1]);
    const y = quarter[2] ? Number(quarter[2]) : refYear;
    const start = Date.UTC(y, (qn - 1) * 3, 1);
    const end = Date.UTC(y, qn * 3, 0, 23, 59, 59, 999);
    return {
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      label: `Q${qn} ${y}`,
    };
  }

  // 4. Relative phrases ("today", "yesterday", "last N days/weeks/months", "last week", "last month")
  if (/\b(?:today|aujourd'hui)\b/.test(q)) {
    const start = Date.UTC(refYear, ref.getUTCMonth(), ref.getUTCDate());
    return {
      start: new Date(start).toISOString(),
      end: new Date(nowMs).toISOString(),
      label: "today",
    };
  }
  if (/\b(?:yesterday|hier)\b/.test(q)) {
    const end = Date.UTC(refYear, ref.getUTCMonth(), ref.getUTCDate()) - 1;
    const start = end - DAY_MS + 1;
    return {
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      label: "yesterday",
    };
  }
  const relN = /\b(?:last|past)\s+(\d{1,3})\s+(day|days|week|weeks|month|months)\b/.exec(q);
  if (relN?.[1] && relN[2]) {
    const n = Math.min(365, Math.max(1, Number(relN[1])));
    const unit = relN[2];
    const mult = unit.startsWith("month")
      ? 30 * DAY_MS
      : unit.startsWith("week")
        ? 7 * DAY_MS
        : DAY_MS;
    return {
      start: new Date(nowMs - n * mult).toISOString(),
      end: new Date(nowMs).toISOString(),
      label: `last ${n} ${unit}`,
    };
  }
  if (/\b(?:last week|this week|recent|recently)\b/.test(q)) {
    return {
      start: new Date(nowMs - 7 * DAY_MS).toISOString(),
      end: new Date(nowMs).toISOString(),
      label: "last 7 days",
    };
  }
  if (/\b(?:last month|this month)\b/.test(q)) {
    return {
      start: new Date(nowMs - 30 * DAY_MS).toISOString(),
      end: new Date(nowMs).toISOString(),
      label: "last 30 days",
    };
  }

  // 5. Named month ("in June 2026", "March", "en juin")
  for (const [name, monthIdx] of Object.entries(MONTHS)) {
    const mRe = new RegExp(`\\b${name}(?:\\s+(\\d{4}))?\\b`, "i");
    const m = mRe.exec(q);
    if (m) {
      const y = m[1] ? Number(m[1]) : refYear;
      const start = Date.UTC(y, monthIdx, 1);
      const end = Date.UTC(y, monthIdx + 1, 0, 23, 59, 59, 999);
      return {
        start: new Date(start).toISOString(),
        end: new Date(end).toISOString(),
        label: `${name} ${y}`,
      };
    }
  }

  // 6. Single ISO date ("2026-05-14")
  const isoDay = /\b(\d{4}-\d{2}-\d{2})\b/.exec(q);
  if (isoDay?.[1]) {
    const dayStr = isoDay[1];
    const d = Date.parse(`${dayStr}T00:00:00Z`);
    if (Number.isFinite(d)) {
      return {
        start: new Date(d - DAY_MS).toISOString(),
        end: new Date(d + 2 * DAY_MS - 1).toISOString(),
        label: dayStr,
      };
    }
  }

  // 7. Standalone year ("in 2025")
  const yr = /\b(?:in|during|from|for)\s+(20\d{2})\b/.exec(q);
  if (yr) {
    const y = Number(yr[1]);
    return {
      start: new Date(Date.UTC(y, 0, 1)).toISOString(),
      end: new Date(Date.UTC(y, 11, 31, 23, 59, 59, 999)).toISOString(),
      label: String(y),
    };
  }

  return null;
}

/** Scores how closely a memory's occurred interval matches a temporal query window (0..1). */
export function temporalProximityScore(
  occurredStartIso: string,
  occurredEndIso: string | null,
  window: TemporalWindow,
): number {
  const s = Date.parse(occurredStartIso);
  const e = occurredEndIso ? Date.parse(occurredEndIso) : s;
  const ws = Date.parse(window.start);
  const we = Date.parse(window.end);
  if (!Number.isFinite(s) || !Number.isFinite(ws) || !Number.isFinite(we)) return 0;
  const ue = Number.isFinite(e) && e >= s ? e : s;
  // Direct interval overlap -> 1.0 scaled slightly by closeness to window midpoint
  if (s <= we && ue >= ws) {
    const mid = (ws + we) / 2;
    const umid = (s + ue) / 2;
    const span = Math.max(DAY_MS, we - ws);
    const dist = Math.abs(umid - mid) / span;
    return Math.max(0.65, 1 - 0.3 * Math.min(1, dist));
  }
  // Near-miss decay (up to 45 days outside window)
  const gapMs = ue < ws ? ws - ue : s - we;
  const gapDays = gapMs / DAY_MS;
  if (gapDays > 45) return 0;
  return Math.max(0, 0.5 * Math.exp(-gapDays / 14));
}

// ---- 5. Causal Relation Extraction ----

const CAUSAL_PATTERNS: readonly { relation: CausalRelation; re: RegExp }[] = [
  {
    relation: "caused_by",
    re: /\b(?:caused by|due to|because of|triggered by|as a result of|stems from|following)\b/i,
  },
  { relation: "prevents", re: /\b(?:prevents|blocks|blocked by|mitigates|halts|stops)\b/i },
  { relation: "enables", re: /\b(?:enables|unlocks|allows|unblocks|accelerates)\b/i },
  { relation: "causes", re: /\b(?:causes|led to|resulted in|drove|forced)\b/i },
];

export function detectCausalRelation(text: string): CausalRelation | null {
  for (const p of CAUSAL_PATTERNS) {
    if (p.re.test(text)) return p.relation;
  }
  return null;
}

// ---- 6. TEMPR 4-Way Fusion (RRF + Interleave + Hindsight Rank-Space Boosts + ACT-R) ----

export interface ArmHit {
  id: string;
  arm: RetrievalArm;
  score: number;
}

export interface FusedCandidate {
  id: string;
  rrfScore: number;
  boostedScore: number;
  ranks: Partial<Record<RetrievalArm, number>>;
  armScores: Partial<Record<RetrievalArm, number>>;
}

const BOOST_WEIGHTS: Record<BoostLevel, { rankDivisor: number; additive: number }> = {
  low: { rankDivisor: 2.0, additive: 0.05 },
  medium: { rankDivisor: 4.0, additive: 0.2 },
  high: { rankDivisor: 8.0, additive: 0.5 },
};

/**
 * Hindsight Reciprocal Rank Fusion (k=60) + Rank-Space Strategy Boosts
 * (`1 / (k + rank / divisor)` from recall_boost.py so boosted arms never degenerate into lexicographic sort).
 */
export function reciprocalRankFusion(
  arms: readonly (readonly ArmHit[])[],
  opts: { k?: number; boosts?: Partial<Record<RetrievalArm, BoostLevel>> } = {},
): FusedCandidate[] {
  const k = opts.k ?? 60;
  const boosts = opts.boosts ?? {};
  const map = new Map<
    string,
    {
      rrf: number;
      boosted: number;
      ranks: Partial<Record<RetrievalArm, number>>;
      scores: Partial<Record<RetrievalArm, number>>;
    }
  >();

  for (const list of arms) {
    for (let i = 0; i < list.length; i++) {
      const hit = list[i];
      if (!hit) continue;
      const rank = i + 1;
      let entry = map.get(hit.id);
      if (!entry) {
        entry = { rrf: 0, boosted: 0, ranks: {}, scores: {} };
        map.set(hit.id, entry);
      }
      const baseContrib = 1 / (k + rank);
      entry.rrf += baseContrib;
      const lvl = boosts[hit.arm];
      const boostedContrib = lvl ? 1 / (k + rank / BOOST_WEIGHTS[lvl].rankDivisor) : baseContrib;
      entry.boosted += boostedContrib;
      if (entry.ranks[hit.arm] === undefined) entry.ranks[hit.arm] = rank;
      if (entry.scores[hit.arm] === undefined || hit.score > (entry.scores[hit.arm] ?? 0)) {
        entry.scores[hit.arm] = hit.score;
      }
    }
  }

  return [...map.entries()]
    .map(([id, e]) => ({
      id,
      rrfScore: e.rrf,
      boostedScore: e.boosted,
      ranks: e.ranks,
      armScores: e.scores,
    }))
    .sort(
      (a, b) =>
        b.boostedScore - a.boostedScore || b.rrfScore - a.rrfScore || a.id.localeCompare(b.id),
    );
}

/**
 * Hindsight Interleave Fusion (from fusion.py): round-robin across arms (#1 from every arm,
 * then #2, ...) so a strong semantic twin is never crowded out during observation consolidation dedup.
 */
export function interleaveFusion(arms: readonly (readonly ArmHit[])[]): FusedCandidate[] {
  const ranksById = new Map<string, Partial<Record<RetrievalArm, number>>>();
  const scoresById = new Map<string, Partial<Record<RetrievalArm, number>>>();

  for (const list of arms) {
    for (let i = 0; i < list.length; i++) {
      const hit = list[i];
      if (!hit) continue;
      const r = ranksById.get(hit.id) ?? {};
      const s = scoresById.get(hit.id) ?? {};
      if (r[hit.arm] === undefined) r[hit.arm] = i + 1;
      if (s[hit.arm] === undefined || hit.score > (s[hit.arm] ?? 0)) s[hit.arm] = hit.score;
      ranksById.set(hit.id, r);
      scoresById.set(hit.id, s);
    }
  }

  const ordered: string[] = [];
  const seen = new Set<string>();
  const maxLen = Math.max(0, ...arms.map((a) => a.length));
  for (let idx = 0; idx < maxLen; idx++) {
    for (const list of arms) {
      const hit = list[idx];
      if (hit && !seen.has(hit.id)) {
        seen.add(hit.id);
        ordered.push(hit.id);
      }
    }
  }

  const n = ordered.length;
  return ordered.map((id, pos) => ({
    id,
    rrfScore: n - pos,
    boostedScore: n - pos,
    ranks: ranksById.get(id) ?? {},
    armScores: scoresById.get(id) ?? {},
  }));
}

/**
 * ACT-R / Ebbinghaus epistemic strength multiplier:
 * Combines corroborating proof_count, recall reinforcement, confidence, and gentle recency decay.
 */
export function epistemicStrength(params: {
  proofCount: number;
  confidence: number;
  recallCount: number;
  recordedAtMs: number;
  nowMs: number;
}): number {
  const ageDays = Math.max(0, (params.nowMs - params.recordedAtMs) / DAY_MS);
  const recency = 0.72 + 0.28 * Math.exp(-ageDays / 90);
  const proofBoost = 1 + Math.min(0.45, Math.log2(Math.max(1, params.proofCount)) * 0.15);
  const recallBoost = 1 + Math.min(0.2, Math.log2(1 + Math.max(0, params.recallCount)) * 0.05);
  const conf = Math.max(0.2, Math.min(1, params.confidence));
  return Math.round(conf * recency * proofBoost * recallBoost * 1000) / 1000;
}

/** Estimate tokens (~4 chars per token) for Letta/Hindsight token-budgeted recall packing. */
export function approxTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/** Pack ranked items up to `maxTokens` while always including at least the top item if present. */
export function packByTokenBudget<T extends { text: string }>(
  items: readonly T[],
  maxTokens: number,
): { packed: T[]; tokensUsed: number; truncated: boolean } {
  const budget = Math.max(128, Math.min(32_000, maxTokens));
  const packed: T[] = [];
  let tokensUsed = 0;
  for (const item of items) {
    const cost = approxTokens(item.text);
    if (packed.length > 0 && tokensUsed + cost > budget) {
      return { packed, tokensUsed, truncated: true };
    }
    packed.push(item);
    tokensUsed += cost;
  }
  return { packed, tokensUsed, truncated: false };
}

// ============================================================================
// 8. Contradiction / Belief-Revision Detection & Auto-Extraction
// ============================================================================

const REVISION_RE =
  /\b(replaced|replaces|migrated|switched to|moved to|updated to|no longer|deprecated|cancelled|canceled|discontinued|instead of|changed from|superseded|revoked|retired|abandoned)\b/i;

const POLARITY_PAIRS: readonly [RegExp, RegExp, string][] = [
  [
    /\b(approved|signed off|accepted)\b/i,
    /\b(rejected|declined|blocked)\b/i,
    "approval status flipped",
  ],
  [
    /\b(active|enabled|live|running)\b/i,
    /\b(paused|disabled|stopped|halted)\b/i,
    "operational status flipped",
  ],
  [
    /\b(allowed|permitted|authorized)\b/i,
    /\b(forbidden|prohibited|not allowed|banned)\b/i,
    "policy status flipped",
  ],
  [
    /\b(on track|green|healthy)\b/i,
    /\b(delayed|at risk|slipped|overdue|blocked)\b/i,
    "delivery status flipped",
  ],
  [/\b(won|signed|closed-won)\b/i, /\b(lost|churned|closed-lost)\b/i, "commercial outcome flipped"],
];

const METRIC_TOKEN_RE =
  /(?:\$|€|£)?\b\d+(?:[.,]\d+)?(?:\s*(?:%|k|m|b|days?|weeks?|months?|ms|s))?\b/gi;

export interface ContradictionCheck {
  conflict: boolean;
  reason: string;
}

/**
 * Detects when a newly retained memory updates, revises, or contradicts an existing active unit
 * (enabling Graphiti/Zep-style bi-temporal belief revision without silent knowledge rot).
 */
export function detectContradiction(
  newText: string,
  existingText: string,
  similarity: number,
): ContradictionCheck {
  if (similarity < 0.24) return { conflict: false, reason: "" };
  const a = newText.trim();
  const b = existingText.trim();
  if (!a || !b || a.toLowerCase() === b.toLowerCase()) return { conflict: false, reason: "" };

  const rev = REVISION_RE.exec(a);
  if (rev && similarity >= 0.25) {
    return { conflict: true, reason: `explicit revision (${rev[1]?.toLowerCase() ?? "updated"})` };
  }

  for (const [pos, neg, label] of POLARITY_PAIRS) {
    const aPos = pos.test(a);
    const aNeg = neg.test(a);
    const bPos = pos.test(b);
    const bNeg = neg.test(b);
    if ((aPos && bNeg && !aNeg) || (aNeg && bPos && !aPos)) {
      return { conflict: true, reason: label };
    }
  }

  if (similarity >= 0.42) {
    const numsA = new Set((a.match(METRIC_TOKEN_RE) ?? []).map((x) => x.toLowerCase().trim()));
    const numsB = new Set((b.match(METRIC_TOKEN_RE) ?? []).map((x) => x.toLowerCase().trim()));
    if (numsA.size > 0 && numsB.size > 0) {
      let onlyInA = 0;
      let onlyInB = 0;
      for (const n of numsA) if (!numsB.has(n)) onlyInA++;
      for (const n of numsB) if (!numsA.has(n)) onlyInB++;
      // Require values to differ on BOTH sides: detects changed metrics even when facts share
      // a year/quarter/tier id (e.g. "Q3 2026 tier-1: 45 days" vs "Q3 2026 tier-1: 20 days"),
      // while avoiding false positives when a newer fact merely adds an extra metric.
      if (onlyInA > 0 && onlyInB > 0) {
        return { conflict: true, reason: "metric or date value changed" };
      }
    }
  }

  return { conflict: false, reason: "" };
}

const INLINE_SRC_RE = /\{src:([^}]+)\}/g;

export interface ExtractedStatement {
  text: string;
  sourceIds: string[];
}

/**
 * Extracts concise factual statements WITH exact per-line `{src:...}` citation provenance
 * so source-ACL filtering and GDPR Right-to-Erasure (`memForgetSources`) stay 100% airtight.
 */
export function extractFactualStatementsWithSources(
  title: string,
  markdown: string,
  fallbackSources: readonly string[] = [],
  maxItems = 4,
): ExtractedStatement[] {
  const cleanTitle = title.replace(/\s+/g, " ").trim().slice(0, 120);
  const withoutCode = markdown.replace(/```[\s\S]*?```/g, " ");
  const out: ExtractedStatement[] = [];
  const seen = new Set<string>();

  for (const raw of withoutCode.split(/\r?\n/)) {
    const lineSources: string[] = [];
    for (const m of raw.matchAll(INLINE_SRC_RE)) {
      for (const part of (m[1] ?? "").split(",")) {
        const token = part.trim();
        if (token && !lineSources.includes(token)) lineSources.push(token);
      }
    }

    const line = raw
      .replace(INLINE_SRC_RE, "")
      .replace(/\[\[([^\]]+)\]\]/g, "$1")
      .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/^#+\s*/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\s+/g, " ")
      .trim();

    if (line.length < 24 || line.length > 500) continue;
    if (line.toLowerCase() === cleanTitle.toLowerCase()) continue;
    if (/^\|[-\s|:]+\|$/.test(line)) continue;
    if (/^https?:\/\/\S+$/.test(line)) continue;

    const candidate =
      cleanTitle && !line.toLowerCase().includes(cleanTitle.toLowerCase().slice(0, 24))
        ? `${cleanTitle}: ${line}`
        : line;
    const key = candidate.toLowerCase().slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      text: candidate.slice(0, 600),
      sourceIds: lineSources.length > 0 ? lineSources : [...fallbackSources],
    });
    if (out.length >= maxItems) break;
  }

  return out;
}

/**
 * Extracts concise factual statements from published Markdown pages or MCP captures
 * so Secondary's hybrid memory learns automatically from governed publications.
 */
export function extractFactualStatements(title: string, markdown: string, maxItems = 4): string[] {
  return extractFactualStatementsWithSources(title, markdown, [], maxItems).map((s) => s.text);
}
