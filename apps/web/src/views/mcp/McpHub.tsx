// Universal External MCP Connector Hub + Inbound AI Agents Console (/connectors).
// Lets authorized users and admins register ANY external Streamable HTTP MCP server, discover
// tools and resources, govern per-tool rights, execute live queries, store knowledge into brains
// strictly under caller permissions and R-110 sensitivity checks, and run saved capture recipes.
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  Eye,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Save,
  Shield,
  Trash2,
} from "lucide-react";
import { type FormEvent, useState } from "react";
import { ApiError } from "../../api";
import { Modal } from "../../components/Modal";
import { Await, Empty, ErrorBox } from "../../components/ui";
import { useI18n } from "../../i18n";
import { ago } from "../../lib/time";
import { useApp } from "../../state";
import { useApi } from "../../useApi";
import { AgentsSection } from "../brains/Agents";
import { v3 } from "../brains/api";
import type { BrainCard } from "../brains/types";
import {
  type McpAuthType,
  type McpConnection,
  type McpPreviewResult,
  type McpScheduleInterval,
  type McpScope,
  type McpToolPolicy,
  mcpHubApi,
  type SensitivityFlag,
} from "./api";

const PAGE_TYPES = [
  "topic",
  "bid",
  "opportunity",
  "client",
  "project",
  "method",
  "offer",
  "success_story",
  "expertise",
  "interaction",
] as const;

const CONNECTOR_TEMPLATES: {
  id: string;
  label: string;
  name: string;
  description: string;
  authType: McpAuthType;
  scope: McpScope;
  roles: string;
}[] = [
  {
    id: "hindsight",
    label: "Hindsight AI Memory",
    name: "Hindsight AI Memory Server",
    description:
      "Connect a Hindsight memory bank (/mcp/<bank_id>/) for retain, TEMPR recall, and disposition-aware reflect.",
    authType: "bearer",
    scope: "brain",
    roles: "*",
  },
  {
    id: "salesforce",
    label: "Salesforce CRM",
    name: "Salesforce CRM",
    description: "Pipeline opportunities, bids, accounts, and commercial activity.",
    authType: "oauth2_client_credentials",
    scope: "brain",
    roles: "head_bid, sales_lead, account_mgr",
  },
  {
    id: "hubspot",
    label: "HubSpot",
    name: "HubSpot CRM",
    description: "Deals, client engagements, and commercial touchpoints.",
    authType: "bearer",
    scope: "brain",
    roles: "head_bid, sales_lead, account_mgr",
  },
  {
    id: "jira",
    label: "Jira",
    name: "Jira Delivery",
    description: "Active epics, blockers, delivery risks, and sprint milestones.",
    authType: "api_key",
    scope: "brain",
    roles: "delivery_lead, consultant, practice_lead",
  },
  {
    id: "linear",
    label: "Linear",
    name: "Linear Issues",
    description: "Engineering roadmap issues, architecture decisions, and cycle status.",
    authType: "bearer",
    scope: "brain",
    roles: "delivery_lead, practice_lead, engineer",
  },
  {
    id: "github",
    label: "GitHub",
    name: "GitHub Engineering",
    description: "ADRs, release notes, RFCs, and repository knowledge.",
    authType: "bearer",
    scope: "brain",
    roles: "practice_lead, engineer, architect",
  },
  {
    id: "gitlab",
    label: "GitLab",
    name: "GitLab DevOps",
    description: "Merge requests, CI pipelines, and engineering runbooks.",
    authType: "bearer",
    scope: "brain",
    roles: "practice_lead, engineer, architect",
  },
  {
    id: "confluence",
    label: "Confluence",
    name: "Confluence Wiki",
    description: "Team playbooks, runbooks, and methodology spaces.",
    authType: "api_key",
    scope: "brain",
    roles: "*",
  },
  {
    id: "notion",
    label: "Notion",
    name: "Notion Workspace",
    description: "Shared project notes, specs, and client briefs.",
    authType: "bearer",
    scope: "personal",
    roles: "*",
  },
  {
    id: "slack",
    label: "Slack",
    name: "Slack Channels",
    description: "Key project threads, decisions, and team announcements.",
    authType: "bearer",
    scope: "brain",
    roles: "*",
  },
  {
    id: "gdrive",
    label: "Google Drive",
    name: "Google Drive",
    description: "Proposals, architecture decks, and project docs.",
    authType: "oauth2_client_credentials",
    scope: "personal",
    roles: "*",
  },
  {
    id: "sharepoint",
    label: "SharePoint",
    name: "SharePoint Sites",
    description: "Enterprise document libraries and governance playbooks.",
    authType: "oauth2_client_credentials",
    scope: "brain",
    roles: "*",
  },
  {
    id: "servicenow",
    label: "ServiceNow",
    name: "ServiceNow ITSM",
    description: "Incidents, change advisories, and operational SLAs.",
    authType: "oauth2_client_credentials",
    scope: "brain",
    roles: "delivery_lead, platform_admin",
  },
  {
    id: "datadog",
    label: "Datadog",
    name: "Datadog Observability",
    description: "Production incidents, SLO burn rates, and service monitors.",
    authType: "api_key",
    scope: "brain",
    roles: "delivery_lead, practice_lead, engineer",
  },
  {
    id: "sentry",
    label: "Sentry",
    name: "Sentry Errors",
    description: "Release regressions, issue triage, and error spikes.",
    authType: "bearer",
    scope: "brain",
    roles: "practice_lead, engineer",
  },
  {
    id: "snowflake",
    label: "Snowflake / SQL",
    name: "Analytics Warehouse MCP",
    description: "Read-only executive KPIs, delivery metrics, and commercial reporting.",
    authType: "bearer",
    scope: "brain",
    roles: "head_bid, delivery_lead, executive",
  },
  {
    id: "stripe",
    label: "Stripe",
    name: "Stripe Billing",
    description: "Revenue summaries, subscription status, and enterprise billing metrics.",
    authType: "bearer",
    scope: "brain",
    roles: "head_bid, executive",
  },
];

interface QuickParsedServer {
  kind: "http" | "stdio";
  name: string;
  url?: string;
  authType?: McpAuthType;
  headerName?: string;
  token?: string;
  customHeaders?: Record<string, string>;
  bridgeCmd?: string;
}

function parseQuickPaste(raw: string): { servers: QuickParsedServer[]; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { servers: [] };
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    let label = "External MCP";
    try {
      const seg = new URL(trimmed).hostname.replace(/^www\./, "").split(".")[0] ?? "MCP";
      label = `${seg.charAt(0).toUpperCase() + seg.slice(1)} MCP`;
    } catch {
      /* keep default */
    }
    return { servers: [{ kind: "http", name: label, url: trimmed, authType: "none" }] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { servers: [], error: "Paste a valid https:// URL or Claude/Cursor/VS Code mcp.json." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { servers: [], error: "JSON root must be an object." };
  }
  const root = parsed as Record<string, unknown>;
  const mapObj =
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
  const servers: QuickParsedServer[] = [];
  for (const [k, v] of Object.entries(mapObj)) {
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const o = v as Record<string, unknown>;
    const urlStr =
      typeof o.url === "string"
        ? o.url.trim()
        : typeof o.serverUrl === "string"
          ? o.serverUrl.trim()
          : "";
    if (urlStr) {
      const hdrs =
        o.headers && typeof o.headers === "object" && !Array.isArray(o.headers)
          ? Object.entries(o.headers as Record<string, unknown>).filter(
              (kv): kv is [string, string] => typeof kv[1] === "string" && kv[1].trim().length > 0,
            )
          : [];
      if (hdrs.length === 0) {
        servers.push({ kind: "http", name: k.slice(0, 80), url: urlStr, authType: "none" });
      } else if (hdrs.length === 1) {
        const [hk, hv] = hdrs[0] as [string, string];
        if (hk.toLowerCase() === "authorization" && /^Bearer\s+/i.test(hv.trim())) {
          servers.push({
            kind: "http",
            name: k.slice(0, 80),
            url: urlStr,
            authType: "bearer",
            token: hv
              .trim()
              .replace(/^Bearer\s+/i, "")
              .trim(),
          });
        } else {
          servers.push({
            kind: "http",
            name: k.slice(0, 80),
            url: urlStr,
            authType: "api_key",
            headerName: hk,
            token: hv.trim(),
          });
        }
      } else {
        const customHeaders: Record<string, string> = {};
        for (const [hk, hv] of hdrs) customHeaders[hk] = hv.trim();
        servers.push({
          kind: "http",
          name: k.slice(0, 80),
          url: urlStr,
          authType: "custom_headers",
          customHeaders,
        });
      }
    } else if (typeof o.command === "string" && o.command.trim()) {
      const args = Array.isArray(o.args)
        ? o.args.filter((a): a is string => typeof a === "string")
        : [];
      const full = [o.command.trim(), ...args]
        .map((a) => (/^[a-zA-Z0-9._/:=@-]+$/.test(a) ? a : JSON.stringify(a)))
        .join(" ");
      servers.push({
        kind: "stdio",
        name: k.slice(0, 80),
        bridgeCmd: `pnpm secondary mcp bridge -- ${full}`,
      });
    }
  }
  return { servers };
}

function AddMcpModal({
  brains,
  isAdmin,
  onClose,
  onCreated,
}: {
  brains: BrainCard[];
  isAdmin: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { t } = useI18n();
  const { say } = useApp();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("https://");
  const [description, setDescription] = useState("");
  const [scope, setScope] = useState<McpScope>("personal");
  const [authType, setAuthType] = useState<McpAuthType>("bearer");
  const [token, setToken] = useState("");
  const [headerName, setHeaderName] = useState("X-API-Key");
  const [tokenUrl, setTokenUrl] = useState("");
  const [clientId, setClientId] = useState("");
  const [oauthScope, setOauthScope] = useState("");
  const [customHeadersText, setCustomHeadersText] = useState('{"X-Tenant": ""}');
  const [targetBrains, setTargetBrains] = useState<string[]>(["me"]);
  const [allowedRoles, setAllowedRoles] = useState("*");
  const [autoStripPersonal, setAutoStripPersonal] = useState(true);
  const [showPaste, setShowPaste] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [stdioHints, setStdioHints] = useState<QuickParsedServer[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const applyTemplate = (tpl: (typeof CONNECTOR_TEMPLATES)[number]) => {
    setName(tpl.name);
    setDescription(tpl.description);
    setAuthType(tpl.authType);
    setScope(tpl.scope);
    setAllowedRoles(tpl.roles);
    if (tpl.scope === "brain") {
      const shared = brains.find((b) => b.type !== "personal");
      if (shared) setTargetBrains([shared.id]);
    } else {
      setTargetBrains(["me"]);
    }
  };

  const applyQuickPaste = () => {
    setErr(null);
    const parsed = parseQuickPaste(pasteText);
    if (parsed.error) {
      setErr(parsed.error);
      return;
    }
    const httpServers = parsed.servers.filter((s) => s.kind === "http");
    const stdioServers = parsed.servers.filter((s) => s.kind === "stdio");
    setStdioHints(stdioServers);
    if (httpServers.length > 0) {
      const first = httpServers[0] as QuickParsedServer;
      setName(first.name);
      if (first.url) setUrl(first.url);
      if (first.authType) setAuthType(first.authType);
      if (first.headerName) setHeaderName(first.headerName);
      if (first.token) setToken(first.token);
      if (first.customHeaders) setCustomHeadersText(JSON.stringify(first.customHeaders, null, 2));
      say(`Imported "${first.name}" into the form. Review scope and click Save.`);
      setShowPaste(false);
    } else if (stdioServers.length === 0) {
      setErr("No MCP server entries found in pasted config.");
    }
  };

  const toggleBrain = (id: string) =>
    setTargetBrains((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      let credentials: Record<string, unknown> | undefined;
      const authMeta: Record<string, string> = {};
      if (authType === "bearer") credentials = { token: token.trim() };
      else if (authType === "api_key") {
        authMeta.headerName = headerName.trim() || "X-API-Key";
        credentials = { apiKey: token.trim() };
      } else if (authType === "oauth2_client_credentials") {
        authMeta.tokenUrl = tokenUrl.trim();
        authMeta.clientId = clientId.trim();
        if (oauthScope.trim()) authMeta.scope = oauthScope.trim();
        credentials = { clientSecret: token.trim() };
      } else if (authType === "custom_headers") {
        const parsed = JSON.parse(customHeadersText);
        credentials = { headers: parsed };
      }
      const roles = allowedRoles
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await mcpHubApi.create({
        name: name.trim(),
        url: url.trim(),
        description: description.trim(),
        scope,
        authType,
        authMeta,
        ...(credentials ? { credentials } : {}),
        targetBrains: scope === "personal" ? ["me"] : targetBrains,
        allowedRoles: roles.length ? roles : ["*"],
        autoStripPersonal,
      });
      say(`Registered ${res.connection.name}`);
      onCreated();
      onClose();
    } catch (ex) {
      setErr(
        ex instanceof ApiError ? ex.reason : ex instanceof Error ? ex.message : t("common.failed"),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t("ent.mcp.add")}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            form="add-mcp-form"
            className="btn primary"
            disabled={busy || !name.trim() || !url.trim()}
          >
            {busy ? t("common.saving") : t("ent.mcp.save")}
          </button>
        </>
      }
    >
      <form id="add-mcp-form" className="stack" onSubmit={submit}>
        <div className="row between wrap" style={{ gap: "0.4rem" }}>
          <span className="muted small">{t("ent.mcp.templates")}</span>
          <button type="button" className="btn sm" onClick={() => setShowPaste((v) => !v)}>
            {showPaste ? "Hide mcp.json paste" : "Paste mcp.json or URL"}
          </button>
        </div>
        {showPaste ? (
          <div
            className="stack"
            style={{ padding: "0.65rem", borderRadius: "8px", border: "1px solid var(--border)" }}
          >
            <label htmlFor="mcp-quick-paste" className="small muted">
              Paste any Claude Desktop, Cursor, Windsurf, or VS Code mcp.json snippet or https://
              MCP URL:
            </label>
            <textarea
              id="mcp-quick-paste"
              className="input mono"
              rows={4}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={
                '{\n  "mcpServers": {\n    "linear": { "url": "https://mcp.linear.app/mcp" }\n  }\n}'
              }
            />
            <div className="row">
              <button type="button" className="btn sm primary" onClick={applyQuickPaste}>
                Parse &amp; Auto-fill
              </button>
            </div>
          </div>
        ) : null}
        {stdioHints.length > 0 ? (
          <div
            className="stack"
            style={{ padding: "0.65rem", borderRadius: "8px", border: "1px solid var(--border)" }}
          >
            <strong className="small">
              Local stdio MCP server(s) detected. Connect them from your terminal using Secondary
              CLI:
            </strong>
            {stdioHints.map((s) => (
              <code key={s.name} className="small">
                {s.bridgeCmd}
              </code>
            ))}
          </div>
        ) : null}
        <div className="mcp-tpl-bar" role="group" aria-label={t("ent.mcp.templates")}>
          <div className="mcp-tpl-chips">
            {CONNECTOR_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="btn ghost sm"
                onClick={() => applyTemplate(tpl)}
              >
                {tpl.label}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <label htmlFor="mcp-name">{t("ent.mcp.name")}</label>
          <input
            id="mcp-name"
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Salesforce CRM / Linear / Jira / Internal ERP"
            maxLength={80}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="mcp-url">{t("ent.mcp.url")}</label>
          <input
            id="mcp-url"
            className="input"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://mcp.example.com/mcp"
            required
          />
        </div>
        <div className="field">
          <label htmlFor="mcp-desc">{t("ent.mcp.desc")}</label>
          <input
            id="mcp-desc"
            className="input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={240}
          />
        </div>
        <div className="field">
          <label htmlFor="mcp-scope">{t("ent.mcp.scope")}</label>
          <select
            id="mcp-scope"
            className="select"
            value={scope}
            onChange={(e) => setScope(e.target.value as McpScope)}
          >
            <option value="personal">{t("ent.mcp.scope.personal")}</option>
            <option value="brain">{t("ent.mcp.scope.brain")}</option>
            {isAdmin ? <option value="tenant">{t("ent.mcp.scope.tenant")}</option> : null}
          </select>
        </div>
        {scope !== "personal" ? (
          <>
            <fieldset className="mcp-fieldset">
              <legend>{t("ent.mcp.targetBrains")}</legend>
              <div className="mcp-brain-checks">
                {brains
                  .filter((b) => b.type !== "personal")
                  .map((b) => (
                    <label key={b.id} className="mcp-check-pill">
                      <input
                        type="checkbox"
                        checked={targetBrains.includes(b.id)}
                        onChange={() => toggleBrain(b.id)}
                      />
                      <span>{b.name}</span>
                    </label>
                  ))}
              </div>
            </fieldset>
            <div className="field">
              <label htmlFor="mcp-roles">{t("ent.mcp.allowedRoles")}</label>
              <input
                id="mcp-roles"
                className="input"
                value={allowedRoles}
                onChange={(e) => setAllowedRoles(e.target.value)}
                placeholder="*, head_bid, sales_lead, consultant"
              />
            </div>
          </>
        ) : null}

        <div className="field">
          <label htmlFor="mcp-auth">{t("ent.mcp.auth")}</label>
          <select
            id="mcp-auth"
            className="select"
            value={authType}
            onChange={(e) => setAuthType(e.target.value as McpAuthType)}
          >
            <option value="none">{t("ent.mcp.auth.none")}</option>
            <option value="bearer">{t("ent.mcp.auth.bearer")}</option>
            <option value="api_key">{t("ent.mcp.auth.api_key")}</option>
            <option value="oauth2_client_credentials">
              {t("ent.mcp.auth.oauth2_client_credentials")}
            </option>
            <option value="custom_headers">{t("ent.mcp.auth.custom_headers")}</option>
          </select>
        </div>

        {authType === "api_key" ? (
          <div className="field">
            <label htmlFor="mcp-hname">Header name</label>
            <input
              id="mcp-hname"
              className="input"
              value={headerName}
              onChange={(e) => setHeaderName(e.target.value)}
            />
          </div>
        ) : null}

        {authType === "oauth2_client_credentials" ? (
          <>
            <div className="field">
              <label htmlFor="mcp-tokurl">Token endpoint URL</label>
              <input
                id="mcp-tokurl"
                className="input"
                type="url"
                value={tokenUrl}
                onChange={(e) => setTokenUrl(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="mcp-cid">Client ID</label>
              <input
                id="mcp-cid"
                className="input"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="mcp-osc">OAuth scope (optional)</label>
              <input
                id="mcp-osc"
                className="input"
                value={oauthScope}
                onChange={(e) => setOauthScope(e.target.value)}
              />
            </div>
          </>
        ) : null}

        {authType === "bearer" ||
        authType === "api_key" ||
        authType === "oauth2_client_credentials" ? (
          <div className="field">
            <label htmlFor="mcp-sec">
              {authType === "oauth2_client_credentials"
                ? "Client Secret"
                : authType === "api_key"
                  ? "API Key"
                  : "Bearer Token"}
            </label>
            <input
              id="mcp-sec"
              className="input"
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              required
            />
          </div>
        ) : null}

        {authType === "custom_headers" ? (
          <div className="field">
            <label htmlFor="mcp-ch">Custom headers JSON</label>
            <textarea
              id="mcp-ch"
              className="textarea"
              rows={3}
              value={customHeadersText}
              onChange={(e) => setCustomHeadersText(e.target.value)}
            />
          </div>
        ) : null}

        <label className="mcp-check-row">
          <input
            type="checkbox"
            checked={autoStripPersonal}
            onChange={(e) => setAutoStripPersonal(e.target.checked)}
          />
          <span>{t("ent.mcp.stripPersonal")}</span>
        </label>

        {err ? <ErrorBox message={err} /> : null}
      </form>
    </Modal>
  );
}

function WorkbenchModal({
  conn,
  brains,
  onClose,
  onUpdated,
}: {
  conn: McpConnection;
  brains: BrainCard[];
  onClose: () => void;
  onUpdated: () => void;
}) {
  const { t } = useI18n();
  const { say } = useApp();
  const [kind, setKind] = useState<"tool" | "resource">(
    conn.discoveredTools.length ? "tool" : "resource",
  );
  const [tool, setTool] = useState(conn.discoveredTools[0]?.name ?? "");
  const [uri, setUri] = useState(conn.discoveredResources[0]?.uri ?? "");
  const [argsText, setArgsText] = useState("{}");
  const [running, setRunning] = useState(false);
  const [storing, setStoring] = useState(false);
  const [output, setOutput] = useState<string>("");
  const [latency, setLatency] = useState<number | null>(null);
  const [flags, setFlags] = useState<SensitivityFlag[]>([]);
  const [ackFlags, setAckFlags] = useState<Set<string>>(new Set());
  const [targetBrain, setTargetBrain] = useState<string>(
    conn.targetBrains[0] ?? brains[0]?.id ?? "me",
  );
  const [pageType, setPageType] = useState<string>("topic");
  const [title, setTitle] = useState<string>(`${conn.name} capture`);
  const [scheduleInterval, setScheduleInterval] = useState<McpScheduleInterval>("manual");
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<McpPreviewResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const toggleFlag = (id: string) =>
    setAckFlags((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const runLive = async () => {
    setRunning(true);
    setErr(null);
    setPreview(null);
    try {
      const parsedArgs = argsText.trim() ? JSON.parse(argsText) : {};
      const res = await mcpHubApi.invoke(conn.id, {
        kind,
        ...(kind === "tool" ? { tool, arguments: parsedArgs } : { uri }),
      });
      setOutput(res.text);
      setLatency(res.latencyMs);
      setFlags(res.sensitivity_flags);
      setAckFlags(new Set());
      if (!title || title === `${conn.name} capture`) {
        setTitle(`${conn.name}: ${kind === "tool" ? tool : uri}`.slice(0, 100));
      }
    } catch (ex) {
      setErr(
        ex instanceof ApiError ? ex.reason : ex instanceof Error ? ex.message : t("common.failed"),
      );
    } finally {
      setRunning(false);
    }
  };

  const runPreview = async () => {
    if (!output.trim()) return;
    setPreviewing(true);
    setErr(null);
    try {
      const res = await mcpHubApi.preview(conn.id, {
        kind,
        ...(kind === "tool" ? { tool } : { uri }),
        targetBrain,
        pageType,
        title: title.trim() || `${conn.name} capture`,
        content: output,
        acknowledged_flags: [...ackFlags],
      });
      setPreview(res);
      setFlags(res.sensitivity_flags);
    } catch (ex) {
      setErr(
        ex instanceof ApiError ? ex.reason : ex instanceof Error ? ex.message : t("common.failed"),
      );
    } finally {
      setPreviewing(false);
    }
  };

  const storeInBrain = async () => {
    setStoring(true);
    setErr(null);
    try {
      const parsedArgs = argsText.trim() ? JSON.parse(argsText) : {};
      const res = await mcpHubApi.store(conn.id, {
        kind,
        ...(kind === "tool" ? { tool, arguments: parsedArgs } : { uri }),
        targetBrain,
        pageType,
        title: title.trim() || `${conn.name} capture`,
        ...(output ? { content: output } : {}),
        acknowledged_flags: [...ackFlags],
      });
      say(
        res.status === "published"
          ? t("ent.mcp.storedDirect", { n: res.factsExtracted })
          : t("ent.mcp.storedReview", { n: res.factsExtracted }),
      );
      onUpdated();
      onClose();
    } catch (ex) {
      if (
        ex instanceof ApiError &&
        ex.body &&
        "sensitivity_flags" in ex.body &&
        Array.isArray(ex.body.sensitivity_flags)
      ) {
        setFlags(ex.body.sensitivity_flags as SensitivityFlag[]);
      }
      setErr(
        ex instanceof ApiError ? ex.reason : ex instanceof Error ? ex.message : t("common.failed"),
      );
    } finally {
      setStoring(false);
    }
  };

  const saveRecipe = async () => {
    setErr(null);
    try {
      const parsedArgs = argsText.trim() ? JSON.parse(argsText) : {};
      await mcpHubApi.createRecipe(conn.id, {
        name: title.trim() || `${conn.name} sync`,
        kind,
        ...(kind === "tool" ? { toolName: tool, arguments: parsedArgs } : { resourceUri: uri }),
        targetBrain,
        pageType,
        titleTemplate: title.trim() || `${conn.name} sync`,
        scheduleInterval,
      });
      say("Capture recipe saved.");
      onUpdated();
    } catch (ex) {
      setErr(
        ex instanceof ApiError ? ex.reason : ex instanceof Error ? ex.message : t("common.failed"),
      );
    }
  };

  const updatePolicy = async (toolName: string, policy: McpToolPolicy) => {
    try {
      await mcpHubApi.update(conn.id, { toolPolicies: { [toolName]: policy } });
      say(`${toolName}: ${policy}`);
      onUpdated();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : t("common.failed"));
    }
  };

  const allowedBrains =
    conn.scope === "brain" && conn.targetBrains.length
      ? brains.filter((b) => conn.targetBrains.includes(b.id) || b.id === "me")
      : brains;

  return (
    <Modal title={`${conn.name} (${t("ent.mcp.workbench")})`} onClose={onClose}>
      <div className="stack mcp-wb">
        {conn.canManage && conn.discoveredTools.length ? (
          <details className="mcp-details">
            <summary>
              <Shield size={14} aria-hidden /> {t("ent.mcp.toolMatrix")} (
              {conn.discoveredTools.length})
            </summary>
            <ul className="mcp-policy-list">
              {conn.discoveredTools.map((tl) => {
                const pol = conn.toolPolicies[tl.name] ?? "allow_read";
                const warn = conn.poisonWarnings?.find((w) => w.toolName === tl.name);
                return (
                  <li key={tl.name}>
                    <div>
                      <code>{tl.name}</code>
                      {warn ? (
                        <span
                          className="beacon-sev beacon-sev-high"
                          style={{ marginLeft: 8 }}
                          title={warn.reason}
                        >
                          Beacon Alert: {warn.ruleId}
                        </span>
                      ) : null}
                      {tl.description ? <p className="muted small">{tl.description}</p> : null}
                      {warn ? (
                        <p className="mcp-err-line" role="alert" style={{ marginTop: 4 }}>
                          {warn.reason}
                        </p>
                      ) : null}
                    </div>
                    <select
                      className="select sm"
                      aria-label={`Policy for ${tl.name}`}
                      value={pol}
                      onChange={(e) => updatePolicy(tl.name, e.target.value as McpToolPolicy)}
                    >
                      <option value="allow_ingest">{t("ent.mcp.policy.allow_ingest")}</option>
                      <option value="allow_read">{t("ent.mcp.policy.allow_read")}</option>
                      <option value="deny">{t("ent.mcp.policy.deny")}</option>
                    </select>
                  </li>
                );
              })}
            </ul>
          </details>
        ) : null}

        <div className="row">
          <button
            type="button"
            className={`btn sm${kind === "tool" ? " primary" : " ghost"}`}
            onClick={() => setKind("tool")}
          >
            Tools ({conn.discoveredTools.length})
          </button>
          <button
            type="button"
            className={`btn sm${kind === "resource" ? " primary" : " ghost"}`}
            onClick={() => setKind("resource")}
          >
            Resources ({conn.discoveredResources.length})
          </button>
        </div>

        {kind === "tool" ? (
          <>
            <div className="field">
              <label htmlFor="wb-tool">Tool</label>
              <select
                id="wb-tool"
                className="select"
                value={tool}
                onChange={(e) => setTool(e.target.value)}
              >
                {conn.discoveredTools.map((tl) => (
                  <option key={tl.name} value={tl.name}>
                    {tl.name} ({conn.toolPolicies[tl.name] ?? "allow_read"})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="wb-args">JSON Arguments</label>
              <textarea
                id="wb-args"
                className="textarea mono"
                rows={3}
                value={argsText}
                onChange={(e) => setArgsText(e.target.value)}
              />
            </div>
          </>
        ) : (
          <div className="field">
            <label htmlFor="wb-uri">Resource URI</label>
            <select
              id="wb-uri"
              className="select"
              value={uri}
              onChange={(e) => setUri(e.target.value)}
            >
              {conn.discoveredResources.map((rs) => (
                <option key={rs.uri} value={rs.uri}>
                  {rs.name} ({rs.uri})
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="row">
          <button
            type="button"
            className="btn soft sm"
            disabled={running || (kind === "tool" ? !tool : !uri)}
            onClick={runLive}
          >
            <Play size={14} aria-hidden /> {running ? t("common.working") : t("ent.mcp.runTool")}
          </button>
          {latency !== null ? <span className="muted small">{latency} ms</span> : null}
        </div>

        {output ? (
          <div className="mcp-preview">
            <pre>{output.slice(0, 4000)}</pre>
          </div>
        ) : null}

        {flags.length > 0 ? (
          <div className="mcp-flags" role="alert">
            <p>
              <AlertTriangle size={15} aria-hidden /> <strong>{t("ent.mcp.flagsWarn")}</strong>
            </p>
            <ul>
              {flags.map((f) => (
                <li key={f.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={ackFlags.has(f.id)}
                      onChange={() => toggleFlag(f.id)}
                    />
                    <span>
                      [{f.type}] <code>{f.match}</code>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="mcp-store-box">
          <h4>
            <Database size={15} aria-hidden /> Store governed knowledge into a Brain
          </h4>
          <div className="mcp-store-grid">
            <div className="field">
              <label htmlFor="wb-title">Page Title</label>
              <input
                id="wb-title"
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={120}
              />
            </div>
            <div className="field">
              <label htmlFor="wb-brain">Target Brain</label>
              <select
                id="wb-brain"
                className="select"
                value={targetBrain}
                onChange={(e) => setTargetBrain(e.target.value)}
              >
                {allowedBrains.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.id === "me" ? t("v4.personal") : b.name} ({b.type})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="wb-type">Collection</label>
              <select
                id="wb-type"
                className="select"
                value={pageType}
                onChange={(e) => setPageType(e.target.value)}
              >
                {PAGE_TYPES.map((pt) => (
                  <option key={pt} value={pt}>
                    {pt}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="wb-sched">{t("ent.mcp.schedule")}</label>
              <select
                id="wb-sched"
                className="select"
                value={scheduleInterval}
                onChange={(e) => setScheduleInterval(e.target.value as McpScheduleInterval)}
              >
                <option value="manual">{t("ent.mcp.sched.manual")}</option>
                <option value="hourly">{t("ent.mcp.sched.hourly")}</option>
                <option value="daily">{t("ent.mcp.sched.daily")}</option>
                <option value="weekly">{t("ent.mcp.sched.weekly")}</option>
              </select>
            </div>
          </div>

          {preview ? (
            <div className="mcp-gov-preview" data-testid="mcp-gov-preview">
              <div className="mcp-meta-row">
                <span
                  className={`tag outline ag-st-${preview.publishMode === "blocked" ? "error" : "ok"}`}
                >
                  {t(`ent.mcp.mode.${preview.publishMode}` as "ent.mcp.mode.review")}
                </span>
                <span>{preview.facts.length} facts</span>
                <span>{preview.strippedPersonal} personal stripped</span>
                <span>{preview.sensitivity_flags.length} R-110 flags</span>
                {preview.ruleVerdict ? (
                  <span className="tag outline">Rule: {preview.ruleVerdict.action}</span>
                ) : null}
              </div>
              {preview.facts.length ? (
                <div className="ag-tool-pills">
                  {preview.facts.slice(0, 6).map((f, idx) => (
                    <span key={`${f.subject}:${idx}`} className={`ag-badge ag-b-${f.kind}`}>
                      {f.kind}: {f.subject.split(":").slice(1).join(":") || f.object}
                    </span>
                  ))}
                </div>
              ) : null}
              <pre>{preview.markdown.slice(0, 2000)}</pre>
            </div>
          ) : null}

          <div className="row">
            <button
              type="button"
              className="btn soft sm"
              disabled={previewing || !output.trim()}
              onClick={runPreview}
            >
              <Eye size={14} aria-hidden />{" "}
              {previewing ? t("common.working") : t("ent.mcp.previewBtn")}
            </button>
            <button
              type="button"
              className="btn primary sm"
              disabled={storing || (kind === "tool" ? !tool : !uri)}
              onClick={storeInBrain}
            >
              <Database size={14} aria-hidden />{" "}
              {storing ? t("common.sending") : t("ent.mcp.storeBtn")}
            </button>
            <button
              type="button"
              className="btn ghost sm"
              disabled={kind === "tool" ? !tool : !uri}
              onClick={saveRecipe}
            >
              <Save size={14} aria-hidden /> {t("ent.mcp.saveRecipe")}
            </button>
          </div>
        </div>

        {err ? <ErrorBox message={err} /> : null}
      </div>
    </Modal>
  );
}

export function McpHub() {
  const { t } = useI18n();
  const { me, say } = useApp();
  const [tab, setTab] = useState<"external" | "inbound">("external");
  const [adding, setAdding] = useState(false);
  const [activeConn, setActiveConn] = useState<McpConnection | null>(null);
  const [discoveringId, setDiscoveringId] = useState<string | null>(null);
  const [runningRecipeId, setRunningRecipeId] = useState<string | null>(null);

  const list = useApi(() => mcpHubApi.list(), []);
  const recipes = useApi(() => mcpHubApi.recipes(), []);
  const logs = useApi(() => mcpHubApi.logs(), []);
  const brains = useApi(() => v3.brains(), []);

  const isAdmin = !!me?.capabilities?.configure;

  const reloadAll = () => {
    list.reload();
    recipes.reload();
    logs.reload();
  };

  const discover = async (conn: McpConnection) => {
    setDiscoveringId(conn.id);
    try {
      const r = await mcpHubApi.discover(conn.id);
      say(
        `Connected to ${conn.name}: ${r.connection.discoveredTools.length} tools, ${r.connection.discoveredResources.length} resources (${r.latencyMs} ms)`,
      );
      reloadAll();
    } catch (e) {
      say(e instanceof ApiError ? e.reason : t("common.failed"));
      reloadAll();
    } finally {
      setDiscoveringId(null);
    }
  };

  const remove = async (conn: McpConnection) => {
    try {
      await mcpHubApi.remove(conn.id, false);
      say(`Removed ${conn.name}`);
      reloadAll();
    } catch (e) {
      say(e instanceof ApiError ? e.reason : t("common.failed"));
    }
  };

  const runRecipe = async (rid: string) => {
    setRunningRecipeId(rid);
    try {
      const r = await mcpHubApi.runRecipe(rid);
      say(`Synced: ${r.result.status} (${r.result.factsExtracted} facts)`);
      reloadAll();
    } catch (e) {
      say(e instanceof ApiError ? e.reason : t("common.failed"));
    } finally {
      setRunningRecipeId(null);
    }
  };

  return (
    <div className="page v4page wide mcp-page">
      <header className="bhead">
        <div className="bhead-main">
          <h1>
            <Plug size={22} aria-hidden /> {t("ent.mcp.title")}
          </h1>
          <p className="muted">{t("ent.mcp.lead")}</p>
        </div>
        {tab === "external" ? (
          <button type="button" className="btn primary" onClick={() => setAdding(true)}>
            <Plus size={16} aria-hidden /> {t("ent.mcp.add")}
          </button>
        ) : null}
      </header>

      <div className="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          className="tab"
          aria-selected={tab === "external"}
          onClick={() => setTab("external")}
        >
          {t("ent.mcp.tab.external")}
        </button>
        <button
          type="button"
          role="tab"
          className="tab"
          aria-selected={tab === "inbound"}
          onClick={() => setTab("inbound")}
        >
          {t("ent.mcp.tab.inbound")}
        </button>
      </div>

      {tab === "inbound" ? (
        <AgentsSection />
      ) : (
        <div className="stack">
          <Await state={list} skeleton={2}>
            {(d) => (
              <>
                {!d.enabled ? (
                  <div className="banner" role="alert">
                    <AlertTriangle size={16} aria-hidden /> {t("ent.mcp.disabled")}
                  </div>
                ) : null}
                {d.connections.length ? (
                  <ul className="mcp-grid">
                    {d.connections.map((conn) => (
                      <li key={conn.id} className="mcp-card">
                        <div className="mcp-card-head">
                          <div>
                            <span className={`ag-dot ag-dot-${conn.lastStatus}`} />
                            <h3>{conn.name}</h3>
                          </div>
                          <span className="tag outline">{conn.scope}</span>
                        </div>
                        <p className="muted small mono">{conn.url}</p>
                        {conn.description ? <p className="muted">{conn.description}</p> : null}
                        <div className="mcp-meta-row">
                          <span>Auth: {conn.authType}</span>
                          {conn.authMeta.secretHint ? (
                            <span>Key: {conn.authMeta.secretHint}</span>
                          ) : null}
                          <span>Tools: {conn.discoveredTools.length}</span>
                          <span>Resources: {conn.discoveredResources.length}</span>
                          {conn.lastLatencyMs !== null ? (
                            <span>{conn.lastLatencyMs} ms</span>
                          ) : null}
                        </div>
                        {conn.poisonWarnings?.length ? (
                          <div className="beacon-inline-alert" role="alert">
                            <strong>
                              Beacon Guard: {conn.poisonWarnings.length} poisoned tool description
                              {conn.poisonWarnings.length === 1 ? "" : "s"} blocked
                            </strong>
                            <span>
                              {conn.poisonWarnings
                                .map((w) => `${w.toolName} (${w.ruleId})`)
                                .join(", ")}
                            </span>
                          </div>
                        ) : null}
                        {conn.lastError ? (
                          <p className="mcp-err-line" role="alert">
                            {conn.lastError}
                          </p>
                        ) : null}
                        <div className="row mcp-actions">
                          <button
                            type="button"
                            className="btn soft sm"
                            disabled={discoveringId === conn.id}
                            onClick={() => discover(conn)}
                          >
                            <RefreshCw size={14} aria-hidden />{" "}
                            {discoveringId === conn.id
                              ? t("ent.mcp.discovering")
                              : t("ent.mcp.discover")}
                          </button>
                          <button
                            type="button"
                            className="btn primary sm"
                            disabled={
                              !conn.discoveredTools.length && !conn.discoveredResources.length
                            }
                            onClick={() => setActiveConn(conn)}
                          >
                            <Database size={14} aria-hidden /> {t("ent.mcp.workbench")}
                          </button>
                          {conn.canManage ? (
                            <button
                              type="button"
                              className="btn ghost sm"
                              onClick={() => remove(conn)}
                            >
                              <Trash2 size={14} aria-hidden /> {t("ent.mcp.delete")}
                            </button>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Empty title={t("ent.mcp.empty")}>{t("ent.mcp.empty.lead")}</Empty>
                )}
              </>
            )}
          </Await>

          {recipes.data?.recipes.length ? (
            <section className="hsec">
              <div className="sec-head">
                <h2>{t("ent.mcp.recipes")}</h2>
                <button
                  type="button"
                  className="btn soft sm"
                  disabled={runningRecipeId === "__due__"}
                  onClick={async () => {
                    setRunningRecipeId("__due__");
                    try {
                      const res = await mcpHubApi.syncDue();
                      say(
                        t("ent.mcp.syncDueDone", {
                          n: res.processed,
                          ok: res.succeeded,
                        }),
                      );
                      reloadAll();
                    } catch (ex) {
                      say(ex instanceof ApiError ? ex.reason : t("common.failed"));
                    } finally {
                      setRunningRecipeId(null);
                    }
                  }}
                >
                  <Clock size={13} aria-hidden /> {t("ent.mcp.syncDue")}
                </button>
              </div>
              <ul className="rows">
                {recipes.data.recipes.map((rc) => (
                  <li key={rc.id} className="rowline">
                    <div>
                      <strong>{rc.name}</strong>{" "}
                      {rc.scheduleInterval && rc.scheduleInterval !== "manual" ? (
                        <span className="tag outline">{rc.scheduleInterval}</span>
                      ) : null}
                      <p className="muted small">
                        {rc.kind === "tool" ? rc.toolName : rc.resourceUri} → {rc.targetBrain} (
                        {rc.pageType}) · {rc.lastStatus}
                        {rc.runCount ? ` · ${rc.runCount} runs` : ""}
                      </p>
                    </div>
                    <div className="row">
                      <button
                        type="button"
                        className="btn soft sm"
                        disabled={runningRecipeId === rc.id}
                        onClick={() => runRecipe(rc.id)}
                      >
                        <Play size={13} aria-hidden /> {t("ent.mcp.syncNow")}
                      </button>
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={async () => {
                          await mcpHubApi.deleteRecipe(rc.id);
                          reloadAll();
                        }}
                      >
                        <Trash2 size={13} aria-hidden />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {logs.data?.logs.length ? (
            <section className="hsec">
              <h2>{t("ent.mcp.logs")}</h2>
              <ul className="rows">
                {logs.data.logs.slice(0, 12).map((l) => (
                  <li key={l.id} className="rowline">
                    <div>
                      <code>{l.toolOrUri}</code>
                      <span className="muted small"> · {l.action}</span>
                    </div>
                    <div className="row">
                      <span className={`tag outline ag-st-${l.status}`}>
                        {l.status === "ok" ? <CheckCircle2 size={12} aria-hidden /> : null}{" "}
                        {l.status}
                      </span>
                      <span className="muted small">{l.latencyMs} ms</span>
                      <span className="muted small">{ago(l.at)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      )}

      {adding ? (
        <AddMcpModal
          brains={brains.data?.brains ?? []}
          isAdmin={isAdmin}
          onClose={() => setAdding(false)}
          onCreated={reloadAll}
        />
      ) : null}

      {activeConn ? (
        <WorkbenchModal
          conn={activeConn}
          brains={brains.data?.brains ?? []}
          onClose={() => setActiveConn(null)}
          onUpdated={reloadAll}
        />
      ) : null}
    </div>
  );
}
