---

name: secondary-memory-distill
description: "Distill a reusable debugging pattern, correction, workflow, or gotcha from an agent session into Secondary's human-reviewed Beacon queue."
metadata:
source: secondary-enterprise-brain
compatible_harnesses: "claude-code,cursor,codex,opencode,gemini-cli"
---

# Secondary Memory Distill

## When to apply

Use this skill after finishing a non-trivial debugging fix, user correction, or repeatable workflow so future sessions across Claude Code, Cursor, Codex, OpenCode, or Gemini CLI benefit from it without auto-mutating institutional truth.

## Rules

- Always keep distillation review-gated: submit a candidate rather than silently mutating shared brains.
- Never include raw credentials, API keys, personal emails, or NDA secrets (Secondary Memory Defense scrubs ingress automatically, but omit them at source).
- Include the concrete failing step, the verified working fix, and the exact scope where the lesson applies.

## Steps

1. Optionally push the local `runtime.jsonl` session trace:
   - CLI: `secondary beacon push ./runtime.jsonl --brain c_eng --harness claude-code`
2. Submit a concise candidate lesson for human review:
   - Via MCP: call `beacon_distill_candidate` with `brain`, `kind` (`workflow` | `correction` | `debugging_pattern` | `gotcha` | `convention`), `title`, `applicability`, and `body`.
3. Ask the human reviewer to confirm the candidate in Secondary (`/beacon`), which promotes it into Living Memory with a full audit receipt.
