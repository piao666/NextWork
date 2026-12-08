# interactive.md — 可操作组件 / 步进器 / 看板（模块 interactive）

> 适用：可点击、可切换、带本地状态的 HTML 组件（步进器、切换器、迷你计算器、看板）。
> **须与 `_core.md` 同时加载。** 输出 HTML + CSS + 少量自包含 JS。

---

## 1. 运行环境（重要）

- 组件运行在**沙箱 iframe**（`sandbox="allow-scripts"`）中，**无 `allow-same-origin`**。
- 组件**不能**访问宿主 DOM、cookie、localStorage、sessionStorage。
- **不能加载任何外部资源**：不引 CDN 脚本 / 样式、不放网络图片、不用图标字体。
- **高度上报由宿主自动完成**：不要自己写高度上报逻辑，也不要尝试与宿主通信。
- 令牌：`_core.md` §1 的 `--viz-*` 已注入到 iframe 的 `:root`，直接用即可。

---

## 2. 核心原则

| 规则 | 说明 |
|---|---|
| 交互控件用 HTML | 滑块、按钮、实时状态显示、图表 |
| 解释文字放响应正文 | 不要嵌入 HTML 中 |
| 过滤 / 排序 / 切换 / 计算用 JS | 不需要模型思考的操作不用回传 |
| 状态完全自包含 | 不依赖外部变量，不做持久化 |

---

## 3. 状态管理

- 状态**完全自包含**，刷新即重置是预期行为。
- 用最小机制实现：`<details>` / `<input type=checkbox>` + CSS，或少量原生 JS。
- 组件卸载后不得残留定时器；如用 `setInterval`，须可停止（不要留忙循环）。

---

## 4. 流式友好

- **优先内联 `style`**，避免依赖 `<style>` 块尚未解析完成时的样式缺失。
- `<script>` 放**最后**，确保 DOM 已就绪。
- 初始化逻辑用 `DOMContentLoaded` 或直接置于末尾。

---

## 5. 步进器（循环 / 周期流程用）

**循环流程不画环形 SVG**，改用步进器：点击切换阶段，始终只显示一个阶段。

```
位置指示器：○ ○ ●  圆点 8px；当前步 background: var(--viz-blue-500)，其余
           background: transparent + 0.5px solid var(--viz-border-strong)
当前阶段卡片：显示；其余阶段：display:none
按钮：36px 高、var(--viz-radius-sm) 圆角；主按钮 background: var(--viz-blue-500)
     + #fff 字；次按钮透明底 + 0.5px solid var(--viz-border-strong)
「上一步」「下一步」在内容下方；最后一步的「下一步」回到第一步
```

- **所有阶段内容必须在 HTML 里全量写出**，JS 只切换 `display`，不动态生成。
  流式传输时用户能先看到全部文本，脚本执行后再收拢成步进器。
- 用 `<button type="button">`，不要用 `div` 冒充按钮。

---

## 6. 选项卡 / 切换器

- 选项卡按钮一排，选中项：`border-bottom: 2px solid var(--viz-blue-500)` + 文字 `var(--viz-text-primary)`；
  未选中：透明底 + `var(--viz-text-secondary)`。
- 内容区用 `hidden` 属性或 `display:none` 切换，**不要用透明度隐藏**（会留下占位）。
- 选项卡数量 ≤ 5，再多改用下拉或分组。
- 切换用事件委托，不要在每行内联 `onclick` 字符串。

---

## 7. 看板 / 仪表盘

看板的产物形态按项目规则是**单文件 HTML 文件**（不走 conversation 内联卡片），
但**版式与组件规格取自本文与 `mockup.md`**，不要另立一套。

```
顶部：一行指标卡（grid，2–4 列），每张 = 数值 24px/500 + 标签 13px/--viz-text-secondary
中部：分区卡片（每个区块一张卡，含标题 + 明细），grid 自适应
      区块 > 3 个或有多个维度时加选项卡 / 筛选按钮切换
底部：数据来源与更新时间（12px，--viz-text-secondary）
```

- **不要写死 680px 宽**，用 `max-width` + 自适应。
- **不要用 SVG 版式**画看板（不要画成架构图 / 流程图）。
- 需要实时数据时先取数，把真实数据写进页面，并保留来源链接。
- 做成本地文件时，样式、脚本、数据**全部内联**，不依赖外部 CDN。

---

## 8. 交互反馈

- 所有可交互元素必须有 **hover** 与 **focus-visible** 反馈。
- 键盘可达：使用语义标签（`<button>` / `<input>` / `<details>`）。
- 过渡动画限 `transform` / `opacity`，时长 < 200ms，
  并包在 `@media (prefers-reduced-motion: no-preference)` 中。

---

## 9. 无障碍

- 以视觉隐藏的 `<h2 class="sr-only">` 开头，一句话说明组件用途。
- 交互控件需有可读标签（`aria-label` 或可见 `<label>`）。
- 状态变化用 `aria-live` 播报（如适用）。
- 步进器容器加 `role="group"`，当前步加 `aria-current="step"`。

---

## 10. 输出前核对

1. 没有任何外部资源引用（无 `src="http`，无 `href="http`）；
2. 所有阶段 / 选项卡内容都完整写在 HTML 里，不是运行时生成的；
3. `<script>` 在最后，且包裹在 `DOMContentLoaded` 或直接置于末尾；
4. 没有残留定时器；
5. 每个可交互元素都是语义标签且有标签文字；
6. 颜色只用 `_core.md` §1 的令牌。
