import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  callLocalStdioMcp,
  generateClientSetup,
  handleStdioRpcMessage,
  loadConfig,
  maskToken,
  parseMcpConfigInput,
  runCli,
  runStdioMcpServer,
  SECONDARY_STDIO_TOOLS,
  SETUP_CLIENTS,
  SecondaryClient,
  saveConfig,
} from "../src/index.ts";

const temps: string[] = [];
const makeTmp = () => {
  const dir = mkdtempSync(join(tmpdir(), "secondary-cli-test-"));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseMcpConfigInput (Universal mcp.json & URL parser)", () => {
  it("parses Claude Desktop / Cursor mcpServers, VS Code servers, bare URLs, auth headers, and local stdio entries", () => {
    const bare = parseMcpConfigInput("https://mcp.linear.app/mcp");
    expect(bare.servers).toHaveLength(1);
    expect(bare.servers[0]).toMatchObject({
      kind: "http",
      url: "https://mcp.linear.app/mcp",
      authType: "none",
    });

    const cursorJson = JSON.stringify({
      mcpServers: {
        salesforce: {
          url: "https://sf.example.com/mcp",
          headers: { Authorization: "Bearer sf_live_123456" },
        },
        jira: {
          url: "https://jira.example.com/mcp",
          headers: { "X-API-Key": "jk_999" },
        },
        custom: {
          url: "https://custom.example.com/mcp",
          headers: { "X-Org": "mantu", "X-Key": "k1" },
        },
        filesystem: {
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem", "/workspace"],
          env: { ALLOWED_ROOT: "/workspace" },
        },
      },
    });
    const parsed = parseMcpConfigInput(cursorJson);
    expect(parsed.warnings).toHaveLength(0);
    expect(parsed.servers).toHaveLength(4);
    expect(parsed.servers[0]).toMatchObject({
      kind: "http",
      name: "salesforce",
      authType: "bearer",
      credentials: { token: "sf_live_123456" },
    });
    expect(parsed.servers[1]).toMatchObject({
      kind: "http",
      name: "jira",
      authType: "api_key",
      authMeta: { headerName: "X-API-Key" },
      credentials: { apiKey: "jk_999" },
    });
    expect(parsed.servers[2]).toMatchObject({
      kind: "http",
      name: "custom",
      authType: "custom_headers",
    });
    expect(parsed.servers[3]).toMatchObject({
      kind: "stdio",
      name: "filesystem",
      command: "npx",
      envKeys: ["ALLOWED_ROOT"],
    });
    if (parsed.servers[3]?.kind === "stdio") {
      expect(parsed.servers[3].bridgeCommand).toContain("secondary mcp bridge -- npx -y");
    }

    const vsCodeJson = JSON.stringify({
      servers: { github: { url: "https://api.githubcopilot.com/mcp/" } },
    });
    const parsedVs = parseMcpConfigInput(vsCodeJson);
    expect(parsedVs.servers).toHaveLength(1);
    expect(parsedVs.servers[0]?.name).toBe("github");
  });
});

describe("generateClientSetup (10-client setup generator)", () => {
  it("generates ready-to-paste snippets for every supported AI host, IDE, and CLI", () => {
    for (const c of SETUP_CLIENTS) {
      const s = generateClientSetup(c, {
        apiUrl: "https://brain.example.com",
        mcpUrl: "https://mcp.example.com/mcp",
        handle: "alice",
      });
      expect(s.title.length).toBeGreaterThan(2);
      expect(s.snippet.length).toBeGreaterThan(10);
      if (
        c === "cursor" ||
        c === "claude-desktop" ||
        c === "windsurf" ||
        c === "vscode" ||
        c === "gemini"
      ) {
        // Every IDE snippet must be valid JSON
        expect(() => JSON.parse(s.snippet)).not.toThrow();
      }
    }
  });
});

describe("SecondaryClient + Bidirectional MCP Stdio Server & Bridge", () => {
  it("handles SSE ask streams, stdio MCP initialize/tools/list/tools/call, and real local stdio MCP bridge", async () => {
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get("Authorization");
      if (auth !== "Bearer sec_pat_tenant_test.0123456789abcdef0123456789abcdef0123456789abcdef") {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }
      if (url.endsWith("/v1/me")) {
        return Response.json({ principal: { email: "alice@example.com", roleIds: ["head_bid"] } });
      }
      if (url.endsWith("/v1/brains")) {
        return Response.json({
          brains: [{ id: "c_bid", name: "Bid & Pre-sales", type: "team", role: "steward" }],
        });
      }
      if (url.includes("/v1/wiki/all/search")) {
        return Response.json({
          results: [{ workspace: "c_bid", pageId: "pricing", title: "Pricing Model" }],
        });
      }
      if (url.endsWith("/v1/brains/c_bid/push/page")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { title?: string };
        return Response.json(
          {
            ok: true,
            pageId: "piped-note",
            proposalId: "pr_1",
            status: "candidate",
            title: body.title,
          },
          { status: 201 },
        );
      }
      if (url.endsWith("/v1/ask")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { q?: string };
        if (!body.q) return Response.json({ error: "invalid_query" }, { status: 400 });
        const sse = [
          'event: delta\ndata: {"text":"Pricing is tiered "}\n\n',
          'event: delta\ndata: {"text":"by enterprise seats."}\n\n',
          'event: memory_citation\ndata: {"id":"mem_1","workspaceId":"c_bid","brainLabel":"Bid","bankType":"observation","text":"Enterprise tier starts at 100 seats","proofCount":2}\n\n',
          'event: mcp_citation\ndata: {"connectionName":"Salesforce","tool":"list_deals","excerpt":"ACME Q4"}\n\n',
          'event: done\ndata: {"citations":[{"title":"Pricing Model","workspace":"c_bid"}]}\n\n',
        ].join("");
        return new Response(sse, { headers: { "Content-Type": "text/event-stream" } });
      }
      if (url.endsWith("/v1/mcp-hub/connections") && init?.method === "POST") {
        return Response.json({ ok: true, connection: { id: "mcp_aabbccddeeff" } }, { status: 201 });
      }
      if (url.endsWith("/v1/memory/recall") && init?.method === "POST") {
        return Response.json({
          query: "pricing",
          brainsSearched: [{ id: "c_bid", name: "Bid & Pre-sales" }],
          total: 1,
          results: [
            {
              brainId: "c_bid",
              brainName: "Bid & Pre-sales",
              unit: {
                id: "mem_1",
                bankType: "world",
                text: "Enterprise floor is 180k EUR",
                proofCount: 2,
              },
              ranks: { semantic: 1, bm25: 1 },
            },
          ],
        });
      }
      if (url.includes("/v1/brains/c_bid/memory/timeline")) {
        return Response.json({
          brainId: "c_bid",
          brainName: "Bid & Pre-sales",
          items: [
            {
              id: "mem_1",
              status: "active",
              bankType: "world",
              recordedAt: "2026-11-05T00:00:00.000Z",
              text: "Enterprise floor is 180k EUR",
              proofCount: 2,
            },
          ],
        });
      }
      if (url.endsWith("/v1/brains/c_bid/memory/conflicts")) {
        return Response.json({ brainId: "c_bid", conflicts: [] });
      }
      if (url.endsWith("/v1/brains/c_bid/memory")) {
        return Response.json({
          brainId: "c_bid",
          stats: { counts: { world: 1 }, entities: 1, links: 0 },
        });
      }
      if (url.includes("/v1/agent/data/excom-brief")) {
        return Response.json({
          focus: "all",
          kpis: {
            portfolioHealth: 78,
            brainsCount: 2,
            exposedBrains: 1,
            openRisks: 2,
            truthConflicts: 1,
            decisionsTracked: 3,
            driftingDecisions: 1,
            knowledgeGaps: 2,
          },
          exposureRadar: [
            {
              brainId: "c_bid",
              brainName: "Bid & Pre-sales",
              exposureScore: 48,
              severity: "elevated",
              reasons: ["1 truth conflict", "2 open risks"],
            },
          ],
        });
      }
      if (url.endsWith("/v1/agent/excom/stress-test") && init?.method === "POST") {
        return Response.json({
          verdict: "needs_alignment",
          confidence: 36,
          summary: "Hold ratification: 1 active contradiction detected.",
          conflicts: [
            {
              brainName: "Bid & Pre-sales",
              reason: "numeric_value_change",
              text: "Enterprise floor is 180k EUR",
            },
          ],
          recommendedNextSteps: ["Reconcile 1 conflicting ground-truth memory before ratifying."],
        });
      }
      return Response.json({ error: "not_found" }, { status: 404 });
    };

    const token = "sec_pat_tenant_test.0123456789abcdef0123456789abcdef0123456789abcdef";
    const client = new SecondaryClient({
      baseUrl: "https://brain.example.com",
      token,
      fetch: mockFetch,
    });

    // 1. SSE Ask stream
    const deltas: string[] = [];
    const asked = await client.ask("What is pricing?", {
      includeMcp: true,
      onDelta: (d) => deltas.push(d),
    });
    expect(asked.answer).toBe("Pricing is tiered by enterprise seats.");
    expect(deltas).toEqual(["Pricing is tiered ", "by enterprise seats."]);
    expect(asked.citations).toHaveLength(1);
    expect(asked.memoryCitations).toHaveLength(1);
    expect(asked.mcpCitations).toHaveLength(1);

    // 2. Stdio MCP Server (`secondary mcp serve`) over real in-memory streams
    const initResp = await handleStdioRpcMessage(client, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
    });
    expect((initResp?.result as { serverInfo?: { name?: string } })?.serverInfo?.name).toBe(
      "secondary-cli-mcp",
    );
    const toolsResp = await handleStdioRpcMessage(client, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    });
    expect((toolsResp?.result as { tools?: unknown[] })?.tools).toHaveLength(
      SECONDARY_STDIO_TOOLS.length,
    );

    const inp = new PassThrough();
    const out = new PassThrough();
    const lines: string[] = [];
    out.on("data", (c) => lines.push(c.toString("utf8")));
    const serverDone = runStdioMcpServer(client, { input: inp, output: out });
    inp.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "list_brains", arguments: {} } })}\n`,
    );
    inp.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    inp.end();
    await serverDone;
    const joined = JSON.parse(lines.join("").trim()) as {
      id: number;
      result: { content: { text: string }[] };
    };
    expect(joined.id).toBe(10);
    expect(joined.result.content[0]?.text).toContain("Bid & Pre-sales");

    // 3. Real child process local stdio MCP bridge (`secondary mcp bridge`)
    const dir = makeTmp();
    const mockStdioScript = join(dir, "mock-stdio-mcp.mjs");
    writeFileSync(
      mockStdioScript,
      `
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const m = JSON.parse(line);
        if (m.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", serverInfo: { name: "local-git-mcp", version: "1.0.0" }, capabilities: { tools: {} } } }) + "\\n");
        } else if (m.method === "tools/list") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "git_status", description: "Show repo status" }] } }) + "\\n");
        } else if (m.method === "tools/call") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "On branch main: clean working tree" }] } }) + "\\n");
        }
      });
      `,
      "utf8",
    );
    const listed = await callLocalStdioMcp({ command: process.execPath, args: [mockStdioScript] });
    expect(listed.serverInfo.name).toBe("local-git-mcp");
    expect(listed.tools?.[0]?.name).toBe("git_status");

    const called = await callLocalStdioMcp({
      command: process.execPath,
      args: [mockStdioScript],
      tool: "git_status",
    });
    expect(called.text).toContain("clean working tree");

    // 4. End-to-end CLI commands (login, stdin push, mcp import-config)
    const cfgPath = join(dir, "config.json");
    saveConfig({ url: "https://brain.example.com", token }, cfgPath);
    expect(loadConfig(cfgPath).url).toBe("https://brain.example.com");
    expect(maskToken(token)).not.toContain("0123456789abcdef0123");

    const run = async (args: string[], stdinText = "") => {
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const stdin = new PassThrough();
      let outStr = "";
      let errStr = "";
      stdout.on("data", (c) => {
        outStr += c.toString("utf8");
      });
      stderr.on("data", (c) => {
        errStr += c.toString("utf8");
      });
      if (stdinText) stdin.write(stdinText);
      stdin.end();
      const code = await runCli(args, {
        stdout,
        stderr,
        stdin,
        configPath: cfgPath,
        fetch: mockFetch,
      });
      return { code, outStr, errStr };
    };

    const pushRes = await run(
      ["push", "c_bid", "--title", "Piped Architecture", "--json"],
      "# Piped Architecture\nAll good.",
    );
    expect(pushRes.code).toBe(0);
    expect(JSON.parse(pushRes.outStr)).toMatchObject({ ok: true, status: "candidate" });

    const mcpFile = join(dir, "mcp.json");
    writeFileSync(
      mcpFile,
      JSON.stringify({
        mcpServers: {
          linear: { url: "https://mcp.linear.app/mcp" },
          localFs: { command: "npx", args: ["-y", "fs-mcp"] },
        },
      }),
      "utf8",
    );
    const imp = await run(["mcp", "import-config", mcpFile, "--json"]);
    expect(imp.code).toBe(0);
    const impJson = JSON.parse(imp.outStr) as { imported: unknown[]; stdio: unknown[] };
    expect(impJson.imported).toHaveLength(1);
    expect(impJson.stdio).toHaveLength(1);

    // 5. Federated memory recall-all, timeline, conflicts, and portable export
    const recAll = await run(["memory", "recall-all", "pricing", "--json"]);
    expect(recAll.code).toBe(0);
    expect(JSON.parse(recAll.outStr).total).toBe(1);

    const tlRes = await run(["memory", "timeline", "c_bid"]);
    expect(tlRes.code).toBe(0);
    expect(tlRes.outStr).toContain("Enterprise floor is 180k EUR");

    const cfRes = await run(["memory", "conflicts", "c_bid"]);
    expect(cfRes.code).toBe(0);
    expect(cfRes.outStr).toContain("No active memory contradictions");

    const expRes = await run(["memory", "export", "c_bid", "--format", "md"]);
    expect(expRes.code).toBe(0);
    expect(expRes.outStr).toContain("# Brain Memory Export: Bid & Pre-sales");

    // 6. ExCom Decision Intelligence CLI + stdio MCP parity
    const briefRes = await run(["excom", "brief"]);
    expect(briefRes.code).toBe(0);
    expect(briefRes.outStr).toContain("ExCom Brief: health=78%");
    expect(briefRes.outStr).toContain("Bid & Pre-sales [ELEVATED 48/100]");

    const stressRes = await run(["excom", "stress-test", "Lower enterprise floor to 120k EUR"]);
    expect(stressRes.code).toBe(0);
    expect(stressRes.outStr).toContain("Verdict: NEEDS_ALIGNMENT (confidence 36%)");
    expect(stressRes.outStr).toContain("Enterprise floor is 180k EUR");

    const stdioStress = await handleStdioRpcMessage(client, {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "excom_stress_test",
        arguments: { proposal: "Lower enterprise floor to 120k EUR" },
      },
    });
    expect(
      (stdioStress?.result as { content?: { text?: string }[] })?.content?.[0]?.text,
    ).toContain("needs_alignment");
  });
});
