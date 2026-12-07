import { VisualMarkdownDiff } from "../../components/VisualMarkdownDiff";
import type { WikiDiffLine } from "./types";

/** Rich visual line diff (Unified + Side-by-Side Split with inline word-level change highlights). */
export function WikiDiff({ lines, label }: { lines: WikiDiffLine[]; label: string }) {
  return <VisualMarkdownDiff lines={lines} label={label} />;
}
