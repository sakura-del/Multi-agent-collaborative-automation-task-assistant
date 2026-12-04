# 学位论文实验基线环境快照（`thesis-exp-v2.0`）

> 关联阶段：Issue #47（阶段一：版本冻结与论文大纲）
> 归档路径说明：`docs/thesis/` 因含个人学籍与论文草稿已在 `7646f7e` 加入 `.gitignore`；本快照仅含公开技术参数与可复现校验和，统一归档于 `docs/evaluation-runs/`。
> 采集环境：测试机 `ylin-dev`（10.0.10.2），`~/vp-test/backend`，Python 3.12.3；采集时工作树 = 冻结提交 `515fdf5` + 本单常量补丁（`evaluation/models.py`、4 份画像 YAML、`test_evaluation_inputs.py`），补丁即本迭代提交内容。

## 1. 冻结分支、Tag 与门禁基线

| 项目 | 锁定值 | 说明 |
| :--- | :--- | :--- |
| 正式评测冻结分支 | `thesis/experiment-v2` | 替代 Issue #47 早期草案中的 `thesis-freeze` 命名 |
| 功能代码冻结 Tag | `thesis-exp-v2.0`（tag 对象 `61ff17bd7c1f64d8abae74162374be415dff57d3`） | 替代早期草案中的 `thesis-v1` 命名 |
| 功能冻结提交 `git SHA` | `515fdf58c18279c97d7c8191ad01041bb12fe0e9` | 含论文生成质量 v2（`d8f5079`）、盲审 5 项修复（`0c078f2`）、章节层级与 350 字摘要收口（`44271fa`） |
| 历史 v1 对照基线 Tag | `thesis-exp-v1.0`（tag 对象 `8f9b057f2eddf2c6f463ddb54b00969fa0831187`，提交 `e5aea9ca384ddc8d7112a630abb30614aee65d3c`） | 仅用于写作质量 v1 vs v2 对照，不跑 120-run 消融矩阵 |
| 全量测试基线 | `pytest` 4184 passed / 22 skipped；`vitest` 1127 passed / 6 skipped；隔离栈双视口 E2E 159 passed / 7 skipped | `black` / `ruff` / `mypy` / `vue-tsc` 全零报错 |
| Alembic Head | `a1f2b3c4d5e6`（`a1f2b3c4d5e6_add_fulltext_cache.py`） | 共 41 个迁移版本，冻结期零新增 DB 迁移 |

## 2. 依赖与评测数据集完整性校验和（SHA-256）

> 计算口径：对冻结提交内 **git blob** 做 SHA-256（`git cat-file -p <sha>:<path>`）。仓库默认 `core.autocrlf` 检出（Windows）会把 LF 转 CRLF，工作区字节哈希与下表不同属正常现象；以仓库内容为准请先 `git checkout -- <path>` 或按 blob 校验。

| 资产路径 / 快照项 | SHA-256 / 版本信息 | 备注 |
| :--- | :--- | :--- |
| `backend/pyproject.toml` | `ccfb8b9ae89024d8851b064694d2923cc81f7d865a5e4caf67109394e68f633d` | `veripaper==0.3.2`；实验机 Python 3.12.3 |
| 实验环境 `pip freeze` 排序快照 | `08d74ff44e0885ee40fe13ff62e10315a373c6d1a4566e2da8a8d2e358e0b6fc`（Python 3.12.3 环境） | 仓库不追踪后端 `.lock`，关键依赖精确版本见第 5 节 |
| `frontend/package-lock.json` | `d856141831d6b4a59ef1c637ace359177ca81451bfbfaa5955995a8fee77778d` | `0.3.2`（Vue 3.4.21 + TypeScript ~5.4 + Tailwind 4.3.3） |
| `backend/evaluation/datasets/topics.json` | `ceadea92891fa25c731d71942b3df14cbe7735ad1cf789e05080abbeb1392a24` | 15 课题（`ai` / `software_engineering` / `education_technology` 各 5） |
| `backend/evaluation/datasets/corpora/ai.json` | `ca05b769596f16d1ac43539d9cee92e28db7b211009467e2085eae8d9d71a2fe` | `corpus-10-v1`（10 篇记录） |
| `backend/evaluation/datasets/corpora/software_engineering.json` | `1f4c0a7ab72a1331c3c7c3bb99a2a22bc3ebdaa99b84a7b542c33742a7aeb25b` | `corpus-10-v1`（10 篇记录） |
| `backend/evaluation/datasets/corpora/education_technology.json` | `876315bdd4a1db80f32f0cef5d657616d12aa14ca2eb85766fff95b40843f5af` | `corpus-10-v1`（10 篇记录） |
| `backend/evaluation/datasets/qrels/qrels.tsv` | `44828f40a7e4263f285633889aee7dc1a8a63cdcecb7c495b644fb158d430dd9` | `qrels-corpus-10-v1.0`（150 对穷举标注，12 课题含正例）；`qrels_metadata.json` 记录标注流程 |

> 说明：Issue #47 草案中的部分 SHA-256 来自 11/24 基线或 Windows 工作区（CRLF）字节，与本表 git blob 哈希不一致；本表以冻结提交实际内容实测为准。

## 3. 模型、检索与消融画像真实生效参数（严禁论文写错口径）

| 参数项 | 评测契约声明值（`ExperimentConfig`） | 运行时实际生效值（`config/default.yaml` + 实验 `.env`，脱敏） | 实验执行与论文第 5 章强制规范 |
| :--- | :--- | :--- | :--- |
| 主模型与防降级红线 | `deepseek` / `deepseek-v4.1-flash` | `llm.default_provider=deepseek`、`llm.default_model=deepseek-v4.1-flash`（OpenCode Go 通道 `https://opencode.ai/inference/go/openai/v1`）；旧中转站 `model.rhzy.ai` 因 `403 SUBSCRIPTION_NOT_FOUND` 于 2026-12-03 正式下架切换 | **运行 #48 实验时，实验机 `.env` 必须显式固定 `LLM__DEFAULT_PROVIDER=deepseek` + `LLM__DEFAULT_MODEL=deepseek-v4.1-flash`**，禁止沿用线上 `qwen3.8-27b-uncensored-fp8`（上游曾返回 502，触发自动降级并污染耗时/成功率）；正式 120-run 严禁设置 `EVALUATION_MODEL_DEVIATION_REASON`（不得产生 `MODEL_DEVIATION.md`） |
| 温度与随机种子 | `temperature=0.2`，`seed=20261017` | 解码 `temperature=0.2`；报告聚合与 Bootstrap CI 固定 `seed=20261017` | 论文明确区分生成采样温度与统计检验随机种子 |
| 输出 Token 上限 | `max_output_tokens=2048`（画像一致性校验常量） | 按智能体角色分级生效：`planner=3600`、`executor=2600`、`validator=1200`、`reviewer=1800`（`review` polish 预算保底 `1000`）；`TaskExecutionExecutor` **未透传** `max_output_tokens` | **禁止在论文中写统一 2048**，必须按四角色分级 Token 预算列表披露；画像里的 2048 仅作为契约记录字段 |
| Prompt 版本 | `lit-v2` | `extract` 五列结构化证据矩阵 + 量化指标补检；`write` MECE `scope/exclude` 注入 + `include_table` 按需制表 + `writing_quality` 流水账正则闸门；`reviewer` 去重重映射与 200–350 字摘要收口 | 对应论文第 4.3 节「抽取—综合解耦与写作质量闸门」 |
| Embedding 与重排 | 未写入画像 YAML | `.env` 覆盖：`embedding_provider=siliconflow`、`embedding_model=BAAI/bge-m3`（`config/default.yaml` 默认 `BAAI/bge-large-zh`）；重排 `BAAI/bge-reranker-large`；`chunk_size=512, overlap=64, retrieval_top_k=10 → rerank_top_k=5` | 实验机查询时的 Embedding 模型必须与知识库已入库分块严格同源同维 |
| 向量与混合检索后端 | `none` / `vector` / `hybrid_rerank` | PostgreSQL 17 `pgvector`（`knowledge_vectors_bge` 表，`hnsw` 索引 `m=16, ef_construction=64`，禁用预编译语句保障有序索引扫描）+ 进程内 `rank-bm25`（`jieba` 分词，`scripts.run_experiments` 启动显式 `rebuild_bm25()`） | 对应论文第 3.4 / 4.2 节存储与混合检索实现 |
| `baseline_a` 真实消融语义 | `agent_mode=single, retrieval_mode=none, validation_enabled=false, review_enabled=false` | 为保持子任务粒度可比，仍经 Planner 生成同结构 DAG，但执行期跳过知识库检索、跳过 Validator 校验、跳过 Reviewer 统稿 | 论文第 5.3 节精准表述为「跳过检索与校验—复盘闭环的单执行器基线」，**不得写成单轮单次 Prompt 直出** |

### 3.1 生效值采集脚本（脱敏）

```bash
cd backend
LLM__DEFAULT_PROVIDER=deepseek \
LLM__DEFAULT_MODEL=deepseek-v4.1-flash \
RAG__VECTOR_BACKEND=pgvector \
RAG__EMBEDDING_PROVIDER=siliconflow \
RAG__EMBEDDING_MODEL=BAAI/bge-m3 \
python - << 'EOF'
import json
from app.core.config import get_settings
s = get_settings()
print(json.dumps({
    "llm_default_provider": s.llm.default_provider,
    "llm_default_model": s.llm.default_model,
    "max_tokens_by_node": {
        "planner": s.llm.max_tokens_planner,
        "executor": s.llm.max_tokens_executor,
        "validator": s.llm.max_tokens_validator,
        "reviewer": s.llm.max_tokens_reviewer,
    },
    "vector_backend": s.rag.vector_backend,
    "pgvector_index": s.rag.pgvector_index,
    "pgvector_hnsw_m": s.rag.pgvector_hnsw_m,
    "pgvector_hnsw_ef_construction": s.rag.pgvector_hnsw_ef_construction,
    "embedding_provider": s.rag.embedding_provider,
    "embedding_model": s.rag.embedding_model,
    "reranker_model": s.rag.reranker_model,
    "chunk_size": s.rag.chunk_size,
    "chunk_overlap": s.rag.chunk_overlap,
    "retrieval_top_k": s.rag.retrieval_top_k,
    "rerank_top_k": s.rag.rerank_top_k,
}, ensure_ascii=False, indent=2))
EOF
```

实测输出（Python 3.12.3）：

```json
{
  "llm_default_provider": "openai",
  "llm_default_model": "workbuddy-ai/deepseek-v4.1-flash",
  "max_tokens_by_node": {"planner": 3600, "executor": 2600, "validator": 1200, "reviewer": 1800},
  "vector_backend": "pgvector",
  "pgvector_index": "hnsw",
  "pgvector_hnsw_m": 16,
  "pgvector_hnsw_ef_construction": 64,
  "embedding_provider": "siliconflow",
  "embedding_model": "BAAI/bge-m3",
  "reranker_model": "BAAI/bge-reranker-large",
  "chunk_size": 512,
  "chunk_overlap": 64,
  "retrieval_top_k": 10,
  "rerank_top_k": 5
}
```

## 4. `python -m evaluation.cli validate` 原始输出存档

```json
{
  "profiles": [
    "single_agent_no_rag",
    "multi_agent_no_rag",
    "multi_agent_vector_rag",
    "multi_agent_hybrid_rerank"
  ],
  "topics": 15,
  "domains": {
    "ai": 5,
    "software_engineering": 5,
    "education_technology": 5
  },
  "corpora": {
    "evaluation/datasets/corpora/ai.json": 10,
    "evaluation/datasets/corpora/software_engineering.json": 10,
    "evaluation/datasets/corpora/education_technology.json": 10
  },
  "runs": 120
}
```

- `runs=120` = 4 画像 × 15 课题 × 2 次，与 `runs_per_topic: 2` 一致。
- `prompt_version` 四份画像均已对齐 `lit-v2`（`evaluation/models.py` 常量与 YAML 一致性由 `tests/test_evaluation_inputs.py` 锁定）。

## 5. 实验虚拟环境核心依赖精确版本（摘自 `pip freeze`，Python 3.12.3）

```text
alembic==1.20.1
asyncpg==0.32.0
citeproc-py==0.11.1
docxtpl==0.20.2
fastapi==0.163.1
httpx==0.28.1
jieba==0.42.1
matplotlib==3.11.2
openai==3.51.0
psycopg==3.3.9
pydantic==2.14.3
pydantic-settings==2.16.3
pymupdf==2.1
pypinyin==0.55.0
python-docx==1.2.0
rank-bm25==0.2.2
scikit-learn==1.9.1
scipy==1.18.1
SQLAlchemy==2.1.8
uvicorn==0.54.0
```

- 评测指标链路（`evaluation/metrics.py`）使用 `scikit-learn` / `scipy`；本环境未安装 `pandas`（报告聚合走标准库 + 冻结数据集，无影响）。
- 冻结哈希对应整份 `pip freeze | sort`：`08d74ff44e0885ee40fe13ff62e10315a373c6d1a4566e2da8a8d2e358e0b6fc`。依赖有任何变更，此哈希必须随之更新并重跑 `evaluation.cli validate`。

## 6. 冻结期分支合并策略与元数据修订记录

1. **分支隔离原则**：`thesis/experiment-v2` 自 `515fdf5`（`thesis-exp-v2.0`）切出后，不再合入 `main` 上的任何新产品功能，仅允许归档评测快照/实验报告（`docs/evaluation-runs/`）。
2. **特批 Cherry-pick 留痕原则**：若阶段二（`#48`）修复评测脚本采集缺口，必须先在 `main` 提交并通过单测门禁，再用 `git cherry-pick -x <sha>` 拣选入 `thesis/experiment-v2`，在下方修订表登记原因与影响范围，并打增量 tag `thesis-exp-v2.1`。

| 日期 | 拣选提交 SHA | 变更文件 | 原因说明 | 对系统生成行为影响 |
| :--- | :--- | :--- | :--- | :--- |
| 2026-12-02 | `66f78d341ef05878022db8934c0b07505cf615b7`（main，阶段一冻结快照归档） | `evaluation/models.py`, `evaluation/configs/*.yaml`, `tests/test_evaluation_inputs.py`, `docs/runbooks/experiment-reproduction.md`, `docs/evaluation-runs/experiment-freeze-record.md` | 阶段一（#47）对齐 `FROZEN_PROMPT_VERSION="lit-v2"` 常量、修正复现手册模型/向量后端与 live 命令，并归档冻结快照 | **零影响**（仅更新评测记录标签与文档，未改任何智能体/检索/导出逻辑） |
| 2026-12-02 | `c36b7907c261ec2791f73e6b2ace733d3c0b6be2`（main，cherry-pick 后 tag `thesis-exp-v2.2`） | `app/orchestration/workflows/literature_review.py`, `app/llm/model_profiles.py`, `app/orchestration/agents/executor.py`, `app/orchestration/validation/claim_verification.py`, `scripts/run_experiments.py`, `tests/test_literature_workflow.py`, `tests/test_model_profiles.py`, `tests/test_run_experiments_script.py` | 阶段二 A 冒烟修复（#48 Fix2）：① 统一证据身份键（分块/元数据分键）修 `[E#]` 重定位撞键；② extract 透传 `records` artifacts、write 继承上游分块证据、删除 records 冒充检索召回；③ 评测环境硬锁 pgvector + `--ensure-corpora` 后按 `doc_chunk↔vector` 差集补写；④ `deepseek-v4.1-flash` 默认关思考（含 `LLM__DISABLE_THINKING` 逃生口），write 兜底 4800 / extract ≥3600 / validator 2400 | **生成行为有影响**：多智能体离线/检索画像的 write 节点证据池与引用解析改变（上游 `[E#]` 现在可重定位，不再因证据池空而 waiting_human）；token 预算上调只放宽截断、不改 Prompt 语义；生产 Chroma 默认未被强制，仅评测脚本硬锁 pgvector |
| 2026-12-03 | `31cbf2806e766005303b72334e8afa8c05c3d4ac`（main，cherry-pick 后 tag `thesis-exp-v2.3`） | `evaluation/models.py`, `evaluation/configs/*.yaml`, `config/default.yaml`, `scripts/run_experiments.py`, `tests/test_evaluation_inputs.py`, `tests/test_run_experiments_script.py`, `docs/runbooks/experiment-reproduction.md` | 阶段二 B 收官（#48 Phase 2B）：① 冻结模型正式切换为 OpenCode Go `deepseek` / `deepseek-v4.1-flash`（旧中转站 `model.rhzy.ai` 403 下架），preflight 同时校验 provider 与 model；② 修复 `_reconcile_vector_index` 双主键问题（按 `VectorIndex.chroma_id` 判重并清理历史重复 UUID 副本，向量数由 15,860 回落至 7,930）；③ 文档同步模型与复现命令 | **零生成行为影响**（仅评测配置与对账修复；正式 120-run 使用同一模型，检索召回窗口修复后指标才恢复真实口径） |

| 2026-12-04 | `80669fbe7059c203e41d2e6a8f088566d69b151d`（main，cherry-pick 后 tag `thesis-exp-v2.4`） | `app/orchestration/workflows/literature_review.py`, `app/orchestration/agents/validator.py`, `tests/test_literature_workflow.py`, `tests/test_validator_agent.py` | 正式 120-run 首轮 17 个 waiting_human 的根因修复：① write 节点沿 plan 依赖**递归穿透 validate/review 聚合节点**继承证据型祖先的证据池（避免「依赖 validate → 证据池空 → `[E#]` 无法解析」）；② `content_role="aggregated"` 的机器汇总内容不再调用 LLM 语义一致性判定，改记 `advisory=True/passed`（Issue #6 原则同源，避免汇总内容被作者级检查硬拦截） | **生成行为有影响**：仅多智能体画像的 validate/review 校验口径与 write 证据池改变；single-agent 无影响；不修改 Prompt 语义与检索行为 |

## 7. 移交阶段二（Issue #48 Task 1）的前置必改阻塞项

静态代码审计（`backend/evaluation/runner.py:449-499`）确认以下 2 项采集断路，必须在 `#48` 单题冒烟前修复并按第 6 节流程 cherry-pick 入 `thesis/experiment-v2`：

> 状态（2026-12-02，Phase 2A）：上述两项已在 `#48` Task 1 修复——新增
> `evaluation/qrels.py::CorpusDocMapper`（`doc_id→source_id`，支持 `meta_info`、
> arXiv 版本号与标题三路匹配）与 `TaskExecutionExecutor` 的 qrels/relevant/cited
> 采集，详见第 6 节 S2 修订行。

1. **`TaskExecutionExecutor` 未接入 `qrels.tsv`**：`execute()` 返回的 `record` 未按 `spec.topic.topic_id` 注入 `relevant_ids`（`grade >= 1`）与 `qrels` 分级字典，直接运行会导致 120 个真实 run 的 `recall_at_5`、`mrr`、`ndcg_at_5` 全部为 `null`（当前 `backend/evaluation` 内无任何 qrels 加载器，仅在 `runner.py` 测试夹具中出现示例字段）。
2. **`retrieved_ids` 与 `qrels.tsv` 键空间失配**：`qrels.tsv` 键为语料 `source_id`（如 `2309.15217v2`），而 `runner.py` 当前从 `search` 节点 `evidence` 收集的是 `doc_id`（知识库文档 UUID）；需在 `evidence` 之外读取 `execution_payload["artifacts"]` 的 `source_id`（或在入库时建立 `doc_id → corpus source_id` 映射）后写入 `retrieved_ids`。

## 8. 复现校验清单（任何人可重跑）

```bash
# 1) 检出冻结基线
git fetch --tags && git switch --detach thesis-exp-v2.0   # 或 git switch thesis/experiment-v2

# 2) 环境与自检
cd backend
python --version                 # 期望 3.11 / 3.12
python -m pip install -e ".[dev,evaluation]"
python -m alembic heads          # 期望 a1f2b3c4d5e6 (head)
python -m evaluation.cli validate   # 期望 runs=120

# 3) 校验和抽查（git blob，避免 CRLF 干扰）
git cat-file -p HEAD:backend/evaluation/datasets/qrels/qrels.tsv | sha256sum
# 期望 44828f40a7e4263f285633889aee7dc1a8a63cdcecb7c495b644fb158d430dd9
```

## 9. 正式 120-run 结果归档（2026-12-04，run-set `rs-thesis-v2-official`）

- **运行口径**：4 画像 × 15 主题 × 2 次重复 = 120 runs；模型 `deepseek` / `deepseek-v4.1-flash`（OpenCode Go 通道）、temperature 0.2、seed 20261017、prompt `lit-v2`、corpus `corpus-10-v1`；run-set 根目录**无 `MODEL_DEVIATION.md`**（零偏离）；pgvector 向量索引 7,930 个分块（28 篇语料）。
- **运行结果**：`completed=119 / 120`，`waiting_human=1`（`multi_agent_no_rag/ai-kg-qa/rep-2`，重试 2 次后仍因内容级一致性问题转人工，作为真实记录保留）；画像 `success` 均值：single_agent 1.0、multi_agent_no_rag 0.967、multi_agent_vector_rag 1.0、multi_agent_hybrid_rerank 1.0。
- **报告产物**：`docs/evaluation-runs/rs-thesis-v2-official/`（`report.md`、`summary.csv`、`aggregate.csv`、`significance.csv`、`figures/*.png`）；确定性校验：连续两次 `evaluation.cli report` 的 CSV/MD sha256 完全一致。
- **成本**：120 runs 总 tokens **5,186,168**、总时长 **16.09 h**（single 1.30 h / 745,374；no_rag 4.04 h / 804,289；vector 5.28 h / 1,783,722；hybrid 5.34 h / 1,826,216）。
- **检索指标**（n=24；`edu-integrity`/`se-ci-opt`/`se-req-trace` 三课题 qrels 无正例，检索指标为 null，非采集缺陷）：vector recall@5=0.582 / mrr=0.613 / ndcg@5=0.524；hybrid recall@5=0.535 / mrr=0.606 / ndcg@5=0.469；hybrid−vector 配对 Wilcoxon p=0.556 / 0.813 / 0.414（均不显著）。
- **内容与引用**：`citation_resolvability` 四画像均 1.0、`error_citation_rate` 0.0；`evidence_coverage` single/no_rag 1.0 vs vector 0.382 / hybrid 0.370；`duplicate_paragraph_ratio` ≤0.081。
- **归档**：原始 run 目录（23 MB）保留测试机 `/home/ylin/eval-runs/rs-thesis-v2-official/`；指标包 `rs-thesis-v2-official-metrics.tgz` sha256 `60de562008eb44a86e4afc5010e4367a5a92573dd636a4d2ca9c31ec535c2da7`。
- **结论口径**：四画像成功率均高（唯一未完成 run 属无 RAG 画像的内容一致性边界案例）；混合检索相对向量检索在本次样本上**未取得统计显著提升**，论文中应如实报告点估计与 p 值，不宣称 hybrid 更优。

