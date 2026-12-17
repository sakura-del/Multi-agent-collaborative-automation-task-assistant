# 无障碍声明

VeriPaper 致力于让更多研究者能够使用我们的文献综述工作台。我们持续改进无障碍体验，但当前**尚未完成第三方无障碍审计**，因此本声明不表示项目已完全符合任何无障碍标准。

## 我们的目标

- 以 **WCAG 2.2 AA** 作为核心工作流（落地页、登录与注册、任务创建与详情、结果阅读、设置等）设计与验收的长期目标。
- 将键盘可达性、焦点可见性、颜色对比度、对减少动态效果的支持和语义化标签纳入界面评审与测试。

## 当前已落实的措施

- 交互控件使用语义化 HTML 与 ARIA 属性；弹窗、抽屉与菜单提供键盘操作、清晰的 `focus-visible` 焦点轮廓与 ESC 关闭。
- 遵循 `prefers-reduced-motion: reduce`，在减少动态效果时关闭或弱化位移与粒子动画。
- 多个图表组件提供可访问名称（`aria-label` 等）与文本形式的数据摘要。
- 响应式布局同时支持桌面与移动视口。
- 仓库内包含无障碍相关的组件测试（如 `frontend/src/components/charts/ChartsA11y.test.ts`）与评审规则（`frontend/AGENTS.md`）。

## 支持的环境

- 桌面：最新两个主版本的 Chrome、Edge、Firefox、Safari。
- 移动：现代 iOS Safari 与 Android Chrome（响应式视口）。
- 辅助技术：目标支持常见桌面屏幕阅读器，但各组合的兼容性仍在逐步验证。

## 已知局限

- 复杂可视化（多智能体 DAG、时间轴、证据热力图、Mermaid 渲染图等）的屏幕阅读器语义与键盘操作仍需完善。
- 尚未逐页完成键盘路径与对比度的全面审计，复杂交互可能存在遗漏。
- 导出的 DOCX/PDF 文件的无障碍程度取决于模板与第三方渲染/生成组件。
- 目前没有正式的第三方 WCAG 合规审计报告。

## 反馈无障碍问题

如果你遇到键盘、屏幕阅读器、对比度、缩放或动态效果相关的问题，欢迎通过以下方式反馈：

- 使用[无障碍问题模板](https://github.com/sakura-del/Multi-agent-collaborative-automation-task-assistant/issues/new?template=accessibility_report.yml)提交 Issue；
- 或发送邮件至 [support@veripaper.me](mailto:support@veripaper.me)。

提交时请说明页面、操作步骤、所使用的浏览器/辅助技术以及期望行为。请勿在公开 Issue 中粘贴密钥、口令或敏感用户数据。
