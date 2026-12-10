# 文档总索引

本目录收录 VeriPaper 的公开工程文档。**内部运维手册（生产主机、账号体系、部署锚点、
安全排查记录等）不随公开仓库分发**，如需参与生产运维请向维护者申请私有档案；
`docs/ops-private/` 是被 `.gitignore` 排除的本地私有档案目录。

| 目录 | 内容 |
| --- | --- |
| [adr/](adr/) | 架构决策记录（ADR），含 CSL 双语策略等关键选型 |
| [product/](product/) | 产品路线图、竞品分析与功能蓝图 |
| [comparisons/](comparisons/) | 与同类工具的对照（如 OpenScientist） |
| [releases/](releases/) | 版本发布记录、回滚点与新增迁移 |
| [retrospective/](retrospective/) | 阶段性复盘：做错了什么、下次怎么做 |
| [evaluation-runs/](evaluation-runs/) | 评测批次卡、实验冻结点与指标采集说明 |
| [experiments/](experiments/) | 实验设计与结果材料 |
| [superpowers/](superpowers/) | 设计规格（specs）与实施计划（plans，公开部分） |
| [runbooks/](runbooks/) | 可公开的操作手册：实验复现、自托管部署、恢复、演示 |
| [design/](design/) | 视觉/交互设计资料 |
| [DEVELOPMENT.md](DEVELOPMENT.md) | 开发环境与工程规范补充 |

常用入口：

- 快速开始与功能概览：[../README.md](../README.md)
- 编码约定与门禁：[../AGENTS.md](../AGENTS.md)
- 安全与漏洞报告：[../SECURITY.md](../SECURITY.md)
- 评测复现：[runbooks/experiment-reproduction.md](runbooks/experiment-reproduction.md)
- 自托管部署：[runbooks/deployment.md](runbooks/deployment.md)
- 自托管恢复：[runbooks/recovery.md](runbooks/recovery.md)
