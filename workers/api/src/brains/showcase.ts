// Fail-closed Department Brains & 433-Use-Case Enterprise Showcase API.
// GET /v1/brains/showcase
//
// Organizes every admitted brain into Departments (Business Lines + Corporate Functions),
// nested Circle Brains, Strategic Accounts, Company Global, and Personal Brain, enriched with
// live Living Memory, Entity, Directive, Truth Conflict, Knowledge Gap, Recent MD Change, and
// Governance Use-Case Portfolio metrics. Strictly zero-trace for hidden NDA accounts and zero
// counts for locked brains.

import {
  type BrainFacts,
  type BrainType,
  brainTypeOf,
  canDoInView,
  effectivePublication,
  governanceStages,
  isRestrictedBrain,
  opensBrain,
} from "@secondary/policy";
import { Hono } from "hono";
import { govClient } from "../admin/client.ts";
import { requireOrg, viewOf } from "../auth.ts";
import { humanIdsOf } from "../human.ts";
import { mapBatchedSettled } from "../lib/batch.ts";
import { withFastCache } from "../lib/fast-cache.ts";
import { filterReadableUnits } from "../memory/routes.ts";
import { scopeOfNode } from "../scope.ts";
import { tenantStub } from "../stubs.ts";
import type { AppDeps, AppEnv } from "../types.ts";
import { sess } from "../ux/util.ts";
import { pageVisible, type Readable, readableMany } from "../wiki/routes.ts";
import { citationsOf } from "../wiki/text.ts";
import { computeHealth, defaultTemplate, type HealthPage, TEMPLATES } from "./model.ts";
import {
  admittedBrainParams,
  type BrainTarget,
  brainTargetOf,
  buildBrainWithRole,
} from "./open.ts";
import { roleOfBrain, SKIP_TYPES } from "./shared.ts";

const STAGE_NAMES = ["Discover", "In design", "Building", "Piloting", "Deployed"] as const;
const WEEK_MS = 7 * 86_400_000;

interface FeaturedWorkflow {
  title: string;
  description: string;
  category: string;
  href: string;
  cta: string;
}

const DEPT_FEATURED_WORKFLOWS: Record<string, FeaturedWorkflow[]> = {
  d_amaris: [
    {
      title: "Sovereign RFP Acceleration",
      description:
        "Reuse Frankfurt blueprint & resolve SLA / bid-floor conflicts before BAFO submission.",
      category: "Bid & Pre-sales",
      href: "/brains/c_bid?tab=memory",
      cta: "Open Bid Memory",
    },
    {
      title: "Delivery Cutover Quality Shield",
      description:
        "Track pre-cutover P1 reduction (-42%) and DACH/France architect capacity at 91%.",
      category: "Delivery",
      href: "/brains/c_delivery",
      cta: "Open Delivery Brain",
    },
    {
      title: "Zero-Trust Edge Architecture Graph",
      description:
        "Trace EU Durable Object decisions & TEMPR <45ms benchmarks in the Knowledge Graph.",
      category: "Engineering",
      href: "/graph?scope=d_amaris",
      cta: "Explore Amaris Graph",
    },
  ],
  d_af: [
    {
      title: "Q4 Sovereign Margin Calibration",
      description:
        "Reconcile the 18% vs 21% margin floor conflict driven by 3.2% EU hosting overhead.",
      category: "Pricing & Margin",
      href: "/brains/d_af?tab=memory",
      cta: "Inspect Margin Memory",
    },
    {
      title: "ExCom Decision Drift Watch",
      description:
        "Flag commercial decisions drifting against latest Finance A&F rate-card updates.",
      category: "Executive Control",
      href: "/excom",
      cta: "Open ExCom Room",
    },
  ],
  d_hr: [
    {
      title: "EU DORA & AI Act Clause Library",
      description:
        "Standardized 24h incident clauses that cut banking legal redlines from 22 to 9 days.",
      category: "Legal & Contracts",
      href: "/brains/d_hr",
      cta: "Open Legal Brain",
    },
  ],
  d_it: [
    {
      title: "Zero-Trust & MCP Security Baseline",
      description:
        "Monitor Cloudflare Access, email allowlist, SSRF egress guards, and AES-GCM-256 creds.",
      category: "Security Operations",
      href: "/brains/d_it",
      cta: "Open Security Brain",
    },
  ],
  d_sia: [
    {
      title: "433-Use-Case AI Portfolio Governance",
      description:
        "Inspect Discover-to-Deployed maturity across all 12 governances with value gates.",
      category: "AI Programme",
      href: "/brains/d_sia",
      cta: "Open AI Programme",
    },
    {
      title: "Hindsight Cross-Brain Knowledge Graph",
      description:
        "Traverse entities, causal chains, directives, and cross-department bridges live.",
      category: "Enterprise Brain",
      href: "/graph",
      cta: "Launch Full Graph",
    },
  ],
  d_lbc: [
    {
      title: "Supplier Compliance Automation",
      description:
        "92 tracked use cases cutting contractor onboarding turnaround by 35% with DORA packs.",
      category: "Programme Delivery",
      href: "/brains/d_lbc",
      cta: "Open LBC Brain",
    },
  ],
  d_eleven: [
    {
      title: "VMS Invoice Variance & Spend Controls",
      description:
        "88 VMS use cases cutting billing exceptions by 48% and feeding live rate benchmarks.",
      category: "Platform Operations",
      href: "/brains/d_eleven",
      cta: "Open Eleven VMS",
    },
  ],
  d_mkt: [
    {
      title: "Sovereign AI Campaign & Proof Points",
      description:
        "Reviewer-approved EU hosting and FinOps metrics for thought leadership and bids.",
      category: "Brand & Content",
      href: "/brains/d_mkt",
      cta: "Open Marketing Brain",
    },
  ],
  d_sus: [
    {
      title: "CSRD Scope-3 Green Cloud Disclosures",
      description: "Track 94% renewable Frankfurt datacenter attestations for FY2026 CSRD filings.",
      category: "Reporting",
      href: "/brains/d_sus",
      cta: "Open Sustainability",
    },
  ],
};

/** Maps department node ID (`d_*`) to governance ID (`g_*`). */
const DEPT_TO_GOV: Record<string, string> = {
  d_amaris: "g_amaris",
  d_lbc: "g_lbc",
  d_eleven: "g_eleven",
  d_recruit: "g_recruit",
  d_ci: "g_ci",
  d_hr: "g_hr",
  d_af: "g_af",
  d_it: "g_it",
  d_perf: "g_perf",
  d_mkt: "g_mkt",
  d_sia: "g_sia",
  d_sus: "g_sus",
};

interface BrainMetrics {
  id: string;
  name: string;
  type: string;
  canOpen: true;
  restricted: boolean;
  publication: string;
  role: string;
  pages: number;
  readers: number;
  health: number;
  lastActivityAt: string | null;
  memories: number;
  entities: number;
  directives: number;
  mentalModels: number;
  conflicts: number;
  gaps: number;
  recentChanges: number;
  departmentId: string | null;
  aiPolicy?: string;
  sector?: string;
  country?: string;
  status?: string;
}

interface LockedBrainEntry {
  id: string;
  name: string;
  type: BrainType;
  canOpen: false;
  restricted: boolean;
  canRequestAccess: boolean;
}

export function showcaseRoutes(_deps: AppDeps): Hono<AppEnv> {
  const r = new Hono<AppEnv>();

  r.get("/brains/showcase", async (c) => {
    const t0 = Date.now();
    const { data, hit } = await withFastCache(c, "brains:showcase", async () => {
      const s = sess(c);
      const view = viewOf(s);
      const org = requireOrg(s);
      const now = s.ctx.now;
      const since = now - 30 * 86_400_000;

      const [humanIds, globalReadersCount] = await Promise.all([
        humanIdsOf(c.env, s),
        tenantStub(c.env, s.tenantId)
          .listPrincipalIds()
          .then((ids) => ids.length)
          .catch(() => 1),
      ]);

      const targets = admittedBrainParams(c)
        .map((p) => brainTargetOf(c, p.param))
        .filter((t): t is BrainTarget => t !== null);

      // 1 single composite DO RPC per admitted brain (instead of 10 separate RPCs), bounded to 24 in flight
      const bundled = (
        await mapBatchedSettled(
          targets,
          24,
          async (target) => {
            const bundle = await target.stub.brainShowcaseBundle(
              target.personal ? [] : humanIds,
              now,
              since,
            );
            const brain = buildBrainWithRole(c, target, bundle.role);
            return { brain, bundle };
          },
          "showcase_bundle",
        )
      ).filter((x): x is NonNullable<typeof x> => x !== null);

      // Source-ACL filter cited pages in one batched pass
      const oks = await readableMany(
        c,
        bundled.map((item) => ({
          w: { view: item.brain.view, personal: item.brain.personal, stub: item.brain.stub },
          ids: item.bundle.pages.flatMap((p) => citationsOf(p.markdown)),
        })),
      );

      const gov = govClient(c.env, s.tenantId);

      const enrichedList = (
        await mapBatchedSettled(
          bundled,
          24,
          async (item, i): Promise<BrainMetrics> => {
            const { brain: b, bundle } = item;
            const ok = (oks[i] ?? new Map()) as Readable;
            const visible = bundle.pages.filter((p) => pageVisible(citationsOf(p.markdown), ok));
            const template = bundle.config.template ?? defaultTemplate(b.facts.type);
            const freshnessDays = bundle.meta?.freshnessDays ?? 180;
            const findings = b.can.decide && bundle.health ? bundle.health.openFindings : null;
            const backlog = b.can.decide && bundle.health ? bundle.health.openProposals : null;
            const pagesForHealth: HealthPage[] = visible.map((p) => ({
              id: p.id,
              type: p.type,
              markdown: p.markdown,
              updatedAt: p.updatedAt,
            }));
            const health = computeHealth({
              pages: pagesForHealth,
              now,
              freshnessDays,
              lint: findings,
              backlog,
              expected: TEMPLATES[template].collections
                .map((x) => x.type)
                .filter((t) => !SKIP_TYPES.has(t)),
              skipTypes: SKIP_TYPES,
            });

            // Readers count without duplicating tenant principal queries
            let readers = 1;
            if (b.personal) {
              readers = 1;
            } else if (b.facts.type === "global") {
              readers = globalReadersCount;
            } else {
              const ids = new Set(bundle.members.map((m) => m.principalId));
              const kind = b.vn?.kind;
              if (kind === "circle" || kind === "department" || kind === "account") {
                const govMembers = await gov.members(kind, b.nodeId).catch(() => []);
                for (const m of govMembers) ids.add(m.principalId);
              }
              readers = ids.size;
            }

            // Source-ACL filter conflicts before counting them!
            let safeConflictCount = 0;
            if (bundle.conflicts.length > 0) {
              const units = bundle.conflicts.flatMap((pair) => [pair.newer, pair.older]);
              const safeUnits = await filterReadableUnits(c, b, units);
              const okIds = new Set(safeUnits.map((u) => u.id));
              safeConflictCount = bundle.conflicts.filter(
                (pair) => okIds.has(pair.newer.id) && okIds.has(pair.older.id),
              ).length;
            }

            const visibleIds = new Set(visible.map((p) => p.id));
            const recentChanges = bundle.changes.filter((ch) => visibleIds.has(ch.pageId)).length;

            const orgNode = b.vn ? org.nodes.get(b.vn.id) : undefined;
            const facts = orgNode?.facts ?? {};
            const memStats = bundle.memStats;
            const memTotal =
              memStats.counts.world +
              memStats.counts.experience +
              memStats.counts.observation +
              memStats.counts.mental_model +
              memStats.counts.directive;

            return {
              id: b.param,
              name: b.label,
              type: b.facts.type,
              canOpen: true,
              restricted: isRestrictedBrain(b.facts as BrainFacts),
              publication: effectivePublication(b.facts, bundle.config.publication),
              role: roleOfBrain(b),
              pages: visible.length,
              readers,
              health: health.score,
              lastActivityAt: visible.length
                ? new Date(Math.max(...visible.map((p) => p.updatedAt))).toISOString()
                : null,
              memories: memTotal,
              entities: memStats.entities,
              directives: memStats.counts.directive,
              mentalModels: memStats.counts.mental_model,
              conflicts: safeConflictCount,
              gaps: bundle.gaps.length,
              recentChanges,
              departmentId: b.vn?.dept ?? null,
              ...(facts["AI policy"] ? { aiPolicy: String(facts["AI policy"]) } : {}),
              ...(facts.Sector ? { sector: String(facts.Sector) } : {}),
              ...(facts.Country ? { country: String(facts.Country) } : {}),
              ...(facts.Status ? { status: String(facts.Status) } : {}),
            };
          },
          "showcase_enrich",
        )
      ).filter((x): x is BrainMetrics => x !== null);

      const byId = new Map(enrichedList.map((b) => [b.id, b]));

      // Locked brains visible by name only in the caller's view (ZERO counts, ZERO NDA trace)
      const lockedById = new Map<string, LockedBrainEntry>();
      for (const vn of view.nodes.values()) {
        const t = brainTypeOf(vn.kind);
        if (
          !t ||
          t === "personal" ||
          !["core", "department", "circle", "account"].includes(vn.kind) ||
          opensBrain(vn) ||
          scopeOfNode(vn) === null
        ) {
          continue;
        }
        lockedById.set(vn.id, {
          id: vn.id,
          name: vn.label,
          type: t,
          canOpen: false,
          restricted: isRestrictedBrain({ type: t, restricted: vn.restricted, nda: vn.nda }),
          canRequestAccess:
            vn.kind !== "core" && canDoInView(view, s.principal, vn.id, "request_access").allowed,
        });
      }

      // Governance use-case portfolios (all 12 governances, 433 use cases) strictly from admitted view
      const govById = new Map(
        governanceStages(view).map((g) => {
          const stages = Object.fromEntries(STAGE_NAMES.map((name) => [name, 0])) as Record<
            string,
            number
          >;
          for (const st of g.stages) stages[st.stage] = st.count;
          return [
            g.id,
            {
              id: g.id,
              label: g.label,
              total: g.total,
              stages,
            },
          ];
        }),
      );

      // Group departments (Business lines + Corporate functions)
      const deptNodes = [...view.nodes.values()]
        .filter((vn) => vn.kind === "department")
        .sort((a, z) => {
          const ga = a.group === "bl" ? 0 : 1;
          const gz = z.group === "bl" ? 0 : 1;
          return ga - gz || a.label.localeCompare(z.label);
        });

      const departments = deptNodes.map((dn) => {
        const govId = DEPT_TO_GOV[dn.id] ?? null;
        const gov = govId ? (govById.get(govId) ?? null) : null;
        const deptBrain: BrainMetrics | LockedBrainEntry | null =
          byId.get(dn.id) ?? lockedById.get(dn.id) ?? null;

        const childCircles: (BrainMetrics | LockedBrainEntry)[] = dn.childIds
          .map((cid) => view.nodes.get(cid))
          .filter((cn): cn is NonNullable<typeof cn> => Boolean(cn && cn.kind === "circle"))
          .map((cn) => byId.get(cn.id) ?? lockedById.get(cn.id) ?? null)
          .filter((x): x is BrainMetrics | LockedBrainEntry => x !== null)
          .sort((a, z) => Number(z.canOpen) - Number(a.canOpen) || a.name.localeCompare(z.name));

        const openEntries = [
          ...(deptBrain?.canOpen ? [deptBrain] : []),
          ...childCircles.filter((x): x is BrainMetrics => x.canOpen),
        ];

        const totals = {
          brains: (deptBrain ? 1 : 0) + childCircles.length,
          openBrains: openEntries.length,
          pages: openEntries.reduce((n, b) => n + b.pages, 0),
          memories: openEntries.reduce((n, b) => n + b.memories, 0),
          entities: openEntries.reduce((n, b) => n + b.entities, 0),
          directives: openEntries.reduce((n, b) => n + b.directives, 0),
          conflicts: openEntries.reduce((n, b) => n + b.conflicts, 0),
          gaps: openEntries.reduce((n, b) => n + b.gaps, 0),
          recentChanges: openEntries.reduce((n, b) => n + b.recentChanges, 0),
          health: openEntries.length
            ? Math.round(openEntries.reduce((n, b) => n + b.health, 0) / openEntries.length)
            : 0,
        };

        const rawWorkflows = DEPT_FEATURED_WORKFLOWS[dn.id] ?? [];
        // Never leak workflow routes (including /excom or /graph?scope=...) on locked departments.
        const featuredUseCases =
          openEntries.length === 0
            ? []
            : rawWorkflows.filter((w) => {
                const m = /^\/brains\/([^/?]+)/.exec(w.href);
                if (!m) return true;
                return byId.has(m[1] as string);
              });

        return {
          id: dn.id,
          name: dn.label,
          group: dn.group === "cf" ? ("cf" as const) : ("bl" as const),
          groupLabel: dn.group === "cf" ? "Corporate function" : "Business line",
          governanceId: gov?.id ?? null,
          useCases: gov?.total ?? 0,
          stages: gov?.stages ?? null,
          brain: deptBrain,
          circles: childCircles,
          totals,
          featuredUseCases,
        };
      });

      const strictIsolation = Boolean(s.ctx.strictDepartmentIsolation);
      const visibleDepartments = strictIsolation
        ? departments.filter((d) => d.totals.openBrains > 0)
        : departments;

      const accounts = enrichedList
        .filter((b) => b.type === "account")
        .sort((a, z) => z.memories - a.memories || a.name.localeCompare(z.name));

      const lockedAccounts = [...lockedById.values()]
        .filter((b) => b.type === "account")
        .sort((a, z) => a.name.localeCompare(z.name));

      const globalBrain = byId.get("core") ?? null;
      const personalBrain = byId.get("me") ?? null;

      const admittedGovIds = new Set(
        visibleDepartments.map((d) => d.governanceId).filter((id): id is string => Boolean(id)),
      );
      const allGovernances = [...govById.values()]
        .filter((g) => !strictIsolation || admittedGovIds.has(g.id))
        .sort((a, z) => z.total - a.total);
      const totalUseCases = allGovernances.reduce((n, g) => n + g.total, 0);
      const deployedUseCases = allGovernances.reduce((n, g) => n + (g.stages.Deployed ?? 0), 0);
      const pilotingUseCases = allGovernances.reduce((n, g) => n + (g.stages.Piloting ?? 0), 0);

      const nonPersonal = enrichedList.filter((b) => b.id !== "me");
      const summary = {
        departments: visibleDepartments.length,
        businessLines: visibleDepartments.filter((d) => d.group === "bl").length,
        corporateFunctions: visibleDepartments.filter((d) => d.group === "cf").length,
        openBrains: enrichedList.length,
        lockedBrains: strictIsolation ? 0 : lockedById.size,
        accounts: accounts.length,
        totalUseCases,
        deployedUseCases,
        pilotingUseCases,
        totalPages: nonPersonal.reduce((n, b) => n + b.pages, 0),
        totalMemories: nonPersonal.reduce((n, b) => n + b.memories, 0),
        totalEntities: nonPersonal.reduce((n, b) => n + b.entities, 0),
        totalDirectives: nonPersonal.reduce((n, b) => n + b.directives, 0),
        totalConflicts: nonPersonal.reduce((n, b) => n + b.conflicts, 0),
        totalGaps: nonPersonal.reduce((n, b) => n + b.gaps, 0),
        recentMdChanges: nonPersonal.reduce((n, b) => n + b.recentChanges, 0),
        activeSince: new Date(now - WEEK_MS).toISOString(),
      };

      const securityPosture = {
        euSovereign: (c.env.DO_JURISDICTION ?? "eu").toLowerCase() === "eu",
        allowlistActive: Boolean((c.env.ALLOWED_EMAILS ?? "").trim()),
        sourceAclFiltering: true,
        twoPersonReview: true,
        ndaIsolation: "zero_trace",
        strictDepartmentIsolation: strictIsolation,
        roles: s.principal.roleIds,
        environment: c.env.ENVIRONMENT,
      };

      return {
        generatedAt: new Date(now).toISOString(),
        summary,
        securityPosture,
        globalBrain,
        personalBrain,
        departments: visibleDepartments,
        accounts,
        lockedAccounts,
        governances: allGovernances,
      };
    });

    c.header("Cache-Control", "no-store");
    c.header("Server-Timing", `showcase;dur=${Date.now() - t0};desc="${hit ? "hit" : "miss"}"`);
    return c.json(data);
  });

  return r;
}
