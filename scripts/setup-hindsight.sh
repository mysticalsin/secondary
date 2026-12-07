#!/usr/bin/env bash
# Secondary + Hindsight AI (github.com/hindsightai/hindsight) bootstrap helper.
# Clones hindsightai/hindsight via `gh repo clone` (or starts the official container)
# so you can pair Secondary's Zero-Trust EU Durable Object Memory Engine with a dedicated
# Hindsight pgvector + cross-encoder + graph server on non-NDA brains.
set -euo pipefail

TARGET_DIR="${1:-.hindsight}"
PORT="${HINDSIGHT_PORT:-8888}"

echo "=== Secondary Enterprise Brain + Hindsight AI Setup ==="
if [ ! -d "$TARGET_DIR/.git" ]; then
  echo "Cloning hindsightai/hindsight into $TARGET_DIR via gh CLI..."
  gh repo clone hindsightai/hindsight "$TARGET_DIR" -- --depth=1
else
  echo "Repository already present at $TARGET_DIR"
fi

echo ""
echo "Next steps to run Hindsight AI alongside Secondary:"
echo "  1. Start Hindsight API (Docker recommended, or uv/pip inside $TARGET_DIR):"
echo "     docker run -d --name hindsight -p ${PORT}:8888 -p 9999:9999 \\"
echo "       -e HINDSIGHT_API_LLM_API_KEY=\"\$ANTHROPIC_API_KEY\" \\"
echo "       -v hindsight-data:/home/hindsight/.pg0 \\"
echo "       images.hindsight.ai/hindsight:latest"
echo ""
echo "  2. Verify Hindsight readiness:"
echo "     curl -sf http://localhost:${PORT}/health"
echo ""
echo "  3. Connect to Secondary (two ways, both governed by NDA/AI walls & RBAC):"
echo "     a) Per-Brain Hybrid Memory Bridge: open any non-NDA Brain -> Memory tab -> Hindsight Bridge"
echo "        URL: http://localhost:${PORT}   Bank ID: <tenant>_<brainId>"
echo "     b) As an External MCP Server:"
echo "        pnpm secondary mcp add \"Hindsight Memory\" http://localhost:${PORT}/mcp/default/ --scope personal --discover"
