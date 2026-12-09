# CLAUDE.md — 编码智能体执行约定

本文件是无头模式（`claude -p`，Agent Flow worker）的专用约定。仓库背景与既有约束以
`AGENTS.md` 为准（先读 §1 项目是什么、§3 开发节奏、§4 环境与常用命令）。

## 运行环境

- 当前目录是一个独立 git worktree，分支 `fix/issue-<n>`，基线 `origin/main`；
  不要 `git checkout` 别的分支，不要 `git push`（推送由 worker 负责）。
- 依赖已由 `scripts/agent-env.sh` 注入（`backend/.venv`、`frontend/node_modules` 是符号链接）：
  不要重新安装依赖，也不要把这两个路径纳入提交。
- 自检使用仓库自带门禁：`bash scripts/fast-gate.sh`（后端 black/ruff/mypy/vulture + 定向 pytest，
  前端 lint/type-check/knip）。禁止运行全量测试，禁止改动测试基础设施。
- 提交由 worker 统一执行；你只需保证工作区是可提交状态。提交信息用 Conventional Commits。

## Autonomous Issue Repair Rules (Headless Mode)

1. **最小根因修复**：仅修复当前 Issue 描述的根因，禁止顺手格式化无关文件或跨模块重构。
2. **途中无关 Bug 分流**：排查途中若发现与当前 Issue 无关的 Bug，必须调用
   `gh issue create --label "bug,status:triage" --title "..." --body "..."` 另开新单，
   严禁在当前分支顺带修改。
3. **升级汇报协议**：
   - 若确认必须修改 `docs/`、`contracts/`、改动超过 8 个文件（且当前未获豁免），
     或需要产品/UI 拍板，请停止越界修改，在最终回复首行输出：
     `NEEDS_DECISION: <具体原因与建议方案>`。
   - 若确认环境缺失或任务无法由自动化完成需主动放弃，在最终回复首行输出：
     `RELEASED: <具体原因>`。
4. **依赖声明门禁**：任何 `backend/pyproject.toml`、`frontend/package.json`、
   `frontend/package-lock.json` 的修改都会被门禁判定为需要人审（exit 42）。
   若确实必要，同样按第 3 条输出 `NEEDS_DECISION:`。
