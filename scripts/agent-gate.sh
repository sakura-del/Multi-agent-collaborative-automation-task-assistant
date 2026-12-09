#!/usr/bin/env bash
# Agent Flow 质量门禁：注入依赖后执行仓库 fast-gate（后端静态检查 + 定向 pytest，前端 lint/type-check/knip）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bash "$ROOT/scripts/agent-env.sh"

# shellcheck source=/dev/null
source "$ROOT/backend/.venv/bin/activate"
exec bash "$ROOT/scripts/fast-gate.sh"
