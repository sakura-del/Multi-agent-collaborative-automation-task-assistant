# Issue #51 证据包：外围章节与中英文摘要（2026-12-04）

代码基准：`thesis-exp-v2.4`（annotated tag `33ceaa1f` → 提交 `44d2f50`）。
本目录为验收证据，不进入产品代码；正文已同步到本地 `docs/thesis/`（该目录被仓库 `.gitignore:159` 忽略）。

## 1. 交付物

| 文件 | 内容 | 字节 | SHA-256（前 16 位） |
| --- | --- | --- | --- |
| `00-abstract-zh.md` | 中文摘要 + 5 个关键词 | 1,605 | `9F75CDA2F0A8704B` |
| `00-abstract-en.md` | 英文摘要 + 5 个关键词 | 2,166 | `5773C81C5D3A6CE4` |
| `01-introduction.md` | 第 1 章 绪论（1.1–1.6） | 9,793 | `E6BC323EA28A0131` |
| `02-related-work.md` | 第 2 章 相关理论与研究工作（2.1–2.7，表 2.1） | 12,032 | `5AA1AC07859CB21C` |
| `06-discussion-and-conclusion.md` | 第 6 章 总结与展望（6.1–6.4） | 7,305 | `CDA3D787274FB445` |
| `07-references-gbt7714.md` | 参考文献初稿（GB/T 7714—2025，[1]–[32]） | 10,032 | `11514081496A78AD` |
| `report.json` | 机器校验明细（结构/摘要数字/参考表/引用审计） | 8,834 | — |
| `previews/` | 6 张渲染预览 PNG（无白边裁切） | — | — |

## 2. 校验覆盖（`report.json` → `all_passed: true`）

- **结构**：9 个文件齐全；摘要 H1 正确；1.1–1.6 / 2.1–2.7 / 6.1–6.4 编号连续；旧稿已归档到 `docs/thesis/archive/superseded-2026-12-04/`；正文无 TODO/待补/占位。
- **摘要数字与正文一致（12/12）**：15 课题、28 篇去重全文 PDF、150 对 `qrels`、120 runs、119 completed、重复率 0.081 / 0.008–0.009 / 降幅 89%、引用可解析率 1.000、检索组错误引用率 0.000、Recall@5 检验 `p = 0.556`（正文 `0.5556`）、`p < 10^{-4}`，均能在第 5 章找到同口径出处。
- **参考文献**：32 条连续 [1]–[32]；载体声明 C=13 / J=12 / PP-OL=2 / D=2 / M=2 / S=1 与文首声明一致；中文 16 篇（[17]–[32]）+ 外文 16 篇（[1]–[16]）。
- **脱敏**：无 API Key / Token / 真实邮箱 / e2e 测试账号痕迹。

## 3. 引用审计：已知缺口，移交 #52 统稿

`report.json.citation_audit` 记录（如实说明，不在本 Issue 内假装一致）：

- 正文数字引用当前只出现在第 2 章 `[1]`–`[21]`；第 1、3、4、6 章无数字引用，第 5 章的 `文献 [1]`/`文献 [2]` 是 RQ2 中描述 v1 输出句式时的举例，不是书目引用。
- 参考表已按 #51 定稿删除 5 篇重叠英文文献（CAMEL、CRAG、FAIR-RAG、ChatCite、Ali），但第 2 章仍沿用旧编号 → **11 处需按新表顺移**（旧 [3]→[2]、[14]→[9]、[20]→[15] 等），**5 处已删文献的叙述需精简**。
- 中文文献 [22]–[32] 目前未在正文实引（参考表末尾附「16 篇中文文献实引挂接与 #52 统稿同步清单」）。
- 全篇编号需在 #52 按首次出现顺序重排为连续 [1]–[32]，并满足 outline-v2 §3「零孤儿、零重复、右上角上标」的最终排版口径。

以上为阶段五已知边界，不阻断本 Issue 的三项验收（完整章、参考表初稿、摘要数字一致），但必须在 #52 关闭前完成。

## 4. 复现

```powershell
cd 'E:\Multi-agent collaborative automation task assistant'
.\.venv\Scripts\python.exe C:\Users\Lenovo\AppData\Local\Temp\finalize_issue51.py
```

产出：`C:\Users\Lenovo\AppData\Local\Temp\issue51_evidence\report.json`（`all_passed` 为 `true`）。
