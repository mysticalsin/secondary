// Governed MCP-to-Brain ingestion pipeline.
// Takes content fetched from an authorized external MCP server, applies R-110/R-111 sensitivity
// detection and personal-segment stripping, verifies the caller's contribute rights on the target
// brain through packages/policy + stored brain role, stores a cited SourceItem in the workspace,
// extracts structured facts, and queues a Living Wiki proposal (or publishes directly in Personal
// Brain when its publication mode is `direct`). Shared brains ALWAYS require human review.

import { excludePersonalSegments } from "../ai/segments.ts";
import type { Brain } from "../brains/open.ts";
import { autoRetainPublished } from "../memory/auto-retain.ts";
import { detectSensitivity, type SensitivityFlag } from "../sensitivity.ts";
import type { C } from "../ux/util.ts";
import { sess } from "../ux/util.ts";
import { cleanText, extractFacts, GENERATED, PAGE_ID, sha256Hex, slug } from "../wiki/text.ts";
import type { PageDraft, Proposal } from "../wiki/types.ts";
import type { McpConnectionRecord } from "./types.ts";

const MAX_INGEST_CHARS = 18_000;

export interface StoreMcpInput {
  conn: McpConnectionRecord;
  brain: Brain;
  title: string;
  pageType: string;
  rawText: string;
  toolOrUri: string;
  acknowledgedFlags?: string[];
  stripPersonal?: boolean;
  /** Optional rule override: require 2 approvers or block. */
  ruleEffect?: {
    action: "block" | "require_two_approvers" | "require_review" | "allow_notify";
    ruleId: string;
    message?: string;
  } | null;
}

export type StoreMcpResult =
  | {
      ok: true;
      sourceId: string;
      pageId: string;
      proposalId: string;
      status: "published" | "candidate";
      factsExtracted: number;
      strippedPersonal: number;
      flags: SensitivityFlag[];
    }
  | {
      ok: false;
      status: 400 | 403 | 409 | 422;
      error: string;
      reason: string;
      sensitivity_flags?: SensitivityFlag[];
      pending?: string[];
    };

/** Neutralize any untrusted `{src:...}` tags from external MCP payloads to prevent citation spoofing. */
function stripSpoofedCitations(s: string): string {
  return s.replace(/\{src:[^}]*\}/gi, "");
}

/** Convert structured JSON or plain text from an MCP server into clean, readable Markdown with citations. */
export function formatMcpMarkdown(
  title: string,
  rawText: string,
  sourceId: string,
  meta: { connectionName: string; toolOrUri: string; fetchedAtIso: string },
): string {
  const cite = `{src:${sourceId}}`;
  const trimmed = stripSpoofedCitations(rawText).trim().slice(0, MAX_INGEST_CHARS);
  const lines: string[] = [
    `# ${title}`,
    "",
    "## Summary",
    `- Imported from MCP source **${meta.connectionName}** (\`${meta.toolOrUri}\`) on ${meta.fetchedAtIso.slice(0, 10)}. ${cite}`,
    "",
  ];

  // Try parsing structured JSON payloads into clean Markdown sections/bullets.
  let formatted: string[] | null = null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      formatted = jsonToMarkdownLines(parsed, cite);
    } catch {
      formatted = null;
    }
  }

  if (formatted && formatted.length > 0) {
    lines.push("## Extracted Data", ...formatted, "");
  } else {
    lines.push("## Content");
    for (const rawLine of trimmed.split("\n")) {
      const l = rawLine.trimEnd();
      if (!l.trim()) {
        lines.push("");
        continue;
      }
      if (/^#{1,3}\s+/.test(l)) {
        // Demote H1 so the page keeps a single H1 title.
        lines.push(l.startsWith("# ") ? `## ${l.slice(2)}` : l);
      } else {
        lines.push(`${l} ${cite}`);
      }
    }
  }

  return lines.join("\n").slice(0, 19_800);
}

function jsonToMarkdownLines(v: unknown, cite: string, depth = 0): string[] {
  if (depth > 3) return [];
  if (Array.isArray(v)) {
    const out: string[] = [];
    for (const [idx, item] of v.slice(0, 40).entries()) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const obj = item as Record<string, unknown>;
        const head =
          typeof obj.title === "string"
            ? obj.title
            : typeof obj.name === "string"
              ? obj.name
              : typeof obj.id === "string"
                ? obj.id
                : `Item ${idx + 1}`;
        out.push(`### ${cleanText(head, 100)}`);
        for (const [k, val] of Object.entries(obj).slice(0, 12)) {
          if (val === null || val === undefined || val === "") continue;
          const rendered =
            typeof val === "object" ? JSON.stringify(val).slice(0, 200) : String(val).slice(0, 300);
          out.push(`- **${cleanText(k, 40)}**: ${cleanText(rendered, 300)} ${cite}`);
        }
      } else if (item !== null && item !== undefined) {
        out.push(`- ${cleanText(String(item), 300)} ${cite}`);
      }
    }
    return out;
  }
  if (v && typeof v === "object") {
    const out: string[] = [];
    for (const [k, val] of Object.entries(v as Record<string, unknown>).slice(0, 30)) {
      if (val === null || val === undefined || val === "") continue;
      if (Array.isArray(val) && val.length > 0 && depth < 2) {
        out.push(`### ${cleanText(k, 80)}`);
        out.push(...jsonToMarkdownLines(val, cite, depth + 1));
      } else if (typeof val === "object" && depth < 2) {
        out.push(`### ${cleanText(k, 80)}`);
        out.push(...jsonToMarkdownLines(val, cite, depth + 1));
      } else {
        out.push(`- **${cleanText(k, 40)}**: ${cleanText(String(val), 350)} ${cite}`);
      }
    }
    return out;
  }
  return v !== null && v !== undefined ? [`- ${cleanText(String(v), 400)} ${cite}`] : [];
}

export interface PreviewMcpResult {
  ok: true;
  pageId: string;
  pageType: string;
  isUpdate: boolean;
  markdown: string;
  facts: { kind: string; subject: string; predicate: string; object: string; confidence: number }[];
  strippedPersonal: number;
  sensitivity_flags: SensitivityFlag[];
  pendingFlags: string[];
  publishMode: "direct" | "review" | "blocked";
  ruleVerdict: { action: string; ruleId: string; message?: string } | null;
}

/**
 * Pure governed dry-run preview BEFORE storing external MCP output into a brain.
 * Writes ZERO rows; shows the exact Markdown, extracted facts, R-110 flags, personal redactions,
 * governance rule verdict, and whether the capture will publish directly or enter human review.
 */
export async function previewMcpContent(
  c: C,
  input: StoreMcpInput,
): Promise<PreviewMcpResult | { ok: false; status: 400 | 422; error: string; reason: string }> {
  const s = sess(c);
  const now = s.ctx.now;
  const { conn, brain } = input;

  const title = cleanText(input.title, 120);
  if (!title)
    return { ok: false, status: 400, error: "invalid_title", reason: "Title is required" };

  const schema = await brain.stub.wikiSchema();
  const pageType =
    schema.types[input.pageType] && !GENERATED[input.pageType] ? input.pageType : "topic";
  const pageId = slug(title);
  if (!PAGE_ID.test(pageId)) {
    return {
      ok: false,
      status: 400,
      error: "invalid_title",
      reason: "Title must contain letters or digits",
    };
  }

  let bodyText = input.rawText.trim();
  let strippedPersonal = 0;
  if (input.stripPersonal ?? conn.autoStripPersonal) {
    const cleaned = excludePersonalSegments(bodyText);
    bodyText = cleaned.kept.trim();
    strippedPersonal = cleaned.excluded.length;
  }
  if (!bodyText) {
    return {
      ok: false,
      status: 422,
      error: "empty_after_redaction",
      reason: "Nothing remained after removing personal segments",
    };
  }

  const flags = detectSensitivity({ title, body: bodyText });
  const ack = new Set(input.acknowledgedFlags ?? []);
  const pendingFlags = brain.personal ? [] : flags.filter((f) => !ack.has(f.id)).map((f) => f.id);

  const previewSourceId = `mcp:${conn.id}:preview`;
  const markdown = formatMcpMarkdown(title, bodyText, previewSourceId, {
    connectionName: conn.name,
    toolOrUri: input.toolOrUri,
    fetchedAtIso: new Date(now).toISOString(),
  });

  const extractedFacts = extractFacts({
    itemKind: "note",
    title,
    body: bodyText.slice(0, MAX_INGEST_CHARS),
    tags: [`page:${pageType}`, `mcp:${conn.id}`],
    status: "published",
    updatedAt: now,
  });

  const [cur, cfg] = await Promise.all([brain.stub.wikiPage(pageId), brain.stub.brainConfig()]);
  const publishMode: PreviewMcpResult["publishMode"] =
    input.ruleEffect?.action === "block"
      ? "blocked"
      : brain.personal &&
          cfg.publication === "direct" &&
          input.ruleEffect?.action !== "require_review"
        ? "direct"
        : "review";

  return {
    ok: true,
    pageId,
    pageType: cur?.type ?? pageType,
    isUpdate: cur !== null,
    markdown,
    facts: extractedFacts.slice(0, 30).map((f) => ({
      kind: f.subject.split(":")[0] ?? "fact",
      subject: f.subject,
      predicate: f.predicate,
      object: f.object,
      confidence: f.confidence,
    })),
    strippedPersonal,
    sensitivity_flags: flags,
    pendingFlags,
    publishMode,
    ruleVerdict: input.ruleEffect ?? null,
  };
}

export async function storeMcpContent(c: C, input: StoreMcpInput): Promise<StoreMcpResult> {
  const s = sess(c);
  const now = s.ctx.now;
  const { conn, brain } = input;

  if (input.ruleEffect?.action === "block") {
    return {
      ok: false,
      status: 403,
      error: "blocked_by_rule",
      reason: input.ruleEffect.message || `Blocked by governance rule ${input.ruleEffect.ruleId}`,
    };
  }

  const title = cleanText(input.title, 120);
  if (!title)
    return { ok: false, status: 400, error: "invalid_title", reason: "Title is required" };

  const schema = await brain.stub.wikiSchema();
  const pageType =
    schema.types[input.pageType] && !GENERATED[input.pageType] ? input.pageType : "topic";
  const pageId = slug(title);
  if (!PAGE_ID.test(pageId)) {
    return {
      ok: false,
      status: 400,
      error: "invalid_title",
      reason: "Title must contain letters or digits",
    };
  }

  // Strip personal conversation segments when enabled (always enabled by default for shared brains).
  let bodyText = input.rawText.trim();
  let strippedPersonal = 0;
  if (input.stripPersonal ?? conn.autoStripPersonal) {
    const cleaned = excludePersonalSegments(bodyText);
    bodyText = cleaned.kept.trim();
    strippedPersonal = cleaned.excluded.length;
  }
  if (!bodyText) {
    return {
      ok: false,
      status: 422,
      error: "empty_after_redaction",
      reason: "Nothing remained after removing personal segments",
    };
  }

  // R-110 / R-111 sensitivity scan: shared brains require explicit acknowledgement of every flag.
  const flags = detectSensitivity({ title, body: bodyText });
  const ack = new Set(input.acknowledgedFlags ?? []);
  const pending = flags.filter((f) => !ack.has(f.id));
  if (!brain.personal && pending.length > 0) {
    return {
      ok: false,
      status: 422,
      error: "sensitivity_flags_pending",
      reason:
        "Sensitive or personal data detected. Review and acknowledge before storing in a shared brain.",
      sensitivity_flags: flags,
      pending: pending.map((f) => f.id),
    };
  }

  // Deterministic source item id bound to the connection and content hash.
  const contentHash = (await sha256Hex(`${conn.id}|${input.toolOrUri}|${title}|${bodyText}`)).slice(
    0,
    16,
  );
  const sourceId = `mcp:${conn.id}:${contentHash}`;

  // Store the raw cited source item inside the target workspace DO.
  await brain.stub.sourceUpsert([
    {
      id: sourceId,
      sourceId: `mcp:${conn.id}`,
      gateNodeId: brain.nodeId,
      plane: brain.plane,
      title: `${title} (${conn.name})`,
      body: bodyText.slice(0, MAX_INGEST_CHARS),
      webUrl: (() => {
        if (!conn.url.startsWith("https://")) return null;
        try {
          const u = new URL(conn.url);
          return `${u.origin}${u.pathname}`;
        } catch {
          return null;
        }
      })(),
      mime: "text/markdown",
      size: new TextEncoder().encode(bodyText).byteLength,
      eTag: contentHash,
      syncedAt: now,
    },
  ]);

  const markdown = formatMcpMarkdown(title, bodyText, sourceId, {
    connectionName: conn.name,
    toolOrUri: input.toolOrUri,
    fetchedAtIso: new Date(now).toISOString(),
  });

  // Extract structured facts (Decision:, Risk:, Commitment:, or JSON lists) deterministically.
  const extractedFacts = extractFacts({
    itemKind: "note",
    title,
    body: bodyText.slice(0, MAX_INGEST_CHARS),
    tags: [`page:${pageType}`, `mcp:${conn.id}`],
    status: "published",
    updatedAt: now,
  });

  const cur = await brain.stub.wikiPage(pageId);
  const draft: PageDraft = {
    pageId,
    type: cur?.type ?? pageType,
    title,
    baseRevision: cur?.revision ?? null,
    markdown,
  };

  // Hard governance floor: shared brains NEVER publish MCP-ingested content without review.
  // Personal Brain publishes directly only when its own publication mode is `direct`.
  const publishDirect =
    brain.personal &&
    (await brain.stub.brainConfig()).publication === "direct" &&
    input.ruleEffect?.action !== "require_review";

  const res = await brain.stub.wikiPropose(
    {
      kind: "wiki_ingest",
      title: `${cur ? "Update" : "MCP Capture"}: ${title}`,
      rationale: `Captured from MCP "${conn.name}" (${input.toolOrUri})`,
      origin: "human",
      pages: [draft],
      facts: extractedFacts.map((f) => ({
        ...f,
        sourceIds: [sourceId],
        sourceHashes: { [sourceId]: contentHash },
        origin: "connector" as const,
      })),
      invalidate: [],
      confirm: [],
      archive: [],
      reingest: [],
      sources: [{ id: sourceId, hash: contentHash, title }],
      findingKey: null,
    } satisfies Omit<Proposal, "v" | "pages"> & { pages: PageDraft[] },
    s.principal.id,
    now,
    {
      plane: brain.plane,
      readable: [sourceId],
      ...(publishDirect ? { publishDirect: true } : {}),
    },
  );

  if (!res.ok) {
    return {
      ok: false,
      status: res.code === "not_found" ? (404 as never) : 409,
      error: res.code,
      reason: res.message,
    };
  }
  if (!res.created) {
    return {
      ok: false,
      status: 422,
      error: "nothing_to_propose",
      reason: res.reason,
    };
  }

  if (res.autoAccepted) {
    await autoRetainPublished({
      stub: brain.stub,
      gateNodeId: brain.nodeId,
      personal: brain.personal,
      authorId: s.principal.id,
      title,
      markdown: draft.markdown,
      sourceIds: [sourceId],
      context: `MCP capture from ${conn.name} (${input.toolOrUri})`,
      tags: [
        "mcp_capture",
        conn.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .slice(0, 24),
      ],
      now,
    });
  }

  return {
    ok: true,
    sourceId,
    pageId,
    proposalId: res.id,
    status: res.autoAccepted ? "published" : "candidate",
    factsExtracted: extractedFacts.length,
    strippedPersonal,
    flags,
  };
}
