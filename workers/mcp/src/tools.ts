import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { type CallToolResult, McpServer, requireScopes } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ApiClient, type ApiResult, type Caller, q } from "./api-client.ts";
import { writeAudit } from "./audit.ts";
import type { Scope } from "./config.ts";
import { sanitizeViewPlan } from "./view/plan.ts";
import { resolveView } from "./view/resolve.ts";
import { viewToMarkdown } from "./view/text.ts";
import { VIEW_HTML, VIEW_URI } from "./view/ui.ts";

/** The contract's tool list, in full. B1 tools read or draft. None approves, deletes or changes membership. */
export const TOOL_NAMES = [
  "whoami",
  "search",
  "get_map",
  "get_node",
  "get_account",
  "list_review_queue",
  "personal_note_create",
  "contribute",
  "render_view",
  "wiki_search",
  "wiki_read",
  "wiki_propose",
  "get_brain_guide",
  "coach_propose_structure",
  "list_brains",
  "propose_page",
  "propose_change",
  "write_session_report",
  "get_my_knowledge_profile",
  "list_knowledge_gaps",
  "list_external_mcp_sources",
  "query_external_mcp",
  "memory_overview",
  "memory_recall",
  "memory_recall_all",
  "memory_reflect",
  "memory_retain",
  "memory_consolidate",
  "excom_brief",
  "excom_stress_test",
  "beacon_sessions",
  "beacon_distill_candidate",
  "beacon_promote_skill",
  "skills_registry",
  "skills_get",
  "skills_execute",
  "skills_suggest",
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** Scopes each tool needs (all of them). Write tools also need the read baseline. */
export const TOOL_SCOPES: Record<ToolName, readonly [Scope, ...Scope[]]> = {
  whoami: ["secondary.read"],
  search: ["secondary.read"],
  get_map: ["secondary.read"],
  get_node: ["secondary.read"],
  get_account: ["secondary.read"],
  list_review_queue: ["secondary.read"],
  render_view: ["secondary.read"],
  personal_note_create: ["secondary.read", "secondary.personal.write"],
  contribute: ["secondary.read", "secondary.contribute"],
  wiki_search: ["secondary.read"],
  wiki_read: ["secondary.read"],
  wiki_propose: ["secondary.read", "secondary.contribute"],
  get_brain_guide: ["secondary.read"],
  coach_propose_structure: ["secondary.read", "secondary.contribute"],
  list_brains: ["secondary.read"],
  propose_page: ["secondary.read", "secondary.contribute"],
  propose_change: ["secondary.read", "secondary.contribute"],
  write_session_report: ["secondary.read", "secondary.contribute"],
  get_my_knowledge_profile: ["secondary.read"],
  list_knowledge_gaps: ["secondary.read"],
  list_external_mcp_sources: ["secondary.read"],
  query_external_mcp: ["secondary.read"],
  memory_overview: ["secondary.read"],
  memory_recall: ["secondary.read"],
  memory_recall_all: ["secondary.read"],
  memory_reflect: ["secondary.read"],
  memory_retain: ["secondary.read", "secondary.contribute"],
  memory_consolidate: ["secondary.read", "secondary.contribute"],
  excom_brief: ["secondary.read"],
  excom_stress_test: ["secondary.read"],
  beacon_sessions: ["secondary.read"],
  beacon_distill_candidate: ["secondary.read", "secondary.contribute"],
  beacon_promote_skill: ["secondary.read"],
  skills_registry: ["secondary.read"],
  skills_get: ["secondary.read"],
  skills_execute: ["secondary.read"],
  skills_suggest: ["secondary.read", "secondary.contribute"],
};

const MAX_TEXT = 60_000;
const nodeId = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9_.:-]{0,127}$/,
    "an id as returned by Secondary, for example c_bid:pricing-models",
  );
/** A wiki workspace: a node id as returned by Secondary, or `me` for the user's own wiki. */
const wikiWs = z
  .string()
  .regex(/^(me|[a-z0-9][a-z0-9_.:-]{0,127})$/, "an account, circle or department id, or me");
const wikiPage = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "a wiki page id as returned by wiki_search");
const lens = z.enum(["departments", "accounts", "topics", "governances"]);
const noInput = z.object({});

type Json = Record<string, unknown>;

interface Outcome {
  ok: true;
  text: string;
  structured?: Json;
  count: number;
}
type Failure = { ok: false; error: string; status: number };

const toText = (data: unknown): string => {
  const s = JSON.stringify(data, null, 1);
  return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}\n... truncated` : s;
};

const fail = (error: string, extra?: Json): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: JSON.stringify({ error, ...extra }) }],
  structuredContent: { error, ...extra },
});

function fromApi(r: ApiResult, count: (d: unknown) => number): Outcome | Failure {
  if (!r.ok) return { ok: false, error: r.error, status: r.status };
  return {
    ok: true,
    text: toText(r.data),
    structured: { result: r.data } as Json,
    count: count(r.data),
  };
}

const len = (key: string) => (d: unknown) => {
  const v = (d as Json | null)?.[key];
  return Array.isArray(v) ? v.length : 0;
};

export interface ServerDeps {
  env: Env;
  caller: Caller;
}

export function buildServer({ env, caller }: ServerDeps): McpServer {
  const server = new McpServer(
    { name: "secondary", version: "0.1.0" },
    {
      instructions:
        "Secondary is Mantu's governed knowledge map. Every answer is limited to what the signed-in user's role allows. " +
        "Tools read or draft only. Ask the user before calling personal_note_create, contribute, wiki_propose, propose_page, propose_change or write_session_report, and never include personal " +
        "or client-confidential details they have not confirmed. wiki_search and wiki_read answer from the workspace wikis the user may read, with citations; " +
        "wiki_propose only queues a page for human review. list_brains names the brains the user may read and their role in each; propose_page, propose_change and " +
        "write_session_report push into one of them with the user's own rights and always wait for review in a shared brain (they need the contributor role there). To show a visual, plan a view from the catalog " +
        "(KpiRow, NodeCard, ItemList, AccountSummary, StageBoard, MapMini, Callout, Table) and call render_view; props are queries (ids, lens, filters), never data.",
    },
  );

  /** Scope check, execution, audit receipt, result shaping. Audit failure fails closed. */
  async function run(
    tool: ToolName,
    ids: string[],
    exec: (api: ApiClient) => Promise<Outcome | Failure>,
  ): Promise<CallToolResult> {
    const base = {
      kind: "mcp.tool_call" as const,
      action: tool,
      who: caller.sub,
      client_id: caller.clientId,
      oauth_scopes: caller.scopes,
    };
    const required = TOOL_SCOPES[tool];
    if (!required.every((s) => caller.scopes.includes(s))) {
      await writeAudit(env, {
        ...base,
        scope_ids: ids,
        outcome: "denied",
        reason: "insufficient_scope",
        result_count: 0,
      });
      return fail("insufficient_scope", { required_scopes: [...required] });
    }
    const out = await exec(new ApiClient(env, caller, tool));
    if (!out.ok) {
      const denied = out.status === 403 || out.status === 404;
      const audited = await writeAudit(env, {
        ...base,
        scope_ids: ids,
        outcome: denied ? "denied" : "error",
        reason: out.error.slice(0, 80),
        result_count: 0,
      });
      return fail(audited ? out.error : "audit_unavailable");
    }
    const audited = await writeAudit(env, {
      ...base,
      scope_ids: ids,
      outcome: "ok",
      result_count: out.count,
    });
    if (!audited) return fail("audit_unavailable");
    return {
      content: [{ type: "text", text: out.text }],
      ...(out.structured ? { structuredContent: out.structured } : {}),
    };
  }

  const read = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  } as const;
  const draft = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  } as const;
  const challenge = (t: ToolName) => requireScopes(...TOOL_SCOPES[t]);

  server.registerTool(
    "whoami",
    {
      title: "Who am I",
      description:
        "Show the signed-in user, their role, and what they can see, do and never do in Secondary.",
      inputSchema: noInput,
      annotations: read,
      scopeChallenge: challenge("whoami"),
    },
    () => run("whoami", [], async (api) => fromApi(await api.get("/v1/me"), () => 1)),
  );

  server.registerTool(
    "search",
    {
      title: "Search Secondary",
      description: "Search nodes the user may see. Returns ids, labels, kinds and planes only.",
      inputSchema: z.object({ q: z.string().trim().min(1).max(200).describe("Search text") }),
      annotations: read,
      scopeChallenge: challenge("search"),
    },
    ({ q: text }) =>
      run("search", [], async (api) =>
        fromApi(await api.get(`/v1/search?q=${q(text)}`), len("results")),
      ),
  );

  server.registerTool(
    "get_map",
    {
      title: "Get the Company Map",
      description:
        "The Company Map through one lens, limited to what the user may see. Locked areas show structure only.",
      inputSchema: z.object({ lens: lens.default("departments") }),
      annotations: read,
      scopeChallenge: challenge("get_map"),
    },
    ({ lens: l }) =>
      run("get_map", [], async (api) =>
        fromApi(await api.get(`/v1/map?lens=${q(l)}`), len("hubs")),
      ),
  );

  server.registerTool(
    "get_node",
    {
      title: "Get a node",
      description: "One node: facts, items, backlinks and which actions the user may take on it.",
      inputSchema: z.object({ id: nodeId }),
      annotations: read,
      scopeChallenge: challenge("get_node"),
    },
    ({ id }) =>
      run("get_node", [id], async (api) =>
        fromApi(await api.get(`/v1/nodes/${q(id)}`), len("items")),
      ),
  );

  server.registerTool(
    "get_account",
    {
      title: "Get an account workspace",
      description: "An account workspace the user is admitted to, by section.",
      inputSchema: z.object({ id: nodeId }),
      annotations: read,
      scopeChallenge: challenge("get_account"),
    },
    ({ id }) =>
      run("get_account", [id], async (api) =>
        fromApi(await api.get(`/v1/accounts/${q(id)}`), len("sections")),
      ),
  );

  server.registerTool(
    "list_review_queue",
    {
      title: "List the review queue",
      description:
        "Candidates waiting in the user's review scope. Read only: reviewing is done in the web app.",
      inputSchema: noInput,
      annotations: read,
      scopeChallenge: challenge("list_review_queue"),
    },
    () =>
      run("list_review_queue", [], async (api) => {
        const r = await api.get("/v1/review");
        return fromApi(r, (d) =>
          Array.isArray(d) ? d.length : len("candidates")(d) || len("items")(d),
        );
      }),
  );

  server.registerTool(
    "personal_note_create",
    {
      title: "Save a personal note",
      description:
        "Save a note to the user's private Personal Brain. Only the owner can see it. Ask the user to confirm the text first.",
      inputSchema: z.object({
        title: z.string().trim().min(1).max(200),
        body: z.string().trim().min(1).max(20_000),
      }),
      annotations: draft,
      scopeChallenge: challenge("personal_note_create"),
    },
    ({ title, body }) =>
      run("personal_note_create", [], async (api) =>
        fromApi(await api.post("/v1/personal/items", { kind: "note", title, body }), () => 1),
      ),
  );

  server.registerTool(
    "contribute",
    {
      title: "Contribute a personal item",
      description:
        "Propose one of the user's personal items to a Company scope. This creates a candidate that enters review. It never publishes, and the personal original stays private.",
      inputSchema: z.object({ personalItemId: nodeId, targetScopeId: nodeId }),
      annotations: draft,
      scopeChallenge: challenge("contribute"),
    },
    ({ personalItemId, targetScopeId }) =>
      run("contribute", [targetScopeId], async (api) =>
        fromApi(
          await api.post(`/v1/personal/items/${q(personalItemId)}/contribute`, { targetScopeId }),
          () => 1,
        ),
      ),
  );

  server.registerTool(
    "wiki_search",
    {
      title: "Search the workspace wikis",
      description:
        "Search the wiki pages the user may read, with the cited claims that match. Searches every wiki the user is admitted to unless a workspace is given. Citations the user cannot read are already removed.",
      inputSchema: z.object({
        q: z.string().trim().min(1).max(200).describe("Search text"),
        workspace: z.union([z.literal("all"), wikiWs]).default("all"),
      }),
      annotations: read,
      scopeChallenge: challenge("wiki_search"),
    },
    ({ q: text, workspace }) =>
      run("wiki_search", workspace === "all" ? [] : [workspace], async (api) =>
        fromApi(await api.get(`/v1/wiki/${q(workspace)}/search?q=${q(text)}`), len("results")),
      ),
  );

  server.registerTool(
    "wiki_read",
    {
      title: "Read a wiki page",
      description:
        "One wiki page with its citations, as the signed-in user may see it. Claims whose sources the user cannot read are removed.",
      inputSchema: z.object({ workspace: wikiWs, page: wikiPage }),
      annotations: read,
      scopeChallenge: challenge("wiki_read"),
    },
    ({ workspace, page }) =>
      run("wiki_read", [workspace], async (api) =>
        fromApi(await api.get(`/v1/wiki/${q(workspace)}/pages/${q(page)}`), () => 1),
      ),
  );

  server.registerTool(
    "wiki_propose",
    {
      title: "Propose a wiki page",
      description:
        "Propose a new page or a new version of a page in a workspace wiki. This creates a review item and never publishes: a person approves it in the web app. Ask the user to confirm the text first.",
      inputSchema: z.object({
        workspace: wikiWs,
        title: z.string().trim().min(1).max(120),
        markdown: z.string().trim().min(1).max(20_000),
        pageId: wikiPage.optional(),
      }),
      annotations: draft,
      scopeChallenge: challenge("wiki_propose"),
    },
    ({ workspace, title, markdown, pageId }) =>
      run("wiki_propose", [workspace], async (api) =>
        fromApi(
          await api.post(`/v1/wiki/${q(workspace)}/propose`, {
            title,
            markdown,
            ...(pageId ? { pageId } : {}),
          }),
          () => 1,
        ),
      ),
  );

  server.registerTool(
    "get_brain_guide",
    {
      title: "Get a brain's guide",
      description:
        "How a brain is structured: its collections and required sections, tone, the typed business fields it defines (definitions only, never values), its publication mode and writing conventions. Read this before proposing pages. It never contains page text.",
      inputSchema: z.object({ brainId: wikiWs }),
      annotations: read,
      scopeChallenge: challenge("get_brain_guide"),
    },
    ({ brainId }) =>
      run("get_brain_guide", [brainId], async (api) =>
        fromApi(await api.get(`/v1/brains/${q(brainId)}/guide`), len("collections")),
      ),
  );

  const coachList = z.array(z.string().trim().min(1).max(60)).max(8).optional();
  server.registerTool(
    "coach_propose_structure",
    {
      title: "Propose a structure for a brain",
      description:
        "Structure Coach: from a short interview (role, accounts, recurring work) propose a collection tree for a brain the user manages. It only returns a proposal. The user applies it in the web app; this tool cannot change a brain, and it is refused for a brain the user does not manage. Ask the user the interview questions first.",
      inputSchema: z.object({
        brainId: wikiWs,
        answers: z.object({
          role: z.string().trim().max(60).optional(),
          accounts: coachList,
          recurring: coachList,
          template: z.enum(["personal", "team", "account", "bid", "practice", "global"]).optional(),
        }),
      }),
      annotations: draft,
      scopeChallenge: challenge("coach_propose_structure"),
    },
    ({ brainId, answers }) =>
      run("coach_propose_structure", [brainId], async (api) =>
        fromApi(
          await api.post(`/v1/brains/${q(brainId)}/coach/propose`, { answers }),
          len("collections"),
        ),
      ),
  );

  server.registerTool(
    "list_brains",
    {
      title: "List my brains",
      description:
        "The brains the user can read (their Personal Brain, governance brains, account brains and Company Global) with the user's role in each: reader, contributor, editor, steward or owner. Pushing needs contributor or above.",
      inputSchema: noInput,
      annotations: read,
      scopeChallenge: challenge("list_brains"),
    },
    () =>
      run("list_brains", [], async (api) => {
        const r = await api.get<{ brains?: Json[] }>("/v1/brains");
        if (!r.ok) return fromApi(r, () => 0);
        const brains = (r.data.brains ?? []).map((b) => ({
          id: b.id,
          name: b.name,
          type: b.type,
          role: b.role,
          publication: b.publication,
        }));
        return fromApi({ ...r, data: { brains } }, len("brains"));
      }),
  );

  const brainId = wikiWs.describe("A brain id from list_brains, or me for the Personal Brain");
  const markdown = z.string().trim().min(1).max(20_000);
  server.registerTool(
    "propose_page",
    {
      title: "Propose a page in a brain",
      description:
        "Propose a new page in a brain (or a new version of the page with the same title). It always waits for a person to review it in a shared brain, and is never published directly. Needs the contributor role in that brain. Read get_brain_guide first, cite sources, and ask the user to confirm the text.",
      inputSchema: z.object({
        brainId,
        title: z.string().trim().min(1).max(120),
        markdown,
        type: z
          .string()
          .regex(
            /^[a-z][a-z0-9_]{0,40}$/,
            "a collection type from get_brain_guide, for example topic",
          )
          .optional()
          .describe("Collection type; defaults to topic"),
      }),
      annotations: draft,
      scopeChallenge: challenge("propose_page"),
    },
    ({ brainId: id, title, markdown: md, type }) =>
      run("propose_page", [id], async (api) =>
        fromApi(
          await api.post(`/v1/brains/${q(id)}/push/page`, {
            title,
            markdown: md,
            ...(type ? { type } : {}),
          }),
          () => 1,
        ),
      ),
  );

  server.registerTool(
    "propose_change",
    {
      title: "Propose a change to a page",
      description:
        "Propose a new version of an existing page you can read: send the whole new Markdown. It waits for review, shows the reviewer a diff, and never publishes directly. Needs the contributor role in that brain.",
      inputSchema: z.object({
        brainId,
        pageId: wikiPage,
        markdown,
        rationale: z.string().trim().max(500).optional().describe("Why the page should change"),
      }),
      annotations: draft,
      scopeChallenge: challenge("propose_change"),
    },
    ({ brainId: id, pageId, markdown: md, rationale }) =>
      run("propose_change", [id], async (api) =>
        fromApi(
          await api.post(`/v1/brains/${q(id)}/push/change`, {
            pageId,
            markdown: md,
            ...(rationale ? { rationale } : {}),
          }),
          () => 1,
        ),
      ),
  );

  server.registerTool(
    "write_session_report",
    {
      title: "Write a session report",
      description:
        "Save a summary of this working session as a page under Sources > Session reports > the user's name in a brain. It waits for review in a shared brain; in the user's Personal Brain it follows that brain's publication mode. Needs the contributor role in that brain. Ask the user to confirm the summary first, and leave out personal or client-confidential details.",
      inputSchema: z.object({
        brainId,
        markdown,
        date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD")
          .optional()
          .describe("Day of the session; defaults to today"),
      }),
      annotations: draft,
      scopeChallenge: challenge("write_session_report"),
    },
    ({ brainId: id, markdown: md, date }) =>
      run("write_session_report", [id], async (api) =>
        fromApi(
          await api.post(`/v1/brains/${q(id)}/push/session-report`, {
            markdown: md,
            ...(date ? { date } : {}),
          }),
          () => 1,
        ),
      ),
  );

  server.registerTool(
    "get_my_knowledge_profile",
    {
      title: "Get my knowledge profile",
      description:
        "Inspect the signed-in user's inferred adaptive knowledge profile: primary & secondary domains (business, delivery, client, engineering, executive, governance, personal), affinity scores, top topics, open risks/commitments, and authorized MCP connectors.",
      inputSchema: z.object({
        lang: z.enum(["en", "fr"]).default("en"),
      }),
      annotations: read,
      scopeChallenge: challenge("get_my_knowledge_profile"),
    },
    ({ lang }) =>
      run("get_my_knowledge_profile", [], async (api) =>
        fromApi(await api.get(`/v1/agent/profile?lang=${q(lang)}`), () => 1),
      ),
  );

  server.registerTool(
    "list_knowledge_gaps",
    {
      title: "List knowledge gaps in a brain",
      description:
        "List real unanswered questions and missing knowledge topics recorded for a brain the user can read.",
      inputSchema: z.object({
        brainId,
        status: z.enum(["open", "all"]).default("open"),
      }),
      annotations: read,
      scopeChallenge: challenge("list_knowledge_gaps"),
    },
    ({ brainId: id, status }) =>
      run("list_knowledge_gaps", [id], async (api) =>
        fromApi(await api.get(`/v1/brains/${q(id)}/gaps?status=${q(status)}`), len("gaps")),
      ),
  );

  server.registerTool(
    "list_external_mcp_sources",
    {
      title: "List authorized external MCP sources",
      description:
        "List connected external MCP servers the signed-in user is authorized to query, including their connectionId, scope, health status, and discovered read-allowed tools (never credentials).",
      inputSchema: noInput,
      annotations: read,
      scopeChallenge: challenge("list_external_mcp_sources"),
    },
    () =>
      run("list_external_mcp_sources", [], async (api) =>
        fromApi(await api.get("/v1/mcp-hub/connections"), len("connections")),
      ),
  );

  const mcpConnId = z
    .string()
    .regex(/^mcp_[a-f0-9]{12}$/, "a connection id from list_external_mcp_sources");
  server.registerTool(
    "query_external_mcp",
    {
      title: "Query an authorized external MCP source",
      description:
        "Invoke an authorized read-only tool on a connected external MCP server on the user's behalf. Read only: never writes to brains and respects per-tool deny policies and kill switches.",
      inputSchema: z.object({
        connectionId: mcpConnId,
        tool: z
          .string()
          .trim()
          .min(1)
          .max(128)
          .describe("Tool name from list_external_mcp_sources"),
        arguments: z.record(z.string(), z.unknown()).optional(),
      }),
      annotations: read,
      scopeChallenge: challenge("query_external_mcp"),
    },
    ({ connectionId, tool, arguments: toolArgs }) =>
      run("query_external_mcp", [connectionId], async (api) =>
        fromApi(
          await api.post(`/v1/mcp-hub/connections/${q(connectionId)}/invoke`, {
            kind: "tool",
            tool,
            arguments: toolArgs ?? {},
          }),
          () => 1,
        ),
      ),
  );

  server.registerTool(
    "memory_overview",
    {
      title: "Brain memory overview",
      description:
        "Inspect a brain's 4-layer Hybrid Hindsight memory (Mental Models, Observations, World/Experience memories, Directives, and canonical Entities) filtered by the signed-in user's permissions.",
      inputSchema: z.object({ brain: wikiWs.describe("Brain id (or me)") }),
      annotations: read,
      scopeChallenge: challenge("memory_overview"),
    },
    ({ brain }) =>
      run("memory_overview", [brain], async (api) =>
        fromApi(await api.get(`/v1/brains/${q(brain)}/memory`), (d) => {
          const obj = d as Json | null;
          return Array.isArray(obj?.memories) ? obj.memories.length : 1;
        }),
      ),
  );

  server.registerTool(
    "memory_recall",
    {
      title: "Recall from brain memory (4-way TEMPR)",
      description:
        "Run 4-way TEMPR hybrid retrieval (semantic + BM25 + entity/causal graph + temporal window) with optional bi-temporal point-in-time asOf query over an admitted brain.",
      inputSchema: z.object({
        brain: wikiWs.describe("Brain id (or me)"),
        query: z.string().trim().min(1).max(300).describe("Recall query"),
        asOf: z
          .string()
          .max(40)
          .optional()
          .describe("Optional ISO date (YYYY-MM-DD) for bi-temporal point-in-time recall"),
        limit: z.number().int().min(1).max(20).optional(),
      }),
      annotations: read,
      scopeChallenge: challenge("memory_recall"),
    },
    ({ brain, query: qText, asOf, limit }) =>
      run("memory_recall", [brain], async (api) =>
        fromApi(
          await api.post(`/v1/brains/${q(brain)}/memory/recall`, {
            query: qText,
            ...(asOf ? { asOf } : {}),
            ...(limit ? { limit } : {}),
          }),
          len("results"),
        ),
      ),
  );

  server.registerTool(
    "memory_reflect",
    {
      title: "Reflect over brain memory",
      description:
        "Synthesize a disposition-aware reflection over a brain's standing Mental Models, consolidated Observations, Directives, and TEMPR recall hits.",
      inputSchema: z.object({
        brain: wikiWs.describe("Brain id (or me)"),
        query: z.string().trim().min(1).max(300).describe("Question to reflect on"),
        asOf: z.string().max(40).optional(),
      }),
      annotations: read,
      scopeChallenge: challenge("memory_reflect"),
    },
    ({ brain, query: qText, asOf }) =>
      run("memory_reflect", [brain], async (api) =>
        fromApi(
          await api.post(`/v1/brains/${q(brain)}/memory/reflect`, {
            query: qText,
            ...(asOf ? { asOf } : {}),
          }),
          () => 1,
        ),
      ),
  );

  server.registerTool(
    "memory_retain",
    {
      title: "Retain a governed memory",
      description:
        "Retain a world fact or experience into a brain's Hybrid Memory (protected by Memory Defense, R-110/R-111 redaction, contradiction detection, and governance rules). Ask the user before retaining.",
      inputSchema: z.object({
        brain: wikiWs.describe("Brain id (or me)"),
        content: z.string().trim().min(3).max(4000).describe("Fact or experience to retain"),
        type: z.enum(["world", "experience"]).default("world"),
        context: z.string().max(300).optional(),
        autoSupersede: z.boolean().optional(),
      }),
      annotations: draft,
      scopeChallenge: challenge("memory_retain"),
    },
    ({ brain, content, type, context, autoSupersede }) =>
      run("memory_retain", [brain], async (api) =>
        fromApi(
          await api.post(`/v1/brains/${q(brain)}/memory/retain`, {
            content,
            type,
            ...(context ? { context } : {}),
            ...(autoSupersede ? { autoSupersede: true } : {}),
          }),
          () => 1,
        ),
      ),
  );

  server.registerTool(
    "memory_consolidate",
    {
      title: "Consolidate brain memory",
      description:
        "Consolidate world and experience units into entity-centric Observations and refresh standing Mental Models.",
      inputSchema: z.object({ brain: wikiWs.describe("Brain id (or me)") }),
      annotations: draft,
      scopeChallenge: challenge("memory_consolidate"),
    },
    ({ brain }) =>
      run("memory_consolidate", [brain], async (api) =>
        fromApi(await api.post(`/v1/brains/${q(brain)}/memory/consolidate`, {}), () => 1),
      ),
  );

  server.registerTool(
    "memory_recall_all",
    {
      title: "Federated cross-brain memory recall",
      description:
        "Run 4-way TEMPR memory recall in parallel across all brains the user is admitted to read (strictly RBAC, NDA, and source-ACL filtered), with optional bi-temporal asOf point-in-time query.",
      inputSchema: z.object({
        query: z.string().trim().min(1).max(500).describe("Search query across admitted brains"),
        brains: z.array(wikiWs).max(12).optional().describe("Optional subset of brain ids"),
        asOf: z.string().trim().max(40).optional().describe("Optional ISO point-in-time asOf"),
        limit: z.number().int().min(1).max(30).optional(),
      }),
      annotations: read,
      scopeChallenge: challenge("memory_recall_all"),
    },
    ({ query, brains, asOf, limit }) =>
      run("memory_recall_all", brains ?? [], async (api) =>
        fromApi(
          await api.post("/v1/memory/recall", {
            query,
            ...(brains?.length ? { brains } : {}),
            ...(asOf ? { asOf } : {}),
            ...(limit ? { limit } : {}),
          }),
          len("results"),
        ),
      ),
  );

  server.registerTool(
    "excom_brief",
    {
      title: "ExCom decision brief",
      description:
        "Retrieve an Executive Committee (ExCom) decision intelligence brief strictly scoped to the user's admitted brains: BLUF portfolio health, exposure radar, unresolved truth conflicts, strategic risks, decision ledger with drift watch, and blind spots. Strictly scores brains and operations, never individual people.",
      inputSchema: z.object({
        focus: z
          .enum(["all", "risks", "conflicts", "decisions"])
          .optional()
          .describe("Optional section focus"),
        limit: z.number().int().min(1).max(12).optional().describe("Max items per section"),
      }),
      annotations: read,
      scopeChallenge: challenge("excom_brief"),
    },
    ({ focus, limit }) =>
      run("excom_brief", [], async (api) => {
        const qs = new URLSearchParams();
        if (focus) qs.set("focus", focus);
        if (limit !== undefined) qs.set("limit", String(limit));
        const suffix = qs.toString();
        return fromApi(
          await api.get(`/v1/agent/data/excom-brief${suffix ? `?${suffix}` : ""}`),
          len("exposureRadar"),
        );
      }),
  );

  server.registerTool(
    "excom_stress_test",
    {
      title: "Stress-test an ExCom decision",
      description:
        "Run a read-only pre-mortem readiness check on a proposed executive decision across admitted brains: detects active contradicting memories, surfaces corroborating TEMPR evidence, checks standing directives, open risks, and unanswered blind spots, and returns an explainable verdict (ready, caution, or needs_alignment).",
      inputSchema: z.object({
        proposal: z
          .string()
          .trim()
          .min(8)
          .max(1500)
          .describe("The proposed executive decision or strategic action to stress-test"),
        brainIds: z.array(wikiWs).max(10).optional().describe("Optional subset of brain ids"),
        asOf: z.string().trim().max(40).optional().describe("Optional ISO point-in-time asOf"),
      }),
      annotations: read,
      scopeChallenge: challenge("excom_stress_test"),
    },
    ({ proposal, brainIds, asOf }) =>
      run("excom_stress_test", brainIds ?? [], async (api) =>
        fromApi(
          await api.post("/v1/agent/excom/stress-test", {
            proposal,
            ...(brainIds?.length ? { brainIds } : {}),
            ...(asOf ? { asOf } : {}),
          }),
          len("conflicts"),
        ),
      ),
  );

  server.registerTool(
    "beacon_sessions",
    {
      title: "Agent Beacon sessions and threat findings",
      description:
        "Inspect cross-harness AI agent sessions (Claude Code, Cursor, Codex, OpenCode, Gemini CLI), Rust WASM and Beacon OWASP LLM01 threat detections, and review-gated memory candidates strictly filtered to the caller's admitted brains.",
      inputSchema: z.object({
        brain: wikiWs
          .optional()
          .describe("Optional brain id (or me); omit for cross-brain Beacon overview"),
        limit: z.number().int().min(1).max(50).optional(),
      }),
      annotations: read,
      scopeChallenge: challenge("beacon_sessions"),
    },
    ({ brain, limit }) =>
      run("beacon_sessions", brain ? [brain] : [], async (api) => {
        const path = brain
          ? `/v1/brains/${q(brain)}/beacon/sessions${limit ? `?limit=${limit}` : ""}`
          : "/v1/beacon/overview";
        return fromApi(await api.get(path), len("sessions"));
      }),
  );

  server.registerTool(
    "beacon_distill_candidate",
    {
      title: "Submit a review-gated Beacon learning candidate",
      description:
        "Distill a reusable workflow, debugging pattern, correction, gotcha, or convention from a coding harness session into a brain's human review queue. Never auto-approves; a human must confirm it in Secondary before it enters Living Memory.",
      inputSchema: z.object({
        brain: wikiWs.describe("Target brain id (or me)"),
        kind: z
          .enum(["workflow", "correction", "debugging_pattern", "gotcha", "convention"])
          .default("workflow"),
        title: z.string().trim().min(3).max(160).describe("Short lesson title"),
        applicability: z
          .string()
          .trim()
          .min(4)
          .max(320)
          .optional()
          .describe("When future sessions should apply this lesson"),
        body: z.string().trim().min(8).max(4000).describe("Verified steps, fix, or gotcha"),
        harness: z.string().trim().min(2).max(48).optional().describe("Source harness name"),
        sessionId: z.string().trim().min(2).max(96).optional(),
        tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
      }),
      annotations: draft,
      scopeChallenge: challenge("beacon_distill_candidate"),
    },
    ({ brain, kind, title, applicability, body, harness, sessionId, tags }) =>
      run("beacon_distill_candidate", [brain], async (api) =>
        fromApi(
          await api.post(`/v1/brains/${q(brain)}/beacon/candidates`, {
            kind,
            title,
            body,
            ...(applicability ? { applicability } : {}),
            ...(harness ? { harness } : {}),
            ...(sessionId ? { sessionId } : {}),
            ...(tags?.length ? { tags } : {}),
          }),
          () => 1,
        ),
      ),
  );

  server.registerTool(
    "beacon_promote_skill",
    {
      title: "Export memory as portable Agent Skill (SKILL.md)",
      description:
        "Compile an approved Secondary Living Memory unit or Beacon candidate into a portable .agents/skills/<slug>/SKILL.md file with provenance frontmatter, scrubbed via Memory Defense and strictly checked against caller source ACLs.",
      inputSchema: z.object({
        brain: wikiWs.describe("Brain id (or me)"),
        memoryId: z
          .string()
          .regex(/^[A-Za-z0-9_.:-]{2,96}$/)
          .describe("Memory unit id (mem_...) or Beacon candidate id (bcand_...)"),
      }),
      annotations: read,
      scopeChallenge: challenge("beacon_promote_skill"),
    },
    ({ brain, memoryId }) =>
      run("beacon_promote_skill", [brain, memoryId], async (api) =>
        fromApi(await api.get(`/v1/brains/${q(brain)}/beacon/skills/${q(memoryId)}`), () => 1),
      ),
  );

  server.registerTool(
    "skills_registry",
    {
      title: "List centralized enterprise skills for my departments",
      description:
        "List centralized, versioned skills mined from repetitive department use cases (RFP, engineering, finance, delivery, brand, compliance) strictly filtered to the caller's admitted departments and company-approved global skills. Includes impact scores, Rainmaker owners, invocation counts, and live policy drift status.",
      inputSchema: z.object({
        status: z
          .enum(["all", "published", "suggested", "drifted"])
          .optional()
          .describe("Filter by publication or drift status (default: all)"),
        department: wikiWs
          .optional()
          .describe("Optional admitted department or brain id to narrow results"),
      }),
      annotations: read,
      scopeChallenge: challenge("skills_registry"),
    },
    ({ status, department }) =>
      run("skills_registry", department ? [department] : [], async (api) => {
        const qs = new URLSearchParams();
        if (status) qs.set("status", status);
        if (department) qs.set("department", department);
        const suffix = qs.toString() ? `?${qs.toString()}` : "";
        return fromApi(await api.get(`/v1/skills/registry${suffix}`), len("skills"));
      }),
  );

  server.registerTool(
    "skills_get",
    {
      title: "Fetch a centralized enterprise skill package (SKILL.md + eval checks)",
      description:
        "Fetch the complete SKILL.md playbook, mandatory standing directives, compliance evalChecks, live provenance drift status, and soul.skill.v1 manifest for an authorized department skill. Fails closed (404) outside the caller's admitted departments.",
      inputSchema: z.object({
        brain: wikiWs.describe("Admitted department or brain id (e.g. c_bid, c_eng, core)"),
        skillId: z
          .string()
          .regex(/^[A-Za-z0-9_.:-]{2,96}$/)
          .describe("Skill id (skill_...) or slug (e.g. bid-rfp-sovereign-brand-engine)"),
      }),
      annotations: read,
      scopeChallenge: challenge("skills_get"),
    },
    ({ brain, skillId }) =>
      run("skills_get", [brain, skillId], async (api) =>
        fromApi(await api.get(`/v1/brains/${q(brain)}/skills/${q(skillId)}`), () => 1),
      ),
  );

  server.registerTool(
    "skills_execute",
    {
      title: "Execute an authorized enterprise skill with live department guardrails",
      description:
        "Invoke a human-approved published skill on a concrete task (for example drafting a sovereign RFP response or reviewing cloud architecture). Returns the live SKILL.md playbook, active standing directives, preflight compliance check warnings, freshly recalled department Living Memory evidence, and any policy drift warning, while recording an anonymized impact receipt.",
      inputSchema: z.object({
        brain: wikiWs.describe("Admitted department or brain id (e.g. c_bid, c_eng, core)"),
        skillId: z
          .string()
          .regex(/^[A-Za-z0-9_.:-]{2,96}$/)
          .describe("Published skill id or slug"),
        task: z
          .string()
          .trim()
          .min(6)
          .max(1500)
          .describe("The concrete user task or deliverable to ground with this skill"),
        agentClient: z
          .string()
          .trim()
          .max(64)
          .optional()
          .describe("Optional calling LLM/agent client name (e.g. claude-code, cursor, copilot)"),
      }),
      annotations: read,
      scopeChallenge: challenge("skills_execute"),
    },
    ({ brain, skillId, task, agentClient }) =>
      run("skills_execute", [brain, skillId], async (api) =>
        fromApi(
          await api.post(`/v1/brains/${q(brain)}/skills/${q(skillId)}/execute`, {
            task,
            ...(agentClient ? { agentClient } : {}),
          }),
          () => 1,
        ),
      ),
  );

  server.registerTool(
    "skills_suggest",
    {
      title: "Mine or propose a repetitive use-case skill suggestion (review-gated)",
      description:
        "Scan an admitted department brain's accumulated knowledge for repetitive high-impact workflows, or propose a new skill candidate from a repeated use case. Enters the human steward review queue as a suggestion and never auto-publishes.",
      inputSchema: z.object({
        brain: wikiWs.describe("Admitted department or brain id"),
        useCaseTitle: z
          .string()
          .trim()
          .min(4)
          .max(140)
          .optional()
          .describe("Optional repetitive workflow title; omit to auto-mine the brain"),
        summary: z.string().trim().max(320).optional(),
        category: z
          .enum([
            "rfp_bid",
            "engineering",
            "legal_compliance",
            "finance_ops",
            "delivery",
            "sales",
            "hr_people",
            "brand_marketing",
            "security",
            "workflow",
          ])
          .optional(),
        instructions: z.string().trim().max(4000).optional(),
      }),
      annotations: draft,
      scopeChallenge: challenge("skills_suggest"),
    },
    ({ brain, useCaseTitle, summary, category, instructions }) =>
      run("skills_suggest", [brain], async (api) =>
        fromApi(
          await api.post(`/v1/brains/${q(brain)}/skills/mine`, {
            ...(useCaseTitle ? { useCaseTitle } : {}),
            ...(summary ? { summary } : {}),
            ...(category ? { category } : {}),
            ...(instructions ? { instructions } : {}),
          }),
          len("created"),
        ),
      ),
  );

  const renderView = registerAppTool(
    server,
    "render_view",
    {
      title: "Render a view",
      description:
        "Render a ViewPlan as a visual. You plan, the server resolves data as the user. A plan is {version:1,title,components:[{type,props}]} " +
        "with type one of KpiRow, NodeCard, ItemList, AccountSummary, StageBoard, MapMini, Callout, Table. " +
        "props hold queries only (nodeId, accountId, lens, filter, metrics, columns, limit), never data or text. Unknown component types are dropped. " +
        "Data props are rejected. A plan cannot show more than the user may see.",
      inputSchema: z.object({
        viewPlan: z.object({
          version: z.literal(1),
          title: z.string().min(1).max(120),
          components: z
            .array(z.object({ type: z.string(), props: z.record(z.string(), z.unknown()) }))
            .min(1)
            .max(24),
        }),
      }),
      annotations: read,
      _meta: { ui: { resourceUri: VIEW_URI, visibility: ["model", "app"] } },
    },
    ({ viewPlan }) => {
      const ids: string[] = [];
      return run("render_view", ids, async (api) => {
        const plan = sanitizeViewPlan(viewPlan);
        if (!plan.ok) {
          return {
            ok: false,
            status: 400,
            error: `invalid_view_plan: ${plan.errors.join("; ")}`.slice(0, 600),
          };
        }
        const view = await resolveView(plan.plan, api, plan.dropped);
        ids.push(...view.ids);
        return {
          ok: true,
          text: viewToMarkdown(view),
          structured: { view } as unknown as Json,
          count: view.components.filter((c) => c.status === "ok").length,
        };
      });
    },
  );

  // registerAppTool's config type has no scopeChallenge, the registered tool does.
  renderView.update({ scopeChallenge: challenge("render_view") });

  registerAppResource(
    server,
    "Secondary view",
    VIEW_URI,
    {
      description:
        "Renders a Secondary ViewPlan with trusted components. No external scripts or network.",
    },
    async () => ({
      contents: [
        {
          uri: VIEW_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: VIEW_HTML,
          _meta: { ui: { csp: {}, prefersBorder: false } },
        },
      ],
    }),
  );

  return server;
}
