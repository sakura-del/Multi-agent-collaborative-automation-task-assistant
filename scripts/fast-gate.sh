#!/usr/bin/env bash
# 本地快速确定性门禁（目标 10~15 秒，供开发者与编码智能体在提交前自检）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "==> [1/6] Backend Black + Ruff"
(
  cd "$ROOT/backend"
  black --check app tests evaluation
  ruff check app tests evaluation
)

echo "==> [2/6] Backend Mypy (含核心包 disallow_untyped_defs)"
(
  cd "$ROOT/backend"
  mypy app evaluation
)

echo "==> [3/6] Backend Vulture (死代码扫描)"
(
  cd "$ROOT/backend"
  vulture app vulture_whitelist.py --min-confidence 90 --exclude app/orchestration/events.py
)

echo "==> [4/6] Backend 架构边界 & 属性测试 & 红线门禁"
(
  cd "$ROOT/backend"
  pytest --no-cov -q \
    tests/test_architecture_boundaries.py \
    tests/test_property_invariants.py \
    tests/test_dependency_policy.py \
    tests/test_ci_selection.py \
    tests/test_agent_flow_reliability.py
)

echo "==> [5/6] Frontend ESLint + vue-tsc"
(
  cd "$ROOT/frontend"
  npm run lint
  npm run type-check
)

echo "==> [6/6] Frontend Knip (孤儿文件检测)"
(
  cd "$ROOT/frontend"
  npm run deadcode
)

echo "✅ fast-gate 全部通过！"
