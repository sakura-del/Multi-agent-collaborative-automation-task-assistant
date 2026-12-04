# Issue #50 证据包：第 3–5 章正文（论文硕士论文）

- 生成时间：2026-12-04
- 代码基准：`thesis-exp-v2.4`（commit `44d2f50`）
- 数据基准：run-set `rs-thesis-v2-official`（120-run，2026-12-03）
- 校验脚本输出：`report.json`（`checks.all_passed = true`）

## 文件

| 文件 | 说明 | 字符数 | SHA-256（前 12 位） |
| --- | --- | ---: | --- |
| `03-system-design-and-implementation.md` | 第 3 章 系统总体架构与工程底座实现（6 节） | 8,546 | `afe01572115f` |
| `04-literature-workflow-and-key-technologies.md` | 第 4 章 多智能体文献综述工作流与可信核验关键技术（6 节） | 9,549 | `99cd641452bf` |
| `05-experiment-design-and-results.md` | 第 5 章 实验设计与结果分析（7 节、5 表） | 15,087 | `43e617499fd8` |
| `previews/*.png` | 三章正文渲染预览（含图 3-1/3-2、4-1/4-2 嵌入与表格） | — | — |

## 校验覆盖

1. 结构：每章 1 个一级标题、3.1–3.6 / 4.1–4.6 / 5.1–5.7 小节齐全；无 TODO/TBD/待补/待填写。
2. 资产：图题「源文件」路径 4 份（3-1/3-2/4-1/4-2）三件套齐全；算法 4-1～4-4 引用文件齐全；第 5 章图 5-1～5-5 映射到 `figures/` 下 5 张 PNG。
3. 数字可追溯（对照 `docs/evaluation-runs/rs-thesis-v2-official/`）：
   - 120 runs / 119 completed / 1 waiting_human / 0 failed；
   - Σ total_tokens = **5,186,168**（`summary.csv` 120 行求和）；
   - Σ duration = **16.09 h**（57,919,023 ms）；
   - Recall@5 C=0.582、D=0.535；D vs C 的 p 值 0.5556/0.8129/0.4139；
   - B vs A / C vs A / D vs A 重复率 p 值 3.63e-5 / 7.25e-5 / 8.17e-5，耗时与 token p 值 3.73e-9 / 0.0190。
4. 脱敏：无密钥、无 e2e-seed 痕迹、无测试账号邮箱。

复核命令（本地）：

```bash
python docs/thesis/academic_assets/scripts/verify_assets.py   # #49 素材门禁
# 第 3–5 章结构化校验脚本见本次 Issue 评论附带的 checks 说明
```
