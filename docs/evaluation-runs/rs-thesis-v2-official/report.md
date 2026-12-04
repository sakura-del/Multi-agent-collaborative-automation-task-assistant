# 实验结果报告（run-set `rs-thesis-v2-official`）

- 运行总数：**120**
- 完成：**119**　失败：**0**　不完整：**0**
- 其他未完成状态：**1**（waiting_human 1）
- 指标口径：确定性指标与人工指标为主；LLM Judge 仅作补充（见文末单独章节）。

## 1. 汇总表

逐次运行明细：[`summary.csv`](summary.csv)；分组聚合（含 95% bootstrap 置信区间）：[`aggregate.csv`](aggregate.csv)；显著性检验（vs baseline A）：[`significance.csv`](significance.csv)。

| 画像 | 指标 | n | 均值 | 中位数 | 95% CI |
| --- | --- | --- | --- | --- | --- |
| A: 单 Agent 无 RAG | citation_resolvability | 30 | 1.000 | 1.000 | [1.000, 1.000] |
| A: 单 Agent 无 RAG | evidence_coverage | 30 | 1.000 | 1.000 | [1.000, 1.000] |
| A: 单 Agent 无 RAG | duplicate_paragraph_ratio | 30 | 0.081 | 0.113 | [0.057, 0.103] |
| A: 单 Agent 无 RAG | success | 30 | 1.000 | 1.000 | [1.000, 1.000] |
| A: 单 Agent 无 RAG | duration_ms | 30 | 156440.748 | 158555.174 | [149297.155, 163254.303] |
| A: 单 Agent 无 RAG | total_tokens | 30 | 24845.800 | 23522.000 | [23155.100, 26470.667] |
| A: 单 Agent 无 RAG | retries | 30 | 0.000 | 0.000 | [0.000, 0.000] |
| B: 多 Agent 无 RAG | citation_resolvability | 29 | 1.000 | 1.000 | [1.000, 1.000] |
| B: 多 Agent 无 RAG | evidence_coverage | 29 | 1.000 | 1.000 | [1.000, 1.000] |
| B: 多 Agent 无 RAG | duplicate_paragraph_ratio | 29 | 0.009 | 0.013 | [0.006, 0.011] |
| B: 多 Agent 无 RAG | success | 30 | 0.967 | 1.000 | [0.900, 1.000] |
| B: 多 Agent 无 RAG | duration_ms | 29 | 501652.815 | 496816.191 | [465480.908, 539696.659] |
| B: 多 Agent 无 RAG | total_tokens | 29 | 27734.103 | 28717.000 | [26026.103, 29335.345] |
| B: 多 Agent 无 RAG | retries | 29 | 1.069 | 1.000 | [0.828, 1.310] |
| B: 多 Agent 无 RAG | recovery_success | 24 | 1.000 | 1.000 | [1.000, 1.000] |
| C: 多 Agent 向量 RAG | citation_resolvability | 30 | 1.000 | 1.000 | [1.000, 1.000] |
| C: 多 Agent 向量 RAG | evidence_coverage | 30 | 0.382 | 0.345 | [0.334, 0.429] |
| C: 多 Agent 向量 RAG | error_citation_rate | 30 | 0.000 | 0.000 | [0.000, 0.000] |
| C: 多 Agent 向量 RAG | duplicate_paragraph_ratio | 30 | 0.008 | 0.012 | [0.005, 0.011] |
| C: 多 Agent 向量 RAG | recall_at_5 | 24 | 0.582 | 0.500 | [0.436, 0.728] |
| C: 多 Agent 向量 RAG | mrr | 24 | 0.613 | 0.500 | [0.464, 0.756] |
| C: 多 Agent 向量 RAG | ndcg_at_5 | 24 | 0.524 | 0.440 | [0.377, 0.670] |
| C: 多 Agent 向量 RAG | success | 30 | 1.000 | 1.000 | [1.000, 1.000] |
| C: 多 Agent 向量 RAG | duration_ms | 30 | 633575.421 | 594869.000 | [585226.797, 685325.752] |
| C: 多 Agent 向量 RAG | total_tokens | 30 | 59457.400 | 60810.000 | [55345.667, 63297.933] |
| C: 多 Agent 向量 RAG | retries | 30 | 1.200 | 1.000 | [0.933, 1.467] |
| C: 多 Agent 向量 RAG | recovery_success | 25 | 1.000 | 1.000 | [1.000, 1.000] |
| FULL: 多 Agent 混合检索+重排 | citation_resolvability | 30 | 1.000 | 1.000 | [1.000, 1.000] |
| FULL: 多 Agent 混合检索+重排 | evidence_coverage | 30 | 0.370 | 0.324 | [0.330, 0.417] |
| FULL: 多 Agent 混合检索+重排 | error_citation_rate | 30 | 0.000 | 0.000 | [0.000, 0.000] |
| FULL: 多 Agent 混合检索+重排 | duplicate_paragraph_ratio | 30 | 0.009 | 0.013 | [0.006, 0.012] |
| FULL: 多 Agent 混合检索+重排 | recall_at_5 | 24 | 0.535 | 0.500 | [0.413, 0.657] |
| FULL: 多 Agent 混合检索+重排 | mrr | 24 | 0.606 | 0.500 | [0.456, 0.746] |
| FULL: 多 Agent 混合检索+重排 | ndcg_at_5 | 24 | 0.469 | 0.436 | [0.357, 0.591] |
| FULL: 多 Agent 混合检索+重排 | success | 30 | 1.000 | 1.000 | [1.000, 1.000] |
| FULL: 多 Agent 混合检索+重排 | duration_ms | 30 | 640462.096 | 602482.800 | [586398.765, 704777.521] |
| FULL: 多 Agent 混合检索+重排 | total_tokens | 30 | 60873.867 | 61407.000 | [56833.800, 65081.467] |
| FULL: 多 Agent 混合检索+重排 | retries | 30 | 1.300 | 1.000 | [1.033, 1.567] |
| FULL: 多 Agent 混合检索+重排 | recovery_success | 25 | 1.000 | 1.000 | [1.000, 1.000] |

## 2. 图表

每张图都带标题、样本量与置信区间误差线。

### 检索质量（Recall@5 / MRR / nDCG@5）

![检索质量（Recall@5 / MRR / nDCG@5）](figures/retrieval.png)

指标：recall_at_5, mrr, ndcg_at_5。数据来源：`aggregate.csv`（run-set `rs-thesis-v2-official`）。

### 内容质量（证据覆盖 / 重复段落比）

![内容质量（证据覆盖 / 重复段落比）](figures/content_quality.png)

指标：evidence_coverage, duplicate_paragraph_ratio。数据来源：`aggregate.csv`（run-set `rs-thesis-v2-official`）。

### 引用可靠性（可解析率 / 错误引用率）

![引用可靠性（可解析率 / 错误引用率）](figures/citations.png)

指标：citation_resolvability, error_citation_rate。数据来源：`aggregate.csv`（run-set `rs-thesis-v2-official`）。

### 执行成本（平均耗时 / 总 token）

![执行成本（平均耗时 / 总 token）](figures/latency_tokens.png)

指标：duration_ms, total_tokens。数据来源：`aggregate.csv`（run-set `rs-thesis-v2-official`）。

### 鲁棒性（成功率 / 恢复成功率 / 重试次数）

![鲁棒性（成功率 / 恢复成功率 / 重试次数）](figures/recovery.png)

指标：success, recovery_success, retries。数据来源：`aggregate.csv`（run-set `rs-thesis-v2-official`）。

## 3. 显著性检验

配对 Wilcoxon 秩和检验，配对键为 (课题, 重复次数)；样本不足或差值全零时记为 —，不编造 p 值。

| 画像 | 指标 | 配对数 | 统计量 | p 值 |
| --- | --- | --- | --- | --- |
| B: 多 Agent 无 RAG | duplicate_paragraph_ratio | 29 | 41.000 | 0.0000 |
| B: 多 Agent 无 RAG | duration_ms | 29 | 0.000 | 0.0000 |
| B: 多 Agent 无 RAG | total_tokens | 29 | 110.000 | 0.0190 |
| B: 多 Agent 无 RAG | retries | 29 | 0.000 | 0.0000 |
| C: 多 Agent 向量 RAG | evidence_coverage | 30 | 0.000 | 0.0000 |
| C: 多 Agent 向量 RAG | duplicate_paragraph_ratio | 30 | 34.000 | 0.0001 |
| C: 多 Agent 向量 RAG | duration_ms | 30 | 0.000 | 0.0000 |
| C: 多 Agent 向量 RAG | total_tokens | 30 | 0.000 | 0.0000 |
| C: 多 Agent 向量 RAG | retries | 30 | 0.000 | 0.0000 |
| FULL: 多 Agent 混合检索+重排 | evidence_coverage | 30 | 0.000 | 0.0000 |
| FULL: 多 Agent 混合检索+重排 | duplicate_paragraph_ratio | 30 | 30.000 | 0.0001 |
| FULL: 多 Agent 混合检索+重排 | duration_ms | 30 | 0.000 | 0.0000 |
| FULL: 多 Agent 混合检索+重排 | total_tokens | 30 | 0.000 | 0.0000 |
| FULL: 多 Agent 混合检索+重排 | retries | 30 | 0.000 | 0.0000 |
| FULL: 多 Agent 混合检索+重排 | evidence_coverage | 30 | 168.000 | 0.2844 |
| FULL: 多 Agent 混合检索+重排 | duplicate_paragraph_ratio | 30 | 117.000 | 0.5229 |
| FULL: 多 Agent 混合检索+重排 | recall_at_5 | 24 | 26.500 | 0.5556 |
| FULL: 多 Agent 混合检索+重排 | mrr | 24 | 36.000 | 0.8129 |
| FULL: 多 Agent 混合检索+重排 | ndcg_at_5 | 24 | 39.500 | 0.4139 |
| FULL: 多 Agent 混合检索+重排 | duration_ms | 30 | 211.000 | 0.6702 |
| FULL: 多 Agent 混合检索+重排 | total_tokens | 30 | 225.000 | 0.8872 |
| FULL: 多 Agent 混合检索+重排 | retries | 30 | 92.000 | 0.6001 |

## 4. 缺失与失败运行

以下运行**未计入聚合**，但保留在案以便复核：

- `multi_agent_no_rag:ai-kg-qa:2` — waiting_human（未完成，未计入聚合）

> ⚠️ **统计口径提醒**：聚合表与显著性检验**只统计 completed 的运行**（本次 119/120）。若未完成的运行在某个画像里集中出现，该画像的指标存在**幸存者偏差**，解读时必须以「completed 数 / 总数」作为真实成功率，不能只看 `success` 均值。

## 5. LLM Judge（补充指标，不并入主质量分）

LLM Judge 得分仅用于**补充**观察，需在论文中标注所用模型、版本与 Prompt 版本，且不得与确定性/人工指标平均成单一主质量分。本节数据需单独运行 Judge 脚本后填入。

| 项目 | 值 |
| --- | --- |
| 模型 / 版本 | 待填写 |
| Prompt 版本 | 待填写 |
| 说明 | 仅作补充，不参与主指标计算 |

## 6. 复现方式

```bash
cd backend
python -m evaluation.cli validate
python -m evaluation.cli run --profiles all --repetitions 2
python -m evaluation.cli report --run-set <run-set-id>
```

本报告由 `evaluation/reporting.py` 从 run-set `rs-thesis-v2-official` 自动生成，bootstrap 与检验均使用固定 seed，同输入两次生成结果一致。
