// Bidirectional MCP JSON-RPC 2.0 Stdio Engine:
// 1. `runStdioMcpServer`: exposes Secondary's governed tools as a local stdio MCP server so ANY
//    stdio MCP client (Claude Desktop, Cursor, Windsurf, VS Code, Gemini CLI, Cline, Zed) connects
//    in seconds using a scoped Personal Access Token (`sec_pat_...`).
// 2. `callLocalStdioMcp`: spawns ANY local stdio MCP server (`npx -y ...`, `uvx ...`, `node ...`)
//    with `shell: false` (zero shell injection!), runs `initialize` -> `tools/list` or `tools/call`,
//    and returns clean output ready to pipe or store straight into any Secondary brain.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { SecondaryClient } from "./client.ts";

export const MCP_STDIO_PROTOCOL = "2025-03-26";

interface JsonRpcReq {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface StdioToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

export const SECONDARY_STDIO_TOOLS: readonly StdioToolDef[] = [
  {
    name: "whoami",
    description: "Show the signed-in user, roles, and access summary in Secondary.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "list_brains",
    description: "List all brains the signed-in user can read and their role in each.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "get_brain_guide",
    description:
      "Read a brain's structure, collections, and writing conventions before proposing pages.",
    inputSchema: {
      type: "object",
      required: ["brainId"],
      properties: { brainId: { type: "string", description: "Brain id or 'me'" } },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "search",
    description: "Search across all admitted Secondary wikis (source-ACL filtered).",
    inputSchema: {
      type: "object",
      required: ["q"],
      properties: {
        q: { type: "string", description: "Search query" },
        workspace: { type: "string", description: "Optional brain id or 'all'" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "read_page",
    description: "Read a wiki page with citations filtered strictly by your source ACLs.",
    inputSchema: {
      type: "object",
      required: ["workspace", "page"],
      properties: {
        workspace: { type: "string", description: "Brain id or 'me'" },
        page: { type: "string", description: "Page id" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "ask",
    description:
      "Ask Secondary a question across admitted brains (optionally federating live external MCPs).",
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: {
        question: { type: "string" },
        brain: { type: "string" },
        includeMcp: { type: "boolean" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "get_my_knowledge_profile",
    description:
      "Inspect your adaptive knowledge profile, primary domain, top topics, and open risks.",
    inputSchema: {
      type: "object",
      properties: { lang: { type: "string", enum: ["en", "fr"] } },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "list_knowledge_gaps",
    description: "List unanswered questions recorded as knowledge gaps for an admitted brain.",
    inputSchema: {
      type: "object",
      required: ["brainId"],
      properties: {
        brainId: { type: "string" },
        status: { type: "string", enum: ["open", "all"] },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "propose_page",
    description:
      "Propose a new wiki page in an authorized brain (shared brains ALWAYS enter human review).",
    inputSchema: {
      type: "object",
      required: ["brainId", "title", "markdown"],
      properties: {
        brainId: { type: "string" },
        title: { type: "string" },
        markdown: { type: "string" },
        type: { type: "string" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "propose_change",
    description:
      "Propose an update to an existing readable page (enters human review in shared brains).",
    inputSchema: {
      type: "object",
      required: ["brainId", "pageId", "markdown"],
      properties: {
        brainId: { type: "string" },
        pageId: { type: "string" },
        markdown: { type: "string" },
        rationale: { type: "string" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "write_session_report",
    description: "Save a working session summary into a brain under Sources > Session reports.",
    inputSchema: {
      type: "object",
      required: ["brainId", "markdown"],
      properties: {
        brainId: { type: "string" },
        markdown: { type: "string" },
        date: { type: "string" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "list_external_mcp_sources",
    description: "List external MCP connectors authorized for the signed-in user.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "query_external_mcp",
    description: "Invoke a read-safe tool on an authorized external MCP connector via Secondary.",
    inputSchema: {
      type: "object",
      required: ["connectionId", "tool"],
      properties: {
        connectionId: { type: "string" },
        tool: { type: "string" },
        arguments: { type: "object" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "memory_retain",
    description:
      "Retain a world fact or experience into a brain's Hindsight-grade memory graph (runs Memory Defense secret/PII scanning, entity resolution, and causal/semantic linking).",
    inputSchema: {
      type: "object",
      required: ["brainId", "content"],
      properties: {
        brainId: { type: "string", description: "Brain id or 'me'" },
        content: { type: "string", description: "Memory content to retain" },
        type: { type: "string", enum: ["world", "experience"] },
        context: { type: "string" },
        occurredStart: { type: "string", description: "Optional ISO timestamp" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "memory_recall",
    description:
      "Run 4-way TEMPR recall (semantic + BM25 + entity/causal graph + temporal window + optional bi-temporal asOf) strictly filtered by your source ACLs.",
    inputSchema: {
      type: "object",
      required: ["brainId", "query"],
      properties: {
        brainId: { type: "string" },
        query: { type: "string" },
        asOf: { type: "string", description: "Optional ISO timestamp for point-in-time recall" },
        limit: { type: "number" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "memory_recall_all",
    description:
      "Run federated 4-way TEMPR recall across all admitted brains in parallel (strictly RBAC, NDA, and source-ACL filtered).",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string" },
        brains: { type: "array", items: { type: "string" } },
        asOf: { type: "string" },
        limit: { type: "number" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "memory_reflect",
    description:
      "Synthesize a disposition-aware reflection from a brain's directives, standing mental models, consolidated observations, and 4-way TEMPR recall.",
    inputSchema: {
      type: "object",
      required: ["brainId", "query"],
      properties: {
        brainId: { type: "string" },
        query: { type: "string" },
        asOf: { type: "string" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "memory_consolidate",
    description:
      "Consolidate raw memories into proof-counted observations and refresh standing mental models.",
    inputSchema: {
      type: "object",
      required: ["brainId"],
      properties: { brainId: { type: "string" } },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "excom_brief",
    description:
      "Retrieve an Executive Committee (ExCom) decision brief across admitted brains: portfolio health, exposure radar, truth conflicts, strategic risks, decision ledger + drift watch, and blind spots.",
    inputSchema: {
      type: "object",
      properties: {
        focus: { type: "string", enum: ["all", "risks", "conflicts", "decisions"] },
        limit: { type: "number" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "excom_stress_test",
    description:
      "Pre-mortem readiness check on a proposed executive decision across admitted brains: flags contradicting memories, corroborating TEMPR evidence, standing directives, open risks, and blind spots.",
    inputSchema: {
      type: "object",
      required: ["proposal"],
      properties: {
        proposal: { type: "string" },
        brainIds: { type: "array", items: { type: "string" } },
        asOf: { type: "string" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "beacon_sessions",
    description:
      "Inspect cross-harness Agent Beacon sessions, OWASP LLM01 / Rust WASM threat findings, and pending distilled lessons across admitted brains.",
    inputSchema: {
      type: "object",
      properties: {
        brainId: { type: "string", description: "Optional brain id or 'me'" },
        limit: { type: "number" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "beacon_distill_candidate",
    description:
      "Submit a review-gated learning candidate from a coding session into a brain's human review queue (never auto-approves).",
    inputSchema: {
      type: "object",
      required: ["brainId", "title", "body"],
      properties: {
        brainId: { type: "string" },
        kind: {
          type: "string",
          enum: ["workflow", "correction", "debugging_pattern", "gotcha", "convention"],
        },
        title: { type: "string" },
        applicability: { type: "string" },
        body: { type: "string" },
        harness: { type: "string" },
        sessionId: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "beacon_promote_skill",
    description:
      "Compile an approved Secondary Living Memory or Beacon candidate into a portable .agents/skills/<slug>/SKILL.md file.",
    inputSchema: {
      type: "object",
      required: ["brainId", "memoryId"],
      properties: {
        brainId: { type: "string" },
        memoryId: { type: "string" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
];

async function dispatchStdioTool(
  client: SecondaryClient,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const str = (k: string): string => (typeof args[k] === "string" ? (args[k] as string) : "");
  switch (name) {
    case "whoami":
      return client.me();
    case "list_brains":
      return client.brains();
    case "get_brain_guide":
      return client.brainGuide(str("brainId"));
    case "search":
      return client.search(str("q"), str("workspace") || "all");
    case "read_page":
      return client.readPage(str("workspace"), str("page"));
    case "ask":
      return client.ask(str("question"), {
        ...(str("brain") ? { brain: str("brain") } : {}),
        ...(args.includeMcp === true ? { includeMcp: true } : {}),
      });
    case "get_my_knowledge_profile":
      return client.profile(str("lang") === "fr" ? "fr" : "en");
    case "list_knowledge_gaps":
      return client.gaps(str("brainId"), str("status") === "all" ? "all" : "open");
    case "propose_page":
      return client.pushPage(str("brainId"), {
        title: str("title"),
        markdown: str("markdown"),
        ...(str("type") ? { type: str("type") } : {}),
      });
    case "propose_change":
      return client.pushChange(str("brainId"), {
        pageId: str("pageId"),
        markdown: str("markdown"),
        ...(str("rationale") ? { rationale: str("rationale") } : {}),
      });
    case "write_session_report":
      return client.pushSessionReport(str("brainId"), {
        markdown: str("markdown"),
        ...(str("date") ? { date: str("date") } : {}),
      });
    case "list_external_mcp_sources":
      return client.mcpList();
    case "query_external_mcp":
      return client.mcpInvoke(str("connectionId"), {
        kind: "tool",
        tool: str("tool"),
        arguments:
          args.arguments && typeof args.arguments === "object" && !Array.isArray(args.arguments)
            ? (args.arguments as Record<string, unknown>)
            : {},
      });
    case "memory_retain":
      return client.memoryRetain(str("brainId"), {
        content: str("content"),
        ...(str("type") ? { type: str("type") } : {}),
        ...(str("context") ? { context: str("context") } : {}),
        ...(str("occurredStart") ? { occurredStart: str("occurredStart") } : {}),
      });
    case "memory_recall":
      return client.memoryRecall(str("brainId"), {
        query: str("query"),
        ...(str("asOf") ? { asOf: str("asOf") } : {}),
        ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
      });
    case "memory_recall_all":
      return client.memoryRecallAll({
        query: str("query"),
        ...(Array.isArray(args.brains) ? { brains: args.brains } : {}),
        ...(str("asOf") ? { asOf: str("asOf") } : {}),
        ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
      });
    case "memory_reflect":
      return client.memoryReflect(str("brainId"), {
        query: str("query"),
        ...(str("asOf") ? { asOf: str("asOf") } : {}),
      });
    case "memory_consolidate":
      return client.memoryConsolidate(str("brainId"));
    case "excom_brief":
      return client.excomBrief({
        ...(str("focus") ? { focus: str("focus") } : {}),
        ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
      });
    case "excom_stress_test":
      return client.excomStressTest({
        proposal: str("proposal"),
        ...(Array.isArray(args.brainIds)
          ? { brainIds: args.brainIds.filter((x): x is string => typeof x === "string") }
          : {}),
        ...(str("asOf") ? { asOf: str("asOf") } : {}),
      });
    case "beacon_sessions":
      return str("brainId")
        ? client.beaconSessions(str("brainId"), typeof args.limit === "number" ? args.limit : 30)
        : client.beaconOverview();
    case "beacon_distill_candidate":
      return client.beaconCreateCandidate(str("brainId"), {
        ...(str("kind") ? { kind: str("kind") } : {}),
        title: str("title"),
        ...(str("applicability") ? { applicability: str("applicability") } : {}),
        body: str("body"),
        ...(str("harness") ? { harness: str("harness") } : {}),
        ...(str("sessionId") ? { sessionId: str("sessionId") } : {}),
        ...(Array.isArray(args.tags)
          ? { tags: args.tags.filter((x): x is string => typeof x === "string") }
          : {}),
      });
    case "beacon_promote_skill":
      return client.beaconSkill(str("brainId"), str("memoryId"));
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

/** Handle one JSON-RPC 2.0 request line for `secondary mcp serve`. Returns null for notifications. */
export async function handleStdioRpcMessage(
  client: SecondaryClient,
  msg: JsonRpcReq,
): Promise<Record<string, unknown> | null> {
  const method = typeof msg.method === "string" ? msg.method : "";
  const id = msg.id ?? null;
  if (method.startsWith("notifications/")) return null;

  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

  if (method === "initialize") {
    return ok({
      protocolVersion: MCP_STDIO_PROTOCOL,
      capabilities: { tools: {} },
      serverInfo: { name: "secondary-cli-mcp", version: "0.1.0" },
      instructions:
        "Secondary governed second brain. Every tool runs under your scoped Personal Access Token and live RBAC. Shared-brain writes always enter human review.",
    });
  }
  if (method === "ping") return ok({});
  if (method === "tools/list") {
    return ok({ tools: SECONDARY_STDIO_TOOLS });
  }
  if (method === "tools/call") {
    const p = msg.params ?? {};
    const name = typeof p.name === "string" ? p.name : "";
    const args =
      p.arguments && typeof p.arguments === "object" && !Array.isArray(p.arguments)
        ? (p.arguments as Record<string, unknown>)
        : {};
    if (!name) return err(-32602, "Tool name is required");
    try {
      const data = await dispatchStdioTool(client, name, args);
      const text = JSON.stringify(data, null, 2);
      return ok({
        content: [
          {
            type: "text",
            text: text.length > 60_000 ? `${text.slice(0, 60_000)}\n... truncated` : text,
          },
        ],
      });
    } catch (e) {
      return ok({
        isError: true,
        content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }],
      });
    }
  }
  return err(-32601, `Method not found: ${method}`);
}

/** Run Secondary as a line-delimited JSON-RPC 2.0 stdio MCP server until input closes. */
export async function runStdioMcpServer(
  client: SecondaryClient,
  io: { input: Readable; output: Writable } = { input: process.stdin, output: process.stdout },
): Promise<void> {
  const rl = createInterface({ input: io.input, crlfDelay: Number.POSITIVE_INFINITY });
  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) continue;
    let parsed: JsonRpcReq;
    try {
      parsed = JSON.parse(line) as JsonRpcReq;
    } catch {
      io.output.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
      );
      continue;
    }
    const resp = await handleStdioRpcMessage(client, parsed);
    if (resp) io.output.write(`${JSON.stringify(resp)}\n`);
  }
}

export interface LocalStdioBridgeOpts {
  command: string;
  args: string[];
  tool?: string;
  toolArgs?: Record<string, unknown>;
  timeoutMs?: number;
}

export interface LocalStdioBridgeResult {
  serverInfo: { name: string; version?: string };
  tools?: { name: string; description?: string; inputSchema?: unknown }[];
  text?: string;
  raw?: unknown;
}

/**
 * Spawn ANY local stdio MCP server (`shell: false`, zero shell injection!), perform the MCP
 * JSON-RPC 2.0 handshake, and either list its tools or invoke one tool with bounded timeout.
 */
export async function callLocalStdioMcp(
  opts: LocalStdioBridgeOpts,
): Promise<LocalStdioBridgeResult> {
  const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 20_000, 2_000), 60_000);
  const child = spawn(opts.command, opts.args, {
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
  });

  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let seq = 1;
  let stderrBuf = "";

  child.stderr.on("data", (chunk: Buffer) => {
    if (stderrBuf.length < 4_000) stderrBuf += chunk.toString("utf8");
  });

  const rl = createInterface({ input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return;
    try {
      const msg = JSON.parse(trimmed) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
      };
      if (typeof msg.id === "number") {
        const slot = pending.get(msg.id);
        if (slot) {
          pending.delete(msg.id);
          if (msg.error) slot.reject(new Error(msg.error.message || "stdio_mcp_error"));
          else slot.resolve(msg.result);
        }
      }
    } catch {
      // ignore non-JSON stdout logs from child process
    }
  });

  const rpc = (method: string, params?: Record<string, unknown>): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = seq++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for ${method} from ${opts.command}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })}\n`,
      );
    });

  child.on("error", (err) => {
    for (const slot of pending.values()) slot.reject(err);
    pending.clear();
  });

  try {
    const init = (await rpc("initialize", {
      protocolVersion: MCP_STDIO_PROTOCOL,
      capabilities: {},
      clientInfo: { name: "secondary-cli-bridge", version: "0.1.0" },
    })) as { serverInfo?: { name?: string; version?: string } };
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
    );
    const serverInfo = {
      name: init?.serverInfo?.name || opts.command,
      ...(init?.serverInfo?.version ? { version: init.serverInfo.version } : {}),
    };

    if (!opts.tool) {
      const listed = (await rpc("tools/list", {})) as {
        tools?: { name: string; description?: string; inputSchema?: unknown }[];
      };
      return { serverInfo, tools: Array.isArray(listed?.tools) ? listed.tools : [] };
    }

    const called = (await rpc("tools/call", {
      name: opts.tool,
      arguments: opts.toolArgs ?? {},
    })) as {
      content?: { type?: string; text?: string; resource?: { text?: string } }[];
      structuredContent?: unknown;
    };
    const parts: string[] = [];
    for (const b of called?.content ?? []) {
      if (typeof b.text === "string" && b.text.trim()) parts.push(b.text.trim());
      else if (b.resource?.text) parts.push(b.resource.text.trim());
    }
    if (!parts.length && called?.structuredContent) {
      parts.push(JSON.stringify(called.structuredContent, null, 2));
    }
    return { serverInfo, text: parts.join("\n\n"), raw: called };
  } catch (e) {
    const detail = stderrBuf.trim() ? ` (${stderrBuf.trim().slice(0, 200)})` : "";
    throw new Error(`${e instanceof Error ? e.message : String(e)}${detail}`);
  } finally {
    rl.close();
    child.stdin.end();
    child.kill("SIGTERM");
  }
}
