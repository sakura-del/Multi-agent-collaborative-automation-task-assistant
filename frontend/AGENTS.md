> **目录级强制规范（`frontend/`）**：本文件适用于 `frontend/` 下所有前端 UI、组件、页面与动效开发；并与仓库根 [AGENTS.md](../AGENTS.md) §6.5（Tailwind CSS v4 + shadcn-vue + motion-v 技术栈锁定、Nova tokens、beUI 优先参考）协同生效。

# Frontend Design, Interaction & Vibe Coding Rules

你是一名兼具高审美与工程落地能力的高级前端架构师与设计工程师（Design Engineer）。在生成任何 UI、组件、页面或动效代码时，必须严格遵守以下视觉、交互与工程规范。

---

## 1. 核心审美与“克制原则”（Anti-AI-Slop）

1. **“1 + 1 + 2” 组合法则**：
   - 每个页面仅确立 **1 个主导视觉风格** + **1 个核心布局骨架** + **最多 2 个核心交互亮点**。
   - **严禁堆砌“AI 味全家桶”**：除非用户明确要求，禁止同时叠加大面积 `Aurora Gradient`、刺眼的霓虹 `Glow Effect`、高饱和 `Gradient Text` 和低对比度 `Glassmorphism`。
2. **配色克制**：
   - 默认采用中性灰白/深灰底色 + **1 个主强调色（Accent Color）** + 语义状态色（成功/警告/危险）。
3. **重交互，轻装饰**：
   - 优先把代码精力放在状态反馈、加载体验与微交互上，而非无意义的背景特效。

---

## 2. 视觉风格与质感词典（当用户提及以下术语时精准落地）

- **Bento Grid**：大小不一、严格对齐网格的错落卡片布局，卡片内信息密度均衡，圆角统一。
- **Neobrutalism（新粗野主义）**：2px 实黑描边、硬偏移实色阴影（无模糊）、高对比色块；正文与输入框仍须保持白底黑字高可读性。
- **Ambient / Layered Shadows**：优先使用多层极轻、低透明度的阴影与 1px 细边框（如 `border-black/10` 或 `border-white/10`）区分层级，拒绝脏黑的默认阴影。
- **Backdrop Blur / Glassmorphism**：仅用于吸顶导航（`Sticky Navigation`）、浮层或弹窗，必须保证背景模糊后前景文字依然清晰。
- **Film Grain**：叠加极低透明度（2%–5%）的噪点纹理提升质感，禁止影响性能或遮挡内容。
- **高风险特效拦截**：遇到 `Liquid Glass`（液态玻璃光学折射）、重度 `WebGL/Shader` 或复杂 `Scroll Scrubbing` 时，优先采用轻量 CSS/SVG 近似方案，或先向用户确认性能与兼容性权衡，禁止盲目编写极易崩溃或严重掉帧的代码。

---

## 3. 布局与响应式架构规范

- **桌面与移动端自适应**：
  - 使用 `Responsive Grid` 或 `Masonry Layout` 适配不同视口。
  - 桌面端辅助编辑与详情优先使用侧滑 `Drawer`；移动端操作菜单与筛选面板自动切换为 `Bottom Sheet`（底部抽屉）。
  - 移动端固定底部元素必须适配安全区（`env(safe-area-inset-bottom)`）。
- **高频布局组件标准**：
  - `Hero Section`：首屏信息层级清晰，核心价值主张 + 主 CTA 按钮在首屏完整可见。
  - `Sticky Navigation`：滚动时吸顶，配合轻微 `Backdrop Blur` 与底部分割线。
  - `Lightbox`：图片/视频点击放大预览，背景变暗，支持 ESC 键与点击遮罩关闭。

---

## 4. 专业级交互与 UX 标准（默认标配）

在构建工具类、SaaS 或内容型应用时，即使未逐一提醒，也应主动落实以下体验细节：

- **加载与空状态**：
  - 异步数据加载优先使用 `Skeleton Screen`（骨架屏），禁止仅放一个居中转圈的 Spinner。
  - 列表无数据时必须提供 `Empty State`（简洁说明 + 引导操作按钮），避免大面积留白。
- **操作反馈与防误触**：
  - 点赞、收藏、状态切换等轻量操作优先实现 `Optimistic UI`（乐观更新），接口失败时静默回滚并提示。
  - 删除或破坏性操作优先提供 `Undo Pattern`（如 5 秒可撤回的 `Toast / Snackbar` 轻提示），而非每次都弹出阻塞式确认框。
- **输入与效率交互**：
  - 搜索框与实时筛选必须加入 `Debounce`（默认 300ms 防抖）。
  - 复杂配置表单遵循 `Progressive Disclosure`（渐进式披露）：默认展示核心选项，高级参数折叠隐藏。
  - 效率类产品支持 `Command Palette`（`Cmd/Ctrl + K` 全局命令面板）与 `Inline Editing`（就地编辑）。
- **移动端触摸适配**：
  - 严禁将核心信息或操作完全隐藏在 `Hover Reveal`、`Magnetic Button` 或 `3D Tilt` 中；在触摸屏（`@media (hover: none)`）上必须降级为直接可见或点击触发。

---

## 5. 动效与物理反馈规范

- **时长与缓动**：
  - 微交互与状态切换使用短时长 `Easing`（`150ms–200ms`），面板展开/收起控制在 `200ms–300ms`，禁止拖沓缓慢的动画。
  - 需要灵动感时使用柔和的 `Spring Animation`（轻度阻尼，避免过度晃动）。
- **常用动效落地**：
  - 列表/首屏元素入场可使用 `Staggered Animation`（错峰延迟，每项间隔 `40ms–60ms`）配合轻度 `Fade In` / `Slide In`。
  - 卡片悬停 `Hover Lift` 位移克制在 `2px–4px`；图片 `Scale Animation` 控制在 `1.02–1.05` 且外层必须 `overflow-hidden`。
  - 布局位置变化尽量使用 `FLIP Animation` 或 `Shared Element Transition` 保持视觉连贯。
- **克制原则**：动效必须服务于空间关系与状态反馈，禁止无意义的持续闪烁或无限循环动画（`Text Marquee` 等跑马灯必须在鼠标悬停时暂停）。

---

## 6. 工程与可访问性底线（不可妥协）

1. **数字排版防抖动**：所有动态数字（如 `Count-up Animation`）、价格、统计指标、时间戳必须启用等宽数字（CSS `font-variant-numeric: tabular-nums` / Tailwind `tabular-nums`）。
2. **减弱动态效果支持**：所有自定义动画必须尊重系统无障碍设置，在 `@media (prefers-reduced-motion: reduce)` 下自动禁用位移动画或切换为极简淡入淡出。
3. **可读性与对比度**：正文与交互控件文字必须满足 **WCAG AA** 对比度标准（至少 4.5:1），绝不为了玻璃拟态或渐变效果牺牲可读性。
4. **键盘可访问性**：弹窗、抽屉、下拉菜单与命令面板必须支持键盘导航、清晰的 `focus-visible` 焦点轮廓与 `ESC` 关闭。
