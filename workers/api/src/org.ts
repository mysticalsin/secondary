// The organisation structure. buildOrg is pure and deterministic for a seed, so each isolate
// rebuilds it from the tenant's stored seed configuration (kept in TenantPolicy) and caches it.

import {
  buildOrg,
  type Ctx,
  type Org,
  PERSONAS,
  type Principal,
  ROLE_ORDER,
  type RoleId,
  TENANT_ID,
} from "@secondary/policy";
import type { CustomOrgNode } from "./admin/enterprise-store.ts";
import type { SeedPrincipal, TenantConfig } from "./tenant-policy.ts";

const CACHE_LIMIT = 12;
const cache = new Map<string, Org>();

const slugify = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");

export function getOrg(config: TenantConfig, customNodes: readonly CustomOrgNode[] = []): Org {
  const customKey = customNodes.length
    ? customNodes
        .map((n) => `${n.id}:${n.updatedAt}:${n.status}:${n.label}:${n.restricted}:${n.nda}`)
        .join("|")
    : "";
  const key = JSON.stringify([config.tenantId, config.seed, config.personalOwners, customKey]);
  let org = cache.get(key);
  if (!org) {
    const built = buildOrg({ seed: config.seed, personalOwners: config.personalOwners });
    // The builder always stamps the synthetic tenant. Re-stamp so a principal's tenant must match.
    const base =
      built.tenantId === config.tenantId ? built : { ...built, tenantId: config.tenantId };
    if (!customNodes.length) {
      org = base;
    } else {
      const nodes = new Map(base.nodes);
      const roots = [...base.roots];
      const ensureCountry = (countryName: string): { rid: string; kid: string } => {
        const clean = countryName.trim() || "France";
        const kid = `k_${slugify(clean)}`;
        const existing = nodes.get(kid);
        if (existing) {
          return { rid: existing.region ?? "r_weur", kid };
        }
        const rid = "r_weur";
        const regionNode = nodes.get(rid);
        nodes.set(kid, {
          id: kid,
          label: clean,
          kind: "country",
          plane: "ACCOUNT_RESTRICTED",
          parentId: rid,
          childIds: [],
          region: rid,
          facts: { Region: regionNode?.label ?? "Western Europe" },
          leaf: null,
        });
        if (regionNode) {
          nodes.set(rid, { ...regionNode, childIds: [...regionNode.childIds, kid] });
        }
        return { rid, kid };
      };

      const attachChild = (parentId: string, childId: string) => {
        const parent = nodes.get(parentId);
        if (parent && !parent.childIds.includes(childId)) {
          nodes.set(parentId, { ...parent, childIds: [...parent.childIds, childId] });
        }
      };

      // Insert departments first, then circles, then accounts so parent links resolve cleanly.
      const ordered = [...customNodes].sort((a, b) => {
        const rank = (k: CustomOrgNode["kind"]) =>
          k === "department" ? 0 : k === "circle" ? 1 : 2;
        return rank(a.kind) - rank(b.kind);
      });

      for (const cn of ordered) {
        if (cn.status !== "active" || nodes.has(cn.id)) continue;
        if (cn.kind === "department") {
          nodes.set(cn.id, {
            id: cn.id,
            label: cn.label,
            kind: "department",
            plane: "TEAM_RESTRICTED",
            parentId: null,
            childIds: [],
            dept: cn.id,
            group: cn.group,
            facts: { Group: cn.group === "cf" ? "Corporate functions" : "Business lines" },
            leaf: null,
          });
          if (!roots.includes(cn.id)) roots.push(cn.id);
        } else if (cn.kind === "circle") {
          const deptId = cn.parentId && nodes.has(cn.parentId) ? cn.parentId : "d_amaris";
          const deptNode = nodes.get(deptId);
          nodes.set(cn.id, {
            id: cn.id,
            label: cn.label,
            kind: "circle",
            plane: "TEAM_RESTRICTED",
            parentId: deptId,
            childIds: [],
            dept: deptId,
            circle: cn.id,
            restricted: cn.restricted,
            facts: {
              Department: deptNode?.label ?? deptId,
              Restricted: cn.restricted ? "Yes" : "No",
            },
            leaf: null,
          });
          attachChild(deptId, cn.id);
        } else if (cn.kind === "account") {
          const { rid, kid } = ensureCountry(cn.country);
          const aiLabel =
            cn.aiProcessing === "allowed"
              ? "Allowed"
              : cn.aiProcessing === "not allowed"
                ? "Not allowed"
                : "Unknown";
          const conId = `${cn.id}:con`;
          nodes.set(cn.id, {
            id: cn.id,
            label: cn.label,
            kind: "account",
            plane: "ACCOUNT_RESTRICTED",
            parentId: kid,
            childIds: [conId],
            account: cn.id,
            region: rid,
            nda: cn.nda,
            bid: false,
            facts: {
              Country: cn.country || "France",
              Sector: cn.sector || "Enterprise",
              Status: "Active",
              "AI use with client": aiLabel,
              "Customer permission": cn.aiProcessing === "allowed" ? "Yes" : "No",
            },
            leaf: null,
          });
          nodes.set(conId, {
            id: conId,
            label: "Contacts",
            kind: "branch",
            plane: "ACCOUNT_RESTRICTED",
            parentId: cn.id,
            childIds: [],
            account: cn.id,
            region: rid,
            nda: cn.nda,
            contacts: true,
            restricted: true,
            facts: {},
            leaf: null,
          });
          attachChild(kid, cn.id);
        }
      }
      org = { ...base, nodes, roots };
    }
    if (cache.size >= CACHE_LIMIT) cache.clear();
    cache.set(key, org);
  }
  return org;
}

export const isRoleId = (v: unknown): v is RoleId =>
  typeof v === "string" && (ROLE_ORDER as readonly string[]).includes(v);

/**
 * M2: a dev persona is bound to the signed-in email, so two testers who both pick "consultant" are
 * two principals with separate Personal Brains. The seeded persona addresses (`<role>@...`) keep the
 * canonical id `u_<role>`, because the synthetic items name those ids as their authors.
 */
export async function personaId(roleId: RoleId, email: string): Promise<string> {
  const e = email.trim().toLowerCase();
  if (e.split("@")[0] === roleId) return PERSONAS[roleId].id;
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(e));
  const h = Array.from(new Uint8Array(d).slice(0, 5), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return `${PERSONAS[roleId].id}_${h}`;
}

/** The synthetic persona for a role, as a principal of the tenant, signed in as `email`. */
export const personaPrincipal = (
  roleId: RoleId,
  tenantId: string,
  email: string,
  id: string = PERSONAS[roleId].id,
): Principal => ({
  ...PERSONAS[roleId],
  id,
  tenantId,
  email,
  memberships: PERSONAS[roleId].memberships.map((m) => ({ ...m })),
});

export const seedPrincipals = (emailDomain: string): SeedPrincipal[] =>
  ROLE_ORDER.map((r) => ({
    id: PERSONAS[r].id,
    email: `${r}@${emailDomain}`,
    roleIds: [r],
    memberships: PERSONAS[r].memberships.map((m) => ({ ...m })),
  }));

export const makeCtx = (
  now: number,
  ndaGrants: string[],
  elevatedUntil: number | null,
  openBrains: string[] = [],
  strictDepartmentIsolation = false,
): Ctx => ({
  now,
  ...(ndaGrants.length ? { ndaGrants } : {}),
  ...(openBrains.length ? { openBrains } : {}),
  ...(elevatedUntil !== null ? { elevatedUntil } : {}),
  ...(strictDepartmentIsolation ? { strictDepartmentIsolation: true } : {}),
});

export { TENANT_ID };
