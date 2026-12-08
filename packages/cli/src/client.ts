// Typed Secondary API HTTP + SSE client for the CLI and stdio MCP bridge.
// Sends `Authorization: Bearer sec_pat_...` strictly over headers (never URL query params).

export interface ClientOpts {
  baseUrl: string;
  token: string;
  fetch?: typeof globalThis.fetch;
}

export class SecondaryApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;

  constructor(status: number, code: string, message: string, body?: unknown) {
    super(message);
    this.name = "SecondaryApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

export interface AskStreamEvent {
  event: string;
  data: unknown;
}

export class SecondaryClient {
  readonly baseUrl: string;
  private readonly token: string;
  private readonly doFetch: typeof globalThis.fetch;

  constructor(opts: ClientOpts) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.token = opts.token;
    this.doFetch = opts.fetch ?? globalThis.fetch;
  }

  async request<T = unknown>(
    method: string,
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const url = `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${this.token}`,
    };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const res = await this.doFetch(url, init);
    const raw = await res.text();
    let parsed: unknown = null;
    if (raw.trim()) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = raw;
      }
    }
    if (!res.ok) {
      const o = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
      const code = typeof o.error === "string" ? o.error : `http_${res.status}`;
      const reason = typeof o.reason === "string" ? o.reason : code;
      throw new SecondaryApiError(res.status, code, `${reason} (HTTP ${res.status})`, parsed);
    }
    return parsed as T;
  }

  me() {
    return this.request<Record<string, unknown>>("GET", "/v1/me");
  }
  profile(lang: "en" | "fr" = "en") {
    return this.request<Record<string, unknown>>("GET", `/v1/agent/profile?lang=${lang}`);
  }
  agentConfig() {
    return this.request<{ mcpUrl: string | null }>("GET", "/v1/agents/config");
  }
  brains() {
    return this.request<{ brains: Record<string, unknown>[] }>("GET", "/v1/brains");
  }
  brain(id: string) {
    return this.request<Record<string, unknown>>("GET", `/v1/brains/${encodeURIComponent(id)}`);
  }
  brainGuide(id: string) {
    return this.request<Record<string, unknown>>(
      "GET",
      `/v1/brains/${encodeURIComponent(id)}/guide`,
    );
  }
  gaps(brainId: string, status: "open" | "all" = "open") {
    return this.request<Record<string, unknown>>(
      "GET",
      `/v1/brains/${encodeURIComponent(brainId)}/gaps?status=${status}`,
    );
  }
  graph(brainId: string) {
    return this.request<Record<string, unknown>>(
      "GET",
      `/v1/brains/${encodeURIComponent(brainId)}/graph`,
    );
  }
  search(query: string, workspace = "all") {
    return this.request<Record<string, unknown>>(
      "GET",
      `/v1/wiki/${encodeURIComponent(workspace)}/search?q=${encodeURIComponent(query)}`,
    );
  }
  readPage(workspace: string, pageId: string) {
    return this.request<Record<string, unknown>>(
      "GET",
      `/v1/wiki/${encodeURIComponent(workspace)}/pages/${encodeURIComponent(pageId)}`,
    );
  }
  pushPage(brainId: string, input: { title: string; markdown: string; type?: string }) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/v1/brains/${encodeURIComponent(brainId)}/push/page`,
      input,
    );
  }
  pushChange(brainId: string, input: { pageId: string; markdown: string; rationale?: string }) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/v1/brains/${encodeURIComponent(brainId)}/push/change`,
      input,
    );
  }
  pushSessionReport(brainId: string, input: { markdown: string; date?: string }) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/v1/brains/${encodeURIComponent(brainId)}/push/session-report`,
      input,
    );
  }
  exportBrain(target = "me") {
    return this.request<Record<string, unknown>>(
      "GET",
      `/v1/brain/export?target=${encodeURIComponent(target)}`,
    );
  }
  mcpList() {
    return this.request<{ enabled: boolean; connections: Record<string, unknown>[] }>(
      "GET",
      "/v1/mcp-hub/connections",
    );
  }
  mcpAdd(input: Record<string, unknown>) {
    return this.request<Record<string, unknown>>("POST", "/v1/mcp-hub/connections", input);
  }
  mcpDiscover(id: string) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/v1/mcp-hub/connections/${encodeURIComponent(id)}/discover`,
      {},
    );
  }
  mcpInvoke(
    id: string,
    input: {
      kind: "tool" | "resource";
      tool?: string;
      uri?: string;
      arguments?: Record<string, unknown>;
    },
  ) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/v1/mcp-hub/connections/${encodeURIComponent(id)}/invoke`,
      input,
    );
  }
  mcpStore(id: string, input: Record<string, unknown>) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/v1/mcp-hub/connections/${encodeURIComponent(id)}/store`,
      input,
    );
  }
  mcpSyncDue() {
    return this.request<Record<string, unknown>>("POST", "/v1/mcp-hub/sync-due", {});
  }
  memoryOverview(brainId: string) {
    return this.request<Record<string, unknown>>(
      "GET",
      `/v1/brains/${encodeURIComponent(brainId)}/memory`,
    );
  }
  memoryRetain(brainId: string, input: Record<string, unknown>) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/v1/brains/${encodeURIComponent(brainId)}/memory/retain`,
      input,
    );
  }
  memoryRecall(brainId: string, input: Record<string, unknown>) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/v1/brains/${encodeURIComponent(brainId)}/memory/recall`,
      input,
    );
  }
  memoryReflect(brainId: string, input: Record<string, unknown>) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/v1/brains/${encodeURIComponent(brainId)}/memory/reflect`,
      input,
    );
  }
  memoryConsolidate(brainId: string) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/v1/brains/${encodeURIComponent(brainId)}/memory/consolidate`,
      {},
    );
  }
  memoryAddMentalModel(brainId: string, input: { name: string; question: string }) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/v1/brains/${encodeURIComponent(brainId)}/memory/mental-models`,
      input,
    );
  }
  memoryAddDirective(brainId: string, input: { title?: string; text: string }) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/v1/brains/${encodeURIComponent(brainId)}/memory/directives`,
      input,
    );
  }
  memoryCausal(brainId: string, unitId: string, depth = 3) {
    return this.request<Record<string, unknown>>(
      "GET",
      `/v1/brains/${encodeURIComponent(brainId)}/memory/causal/${encodeURIComponent(unitId)}?depth=${depth}`,
    );
  }
  memoryTimeline(brainId: string, limit = 80) {
    return this.request<Record<string, unknown>>(
      "GET",
      `/v1/brains/${encodeURIComponent(brainId)}/memory/timeline?limit=${limit}`,
    );
  }
  memoryConflicts(brainId: string) {
    return this.request<Record<string, unknown>>(
      "GET",
      `/v1/brains/${encodeURIComponent(brainId)}/memory/conflicts`,
    );
  }
  memoryRecallAll(input: Record<string, unknown>) {
    return this.request<Record<string, unknown>>("POST", "/v1/memory/recall", input);
  }
  memoryReflectAll(input: Record<string, unknown>) {
    return this.request<Record<string, unknown>>("POST", "/v1/memory/reflect", input);
  }
  excomBrief(opts: { focus?: string; limit?: number } = {}) {
    const q = new URLSearchParams();
    if (opts.focus) q.set("focus", opts.focus);
    if (opts.limit) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return this.request<Record<string, unknown>>(
      "GET",
      `/v1/agent/data/excom-brief${qs ? `?${qs}` : ""}`,
    );
  }
  excomStressTest(input: { proposal: string; brainIds?: string[]; asOf?: string }) {
    return this.request<Record<string, unknown>>("POST", "/v1/agent/excom/stress-test", input);
  }
  beaconOverview() {
    return this.request<Record<string, unknown>>("GET", "/v1/beacon/overview");
  }
  beaconSessions(brainId: string, limit = 30) {
    return this.request<Record<string, unknown>>(
      "GET",
      `/v1/brains/${encodeURIComponent(brainId)}/beacon/sessions?limit=${limit}`,
    );
  }
  beaconScan(input: { events?: unknown[]; jsonl?: string; tools?: unknown[] }) {
    return this.request<Record<string, unknown>>("POST", "/v1/beacon/scan", input);
  }
  beaconIngest(
    brainId: string,
    input: {
      sessionId?: string;
      harness?: string;
      title?: string;
      repository?: string;
      branch?: string;
      events?: unknown[];
      jsonl?: string;
    },
  ) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/v1/brains/${encodeURIComponent(brainId)}/beacon/ingest`,
      input,
    );
  }
  beaconCreateCandidate(
    brainId: string,
    input: {
      kind?: string;
      title: string;
      applicability?: string;
      body: string;
      harness?: string;
      sessionId?: string;
      tags?: string[];
    },
  ) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/v1/brains/${encodeURIComponent(brainId)}/beacon/candidates`,
      input,
    );
  }
  beaconSkill(brainId: string, memoryId: string) {
    return this.request<Record<string, unknown>>(
      "GET",
      `/v1/brains/${encodeURIComponent(brainId)}/beacon/skills/${encodeURIComponent(memoryId)}`,
    );
  }

  /** Stream `/v1/ask` SSE events and collect answer text + wiki, memory & live MCP citations. */
  async ask(
    question: string,
    opts: {
      brain?: string;
      includeMcp?: boolean;
      onDelta?: (chunk: string) => void;
      onEvent?: (ev: AskStreamEvent) => void;
    } = {},
  ): Promise<{
    answer: string;
    citations: Record<string, unknown>[];
    memoryCitations: Record<string, unknown>[];
    mcpCitations: Record<string, unknown>[];
    unknown: boolean;
  }> {
    const url = `${this.baseUrl}/v1/ask`;
    const res = await this.doFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
        Authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify({
        q: question,
        ...(opts.brain ? { scope: opts.brain } : {}),
        ...(opts.includeMcp ? { includeMcp: true } : {}),
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      let code = `http_${res.status}`;
      let reason = code;
      try {
        const j = JSON.parse(text) as Record<string, unknown>;
        if (typeof j.error === "string") code = j.error;
        if (typeof j.reason === "string") reason = j.reason;
      } catch {
        // plain error text
      }
      throw new SecondaryApiError(res.status, code, `${reason} (HTTP ${res.status})`);
    }
    const raw = await res.text();
    let answer = "";
    const citations: Record<string, unknown>[] = [];
    const memoryCitations: Record<string, unknown>[] = [];
    const mcpCitations: Record<string, unknown>[] = [];
    let unknown = false;

    for (const block of raw.replace(/\r\n?/g, "\n").split("\n\n")) {
      let evName = "message";
      const dataLines: string[] = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) evName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
      }
      if (!dataLines.length) continue;
      let data: unknown = dataLines.join("\n");
      try {
        data = JSON.parse(data as string);
      } catch {
        // non-JSON SSE payload
      }
      opts.onEvent?.({ event: evName, data });
      const o = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
      if (evName === "delta" || evName === "chunk" || evName === "text") {
        const piece =
          typeof o.text === "string" ? o.text : typeof o.delta === "string" ? o.delta : "";
        if (piece) {
          answer += piece;
          opts.onDelta?.(piece);
        }
      } else if (evName === "answer" || evName === "done") {
        const bodyText =
          typeof o.markdown === "string"
            ? o.markdown
            : typeof o.answer === "string"
              ? o.answer
              : "";
        if (bodyText && !answer) {
          answer = bodyText;
          opts.onDelta?.(bodyText);
        }
        if (Array.isArray(o.citations)) {
          for (const c of o.citations) {
            if (c && typeof c === "object") citations.push(c as Record<string, unknown>);
          }
        }
        if (o.unknown === true) unknown = true;
      } else if (evName === "citation" && data && typeof data === "object") {
        citations.push(data as Record<string, unknown>);
      } else if (evName === "memory_citation" && data && typeof data === "object") {
        memoryCitations.push(data as Record<string, unknown>);
      } else if (evName === "mcp_citation" && data && typeof data === "object") {
        mcpCitations.push(data as Record<string, unknown>);
      }
    }
    return { answer, citations, memoryCitations, mcpCitations, unknown };
  }
}
