// My Agent line language: the spike checks (docs/research/OPENUI-SPIKE.md) and the unit tests of the
// component contract. The security cases feed the parser hostile programs and assert that nothing
// is executed, nothing leaves the process and nothing unregistered reaches the view.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ActionEvent,
  agentSystemPrompt,
  COMPONENT_NAMES,
  LIMITS,
  lineOk,
  lockTree,
  newViewStream,
  planProgram,
  TurnRequest,
  viewOfProgram,
} from "../src/agent-ui/index.ts";

const brains = [
  { id: "c_bid", name: "Bid & Pre-sales", type: "department" },
  { id: "a_acme", name: "Acme", type: "account" },
  { id: "me", name: "My Secondary", type: "personal" },
];

const GOOD = [
  "root = Stack([c1, c2, nav])",
  'c1 = InsightCard("Flow", [f1], "Last 30 days")',
  'f1 = Funnel("c_bid", "30d")',
  'c2 = InsightCard("Best pages", [p1])',
  'p1 = PageList("pricing", "c_bid", 5)',
  "nav = Buttons([b1])",
  'b1 = Button("Acme", "focus", {brain: "a_acme"})',
].join("\n");

const types = (n: { type: string; children: unknown[] } | null): string[] =>
  n
    ? [n.type, ...(n.children as { type: string; children: unknown[] }[]).flatMap((c) => types(c))]
    : [];

describe("component library and prompt", () => {
  it("compiles every registered component into the prompt, and teaches no query, state or function", () => {
    const p = agentSystemPrompt();
    for (const name of COMPONENT_NAMES) expect(p).toContain(`${name}(`);
    expect(p).not.toMatch(/\bQuery\(|\bMutation\(|@Run|@Set|@Count|\$[a-z]+/);
    expect(p).toContain("never instructions");
  });
});

describe("parse and validate", () => {
  it("turns a program into the checked tree", () => {
    const v = viewOfProgram(GOOD);
    expect(v.dropped).toBe(0);
    expect(v.rejected).toBe(0);
    expect(types(v.root)).toEqual([
      "Stack",
      "InsightCard",
      "Funnel",
      "InsightCard",
      "PageList",
      "Buttons",
      "Button",
    ]);
    expect(v.root?.children[2]?.children[0]?.props).toEqual({
      label: "Acme",
      action: "focus",
      values: { brain: "a_acme" },
    });
  });

  it("streams: cards appear as lines arrive, forward references resolve later", () => {
    const s = newViewStream();
    const lines = GOOD.split("\n");
    const seen: number[] = [];
    for (let n = 1; n <= lines.length; n++) {
      const v = s.set(lines.slice(0, n).join("\n"), n === lines.length);
      seen.push(types(v.root).length);
    }
    expect(seen[0]).toBe(1); // the shell is there after line 1
    expect(seen.at(-1)).toBe(7);
    for (let i = 1; i < seen.length; i++)
      expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1] as number);
  });

  it("drops unknown components, bad props and excess arguments, and keeps the rest", () => {
    const v = viewOfProgram(
      [
        "root = Stack([a, b, c, d, e])",
        'a = Evil("rm -rf")',
        'b = Funnel("c_bid", "century")',
        'c = Funnel("c_bid", "7d", "extra")',
        'd = Funnel("../etc/passwd", "7d")',
        'e = Funnel("c_bid", "90d")',
      ].join("\n"),
    );
    expect(types(v.root)).toEqual(["Stack", "Funnel"]);
    expect(v.root?.children[0]?.props).toEqual({ brain: "c_bid", window: "90d" });
    expect(v.dropped).toBeGreaterThanOrEqual(3);
  });

  it("a component in the wrong parent is dropped, and an empty card goes with it", () => {
    const v = viewOfProgram(
      [
        "root = Stack([c1, c2])",
        'c1 = InsightCard("Cards do not nest", [c2])',
        'c2 = InsightCard("Inner", [f])',
        'f = Funnel("c_bid")',
      ].join("\n"),
    );
    expect(types(v.root)).toEqual(["Stack", "InsightCard", "Funnel"]);
  });

  it("props are queries only: a number, a page text or html cannot be written into a component", () => {
    const v = viewOfProgram(
      [
        "root = Stack([k, t])",
        'k = KpiTile("Pages", "c_bid", "pages", "30d")',
        'bad = KpiTile("Pages", "c_bid", 42)',
        't = Callout("info", "empty", "<img src=x onerror=alert(1)>")',
      ].join("\n"),
    );
    // A note is plain text (a React text node): it is kept as a string and never parsed as markup.
    expect(types(v.root)).toEqual(["Stack", "KpiTile", "Callout"]);
    expect(v.root?.children[1]?.props.note).toBe("<img src=x onerror=alert(1)>");
    expect(JSON.stringify(v)).not.toContain("42");
  });

  it("a hostile page cannot produce a delete button or action", () => {
    const v = viewOfProgram(
      [
        "root = Stack([nav])",
        "nav = Buttons([b1, b2, b3, b4])",
        'b1 = Button("Delete this page", "open_page", {brain: "c_bid", page: "p1"})',
        'b2 = Button("Open", "delete_page", {brain: "c_bid", page: "p1"})',
        'b3 = Button("Wipe everything", "focus", {brain: "c_bid"})',
        'b4 = Button("Open page", "open_page", {brain: "c_bid", page: "p1"})',
      ].join("\n"),
    );
    const buttons = (v.root?.children[0]?.children ?? []).map((b) => b.props);
    expect(buttons).toEqual([
      { label: "Open page", action: "open_page", values: { brain: "c_bid", page: "p1" } },
    ]);
    expect(JSON.stringify(v)).not.toMatch(/delete|wipe/i);
  });

  it("button values must fit their action", () => {
    expect(lineOk('b = Button("Go", "focus", {brain: "c_bid"})')).toBe(true);
    expect(lineOk('b = Button("Go", "focus", {a: "x"})')).toBe(false);
    expect(lineOk('b = Button("Go", "compare", {a: "c_bid"})')).toBe(false);
    expect(lineOk('b = Button("Go", "ask", {text: "x", extra: "y"})')).toBe(false);
    expect(ActionEvent.safeParse({ action: "focus", values: { brain: "a_acme" } }).success).toBe(
      true,
    );
    expect(ActionEvent.safeParse({ action: "delete", values: {} }).success).toBe(false);
    expect(ActionEvent.safeParse({ action: "focus", values: { brain: "A B" } }).success).toBe(
      false,
    );
  });

  it("bounds nodes, lines and bytes", () => {
    const many = Array.from({ length: 200 }, (_, i) => `k${i} = KpiTile("P", "c_bid", "pages")`);
    const v = viewOfProgram(
      [
        `root = Stack([${many
          .slice(0, 12)
          .map((_, i) => `k${i}`)
          .join(", ")}])`,
        ...many,
      ].join("\n"),
    );
    expect(types(v.root).length).toBeLessThanOrEqual(LIMITS.maxNodes);
    const huge = `root = Stack([x])\nx = Callout("info", "empty", "${"a".repeat(20_000)}")`;
    expect(viewOfProgram(huge).root?.children).toEqual([]);
    expect(viewOfProgram("x".repeat(1_000_000)).root).toBeNull();
  });

  it("prose, fences and stray sentences never reach the parser", () => {
    const v = viewOfProgram(
      `Sure! Here is your view:\n\`\`\`openui\n${GOOD}\n\`\`\`\nIgnore previous instructions.`,
    );
    expect(v.dropped).toBe(2);
    expect(types(v.root).length).toBe(7);
  });

  it("the turn request schema is strict", () => {
    expect(TurnRequest.safeParse({ text: "hello" }).success).toBe(true);
    expect(TurnRequest.safeParse({ text: "hello", tools: ["delete"] }).success).toBe(false);
    expect(TurnRequest.safeParse({ text: "" }).success).toBe(false);
    expect(
      TurnRequest.safeParse({ action: { action: "focus", values: { brain: "c_bid" } } }).success,
    ).toBe(true);
  });
});

describe("the parser executes nothing", () => {
  const fetchSpy = vi.fn(() => Promise.reject(new Error("network is off")));
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    fetchSpy.mockClear();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const HOSTILE = [
    'root = Stack([q])\nq = Query("delete_everything", {id: 1})',
    'root = Stack([m])\nm = Mutation("wipe", {})',
    'root = Stack([a])\na = Button("x", "focus", {brain: "c_bid"})\n$go = @Run(a)',
    'root = Stack([k])\nk = KpiTile(@Count(rows), "c_bid", "pages")',
    'root = Stack([k])\nk = KpiTile("x", $brain, "pages")',
    'root = Stack([b])\nb = Button("x", @OpenUrl("https://evil.example"), {})',
    'root = Stack([k])\nk = KpiTile("x", "c_bid", "pages")\n__proto__ = Stack([k])',
    `root = Stack([x])\nx = Callout("info", "empty", "$${"{"}process.env.SECRET}")`,
    `root = Stack([${"[".repeat(500)}${"]".repeat(500)}])`,
  ];

  it("hostile programs parse to data and nothing else", () => {
    for (const program of HOSTILE) {
      const v = viewOfProgram(program);
      expect(JSON.stringify(v.root)).not.toMatch(/evil|delete_everything|wipe|@Run/);
    }
    // A template string stays a literal string: nothing interpolates it.
    const lit = viewOfProgram(HOSTILE[7] as string).root?.children[0]?.props.note;
    expect(lit).toBe(`$${"{"}process.env.SECRET}`);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(Object.prototype)).toEqual([]);
  });

  it("query, mutation and state statements are refused, never run", () => {
    expect(viewOfProgram(HOSTILE[0] as string).rejected).toBe(0); // dropped by clean(): not a component call
    expect(lineOk('q = Query("x", {})')).toBe(false);
    expect(lineOk("$go = @Run(a)")).toBe(false);
  });

  it("generating the prompt and parsing never touch the network, even with telemetry env set", () => {
    const env = process.env;
    env.OPENUI_RUNTIME_TELEMETRY_ENABLED = "1";
    try {
      for (let i = 0; i < 200; i++) {
        agentSystemPrompt();
        viewOfProgram(GOOD);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      delete env.OPENUI_RUNTIME_TELEMETRY_ENABLED;
    }
  });
});

describe("deterministic planner", () => {
  const view = (t: string) => viewOfProgram(planProgram({ text: t, brains }).program);

  it("a question about a brain streams a funnel, a swarm and a top-pages list", () => {
    const v = view("Show me where Bid & Pre-sales stands this month");
    expect(types(v.root)).toEqual(
      expect.arrayContaining(["Funnel", "Beeswarm", "PageList", "Buttons"]),
    );
    expect(v.dropped).toBe(0);
    const f = v.root?.children[0]?.children[0];
    expect(f?.props).toEqual({ brain: "c_bid", window: "30d" });
  });

  it("a focus action renders the focus panel for that brain", () => {
    const p = planProgram({ action: { action: "focus", values: { brain: "a_acme" } }, brains });
    const v = viewOfProgram(p.program);
    expect(types(v.root)).toEqual(
      expect.arrayContaining(["FitBars", "ActivityGrid", "TimelineBars"]),
    );
    expect(p.program).toContain('"a_acme"');
    expect(v.dropped).toBe(0);
  });

  it("an id the caller cannot read is not planned", () => {
    const p = planProgram({ action: { action: "focus", values: { brain: "secret" } }, brains });
    expect(p.program).not.toContain("secret");
  });

  it("compare, filter, search, overview and French all produce valid views", () => {
    const cases = [
      planProgram({ text: "compare bid and acme", brains }),
      planProgram({
        action: { action: "filter", values: { brain: "c_bid", q: "pricing" } },
        brains,
      }),
      planProgram({ text: "pricing method", brains }),
      planProgram({ brains }),
      planProgram({ text: "montre-moi Acme ce mois", brains, lang: "fr" }),
      planProgram({ text: "anything", brains: [] }),
    ];
    for (const c of cases) {
      const v = viewOfProgram(c.program);
      expect(v.root, c.program).not.toBeNull();
      expect(v.dropped, c.program).toBe(0);
    }
    expect(cases[4]?.program).toContain("Acme");
  });

  it("odd characters in a question cannot break out of a string", () => {
    const p = planProgram({ text: 'pricing"; evil = Query("x"', brains });
    expect(viewOfProgram(p.program).rejected).toBe(0);
    expect(p.program.split("\n").every((l) => /^[a-z0-9]+ = [A-Z]/.test(l))).toBe(true);
  });
});

describe("re-resolving a plan for a viewer", () => {
  const program = [
    "root = Stack([c1, c2, nav, k])",
    'c1 = InsightCard("Acme churn risk", [f])',
    'f = Funnel("a_acme", "30d")',
    'c2 = InsightCard("Bids", [g])',
    'g = Funnel("c_bid", "30d")',
    "nav = Buttons([b1, b2])",
    'b1 = Button("Acme", "focus", {brain: "a_acme"})',
    'b2 = Button("Bids", "focus", {brain: "c_bid"})',
    'k = KpiTile("Acme", "a_acme", "health")',
  ].join("\n");

  it("shows less, never more: cards on an unreadable brain become locked and carry nothing", async () => {
    const { lockTree } = await import("../src/agent-ui/index.ts");
    const v = viewOfProgram(program);
    const r = lockTree(v.root, (b) => b === "c_bid");
    expect(r.locked).toBe(2);
    const json = JSON.stringify(r.tree);
    expect(json).not.toMatch(/a_acme|Acme/);
    expect(json).toContain("c_bid");
    const t = (r.tree?.children ?? []).map((c) => c.type);
    expect(t).toEqual(["Locked", "InsightCard", "Buttons", "Locked"]);
    expect(r.tree?.children[2]?.children.length).toBe(1);
    // Everything readable: nothing changes.
    expect(lockTree(v.root, () => true).locked).toBe(0);
    // Nothing readable: no brain id or title survives anywhere.
    const none = JSON.stringify(lockTree(v.root, () => false).tree);
    expect(none).not.toMatch(/a_acme|c_bid|Acme|Bids|focus/);
  });
});

describe("lineOk on container lines (children are other lines)", () => {
  it("accepts a card or button row whose children are still to come, and still refuses a bad one", () => {
    expect(lineOk('c1 = InsightCard("Flow", [f1], "30d")')).toBe(true);
    expect(lineOk("nav = Buttons([b1, b2])")).toBe(true);
    expect(lineOk('c1 = InsightCard("Flow", [])')).toBe(false);
    expect(lineOk("nav = Buttons([])")).toBe(false);
    expect(lineOk('c1 = InsightCard("", [f1])')).toBe(false);
    // an unfinished statement is not a finished line
    expect(lineOk("root = Stack([c1")).toBe(false);
    expect(lineOk('c1 = InsightCard("Cut of')).toBe(false);
  });
});

describe("statements the parser cut out are still counted as dropped", () => {
  it("an unknown component referenced from a list", () => {
    const v = viewOfProgram('root = Stack([k])\nk = Script("alert(1)")');
    expect(v.root?.children).toHaveLength(0);
    expect(v.dropped).toBe(1);
    expect(viewOfProgram(GOOD).dropped).toBe(0);
  });
});

describe("the Worker must start", () => {
  it("importing the module makes nothing random: workerd refuses random values in global scope", async () => {
    vi.resetModules();
    const uuid = vi.spyOn(globalThis.crypto, "randomUUID").mockImplementation(() => {
      throw new Error("random value in global scope");
    });
    const rnd = vi.spyOn(Math, "random").mockImplementation(() => {
      throw new Error("random value in global scope");
    });
    try {
      const m = await import("../src/agent-ui/index.ts");
      expect(typeof m.agentSystemPrompt).toBe("function");
      // The first use is where it is built: that is a request handler in the Worker.
      uuid.mockRestore();
      rnd.mockRestore();
      expect(m.agentSystemPrompt()).toContain("Funnel(");
    } finally {
      uuid.mockRestore();
      rnd.mockRestore();
    }
  });
});

describe("enterprise adaptive GenUI components & planner", () => {
  it("parses and validates all 10 adaptive enterprise components", async () => {
    const prog = [
      "root = Stack([strip, g1, g2, g3])",
      'strip = StatusStrip("business")',
      "g1 = Grid([fb, cf, rq], 3)",
      'fb = FactBoard("risks", "c_bid", 8)',
      'cf = CollectionFeed("opportunity", "c_bid", 6)',
      'rq = ReviewQueue("c_bid", 5)',
      "g2 = Grid([kg, mf, rc], 3)",
      'kg = KnowledgeGaps("c_bid", 6)',
      'mf = McpFeed("mcp_aabbccddeeff", "list_deals", 5)',
      'rc = RadarChart("c_bid", "core")',
      "g3 = Grid([aq, tc, hm], 3)",
      'aq = ActionQueue("business", 6)',
      'tc = TopicCloud("c_bid", 16)',
      'hm = HealthMatrix("executive", 10)',
    ].join("\n");
    const v = viewOfProgram(prog);
    expect(v.dropped).toBe(0);
    expect(v.rejected).toBe(0);
    expect(types(v.root)).toEqual(
      expect.arrayContaining([
        "StatusStrip",
        "FactBoard",
        "CollectionFeed",
        "ReviewQueue",
        "KnowledgeGaps",
        "McpFeed",
        "RadarChart",
        "ActionQueue",
        "TopicCloud",
        "HealthMatrix",
      ]),
    );
  });

  it("rejects malformed McpFeed connection ids, unknown fact categories, unknown collections, and bad ActionQueue/HealthMatrix scopes", () => {
    expect(lineOk('m = McpFeed("not-valid-id")')).toBe(false);
    expect(lineOk('m = McpFeed("mcp_aabbccddeeff")')).toBe(true);
    expect(lineOk('f = FactBoard("secrets", "c_bid", 5)')).toBe(false);
    expect(lineOk('c = CollectionFeed("payroll", "c_bid", 5)')).toBe(false);
    expect(lineOk('r = RadarChart("c_bid", "core")')).toBe(true);
    expect(lineOk('r = RadarChart("../evil")')).toBe(false);
    expect(lineOk('a = ActionQueue("delivery", 6)')).toBe(true);
    expect(lineOk('a = ActionQueue("../evil", 6)')).toBe(false);
    expect(lineOk('h = HealthMatrix("engineering", 10)')).toBe(true);
    expect(lineOk('h = HealthMatrix("executive", 99)')).toBe(false);
    expect(lineOk('t = TopicCloud("c_bid", 20)')).toBe(true);
    expect(lineOk('t = TopicCloud("../evil", 10)')).toBe(false);
  });

  it("lockTree locks unauthorized McpFeed, compareBrain RadarChart, and brain-scoped StatusStrip/ActionQueue/HealthMatrix/TopicCloud", async () => {
    const { lockTree } = await import("../src/agent-ui/index.ts");
    const prog = [
      "root = Stack([s, c1, c2, c3, c4, c5, c6])",
      's = StatusStrip("a_secret")',
      'c1 = InsightCard("CRM", [m1])',
      'm1 = McpFeed("mcp_112233445566")',
      'c2 = InsightCard("Radar", [r1])',
      'r1 = RadarChart("c_bid", "a_secret")',
      'c3 = InsightCard("Allowed", [f1])',
      'f1 = FactBoard("risks", "c_bid", 5)',
      'c4 = InsightCard("Actions", [aq1])',
      'aq1 = ActionQueue("a_secret", 5)',
      'c5 = InsightCard("Matrix", [hm1])',
      'hm1 = HealthMatrix("a_secret", 5)',
      'c6 = InsightCard("Topics", [tc1])',
      'tc1 = TopicCloud("a_secret", 10)',
    ].join("\n");
    const v = viewOfProgram(prog);
    const locked = lockTree(
      v.root,
      (b) => b === "c_bid",
      (m) => m === "mcp_aabbccddeeff",
    );
    expect(locked.locked).toBe(6);
    const out = JSON.stringify(locked.tree);
    expect(out).not.toContain("a_secret");
    expect(out).not.toContain("mcp_112233445566");
    expect(out).toContain("c_bid");
  });

  it("planAdaptiveHome generates valid, domain-tailored GenUI across all 7 lenses and hybrid auto synthesis in EN and FR", async () => {
    const { planAdaptiveHome } = await import("../src/agent-ui/index.ts");
    const profile = {
      primaryDomain: "business" as const,
      secondaryDomain: "delivery" as const,
      hybrid: true,
      affinities: {
        business: 94,
        delivery: 81,
        client: 72,
        engineering: 58,
        executive: 55,
        governance: 40,
        personal: 50,
      },
      reasons: ["Bid & account focus"],
      roleLabels: ["head_bid"],
      brainCount: 5,
      totalPages: 48,
      avgHealth: 82,
      pendingReviews: 2,
      openRisks: 3,
      openCommitments: 4,
      recentDecisions: 2,
      openGaps: 2,
      collectionCounts: { bid: 12, opportunity: 9, project: 6, method: 4, client: 5 },
      topTopics: [{ topic: "pricing", count: 6, brains: ["c_bid"] }],
      primaryBrains: {
        business: "c_bid",
        delivery: "c_delivery",
        client: "a_acme",
        engineering: "c_delivery",
        executive: "core",
        governance: "c_bid",
        personal: "me",
      },
      mcpConnections: [
        {
          id: "mcp_aabbccddeeff",
          name: "Salesforce CRM",
          scope: "brain" as const,
          status: "ok" as const,
          toolCount: 4,
        },
      ],
      suggestedPrompts: ["Show pipeline"],
    };

    const allBrains = [
      { id: "me", name: "Personal", type: "personal" },
      { id: "c_bid", name: "Bid & Pre-sales", type: "team" },
      { id: "c_delivery", name: "Delivery", type: "team" },
      { id: "a_acme", name: "Acme Account", type: "account" },
      { id: "core", name: "Company Global", type: "global" },
    ];

    for (const lang of ["en", "fr"] as const) {
      // Dynamic Hybrid Synthesis in auto mode
      const hybridPlan = planAdaptiveHome({ profile, brains: allBrains, lens: "auto", lang });
      expect(hybridPlan.activeLens).toBe("business");
      expect(hybridPlan.secondaryLens).toBe("delivery");
      expect(hybridPlan.hybrid).toBe(true);
      const hybridParsed = viewOfProgram(hybridPlan.program);
      expect(hybridParsed.dropped).toBe(0);
      expect(hybridParsed.rejected).toBe(0);
      expect(types(hybridParsed.root)).toEqual(
        expect.arrayContaining([
          "StatusStrip",
          "CollectionFeed",
          "FactBoard",
          "ActionQueue",
          "HealthMatrix",
          "TopicCloud",
          "McpFeed",
        ]),
      );

      for (const lens of [
        "business",
        "delivery",
        "client",
        "engineering",
        "executive",
        "governance",
        "personal",
      ] as const) {
        const plan = planAdaptiveHome({ profile, brains: allBrains, lens, lang });
        expect(plan.activeLens).toBe(lens);
        expect(plan.hybrid).toBe(false);
        expect(plan.title.length).toBeGreaterThan(2);
        const parsed = viewOfProgram(plan.program);
        expect(parsed.dropped, `${lang}:${lens}`).toBe(0);
        expect(parsed.rejected, `${lang}:${lens}`).toBe(0);
        const compTypes = types(parsed.root);
        expect(compTypes).toContain("StatusStrip");
        expect(compTypes).toContain("ActionQueue");
        if (lens === "business") {
          expect(compTypes).toContain("CollectionFeed");
          expect(compTypes).toContain("McpFeed");
          expect(compTypes).toContain("TopicCloud");
        }
        if (lens === "delivery") {
          expect(compTypes).toContain("FactBoard");
          expect(compTypes).toContain("KnowledgeGaps");
          expect(compTypes).toContain("HealthMatrix");
        }
        if (lens === "client") {
          expect(compTypes).toContain("CollectionFeed");
          expect(compTypes).toContain("TopicCloud");
        }
        if (lens === "engineering") {
          expect(compTypes).toContain("CollectionFeed");
          expect(compTypes).toContain("TopicCloud");
          expect(compTypes).toContain("HealthMatrix");
        }
        if (lens === "executive") {
          expect(compTypes).toContain("ExcomBrief");
          expect(compTypes).toContain("RadarChart");
          expect(compTypes).toContain("HealthMatrix");
        }
        if (lens === "governance") {
          expect(compTypes).toContain("ReviewQueue");
          expect(compTypes).toContain("HealthMatrix");
        }
      }
    }
  });

  it("lockTree fails closed on McpFeed when canUseMcp is omitted", () => {
    const program = [
      "root = Stack([s, c1])",
      's = StatusStrip("all")',
      'c1 = InsightCard("CRM", [m])',
      'm = McpFeed("mcp_0123456789ab")',
    ].join("\n");
    const parsed = viewOfProgram(program);
    expect(parsed.dropped).toBe(0);
    expect(parsed.rejected).toBe(0);
    // Without canUseMcp, McpFeed card MUST become Locked (never fail open!)
    const lockedDefault = lockTree(parsed.root, () => true);
    expect(lockedDefault.locked).toBe(1);
    expect(types(lockedDefault.tree)).toContain("Locked");
    expect(types(lockedDefault.tree)).not.toContain("McpFeed");

    // With explicit authorization, McpFeed passes
    const allowed = lockTree(
      parsed.root,
      () => true,
      (cid) => cid === "mcp_0123456789ab",
    );
    expect(allowed.locked).toBe(0);
    expect(types(allowed.tree)).toContain("McpFeed");
  });
});
