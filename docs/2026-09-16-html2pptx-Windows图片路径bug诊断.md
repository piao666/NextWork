# html2pptx Windows 图片路径 bug 诊断（2026-09-16）

> 结论先行：pptx 技能的 `scripts/html2pptx.js` 在 Windows 上把图片的 `file:///` URL
> 剥成 `/C:/...` 非法路径，导致所有图片进不了 PPTX（"Unable to read media"）。
> macOS 不触发（`/Users/...` 是合法 POSIX 路径），属上游平台盲区。
> **修复状态：已落地**（同日，用户拍板后实施），三份副本同步、整机验证通过，
> 含修前老版本失败对照复现。详见文末「七、修复落地记录」。

## 一、影响面：三份副本逐字节一致，全部带病

| 副本 | 路径 | 校验 |
|---|---|---|
| openclaw1 仓库（newElectron） | `newElectron/SKILLs/pptx/scripts/html2pptx.js` | 38773 B |
| openclaw2 仓库（newElectron1） | `newElectron1/SKILLs/pptx/scripts/html2pptx.js` | 与上者 diff = IDENTICAL |
| 2.0 运行时（引擎实际加载） | `C:\Users\cy599\AppData\Roaming\NextWorkDev\SKILLs\pptx\scripts\html2pptx.js` | 与仓库版 diff = IDENTICAL |

用户判断"2.0 估计也有"→ **确认有**。且引擎实际加载的是 home 下的第三份，
修任何一份都不影响另外两份（见第五节修复落点）。

## 二、病灶定位（两处）

**主病灶 L136（`addElements`，`<img>` 元素线）：**

```js
// SKILLs/pptx/scripts/html2pptx.js:136
let imagePath = el.src.startsWith('file://') ? el.src.replace('file://', '') : el.src;
```

**同病灶 L123-125（`addBackground`，背景图线，`file://` 形态时同样中招）：**

```js
// SKILLs/pptx/scripts/html2pptx.js:123-125
let imagePath = slideData.background.path.startsWith('file://')
  ? slideData.background.path.replace('file://', '')
  : slideData.background.path;
```

## 三、根因机理

数据来源：`page.evaluate` 内取 DOM property（L583 `src: el.src`）。浏览器把 HTML 里
写的相对 src（技能文档 `html2pptx.md` 明确指导这么写，如 `<img src="gradient.png">`）
解析为**绝对 URL：`file:///C:/Users/.../gradient.png`（三个斜杠）**。

转换链路在 Windows 上断裂：

```
file:///C:/Users/cy599/AppData/.../gradient.png
  --replace('file://','')-->  /C:/Users/cy599/AppData/.../gradient.png   ← 前导斜杠残留
  --pptxgenjs fs 读取-->      Windows 将 /C:/... 解释为当前盘根下路径
                              （cwd 在 C: 盘时 = C:\C:\Users\...）→ ENOENT
  -->  "Unable to read media: /C:/Users/..."
```

macOS 对照：`file:///Users/x/...` 剥掉 `file://` 剩 `/Users/x/...`，是合法 POSIX
绝对路径，一路畅通——所以上游没暴露。

**次生病灶（背景图相对路径线）**：L509-513 从 computed style 的
`background-image: url("gradient.png")` 抠出的是**原始相对路径**（computed value
不做绝对化），走 L123 的 else 分支后交给 pptxgenjs 相对**进程 cwd** 解析。cwd ≠
HTML 所在目录时背景图静默丢失。本轮 build.js 恰好 `cd` 到了幻灯片目录才没踩响。

**隐藏雷（中文/空格路径）**：`file:///d:/Development/项目/...` 里中文是
percent-encoded（`%E9%A1%B9%E7%9B%AE`）。手工剥前缀后编码残留，fs 依旧读不到。
本轮工作区恰好全 ASCII（`C:\Users\cy599\AppData\...`）才没踩响。**这意味着"只把
三斜杠剥对"是不够的修法，必须走 `fileURLToPath`（自带 decode）。**

## 四、真机证据（2026-09-16 18:07 任务，NextWorkDev home）

取自 `openclaw-agent.sqlite` transcript_events（session `ef79d45f-...`，引擎
deepseek-v4-pro-0813）：

1. **18:11:49** agent 按技能文档规范生成 `gradient.png` + slide1-5.html（相对引用）；
2. **18:12:19** 第一次 build 报验证错（slide5 文本未包裹），修后重跑；
3. **18:12:51** 第二次 build 报
   `ERROR: Unable to read media: "/C:/Users/cy599/AppData/Ro...`
   （transcript seq 41，实锤主病灶）；
4. 引擎自行读源码定位到 L136 的 `replace('file://','')`（seq 42/44 的 thinking
   即根因分析，与本文一致）；
5. **因 SKILLs 脚本改不了，agent 选择降级自救**：seq 46 重写 slide 为**纯色无图
   方案**，18:14 build 成功；
6. 产物《本周北京天气预报.pptx》（186260 B）解包核验：**`ppt/media/` 目录为空**，
   仅文字、色块与 pptxgenjs 原生 chart（chart 走 XML 不经文件路径，不受影响）。

即：任务表面"完成"，实际**所有位图视觉元素全部丢失**。17:39 的
《北京一周天气预报.pptx》同样 media 为空，同因。

## 五、修复方案（待用户拍板时机）

核心一行：用 Node 内置 `url.fileURLToPath()` 替代手工剥前缀，并让相对路径
**相对 HTML 文件目录**（而非进程 cwd）解析。

```js
// 文件顶部补
const { fileURLToPath } = require('url');

// 新增 helper
function toFsPath(src, baseDir) {
  if (typeof src === 'string' && src.startsWith('file://')) {
    try { return fileURLToPath(src); } catch { /* 落到兜底 */ }
  }
  return path.isAbsolute(src) ? src : path.resolve(baseDir, src);
}
```

改动点（共 3 处签名/调用 + 2 处病灶）：

- `html2pptx()`（L896）：算出 `const htmlDir = path.dirname(htmlFile);`
  L967-968 调用处把 `htmlDir` 传给 `addBackground` / `addElements`
  （`addBackground` 现成的 `tmpDir` 参数从未使用，可顺手改为传 `htmlDir`）；
- L123-125：`let imagePath = toFsPath(slideData.background.path, htmlDir);`
- L136：`let imagePath = toFsPath(el.src, htmlDir);`

`fileURLToPath` 同时解决：三斜杠、盘符前导斜杠、百分号编码三个坑，三平台通吃，
无需 `process.platform` 分支。

**修复落点提醒**：要让 2.0 生效需改 home 运行时副本
（`%APPDATA%\NextWorkDev\SKILLs\pptx\scripts\html2pptx.js`）；仓库两份是源码同步
来源。SKILLs 属商店下游副本，直接改存在被打回风险，时机与方式（源码孪生/热修
锚点）由用户决定。

**修复后整机验证**（不许只单测）：

1. 在 2.0 客户端发「给我生成一个本周北京天气的ppt文件」；
2. 确认 transcript 无 `Unable to read media`；
3. 解包产物 pptx：`ppt/media/` 应包含 gradient/icon PNG；
4. 幻灯片视觉含渐变封面（对照本次降级前的设计稿）。

## 六、附：同任务「重复调用」疑云取证结论

用户在 UI 滚动历史看到两段几乎相同的「创建 build.js / slide1-5.html / 执行
weather-ppt」，怀疑重复调用。**结论：无重复调用**，三层取证：

| 层 | 数据 | 结论 |
|---|---|---|
| 引擎转录 | `transcript_events` session ef79d45f：83 事件，seq 单调单链 | 每个工具仅一次，无重复 |
| app 落库 | `cowork_messages` session eca123fb：118 条，sequence 1~118 连续 | 无重复落库、无重复 id |
| UI 渲染 | 不落盘 | 未见可取证异常 |

表象拆解：

- 「两段相同序列」= **同一句请求跑了两个独立会话**：17:34（产出
  《北京一周天气预报.pptx》）与 18:07（产出《本周北京天气预报.pptx》），滚动
  历史里两轮步骤叠看形似重复；
- 轮内多次调用均为错误恢复：wttr.in ×2（首次 PowerShell curl 别名坑，换
  web_fetch/exec 重试成功）、build ×3（验证错 → Unable to read media → 降级
  纯色后成功）、缩略图 python ×4（LibreOffice/PIL 未装的降级尝试）；
- 贴文开头「明白了，问题是…」×5 属更早的图片生成任务的多次尝试开场白。

即：**引擎与落库干净；如果面板确认渲染出同一条消息两次，才需要另查渲染层，
目前无证据指向"网关事件重复推送"**（0913 待验证事项，本案不是它的实例）。

## 七、修复落地记录（2026-09-16 同日）

按第五节方案实施，共 5 处改动（`newElectron1/SKILLs/pptx/scripts/html2pptx.js`）：

1. 顶部引入 `const { fileURLToPath } = require('url');`
2. 新增 `toFsPath(src, baseDir)` helper：`file://` 前缀走 `fileURLToPath`
   （同时解决三斜杠/盘符前导斜杠/percent-encoding 三坑），绝对路径原样，
   相对路径 `path.resolve(baseDir, src)`；
3. `addBackground` 第三参由从未使用的 `tmpDir` 改为 `htmlDir`，病灶行改调
   `toFsPath`；
4. `addElements` 增加 `htmlDir` 参数，病灶行改调 `toFsPath`；
5. `html2pptx()` 内 `const htmlDir = path.dirname(filePath);` 并传入两处调用。

**同步范围**（md5 `0aee79e375df451414c96dc6475e8f93` 三份一致）：

- `newElectron1/SKILLs/pptx/scripts/html2pptx.js`（openclaw2 仓库，git 工作区待推）
- `newElectron/SKILLs/pptx/scripts/html2pptx.js`（openclaw1 仓库）
- `%APPDATA%\NextWorkDev\SKILLs\pptx\scripts\html2pptx.js`（2.0 引擎实际加载的运行时副本，即时生效）

**整机验证**（按 0914 检讨规则：改完跑通整链 + 真实数据验整机，不许只单测）：

- 验证脚本构造真实链路：sharp 栅格化 gradient/icon/bg PNG → HTML（相对
  `<img src>`、相对 `background-image: url()`、`file:///` 绝对 src 三形态混合）
  → playwright 渲染 → html2pptx 转换 → pptxgenjs 写盘 → zipfile 解包数 media；
- 进程 cwd 故意设在工作目录之外，验证相对路径按 HTML 目录而非 cwd 解析；
- 两用例：ASCII 路径、中文目录路径——各 3 张图全部进包
  （`ppt/media/Slide-1-image-1.png` 背景图 7148B + image-1-2 3503B + image-1-3 1375B）；
- **修前对照**：`git show HEAD:...` 取老版本跑同一用例，复现
  `ERROR: Unable to read media: "/C:/Users/cy599/.../bg.png"` +
  `ENOENT: C:\C:\Users\...` 双盘符错——与真机 transcript seq 41 报错原样一致，
  证明用例真实覆盖病灶。

**遗留提醒**：SKILLs 属商店下游副本，若日后技能市场重新分发 pptx 技能，
此修复可能被打回（同 vendor 重建自愈的思路），届时以本节为锚重放修复。
