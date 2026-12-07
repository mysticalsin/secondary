// Rich Visual Markdown Diff Viewer supporting Unified and Side-by-Side Split modes,
// line numbers, inline word-level change highlighting, and exact date/stat summaries.
import { Columns2, Rows3 } from "lucide-react";
import { useMemo, useState } from "react";

export interface DiffLine {
  type: "add" | "del" | "same";
  text: string;
}

interface WordToken {
  text: string;
  changed: boolean;
}

/** Highlight exact word-level deltas between a removed line and its adjacent replacement line. */
function wordHighlight(
  oldLine: string,
  newLine: string,
): { oldTokens: WordToken[]; newTokens: WordToken[] } {
  const a = oldLine.split(/(\s+)/);
  const b = newLine.split(/(\s+)/);
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }
  const mapSide = (arr: string[]): WordToken[] =>
    arr.map((tok, idx) => ({
      text: tok,
      changed: idx >= prefix && idx < arr.length - suffix && tok.trim().length > 0,
    }));
  return { oldTokens: mapSide(a), newTokens: mapSide(b) };
}

const cleanDiffText = (s: string): string => s.replace(/\{src:[^}]+\}/g, " [src]");

interface SplitRow {
  leftNum: number | null;
  leftType: "del" | "same" | "empty";
  leftTokens: WordToken[];
  rightNum: number | null;
  rightType: "add" | "same" | "empty";
  rightTokens: WordToken[];
}

function buildSplitRows(lines: readonly DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let lNum = 1;
  let rNum = 1;
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i];
    if (!cur) break;
    if (cur.type === "same") {
      const text = cleanDiffText(cur.text);
      rows.push({
        leftNum: lNum++,
        leftType: "same",
        leftTokens: [{ text, changed: false }],
        rightNum: rNum++,
        rightType: "same",
        rightTokens: [{ text, changed: false }],
      });
      i++;
      continue;
    }
    const dels: string[] = [];
    const adds: string[] = [];
    while (i < lines.length && lines[i]?.type === "del") {
      dels.push(cleanDiffText(lines[i]?.text ?? ""));
      i++;
    }
    while (i < lines.length && lines[i]?.type === "add") {
      adds.push(cleanDiffText(lines[i]?.text ?? ""));
      i++;
    }
    const maxLen = Math.max(dels.length, adds.length);
    for (let k = 0; k < maxLen; k++) {
      const d = dels[k];
      const a = adds[k];
      if (d !== undefined && a !== undefined) {
        const { oldTokens, newTokens } = wordHighlight(d, a);
        rows.push({
          leftNum: lNum++,
          leftType: "del",
          leftTokens: oldTokens,
          rightNum: rNum++,
          rightType: "add",
          rightTokens: newTokens,
        });
      } else if (d !== undefined) {
        rows.push({
          leftNum: lNum++,
          leftType: "del",
          leftTokens: [{ text: d, changed: false }],
          rightNum: null,
          rightType: "empty",
          rightTokens: [],
        });
      } else if (a !== undefined) {
        rows.push({
          leftNum: null,
          leftType: "empty",
          leftTokens: [],
          rightNum: rNum++,
          rightType: "add",
          rightTokens: [{ text: a, changed: false }],
        });
      }
    }
  }
  return rows;
}

/** Compute simple line diff between two full Markdown snapshots (for arbitrary revision comparisons). */
export function computeMarkdownDiff(beforeMd: string, afterMd: string): DiffLine[] {
  const a = beforeMd.split(/\r?\n/);
  const b = afterMd.split(/\r?\n/);
  const m = a.length;
  const n = b.length;
  // Fast fallback for very large files
  if (m * n > 90_000) {
    const bSet = new Set(b);
    const aSet = new Set(a);
    return [
      ...a.filter((l) => !bSet.has(l)).map((text): DiffLine => ({ type: "del", text })),
      ...b.filter((l) => !aSet.has(l)).map((text): DiffLine => ({ type: "add", text })),
    ];
  }
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i] as Uint16Array;
    const nextRow = dp[i + 1] as Uint16Array;
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) row[j] = (nextRow[j + 1] ?? 0) + 1;
      else row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ type: "same", text: a[i] ?? "" });
      i++;
      j++;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      out.push({ type: "del", text: a[i] ?? "" });
      i++;
    } else {
      out.push({ type: "add", text: b[j] ?? "" });
      j++;
    }
  }
  while (i < m) out.push({ type: "del", text: a[i++] ?? "" });
  while (j < n) out.push({ type: "add", text: b[j++] ?? "" });
  return out;
}

export function VisualMarkdownDiff({
  lines,
  label,
  defaultMode = "unified",
  compact = false,
}: {
  lines: readonly DiffLine[];
  label: string;
  defaultMode?: "unified" | "split";
  compact?: boolean;
}) {
  const [mode, setMode] = useState<"unified" | "split">(defaultMode);

  const visible = useMemo(() => {
    const keep = lines.map((l, i) =>
      l.type !== "same"
        ? true
        : lines.slice(Math.max(0, i - 2), i + 3).some((x) => x.type !== "same"),
    );
    return lines.filter((_, i) => keep[i]);
  }, [lines]);

  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const l of visible) {
      if (l.type === "add") added++;
      else if (l.type === "del") removed++;
    }
    return { added, removed };
  }, [visible]);

  const splitRows = useMemo(() => buildSplitRows(visible), [visible]);

  if (!visible.length) {
    return <p className="muted small">No textual changes in this revision.</p>;
  }

  return (
    <div className={`vdiff-wrap${compact ? " compact" : ""}`} role="group" aria-label={label}>
      <div className="vdiff-bar">
        <div className="vdiff-stats tabular-nums">
          <span className="vdiff-pill add">+{stats.added}</span>
          <span className="vdiff-pill del">-{stats.removed}</span>
        </div>
        <div className="vdiff-toggle" role="tablist" aria-label="Diff view mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "unified"}
            className={`vdiff-mode-btn${mode === "unified" ? " active" : ""}`}
            onClick={() => setMode("unified")}
          >
            <Rows3 size={12} aria-hidden /> Unified
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "split"}
            className={`vdiff-mode-btn${mode === "split" ? " active" : ""}`}
            onClick={() => setMode("split")}
          >
            <Columns2 size={12} aria-hidden /> Side-by-side
          </button>
        </div>
      </div>

      {mode === "unified" ? (
        <div className="vdiff-unified">
          {visible.map((d, idx) => {
            const text = cleanDiffText(d.text);
            const prev = idx > 0 ? visible[idx - 1] : null;
            const next = idx < visible.length - 1 ? visible[idx + 1] : null;
            let tokens: WordToken[] = [{ text, changed: false }];
            if (d.type === "del" && next?.type === "add") {
              tokens = wordHighlight(text, cleanDiffText(next.text)).oldTokens;
            } else if (d.type === "add" && prev?.type === "del") {
              tokens = wordHighlight(cleanDiffText(prev.text), text).newTokens;
            }
            return (
              <div key={`${idx}-${d.type}`} className={`vdiff-line ${d.type}`}>
                <span className="vdiff-ln tabular-nums" aria-hidden>
                  {idx + 1}
                </span>
                <span className="vdiff-sign" aria-hidden>
                  {d.type === "add" ? "+" : d.type === "del" ? "-" : " "}
                </span>
                <span className="vdiff-code">
                  {tokens.map((tok, ti) =>
                    tok.changed ? (
                      <mark key={ti} className={`vdiff-mark ${d.type}`}>
                        {tok.text}
                      </mark>
                    ) : (
                      <span key={ti}>{tok.text}</span>
                    ),
                  )}
                  {!text ? " " : null}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="vdiff-split">
          {splitRows.map((row, idx) => (
            <div key={idx} className="vdiff-split-row">
              <div className={`vdiff-cell ${row.leftType}`}>
                <span className="vdiff-ln tabular-nums">{row.leftNum ?? ""}</span>
                <span className="vdiff-sign">{row.leftType === "del" ? "-" : " "}</span>
                <span className="vdiff-code">
                  {row.leftTokens.map((tok, ti) =>
                    tok.changed ? (
                      <mark key={ti} className="vdiff-mark del">
                        {tok.text}
                      </mark>
                    ) : (
                      <span key={ti}>{tok.text}</span>
                    ),
                  )}
                </span>
              </div>
              <div className={`vdiff-cell ${row.rightType}`}>
                <span className="vdiff-ln tabular-nums">{row.rightNum ?? ""}</span>
                <span className="vdiff-sign">{row.rightType === "add" ? "+" : " "}</span>
                <span className="vdiff-code">
                  {row.rightTokens.map((tok, ti) =>
                    tok.changed ? (
                      <mark key={ti} className="vdiff-mark add">
                        {tok.text}
                      </mark>
                    ) : (
                      <span key={ti}>{tok.text}</span>
                    ),
                  )}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
