#!/usr/bin/env bash
# 为 Agent Flow worktree 注入主检出的依赖目录（venv / node_modules），幂等、可重复调用。
# 主检出默认取 `git worktree list` 的第一项；也可用 AGENT_PRIMARY_CLONE 显式指定。
# e2e-demo: 2026-12-09
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PRIMARY="${AGENT_PRIMARY_CLONE:-}"
if [ -z "$PRIMARY" ]; then
  PRIMARY="$(git -C "$ROOT" worktree list --porcelain | awk 'NR == 1 { sub(/^worktree /, ""); print }')"
fi

if [ -z "$PRIMARY" ] || [ "$ROOT" = "$PRIMARY" ]; then
  exit 0
fi

if [ ! -d "$PRIMARY/backend/.venv" ] || [ ! -d "$PRIMARY/frontend/node_modules" ]; then
  echo "[agent-env] 主检出依赖缺失：请先在 $PRIMARY 执行依赖供给（backend/.venv 与 frontend/node_modules）。" >&2
  exit 1
fi

[ -e "$ROOT/backend/.venv" ] || ln -s "$PRIMARY/backend/.venv" "$ROOT/backend/.venv"
[ -e "$ROOT/frontend/node_modules" ] || ln -s "$PRIMARY/frontend/node_modules" "$ROOT/frontend/node_modules"

# 软链是工作区临时产物，不应进入 worker 提交：写入本地 info/exclude（不修改仓库 .gitignore）
EXCLUDE="$(git -C "$ROOT" rev-parse --git-path info/exclude)"
mkdir -p "$(dirname "$EXCLUDE")"
grep -qxF 'backend/.venv' "$EXCLUDE" 2>/dev/null || echo 'backend/.venv' >> "$EXCLUDE" || true
grep -qxF 'frontend/node_modules' "$EXCLUDE" 2>/dev/null || echo 'frontend/node_modules' >> "$EXCLUDE" || true
