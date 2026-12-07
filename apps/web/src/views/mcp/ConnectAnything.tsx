// Universal "Connect Anything via MCP or CLI" panel:
// 1. Scoped Personal Access Tokens (sec_pat_...) with least-privilege scopes, TTL, one-time reveal,
//    instant revoke, and strict non-admin/human-review guarantees.
// 2. 1-Click Copyable Setup Snippets for Secondary CLI, Claude Code, Claude Desktop, Cursor,
//    Windsurf, VS Code, Codex, Gemini CLI, ChatGPT, and cURL/CI.

import { KeyRound, ShieldCheck, Terminal, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { ApiError } from "../../api";
import { Await, fmtDate } from "../../components/ui";
import { useApp } from "../../state";
import { useApi } from "../../useApi";
import { CopyBox } from "../brains/Agents";
import { type ApiTokenScope, tokenApi } from "./api";

type ClientTab =
  | "cli"
  | "claude-desktop"
  | "cursor"
  | "windsurf"
  | "vscode"
  | "gemini"
  | "claude-code"
  | "codex"
  | "curl";

const CLIENT_TABS: { id: ClientTab; label: string; target: string }[] = [
  { id: "cli", label: "Secondary CLI", target: "Terminal / Pipes / CI" },
  { id: "cursor", label: "Cursor", target: ".cursor/mcp.json" },
  { id: "claude-desktop", label: "Claude Desktop", target: "claude_desktop_config.json" },
  { id: "claude-code", label: "Claude Code", target: "Terminal" },
  { id: "windsurf", label: "Windsurf", target: "mcp_config.json" },
  { id: "vscode", label: "VS Code", target: ".vscode/mcp.json" },
  { id: "gemini", label: "Gemini CLI", target: "~/.gemini/settings.json" },
  { id: "codex", label: "Codex", target: "Terminal" },
  { id: "curl", label: "cURL / HTTP", target: "Any Script" },
];

const SCOPE_META: { id: ApiTokenScope; label: string; hint: string; locked?: boolean }[] = [
  {
    id: "secondary.read",
    label: "Read",
    hint: "Search, ask, read brains, graph, gaps, profile, and read-safe external MCP tools",
    locked: true,
  },
  {
    id: "secondary.contribute",
    label: "Contribute",
    hint: "Propose pages/edits, pipe CLI output, and capture MCP content (shared brains always enter review)",
  },
  {
    id: "secondary.personal.write",
    label: "Personal notes",
    hint: "Write directly into your private Personal Brain",
  },
  {
    id: "secondary.mcp",
    label: "Manage MCP Hub",
    hint: "Register, discover, and configure external MCP servers within your RBAC rights",
  },
];

function snippetFor(
  tab: ClientTab,
  opts: { apiUrl: string; mcpUrl: string; handle: string; token: string },
): string {
  const { apiUrl, mcpUrl, handle, token } = opts;
  const name = `secondary-${handle}`;
  const stdioBlock = {
    command: "npx",
    args: ["-y", "@secondary/cli", "mcp", "serve"],
    env: {
      SECONDARY_URL: apiUrl,
      SECONDARY_TOKEN: token,
    },
  };
  if (tab === "cli") {
    return [
      `# 1. Authenticate once (saved 0600 in ~/.config/secondary/config.json)`,
      `pnpm secondary login --url ${apiUrl} --token ${token}`,
      ``,
      `# 2. Ask, search, or pipe any local file/command into a governed brain`,
      `pnpm secondary ask "What are our top delivery risks?" --mcp`,
      `git log -n 10 --oneline | pnpm secondary push me --title "Release Summary"`,
      ``,
      `# 3. Bulk-import any mcp.json or bridge a local stdio MCP server`,
      `pnpm secondary mcp import-config ~/.cursor/mcp.json --discover`,
      `pnpm secondary mcp bridge --tool list_files -- npx -y @modelcontextprotocol/server-filesystem .`,
    ].join("\n");
  }
  if (tab === "claude-code") {
    return [
      `# Remote OAuth 2.1 Streamable HTTP (recommended)`,
      `claude mcp add --transport http --callback-port 3118 ${name} ${mcpUrl}`,
      ``,
      `# Or scoped CLI token via local stdio bridge (headless / CI)`,
      `claude mcp add -e SECONDARY_URL=${apiUrl} -e SECONDARY_TOKEN=${token} ${name} -- npx -y @secondary/cli mcp serve`,
    ].join("\n");
  }
  if (tab === "codex") {
    return `codex mcp add ${name} --url ${mcpUrl} && codex mcp login ${name}`;
  }
  if (tab === "vscode") {
    return JSON.stringify(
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
          [name]: {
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
    );
  }
  if (tab === "curl") {
    return [
      `curl -sS -H "Authorization: Bearer ${token}" "${apiUrl}/v1/brains"`,
      `curl -sS -H "Authorization: Bearer ${token}" "${apiUrl}/v1/wiki/all/search?q=pricing"`,
    ].join("\n");
  }
  return JSON.stringify({ mcpServers: { [name]: stdioBlock } }, null, 2);
}

export function ConnectAnythingSection({
  handle,
  mcpEndpoint,
}: {
  handle: string;
  mcpEndpoint: string;
}) {
  const { say } = useApp();
  const tokens = useApi(
    () =>
      tokenApi.list().catch(() => ({
        availableScopes: [
          "secondary.read",
          "secondary.contribute",
          "secondary.personal.write",
          "secondary.mcp",
        ] as ApiTokenScope[],
        maxTtlDays: 90,
        tokens: [],
      })),
    [],
  );
  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState<Set<ApiTokenScope>>(
    new Set(["secondary.read", "secondary.contribute"]),
  );
  const [ttlDays, setTtlDays] = useState(30);
  const [creating, setCreating] = useState(false);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [clientTab, setClientTab] = useState<ClientTab>("cli");
  const [err, setErr] = useState<string | null>(null);

  const apiUrl = typeof window !== "undefined" ? window.location.origin : "http://localhost:8787";

  const toggleScope = (sc: ApiTokenScope) => {
    if (sc === "secondary.read") return;
    setScopes((prev) => {
      const next = new Set(prev);
      if (next.has(sc)) next.delete(sc);
      else next.add(sc);
      return next;
    });
  };

  const createToken = async (e: FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return;
    setCreating(true);
    setErr(null);
    try {
      const res = await tokenApi.create({
        label: label.trim(),
        scopes: [...scopes],
        expiresInDays: ttlDays,
      });
      setRevealedToken(res.token);
      setLabel("");
      say("Personal Access Token created. Copy it now; it will not be shown again.");
      tokens.reload();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : "Could not create token");
    } finally {
      setCreating(false);
    }
  };

  const revoke = async (id: string) => {
    try {
      await tokenApi.revoke(id);
      say("Token revoked immediately.");
      tokens.reload();
    } catch (ex) {
      say(ex instanceof ApiError ? ex.reason : "Revocation failed");
    }
  };

  const revokeAll = async () => {
    try {
      const res = await tokenApi.revokeAll();
      setRevealedToken(null);
      say(`Revoked ${res.revoked} active token(s).`);
      tokens.reload();
    } catch (ex) {
      say(ex instanceof ApiError ? ex.reason : "Revocation failed");
    }
  };

  const activeClientMeta = CLIENT_TABS.find((t) => t.id === clientTab) ?? CLIENT_TABS[0];

  return (
    <section className="stack" style={{ marginTop: "1.5rem" }} aria-labelledby="cli-connect-h">
      <div>
        <h3 id="cli-connect-h" className="row" style={{ gap: "0.45rem", margin: 0 }}>
          <Terminal size={17} aria-hidden /> Connect Any CLI, IDE, Script, or Stdio MCP Client
        </h3>
        <p className="muted small" style={{ marginTop: "0.25rem" }}>
          Generate a least-privilege Personal Access Token for the Secondary CLI or local stdio MCP
          bridge. Tokens obey your live RBAC, NDA grants, and human review floors, and can never
          access admin or approval endpoints.
        </p>
      </div>

      <div className="agcard stack">
        <div className="row between wrap" style={{ gap: "0.5rem" }}>
          <span className="row" style={{ gap: "0.4rem", fontWeight: 600 }}>
            <KeyRound size={15} aria-hidden /> Scoped CLI &amp; MCP Access Tokens
          </span>
          <span className="chip t-done small">
            <ShieldCheck size={12} aria-hidden /> Non-admin · Live RBAC · Instant Revoke
          </span>
        </div>

        <form className="stack" onSubmit={createToken}>
          <div className="row wrap" style={{ gap: "0.6rem", alignItems: "flex-end" }}>
            <div className="field" style={{ flex: "2 1 220px", margin: 0 }}>
              <label htmlFor="pat-label">Token name</label>
              <input
                id="pat-label"
                className="input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="MacBook Cursor / GitHub Actions / Local CLI"
                maxLength={60}
                required
              />
            </div>
            <div className="field" style={{ flex: "0 0 130px", margin: 0 }}>
              <label htmlFor="pat-ttl">Expires in</label>
              <select
                id="pat-ttl"
                className="select"
                value={ttlDays}
                onChange={(e) => setTtlDays(Number(e.target.value))}
              >
                <option value={7}>7 days</option>
                <option value={30}>30 days</option>
                <option value={90}>90 days (max)</option>
              </select>
            </div>
            <button type="submit" className="btn primary" disabled={creating || !label.trim()}>
              {creating ? "Generating..." : "Generate token"}
            </button>
          </div>

          <div className="row wrap" style={{ gap: "0.6rem" }}>
            {SCOPE_META.map((sc) => (
              <label
                key={sc.id}
                className="chip t-open"
                style={{ cursor: sc.locked ? "default" : "pointer", gap: "0.35rem" }}
                title={sc.hint}
              >
                <input
                  type="checkbox"
                  checked={scopes.has(sc.id)}
                  disabled={sc.locked}
                  onChange={() => toggleScope(sc.id)}
                />
                <span>{sc.label}</span>
              </label>
            ))}
          </div>
          {err ? (
            <p className="small" style={{ color: "var(--danger, #b91c1c)", margin: 0 }}>
              {err}
            </p>
          ) : null}
        </form>

        {revealedToken ? (
          <div
            className="stack"
            style={{
              padding: "0.75rem",
              borderRadius: "8px",
              border: "1px solid var(--accent, #2563eb)",
              background: "var(--bg-subtle, rgba(37, 99, 235, 0.05))",
            }}
          >
            <div className="row between">
              <strong className="small">
                Copy your token now. For security, it will never be displayed again.
              </strong>
              <button type="button" className="btn sm ghost" onClick={() => setRevealedToken(null)}>
                Hide
              </button>
            </div>
            <CopyBox label="Personal Access Token" text={revealedToken} />
          </div>
        ) : null}

        <Await state={tokens} skeleton={2}>
          {({ tokens: rawList }) => {
            const list = Array.isArray(rawList) ? rawList : [];
            const activeCount = list.filter((x) => x.state === "active").length;
            return list.length === 0 ? (
              <p className="muted small" style={{ margin: 0 }}>
                No personal CLI tokens yet. Generate one above to connect from your terminal or IDE.
              </p>
            ) : (
              <div className="stack">
                <div className="row between">
                  <span className="muted small">
                    {activeCount} active / {list.length} total
                  </span>
                  {activeCount > 0 ? (
                    <button type="button" className="btn sm danger" onClick={revokeAll}>
                      Revoke all active
                    </button>
                  ) : null}
                </div>
                <ul className="conns">
                  {list.map((tok) => (
                    <li key={tok.id} className="conn">
                      <div className="conn-main">
                        <p style={{ margin: 0 }}>
                          <strong>{tok.label}</strong> <code className="small">{tok.hint}</code>{" "}
                          <span className={`chip t-${tok.state === "active" ? "done" : "risk"}`}>
                            {tok.state}
                          </span>
                        </p>
                        <p className="muted small" style={{ margin: "0.2rem 0 0" }}>
                          Expires {fmtDate(tok.expiresAt)}
                          {tok.lastUsedAt
                            ? ` · Last used ${fmtDate(tok.lastUsedAt)}`
                            : " · Never used"}
                        </p>
                        <p className="scopes" style={{ marginTop: "0.25rem" }}>
                          {tok.scopes.map((sc) => (
                            <span key={sc} className="chip t-open mono">
                              {sc}
                            </span>
                          ))}
                        </p>
                      </div>
                      {tok.state === "active" ? (
                        <button
                          type="button"
                          className="btn sm danger"
                          onClick={() => revoke(tok.id)}
                        >
                          <Trash2 size={13} aria-hidden /> Revoke
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            );
          }}
        </Await>
      </div>

      <div className="agcard stack">
        <div className="pilltabs" role="tablist" aria-label="Universal client setup snippets">
          {CLIENT_TABS.map((ct) => (
            <button
              key={ct.id}
              type="button"
              className="ptab"
              role="tab"
              aria-selected={clientTab === ct.id}
              onClick={() => setClientTab(ct.id)}
            >
              {ct.label}
            </button>
          ))}
        </div>
        <CopyBox
          label={`${activeClientMeta?.label ?? "Client"} (${activeClientMeta?.target ?? ""})`}
          text={snippetFor(clientTab, {
            apiUrl,
            mcpUrl: mcpEndpoint,
            handle,
            token: revealedToken ?? "sec_pat_YOUR_TOKEN_HERE",
          })}
        />
      </div>
    </section>
  );
}
