---

name: secondary-memory-promote
description: "Promote a human-approved Secondary Living Memory or Beacon lesson into a portable .agents/skills/<slug>/SKILL.md file with provenance metadata."
metadata:
source: secondary-enterprise-brain
compatible_harnesses: "claude-code,cursor,codex,opencode,gemini-cli"
---

# Secondary Memory Promote

## When to apply

Use this skill when a verified lesson in Secondary Living Memory is stable, repeatable across teams, and should travel directly inside a repository as a portable Agent Skill (`SKILL.md`).

## Steps

1. Generate the scrubbed `SKILL.md` file with provenance frontmatter:
   - Via MCP: call `beacon_promote_skill` with `brain` and `memoryId`.
   - Via CLI: run `secondary memory skill <brain> <memoryId> --out .agents/skills/<slug>/SKILL.md`.
2. Inspect the generated frontmatter (`secondary_brain_id`, `secondary_memory_id`, `kind`) and confirm zero client-specific or sensitive material is included before committing.
3. Re-export if the underlying Living Memory is later superseded in Secondary.
