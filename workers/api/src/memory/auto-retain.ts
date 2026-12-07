// Automatic Memory Learning Loop.
// Extracts concise, Memory-Defense-scrubbed factual statements from newly published wiki pages
// or governed MCP captures and retains them into the brain's Hybrid Memory Store with exact
// `sourceIds` and `gateNodeId` so source-ACL filtering and GDPR `forgetSources` cascade automatically.

import { excludePersonalSegments, maskContacts } from "../ai/segments.ts";
import type { Brain } from "../brains/open.ts";
import { extractFactualStatementsWithSources, screenMemoryDefense } from "./engine.ts";

export interface AutoRetainInput {
  stub: Brain["stub"];
  gateNodeId: string;
  personal: boolean;
  authorId: string | null;
  title: string;
  markdown: string;
  sourceIds: string[];
  context: string;
  tags?: string[];
  now: number;
  maxFacts?: number;
}

export async function autoRetainPublished(input: AutoRetainInput): Promise<number> {
  try {
    const statements = extractFactualStatementsWithSources(
      input.title,
      input.markdown,
      input.sourceIds,
      input.maxFacts ?? 3,
    );
    if (!statements.length) return 0;

    let retained = 0;
    for (const stmt of statements) {
      const def = screenMemoryDefense(stmt.text);
      let safe = def.redactedText.trim();
      if (!input.personal) {
        const seg = excludePersonalSegments(safe);
        safe = maskContacts(seg.kept).trim();
      }
      if (safe.length < 18) continue;

      const res = await input.stub.memRetain(
        {
          bankType: "world",
          text: safe,
          context: input.context.slice(0, 240),
          sourceIds: stmt.sourceIds.slice(0, 25),
          gateNodeId: input.gateNodeId,
          authorId: input.authorId,
          tags: [...new Set(["auto_learned", ...(input.tags ?? [])])],
          skipDuplicate: true,
          confidence: stmt.sourceIds.length > 0 ? 0.88 : 0.78,
          meta: {
            autoLearned: true,
            title: input.title.slice(0, 120),
          },
        },
        input.now,
      );
      if (!res.deduplicated) retained++;
    }
    return retained;
  } catch {
    // Non-fatal: never block a governed wiki publish or MCP store
    return 0;
  }
}
