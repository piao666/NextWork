# HOST-TOKENS.md — 宿主令牌映射（部署者查看，不注入模型）

`--viz-*` 是模型侧**唯一**的生成期命名空间；渲染端负责把它落到宿主真实的值上。

两点必须先说明，否则整张图会发黑或停在旧配色：

1. **渲染面是隔离的**。widget 片段渲染在 `sandbox="allow-scripts"` 的 iframe（opaque origin），
   **拿不到**宿主页面的 CSS 变量。所以令牌值必须由宿主**逐条推进** iframe 的 `:root`。
2. **主题来源只有两个文档化入口**：`CanvasWidgetCard` 发给 iframe 的
   `openclaw:widget-theme` 消息（`tokens` + `mode`），以及应用主题服务的
   `lobster-default-theme-changed` 事件。不读 `body[data-ds-dark-theme]`、
   不读 `body.backgroundColor` —— 这些是实现细节，升级即失效。

---

## 1. 两套令牌的分工

| 类别 | 谁定义 | 是否随主题变化 |
|---|---|---|
| 语义令牌（`--viz-bg-*` / `--viz-text-*` / `--viz-border-*` / `--viz-info` 等） | 引擎 themeBridge 推送的宿主令牌 + 基线别名 | ✅ 自动 |
| 色阶（`--viz-{hue}-{level}`） | 客户端基线 `VIZ_PALETTE`，浅 / 深两套 | ✅ 按 `data-viz-theme` 镜像翻转 |

**色阶为什么不做成「绝对色卡」**：dsh 的原始设计是绝对色卡 + 要求模型写深浅两份分支。
本项目改为由 CSS 变量翻转（`[data-viz-theme="dark"]` 覆盖同一个变量名），
模型只写一份即可 —— 少一类「浅色下发黑」的失败，也省 token。

---

## 2. NextWork 映射表

| `--viz-*` | 宿主令牌 | 备注 |
|---|---|---|
| `--viz-bg-primary` | `--card` | 卡片主体 |
| `--viz-bg-secondary` | `--surface` | 卡片头 / 次级区域 |
| `--viz-bg-tertiary` | `--elevated` | 更深一层 |
| `--viz-text-primary` | `--text-strong` | 主文字 |
| `--viz-text-secondary` | `--muted` | 弱化文字 |
| `--viz-text-tertiary` | `--muted` | 提示文字 |
| `--viz-border-subtle` | `--border` | 分隔线 |
| `--viz-border-default` | `--border-strong` | 常规描边 |
| `--viz-border-strong` | `--border-strong` | 强调描边 |
| `--viz-info` | `--info` | 语义蓝 |
| `--viz-success` | `--ok` | 语义绿 |
| `--viz-warning` | `--warn` | 语义琥珀 |
| `--viz-danger` | `--danger` | 语义红 |
| `--viz-radius-sm/md/lg` | `--radius` | 圆角 |
| `--viz-font-sans` | `--font-body` | 正文字族 |
| `--viz-font-serif` | `--font-body` | 衬线字族（宿主无独立衬线字族，回落正文字族） |
| `--viz-font-mono` | `--font-mono` | 等宽字族 |
| `--viz-accent` | `--accent` | 强调色文字 |
| `--viz-accent-fill` | `--accent-fill` | 强调色填充 |

色阶 `--viz-{hue}-{level}` **不走宿主**，纯内置（8 色系 × 6 级，见 `canvasWidgetBaseline.ts` 的 `VIZ_PALETTE`）。

---

## 3. 加一个新宿主时的检查清单

1. 确认宿主能通过 `openclaw:widget-theme` 消息推送令牌；不能就退回 `prefers-color-scheme`，
   此时只支持浅 / 深两档、不跟应用内主题。
2. 在宿主页面控制台核对令牌确实存在：
   ```js
   getComputedStyle(document.documentElement).getPropertyValue('--card')
   ```
3. 对不上的**留空**（走基线内置兜底），不要瞎猜名字 —— 猜错得到透明或黑色。
4. 改完跑 `npm test`，`canvasWidgetBaseline.test.ts` 会验证别名块与色阶翻转。

---

## 4. 规范文件与代码的同步关系

`resources/widget-guidelines/*.md` 里出现的令牌名，必须都能在上面 §2 找到映射。
新增令牌时两处同改：

1. `src/renderer/components/cowork/canvasWidgetBaseline.ts` 的 `VIZ_SEMANTIC_ALIASES` 或 `VIZ_PALETTE`
2. 本文件 §2 表格

只改一处会导致模型写出未定义的变量，元素变透明。
