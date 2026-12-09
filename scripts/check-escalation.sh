#!/usr/bin/env bash
# 越权与质量门禁（Agent Flow）。退出码：
#   0   通过
#   10  分支相对 origin/main 没有有效提交
#   42  触发升级（规模/受保护目录/依赖清单），worker 转 NEEDS_DECISION
#   其他 质量为红，worker 先本地 --resume 自愈重试
set -euo pipefail

BASE_REF="${BASE_REF:-origin/main}"
ALLOW_FLAGS="${ALLOW_FLAGS:-}"
TEST_CMD="${AGENT_TEST_CMD:-bash scripts/agent-gate.sh}"
DOCS_CMD="${AGENT_DOCS_CMD:-bash scripts/agent-docs.sh}"
MAX_FILES="${AGENT_MAX_FILES:-8}"

# 排除本地临时交接文件后统计相对 origin/main 的变更文件
CHANGED_FILES=$(git diff --name-only "${BASE_REF}...HEAD" | grep -vE '^\.agent-(handoff|feedback)\.md$' || true)
FILE_COUNT=$(printf "%s\n" "$CHANGED_FILES" | sed '/^$/d' | wc -l | tr -d ' ')

if [ "$FILE_COUNT" -eq 0 ]; then
  echo "ERR_NO_CHANGES: 当前分支相对于 ${BASE_REF} 没有任何有效提交"
  exit 10
fi

# 1. 修改文件数量门禁 (>8 文件)
if [ "$FILE_COUNT" -gt "$MAX_FILES" ] && [[ "$ALLOW_FLAGS" != *"allow:large-diff"* ]]; then
  echo "ESCALATION: 修改文件数 (${FILE_COUNT}) 超过上限 (${MAX_FILES})。如需放行请添加标签 allow:large-diff"
  printf "变更清单:\n%s\n" "$CHANGED_FILES"
  exit 42
fi

# 2. 受保护目录门禁（docs/ 与 contracts/；本仓库暂无 contracts/，规则保留）
if printf "%s\n" "$CHANGED_FILES" | grep -qE '^(docs|contracts)/'; then
  if [[ "$ALLOW_FLAGS" != *"allow:docs"* ]]; then
    echo "ESCALATION: 触碰受保护目录 docs/ 或 contracts/。如需放行请添加标签 allow:docs"
    printf "命中文件:\n%s\n" "$(printf "%s\n" "$CHANGED_FILES" | grep -E '^(docs|contracts)/')"
    exit 42
  fi
fi

# 3. 依赖声明门禁（本仓库无 Nix，等价规则落在 Python/Node 依赖清单上）
if printf "%s\n" "$CHANGED_FILES" | grep -qE '^(backend/pyproject\.toml|frontend/package\.json|frontend/package-lock\.json)$'; then
  if [[ "$ALLOW_FLAGS" != *"allow:deps"* ]]; then
    echo "ESCALATION: 修改了依赖清单（backend/pyproject.toml 或 frontend/package*.json）。如需放行请添加标签 allow:deps"
    exit 42
  fi
fi

# 4. 质量与文档一致性测试（fast-gate + OpenAPI 契约导出校验）
echo "[Gate] Running test command: ${TEST_CMD}"
bash -c "${TEST_CMD}"

echo "[Gate] Running docs check command: ${DOCS_CMD}"
bash -c "${DOCS_CMD}"

echo "GATE_PASSED"
