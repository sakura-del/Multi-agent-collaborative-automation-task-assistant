# 可审计溯源报告（Provenance Bundle）

- schema_version：`1.0`
- content_sha256：`e8b451f7d5a16d8eb457e82cfe282fc80c5bf5ae7d028a1d511b01cec66e40b2`
- exported_at：2026-12-07T04:06:00.561049+00:00

> ⚠️ 该任务处于待人工裁定状态，或核验段不完整：本溯源包标记为 **partial**，
> 部分内容可能缺失，不构成完整审计结论。

## 1. 任务与模型复现快照

- 任务 ID：`380459ac-ece3-4271-a09a-2d0621cadd15`
- 主题：[E2E-Seed] 多智能体文献综述长篇测试任务
- 状态：completed
- 工作流预设：—
- 模型快照：`{}`
- 耗时：110000 ms
- Token 消耗：12400

## 2. PRISMA 检索日志与纳排统计

| 检索时间 | 检索式 | 来源 | 命中 | 去重后 |
| --- | --- | --- | --- | --- |
| 2026-12-07T04:00:51.712676+00:00 | multi-agent literature review AND retrieval augmented generation | arxiv, openalex | 120 | 80 |

| 筛选阶段 | 记录数 |
| --- | --- |
| fulltext | 1 |
| included | 1 |
| title_abstract | 78 |
| **合计** | **80** |

## 3. 外部书目四态核验摘要

该任务未包含外部书目核验结果（可能为旧版任务、未启用核验或离线语料）。

## 4. 论断级证据溯源表

该任务未包含论断级核验明细（旧版任务或未启用论断核验）。

---

> 本溯源包由 VeriPaper 自动生成；同一任务重复导出的 `content_sha256` 应逐字节一致。
