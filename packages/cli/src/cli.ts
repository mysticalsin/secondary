// Secondary Enterprise CLI command router.
// Zero external dependencies. Supports `--json` on every command, stdin piping on `push`,
// bulk `mcp.json` import, local stdio MCP bridging, and running Secondary as a stdio MCP server.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { SecondaryClient } from "./client.ts";
import { clearConfig, defaultConfigPath, loadConfig, maskToken, saveConfig } from "./config.ts";
import {
  generateClientSetup,
  parseMcpConfigInput,
  SETUP_CLIENTS,
  type SetupClient,
} from "./mcp-config.ts";
import { callLocalStdioMcp, runStdioMcpServer } from "./stdio-mcp.ts";

export interface CliRuntime {
  stdout: Writable;
  stderr: Writable;
  stdin: Readable;
  configPath?: string;
  fetch?: typeof globalThis.fetch;
  isTTY?: boolean;
}

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
  afterDash: string[];
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};
  const afterDash: string[] = [];
  let passthrough = false;

  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i] as string;
    if (passthrough) {
      afterDash.push(cur);
      continue;
    }
    if (cur === "--") {
      passthrough = true;
      continue;
    }
    if (cur.startsWith("--")) {
      const eq = cur.indexOf("=");
      if (eq !== -1) {
        const k = cur.slice(2, eq);
        const v = cur.slice(eq + 1);
        pushFlag(flags, k, v);
      } else {
        const k = cur.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--") && !BOOL_FLAGS.has(k)) {
          pushFlag(flags, k, next);
          i++;
        } else {
          flags[k] = true;
        }
      }
    } else if (cur === "-h") {
      flags.help = true;
    } else {
      positionals.push(cur);
    }
  }
  return { positionals, flags, afterDash };
}

const BOOL_FLAGS = new Set(["json", "help", "mcp", "discover", "dry-run", "auto-supersede"]);

function pushFlag(flags: Record<string, string | boolean | string[]>, k: string, v: string): void {
  const prev = flags[k];
  if (prev === undefined) flags[k] = v;
  else if (Array.isArray(prev)) prev.push(v);
  else flags[k] = [String(prev), v];
}

const flagStr = (flags: ParsedArgs["flags"], k: string): string | undefined => {
  const v = flags[k];
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v[0];
  return undefined;
};

const flagList = (flags: ParsedArgs["flags"], k: string): string[] => {
  const v = flags[k];
  if (Array.isArray(v)) return v;
  if (typeof v === "string") return [v];
  return [];
};

async function readStreamText(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString("utf8");
}

const HELP = `Secondary Enterprise CLI - connect ANY terminal, script, or MCP host to your governed second brain.

Usage:
  secondary <command> [options]

Auth:
  login --url <url> --token <sec_pat_...>   Save scoped credentials (0600) after verifying /v1/me
  logout                                    Remove saved local credentials
  whoami                                    Show signed-in user, roles, and adaptive domain profile

Knowledge:
  brains [id]                               List admitted brains or inspect one brain
  search <query> [--brain <id>]             Search across admitted wikis (source-ACL filtered)
  read <brain> <pageId>                     Read a wiki page as clean Markdown
  ask "<question>" [--brain <id>] [--mcp]   Stream grounded answer (+ optional live MCP federation)
  push <brain> [file|-] --title "..."       Propose page/edit from file or stdin pipe (review-governed)
  export <brain> [--out <dir>]              Export admitted brain pages

Connect Anything (MCP Hub + Local Stdio):
  mcp list                                  List authorized external MCP servers
  mcp add <name> <url> [options]            Register an external MCP server (--scope, --brain, --token, --discover)
  mcp import-config <mcp.json> [--discover] Bulk-import Claude/Cursor/Windsurf/VS Code mcp.json
  mcp discover <connId>                     Run live MCP handshake + tool/resource discovery
  mcp call <connId> <tool> [--args '{}']    Invoke a tool (--store <brain> --title "..." to capture)
  mcp sync                                  Run all due scheduled capture recipes
  mcp serve                                 Run Secondary itself as a local stdio MCP server
  mcp bridge [--tool <t>] -- <cmd> [args]   Connect ANY local stdio MCP server (+ optional --store <brain>)

Hybrid Brain Memory (Hindsight TEMPR + Bi-Temporal + Mental Models):
  memory overview <brain>                   Show stats, mental models, observations, directives & entities
  memory retain <brain> "<text>" [options]  Retain fact/experience (--type world|experience --context "..." --auto-supersede)
  memory recall <brain> "<query>" [options] 4-way TEMPR recall (--as-of ISO --limit N)
  memory recall-all "<query>" [options]     Federated 4-way TEMPR recall across ALL admitted brains
  memory reflect <brain> "<query>"          Disposition-aware reflection over models, observations & recall
  memory causal <brain> <unitId> [--depth]  Trace upstream causes and downstream effects (multi-hop)
  memory timeline <brain> [--limit N]       Inspect full bi-temporal belief evolution (active, superseded, archived)
  memory conflicts <brain>                  List unresolved belief contradictions in a brain
  memory export <brain> [--format md|json]  Export portable source-ACL-filtered memory bundle (--out file)
  memory consolidate <brain>                Consolidate observations & refresh standing mental models
  memory model <brain> --name "..." --q "..." Define a standing auto-refreshed mental model
  memory directive <brain> "<rule>"         Add an always-on brain directive
  memory skill <brain> <id> [--out <file>]  Compile a memory into a portable .agents/skills SKILL.md

Agent Beacon (Cross-Harness Telemetry & AI Security):
  beacon sessions [--brain <id>]            List cross-harness sessions & OWASP LLM01 alerts
  beacon scan <runtime.jsonl|->             Dry-run Rust WASM threat scan on an agent trace
  beacon push <runtime.jsonl|-> --brain <id> Push session trace into a governed brain (scrubbed)

ExCom Decision Intelligence (Read-Only):
  excom brief [--focus all|risks|conflicts|decisions]   Portfolio health, exposure radar & conflicts
  excom stress-test "<proposal>" [--brains a,b]         Pre-mortem decision readiness simulator

Setup Snippets:
  setup <client> [--url <url>]              Print ready-to-paste config for:
                                            ${SETUP_CLIENTS.join(", ")}

Global flags:
  --url <url>      Override SECONDARY_URL
  --token <pat>    Override SECONDARY_TOKEN
  --json           Emit machine-readable JSON output
  --help, -h       Show help
`;

function resolveClient(parsed: ParsedArgs, rt: CliRuntime): SecondaryClient {
  const cfg = loadConfig(rt.configPath ?? defaultConfigPath());
  const url = flagStr(parsed.flags, "url") ?? cfg.url;
  const token = flagStr(parsed.flags, "token") ?? cfg.token;
  if (!url || !token) {
    throw new Error(
      "Not authenticated. Run `secondary login --url <url> --token <sec_pat_...>` or set SECONDARY_URL & SECONDARY_TOKEN.",
    );
  }
  return new SecondaryClient({ baseUrl: url, token, ...(rt.fetch ? { fetch: rt.fetch } : {}) });
}

export async function runCli(argv: readonly string[], rt: CliRuntime): Promise<number> {
  const parsed = parseArgs(argv);
  const asJson = parsed.flags.json === true;
  const cmd = parsed.positionals[0];
  const out = (s: string) => rt.stdout.write(`${s}\n`);
  const emitJson = (v: unknown) => rt.stdout.write(`${JSON.stringify(v, null, 2)}\n`);

  if (!cmd || parsed.flags.help === true) {
    rt.stdout.write(HELP);
    return 0;
  }

  try {
    // ---- setup (works even before login) ----
    if (cmd === "setup") {
      const target = (parsed.positionals[1] ?? "cli") as SetupClient;
      if (!(SETUP_CLIENTS as readonly string[]).includes(target)) {
        rt.stderr.write(`Unknown client "${target}". Choose one of: ${SETUP_CLIENTS.join(", ")}\n`);
        return 2;
      }
      const cfg = loadConfig(rt.configPath ?? defaultConfigPath());
      const apiUrl = flagStr(parsed.flags, "url") ?? cfg.url ?? "http://localhost:8787";
      const mcpUrl = flagStr(parsed.flags, "mcp-url") ?? `${apiUrl.replace(/\/+$/, "")}/mcp`;
      const snippet = generateClientSetup(target, {
        apiUrl,
        mcpUrl,
        ...(flagStr(parsed.flags, "handle") ? { handle: flagStr(parsed.flags, "handle") } : {}),
        ...(cfg.token ? { token: maskToken(cfg.token) } : {}),
      });
      if (asJson) emitJson(snippet);
      else {
        out(`# ${snippet.title} (${snippet.targetPath})`);
        out(snippet.instructions);
        out("");
        out(snippet.snippet);
      }
      return 0;
    }

    // ---- login / logout ----
    if (cmd === "login") {
      const url = flagStr(parsed.flags, "url") ?? process.env.SECONDARY_URL;
      const token = flagStr(parsed.flags, "token") ?? process.env.SECONDARY_TOKEN;
      if (!url || !token) {
        rt.stderr.write("Usage: secondary login --url <https://...> --token <sec_pat_...>\n");
        return 2;
      }
      const client = new SecondaryClient({
        baseUrl: url,
        token,
        ...(rt.fetch ? { fetch: rt.fetch } : {}),
      });
      const me = (await client.me()) as { principal?: { email?: string; roleIds?: string[] } };
      const email = me.principal?.email;
      saveConfig({ url, token, ...(email ? { email } : {}) }, rt.configPath ?? defaultConfigPath());
      if (asJson) {
        emitJson({
          ok: true,
          url,
          email,
          tokenHint: maskToken(token),
          roles: me.principal?.roleIds ?? [],
        });
      } else {
        out(
          `Signed in as ${email ?? "unknown"} (${(me.principal?.roleIds ?? []).join(", ") || "member"})`,
        );
        out(`Saved credentials (${maskToken(token)}) to ${rt.configPath ?? defaultConfigPath()}`);
      }
      return 0;
    }

    if (cmd === "logout") {
      const removed = clearConfig(rt.configPath ?? defaultConfigPath());
      if (asJson) emitJson({ ok: true, removed });
      else out(removed ? "Removed saved Secondary credentials." : "No saved credentials found.");
      return 0;
    }

    // ---- mcp bridge can inspect a local stdio server even without Secondary login (unless --store is set) ----
    if (cmd === "mcp" && parsed.positionals[1] === "bridge") {
      const targetCmd = parsed.afterDash[0] ?? flagStr(parsed.flags, "cmd");
      if (!targetCmd) {
        rt.stderr.write(
          "Usage: secondary mcp bridge [--tool <name>] [--args '{}'] [--store <brain> --title '...'] -- <command> [args...]\n",
        );
        return 2;
      }
      const cmdArgs = parsed.afterDash.length > 0 ? parsed.afterDash.slice(1) : [];
      const tool = flagStr(parsed.flags, "tool");
      const rawArgs = flagStr(parsed.flags, "args");
      let toolArgs: Record<string, unknown> = {};
      if (rawArgs) {
        const p = JSON.parse(rawArgs) as unknown;
        if (p && typeof p === "object" && !Array.isArray(p))
          toolArgs = p as Record<string, unknown>;
      }
      const res = await callLocalStdioMcp({
        command: targetCmd,
        args: cmdArgs,
        ...(tool ? { tool, toolArgs } : {}),
      });

      const storeBrain = flagStr(parsed.flags, "store");
      if (storeBrain) {
        if (!res.text?.trim()) throw new Error("Local stdio MCP returned no text to store");
        const client = resolveClient(parsed, rt);
        const title =
          flagStr(parsed.flags, "title") ?? `${res.serverInfo.name}: ${tool ?? "capture"}`;
        const pushed = await client.pushPage(storeBrain, {
          title,
          markdown: `# ${title}\n\nCaptured via \`secondary mcp bridge\` from **${res.serverInfo.name}** (\`${tool ?? "tool"}\`).\n\n${res.text}\n`,
          ...(flagStr(parsed.flags, "type") ? { type: flagStr(parsed.flags, "type") } : {}),
        });
        if (asJson) emitJson({ bridge: res, stored: pushed });
        else {
          out(
            `Stored output from ${res.serverInfo.name} -> brain "${storeBrain}" (${String(pushed.status ?? "candidate")})`,
          );
        }
        return 0;
      }

      if (asJson) emitJson(res);
      else if (res.tools) {
        out(`Connected to local stdio MCP "${res.serverInfo.name}" (${res.tools.length} tools):`);
        for (const t of res.tools)
          out(`  - ${t.name}${t.description ? `  (${t.description})` : ""}`);
      } else {
        out(res.text ?? "");
      }
      return 0;
    }

    // ---- all remaining commands require an authenticated SecondaryClient ----
    const client = resolveClient(parsed, rt);

    if (cmd === "whoami" || cmd === "status") {
      const [me, prof] = await Promise.all([client.me(), client.profile("en").catch(() => null)]);
      if (asJson) emitJson({ me, profile: prof });
      else {
        const p = (me.principal ?? {}) as { email?: string; roleIds?: string[] };
        out(`User:    ${p.email ?? "unknown"}`);
        out(`Roles:   ${(p.roleIds ?? []).join(", ") || "none"}`);
        if (prof) {
          out(
            `Domain:  ${String(prof.primaryDomain ?? "auto")}${prof.hybrid ? ` + ${String(prof.secondaryDomain ?? "")}` : ""}`,
          );
          out(
            `Brains:  ${String(prof.brainCount ?? 0)} admitted (${String(prof.totalPages ?? 0)} pages, ${String(prof.avgHealth ?? 0)}% avg health)`,
          );
        }
      }
      return 0;
    }

    if (cmd === "brains") {
      const id = parsed.positionals[1];
      if (id) {
        const b = await client.brain(id);
        if (asJson) emitJson(b);
        else {
          out(`${String(b.name ?? id)} (${id})`);
          const pages = Array.isArray(b.pages) ? (b.pages as Record<string, unknown>[]) : [];
          out(`Pages: ${pages.length}`);
          for (const pg of pages.slice(0, 25)) {
            out(`  - [${String(pg.type ?? "topic")}] ${String(pg.id)}  ${String(pg.title ?? "")}`);
          }
        }
        return 0;
      }
      const res = await client.brains();
      if (asJson) emitJson(res);
      else {
        for (const b of res.brains ?? []) {
          out(
            `${String(b.id).padEnd(20)} ${String(b.type ?? "").padEnd(10)} ${String(b.role ?? "").padEnd(12)} ${String(b.name ?? "")}`,
          );
        }
      }
      return 0;
    }

    if (cmd === "search") {
      const qText = parsed.positionals.slice(1).join(" ").trim();
      if (!qText) {
        rt.stderr.write("Usage: secondary search <query> [--brain <id>]\n");
        return 2;
      }
      const ws = flagStr(parsed.flags, "brain") ?? "all";
      const res = await client.search(qText, ws);
      if (asJson) emitJson(res);
      else {
        const hits = Array.isArray(res.results) ? (res.results as Record<string, unknown>[]) : [];
        if (!hits.length) out("No readable results found.");
        for (const h of hits) {
          out(
            `- [${String(h.workspace ?? ws)}/${String(h.pageId ?? h.id ?? "")}] ${String(h.title ?? "")}`,
          );
        }
      }
      return 0;
    }

    if (cmd === "read") {
      const ws = parsed.positionals[1];
      const pageId = parsed.positionals[2];
      if (!ws || !pageId) {
        rt.stderr.write("Usage: secondary read <brain> <pageId>\n");
        return 2;
      }
      const page = await client.readPage(ws, pageId);
      if (asJson) emitJson(page);
      else out(String(page.markdown ?? page.body ?? JSON.stringify(page, null, 2)));
      return 0;
    }

    if (cmd === "ask") {
      const question = parsed.positionals.slice(1).join(" ").trim();
      if (!question) {
        rt.stderr.write('Usage: secondary ask "<question>" [--brain <id>] [--mcp]\n');
        return 2;
      }
      const brain = flagStr(parsed.flags, "brain");
      const includeMcp = parsed.flags.mcp === true;
      const res = await client.ask(question, {
        ...(brain ? { brain } : {}),
        includeMcp,
        ...(!asJson ? { onDelta: (chunk) => rt.stdout.write(chunk) } : {}),
      });
      if (asJson) emitJson(res);
      else {
        rt.stdout.write("\n");
        if (res.citations.length) {
          out("\nSources:");
          for (const c of res.citations) {
            out(
              `  - ${String(c.title ?? c.pageId ?? c.id ?? "")} (${String(c.workspace ?? c.brain ?? "")})`,
            );
          }
        }
        if (res.mcpCitations.length) {
          out("\nLive External MCP Context:");
          for (const m of res.mcpCitations) {
            out(
              `  - [${String(m.connectionName ?? "")} · ${String(m.tool ?? "")}] ${String(m.excerpt ?? "")}`,
            );
          }
        }
      }
      return 0;
    }

    if (cmd === "push") {
      const brainId = parsed.positionals[1];
      const fileArg = parsed.positionals[2];
      if (!brainId) {
        rt.stderr.write(
          'Usage: secondary push <brain> [file|-] --title "..." [--type topic] [--page <id>]\n',
        );
        return 2;
      }
      const markdown =
        fileArg && fileArg !== "-" ? readFileSync(fileArg, "utf8") : await readStreamText(rt.stdin);
      if (!markdown.trim()) {
        rt.stderr.write("No content provided (pass a file path or pipe content on stdin).\n");
        return 2;
      }
      const pageId = flagStr(parsed.flags, "page");
      let res: Record<string, unknown>;
      if (pageId) {
        res = await client.pushChange(brainId, {
          pageId,
          markdown,
          ...(flagStr(parsed.flags, "rationale")
            ? { rationale: flagStr(parsed.flags, "rationale") }
            : {}),
        });
      } else {
        const title =
          flagStr(parsed.flags, "title") ??
          markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ??
          (fileArg && fileArg !== "-" ? fileArg.replace(/\.[^.]+$/, "") : "");
        if (!title) {
          rt.stderr.write("Provide --title or start the Markdown with `# Heading`.\n");
          return 2;
        }
        res = await client.pushPage(brainId, {
          title,
          markdown,
          ...(flagStr(parsed.flags, "type") ? { type: flagStr(parsed.flags, "type") } : {}),
        });
      }
      if (asJson) emitJson(res);
      else {
        out(
          `Queued in "${brainId}": page=${String(res.pageId ?? "")} status=${String(res.status ?? "candidate")} proposal=${String(res.proposalId ?? "")}`,
        );
      }
      return 0;
    }

    if (cmd === "export") {
      const target = parsed.positionals[1] ?? "me";
      const outDir = flagStr(parsed.flags, "out");
      const data = await client.exportBrain(target);
      if (outDir) {
        mkdirSync(outDir, { recursive: true });
        const files = Array.isArray(data.files)
          ? (data.files as { path?: string; content?: string }[])
          : [];
        for (const f of files) {
          if (!f.path || typeof f.content !== "string") continue;
          const safeName = f.path.replace(/^\/+/, "").replace(/\.\./g, "_");
          const dest = join(outDir, safeName);
          mkdirSync(join(dest, ".."), { recursive: true });
          writeFileSync(dest, f.content, "utf8");
        }
        if (asJson) emitJson({ ok: true, target, outDir, count: files.length });
        else out(`Exported ${files.length} files from "${target}" into ${outDir}`);
        return 0;
      }
      if (asJson) emitJson(data);
      else out(JSON.stringify(data, null, 2));
      return 0;
    }

    if (cmd === "mcp") {
      const sub = parsed.positionals[1];
      if (sub === "serve") {
        await runStdioMcpServer(client, { input: rt.stdin, output: rt.stdout });
        return 0;
      }
      if (sub === "list") {
        const res = await client.mcpList();
        if (asJson) emitJson(res);
        else {
          for (const c of res.connections ?? []) {
            const tools = Array.isArray(c.discoveredTools) ? c.discoveredTools.length : 0;
            out(
              `${String(c.id).padEnd(18)} ${String(c.scope ?? "").padEnd(10)} ${String(c.lastStatus ?? "").padEnd(8)} ${String(tools).padStart(3)} tools  ${String(c.name ?? "")} (${String(c.url ?? "")})`,
            );
          }
        }
        return 0;
      }
      if (sub === "add") {
        const name = parsed.positionals[2];
        const url = parsed.positionals[3];
        if (!name || !url) {
          rt.stderr.write(
            "Usage: secondary mcp add <name> <url> [--scope personal|brain|tenant] [--brain <id>] [--token <secret>] [--header K:V] [--discover]\n",
          );
          return 2;
        }
        const scope = flagStr(parsed.flags, "scope") ?? "personal";
        const brains = flagList(parsed.flags, "brain");
        const bearer = flagStr(parsed.flags, "token");
        const headers = flagList(parsed.flags, "header");
        let authType = flagStr(parsed.flags, "auth") ?? "none";
        let credentials: Record<string, unknown> | undefined;
        const authMeta: Record<string, string> = {};
        if (bearer) {
          authType = "bearer";
          credentials = { token: bearer };
        } else if (headers.length > 0) {
          const map: Record<string, string> = {};
          for (const h of headers) {
            const idx = h.indexOf(":");
            if (idx > 0) map[h.slice(0, idx).trim()] = h.slice(idx + 1).trim();
          }
          authType = "custom_headers";
          credentials = { headers: map };
        }
        const created = await client.mcpAdd({
          name,
          url,
          scope,
          ...(brains.length ? { targetBrains: brains } : {}),
          authType,
          authMeta,
          ...(credentials ? { credentials } : {}),
        });
        const conn = (created.connection ?? {}) as { id?: string };
        let discovered: unknown = null;
        if (parsed.flags.discover === true && conn.id) {
          discovered = await client.mcpDiscover(conn.id);
        }
        if (asJson) emitJson({ created, ...(discovered ? { discovered } : {}) });
        else out(`Registered MCP connector "${name}" (${conn.id ?? "ok"})`);
        return 0;
      }
      if (sub === "import-config") {
        const filePath = parsed.positionals[2];
        if (!filePath) {
          rt.stderr.write(
            "Usage: secondary mcp import-config <path/to/mcp.json> [--scope personal|brain] [--brain <id>] [--discover] [--dry-run]\n",
          );
          return 2;
        }
        const raw =
          filePath === "-" ? await readStreamText(rt.stdin) : readFileSync(filePath, "utf8");
        const parsedCfg = parseMcpConfigInput(raw);
        const dryRun = parsed.flags["dry-run"] === true;
        const scope = flagStr(parsed.flags, "scope") ?? "personal";
        const brains = flagList(parsed.flags, "brain");
        const imported: unknown[] = [];
        const stdio: unknown[] = [];
        const failed: { name: string; error: string }[] = [];

        for (const srv of parsedCfg.servers) {
          if (srv.kind === "stdio") {
            stdio.push(srv);
            continue;
          }
          if (dryRun) {
            imported.push({ name: srv.name, url: srv.url, authType: srv.authType, dryRun: true });
            continue;
          }
          try {
            const res = await client.mcpAdd({
              name: srv.name,
              url: srv.url,
              scope,
              ...(brains.length ? { targetBrains: brains } : {}),
              authType: srv.authType,
              authMeta: srv.authMeta,
              ...(srv.credentials ? { credentials: srv.credentials } : {}),
            });
            const cid = (res.connection as { id?: string } | undefined)?.id;
            if (parsed.flags.discover === true && cid) {
              await client.mcpDiscover(cid).catch(() => null);
            }
            imported.push({ name: srv.name, id: cid, url: srv.url });
          } catch (e) {
            failed.push({ name: srv.name, error: e instanceof Error ? e.message : String(e) });
          }
        }
        const summary = { imported, stdio, failed, warnings: parsedCfg.warnings };
        if (asJson) emitJson(summary);
        else {
          out(`Imported ${imported.length} HTTP MCP server(s)${dryRun ? " (dry-run)" : ""}.`);
          if (stdio.length) {
            out(
              `\nFound ${stdio.length} local stdio MCP server(s) - run with \`secondary mcp bridge\`:`,
            );
            for (const s of stdio as { name: string; bridgeCommand: string }[]) {
              out(`  - ${s.name}: ${s.bridgeCommand}`);
            }
          }
          if (failed.length) {
            out(`\nFailed (${failed.length}):`);
            for (const f of failed) out(`  - ${f.name}: ${f.error}`);
          }
        }
        return failed.length > 0 ? 1 : 0;
      }
      if (sub === "discover") {
        const cid = parsed.positionals[2];
        if (!cid) {
          rt.stderr.write("Usage: secondary mcp discover <connId>\n");
          return 2;
        }
        const res = await client.mcpDiscover(cid);
        if (asJson) emitJson(res);
        else out(`Discovered ${cid} (${String(res.latencyMs ?? 0)} ms)`);
        return 0;
      }
      if (sub === "call") {
        const cid = parsed.positionals[2];
        const tool = parsed.positionals[3];
        if (!cid || !tool) {
          rt.stderr.write(
            "Usage: secondary mcp call <connId> <tool> [--args '{}'] [--store <brain> --title '...']\n",
          );
          return 2;
        }
        const rawArgs = flagStr(parsed.flags, "args");
        let args: Record<string, unknown> = {};
        if (rawArgs) {
          const p = JSON.parse(rawArgs) as unknown;
          if (p && typeof p === "object" && !Array.isArray(p)) args = p as Record<string, unknown>;
        }
        const storeBrain = flagStr(parsed.flags, "store");
        if (storeBrain) {
          const stored = await client.mcpStore(cid, {
            kind: "tool",
            tool,
            arguments: args,
            targetBrain: storeBrain,
            title: flagStr(parsed.flags, "title") ?? tool,
            ...(flagStr(parsed.flags, "type") ? { pageType: flagStr(parsed.flags, "type") } : {}),
          });
          if (asJson) emitJson(stored);
          else out(`Stored ${tool} -> ${storeBrain} (${String(stored.status ?? "candidate")})`);
          return 0;
        }
        const res = await client.mcpInvoke(cid, { kind: "tool", tool, arguments: args });
        if (asJson) emitJson(res);
        else out(String(res.text ?? ""));
        return 0;
      }
      if (sub === "sync") {
        const res = await client.mcpSyncDue();
        if (asJson) emitJson(res);
        else
          out(
            `Synced due recipes: processed=${String(res.processed ?? 0)} succeeded=${String(res.succeeded ?? 0)} skipped=${String(res.skipped ?? 0)} failed=${String(res.failed ?? 0)}`,
          );
        return 0;
      }
      rt.stderr.write(`Unknown mcp subcommand "${sub ?? ""}". Run \`secondary --help\`.\n`);
      return 2;
    }

    if (cmd === "memory") {
      const sub = parsed.positionals[1];
      if (sub === "recall-all") {
        const query = parsed.positionals.slice(2).join(" ").trim();
        if (!query) {
          rt.stderr.write(
            'Usage: secondary memory recall-all "<query>" [--brains a,b] [--as-of ISO] [--limit N]\n',
          );
          return 2;
        }
        const brainsFlag = flagStr(parsed.flags, "brains");
        const limStr = flagStr(parsed.flags, "limit");
        const res = await client.memoryRecallAll({
          query,
          ...(brainsFlag
            ? {
                brains: brainsFlag
                  .split(",")
                  .map((x) => x.trim())
                  .filter(Boolean),
              }
            : {}),
          ...(flagStr(parsed.flags, "as-of") ? { asOf: flagStr(parsed.flags, "as-of") } : {}),
          ...(limStr ? { limit: Number(limStr) } : {}),
        });
        if (asJson) emitJson(res);
        else {
          const results = (res.results ?? []) as {
            brainName?: string;
            brainId?: string;
            unit?: { bankType?: string; text?: string; proofCount?: number };
            ranks?: Record<string, number>;
          }[];
          if (!results.length) out("No matching memories across admitted brains.");
          for (const item of results) {
            const arms = Object.keys(item.ranks ?? {}).join("+");
            out(
              `- [${String(item.brainName ?? item.brainId ?? "")} | ${String(item.unit?.bankType ?? "world")} | proof:${String(item.unit?.proofCount ?? 1)} | ${arms}] ${String(item.unit?.text ?? "")}`,
            );
          }
        }
        return 0;
      }

      const brain = parsed.positionals[2];
      if (!sub || !brain) {
        rt.stderr.write(
          "Usage: secondary memory <overview|retain|recall|recall-all|reflect|causal|timeline|conflicts|export|consolidate|model|directive> <brain> ...\n",
        );
        return 2;
      }
      if (sub === "overview") {
        const res = await client.memoryOverview(brain);
        if (asJson) emitJson(res);
        else {
          const stats = (res.stats ?? {}) as {
            counts?: Record<string, number>;
            entities?: number;
            links?: number;
          };
          const c = stats.counts ?? {};
          out(
            `Brain ${brain} memory: world=${c.world ?? 0} experience=${c.experience ?? 0} observations=${c.observation ?? 0} mental_models=${c.mental_model ?? 0} directives=${c.directive ?? 0} entities=${stats.entities ?? 0} links=${stats.links ?? 0}`,
          );
        }
        return 0;
      }
      if (sub === "timeline") {
        const limStr = flagStr(parsed.flags, "limit");
        const res = await client.memoryTimeline(brain, limStr ? Number(limStr) : 80);
        if (asJson) emitJson(res);
        else {
          const items = (res.items ?? []) as {
            id: string;
            status: string;
            bankType: string;
            recordedAt: string;
            text: string;
          }[];
          if (!items.length) out("No memory timeline entries yet.");
          for (const it of items) {
            out(
              `- [${it.recordedAt.slice(0, 10)} | ${it.status} | ${it.bankType} | ${it.id}] ${it.text}`,
            );
          }
        }
        return 0;
      }
      if (sub === "conflicts") {
        const res = await client.memoryConflicts(brain);
        if (asJson) emitJson(res);
        else {
          const list = (res.conflicts ?? []) as {
            reason: string;
            newer: { id: string; text: string };
            older: { id: string; text: string };
          }[];
          if (!list.length) out("No active memory contradictions detected.");
          for (const c of list) {
            out(`! ${c.reason}`);
            out(`  Newer [${c.newer.id}]: ${c.newer.text}`);
            out(`  Older [${c.older.id}]: ${c.older.text}`);
          }
        }
        return 0;
      }
      if (sub === "export") {
        const format = flagStr(parsed.flags, "format") === "json" ? "json" : "md";
        const [ov, tl] = await Promise.all([
          client.memoryOverview(brain),
          client.memoryTimeline(brain, 200),
        ]);
        const payload =
          format === "json" || asJson
            ? JSON.stringify({ brainId: brain, overview: ov, timeline: tl }, null, 2)
            : [
                `# Brain Memory Export: ${String(tl.brainName ?? brain)}`,
                "",
                ...(
                  (tl.items ?? []) as {
                    id: string;
                    status: string;
                    bankType: string;
                    recordedAt: string;
                    text: string;
                    proofCount?: number;
                  }[]
                ).map(
                  (u) =>
                    `- **${u.bankType}** (${u.status}, ${u.recordedAt.slice(0, 10)}, proof:${u.proofCount ?? 1}, \`${u.id}\`): ${u.text}`,
                ),
              ].join("\n");
        const outPath = flagStr(parsed.flags, "out");
        if (outPath) {
          writeFileSync(outPath, `${payload}\n`, "utf8");
          out(`Exported memory bundle for ${brain} to ${outPath}`);
        } else {
          out(payload);
        }
        return 0;
      }
      if (sub === "retain") {
        const contentArg = parsed.positionals.slice(3).join(" ").trim();
        const content =
          contentArg && contentArg !== "-"
            ? contentArg
            : rt.isTTY
              ? ""
              : (await readStreamText(rt.stdin)).trim();
        if (!content) {
          rt.stderr.write(
            'Usage: secondary memory retain <brain> "<text>" [--type world|experience]\n',
          );
          return 2;
        }
        const res = await client.memoryRetain(brain, {
          content,
          ...(flagStr(parsed.flags, "type") ? { type: flagStr(parsed.flags, "type") } : {}),
          ...(flagStr(parsed.flags, "context")
            ? { context: flagStr(parsed.flags, "context") }
            : {}),
          ...(flagStr(parsed.flags, "timestamp")
            ? { timestamp: flagStr(parsed.flags, "timestamp") }
            : {}),
          ...(parsed.flags["auto-supersede"] === true ? { autoSupersede: true } : {}),
        });
        if (asJson) emitJson(res);
        else {
          const u = (res.unit ?? {}) as { id?: string; bankType?: string };
          const conflicts = Array.isArray(res.conflicts) ? res.conflicts.length : 0;
          out(
            `Retained ${String(u.id ?? "")} (${String(u.bankType ?? "world")}) | entities: ${((res.entities as string[]) ?? []).join(", ") || "none"} | links: ${String(res.linksCreated ?? 0)}${conflicts ? ` | conflicts: ${conflicts}` : ""}`,
          );
        }
        return 0;
      }
      if (sub === "causal") {
        const unitId = parsed.positionals[3];
        if (!unitId) {
          rt.stderr.write("Usage: secondary memory causal <brain> <unitId> [--depth N]\n");
          return 2;
        }
        const depthRaw = flagStr(parsed.flags, "depth");
        const res = await client.memoryCausal(brain, unitId, depthRaw ? Number(depthRaw) : 3);
        if (asJson) emitJson(res);
        else {
          const root = (res.root ?? {}) as { id?: string; text?: string };
          const up = (res.upstream ?? []) as {
            depth: number;
            relation: string;
            unit: { id: string; text: string };
          }[];
          const down = (res.downstream ?? []) as {
            depth: number;
            relation: string;
            unit: { id: string; text: string };
          }[];
          out(`Root [${String(root.id ?? unitId)}]: ${String(root.text ?? "")}`);
          if (up.length) {
            out("\nUpstream causes / history:");
            for (const n of up) {
              out(`  <- hop ${n.depth} (${n.relation}) [${n.unit.id}]: ${n.unit.text}`);
            }
          }
          if (down.length) {
            out("\nDownstream effects:");
            for (const n of down) {
              out(`  -> hop ${n.depth} (${n.relation}) [${n.unit.id}]: ${n.unit.text}`);
            }
          }
        }
        return 0;
      }
      if (sub === "recall") {
        const query = parsed.positionals.slice(3).join(" ").trim();
        if (!query) {
          rt.stderr.write(
            'Usage: secondary memory recall <brain> "<query>" [--as-of ISO] [--limit N]\n',
          );
          return 2;
        }
        const limStr = flagStr(parsed.flags, "limit");
        const res = await client.memoryRecall(brain, {
          query,
          ...(flagStr(parsed.flags, "as-of") ? { asOf: flagStr(parsed.flags, "as-of") } : {}),
          ...(limStr ? { limit: Number(limStr) } : {}),
        });
        if (asJson) emitJson(res);
        else {
          const results = (res.results ?? []) as {
            unit?: { bankType?: string; text?: string; proofCount?: number };
            ranks?: Record<string, number>;
          }[];
          if (!results.length) out("No matching memories.");
          for (const item of results) {
            const arms = Object.keys(item.ranks ?? {}).join("+");
            out(
              `- [${String(item.unit?.bankType ?? "world")} | proof:${String(item.unit?.proofCount ?? 1)} | ${arms}] ${String(item.unit?.text ?? "")}`,
            );
          }
        }
        return 0;
      }
      if (sub === "reflect") {
        const query = parsed.positionals.slice(3).join(" ").trim();
        if (!query) {
          rt.stderr.write('Usage: secondary memory reflect <brain> "<query>"\n');
          return 2;
        }
        const res = await client.memoryReflect(brain, {
          query,
          ...(flagStr(parsed.flags, "as-of") ? { asOf: flagStr(parsed.flags, "as-of") } : {}),
        });
        if (asJson) emitJson(res);
        else out(String(res.answer ?? ""));
        return 0;
      }
      if (sub === "consolidate") {
        const res = await client.memoryConsolidate(brain);
        if (asJson) emitJson(res);
        else
          out(
            `Consolidated ${brain}: created=${String(res.observationsCreated ?? 0)} refined=${String(res.observationsRefined ?? 0)} mental_models=${String(res.mentalModelsRefreshed ?? 0)}`,
          );
        return 0;
      }
      if (sub === "model") {
        const name = flagStr(parsed.flags, "name");
        const q = flagStr(parsed.flags, "q") ?? flagStr(parsed.flags, "question");
        if (!name || !q) {
          rt.stderr.write('Usage: secondary memory model <brain> --name "..." --q "..."\n');
          return 2;
        }
        const res = await client.memoryAddMentalModel(brain, { name, question: q });
        if (asJson) emitJson(res);
        else out(`Mental model "${name}" created and hydrated.`);
        return 0;
      }
      if (sub === "directive") {
        const rule = parsed.positionals.slice(3).join(" ").trim();
        if (!rule) {
          rt.stderr.write('Usage: secondary memory directive <brain> "<rule>"\n');
          return 2;
        }
        const res = await client.memoryAddDirective(brain, {
          text: rule,
          ...(flagStr(parsed.flags, "title") ? { title: flagStr(parsed.flags, "title") } : {}),
        });
        if (asJson) emitJson(res);
        else out("Directive saved.");
        return 0;
      }
      if (sub === "skill") {
        const memoryId = parsed.positionals[3];
        if (!memoryId) {
          rt.stderr.write(
            "Usage: secondary memory skill <brain> <memoryId> [--out .agents/skills/<slug>/SKILL.md]\n",
          );
          return 2;
        }
        const res = await client.beaconSkill(brain, memoryId);
        if (asJson) emitJson(res);
        else {
          const content = String(res.content ?? "");
          const outPath = flagStr(parsed.flags, "out");
          if (outPath) {
            const dir = outPath.includes("/") ? outPath.slice(0, outPath.lastIndexOf("/")) : ".";
            if (dir && dir !== ".") mkdirSync(dir, { recursive: true });
            writeFileSync(outPath, `${content}\n`, "utf8");
            out(`Exported Agent Skill to ${outPath} (${String(res.slug ?? memoryId)})`);
          } else {
            out(content);
          }
        }
        return 0;
      }
      rt.stderr.write(`Unknown memory subcommand "${sub}". Run \`secondary --help\`.\n`);
      return 2;
    }

    if (cmd === "beacon") {
      const sub = parsed.positionals[1];
      if (sub === "sessions" || sub === "overview" || !sub) {
        const brain = flagStr(parsed.flags, "brain");
        const limStr = flagStr(parsed.flags, "limit");
        const res = brain
          ? await client.beaconSessions(brain, limStr ? Number(limStr) : 30)
          : await client.beaconOverview();
        if (asJson) emitJson(res);
        else {
          const sessions = (res.sessions ?? []) as {
            sessionId: string;
            harness: string;
            title: string;
            brainId?: string;
            eventCount: number;
            findingCount: number;
          }[];
          if (!sessions.length) out("No Agent Beacon sessions recorded yet.");
          for (const s of sessions) {
            const scope = s.brainId ? `${s.brainId} | ` : "";
            const alerts = s.findingCount ? ` | alerts:${s.findingCount}` : "";
            out(
              `- [${scope}${s.harness} | ${s.sessionId}] ${s.title} (${s.eventCount} events${alerts})`,
            );
          }
        }
        return 0;
      }
      if (sub === "scan") {
        const filePath = parsed.positionals[2];
        if (!filePath) {
          rt.stderr.write("Usage: secondary beacon scan <runtime.jsonl|events.json|->\n");
          return 2;
        }
        const raw =
          filePath === "-" ? await readStreamText(rt.stdin) : readFileSync(filePath, "utf8");
        const res = await client.beaconScan({ jsonl: raw });
        if (asJson) emitJson(res);
        else {
          const findings = (res.findings ?? []) as {
            severity: string;
            ruleId: string;
            title: string;
          }[];
          out(
            `Scanned ${String(res.eventsScanned ?? 0)} event(s) (rustWasm=${String(res.rustWasm ?? false)}): ${findings.length} threat finding(s).`,
          );
          for (const f of findings) {
            out(`  [${f.severity.toUpperCase()}] ${f.ruleId}: ${f.title}`);
          }
        }
        return 0;
      }
      if (sub === "push") {
        const filePath = parsed.positionals[2];
        const brain = flagStr(parsed.flags, "brain") ?? "me";
        if (!filePath) {
          rt.stderr.write(
            "Usage: secondary beacon push <runtime.jsonl|events.json|-> [--brain <id>] [--harness <name>] [--title '...']\n",
          );
          return 2;
        }
        const raw =
          filePath === "-" ? await readStreamText(rt.stdin) : readFileSync(filePath, "utf8");
        const res = await client.beaconIngest(brain, {
          jsonl: raw,
          ...(flagStr(parsed.flags, "session")
            ? { sessionId: flagStr(parsed.flags, "session") }
            : {}),
          ...(flagStr(parsed.flags, "harness")
            ? { harness: flagStr(parsed.flags, "harness") }
            : {}),
          ...(flagStr(parsed.flags, "title") ? { title: flagStr(parsed.flags, "title") } : {}),
          ...(flagStr(parsed.flags, "repo") ? { repository: flagStr(parsed.flags, "repo") } : {}),
          ...(flagStr(parsed.flags, "branch") ? { branch: flagStr(parsed.flags, "branch") } : {}),
        });
        if (asJson) emitJson(res);
        else {
          const ses = (res.session ?? {}) as { sessionId?: string; findingCount?: number };
          out(
            `Pushed ${String(res.eventsIngested ?? 0)} Beacon event(s) to ${brain} (session=${String(ses.sessionId ?? "")}, findings=${String(ses.findingCount ?? 0)})`,
          );
        }
        return 0;
      }
      rt.stderr.write(
        "Usage: secondary beacon <sessions|scan|push> [file] [--brain <id>] [--harness <name>]\n",
      );
      return 2;
    }

    if (cmd === "excom") {
      const sub = parsed.positionals[1];
      if (sub === "brief") {
        const focus = flagStr(parsed.flags, "focus");
        const limStr = flagStr(parsed.flags, "limit");
        const res = await client.excomBrief({
          ...(focus ? { focus } : {}),
          ...(limStr ? { limit: Number(limStr) } : {}),
        });
        if (asJson) emitJson(res);
        else {
          const k = (res.kpis ?? {}) as Record<string, number>;
          out(
            `ExCom Brief: health=${k.portfolioHealth ?? 0}% brains=${k.brainsCount ?? 0} exposed=${k.exposedBrains ?? 0} risks=${k.openRisks ?? 0} conflicts=${k.truthConflicts ?? 0} decisions=${k.decisionsTracked ?? 0} (drift=${k.driftingDecisions ?? 0}) gaps=${k.knowledgeGaps ?? 0}`,
          );
          const radar = (res.exposureRadar ?? []) as {
            brainName: string;
            exposureScore: number;
            severity: string;
            reasons: string[];
          }[];
          if (radar.length) {
            out("\nTop Exposure Radar:");
            for (const r of radar.slice(0, 5)) {
              out(
                `  - ${r.brainName} [${r.severity.toUpperCase()} ${r.exposureScore}/100]: ${r.reasons.join(", ")}`,
              );
            }
          }
        }
        return 0;
      }
      if (sub === "stress-test") {
        const proposal = parsed.positionals.slice(2).join(" ").trim();
        if (!proposal) {
          rt.stderr.write(
            'Usage: secondary excom stress-test "<proposal>" [--brains a,b] [--as-of ISO]\n',
          );
          return 2;
        }
        const brainsFlag = flagStr(parsed.flags, "brains");
        const res = await client.excomStressTest({
          proposal,
          ...(brainsFlag
            ? {
                brainIds: brainsFlag
                  .split(",")
                  .map((x) => x.trim())
                  .filter(Boolean),
              }
            : {}),
          ...(flagStr(parsed.flags, "as-of") ? { asOf: flagStr(parsed.flags, "as-of") } : {}),
        });
        if (asJson) emitJson(res);
        else {
          out(
            `Verdict: ${String(res.verdict ?? "caution").toUpperCase()} (confidence ${String(res.confidence ?? 0)}%)`,
          );
          out(String(res.summary ?? ""));
          const conflicts = (res.conflicts ?? []) as {
            brainName: string;
            reason: string;
            text: string;
          }[];
          if (conflicts.length) {
            out(`\nConflicting Memories (${conflicts.length}):`);
            for (const c of conflicts) out(`  - [${c.brainName} | ${c.reason}] ${c.text}`);
          }
          const steps = (res.recommendedNextSteps ?? []) as string[];
          if (steps.length) {
            out("\nRecommended Next Steps:");
            for (const s of steps) out(`  - ${s}`);
          }
        }
        return 0;
      }
      rt.stderr.write(
        'Usage: secondary excom <brief|stress-test> [--focus all|risks|conflicts|decisions] ["<proposal>"]\n',
      );
      return 2;
    }

    rt.stderr.write(`Unknown command "${cmd}". Run \`secondary --help\`.\n`);
    return 2;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (asJson) emitJson({ ok: false, error: msg });
    else rt.stderr.write(`Error: ${msg}\n`);
    return 1;
  }
}
