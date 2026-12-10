#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_PARENT="$(cd "${REPO_DIR}/.." && pwd)"
ENV_DIR="${HOME}/.config/agent-flow"
ENV_FILE="${ENV_DIR}/server.env"
SYSTEMD_DIR="${HOME}/.config/systemd/user"
SERVICE_FILE="${SYSTEMD_DIR}/agent-flow.service"

echo "==> [1/6] 校验核心 CLI 工具链..."
for bin in git gh claude python3; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "ERROR: 未找到 $bin，请先安装并确保在 PATH 中"
    exit 1
  fi
done
python3 -c 'import sys; assert sys.version_info >= (3, 11), "Python 版本需 >= 3.11"'

echo "==> [2/6] 配置仓库级独立机器人 Git 身份..."
git -C "$REPO_DIR" config user.name "${AGENT_GIT_NAME:-claude-flow-bot}"
git -C "$REPO_DIR" config user.email "${AGENT_GIT_EMAIL:-claude-flow-bot@users.noreply.github.com}"

echo "==> [3/6] 检查机密环境配置文件 (${ENV_FILE})..."
mkdir -p "$ENV_DIR"
if [ ! -f "$ENV_FILE" ]; then
  cat > "$ENV_FILE" <<'EOF'
# 可选：注入最小权限 GitHub Fine-grained PAT（若已通过 gh auth login 持久化也可留空）
# GH_TOKEN=github_pat_xxx

# 机器人自身的 GitHub 用户名；留空时任何 Assignee 都视为人工领地
AGENT_BOT_LOGIN=
AGENT_MAX_WORKERS=2

# 可选：按槽位隔离测试数据库与端口
# AGENT_DB_URL_TEMPLATE=postgresql://postgres:postgres@127.0.0.1:5432/app_agent_slot_{slot}
AGENT_PORT_BASE=21000
# AGENT_WORKTREE_INIT_CMD=

# Claude 无头 MCP 隔离与日志保留
# AGENT_CLAUDE_MCP_CONFIG=
AGENT_LOG_RETENTION_DAYS=14

# 本仓库 FastAPI + Vue3 的实际门禁
AGENT_TEST_CMD=bash scripts/agent-gate.sh
AGENT_DOCS_CMD=bash scripts/agent-docs.sh
EOF
  chmod 600 "$ENV_FILE"
  echo "已生成默认模板 ${ENV_FILE}（权限 600），请按需核对 AGENT_TEST_CMD / AGENT_DOCS_CMD。"
else
  echo "已存在 ${ENV_FILE}，保留现有配置。"
fi

echo "==> [4/6] 校验无头 GitHub 鉴权..."
set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a
GIT_TERMINAL_PROMPT=0 GH_PROMPT_DISABLED=1 gh auth status || {
  echo "WARNING: gh 鉴权未就绪，请检查 ${ENV_FILE} 中的 GH_TOKEN 或 gh auth 状态。"
}

echo "==> [5/6] 检查 systemd 用户态 Linger 保活（防 SSH 断开杀后台）..."
LINGER_STATE=$(loginctl show-user "$USER" -p Linger --value 2>/dev/null || echo "unknown")
if [ "$LINGER_STATE" != "yes" ]; then
  echo "当前 Linger=${LINGER_STATE}，尝试开启..."
  sudo loginctl enable-linger "$USER" || echo "WARNING: 请手动执行 sudo loginctl enable-linger $USER"
else
  echo "Linger 已开启 (yes)。"
fi

echo "==> [6/6] 注册 systemd --user 服务 (${SERVICE_FILE})..."
mkdir -p "$SYSTEMD_DIR"
CLAUDE_BIN_DIR="$(dirname "$(command -v claude)")"
GH_BIN_DIR="$(dirname "$(command -v gh)")"

cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=L0 Autonomous Claude Code Issue-to-PR Orchestrator
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${REPO_DIR}
Environment="HOME=${HOME}"
Environment="PATH=${CLAUDE_BIN_DIR}:${GH_BIN_DIR}:/usr/local/bin:/usr/bin:/bin"
Environment="AGENT_RUNTIME_DIR=${HOME}/.agent-flow"
Environment="AGENT_WORKTREE_ROOT=${REPO_PARENT}/agent-worktrees"
EnvironmentFile=${ENV_FILE}
ExecStart=/usr/bin/env python3 -m tools.agent_flow.daemon
Restart=always
RestartSec=15

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
echo "✅ 服务器环境就绪！"
