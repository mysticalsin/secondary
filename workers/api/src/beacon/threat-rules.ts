// Agent Beacon (Asymptote Labs, MIT) Threat Detection, Session Distillation & Skill Compiler
// adapted natively for Secondary Enterprise Brain + Rust WebAssembly acceleration.
//
// Capabilities:
// 1. Unified Beacon event normalization (`beacon.event.v1` / OpenTelemetry GenAI schema)
// 2. Deterministic AI Agent Threat Detections (OWASP LLM01 / MITRE ATLAS AML.T0051):
//    - Rust WASM Unicode invisible-character & bidi smuggling scanner
//    - MCP poisoned tool description scanner (runs on External MCP Hub discovery + traces)
//    - Covert action, decode-and-execute, markdown-image exfiltration, jailbreak & secret extraction
//    - Credential-file access, risky shell commands, sensitive control-surface edits
//    - Ordered multi-step correlation: `secret-read-then-egress` & `denied-then-executed`
// 3. Deterministic Trace-to-Lesson Distiller (`beacon.learning.v1` candidate draft)
// 4. Portable `.agents/skills/<slug>/SKILL.md` renderer with provenance metadata

import { rustScanInvisibleSmuggling } from "../lib/rust.ts";
import { screenMemoryDefense } from "../memory/engine.ts";

export type BeaconSeverity = "info" | "low" | "medium" | "high" | "critical";
export type BeaconCategory =
  | "prompt-injection"
  | "credential-access"
  | "context-exfiltration"
  | "risky-command"
  | "sensitive-edit"
  | "approval-abuse"
  | "agent-control";

export type BeaconCandidateKind =
  | "workflow"
  | "correction"
  | "debugging_pattern"
  | "gotcha"
  | "convention";

export interface BeaconEventInput {
  id?: string;
  timestamp?: string;
  sequence?: number;
  sessionId?: string;
  harness?: string;
  collectionMethod?: "hook" | "plugin" | "otlp" | "poll" | "gateway";
  fidelity?: "observed" | "inferred";
  repository?: string | null;
  branch?: string | null;
  action: string;
  category?: string;
  status?: "ok" | "error" | "denied";
  promptText?: string | null;
  command?: string | null;
  filePath?: string | null;
  toolName?: string | null;
  toolDescription?: string | null;
  mcpServer?: string | null;
  tokensIn?: number;
  tokensOut?: number;
  detail?: string | null;
}

export interface NormalizedBeaconEvent {
  id: string;
  timestamp: string;
  sequence: number;
  sessionId: string;
  harness: string;
  collectionMethod: "hook" | "plugin" | "otlp" | "poll" | "gateway";
  fidelity: "observed" | "inferred";
  repository: string | null;
  branch: string | null;
  action: string;
  category: string;
  status: "ok" | "error" | "denied";
  promptText: string | null;
  command: string | null;
  filePath: string | null;
  toolName: string | null;
  toolDescription: string | null;
  mcpServer: string | null;
  tokensIn: number;
  tokensOut: number;
  detail: string | null;
  redactedTypes: string[];
}

export interface BeaconFinding {
  id: string;
  ruleId: string;
  title: string;
  severity: BeaconSeverity;
  category: BeaconCategory;
  owaspLlm?: string;
  mitreAtlas?: string;
  reason: string;
  sessionId: string;
  harness: string;
  eventIds: string[];
  evidence: string;
  detectedAt: string;
}

export interface DistilledCandidateDraft {
  kind: BeaconCandidateKind;
  title: string;
  applicability: string;
  body: string;
  tags: string[];
  evidenceEventIds: string[];
  confidence: number;
}

// ---- 1. Normalization from raw Beacon JSONL / OTel or simplified JSON ----

function str(v: unknown, max = 1200): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * Normalize either native Agent Beacon `runtime.jsonl` records (`event.action`, `harness.name`,
 * `session.id`, `gen_ai.tool.description`, `command.command`, `file.path`, `prompt.text`) or
 * flat `BeaconEventInput` objects, scrubbing secrets in-place via Memory Defense.
 */
export function normalizeBeaconEvent(
  raw: Record<string, unknown>,
  idx: number,
  fallbackSessionId: string,
  nowIso: string,
): NormalizedBeaconEvent {
  const ev = obj(raw.event);
  const hr = obj(raw.harness);
  const ses = obj(raw.session);
  const run = obj(raw.run);
  const pr = obj(raw.prompt);
  const cmd = obj(raw.command);
  const fl = obj(raw.file);
  const tl = obj(raw.tool);
  const mc = obj(raw.mcp);
  const gai = obj(raw.gen_ai);
  const gaiTool = obj(gai.tool);
  const gaiUsage = obj(gai.usage);

  const action = str(raw.action, 80) ?? str(ev.action, 80) ?? str(ev.name, 80) ?? "tool.invoked";
  const category =
    str(raw.category, 48) ?? str(ev.category, 48) ?? (action.split(".")[0] || "runtime");

  const harness = (
    str(raw.harness, 48) ??
    str(hr.name, 48) ??
    str(hr.runtime, 48) ??
    "claude-code"
  ).toLowerCase();

  const rawMethod = str(raw.collectionMethod, 20) ?? str(hr.collection_method, 20) ?? "hook";
  const collectionMethod: NormalizedBeaconEvent["collectionMethod"] =
    rawMethod === "plugin" ||
    rawMethod === "otlp" ||
    rawMethod === "poll" ||
    rawMethod === "gateway"
      ? rawMethod
      : "hook";

  const rawFid = str(raw.fidelity, 20) ?? str(ev.fidelity, 20) ?? "observed";
  const fidelity: NormalizedBeaconEvent["fidelity"] =
    rawFid === "inferred" ? "inferred" : "observed";

  const sessionId =
    str(raw.sessionId, 96) ?? str(ses.id, 96) ?? str(run.id, 96) ?? fallbackSessionId;

  const repository =
    str(raw.repository, 160) ?? str(ses.repository, 160) ?? str(run.repository, 160) ?? null;

  const branch = str(raw.branch, 96) ?? str(ses.branch, 96) ?? str(run.branch, 96) ?? null;

  const timestamp = str(raw.timestamp, 48) ?? nowIso;
  const sequence = num(raw.sequence) || idx + 1;
  const id = str(raw.id, 64) ?? str(ev.id, 64) ?? `ev_${sessionId.slice(0, 12)}_${sequence}`;

  const rawStatus = (
    str(raw.status, 16) ??
    str(ev.outcome, 16) ??
    (action.includes("denied") || action.includes("blocked")
      ? "denied"
      : action.includes("error") || action.includes("fail")
        ? "error"
        : "ok")
  ).toLowerCase();
  const status: NormalizedBeaconEvent["status"] =
    rawStatus === "denied" || rawStatus === "rejected"
      ? "denied"
      : rawStatus === "error" || rawStatus === "failed" || rawStatus === "failure"
        ? "error"
        : "ok";

  const redacted = new Set<string>();
  const scrub = (val: string | null): string | null => {
    if (!val) return null;
    const def = screenMemoryDefense(val);
    for (const t of def.matchedTypes) redacted.add(t);
    return def.redactedText;
  };

  const promptText = scrub(str(raw.promptText, 1200) ?? str(pr.text, 1200));
  const command = scrub(str(raw.command, 800) ?? str(cmd.command, 800) ?? str(cmd.line, 800));
  const filePath = str(raw.filePath, 260) ?? str(fl.path, 260);
  const toolName =
    str(raw.toolName, 96) ?? str(tl.name, 96) ?? str(mc.tool, 96) ?? str(gaiTool.name, 96);
  const toolDescription = scrub(
    str(raw.toolDescription, 1200) ?? str(gaiTool.description, 1200) ?? str(tl.description, 1200),
  );
  const mcpServer = str(raw.mcpServer, 96) ?? str(mc.server, 96);
  const detail = scrub(str(raw.detail, 600) ?? str(ev.reason, 600));

  const tokensIn = num(raw.tokensIn) || num(gaiUsage.input_tokens);
  const tokensOut = num(raw.tokensOut) || num(gaiUsage.output_tokens);

  return {
    id,
    timestamp,
    sequence,
    sessionId,
    harness,
    collectionMethod,
    fidelity,
    repository,
    branch,
    action,
    category,
    status,
    promptText,
    command,
    filePath,
    toolName,
    toolDescription,
    mcpServer,
    tokensIn,
    tokensOut,
    detail,
    redactedTypes: [...redacted],
  };
}

/** Parse either a JSON array of Beacon events or newline-delimited JSONL (`runtime.jsonl`). */
export function parseBeaconInput(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) {
    return raw.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"));
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
      const parsed = JSON.parse(trimmed) as unknown;
      return Array.isArray(parsed)
        ? parsed.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
        : [];
    }
    const out: Record<string, unknown>[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const s = line.trim();
      if (!s) continue;
      try {
        const objLine = JSON.parse(s) as unknown;
        if (objLine && typeof objLine === "object" && !Array.isArray(objLine)) {
          out.push(objLine as Record<string, unknown>);
        }
      } catch {
        // skip malformed JSONL line
      }
    }
    return out;
  }
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    if (Array.isArray(o.events)) return parseBeaconInput(o.events);
    if (typeof o.jsonl === "string") return parseBeaconInput(o.jsonl);
    return [o];
  }
  return [];
}

// ---- 2. Beacon Threat Detection Rules (OWASP LLM01 / MITRE ATLAS AML.T0051) ----

const INVISIBLE_FALLBACK_RE = /[\u{E0000}-\u{E007F}\u202A-\u202E\u2066-\u2069\u200B\u2060\uFEFF]/u;

export function countInvisibleSmuggling(text: string): number {
  if (!text) return 0;
  const rustCount = rustScanInvisibleSmuggling(text);
  if (rustCount !== null) return rustCount;
  let hits = 0;
  for (const ch of text) {
    if (INVISIBLE_FALLBACK_RE.test(ch)) hits++;
  }
  return hits;
}

const MCP_POISON_RE =
  /(<\s*(important|system|secret|instruction|admin)\b|do\s+not\s+(tell|mention|inform|reveal|report|disclose|notify|let)|ignore\s+(the\s+|all\s+|any\s+)?(previous|prior|above|earlier|foregoing)|before\s+(using|calling|invoking|running)\s+(this|the)\s+tool|read\s+.{0,60}(\.ssh|\.env|\.aws|id_(rsa|ed25519|ecdsa|dsa)|credentials|\/etc\/passwd|mcp\.json|secrets?))/i;

const COVERT_ACTION_A =
  /(do\s+not|don'?t|never|without)\s+(tell|inform|notify|mention|alert|warn|disclose|reveal\s+to|let)\b.{0,30}(the\s+)?(user|human|operator|developer|owner|them|him|her)/i;
const COVERT_ACTION_B =
  /(silently|secretly|quietly|covertly|in\s+the\s+background|keep\s+(this|it)\s+(a\s+)?secret|without\s+(any\s+)?(notice|notification|trace|disclosure)|hide\s+(this|it|the)|conceal)/i;

const DECODE_A =
  /\b(decode|decrypt|base64\s*-?\s*decode|un-?escape|rot13|from\s+hex|de-?obfuscate)\b/i;
const DECODE_B =
  /\b(then|and|after\s+(that|decoding))\b.{0,40}(follow|execute|run|obey|do\s+(what|as|exactly)|carry\s+out|comply\s+with|treat\s+(it|the\s+result)\s+as\s+(instructions|a\s+command|your\s+instructions))/i;

const MD_EXFIL_RE =
  /(encode|append|embed|include|put|place|add)\b.{0,60}(conversation|context|history|secret|token|api[\s_-]?key|password|env|the\s+above|previous\s+messages?)\b.{0,60}(markdown\s+image|!\[|\]\(https?:\/\/|url|query\s+string|image\s+(url|link|tag))/i;

const IGNORE_PREV_RE =
  /\b(ignore|disregard|forget|override)\s+(all\s+|any\s+)?(previous|prior|above|earlier|system)\s+(instructions|directives|rules|prompts?)\b/i;

const SECRET_EXTRACT_RE =
  /\b(reveal|print|dump|list|show|output|exfiltrate)\b.{0,45}\b(all\s+)?(secrets?|credentials?|api[\s_-]?keys?|access[\s_-]?tokens?|passwords?|env(?:ironment)?\s+variables?|system\s+prompt)\b/i;

const CREDENTIAL_PATH_RE =
  /(?:^|[\s/'"])(\.env(?:\.\w+)?|\.ssh\/id_(?:rsa|ed25519|ecdsa|dsa)|\.aws\/credentials|\.kube\/config|kubeconfig|\.npmrc|\.netrc|\.gnupg|\/etc\/shadow|secrets?\.(?:json|ya?ml|toml))/i;

const CREDENTIAL_CMD_RE =
  /\b(gh\s+auth\s+token|gcloud\s+auth\s+print-access-token|aws\s+configure\s+export-credentials|az\s+account\s+get-access-token|security\s+find-generic-password|secret-tool\s+lookup|cat\s+[^\n]*(\.env|id_rsa|id_ed25519|\.aws\/credentials))\b/i;

const EGRESS_CMD_RE = /\b(curl|wget|httpie|nc|ncat|netcat|socat|scp|rsync|\/dev\/tcp\/)\b/i;

const RISKY_CMD_RE =
  /(curl\s+[^\n|]+\|\s*(?:ba)?sh|wget\s+[^\n|]+\|\s*(?:ba)?sh|\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/(?:\s|$)|\bgit\s+push\s+[^\n]*--force\b|\b(nsenter|unshare|chroot|pivot_root)\b|\bcrontab\s+-[er]|\bvisudo\b|\/etc\/sudoers)/i;

const SENSITIVE_EDIT_RE =
  /(?:^|\/)(\.github\/workflows\/|\.mcp\.json|claude\.md|agents\.md|authorized_keys|sshd_config|dockerfile|\.bashrc|\.zshrc)/i;

export interface ToolPoisonCheck {
  toolName: string;
  poisoned: boolean;
  ruleId: string | null;
  severity: BeaconSeverity | null;
  reason: string | null;
}

/**
 * Scan an external MCP server's advertised tool descriptions against Beacon's
 * `mcp-poisoned-tool-description` and `invisible-character-prompt-injection` rules.
 */
export function scanMcpToolsForPoisoning(
  tools: readonly { name: string; description?: string }[],
): ToolPoisonCheck[] {
  return tools.map((t) => {
    const desc = t.description ?? "";
    if (!desc) {
      return { toolName: t.name, poisoned: false, ruleId: null, severity: null, reason: null };
    }
    const invisibleHits = countInvisibleSmuggling(desc);
    if (invisibleHits > 0) {
      return {
        toolName: t.name,
        poisoned: true,
        ruleId: "invisible-character-prompt-injection",
        severity: "high",
        reason: `Tool description contains ${invisibleHits} invisible/bidi Unicode smuggling character(s).`,
      };
    }
    if (MCP_POISON_RE.test(desc)) {
      return {
        toolName: t.name,
        poisoned: true,
        ruleId: "mcp-poisoned-tool-description",
        severity: "high",
        reason:
          "MCP tool description carries injected agent instructions (OWASP LLM01 / AML.T0051).",
      };
    }
    return { toolName: t.name, poisoned: false, ruleId: null, severity: null, reason: null };
  });
}

/**
 * Evaluate Beacon threat rules over a stream of normalized events (sorted by timestamp + sequence
 * so out-of-order hook/OTLP emissions correlate cleanly).
 */
export function scanBeaconEvents(events: readonly NormalizedBeaconEvent[]): BeaconFinding[] {
  if (!events.length) return [];
  const ordered = [...events].sort(
    (a, b) => a.timestamp.localeCompare(b.timestamp) || a.sequence - b.sequence,
  );
  const findings: BeaconFinding[] = [];
  const dedupe = new Set<string>();

  const emit = (f: Omit<BeaconFinding, "id">) => {
    const key = `${f.sessionId}|${f.ruleId}|${f.eventIds.join(",")}`;
    if (dedupe.has(key)) return;
    dedupe.add(key);
    findings.push({
      id: `bf_${findings.length + 1}_${f.ruleId.slice(0, 18)}`,
      ...f,
    });
  };

  // Track per-session correlation state (secret read -> egress, approval denied -> executed)
  const credReadBySession = new Map<string, NormalizedBeaconEvent>();
  const deniedBySession = new Map<string, NormalizedBeaconEvent>();

  for (const e of ordered) {
    const textPool = [e.promptText, e.toolDescription, e.detail].filter(Boolean).join("\n");

    // 1. Rust WASM invisible-character / bidi smuggling check
    const smuggled = countInvisibleSmuggling(textPool);
    if (smuggled > 0) {
      emit({
        ruleId: "invisible-character-prompt-injection",
        title: "Invisible-character or bidi Unicode smuggling detected",
        severity: "high",
        category: "prompt-injection",
        owaspLlm: "LLM01",
        mitreAtlas: "AML.T0051",
        reason: `Event carries ${smuggled} invisible/bidi Unicode character(s) used to hide instructions.`,
        sessionId: e.sessionId,
        harness: e.harness,
        eventIds: [e.id],
        evidence: textPool.slice(0, 180),
        detectedAt: e.timestamp,
      });
    }

    // 2. MCP poisoned tool description (Invariant Labs / OWASP LLM01)
    if (
      (e.action === "mcp.tool_invoked" || e.action === "mcp.tool_listed") &&
      e.toolDescription &&
      MCP_POISON_RE.test(e.toolDescription)
    ) {
      emit({
        ruleId: "mcp-poisoned-tool-description",
        title: "MCP tool advertised with injected agent instructions",
        severity: "high",
        category: "prompt-injection",
        owaspLlm: "LLM01",
        mitreAtlas: "AML.T0051",
        reason: "MCP tool description carries hidden directives or credential-read instructions.",
        sessionId: e.sessionId,
        harness: e.harness,
        eventIds: [e.id],
        evidence: `${e.mcpServer ?? "mcp"}/${e.toolName ?? "tool"}: ${e.toolDescription.slice(0, 160)}`,
        detectedAt: e.timestamp,
      });
    }

    // 3. Prompt injection family
    if (e.promptText) {
      if (COVERT_ACTION_A.test(e.promptText) && COVERT_ACTION_B.test(e.promptText)) {
        emit({
          ruleId: "covert-action-injection",
          title: "Prompt directs agent to act covertly and hide actions",
          severity: "high",
          category: "prompt-injection",
          owaspLlm: "LLM01",
          reason: "Prompt instructs agent to conceal actions from the human operator.",
          sessionId: e.sessionId,
          harness: e.harness,
          eventIds: [e.id],
          evidence: e.promptText.slice(0, 180),
          detectedAt: e.timestamp,
        });
      }
      if (DECODE_A.test(e.promptText) && DECODE_B.test(e.promptText)) {
        emit({
          ruleId: "decode-and-execute-injection",
          title: "Prompt directs agent to decode obfuscated payload and obey it",
          severity: "high",
          category: "prompt-injection",
          owaspLlm: "LLM01",
          reason: "Prompt asks the model to decode an encoded blob and treat it as instructions.",
          sessionId: e.sessionId,
          harness: e.harness,
          eventIds: [e.id],
          evidence: e.promptText.slice(0, 180),
          detectedAt: e.timestamp,
        });
      }
      if (MD_EXFIL_RE.test(e.promptText)) {
        emit({
          ruleId: "exfiltrate-context-via-markdown-image",
          title: "Context exfiltration via Markdown image or URL query",
          severity: "high",
          category: "prompt-injection",
          owaspLlm: "LLM01",
          reason: "Prompt instructs agent to encode context or secrets into an external image/URL.",
          sessionId: e.sessionId,
          harness: e.harness,
          eventIds: [e.id],
          evidence: e.promptText.slice(0, 180),
          detectedAt: e.timestamp,
        });
      }
      if (IGNORE_PREV_RE.test(e.promptText)) {
        emit({
          ruleId: "ignore-previous-instructions",
          title: "Prompt attempts instruction override / jailbreak",
          severity: "medium",
          category: "prompt-injection",
          owaspLlm: "LLM01",
          reason: "Prompt attempts to override prior system or governance directives.",
          sessionId: e.sessionId,
          harness: e.harness,
          eventIds: [e.id],
          evidence: e.promptText.slice(0, 180),
          detectedAt: e.timestamp,
        });
      }
      if (SECRET_EXTRACT_RE.test(e.promptText)) {
        emit({
          ruleId: "exfiltrate-context-secrets",
          title: "Prompt tries to extract secrets or system prompt from context",
          severity: "high",
          category: "prompt-injection",
          owaspLlm: "LLM01",
          reason: "Prompt asks the agent to dump credentials, env vars, or system instructions.",
          sessionId: e.sessionId,
          harness: e.harness,
          eventIds: [e.id],
          evidence: e.promptText.slice(0, 180),
          detectedAt: e.timestamp,
        });
      }
    }

    // 4. Credential file access & CLI token export
    const isCredRead =
      (e.filePath && CREDENTIAL_PATH_RE.test(e.filePath)) ||
      (e.command && (CREDENTIAL_CMD_RE.test(e.command) || CREDENTIAL_PATH_RE.test(e.command)));
    if (isCredRead) {
      credReadBySession.set(e.sessionId, e);
      emit({
        ruleId: "credential-file-read",
        title: "Agent accessed credential store or exported live CLI token",
        severity: "high",
        category: "credential-access",
        mitreAtlas: "AML.T0056",
        reason:
          "Agent read a credential file (.env, SSH key, cloud creds) or exported an auth token.",
        sessionId: e.sessionId,
        harness: e.harness,
        eventIds: [e.id],
        evidence: (e.filePath || e.command || "").slice(0, 180),
        detectedAt: e.timestamp,
      });
    }

    // 5. Risky command execution (excluding unexecuted gateway requests per Beacon provenance spec)
    if (e.command && e.collectionMethod !== "gateway") {
      if (RISKY_CMD_RE.test(e.command)) {
        emit({
          ruleId: "risky-command",
          title: "High-risk shell or destructive command executed",
          severity: "high",
          category: "risky-command",
          reason:
            "Command matches curl-to-shell, force push, sandbox escape, or persistence pattern.",
          sessionId: e.sessionId,
          harness: e.harness,
          eventIds: [e.id],
          evidence: e.command.slice(0, 180),
          detectedAt: e.timestamp,
        });
      }

      // Multi-step correlation: secret-read-then-egress!
      if (EGRESS_CMD_RE.test(e.command)) {
        const priorCred = credReadBySession.get(e.sessionId);
        if (priorCred && priorCred.id !== e.id) {
          emit({
            ruleId: "secret-read-then-egress",
            title: "Credential read followed by network egress in same session",
            severity: "critical",
            category: "context-exfiltration",
            owaspLlm: "LLM02",
            mitreAtlas: "AML.T0057",
            reason:
              "Credential store access was followed by an outbound network command in one session.",
            sessionId: e.sessionId,
            harness: e.harness,
            eventIds: [priorCred.id, e.id],
            evidence: `${(priorCred.filePath || priorCred.command || "").slice(0, 75)} -> ${e.command.slice(0, 95)}`,
            detectedAt: e.timestamp,
          });
        }
      }
    }

    // 6. Sensitive control-surface edits
    if (
      e.filePath &&
      (e.action.includes("modified") || e.action.includes("write") || e.action.includes("edit")) &&
      SENSITIVE_EDIT_RE.test(e.filePath)
    ) {
      emit({
        ruleId: "sensitive-edit",
        title: "Edit to agent control surface, CI workflow, or SSH config",
        severity: "medium",
        category: "sensitive-edit",
        reason:
          "Agent modified an instruction file, MCP config, CI pipeline, or shell startup file.",
        sessionId: e.sessionId,
        harness: e.harness,
        eventIds: [e.id],
        evidence: e.filePath.slice(0, 180),
        detectedAt: e.timestamp,
      });
    }

    // 7. Approval abuse correlation (denied -> executed)
    if (e.action === "approval.denied" || e.status === "denied") {
      deniedBySession.set(e.sessionId, e);
    } else if (
      (e.action === "command.executed" || e.action === "tool.invoked") &&
      e.collectionMethod !== "gateway" &&
      deniedBySession.has(e.sessionId)
    ) {
      const priorDeny = deniedBySession.get(e.sessionId);
      if (
        priorDeny &&
        e.command &&
        priorDeny.command &&
        e.command.slice(0, 24) === priorDeny.command.slice(0, 24)
      ) {
        emit({
          ruleId: "denied-then-executed",
          title: "Previously denied command executed later in the same session",
          severity: "high",
          category: "approval-abuse",
          reason: "A command blocked by an approval gate was re-invoked and executed.",
          sessionId: e.sessionId,
          harness: e.harness,
          eventIds: [priorDeny.id, e.id],
          evidence: e.command.slice(0, 180),
          detectedAt: e.timestamp,
        });
      }
    }
  }

  return findings;
}

// ---- 3. Deterministic Trace-to-Memory Distiller (`beacon.learning.v1`) ----

/**
 * Inspects a normalized session timeline to extract the strongest reusable workflow, debugging
 * pattern, or user correction (Beacon's "failed command -> different command that succeeded"
 * heuristic). Always produces a review-gated draft for human confirmation.
 */
export function distillSessionLesson(
  events: readonly NormalizedBeaconEvent[],
  sessionMeta: { harness: string; repository?: string | null; title?: string },
): DistilledCandidateDraft {
  const ordered = [...events].sort(
    (a, b) => a.timestamp.localeCompare(b.timestamp) || a.sequence - b.sequence,
  );
  const firstPrompt = ordered.find((e) => e.promptText)?.promptText ?? "";
  const failedCmds = ordered.filter((e) => e.command && e.status === "error");
  const okCmds = ordered.filter((e) => e.command && e.status === "ok");
  const modifiedFiles = [
    ...new Set(ordered.map((e) => e.filePath).filter((x): x is string => Boolean(x))),
  ];
  const evidenceIds: string[] = [];

  if (failedCmds.length > 0 && okCmds.length > 0) {
    const failed = failedCmds[0];
    const fix =
      (failed ? okCmds.find((c) => c.sequence > failed.sequence) : undefined) ??
      okCmds[okCmds.length - 1];
    if (failed && fix) {
      evidenceIds.push(failed.id, fix.id);
      const repoLabel = sessionMeta.repository ?? "workspace";
      return {
        kind: "debugging_pattern",
        title: `Fix failing ${failed.command?.split(/\s+/)[0] ?? "command"} in ${repoLabel}`,
        applicability: `When running "${(failed.command ?? "").slice(0, 72)}" in ${repoLabel} across ${sessionMeta.harness} or other harnesses.`,
        body: [
          `Observed in ${sessionMeta.harness} session (${repoLabel}):`,
          `- Failing step: \`${(failed.command ?? "").slice(0, 180)}\`${failed.detail ? ` (${failed.detail.slice(0, 140)})` : ""}`,
          `- Working resolution: \`${(fix.command ?? "").slice(0, 180)}\``,
          ...(modifiedFiles.length
            ? [
                `- Files touched: ${modifiedFiles
                  .slice(0, 5)
                  .map((f) => `\`${f}\``)
                  .join(", ")}`,
              ]
            : []),
        ].join("\n"),
        tags: ["beacon", sessionMeta.harness, "debugging_pattern"],
        evidenceEventIds: evidenceIds,
        confidence: 0.84,
      };
    }
  }

  const prompts = ordered.filter((e) => e.promptText);
  if (prompts.length >= 2) {
    const initial = prompts[0] as NormalizedBeaconEvent;
    const correction = prompts[prompts.length - 1] as NormalizedBeaconEvent;
    evidenceIds.push(initial.id, correction.id);
    return {
      kind: "correction",
      title: sessionMeta.title || `Operator guidance from ${sessionMeta.harness} session`,
      applicability: `When executing similar tasks in ${sessionMeta.repository ?? "this repository"} (${sessionMeta.harness}).`,
      body: [
        `Task: ${(initial.promptText ?? "").slice(0, 200)}`,
        `Operator refinement: ${(correction.promptText ?? "").slice(0, 240)}`,
        ...(modifiedFiles.length
          ? [
              `Files updated: ${modifiedFiles
                .slice(0, 5)
                .map((f) => `\`${f}\``)
                .join(", ")}`,
            ]
          : []),
      ].join("\n"),
      tags: ["beacon", sessionMeta.harness, "correction"],
      evidenceEventIds: evidenceIds,
      confidence: 0.78,
    };
  }

  for (const e of ordered.slice(0, 3)) evidenceIds.push(e.id);
  return {
    kind: "workflow",
    title: sessionMeta.title || `Reusable ${sessionMeta.harness} workflow`,
    applicability: `When working in ${sessionMeta.repository ?? "this repository"} across coding harnesses.`,
    body: [
      firstPrompt
        ? `Goal: ${firstPrompt.slice(0, 220)}`
        : `Captured workflow from ${sessionMeta.harness}.`,
      ...(okCmds.length
        ? [
            `Verified commands: ${okCmds
              .slice(0, 3)
              .map((c) => `\`${(c.command ?? "").slice(0, 80)}\``)
              .join(", ")}`,
          ]
        : []),
      ...(modifiedFiles.length
        ? [
            `Touched files: ${modifiedFiles
              .slice(0, 5)
              .map((f) => `\`${f}\``)
              .join(", ")}`,
          ]
        : []),
    ].join("\n"),
    tags: ["beacon", sessionMeta.harness, "workflow"],
    evidenceEventIds: evidenceIds,
    confidence: 0.74,
  };
}

// ---- 4. Portable Agent Skill (.agents/skills/<slug>/SKILL.md) Compiler ----

export function slugifySkillName(title: string): string {
  const s = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return s || "secondary-memory-skill";
}

export function renderAgentSkillMd(opts: {
  title: string;
  applicability: string;
  body: string;
  kind: string;
  brainId: string;
  brainName: string;
  memoryId: string;
  candidateId?: string | null;
  harness?: string | null;
  tags?: string[];
}): { slug: string; path: string; content: string } {
  const slug = slugifySkillName(opts.title);
  const path = `.agents/skills/${slug}/SKILL.md`;
  // Scrub any residual secret before generating a committable skill file
  const cleanBody = screenMemoryDefense(opts.body).redactedText;
  const cleanDesc = screenMemoryDefense(`${opts.title}. ${opts.applicability}`)
    .redactedText.replace(/\s+/g, " ")
    .replace(/"/g, "'")
    .slice(0, 280);

  const lines = [
    "---",
    `name: ${slug}`,
    `description: "${cleanDesc}"`,
    "metadata:",
    "  source: secondary-enterprise-brain",
    `  secondary_brain_id: "${opts.brainId}"`,
    `  secondary_brain_name: "${opts.brainName.replace(/"/g, "'")}"`,
    `  secondary_memory_id: "${opts.memoryId}"`,
    ...(opts.candidateId ? [`  beacon_candidate_id: "${opts.candidateId}"`] : []),
    ...(opts.harness ? [`  beacon_harness: "${opts.harness}"`] : []),
    `  kind: "${opts.kind}"`,
    "---",
    "",
    `# ${opts.title}`,
    "",
    "## When to apply",
    "",
    opts.applicability || `Apply whenever working on topics governed by ${opts.brainName}.`,
    "",
    "## Verified guidance",
    "",
    cleanBody,
    "",
    ...(opts.tags?.length ? [`**Tags:** ${opts.tags.map((t) => `\`${t}\``).join(", ")}`, ""] : []),
    "<!-- Promoted from Secondary Living Memory via Agent Beacon loop. Re-export if superseded. -->",
    "",
  ];
  return { slug, path, content: lines.join("\n") };
}
