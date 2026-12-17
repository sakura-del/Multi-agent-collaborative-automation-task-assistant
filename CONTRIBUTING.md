# 贡献指南

感谢你关注 VeriPaper。本项目欢迎缺陷修复、文档改进、测试、界面与性能优化，以及新功能建议。参与贡献前请先阅读[行为守则](CODE_OF_CONDUCT.md)。

## 开始之前

- 先搜索现有 [Issues](https://github.com/sakura-del/Multi-agent-collaborative-automation-task-assistant/issues) 与 Pull Requests，避免重复。
- 新功能或较大的行为改动建议先开 Issue 讨论（可使用功能建议模板），达成方向一致后再动手。
- 安全漏洞**不要**通过公开 Issue 报告，请按 [SECURITY.md](SECURITY.md) 的私密渠道报告。
- 使用问题可先查 [README](README.md)、[文档总索引](docs/README.md) 与[自托管部署手册](docs/runbooks/deployment.md)。

## 本地开发

环境要求与一键启动见 [README · 快速开始](README.md#快速开始)。基本流程：

```bash
cp .env.example .env
# 按 .env 注释填写本地所需的数据库、Redis 与模型 API Key（不要提交 .env）
docker compose up -d --build
```

也可以分别启动后端与前端：

```bash
cd backend && pip install -e ".[dev]" && alembic upgrade head && uvicorn app.main:app --reload --port 8000
cd frontend && npm ci && npm run dev
```

仓库根目录的 [AGENTS.md](AGENTS.md) 记录了前后端工程约定（分层、配置优先级、Alembic 约束、测试与环境变量等）；改动前请先阅读相关章节。前端 UI 改动还必须遵守 [frontend/AGENTS.md](frontend/AGENTS.md) 的设计规范（技术栈锁定、Nova tokens、无障碍与交互基线）。

## 测试与检查

提交前请至少运行确定性门禁：

```bash
bash scripts/fast-gate.sh
# Windows 也可使用：pwsh scripts/fast-gate.ps1
```

CI 会根据改动自动选择受影响的测试；完整的后端 pytest 与前端 E2E 在 CI 或隔离测试环境执行。**不要在开发机运行全量测试套件**，详见 AGENTS.md。

- 后端风格：`black --check`、`ruff check`、`mypy`；公开函数需有类型标注。
- 前端风格：TypeScript strict 模式，禁止 `any` 逃逸；提交前跑 `npm run type-check` 与 `npm run lint`（如本机具备依赖）。
- 缺陷修复与新功能请补相应测试；界面改动请确认桌面与移动视口。

## 提交与 Pull Request

1. 从最新 `main` 创建分支，命名建议：`fix/<简述>`、`feat/<简述>`、`docs/<简述>`。
2. 提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/)，例如 `fix(api): 修复 ...`、`feat(ui): 新增 ...`、`docs: 更新 ...`。
3. 一个 Pull Request 专注一件事，避免夹带无关的重构或格式化。提交前检查 `git status`，只暂存本任务涉及的文件。
4. 打开 PR 时请填写 [PR 模板](.github/PULL_REQUEST_TEMPLATE.md)，说明改动目的、关联 Issue（`Closes #...`）、验证命令与结果；UI 改动附截图或录屏。
5. 等待 CI 通过；评审意见处理完成后再合并。

## 安全与数据纪律

- **绝不在仓库中提交真实凭据**：口令、API Key、私钥、`.env`、生产主机地址、真实账号标识或用户数据。示例一律使用占位符（如 `<deploy-host>`、`<demo-password-file>`）。
- 新增配置项需同步更新 `config/default.yaml`、`.env.example` 与相关文档。
- 数据库结构变更只能通过 Alembic 迁移完成（revision id ≤ 32 字符，需兼容 SQLite 与 PostgreSQL）。
- 仓库的 `backend/tests/test_no_plaintext_credentials.py` 会扫描明文凭据；提交前请先自检。

## 文档与界面

- 报告与文档默认使用中文；代码注释与文档字符串也使用中文。
- 新的 UI 必须复用项目锁定的 Vue 3 + shadcn-vue + Tailwind CSS v4 + motion-v 技术栈与 Nova tokens，避免引入第二套组件/图标/动画库。
- 交互元素保留 `data-test` 钩子，并满足键盘可达、加载/空/错误态、`prefers-reduced-motion` 降级等要求；无障碍问题请按 [ACCESSIBILITY.md](ACCESSIBILITY.md) 反馈。

## 许可证

向本项目提交贡献即表示你同意你的贡献按 [Apache License 2.0](LICENSE) 授权。
