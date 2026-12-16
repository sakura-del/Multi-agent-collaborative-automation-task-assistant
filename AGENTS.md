# AGENTS.md — 项目上下文与开发约定

> 面向 AI 编码助手与新增贡献者的交接文档。项目背景、工程约定、测试门禁与常见坑都在这里；
> 内部运维手册（生产部署、主机地址、账号体系等）**不随公开仓库分发**，见文末说明。

---

## 1. 这是什么项目

**VeriPaper —— 可追溯的多智能体文献综述工作台**：FastAPI + Vue 3 的五层架构系统。
核心业务场景是**文献综述**：证据约束、引用可追溯、四态引用核验、Markdown/DOCX 产出。

- 前端：Vue 3 + Vite + Tailwind CSS v4 + shadcn-vue + Pinia
- 后端：FastAPI + SQLAlchemy 2.0（async）+ Alembic + PostgreSQL/pgvector
- 编排：多智能体 DAG（检索 → 抽取 → 写作 → 核验），任务状态机 + 人工审批节点
- 测试：pytest（后端）/ Vitest（前端单测）/ Playwright（E2E）

仓库结构：

```
backend/          FastAPI 应用、迁移、测试
frontend/         Vue 3 SPA、组件、单测、Playwright E2E
config/           默认配置（YAML）与画像
deploy/           自托管 Compose 编排、nginx、备份与运维脚本
docs/             公开工程文档（ADR、产品、评测、发布记录、交接与规范）
scripts/          开发门禁与工程脚本
```

---

## 2. 开发节奏

1. **先看现成的**：仓库已有实现/文档 → 已安装工具与依赖 → 公开讨论；能复用不重写。
2. **先写失败测试，再实现**（红 → 绿）。修缺陷时先构造能稳定复现的用例。
3. 实现后跑定向测试，再跑 **fast-gate**。
4. 提交一个 Conventional Commit（`feat:` / `fix:` / `docs:` / `test:` / `chore:` / `ci:`）。
5. 推分支开 PR；CI 通过后合并。CI 会自动选择受影响测试，并在合并后执行部署/冒烟。

### 测试在哪些环境跑

- **本地/开发机只做静态检查与构建**：`black --check`、`ruff check`、`mypy`、`vue-tsc`、`npm run build`。
- **单元测试与 E2E 在独立测试环境或 CI 执行**，不要在开发机跑全量套件（耗时长且可能内存不足）。
- 提交前至少跑 `bash scripts/fast-gate.sh`（确定性门禁，约 10–15 秒）：

```bash
bash scripts/fast-gate.sh
```

包含：后端 black/ruff/mypy/vulture、架构边界/属性测试/依赖策略/CI 选择/可靠性红线测试、
前端 ESLint/vue-tsc/knip 死代码检测。

后端全量：`pytest tests`（CI nightly 或隔离环境）。
前端单测：`npm run test`；E2E：`npm run test:e2e`（需要可用的测试栈与账号，见 `frontend/e2e/README`）。

---

## 3. 工程约定

### 3.1 后端

- 依赖注入与分层：`api/v1/endpoints` → `orchestration/services` → `db/repositories` / `domain`。
  endpoint 不写业务细节；service 不直接拼 SQL。
- 数据库变更只能走 **Alembic 迁移**：revision id ≤ 32 字符；涉及角色/授权的迁移必须可 no-op；
  迁移必须能在 SQLite（测试）与 PostgreSQL（生产）上通过。
- 配置通过 `config/default.yaml` + 环境变量（`pydantic-settings`）注入；YAML 是最低优先级，
  环境变量/`.env` 可覆盖。新增配置项必须同时补 `config/default.yaml` 的默认值与 `.env.example` 的示例。
- 外部调用（模型、检索、嵌入、搜索）必须显式超时、可降级、可 mock；测试不得依赖外网。
- 日志与审计：不打印 token/口令/密钥；敏感字段脱敏。

### 3.2 前端

- 只用项目锁定的技术栈：Vue 3、shadcn-vue（源码复制进 `src/components/ui`）、Tailwind v4、motion-v；
  同一能力只允许一个库，禁止引入第二套图标/动画/状态库。
- 设计 token 统一走 Nova 预设；不写一次性颜色/间距。页面改动需同时覆盖桌面与移动视口。
- 交互基线：加载骨架屏、空态、错误态、破坏性操作二次确认、键盘可达、`prefers-reduced-motion` 降级。
- 所有交互元素保留 `data-test` 钩子；E2E 用例只依赖这些钩子而不是 DOM 结构。

### 3.3 Python / TypeScript 风格

- Python：black（88 列）+ ruff + mypy；公开函数必须有类型标注。
- TypeScript：strict 模式；禁止 `any` 逃逸；组件 props/emit 必须显式类型。

---

## 4. 安全与数据纪律

- **仓库里绝不提交真实凭据**：口令、API Key、私钥、`.env`、生产主机地址、账号标识、
  内部运维脚本路径。示例一律用占位符（`<deploy-host>`、`<demo-password-file>`）。
  `backend/tests/test_no_plaintext_credentials.py` 会持续扫描仓库。
- 演示账号口令通过环境变量/部署环境文件注入，不写入仓库、不写入 README/文档/Issue。
- 本文档只描述公开约定；生产拓扑、主机信息、账号体系、回滚锚点等内部信息保存在仓库外的
  私有运维档案中，不进入公开分支。
- 新增第三方依赖需评估许可证与安全公告；高 CVE 依赖不得进入生产镜像。

---

## 5. 文档地图

| 路径 | 内容 |
| --- | --- |
| `README.md` | 快速开始、功能概览、文档索引 |
| `SECURITY.md` | 漏洞报告渠道与凭据政策 |
| `docs/README.md` | 文档总索引（ADR、产品、评测、发布、交接） |
| `docs/superpowers/` | 设计规格与实施计划（公开部分） |
| `docs/releases/` | 版本发布记录与回滚点 |
| `docs/retrospective/` | 复盘与经验沉淀 |
| `docs/evaluation-runs/` | 评测批次卡与实验冻结点 |
| `docs/thesis/`（本地，不入库） | 论文稿件与交付文档 |

---

## 6. 常见坑（工程侧）

| 坑 | 做法 |
| --- | --- |
| 配置优先级：YAML 写成 init 参数会压过环境变量 | 用自定义 settings source 把 YAML 放到最低优先级 |
| SQLAlchemy Core `update()` 也会触发 `onupdate` | 写库脚本显式带上不想修改的列并回查 |
| 同事务批量插入后按 `created_at` 排序不稳定 | 排序键带唯一列（`(created_at, id)`） |
| Docker 单文件 bind mount 不跟随 git 更新 | 配置变更后 `up -d --force-recreate` 并回读容器内文件 |
| `getComputedStyle` 在 Tailwind v4 返回 `oklch()` | 对比度计算走 canvas 转 sRGB，不用正则抠 rgb |
| 测试在本地通过、CI 失败 | 以 CI 的形态为准：`black --check`/`ruff`/`mypy` 逐条同名，E2E 在 CI 跑 |
| 迁移 revision id 超过 32 字符 | `alembic_version.version_num` 是 varchar(32) |
| 回退验证前没确认部署真的生效 | 先核对远端 HEAD/镜像 tag 与改动，再跑 E2E |

---

## 7. 外部文档

- 产品路线图与竞品分析：`docs/product/`
- 架构决策记录（ADR）：`docs/adr/`
- 前端设计规范：`docs/superpowers/specs/`
- 评测复现：`docs/runbooks/experiment-reproduction.md`
- 部署/恢复（自托管）：`deploy/` 与 `docs/runbooks/deployment.md`

> 内部运维手册（生产主机、账号、回滚锚点、安全排查记录）不在本仓库；
> 如需参与生产运维，请向维护者申请私有档案。
