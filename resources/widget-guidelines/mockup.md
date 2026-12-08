# mockup.md — HTML 卡片 / 资讯 / 对比 / 表单（模块 mockup）

> 适用：资讯汇总、日报周报、方案对比卡、信息卡片列表、指标卡网格、UI 界面原型、表单。
> **须与 `_core.md` 同时加载。** 输出 HTML + CSS 片段，不写 SVG。

---

## 1. 运行环境（必须先知道）

- 片段渲染在 `sandbox="allow-scripts"` 的**隔离 iframe**（无 `allow-same-origin`）。
- **拿不到宿主页面的 DOM、cookie、localStorage，也不能继承宿主的 CSS 变量。**
- 能用的令牌**只有** `_core.md` §1 列出的那一组（宿主逐条推进 iframe 的 `:root`）。
  **不要用别的变量名**（不要写 `--lobster-primary` 之类）。
- **禁止请求外部资源**：不引 CDN 脚本 / 样式、不放网络图片、不用外部图标字体
  （图标用内联 SVG 或几何形状）。
- 状态完全自包含，不做持久化（刷新即重置是预期行为）。
- 高度上报由宿主自动完成，不要自己写 `postMessage`。

---

## 2. 基本约定

- 外层容器**透明背景**，由宿主提供页面底色。
- 宽度自适应，**不写死 px 宽度**（除非模拟固定尺寸设备）。
- 间距用 4 的倍数：4 / 8 / 12 / 16 / 20 / 24。
- 垂直节奏用 rem（1rem / 1.5rem / 2rem），组件内部用 px（8 / 12 / 16）。

---

## 3. 布局模式

| 模式 | 规则 |
|---|---|
| **卡片网格** | `display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:12px` |
| **列表** | `display:flex; flex-direction:column; gap:8px` |
| **对比** | `grid-template-columns:repeat(N,1fr); gap:12px`（N = 2–4） |
| **指标行** | `display:flex; gap:12px; flex-wrap:wrap` |
| **编辑型**（解释性内容） | 无卡片包裹，内容自然流动 |
| **卡片型**（有界对象） | 单个凸起卡片包裹整体 |

- 网格一律用 `minmax(0, 1fr)` 防止溢出；窄容器下多列要能自然堆叠（用 auto-fit，不写死 px 宽）。
- **表格不进 mockup** —— 用正文的 Markdown 表格。

---

## 4. 组件规格

| 组件 | 高度 | 圆角 | 说明 |
|---|---|---|---|
| 输入框 | 36px | `var(--viz-radius-sm)` | 内边距 10px 12px，0.5px 描边 |
| 按钮 | 36px | `var(--viz-radius-sm)` | 主按钮填充 500 档，次按钮透明 + 0.5px 描边 |
| 卡片 | 自适应 | `var(--viz-radius-md)` | 内边距 16px，0.5px 边框 |
| 标签 / 徽章 | 22px | 999px | 字号 12，内边距 4px 8px |

### 4.1 卡片

```
background: var(--viz-bg-primary);
border: 0.5px solid var(--viz-border-default);
border-radius: var(--viz-radius-md);
padding: 16px;
```

- 标题 `15px / 500 / var(--viz-text-primary)`
- 正文 `13px / 400 / var(--viz-text-primary)`，`line-height: 1.6`
- 标注 `12px / 400 / var(--viz-text-secondary)`

### 4.2 指标卡片

```
background: var(--viz-bg-secondary);  /* 无边框 */
border-radius: var(--viz-radius-md);
padding: 16px;
```

- 数值 `24px / 500 / var(--viz-text-primary)`，标签 `13px / var(--viz-text-secondary)`
- 按 2–4 列网格排列，`gap: 12px`

### 4.3 信息卡片（资讯 / 日报）

- 每条一张卡片；标题 `15px / 500`。
- 来源与时间 `12px var(--viz-text-secondary)`，写在标题下方。
- 摘要 `13px / 400`，**最多两行**：
  `display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden`。
- 可按分类加左侧色条 `border-left: 3px solid var(--viz-blue-500)`
  （不同分类换 `--viz-teal-500` / `--viz-amber-500` / `var(--viz-info)`）。

### 4.4 对比卡片

- 2–4 列等宽；每列顶部写选项名（`15px / 500`），下面逐行
  「维度名 `12px var(--viz-text-secondary)` + 值 `13px var(--viz-text-primary)`」。
- **推荐项只把底色加深一档**：
  `background: var(--viz-blue-50)`，标题用 `var(--viz-blue-700)`。
  **不加角标、不加粗描边、不加第二处强调**（与 `_core.md` §0.1 ③ 一致）。

### 4.5 表单原型

- 字段**纵向排列**，字段间距 16px。
- 标签 `13px / 500`，在输入框上方。
- 输入框 36px 高、0.5px 描边、`var(--viz-radius-sm)` 圆角、`padding: 0 12px`、13px。
- 主按钮 36px 高、`var(--viz-blue-500)` 底 + 白字、`var(--viz-radius-sm)` 圆角。

---

## 5. 状态

需要体现的典型状态：默认 / 悬停 / 聚焦 / 禁用 / 错误。

- 聚焦态：边框用 `var(--viz-info)`，2px 或加 3px 柔和外环。
- 错误态：边框与提示文字用 `var(--viz-danger)`。
- 禁用态：整体降透明度至 0.5，**不改变色相**。

---

## 6. 颜色与排版

- **不硬编码色值**，只用 `_core.md` §1 的令牌。
- 主操作 = `var(--viz-blue-500)`；危险操作 = `var(--viz-danger)`。
- 背景层级：页面 `var(--viz-bg-tertiary)`，卡片 `var(--viz-bg-primary)`，次级区域 `var(--viz-bg-secondary)`。
- 文字层级：正文 `var(--viz-text-primary)`，说明 `var(--viz-text-secondary)`，占位符 `var(--viz-text-tertiary)`。
- **只用 400 和 500 两档字重**，不使用全大写与 Title Case。
- 不用渐变、阴影、模糊、发光（功能聚焦环除外）。

---

## 7. 三种设计模式

**模式 1 — 交互解释器**：HTML 实现交互控件，无卡片包裹，留白即容器。

**模式 2 — 选项对比**：网格 `repeat(auto-fit, minmax(160px, 1fr))`；
推荐卡底色加深一档；徽章 `background: var(--viz-blue-50); color: var(--viz-blue-700); font-size: 12px`。

**模式 3 — 数据记录**：单个凸起卡片包裹；
头像 / 首字母圆圈 44px、`background: var(--viz-blue-100)`、`font-weight: 500`。

---

## 8. 呈现方式

| 类型 | 方式 |
|---|---|
| 有界 mockup（手机屏幕、聊天线程、模态框） | 放在背景表面上 |
| 全宽 mockup（仪表盘、设置页） | 不需要额外包裹 |

---

## 9. 无障碍

- 以视觉隐藏的 `<h2 class="sr-only">` 开头，一句话说明这个组件是什么。
- 表单控件要有可读标签（`<label>` 或 `aria-label`）。
- 用语义标签（`<button>` / `<input>` / `<details>`），**不要用 `div` 冒充按钮**。

---

## 10. 流式友好

优先**内联 `style`**，避免依赖 `<style>` 块尚未解析完成时的样式缺失；
`<script>` 放**最后**（仅 interactive 模块需要）。
