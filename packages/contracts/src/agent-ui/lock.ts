// Re-resolving a plan for one viewer. A plan holds ids, never data, so a shared or saved plan is safe
// to hand to anyone; what each viewer sees is decided when it is opened. This function is the server's
// half: every card that touches a brain the viewer may not read becomes a `Locked` placeholder with no
// title, no brain id and no text from the plan, so a lower-privilege viewer gets less, never more.

import { STATUS_SCOPES } from "./schemas.ts";
import type { AgentNode } from "./view.ts";

const STATUS_DOMAIN_SET = new Set<string>(STATUS_SCOPES);

/** The brain ids a node names: `brain`, `compareBrain`, `a`, `b`, StatusStrip brain scope, and button values. */
export function brainRefs(n: AgentNode): string[] {
  const out: string[] = [];
  const grab = (o: Record<string, unknown> | undefined) => {
    for (const k of ["brain", "compareBrain", "a", "b"]) {
      const v = o?.[k];
      if (typeof v === "string") out.push(v);
    }
  };
  grab(n.props);
  if (n.type === "StatusStrip" || n.type === "ActionQueue" || n.type === "HealthMatrix") {
    const sc = n.props.scope;
    if (typeof sc === "string" && !STATUS_DOMAIN_SET.has(sc)) out.push(sc);
  }
  grab(n.props.values as Record<string, unknown> | undefined);
  for (const c of n.children) out.push(...brainRefs(c));
  return out;
}

/** External MCP connection ids referenced by McpFeed nodes inside this subtree. */
export function mcpRefs(n: AgentNode): string[] {
  const out: string[] = [];
  if (n.type === "McpFeed" && typeof n.props.connectionId === "string") {
    out.push(n.props.connectionId);
  }
  for (const c of n.children) out.push(...mcpRefs(c));
  return out;
}

export interface LockResult {
  tree: AgentNode | null;
  /** How many cards were replaced. */
  locked: number;
}

const locked = (id: string): AgentNode => ({
  id,
  type: "Locked",
  props: { reason: "no_access" },
  children: [],
});

/**
 * `canRead` says whether the viewer may open a brain at read level.
 * `canUseMcp` optionally checks whether the viewer may access an external MCP connection id.
 * Unreadable references are removed from buttons, and any card (or loose component) that holds one is replaced whole.
 */
export function lockTree(
  root: AgentNode | null,
  canRead: (brainId: string) => boolean,
  canUseMcp?: (connectionId: string) => boolean,
): LockResult {
  let count = 0;
  const checkMcp = canUseMcp ?? (() => false);
  const ok = (n: AgentNode) => brainRefs(n).every(canRead) && mcpRefs(n).every(checkMcp);
  const walk = (n: AgentNode): AgentNode | null => {
    if (n.type === "Stack" || n.type === "Grid")
      return { ...n, children: n.children.map(walk).filter((c): c is AgentNode => c !== null) };
    if (n.type === "Buttons") {
      const items = n.children.filter(ok);
      return items.length ? { ...n, children: items } : null;
    }
    if (!ok(n)) {
      count++;
      return locked(n.id);
    }
    return n;
  };
  return { tree: root ? walk(root) : null, locked: count };
}
