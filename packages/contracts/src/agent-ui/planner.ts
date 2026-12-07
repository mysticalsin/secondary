// The deterministic planner: no model, same line format. It answers when AI is off, over budget or
// unavailable, and it is what the dev mock uses. Pure: it only sees the brains the caller may read
// (id, name, type) and the text or action of the turn. It writes ids and fixed words, never data.

import {
  type ActiveLensId,
  type DomainLensId,
  hasControl,
  type UserKnowledgeProfile,
} from "./schemas.ts";

export interface BrainRef {
  id: string;
  name: string;
  type: string;
}

export type PlanInput = {
  text?: string;
  action?: { action: string; values: Record<string, string> };
  brains: readonly BrainRef[];
  lang?: "en" | "fr";
  profile?: UserKnowledgeProfile | null;
};

export interface AdaptiveHomeInput {
  profile: UserKnowledgeProfile;
  lens?: DomainLensId;
  brains: readonly BrainRef[];
  lang?: "en" | "fr";
}

type Words = Record<
  | "flow"
  | "health"
  | "pages"
  | "map"
  | "focus"
  | "compare"
  | "overview"
  | "found"
  | "last30"
  | "open"
  | "focusBtn"
  | "none"
  | "bizTitle"
  | "bizPipeline"
  | "bizClients"
  | "bizOffers"
  | "bizHealth"
  | "delTitle"
  | "delRisks"
  | "delDecisions"
  | "delProjects"
  | "delGaps"
  | "cliTitle"
  | "cliAccounts"
  | "cliTouchpoints"
  | "cliRisks"
  | "engTitle"
  | "engMethods"
  | "engDecisions"
  | "engExpertise"
  | "execTitle"
  | "execPortfolio"
  | "execRadar"
  | "execRisks"
  | "execFlow"
  | "govTitle"
  | "govReview"
  | "govGaps"
  | "govHealth"
  | "govFlow"
  | "persTitle"
  | "persMap"
  | "persActivity"
  | "actions"
  | "topics"
  | "matrix"
  | "mcpLive"
  | "risks"
  | "decisions"
  | "commitments"
  | "reviewQueue"
  | "gaps"
  | "radar"
  | "memoryPulse",
  string
>;

const WORDS: Record<"en" | "fr", Words> = {
  en: {
    flow: "Knowledge flow",
    health: "Brain health",
    pages: "Best pages",
    map: "Brain map",
    focus: "In focus",
    compare: "Side by side",
    overview: "Your brains",
    found: "Pages that match",
    last30: "Last 30 days",
    open: "Open",
    focusBtn: "Focus",
    none: "No brain matched that. Here are your brains.",
    bizTitle: "Business & Pipeline Vision",
    bizPipeline: "Active Bids & Opportunities",
    bizClients: "Client Accounts & Commitments",
    bizOffers: "Offers & Win Stories",
    bizHealth: "Commercial Knowledge Radar",
    delTitle: "Delivery & Execution Vision",
    delRisks: "Active Delivery Risks",
    delDecisions: "Key Decisions & Commitments",
    delProjects: "Projects & Methods",
    delGaps: "Delivery Knowledge Gaps",
    cliTitle: "Client & Account Intelligence",
    cliAccounts: "Client Accounts & Stakeholders",
    cliTouchpoints: "Recent Client Interactions",
    cliRisks: "Account Risks & Commitments",
    engTitle: "Engineering & Methods Vision",
    engMethods: "Methods, Offers & Playbooks",
    engDecisions: "Architecture & Delivery Decisions",
    engExpertise: "Expertise & Key Topics",
    execTitle: "Executive Knowledge Overview",
    execPortfolio: "Organisation Health Matrix",
    execRadar: "Knowledge Quality Radar",
    execRisks: "Strategic Risks & Decisions",
    execFlow: "Knowledge Flow & Reviews",
    govTitle: "Governance & Quality Desk",
    govReview: "Human Review Queue",
    govGaps: "Unanswered Knowledge Gaps",
    govHealth: "Quality Matrix & Freshness",
    govFlow: "Governance Flow",
    persTitle: "Personal Second Brain",
    persMap: "Personal Knowledge Map",
    persActivity: "Notes, Facts & Activity",
    actions: "Next Best Actions",
    topics: "Dominant Knowledge Themes",
    matrix: "Multi-Brain Health Matrix",
    mcpLive: "Connected MCP Feed",
    risks: "Open Risks",
    decisions: "Decisions",
    commitments: "Commitments",
    reviewQueue: "Review Queue",
    gaps: "Knowledge Gaps",
    radar: "Brain Quality Radar",
    memoryPulse: "Living Memory & Mental Models",
  },
  fr: {
    flow: "Flux de connaissances",
    health: "Santé du cerveau",
    pages: "Meilleures pages",
    map: "Carte du cerveau",
    focus: "En détail",
    compare: "Côte à côte",
    overview: "Vos cerveaux",
    found: "Pages qui correspondent",
    last30: "30 derniers jours",
    open: "Ouvrir",
    focusBtn: "Détail",
    none: "Aucun cerveau ne correspond. Voici vos cerveaux.",
    bizTitle: "Vision Business & Commerciale",
    bizPipeline: "Appels d'offres & Opportunités",
    bizClients: "Comptes clients & Engagements",
    bizOffers: "Offres & Références",
    bizHealth: "Radar commercial",
    delTitle: "Vision Delivery & Exécution",
    delRisks: "Risques Delivery actifs",
    delDecisions: "Décisions & Engagements",
    delProjects: "Projets & Méthodes",
    delGaps: "Lacunes de connaissance",
    cliTitle: "Intelligence Comptes Clients",
    cliAccounts: "Comptes Clients & Parties Prenantes",
    cliTouchpoints: "Interactions Récentes",
    cliRisks: "Risques & Engagements Comptes",
    engTitle: "Vision Ingénierie & Méthodes",
    engMethods: "Méthodes, Offres & Guides",
    engDecisions: "Décisions Techniques & Architecture",
    engExpertise: "Expertises & Thèmes Clés",
    execTitle: "Vision Exécutive",
    execPortfolio: "Matrice de Santé Globale",
    execRadar: "Radar de qualité",
    execRisks: "Risques & Décisions clés",
    execFlow: "Flux & Revues en attente",
    govTitle: "Gouvernance & Qualité",
    govReview: "File de revue humaine",
    govGaps: "Questions sans réponse",
    govHealth: "Matrice Qualité & Fraîcheur",
    govFlow: "Flux de gouvernance",
    persTitle: "Second Cerveau Personnel",
    persMap: "Carte personnelle",
    persActivity: "Notes, faits & activité",
    actions: "Actions prioritaires",
    topics: "Thèmes dominants",
    matrix: "Matrice Santé Multi-Cerveaux",
    mcpLive: "Source MCP connectée",
    risks: "Risques ouverts",
    decisions: "Décisions",
    commitments: "Engagements",
    reviewQueue: "File de revue",
    gaps: "Lacunes détectées",
    radar: "Radar qualité du cerveau",
    memoryPulse: "Mémoire & Modèles Mentaux",
  },
};

const fold = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const STOP = new Set([
  "the",
  "and",
  "for",
  "with",
  "show",
  "me",
  "where",
  "what",
  "how",
  "this",
  "that",
  "stands",
  "stand",
  "month",
  "week",
  "quarter",
  "year",
  "pages",
  "page",
  "brain",
  "brains",
  "from",
  "about",
  "les",
  "des",
  "une",
  "est",
  "mon",
  "mes",
  "dans",
  "sur",
  "pour",
  "avec",
  "montre",
  "moi",
  "ou",
  "mois",
  "semaine",
]);
const tokens = (s: string): string[] =>
  fold(s)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !STOP.has(t));

/** The brains whose name shares words with the text, best first. */
export function matchBrains(text: string, brains: readonly BrainRef[]): BrainRef[] {
  const want = new Set(tokens(text));
  const folded = fold(text);
  return brains
    .map((b) => {
      const name = tokens(b.name);
      let score = name.filter((t) => want.has(t)).length;
      // "pre-sales" and "bid & pre-sales" share only the short tokens: fall back to a substring test.
      if (!score && folded.includes(fold(b.name))) score = name.length || 1;
      if (!score && b.id !== "me" && folded.split(/\s+/).includes(b.id)) score = 1;
      return { b, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, z) => z.score - a.score || a.b.name.localeCompare(z.b.name))
    .map((x) => x.b);
}

const q = (s: string): string =>
  JSON.stringify(
    [...s]
      .map((ch) => (hasControl(ch) ? " " : ch))
      .join("")
      .slice(0, 120),
  );
const windowOf = (text: string): "7d" | "30d" | "90d" => {
  const f = fold(text);
  if (/\b(week|semaine|7 ?d)/.test(f)) return "7d";
  if (/\b(quarter|trimestre|90 ?d)/.test(f)) return "90d";
  return "30d";
};

type Lines = string[];

function brainView(b: BrainRef, text: string, w: Words): { title: string; lines: Lines } {
  const win = windowOf(text);
  const lines: Lines = [
    "root = Stack([c1, c2, c3, nav])",
    `c1 = InsightCard(${q(`${b.name}: ${w.flow}`)}, [f1], ${q(win === "7d" ? "7d" : win === "90d" ? "90d" : w.last30)})`,
    `f1 = Funnel(${q(b.id)}, ${q(win)})`,
    `c2 = InsightCard(${q(`${b.name}: ${w.health}`)}, [s1])`,
    `s1 = Beeswarm(${q(b.id)}, "freshness")`,
    `c3 = InsightCard(${q(w.pages)}, [p1])`,
    `p1 = PageList(${q(tokens(text).join(" "))}, ${q(b.id)}, 5)`,
    "nav = Buttons([n1, n2])",
    `n1 = Button(${q(`${w.focusBtn}: ${b.name}`)}, "focus", {brain: ${q(b.id)}})`,
    `n2 = Button(${q(`${w.open} ${b.name}`)}, "open_brain", {brain: ${q(b.id)}})`,
  ];
  return { title: b.name, lines };
}

function focusView(b: BrainRef, page: string | undefined, w: Words): Lines {
  const pg = page ? `, ${q(page)}` : "";
  return [
    "root = Stack([c1, c2, nav])",
    `c1 = InsightCard(${q(`${b.name}: ${w.focus}`)}, [fit, act])`,
    `fit = FitBars(${q(b.id)}${pg})`,
    `act = ActivityGrid(${q(b.id)}${pg})`,
    `c2 = InsightCard(${q(w.map)}, [tl])`,
    `tl = TimelineBars(${q(b.id)}${pg})`,
    "nav = Buttons([n1])",
    `n1 = Button(${q(`${w.open} ${b.name}`)}, "open_brain", {brain: ${q(b.id)}})`,
  ];
}

function overview(brains: readonly BrainRef[], w: Words, lead?: string): Lines {
  const top = brains.slice(0, 4);
  if (!top.length) return ["root = Stack([note])", 'note = Callout("info", "empty")'];
  const out: Lines = [
    `root = Stack([${lead ? "note, " : ""}grid, nav])`,
    ...(lead ? [`note = Callout("info", "empty", ${q(lead)})`] : []),
    `grid = Grid([${top.map((_, i) => `k${i}`).join(", ")}], ${Math.min(top.length, 2)})`,
    ...top.map((b, i) => `k${i} = KpiTile(${q(b.name)}, ${q(b.id)}, "health")`),
    `nav = Buttons([${top.map((_, i) => `b${i}`).join(", ")}])`,
    ...top.map(
      (b, i) => `b${i} = Button(${q(`${w.focusBtn}: ${b.name}`)}, "focus", {brain: ${q(b.id)}})`,
    ),
  ];
  return out;
}

/** Pick the best admitted brain id matching preferred candidates, with fallback. */
function pickBrain(
  preferred: (string | null | undefined)[],
  brains: readonly BrainRef[],
): BrainRef | null {
  const byId = new Map(brains.map((b) => [b.id, b]));
  for (const id of preferred) {
    if (id && byId.has(id)) return byId.get(id) ?? null;
  }
  return brains.find((b) => b.id !== "me") ?? brains[0] ?? null;
}

/**
 * Adaptive Knowledge-Driven Home Vision: builds a tailored GenUI program matching what lives inside
 * this specific person's Second Brain across 7 enterprise domains (Business, Delivery, Client,
 * Engineering, Executive, Governance, Personal) plus Dynamic Hybrid Synthesis when a viewer spans
 * two strong domains (affinity >= 70).
 * Pure, deterministic, zero data leakage: every component resolves live server-side per viewer.
 */
export function planAdaptiveHome(input: AdaptiveHomeInput): {
  title: string;
  activeLens: ActiveLensId;
  secondaryLens: ActiveLensId | null;
  hybrid: boolean;
  program: string;
} {
  const w = WORDS[input.lang ?? "en"];
  const { profile, brains } = input;
  const isAuto = !input.lens || input.lens === "auto";
  const activeLens: ActiveLensId = isAuto ? profile.primaryDomain : (input.lens as ActiveLensId);
  const secondaryLens: ActiveLensId | null =
    isAuto && profile.hybrid && profile.secondaryDomain && profile.secondaryDomain !== activeLens
      ? profile.secondaryDomain
      : null;
  const hybrid = secondaryLens !== null;
  const byId = new Map(brains.map((b) => [b.id, b]));
  const shared = brains.filter((b) => b.id !== "me");
  const firstMcp =
    profile.mcpConnections.find((m) => m.status !== "error") ?? profile.mcpConnections[0];

  const navButtons = (list: readonly BrainRef[]): string[] => {
    const picks = list
      .filter((b, idx, arr) => arr.findIndex((x) => x.id === b.id) === idx)
      .slice(0, 4);
    if (!picks.length) return [];
    return [
      `nav = Buttons([${picks.map((_, i) => `nb${i}`).join(", ")}])`,
      ...picks.map(
        (b, i) => `nb${i} = Button(${q(`${w.open} ${b.name}`)}, "open_brain", {brain: ${q(b.id)}})`,
      ),
    ];
  };

  const lensTitle = (l: ActiveLensId): string => {
    switch (l) {
      case "business":
        return w.bizTitle;
      case "delivery":
        return w.delTitle;
      case "client":
        return w.cliTitle;
      case "engineering":
        return w.engTitle;
      case "governance":
        return w.govTitle;
      case "personal":
        return w.persTitle;
      default:
        return w.execTitle;
    }
  };

  /** Signature panel for a domain when synthesizing a hybrid multi-domain workspace. */
  const signaturePanel = (l: ActiveLensId, slot: "p" | "s"): { card: string; lines: Lines } => {
    const cid = slot === "p" ? "c1" : "c2";
    const k1 = `${slot}1`;
    const k2 = `${slot}2`;
    const meId = (byId.get("me") ?? brains[0])?.id ?? "me";
    switch (l) {
      case "business":
        return {
          card: cid,
          lines: [
            `${cid} = InsightCard(${q(w.bizPipeline)}, [${k1}, ${k2}])`,
            `${k1} = CollectionFeed("bid", null, 6)`,
            `${k2} = CollectionFeed("opportunity", null, 6)`,
          ],
        };
      case "delivery":
        return {
          card: cid,
          lines: [
            `${cid} = InsightCard(${q(w.delRisks)}, [${k1}, ${k2}])`,
            `${k1} = FactBoard("risks", null, 6)`,
            `${k2} = FactBoard("commitments", null, 6)`,
          ],
        };
      case "client":
        return {
          card: cid,
          lines: [
            `${cid} = InsightCard(${q(w.cliAccounts)}, [${k1}, ${k2}])`,
            `${k1} = CollectionFeed("client", null, 6)`,
            `${k2} = CollectionFeed("interaction", null, 6)`,
          ],
        };
      case "engineering":
        return {
          card: cid,
          lines: [
            `${cid} = InsightCard(${q(w.engMethods)}, [${k1}, ${k2}])`,
            `${k1} = CollectionFeed("method", null, 6)`,
            `${k2} = FactBoard("decisions", null, 6)`,
          ],
        };
      case "governance":
        return {
          card: cid,
          lines: [
            `${cid} = InsightCard(${q(w.govReview)}, [${k1}])`,
            `${k1} = ReviewQueue(null, 8)`,
          ],
        };
      case "personal":
        return {
          card: cid,
          lines: [
            `${cid} = InsightCard(${q(w.persMap)}, [${k1}])`,
            `${k1} = DotConstellation(${q(meId)})`,
          ],
        };
      default: {
        const execB = pickBrain([profile.primaryBrains.executive, "core"], brains);
        const cmpB = shared.find((b) => b.id !== execB?.id) ?? null;
        return execB
          ? {
              card: cid,
              lines: [
                `${cid} = InsightCard(${q(w.execRadar)}, [${k1}])`,
                `${k1} = RadarChart(${q(execB.id)}${cmpB ? `, ${q(cmpB.id)}` : ""})`,
              ],
            }
          : {
              card: cid,
              lines: [
                `${cid} = InsightCard(${q(w.execPortfolio)}, [${k1}])`,
                `${k1} = HealthMatrix("executive", 8)`,
              ],
            };
      }
    }
  };

  if (!brains.length) {
    return {
      title: w.overview,
      activeLens,
      secondaryLens: null,
      hybrid: false,
      program: ["root = Stack([note])", 'note = Callout("info", "empty")'].join("\n"),
    };
  }

  // Dynamic Hybrid Synthesis: viewer spans two strong domains in auto mode.
  if (hybrid && secondaryLens) {
    const pPanel = signaturePanel(activeLens, "p");
    const sPanel = signaturePanel(secondaryLens, "s");
    const priBrain = pickBrain(
      [
        profile.primaryBrains[activeLens],
        profile.primaryBrains[secondaryLens],
        profile.primaryBrains.executive,
      ],
      brains,
    );
    const nav = navButtons([...(priBrain ? [priBrain] : []), ...shared, ...brains]);
    const lines: Lines = [
      `root = Stack([strip, g1, g2, g3, mem${nav.length ? ", nav" : ""}])`,
      `strip = StatusStrip(${q(activeLens)})`,
      `g1 = Grid([${pPanel.card}, ${sPanel.card}], 2)`,
      ...pPanel.lines,
      ...sPanel.lines,
      "g2 = Grid([c3, c4], 2)",
      `c3 = InsightCard(${q(w.actions)}, [aq1])`,
      `aq1 = ActionQueue(${q(activeLens)}, 6)`,
      ...(firstMcp
        ? [
            `c4 = InsightCard(${q(`${w.mcpLive}: ${firstMcp.name}`)}, [mf1])`,
            `mf1 = McpFeed(${q(firstMcp.id)}, null, 6)`,
          ]
        : [`c4 = InsightCard(${q(w.gaps)}, [kg1])`, "kg1 = KnowledgeGaps(null, 6)"]),
      "g3 = Grid([c5, c6], 2)",
      `c5 = InsightCard(${q(w.matrix)}, [hm1])`,
      `hm1 = HealthMatrix(${q(activeLens)}, 8)`,
      `c6 = InsightCard(${q(w.topics)}, [tc1])`,
      "tc1 = TopicCloud(null, 16)",
      `mem = InsightCard(${q(w.memoryPulse)}, [mp1])`,
      "mp1 = MemoryPulse(null, 6)",
      ...nav,
    ];
    return {
      title: `${lensTitle(activeLens)} + ${lensTitle(secondaryLens)}`,
      activeLens,
      secondaryLens,
      hybrid: true,
      program: lines.join("\n"),
    };
  }

  if (activeLens === "business") {
    const bizBrain = pickBrain([profile.primaryBrains.business, "c_bid", "c_sales"], brains);
    const bizArg = bizBrain ? q(bizBrain.id) : "null";
    const cmpBrain = shared.find((b) => b.id !== bizBrain?.id) ?? null;
    const nav = navButtons([
      ...(bizBrain ? [bizBrain] : []),
      ...shared.filter(
        (b) => b.id !== bizBrain?.id && (b.type === "account" || /bid|sales|account/i.test(b.name)),
      ),
      ...shared.filter((b) => b.id !== bizBrain?.id),
    ]);
    const lines: Lines = [
      `root = Stack([strip, g1, g2, g3, mem${nav.length ? ", nav" : ""}])`,
      'strip = StatusStrip("business")',
      "g1 = Grid([c1, c2], 2)",
      `c1 = InsightCard(${q(w.bizPipeline)}, [cf1, cf2])`,
      'cf1 = CollectionFeed("bid", null, 6)',
      'cf2 = CollectionFeed("opportunity", null, 6)',
      `c2 = InsightCard(${q(w.bizClients)}, [cf3, fb1])`,
      'cf3 = CollectionFeed("client", null, 5)',
      'fb1 = FactBoard("commitments", null, 6)',
      "g2 = Grid([c3, c4], 2)",
      `c3 = InsightCard(${q(w.bizOffers)}, [cf4, cf5])`,
      'cf4 = CollectionFeed("offer", null, 5)',
      'cf5 = CollectionFeed("success_story", null, 5)',
      ...(firstMcp
        ? [
            `c4 = InsightCard(${q(`${w.mcpLive}: ${firstMcp.name}`)}, [mf1])`,
            `mf1 = McpFeed(${q(firstMcp.id)}, null, 8)`,
          ]
        : bizBrain
          ? [
              `c4 = InsightCard(${q(`${w.bizHealth}: ${bizBrain.name}`)}, [rc1])`,
              `rc1 = RadarChart(${bizArg}${cmpBrain ? `, ${q(cmpBrain.id)}` : ""})`,
            ]
          : [`c4 = InsightCard(${q(w.gaps)}, [kg1])`, "kg1 = KnowledgeGaps(null, 6)"]),
      "g3 = Grid([c5, c6], 2)",
      `c5 = InsightCard(${q(w.actions)}, [aq1])`,
      'aq1 = ActionQueue("business", 6)',
      `c6 = InsightCard(${q(w.topics)}, [tc1])`,
      "tc1 = TopicCloud(null, 16)",
      `mem = InsightCard(${q(w.memoryPulse)}, [mp1])`,
      `mp1 = MemoryPulse(${bizArg}, 6)`,
      ...nav,
    ];
    return {
      title: w.bizTitle,
      activeLens,
      secondaryLens: null,
      hybrid: false,
      program: lines.join("\n"),
    };
  }

  if (activeLens === "delivery") {
    const delBrain = pickBrain([profile.primaryBrains.delivery, "c_delivery", "c_eng"], brains);
    const delArg = delBrain ? q(delBrain.id) : "null";
    const cmpBrain = shared.find((b) => b.id !== delBrain?.id) ?? null;
    const nav = navButtons([
      ...(delBrain ? [delBrain] : []),
      ...shared.filter(
        (b) => b.id !== delBrain?.id && /deliver|eng|prog|account/i.test(`${b.name} ${b.type}`),
      ),
      ...shared.filter((b) => b.id !== delBrain?.id),
    ]);
    const lines: Lines = [
      `root = Stack([strip, g1, g2, g3, mem${nav.length ? ", nav" : ""}])`,
      'strip = StatusStrip("delivery")',
      "g1 = Grid([c1, c2], 2)",
      `c1 = InsightCard(${q(w.delRisks)}, [fb1])`,
      'fb1 = FactBoard("risks", null, 8)',
      `c2 = InsightCard(${q(w.delDecisions)}, [fb2, fb3])`,
      'fb2 = FactBoard("decisions", null, 6)',
      'fb3 = FactBoard("commitments", null, 6)',
      "g2 = Grid([c3, c4], 2)",
      `c3 = InsightCard(${q(w.delProjects)}, [cf1, cf2])`,
      'cf1 = CollectionFeed("project", null, 6)',
      'cf2 = CollectionFeed("method", null, 6)',
      ...(firstMcp
        ? [
            `c4 = InsightCard(${q(`${w.mcpLive}: ${firstMcp.name}`)}, [mf1, kg1])`,
            `mf1 = McpFeed(${q(firstMcp.id)}, null, 6)`,
            `kg1 = KnowledgeGaps(${delArg}, 5)`,
          ]
        : delBrain
          ? [
              `c4 = InsightCard(${q(`${w.delGaps} & ${w.radar}`)}, [kg1, rc1])`,
              `kg1 = KnowledgeGaps(${delArg}, 5)`,
              `rc1 = RadarChart(${delArg}${cmpBrain ? `, ${q(cmpBrain.id)}` : ""})`,
            ]
          : [`c4 = InsightCard(${q(w.delGaps)}, [kg1])`, "kg1 = KnowledgeGaps(null, 8)"]),
      "g3 = Grid([c5, c6], 2)",
      `c5 = InsightCard(${q(w.actions)}, [aq1])`,
      'aq1 = ActionQueue("delivery", 6)',
      `c6 = InsightCard(${q(w.matrix)}, [hm1])`,
      'hm1 = HealthMatrix("delivery", 8)',
      `mem = InsightCard(${q(w.memoryPulse)}, [mp1])`,
      `mp1 = MemoryPulse(${delArg}, 6)`,
      ...nav,
    ];
    return {
      title: w.delTitle,
      activeLens,
      secondaryLens: null,
      hybrid: false,
      program: lines.join("\n"),
    };
  }

  if (activeLens === "client") {
    const cliBrain = pickBrain(
      [
        profile.primaryBrains.client,
        shared.find((b) => b.type === "account")?.id,
        profile.primaryBrains.business,
      ],
      brains,
    );
    const cliArg = cliBrain ? q(cliBrain.id) : "null";
    const cmpBrain = shared.find((b) => b.id !== cliBrain?.id) ?? null;
    const nav = navButtons([
      ...(cliBrain ? [cliBrain] : []),
      ...shared.filter((b) => b.type === "account"),
      ...shared,
    ]);
    const lines: Lines = [
      `root = Stack([strip, g1, g2, g3, mem${nav.length ? ", nav" : ""}])`,
      'strip = StatusStrip("client")',
      "g1 = Grid([c1, c2], 2)",
      `c1 = InsightCard(${q(w.cliAccounts)}, [cf1, cf2])`,
      'cf1 = CollectionFeed("client", null, 6)',
      'cf2 = CollectionFeed("stakeholders", null, 6)',
      `c2 = InsightCard(${q(w.cliTouchpoints)}, [cf3])`,
      'cf3 = CollectionFeed("interaction", null, 8)',
      "g2 = Grid([c3, c4], 2)",
      `c3 = InsightCard(${q(w.cliRisks)}, [fb1, fb2])`,
      'fb1 = FactBoard("risks", null, 6)',
      'fb2 = FactBoard("commitments", null, 6)',
      ...(firstMcp
        ? [
            `c4 = InsightCard(${q(`${w.mcpLive}: ${firstMcp.name}`)}, [mf1])`,
            `mf1 = McpFeed(${q(firstMcp.id)}, null, 8)`,
          ]
        : cliBrain
          ? [
              `c4 = InsightCard(${q(`${w.radar}: ${cliBrain.name}`)}, [rc1])`,
              `rc1 = RadarChart(${cliArg}${cmpBrain ? `, ${q(cmpBrain.id)}` : ""})`,
            ]
          : [`c4 = InsightCard(${q(w.gaps)}, [kg1])`, "kg1 = KnowledgeGaps(null, 6)"]),
      "g3 = Grid([c5, c6], 2)",
      `c5 = InsightCard(${q(w.actions)}, [aq1])`,
      'aq1 = ActionQueue("client", 6)',
      `c6 = InsightCard(${q(w.topics)}, [tc1])`,
      `tc1 = TopicCloud(${cliArg}, 16)`,
      `mem = InsightCard(${q(w.memoryPulse)}, [mp1])`,
      `mp1 = MemoryPulse(${cliArg}, 6)`,
      ...nav,
    ];
    return {
      title: w.cliTitle,
      activeLens,
      secondaryLens: null,
      hybrid: false,
      program: lines.join("\n"),
    };
  }

  if (activeLens === "engineering") {
    const engBrain = pickBrain(
      [
        profile.primaryBrains.engineering,
        shared.find((b) => /eng|tech|arch|method|practice/i.test(b.name))?.id,
        profile.primaryBrains.delivery,
      ],
      brains,
    );
    const engArg = engBrain ? q(engBrain.id) : "null";
    const cmpBrain = shared.find((b) => b.id !== engBrain?.id) ?? null;
    const nav = navButtons([
      ...(engBrain ? [engBrain] : []),
      ...shared.filter((b) => /eng|tech|method|deliver|practice/i.test(`${b.name} ${b.type}`)),
      ...shared,
    ]);
    const lines: Lines = [
      `root = Stack([strip, g1, g2, g3, mem${nav.length ? ", nav" : ""}])`,
      'strip = StatusStrip("engineering")',
      "g1 = Grid([c1, c2], 2)",
      `c1 = InsightCard(${q(w.engMethods)}, [cf1, cf2])`,
      'cf1 = CollectionFeed("method", null, 6)',
      'cf2 = CollectionFeed("offer", null, 6)',
      `c2 = InsightCard(${q(w.engDecisions)}, [fb1])`,
      'fb1 = FactBoard("decisions", null, 8)',
      "g2 = Grid([c3, c4], 2)",
      `c3 = InsightCard(${q(w.engExpertise)}, [cf3, tc1])`,
      'cf3 = CollectionFeed("expertise", null, 6)',
      `tc1 = TopicCloud(${engArg}, 14)`,
      ...(firstMcp
        ? [
            `c4 = InsightCard(${q(`${w.mcpLive}: ${firstMcp.name}`)}, [mf1, kg1])`,
            `mf1 = McpFeed(${q(firstMcp.id)}, null, 6)`,
            `kg1 = KnowledgeGaps(${engArg}, 5)`,
          ]
        : engBrain
          ? [
              `c4 = InsightCard(${q(`${w.gaps} & ${w.radar}`)}, [kg1, rc1])`,
              `kg1 = KnowledgeGaps(${engArg}, 5)`,
              `rc1 = RadarChart(${engArg}${cmpBrain ? `, ${q(cmpBrain.id)}` : ""})`,
            ]
          : [`c4 = InsightCard(${q(w.gaps)}, [kg1])`, "kg1 = KnowledgeGaps(null, 8)"]),
      "g3 = Grid([c5, c6], 2)",
      `c5 = InsightCard(${q(w.actions)}, [aq1])`,
      'aq1 = ActionQueue("engineering", 6)',
      `c6 = InsightCard(${q(w.matrix)}, [hm1])`,
      'hm1 = HealthMatrix("engineering", 8)',
      `mem = InsightCard(${q(w.memoryPulse)}, [mp1])`,
      `mp1 = MemoryPulse(${engArg}, 6)`,
      ...nav,
    ];
    return {
      title: w.engTitle,
      activeLens,
      secondaryLens: null,
      hybrid: false,
      program: lines.join("\n"),
    };
  }

  if (activeLens === "governance") {
    const govBrain = pickBrain([profile.primaryBrains.governance, "core"], brains);
    const govId = govBrain?.id ?? brains[0]?.id ?? "me";
    const nav = navButtons([...(govBrain ? [govBrain] : []), ...shared]);
    const lines: Lines = [
      `root = Stack([strip, g1, g2, g3, mem${nav.length ? ", nav" : ""}])`,
      'strip = StatusStrip("governance")',
      "g1 = Grid([c1, c2], 2)",
      `c1 = InsightCard(${q(w.govReview)}, [rq1])`,
      "rq1 = ReviewQueue(null, 10)",
      `c2 = InsightCard(${q(w.govGaps)}, [kg1])`,
      "kg1 = KnowledgeGaps(null, 10)",
      "g2 = Grid([c3, c4], 2)",
      `c3 = InsightCard(${q(w.govHealth)}, [hm1])`,
      'hm1 = HealthMatrix("governance", 12)',
      `c4 = InsightCard(${q(`${w.govFlow}: ${govBrain?.name ?? govId}`)}, [fn1, sw1])`,
      `fn1 = Funnel(${q(govId)}, "30d")`,
      `sw1 = Beeswarm(${q(govId)}, "freshness")`,
      "g3 = Grid([c5, c6], 2)",
      `c5 = InsightCard(${q(w.actions)}, [aq1])`,
      'aq1 = ActionQueue("governance", 8)',
      `c6 = InsightCard(${q(w.topics)}, [tc1])`,
      "tc1 = TopicCloud(null, 14)",
      `mem = InsightCard(${q(w.memoryPulse)}, [mp1])`,
      "mp1 = MemoryPulse(null, 6)",
      ...nav,
    ];
    return {
      title: w.govTitle,
      activeLens,
      secondaryLens: null,
      hybrid: false,
      program: lines.join("\n"),
    };
  }

  if (activeLens === "personal") {
    const me = byId.get("me") ?? brains[0];
    const meId = me?.id ?? "me";
    const personalMcp = profile.mcpConnections.find((m) => m.scope === "personal") ?? firstMcp;
    const nav = navButtons([...(me ? [me] : []), ...shared.slice(0, 3)]);
    const lines: Lines = [
      `root = Stack([strip, g1, g2, mem${personalMcp ? ", c5" : ""}${nav.length ? ", nav" : ""}])`,
      `strip = StatusStrip(${q(meId)})`,
      "g1 = Grid([c1, c2], 2)",
      `c1 = InsightCard(${q(w.persMap)}, [dc1])`,
      `dc1 = DotConstellation(${q(meId)})`,
      `c2 = InsightCard(${q(w.persActivity)}, [ag1, fb1])`,
      `ag1 = ActivityGrid(${q(meId)})`,
      `fb1 = FactBoard("all", ${q(meId)}, 8)`,
      "g2 = Grid([c3, c4], 2)",
      `c3 = InsightCard(${q(w.actions)}, [aq1])`,
      `aq1 = ActionQueue(${q(meId)}, 6)`,
      `c4 = InsightCard(${q(w.topics)}, [tc1])`,
      `tc1 = TopicCloud(${q(meId)}, 16)`,
      `mem = InsightCard(${q(w.memoryPulse)}, [mp1])`,
      `mp1 = MemoryPulse(${q(meId)}, 6)`,
      ...(personalMcp
        ? [
            `c5 = InsightCard(${q(`${w.mcpLive}: ${personalMcp.name}`)}, [mf1])`,
            `mf1 = McpFeed(${q(personalMcp.id)}, null, 8)`,
          ]
        : []),
      ...nav,
    ];
    return {
      title: w.persTitle,
      activeLens,
      secondaryLens: null,
      hybrid: false,
      program: lines.join("\n"),
    };
  }

  // executive lens (default cross-org strategic vision)
  const primary = pickBrain([profile.primaryBrains.executive, "core"], brains);
  const secondary = shared.find((b) => b.id !== primary?.id) ?? null;
  const pId = primary?.id ?? brains[0]?.id ?? "me";
  const nav = navButtons(shared.length ? shared : brains);
  const excomTitle = input.lang === "fr" ? "Brief Décisionnel Comex" : "ExCom Decision Brief";
  const lines: Lines = [
    `root = Stack([strip, g0, g1, g2, g3${nav.length ? ", nav" : ""}])`,
    'strip = StatusStrip("executive")',
    "g0 = Grid([excom, mem], 2)",
    `excom = InsightCard(${q(excomTitle)}, [eb1])`,
    'eb1 = ExcomBrief("all", 6)',
    `mem = InsightCard(${q(w.memoryPulse)}, [mp1])`,
    "mp1 = MemoryPulse(null, 6)",
    "g1 = Grid([c1, c2], 2)",
    `c1 = InsightCard(${q(w.execPortfolio)}, [hm1])`,
    'hm1 = HealthMatrix("executive", 10)',
    `c2 = InsightCard(${q(w.execRadar)}, [rc1])`,
    `rc1 = RadarChart(${q(pId)}${secondary ? `, ${q(secondary.id)}` : ""})`,
    "g2 = Grid([c3, c4], 2)",
    `c3 = InsightCard(${q(w.execRisks)}, [fb1, fb2])`,
    'fb1 = FactBoard("risks", null, 5)',
    'fb2 = FactBoard("decisions", null, 5)',
    ...(firstMcp
      ? [
          `c4 = InsightCard(${q(w.execFlow)}, [rq1, mf1])`,
          "rq1 = ReviewQueue(null, 5)",
          `mf1 = McpFeed(${q(firstMcp.id)}, null, 5)`,
        ]
      : [
          `c4 = InsightCard(${q(w.execFlow)}, [fn1, rq1])`,
          `fn1 = Funnel(${q(pId)}, "30d")`,
          "rq1 = ReviewQueue(null, 5)",
        ]),
    "g3 = Grid([c5, c6], 2)",
    `c5 = InsightCard(${q(w.actions)}, [aq1])`,
    'aq1 = ActionQueue("executive", 6)',
    `c6 = InsightCard(${q(w.topics)}, [tc1])`,
    "tc1 = TopicCloud(null, 16)",
    ...nav,
  ];
  return {
    title: w.execTitle,
    activeLens,
    secondaryLens: null,
    hybrid: false,
    program: lines.join("\n"),
  };
}

/** The program for one turn. Never throws; an unknown action falls back to the overview. */
export function planProgram(i: PlanInput): { title: string; program: string } {
  const w = WORDS[i.lang ?? "en"];
  const byId = new Map(i.brains.map((b) => [b.id, b]));
  const a = i.action;
  let title: string = w.overview;
  let lines: Lines;
  if (a?.action === "focus" && byId.has(a.values.brain ?? "")) {
    const b = byId.get(a.values.brain as string) as BrainRef;
    title = b.name;
    lines = focusView(b, a.values.page, w);
  } else if (a?.action === "compare" && byId.has(a.values.a ?? "") && byId.has(a.values.b ?? "")) {
    const x = byId.get(a.values.a as string) as BrainRef;
    const y = byId.get(a.values.b as string) as BrainRef;
    title = w.compare;
    lines = [
      "root = Stack([g, nav])",
      "g = Grid([c1, c2], 2)",
      `c1 = InsightCard(${q(x.name)}, [m1])`,
      `m1 = DotConstellation(${q(x.id)})`,
      `c2 = InsightCard(${q(y.name)}, [m2])`,
      `m2 = DotConstellation(${q(y.id)})`,
      "nav = Buttons([n1, n2])",
      `n1 = Button(${q(`${w.focusBtn}: ${x.name}`)}, "focus", {brain: ${q(x.id)}})`,
      `n2 = Button(${q(`${w.focusBtn}: ${y.name}`)}, "focus", {brain: ${q(y.id)}})`,
    ];
  } else if (a?.action === "filter" && byId.has(a.values.brain ?? "")) {
    const b = byId.get(a.values.brain as string) as BrainRef;
    title = b.name;
    lines = [
      "root = Stack([c1, c2])",
      `c1 = InsightCard(${q(`${b.name}: ${w.map}`)}, [m])`,
      `m = DotConstellation(${q(b.id)}, ${q(a.values.q ?? "")}, "relevance")`,
      `c2 = InsightCard(${q(w.found)}, [p])`,
      `p = PageList(${q(a.values.q ?? "")}, ${q(b.id)}, 8)`,
    ];
  } else {
    const text = a?.action === "ask" ? (a.values.text ?? "") : (i.text ?? "");
    const folded = fold(text);
    const hits = text ? matchBrains(text, i.brains) : [];
    const two = /\b(compare|versus|vs|compar\w+|entre)\b/i.test(text) && hits.length >= 2;
    if (two) {
      return planProgram({
        ...i,
        text: undefined,
        action: {
          action: "compare",
          values: { a: (hits[0] as BrainRef).id, b: (hits[1] as BrainRef).id },
        },
      });
    }
    if (hits[0]) {
      const v = brainView(hits[0], text, w);
      title = v.title;
      lines = v.lines;
    } else if (
      /\b(excom|comex|board|executive brief|decision room|exposure|blind spot)\b/.test(folded) &&
      i.brains.length
    ) {
      const exTitle = i.lang === "fr" ? "Brief Décisionnel Comex" : "ExCom Decision Brief";
      title = exTitle;
      lines = [
        "root = Stack([strip, c1])",
        'strip = StatusStrip("executive")',
        `c1 = InsightCard(${q(exTitle)}, [eb1])`,
        'eb1 = ExcomBrief("all", 8)',
      ];
    } else if (
      /\b(action|priorit|next step|todo|a faire|prochaine)\b/.test(folded) &&
      i.brains.length
    ) {
      title = w.actions;
      lines = [
        "root = Stack([strip, g])",
        'strip = StatusStrip("all")',
        "g = Grid([c1, c2], 2)",
        `c1 = InsightCard(${q(w.actions)}, [aq1])`,
        'aq1 = ActionQueue("all", 10)',
        `c2 = InsightCard(${q(w.reviewQueue)}, [rq1])`,
        "rq1 = ReviewQueue(null, 8)",
      ];
    } else if (
      /\b(matrix|matrice|heatmap|portfolio|overview health)\b/.test(folded) &&
      i.brains.length
    ) {
      title = w.matrix;
      lines = [
        "root = Stack([c1])",
        `c1 = InsightCard(${q(w.matrix)}, [hm1])`,
        'hm1 = HealthMatrix("all", 16)',
      ];
    } else if (/\b(topic|theme|sujet|cloud|nuage)\b/.test(folded) && i.brains.length) {
      title = w.topics;
      lines = [
        "root = Stack([c1])",
        `c1 = InsightCard(${q(w.topics)}, [tc1])`,
        "tc1 = TopicCloud(null, 24)",
      ];
    } else if (/\b(risk|risque|blocker|bloquant|escalation)\b/.test(folded) && i.brains.length) {
      title = w.risks;
      lines = [
        "root = Stack([strip, g])",
        'strip = StatusStrip("delivery")',
        "g = Grid([c1, c2], 2)",
        `c1 = InsightCard(${q(w.risks)}, [fb1])`,
        'fb1 = FactBoard("risks", null, 12)',
        `c2 = InsightCard(${q(w.commitments)}, [fb2])`,
        'fb2 = FactBoard("commitments", null, 8)',
      ];
    } else if (/\b(decision|commitment|engagement)\b/.test(folded) && i.brains.length) {
      title = w.decisions;
      lines = [
        "root = Stack([g])",
        "g = Grid([c1, c2], 2)",
        `c1 = InsightCard(${q(w.decisions)}, [fb1])`,
        'fb1 = FactBoard("decisions", null, 12)',
        `c2 = InsightCard(${q(w.commitments)}, [fb2])`,
        'fb2 = FactBoard("commitments", null, 12)',
      ];
    } else if (
      /\b(review|approv|pending|queue|attente|valider)\b/.test(folded) &&
      i.brains.length
    ) {
      title = w.reviewQueue;
      lines = [
        "root = Stack([strip, c1])",
        'strip = StatusStrip("governance")',
        `c1 = InsightCard(${q(w.reviewQueue)}, [rq1])`,
        "rq1 = ReviewQueue(null, 12)",
      ];
    } else if (/\b(gap|lacune|missing|unanswered|manquant)\b/.test(folded) && i.brains.length) {
      title = w.gaps;
      lines = [
        "root = Stack([c1])",
        `c1 = InsightCard(${q(w.gaps)}, [kg1])`,
        "kg1 = KnowledgeGaps(null, 12)",
      ];
    } else if (
      /\b(memory|memories|memoire|mental model|observation|directive|hindsight|causal)\b/.test(
        folded,
      ) &&
      i.brains.length
    ) {
      const memTitle =
        i.lang === "fr" ? "Mémoire & Modèles Mentaux" : "Living Memory & Mental Models";
      title = memTitle;
      lines = [
        "root = Stack([c1])",
        `c1 = InsightCard(${q(memTitle)}, [mp1])`,
        "mp1 = MemoryPulse(null, 8)",
      ];
    } else if (/\b(radar|quality|qualite)\b/.test(folded) && i.brains.length) {
      const b0 = i.brains.find((b) => b.id !== "me") ?? i.brains[0];
      const b1 = i.brains.find((b) => b.id !== "me" && b.id !== b0?.id);
      title = w.radar;
      lines = b0
        ? [
            "root = Stack([c1])",
            `c1 = InsightCard(${q(`${w.radar}: ${b0.name}`)}, [rc1])`,
            `rc1 = RadarChart(${q(b0.id)}${b1 ? `, ${q(b1.id)}` : ""})`,
          ]
        : overview(i.brains, w);
    } else if (
      /\b(pipeline|opportunit|commercial|client|offer|offre|sales)\b/.test(folded) &&
      i.brains.length
    ) {
      title = w.bizPipeline;
      lines = [
        "root = Stack([strip, g])",
        'strip = StatusStrip("business")',
        "g = Grid([c1, c2], 2)",
        `c1 = InsightCard(${q(w.bizPipeline)}, [cf1, cf2])`,
        'cf1 = CollectionFeed("opportunity", null, 8)',
        'cf2 = CollectionFeed("bid", null, 8)',
        `c2 = InsightCard(${q(w.bizClients)}, [cf3, fb1])`,
        'cf3 = CollectionFeed("client", null, 8)',
        'fb1 = FactBoard("commitments", null, 6)',
      ];
    } else if (
      /\b(mcp|connector|connecteur|external|externe)\b/.test(folded) &&
      i.profile?.mcpConnections.length
    ) {
      const topMcp = i.profile.mcpConnections.slice(0, 2);
      title = w.mcpLive;
      lines = [
        `root = Stack([${topMcp.length > 1 ? "g" : "c0"}])`,
        ...(topMcp.length > 1 ? ["g = Grid([c0, c1], 2)"] : []),
        ...topMcp.flatMap((m, idx) => [
          `c${idx} = InsightCard(${q(`${w.mcpLive}: ${m.name}`)}, [mf${idx}])`,
          `mf${idx} = McpFeed(${q(m.id)}, null, 10)`,
        ]),
      ];
    } else if (text && tokens(text).length) {
      title = w.found;
      const first = i.brains[0];
      lines = [
        `root = Stack([c1${first ? ", nav" : ""}])`,
        `c1 = InsightCard(${q(w.found)}, [p])`,
        `p = PageList(${q(tokens(text).join(" "))}, null, 8)`,
        ...(first
          ? [
              "nav = Buttons([b0])",
              `b0 = Button(${q(`${w.focusBtn}: ${first.name}`)}, "focus", {brain: ${q(first.id)}})`,
            ]
          : []),
      ];
    } else {
      lines = overview(i.brains, w, text ? w.none : undefined);
    }
  }
  return { title, program: lines.join("\n") };
}
