#!/usr/bin/env bash
# Agent Flow 文档/契约一致性门禁：FastAPI OpenAPI 必须可导出；若仓库已入库快照则做漂移比对。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bash "$ROOT/scripts/agent-env.sh"

# shellcheck source=/dev/null
source "$ROOT/backend/.venv/bin/activate"
cd "$ROOT"

OUT="$(mktemp "${TMPDIR:-/tmp}/agent-flow-openapi.XXXXXX.json")"
trap 'rm -f "$OUT"' EXIT

python scripts/export_openapi.py --output "$OUT" >/dev/null
if [ -f docs/api/openapi.json ]; then
  python scripts/export_openapi.py --output docs/api/openapi.json --check
else
  echo "[docs] docs/api/openapi.json 快照尚未入库；本次仅校验 OpenAPI 可导出。"
fi
echo "docs check OK"
