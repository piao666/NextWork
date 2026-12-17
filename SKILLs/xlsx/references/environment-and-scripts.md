# 环境预检、依赖边界与脚本/示例可用性

> 本文件是 [SKILL.md](../SKILL.md) 的按需参考，不默认先读。适用条件：需要解读 preflight JSON 字段、核查缺失依赖的替代路径、查上游脚本用法或抄 SheetJS 从零新建示例时读；正式动手前仍须按入口预检纪律只跑一次完整预检（命令见下），本文件只展开字段判读、替代路径、脚本与示例细节。

## 预检字段判读与已知固有限制

**入口同款必做预检（F-09）**：改任何代码前只跑一次，**以其 JSON 输出为准，不要自行多轮探路**；一次探测解释器/模块/Node/系统工具：

```bash
python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json
```

判读方式：

| 字段 | 用途 |
|---|---|
| `python_modules[<解释器>][<模块>].available` | 该解释器上这个包能不能 import |
| `recommended_python_for` | 哪个解释器带这个模块（**直接给出路径，用那个解释器调用**） |
| `node.modules` | `xlsx`(SheetJS) / pptxgenjs / jszip / sharp / react 的实测（按技能 node_modules 显式 paths 解析，等同脚本内绝对路径 require；`bare:true` 只表示裸 require 碰巧成功，受 shim 注入或当前目录 node_modules 等解析影响，仅作诊断，不决定 `available`） |
| `system` | `soffice` / `msedge` / `headless_browser` / `pdftoppm` / 三套 Office COM 注册表 |

- **任一解释器可用即算可用**，用 `recommended_python_for` 给的那条路径调用；
  只有全部解释器都缺，才走替代路径。
- **不要裸 `python`**（PATH 上可能是别的解释器）。**系统 python 缺包不代表随包 python 缺包。**
- **不要现场 `pip install` / `npm install`** —— 客户机常离线。
- `available:false` 时按替代路径走（见入口「公式重算：这条路是死的」与「读回自检（校验替代）」）。
- `system.headless_browser` 跨平台探测后台 Chromium 系 CLI（Chrome/Chromium/Edge/Brave），返回 `available`/`name`/`path`/`error`，只查可执行文件、不启动进程。仅当其为 `true` 才可用 `path` 走 XLSX 第三级无头 CLI「非本体渲染」；不可用或执行失败则跳过取图并如实披露，不得改用交互式 `browser`、可见窗口或本机 HTTP 服务。它不是 Excel/WPS 本体渲染；边界与命令见 [`render-visual-qa.md`](render-visual-qa.md)。

**已知的固有限制**（这些不随环境变，可以写死）：

- **`soffice` / LibreOffice 在客户机上不存在，且装不上** —— 所以 `recalc.py` 这条重算路径
  恒不可用，公式缓存值只能靠 Excel / WPS 打开时生成。见入口「公式重算：这条路是死的」。
- **`markitdown` 未预装**，需要时用 openpyxl 自己读。
- **`pandas` 不在随包依赖清单里**，用前必须按预检结果判断，缺时改走 openpyxl 逐行读写。

## 上游脚本与文档的可用性

- **校验** —— 用 `$SKILLS_ROOT/office-base/validate.py`（xlsx 分支做 XML 良构检查，
  并**明示未做 XSD 校验**）+ `content_assert.py`。上游 `scripts/office/validate.py` 保留但不推荐。

  多 sheet 工作簿跑标题断言时，`--expect-title` 传**首 sheet（总览）的标题片段**：
  `"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.xlsx --expect-title "销售分析报表"`
- **`scripts/recalc.py` 本机恒不可用** —— 它依赖 `soffice`，而客户机上没有 LibreOffice 且装不上。
  **这不影响写公式**：派生列照样写公式，只是缓存值要等 Excel / WPS 打开才生成。
  见入口「公式重算：这条路是死的」。
- **上游 openpyxl 示例可以照用** —— 只需用预检给出的那个解释器路径调用，不要裸 `python`。
- **上游 pandas 示例要先探测** —— `pandas` 不在随包依赖清单里，缺时改走 openpyxl 逐行读写。
- **SheetJS 只用于「从零新建纯数据工作簿」** —— 社区版无样式能力；编辑已有文件时按
  「[不动原始数据](../SKILL.md#不动原始数据-范围外-sheet-字节级不动)」判据选路径。

## SheetJS 从零新建纯数据工作簿示例

> 仅适用于从零新建纯数据工作簿；编辑已有文件禁止用 XLSX.writeFile() 全量重写。分流判据见入口。

```js
const XLSX = require('xlsx');

const ws = XLSX.utils.aoa_to_sheet([
  ['排名', '城市', '售票量'],
  [1, '北京', 1234567],
  [2, '广州', 1100000],
]);
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, '热门城市');
XLSX.writeFile(wb, 'report.xlsx');

// 读回：XLSX.readFile('report.xlsx').Sheets['热门城市']['B2'].v
```

存成 `.js` 用 `node your-script.js` 跑。SheetJS 对中文表名和单元格文本无需额外配置。
