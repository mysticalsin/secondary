// Role display labels for principals and governance views.
export const PERSONAS: { id: string; label: string }[] = [
  { id: "ceo", label: "CEO" },
  { id: "head_bid", label: "Head of Bid & Pre-sales" },
  { id: "acme_lead", label: "Account Lead" },
  { id: "consultant", label: "Delivery Consultant" },
  { id: "reviewer", label: "Knowledge Reviewer" },
  { id: "platform_admin", label: "Platform Admin" },
  { id: "auditor", label: "Auditor" },
];

/**
 * Resolve a principal id into a readable role or user label for UI displays.
 */
export function whoIs(
  principalId: string,
  label: (roleId: string, fallback: string) => string = (_id, f) => f,
): string {
  const role = principalId.startsWith("u_") ? principalId.slice(2) : principalId;
  const hit = PERSONAS.find((p) => role === p.id || role.startsWith(`${p.id}_`));
  return hit ? label(hit.id, hit.label) : principalId;
}
