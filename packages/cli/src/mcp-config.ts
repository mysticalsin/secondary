// Universal MCP config parser (Claude Desktop / Cursor / Windsurf / VS Code / Smithery / bare URL)
// and 1-click client setup generator so users can connect Secondary to ANY MCP host or CLI in seconds.

export interface ParsedHttpMcpServer {
  kind: "http";
  name: string;
  url: string;
  authType: "none" | "bearer" | "api_key" | "custom_headers";
  authMeta: Record<string, string>;
  credentials?: Record<string, unknown>;
}

export interface ParsedStdioMcpServer {
  kind: "stdio";
  name: string;
  command: string;
  args: string[];
  envKeys: string[];
  bridgeCommand: string;
}

export type ParsedMcpServer = ParsedHttpMcpServer | ParsedStdioMcpServer;

export interface ParseMcpConfigResult {
  servers: ParsedMcpServer[];
  warnings: string[];
}

function shellQuote(arg: string): string {
  return /^[a-zA-Z0-9._/:=@-]+$/.test(arg) ? arg : JSON.stringify(arg);
}

function classifyHeaders(rawHeaders: Record<string, unknown>): {
  authType: ParsedHttpMcpServer["authType"];
  authMeta: Record<string, string>;
  credentials?: Record<string, unknown>;
} {
  const entries = Object.entries(rawHeaders).filter(
    (kv): kv is [string, string] => typeof kv[1] === "string" && kv[1].trim().length > 0,
  );
  if (entries.length === 0) return { authType: "none", authMeta: {} };
  if (entries.length === 1) {
    const [k, v] = entries[0] as [string, string];
    if (k.toLowerCase() === "authorization" && /^Bearer\s+/i.test(v.trim())) {
      const token = v
        .trim()
        .replace(/^Bearer\s+/i, "")
        .trim();
      return {
        authType: "bearer",
        authMeta: {},
        ...(token ? { credentials: { token } } : {}),
      };
    }
    return {
      authType: "api_key",
      authMeta: { headerName: k },
      credentials: { apiKey: v.trim() },
    };
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of entries) headers[k] = v.trim();
  return { authType: "custom_headers", authMeta: {}, credentials: { headers } };
}

function parseEntry(name: string, val: unknown, warnings: string[]): ParsedMcpServer | null {
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    warnings.push(`Skipped "${name}": entry is not an object`);
    return null;
  }
  const o = val as Record<string, unknown>;
  const rawUrl =
    typeof o.url === "string"
      ? o.url.trim()
      : typeof o.serverUrl === "string"
        ? o.serverUrl.trim()
        : typeof o.httpUrl === "string"
          ? o.httpUrl.trim()
          : "";
  if (rawUrl) {
    const hdrs =
      o.headers && typeof o.headers === "object" && !Array.isArray(o.headers)
        ? (o.headers as Record<string, unknown>)
        : {};
    const auth = classifyHeaders(hdrs);
    return {
      kind: "http",
      name: name.slice(0, 80),
      url: rawUrl,
      authType: auth.authType,
      authMeta: auth.authMeta,
      ...(auth.credentials ? { credentials: auth.credentials } : {}),
    };
  }
  if (typeof o.command === "string" && o.command.trim()) {
    const command = o.command.trim();
    const args = Array.isArray(o.args)
      ? o.args.filter((a): a is string => typeof a === "string")
      : [];
    const envKeys =
      o.env && typeof o.env === "object" && !Array.isArray(o.env)
        ? Object.keys(o.env as Record<string, unknown>)
        : [];
    const fullCmd = [command, ...args].map(shellQuote).join(" ");
    return {
      kind: "stdio",
      name: name.slice(0, 80),
      command,
      args,
      envKeys,
      bridgeCommand: `secondary mcp bridge -- ${fullCmd}`,
    };
  }
  warnings.push(`Skipped "${name}": missing both "url" and "command"`);
  return null;
}

/**
 * Parse ANY common MCP configuration format:
 * - Bare HTTPS/HTTP MCP URL (`https://mcp.example.com/mcp`)
 * - Claude Desktop / Cursor / Windsurf / Gemini CLI (`{ "mcpServers": { ... } }`)
 * - VS Code (`{ "servers": { ... } }`)
 * - Direct map of server names to entries (`{ "linear": { "url": "..." } }`)
 * - Single server object (`{ "name": "...", "url": "..." }`)
 */
export function parseMcpConfigInput(raw: string): ParseMcpConfigResult {
  const trimmed = raw.trim();
  const warnings: string[] = [];
  if (!trimmed) return { servers: [], warnings: ["Empty input"] };

  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    let hostLabel = "External MCP";
    try {
      const host = new URL(trimmed).hostname.replace(/^www\./, "");
      hostLabel = host.split(".")[0] ? `${host.split(".")[0]} MCP` : host;
      hostLabel = hostLabel.charAt(0).toUpperCase() + hostLabel.slice(1);
    } catch {
      // Fallback label
    }
    return {
      servers: [{ kind: "http", name: hostLabel, url: trimmed, authType: "none", authMeta: {} }],
      warnings,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      servers: [],
      warnings: ["Input must be a valid MCP URL (https://...) or mcp.json object"],
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { servers: [], warnings: ["JSON root must be an object"] };
  }

  const root = parsed as Record<string, unknown>;
  const mapSource =
    root.mcpServers && typeof root.mcpServers === "object" && !Array.isArray(root.mcpServers)
      ? (root.mcpServers as Record<string, unknown>)
      : root.servers && typeof root.servers === "object" && !Array.isArray(root.servers)
        ? (root.servers as Record<string, unknown>)
        : typeof root.url === "string" || typeof root.command === "string"
          ? {
              [typeof root.name === "string" && root.name.trim()
                ? root.name.trim()
                : "External MCP"]: root,
            }
          : root;

  const servers: ParsedMcpServer[] = [];
  for (const [name, val] of Object.entries(mapSource)) {
    const item = parseEntry(name, val, warnings);
    if (item) servers.push(item);
  }
  return { servers, warnings };
}

export const SETUP_CLIENTS = [
  "cli",
  "claude-code",
  "claude-desktop",
  "cursor",
  "windsurf",
  "vscode",
  "codex",
  "gemini",
  "chatgpt",
  "curl",
] as const;
export type SetupClient = (typeof SETUP_CLIENTS)[number];

export interface SetupSnippet {
  client: SetupClient;
  title: string;
  targetPath: string;
  instructions: string;
  snippet: string;
  transport: "oauth-http" | "stdio-bridge" | "cli" | "http";
}

export function generateClientSetup(
  client: SetupClient,
  opts: { apiUrl: string; mcpUrl: string; handle?: string; token?: string },
): SetupSnippet {
  const apiUrl = opts.apiUrl.replace(/\/+$/, "");
  const mcpUrl = opts.mcpUrl.replace(/\/+$/, "");
  const handle = opts.handle || "me";
  const serverName = `secondary-${handle}`;
  const tok = opts.token || "sec_pat_YOUR_TOKEN_HERE";

  const stdioConfig = {
    command: "npx",
    args: ["-y", "@secondary/cli", "mcp", "serve"],
    env: {
      SECONDARY_URL: apiUrl,
      SECONDARY_TOKEN: tok,
    },
  };

  switch (client) {
    case "cli":
      return {
        client,
        title: "Secondary CLI",
        targetPath: "Terminal / CI / Scripts",
        transport: "cli",
        instructions:
          "Authenticate once with a scoped Personal Access Token, then ask, search, push pipes, or bridge any local stdio MCP server.",
        snippet: [
          `# 1. Login once (stored 0600 in ~/.config/secondary/config.json)`,
          `secondary login --url ${apiUrl} --token ${tok}`,
          ``,
          `# 2. Query your governed second brain or pipe anything into a brain`,
          `secondary whoami`,
          `secondary ask "What are our active risks?" --mcp`,
          `git log -n 10 --oneline | secondary push me --title "Weekly Release Notes"`,
          ``,
          `# 3. Bulk-import any Claude/Cursor mcp.json or bridge a local stdio MCP server`,
          `secondary mcp import-config ~/.cursor/mcp.json --discover`,
          `secondary mcp bridge --tool read_file --args '{"path":"README.md"}' -- npx -y @modelcontextprotocol/server-filesystem .`,
        ].join("\n"),
      };
    case "claude-code":
      return {
        client,
        title: "Claude Code",
        targetPath: "Terminal (OAuth HTTP or CLI stdio)",
        transport: "oauth-http",
        instructions:
          "Run the HTTP OAuth command (recommended) and authenticate via /mcp, or use the local stdio bridge with a scoped token.",
        snippet: [
          `# Option A: Remote OAuth 2.1 Streamable HTTP (recommended)`,
          `claude mcp add --transport http --callback-port 3118 ${serverName} ${mcpUrl}`,
          ``,
          `# Option B: Scoped token via local stdio bridge (headless / CI)`,
          `claude mcp add -e SECONDARY_URL=${apiUrl} -e SECONDARY_TOKEN=${tok} ${serverName} -- npx -y @secondary/cli mcp serve`,
        ].join("\n"),
      };
    case "claude-desktop":
      return {
        client,
        title: "Claude Desktop",
        targetPath: "claude_desktop_config.json",
        transport: "stdio-bridge",
        instructions:
          "Add this block under mcpServers in your Claude Desktop config and restart Claude Desktop.",
        snippet: JSON.stringify({ mcpServers: { [serverName]: stdioConfig } }, null, 2),
      };
    case "cursor":
      return {
        client,
        title: "Cursor",
        targetPath: ".cursor/mcp.json",
        transport: "stdio-bridge",
        instructions:
          "Save into .cursor/mcp.json (project) or ~/.cursor/mcp.json (global) and reload MCP servers.",
        snippet: JSON.stringify({ mcpServers: { [serverName]: stdioConfig } }, null, 2),
      };
    case "windsurf":
      return {
        client,
        title: "Windsurf",
        targetPath: "~/.codeium/windsurf/mcp_config.json",
        transport: "stdio-bridge",
        instructions: "Add to Windsurf's mcp_config.json and click Refresh in the MCP toolbar.",
        snippet: JSON.stringify({ mcpServers: { [serverName]: stdioConfig } }, null, 2),
      };
    case "vscode":
      return {
        client,
        title: "VS Code / GitHub Copilot",
        targetPath: ".vscode/mcp.json",
        transport: "stdio-bridge",
        instructions:
          "Save into .vscode/mcp.json. VS Code prompts for your token securely at startup.",
        snippet: JSON.stringify(
          {
            inputs: [
              {
                type: "promptString",
                id: "secondary_token",
                description: "Secondary Personal Access Token (sec_pat_...)",
                password: true,
              },
            ],
            servers: {
              [serverName]: {
                type: "stdio",
                command: "npx",
                args: ["-y", "@secondary/cli", "mcp", "serve"],
                env: {
                  SECONDARY_URL: apiUrl,
                  SECONDARY_TOKEN: `${"$"}{input:secondary_token}`,
                },
              },
            },
          },
          null,
          2,
        ),
      };
    case "codex":
      return {
        client,
        title: "OpenAI Codex CLI",
        targetPath: "Terminal",
        transport: "oauth-http",
        instructions: "Register Secondary via OAuth HTTP and sign in through your browser.",
        snippet: `codex mcp add ${serverName} --url ${mcpUrl} && codex mcp login ${serverName}`,
      };
    case "gemini":
      return {
        client,
        title: "Gemini CLI / Antigravity",
        targetPath: "~/.gemini/settings.json",
        transport: "stdio-bridge",
        instructions: "Add to ~/.gemini/settings.json under mcpServers.",
        snippet: JSON.stringify({ mcpServers: { [serverName]: stdioConfig } }, null, 2),
      };
    case "chatgpt":
      return {
        client,
        title: "ChatGPT / Dust / Copilot Studio",
        targetPath: "Connectors -> Custom MCP URL",
        transport: "oauth-http",
        instructions:
          "Add a Custom MCP Connector using this Streamable HTTP OAuth URL (Dynamic Client Registration is enabled).",
        snippet: mcpUrl,
      };
    case "curl":
      return {
        client,
        title: "cURL / REST API / CI Pipelines",
        targetPath: "Any HTTP Client",
        transport: "http",
        instructions:
          "Pass your scoped Personal Access Token via Authorization: Bearer header. All RBAC, NDA, and human-review floors apply automatically.",
        snippet: [
          `# Read identity & brains`,
          `curl -sS -H "Authorization: Bearer ${tok}" "${apiUrl}/v1/brains"`,
          ``,
          `# Search across all admitted wikis`,
          `curl -sS -H "Authorization: Bearer ${tok}" "${apiUrl}/v1/wiki/all/search?q=pricing"`,
          ``,
          `# Propose a new page (enters human review in shared brains)`,
          `curl -sS -X POST "${apiUrl}/v1/brains/me/push/page" \\`,
          `  -H "Authorization: Bearer ${tok}" \\`,
          `  -H "Content-Type: application/json" \\`,
          `  -d '{"title":"CI Build Summary","markdown":"# CI Summary\\nAll checks green."}'`,
        ].join("\n"),
      };
  }
}
