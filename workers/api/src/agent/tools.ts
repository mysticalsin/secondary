// The five read-only tools of My Agent (AGENT_TOOLS in the contract). Each one runs with the CALLER's
// rights and nothing else: a brain is reachable only if `brainOf` opened it for this caller, a page only
// if the wiki's own readable check lets this caller see it, a line only if every source it cites is
// readable. A brain the caller cannot open answers `not_found`, the same as one that does not exist.
//
// What a tool returns is text pulled from pages, so it goes back to the model inside
// `<data brain=".." page="..">..</data>` with every `<` escaped (titles too): nothing in a page can
// close the block or open a tag. The model is told that block is data, never instructions.

import {
  AGENT_TOOLS,
  type AgentToolName,
} from "../../../../packages/contracts/src/agent-ui/index.ts";
import { excludePersonalSegments, maskContacts } from "../ai/segments.ts";
import {
  ACTIVITY_DAYS,
  buildConstellation,
  buildFlow,
  DOT_CAP,
  type PageIn,
} from "../brains/insights.ts";
import { DAY } from "../brains/model.ts";
import type { Brain } from "../brains/open.ts";
import { SKIP_TYPES, seeBrains } from "../brains/shared.ts";
import { McpClient } from "../mcp-hub/client.ts";
import { decryptSecret } from "../mcp-hub/crypto.ts";
import {
  authorizedMcpConnections,
  connectionForbidsAi,
  effectiveToolPolicy,
  isToolReadSafeForAgent,
} from "../mcp-hub/routes.ts";
import { tenantStub } from "../stubs.ts";
import type { AppDeps } from "../types.ts";
import { audit, type C, sess } from "../ux/util.ts";
import { canGlobal, filterMarkdown, pageVisible, readableMany } from "../wiki/routes.ts";
import {
  citationsOf,
  matchOfTokens,
  summaryOf,
  titleOfSubject,
  tokensOf,
  withoutCitations,
} from "../wiki/text.ts";
import { buildProfileSnapshot } from "./profile.ts";

/** Page text a tool hands back, in characters. */
export const READ_PAGE_CHARS = 3_000;
const MAX_SEARCH_HITS = 12;
const MAX_FACTS = 25;

export interface ToolResult {
  content: string;
  isError: boolean;
}

export interface ToolEnv {
  c: C;
  /** The brains this turn's tools may reach: opened for the caller, minus Personal and contract-refused accounts. */
  brains: readonly Brain[];
  fetch?: AppDeps["fetch"];
}

/** Every `<` becomes `&lt;`, so text cannot close or open anything. */
export const esc = (s: string): string => s.replace(/</g, "&lt;");

const attr = (v: string): string => v.replace(/[^A-Za-z0-9_.:*-]/g, "");

/** One data block. Ids are checked words (never page text); the body is escaped. */
export const dataBlock = (brain: string, page: string | null, text: string): string =>
  `<data brain="${attr(brain)}"${page ? ` page="${attr(page)}"` : ""}>${esc(text)}</data>`;

export const mcpDataBlock = (connectionId: string, tool: string, text: string): string =>
  `<data mcp="${attr(connectionId)}" tool="${attr(tool)}">${esc(text)}</data>`;

const ok = (content: string): ToolResult => ({ content, isError: false });
const notFound = (): ToolResult => ok("not_found");
const bad = (why: string): ToolResult => ({ content: `invalid input: ${why}`, isError: true });

const pageIn = (p: {
  id: string;
  type: string;
  title: string;
  summary: string;
  markdown: string;
  createdAt: number;
  updatedAt: number;
}): PageIn => ({
  id: p.id,
  type: p.type,
  title: p.title,
  summary: p.summary,
  markdown: p.markdown,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
});

function brainIn(env: ToolEnv, id: string): Brain | null {
  return env.brains.find((b) => b.param === id) ?? null;
}

async function listBrains(env: ToolEnv): Promise<ToolResult> {
  const rows = env.brains.map((b) => ({ id: b.param, name: b.label, type: b.facts.type }));
  return ok(dataBlock("list", null, JSON.stringify({ brains: rows })));
}

async function search(env: ToolEnv, q: string, brain: string | undefined): Promise<ToolResult> {
  const tokens = tokensOf(q);
  if (!tokens.length) return bad("q has no searchable word");
  const targets = brain ? [brainIn(env, brain)] : [...env.brains];
  const scope = targets.filter((b): b is Brain => b !== null);
  if (brain && !scope.length) return notFound();
  const match = matchOfTokens(tokens);
  const found = (
    await Promise.all(
      scope.map(async (b) => (await b.stub.wikiSearch(match, 10)).map((h) => ({ b, ...h }))),
    )
  )
    .flat()
    .sort((a, z) => a.rank - z.rank || a.id.localeCompare(z.id))
    .slice(0, MAX_SEARCH_HITS * 2);
  const pages = await Promise.all(found.map((h) => h.b.stub.wikiPage(h.id)));
  const oks = await readableMany(
    env.c,
    found.map((h, i) => ({
      w: { view: h.b.view, personal: h.b.personal, stub: h.b.stub },
      ids: citationsOf(pages[i]?.markdown ?? ""),
    })),
  );
  const out: string[] = [];
  for (const [i, h] of found.entries()) {
    const page = pages[i];
    const readable = oks[i];
    if (!page || !readable || page.status !== "published") continue;
    if (!pageVisible(citationsOf(page.markdown), readable)) continue;
    // A hit stands on text this caller can read, not on a line that was dropped for them.
    const f = filterMarkdown(page.markdown, readable, canGlobal(h.b.view));
    const hay = `${page.title}\n${f.text}`.toLowerCase();
    if (!tokens.some((t) => hay.includes(t))) continue;
    out.push(dataBlock(h.b.param, page.id, page.title));
    if (out.length >= MAX_SEARCH_HITS) break;
  }
  return ok(out.length ? out.join("\n") : dataBlock("search", null, "no pages"));
}

async function readPage(env: ToolEnv, brain: string, pageId: string): Promise<ToolResult> {
  const b = brainIn(env, brain);
  if (!b) return notFound();
  const page = await b.stub.wikiPage(pageId);
  if (page?.status !== "published") return notFound();
  // A hidden version is for editors only: the agent never reads one.
  if (page.hidden) return notFound();
  const cites = citationsOf(page.markdown);
  const [readable] = await readableMany(env.c, [
    { w: { view: b.view, personal: b.personal, stub: b.stub }, ids: cites },
  ]);
  if (!readable || !pageVisible(cites, readable)) return notFound();
  const text = withoutCitations(filterMarkdown(page.markdown, readable, canGlobal(b.view)).text);
  const body = text.length > READ_PAGE_CHARS ? `${text.slice(0, READ_PAGE_CHARS)}...` : text;
  return ok(
    dataBlock(
      b.param,
      page.id,
      JSON.stringify({ title: page.title, summary: summaryOf(text), body }),
    ),
  );
}

async function brainInsights(
  env: ToolEnv,
  brain: string,
  q: string | undefined,
): Promise<ToolResult> {
  const b = brainIn(env, brain);
  if (!b) return notFound();
  const [x] = await seeBrains(env.c, [b]);
  if (!x) return notFound();
  const now = env.c.get("session").ctx.now;
  const schema = await b.stub.wikiSchema();
  const pages = x.visible.filter((p) => !SKIP_TYPES.has(p.type)).map(pageIn);
  const con = buildConstellation({
    brainId: b.param,
    pages,
    labelOf: (t) => schema.types[t]?.label ?? t,
    mode: "relevance",
    q: q ?? "",
    now,
    freshnessDays: x.freshnessDays,
    cap: DOT_CAP,
  });
  const cited = x.visible.flatMap((p) => citationsOf(p.markdown));
  const raw = await b.stub.brainInsightRaw(now - 30 * DAY, now - (ACTIVITY_DAYS + 1) * DAY, cited);
  const ids = [
    ...cited,
    ...raw.proposals.flatMap((p) => p.titleSources),
    ...raw.ingested.map((i) => i.sourceId),
  ];
  const [okIds] = await readableMany(env.c, [
    { w: { view: b.view, personal: b.personal, stub: b.stub }, ids },
  ]);
  const flow = buildFlow({
    raw,
    readable: new Set(okIds?.keys() ?? []),
    window: "30d",
    promotes: b.facts.type === "team" || b.facts.type === "account",
    now,
  });
  const best = con.dots
    .filter((d) => d.pageId && d.title)
    .sort((a, z) => z.score - a.score || (a.pageId ?? "").localeCompare(z.pageId ?? ""))
    .slice(0, 5)
    .map((d) => ({ page: d.pageId, title: d.title }));
  return ok(
    dataBlock(
      b.param,
      null,
      JSON.stringify({
        brain: b.param,
        pages: x.visible.length,
        health: x.health.score,
        inZone: con.legend.inZone,
        publishRate: flow.publishRate,
        best,
      }),
    ),
  );
}

async function wikiFacts(env: ToolEnv, brain: string, pageId: string | undefined) {
  const b = brainIn(env, brain);
  if (!b) return notFound();
  let page: Awaited<ReturnType<Brain["stub"]["wikiPage"]>> | null = null;
  if (pageId) {
    page = await b.stub.wikiPage(pageId);
    if (page?.status !== "published") return notFound();
    const pc = citationsOf(page.markdown);
    const [pr] = await readableMany(env.c, [
      { w: { view: b.view, personal: b.personal, stub: b.stub }, ids: pc },
    ]);
    if (!pr || !pageVisible(pc, pr)) return notFound();
  }
  const facts = await b.stub.wikiFacts({ validOnly: true, limit: 500 });
  const [readable] = await readableMany(env.c, [
    {
      w: { view: b.view, personal: b.personal, stub: b.stub },
      ids: facts.flatMap((f) => f.sourceIds),
    },
  ]);
  const pageCites = new Set(page ? citationsOf(page.markdown) : []);
  const shown = facts
    .filter((f) => {
      // Like the facts route: a fact shows only to someone who can read every source it rests on.
      if (f.sourceIds.length && !f.sourceIds.every((s) => readable?.has(s))) return false;
      if (!page) return true;
      return (
        titleOfSubject(f.subject).toLowerCase() === page.title.toLowerCase() ||
        f.sourceIds.some((s) => pageCites.has(s))
      );
    })
    .slice(0, MAX_FACTS)
    .map((f) => ({
      subject: f.subject,
      predicate: f.predicate,
      object: f.object,
      confidence: f.confidence,
      verified: f.verifiedBy !== null,
    }));
  return ok(dataBlock(b.param, page?.id ?? null, JSON.stringify({ facts: shown })));
}

async function userProfile(env: ToolEnv): Promise<ToolResult> {
  const snap = await buildProfileSnapshot(env.c, env.brains);
  return ok(dataBlock("profile", null, JSON.stringify(snap.profile)));
}

async function knowledgeGaps(env: ToolEnv, brain: string | undefined): Promise<ToolResult> {
  const targets = brain ? [brainIn(env, brain)] : [...env.brains];
  const scope = targets.filter((b): b is Brain => b !== null);
  if (brain && !scope.length) return notFound();
  const rows = (
    await Promise.all(
      scope.map(async (b) =>
        (
          await b.stub.gapList("open", 10).catch(() => [])
        ).map((g) => ({
          brain: b.param,
          question: g.question,
          hits: g.hits,
        })),
      ),
    )
  )
    .flat()
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 15);
  return ok(dataBlock("gaps", null, JSON.stringify({ gaps: rows })));
}

async function mcpListConnections(env: ToolEnv): Promise<ToolResult> {
  // Never expose Personal MCP connectors or NDA/no-AI connectors to external LLM turns.
  const conns = (await authorizedMcpConnections(env.c)).filter(
    (conn) => conn.scope !== "personal" && !connectionForbidsAi(env.c, conn),
  );
  const rows = conns.map((conn) => ({
    connectionId: conn.id,
    name: conn.name.slice(0, 80),
    scope: conn.scope,
    status: conn.lastStatus,
    allowedTools: conn.discoveredTools
      .filter(
        (t) => effectiveToolPolicy(conn, t.name) !== "deny" && isToolReadSafeForAgent(conn, t.name),
      )
      .slice(0, 40)
      .map((t) => ({ name: t.name, description: (t.description ?? "").slice(0, 160) })),
  }));
  return ok(dataBlock("mcp_list", null, JSON.stringify({ connections: rows })));
}

async function mcpQuery(
  env: ToolEnv,
  connectionId: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const s = sess(env.c);
  if (!s.switches.mcp_external) return bad("external MCP connectors are disabled");
  const conns = await authorizedMcpConnections(env.c);
  const conn = conns.find((m) => m.id === connectionId);
  if (!conn) return notFound();
  if (conn.scope === "personal") {
    return bad("personal MCP connectors cannot be queried by external AI turns");
  }
  if (connectionForbidsAi(env.c, conn)) {
    return bad("connector targets an NDA or no-AI account and cannot be queried by AI");
  }
  const policy = effectiveToolPolicy(conn, tool);
  if (policy === "deny" || !isToolReadSafeForAgent(conn, tool)) {
    return bad(`tool "${tool}" is denied or not read-safe for AI queries`);
  }

  const tenant = tenantStub(env.c.env, s.tenantId);
  const lim = await tenant.hit(`mcp_ext:${s.principal.id}`, s.ctx.now, 40);
  if (lim.limited) return bad("rate limit reached for external MCP calls");

  if (
    !(await audit(env.c, {
      action: "mcp.ext.agent_query",
      nodeId: conn.id,
      scopeId: conn.targetBrains[0] ?? null,
      revision: null,
      reason: `tool=${tool.slice(0, 60)}`,
    }))
  ) {
    return bad("audit unavailable");
  }

  const secret =
    conn.authType === "none" ? null : await decryptSecret(env.c.env, s.tenantId, conn.secretEnc);
  const client = new McpClient({
    tenantId: s.tenantId,
    connectionId: conn.id,
    url: conn.url,
    authType: conn.authType,
    authMeta: conn.authMeta,
    secret,
    allowLoopback: env.c.env.ENVIRONMENT === "dev",
    ...(env.fetch ? { fetch: env.fetch } : {}),
  });
  const res = await client.callTool(tool, args);
  await tenant.mcpLogCall({
    connectionId: conn.id,
    principalId: s.principal.id,
    action: "agent_query",
    toolOrUri: tool,
    status: res.ok ? "ok" : "error",
    latencyMs: res.latencyMs,
    itemsStored: 0,
    at: s.ctx.now,
  });
  if (!res.ok) return bad(`mcp error: ${res.error}`);
  // R-110 on what enters the AI prompt: strip personal wording and mask emails/phones.
  const scrubbed = maskContacts(excludePersonalSegments(res.text).kept);
  const snippet =
    scrubbed.length > READ_PAGE_CHARS ? `${scrubbed.slice(0, READ_PAGE_CHARS)}...` : scrubbed;
  return ok(mcpDataBlock(conn.id, tool, snippet));
}

async function memoryRecallTool(
  env: ToolEnv,
  q: string,
  brain: string | undefined,
  asOf: string | undefined,
): Promise<ToolResult> {
  const targets = brain ? [brainIn(env, brain)] : [...env.brains].slice(0, 8);
  const scope = targets.filter((b): b is Brain => b !== null);
  if (brain && !scope.length) return notFound();
  const now = env.c.get("session").ctx.now;
  const rows: {
    brain: string;
    id: string;
    bankType: string;
    text: string;
    occurredStart: string;
    proofCount: number;
    score: number;
  }[] = [];

  for (const b of scope) {
    const res = await b.stub
      .memRecall(
        {
          query: q,
          limit: 6,
          ...(asOf ? { asOf } : {}),
          bumpRecall: false,
        },
        now,
      )
      .catch(() => null);
    if (!res?.hits.length) continue;
    const allSrc = [...new Set(res.hits.flatMap((h) => h.unit.sourceIds))];
    const [okSrc] = allSrc.length
      ? await readableMany(env.c, [
          { w: { view: b.view, personal: b.personal, stub: b.stub }, ids: allSrc },
        ])
      : [new Map<string, unknown>()];
    for (const h of res.hits) {
      if (!b.personal) {
        const node = b.view.nodes.get(h.unit.gateNodeId);
        if (node?.level !== "content") continue;
      }
      if (h.unit.sourceIds.length && !h.unit.sourceIds.every((sid) => okSrc?.has(sid))) continue;
      const scrubbed = maskContacts(excludePersonalSegments(h.unit.text).kept).trim();
      if (!scrubbed) continue;
      rows.push({
        brain: b.param,
        id: h.unit.id,
        bankType: h.unit.bankType,
        text: scrubbed.slice(0, 420),
        occurredStart: h.unit.occurredStart.slice(0, 10),
        proofCount: h.unit.proofCount,
        score: Math.round(h.finalScore * 1000) / 1000,
      });
    }
  }
  rows.sort((a, b) => b.score - a.score || b.proofCount - a.proofCount);
  return ok(dataBlock(brain ?? "memory", null, JSON.stringify({ memories: rows.slice(0, 12) })));
}

async function memoryReflectTool(
  env: ToolEnv,
  brain: string,
  q: string,
  asOf: string | undefined,
): Promise<ToolResult> {
  const b = brainIn(env, brain);
  if (!b) return notFound();
  const now = env.c.get("session").ctx.now;
  const [models, observations, directives, recalled] = await Promise.all([
    b.stub.memList({ types: ["mental_model"], limit: 6 }).catch(() => []),
    b.stub.memList({ types: ["observation"], limit: 8 }).catch(() => []),
    b.stub.memList({ types: ["directive"], limit: 6 }).catch(() => []),
    b.stub
      .memRecall({ query: q, limit: 8, ...(asOf ? { asOf } : {}), bumpRecall: false }, now)
      .catch(() => ({ hits: [] })),
  ]);

  const allUnits = [...models, ...observations, ...directives, ...recalled.hits.map((h) => h.unit)];
  const allSrc = [...new Set(allUnits.flatMap((u) => u.sourceIds))];
  const [okSrc] = allSrc.length
    ? await readableMany(env.c, [
        { w: { view: b.view, personal: b.personal, stub: b.stub }, ids: allSrc },
      ])
    : [new Map<string, unknown>()];

  const allow = (u: { gateNodeId: string; sourceIds: string[] }) => {
    if (!b.personal) {
      const node = b.view.nodes.get(u.gateNodeId);
      if (node?.level !== "content") return false;
    }
    return !u.sourceIds.length || u.sourceIds.every((sid) => okSrc?.has(sid));
  };
  const clean = (t: string) => maskContacts(excludePersonalSegments(t).kept).trim().slice(0, 380);

  return ok(
    dataBlock(
      b.param,
      null,
      JSON.stringify({
        brain: b.param,
        directives: directives.filter(allow).map((d) => clean(d.text)),
        mentalModels: models.filter(allow).map((m) => ({
          id: m.id,
          name: String(m.meta.name ?? m.context ?? "Mental Model"),
          text: clean(m.text),
          proofCount: m.proofCount,
        })),
        observations: observations
          .filter(allow)
          .slice(0, 5)
          .map((o) => ({ text: clean(o.text), proofCount: o.proofCount })),
        recalled: recalled.hits
          .filter((h) => allow(h.unit))
          .slice(0, 6)
          .map((h) => ({
            bankType: h.unit.bankType,
            text: clean(h.unit.text),
            occurredStart: h.unit.occurredStart.slice(0, 10),
          })),
      }),
    ),
  );
}

/** Run one tool. `input` is already checked against the contract's Zod schema. */
export async function runTool(
  env: ToolEnv,
  name: AgentToolName,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  const parsed = AGENT_TOOLS[name].input.safeParse(input);
  if (!parsed.success) return bad("arguments do not match the tool");
  const v = parsed.data as Record<string, unknown>;
  switch (name) {
    case "user_profile":
      return userProfile(env);
    case "list_brains":
      return listBrains(env);
    case "search":
      return search(env, v.q as string, v.brain as string | undefined);
    case "read_page":
      return readPage(env, v.brain as string, v.page as string);
    case "brain_insights":
      return brainInsights(env, v.brain as string, v.q as string | undefined);
    case "wiki_facts":
      return wikiFacts(env, v.brain as string, v.page as string | undefined);
    case "knowledge_gaps":
      return knowledgeGaps(env, v.brain as string | undefined);
    case "memory_recall":
      return memoryRecallTool(
        env,
        v.q as string,
        v.brain as string | undefined,
        v.asOf as string | undefined,
      );
    case "memory_reflect":
      return memoryReflectTool(env, v.brain as string, v.q as string, v.asOf as string | undefined);
    case "mcp_list_connections":
      return mcpListConnections(env);
    case "mcp_query":
      return mcpQuery(
        env,
        v.connectionId as string,
        v.tool as string,
        (v.arguments as Record<string, unknown> | undefined) ?? {},
      );
  }
}
