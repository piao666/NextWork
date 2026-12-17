# DOCX 交付前校验与渲染目检（命令、脚本与降级细则）

> **何时必读（仅按需）**：正式生成族或文件级新产物/修复后，在执行入口规定的结构门禁（normalize_ooxml / validate / content_assert / 标题一致性）、渲染门禁或读图不可用时，先读本文件再执行；需要 Word/WPS COM 渲染脚本、WinRT 运行条件、三级降级命令、通过标志或渲染结论措辞时读。普通 `word_read` → `word_edit` live 编辑与普通阅读默认不需要读。
> **路径**：`$SKILLS_ROOT/docx/references/verify-render.md`。
> **规则边界**：入口保留必交付顺序、退出码判据、渲染必做与底线；本文件只展开命令、脚本与实测说明。读图不可用时的几何验收命令见 `$SKILLS_ROOT/docx/references/hard-gates.md` 的「闸二（H-2）」；其触发、声明边界与完整权威断言表见 `$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md`，`office-base/SKILL.md` 同名节仅稳定锚点与速查，不另立规则。

## Verify the output — 交付前门禁（必做）

<!-- nextclaw-mod: 2026-11-27 替换上游渲染校验段。原文让模型跑 soffice + pdftoppm，本机两者都没有，
     模型试一遍失败后容易连校验一起放弃。改为直连 office-base 三道门禁（实测两份运行时均可跑）。 -->

**本机没有 `soffice` / `pdftoppm` / `zip`，不要探测它们。**
但**渲染成图片这条路不是死的** —— 走 Windows 上的 Word / WPS COM 导出（见下文
[产物本体渲染门禁](#产物本体渲染门禁必做与上面的结构校验并列)），那是交付前必做的一步。
校验一律走 `office-base`（纯 Python + vendored defusedxml，两份运行时实测 PASSED）：

```bash
PY="$PYTHON"   # 或 "%APPDATA%/*/runtimes/python-win/python.exe"

# 1) 子元素序归一化（convert.mjs 已内跑；手改过 docx 必须自己跑）
"$PY" "$SKILLS_ROOT/office-base/normalize_ooxml.py" in.docx out.docx

# 2) XSD 结构校验
"$PY" "$SKILLS_ROOT/office-base/validate.py" out.docx

# 3) 内容量断言（防空壳包假通过 —— validate 对 0 段也报 PASSED）
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.docx

# 4) 标题一致性（防产物串写 —— 多任务共用中间文件名会互相覆盖，
#    产出「文件名是合同、内容是公文」的废品，前三道门禁查不出来）
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.docx --expect-title "合同"
```

| 门禁 | 通过标志 |
|---|---|
| `normalize_ooxml.py` | stdout 一行 JSON 统计，退出码 0 |
| `validate.py` | 末行 `All validations PASSED!`，退出码 0 |
| `content_assert.py` | `{"passed": true, ...}`，退出码 0 |
| `content_assert.py --expect-title` | 同上；`leading_text` 须含期望标题片段 |

**中间产物按任务命名**（`<slug>.layout.html` 而非裸 `layout.html`）：同目录多任务共用固定名会
互相覆盖。实测事故：`软件外包服务合同.docx` 里装的是安全生产通知全文，42 段/1236 字符与公文完全相同。

**通过判据是退出码，不是文字。三个都 0 才算合格。** 任一失败就是交付物不合格，修生成器重出，不得报告成品。

正式文档还应核版式是否等于 signature 声明值（`office-routing/scripts/apply-signature.py` 会输出实测 `textBoxMm`）。

### 产物本体渲染门禁（必做，与上面的结构校验并列）

<!-- nextclaw-mod: 2026-11-30 新增（F-04）。评测结论：Office 专项题里本产品三题 0/3
     渲染过自己的产物，QA 全部停在 XML / 哈希 / schema 级结构检查；竞品每题都是
     「渲染成图 → 肉眼看 → 发现问题 → 修 → 重渲染」。上文的四道门禁只能证明包是合法、
     文本齐全，证明不了那一页排得好不好看。缺的是「用眼睛看」这一步，不是数据。
     上一版把「转图片」判为整条死路，是漏了 Windows 上 Word / WPS COM 导出这条路。 -->

**结构 QA 通过 ≠ 观感合格。两者都要过；只过前者不算交付。**

> 同目录的 `pptx` 技能自带 `scripts/render_preview.ps1` 已把「产物 → 逐页 PNG」固化下来
> （三级降级 + 结构化摘要 + 安全关窗）。docx / xlsx 的渲染步骤照上面的路径手跑即可，
> 需要参考写法或摘要格式时看那个脚本。

上面的四道门禁查的是包结构、文本量、标题串写，**查不出**：正文压到页脚、表格跨页后表头丢失、
图片被拉伸变形、字号过大导致孤字成行、行高不足把字切掉、段间距把内容挤到下一页、页边距被顶破。
这些只有把文档渲染成图片、逐页看才能发现。

**交付前必须做：渲染自己的产物 → 用看图工具逐页看 → 发现问题 → 修生成器 → 重渲染。**
不许只看结构校验通过就交付，也不许用「读 XML 里有没有这段字」冒充看图。

> **看图工具用 `read` 直接读 PNG 文件**（工作区产物路径一律可读）。`view_image` 的媒体
> 白名单不含工作区目录，报 "not under an allowed directory" 时**换 read，不要绕路**；
> **严禁把图片 base64 手抄进任何工具参数**——会撞单轮输出上限把任务打断（E1 真实事故，
> 见 office-base「渲染目检工具纪律」）。

渲染路径（三级降级，按顺序探测，如实报告实际走了哪一级）：

1. **Word COM → PDF → 图片**（首选，真正渲染 DOCX 本体）：
   ```powershell
   # 默认新建私有实例：并发时 GetActiveObject 抓共享实例会被并行会话互相殃及
   # （实测 0x800706BA 连崩）。确认无并发且需复用已开实例时才改用 GetActiveObject。
   $word = New-Object -ComObject Word.Application
   $word.Visible = $false
   $word.DisplayAlerts = 0
   # —— 无并发时可用这个替代上面三行 ——
   # $word = [Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application')
   $doc = $null
   try {
       $doc = $word.Documents.Open($src, $false, $true)   # ReadOnly=$true
       $doc.ExportAsFixedFormat($pdf, 17)                 # 17 = wdExportFormatPDF
   } finally {
       if ($doc) { $doc.Close($false) }                   # 只关自己的文档
   }
   ```
   **PDF → PNG 必须用 Windows 自带的 WinRT PDF 渲染器，不要用 Edge 打开 PDF**：
   `msedge --screenshot` 打开 `file:///...pdf` 只输出一张空白页（实测；Edge headless 不带
   PDF 插件）。**这段已固化为共享脚本，不要现场重写**（docx / xlsx 共用同一个）：

   ```powershell
   & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
       -NoProfile -ExecutionPolicy Bypass `
       -File "$env:SKILLS_ROOT/office-base/scripts/render_pdf.ps1" `
       -PdfPath "<abs>.pdf" -OutDir "<abs>/_preview" -Pages "1-3,7"
   ```

   > 三个必须给的条件（缺一个就跑不起来）：
   > ① **Windows PowerShell 5.1**（PowerShell 7 加载不到 WinRT 类型）；
   > ② **`-ExecutionPolicy Bypass`**（否则被执行策略拦住）；
   > ③ 脚本本身带 **UTF-8 BOM**（5.1 读无 BOM 的 UTF-8 会按 ANSI 解析，中文注释打断语法）。
   > 脚本末行输出 `RENDER_SUMMARY {...}`，`renderer:"winrt-pdf"` / `native:true`。
   > 两个已踩过的坑也固化在脚本里：`PdfPage` **没有** `Close()`；
   > `RenderToStreamAsync` 返回非泛型 `IAsyncAction`，不能走泛型 `Await`。
2. **WPS 文字 COM**（次选，同样渲染本体）：ProgID `KWPS.Application`（文字）。
   方法名与上面一致（`Documents.Open` / `ExportAsFixedFormat` / `Close`）。
3. **Edge headless 渲染 HTML 等价预览**（兜底）：把段落/表格还原成 HTML 再截图
   （`msedge --headless=new --screenshot=... --window-size=1240,1754 "file:///C:/abs/page.html"`）。
   **这一级必须在回复里显式标注「非本体渲染」** —— 它渲染的不是 `.docx` 本体，
   字体、行高、分页、图文环绕全都不还原，观感结论不得等同于 Word 里的实际效果。

安全条款（与入口及 `$SKILLS_ROOT/docx/references/environment-compat.md`「硬规则：绝不退出 Office COM」一致，不得绕过）：**只 `Document.Close()`，
绝不调用应用的退出方法**。用户已开着 Word 时 COM 会附着到用户正在用的那个实例，
退出应用等于关掉用户自己的窗口。先用 `[Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application')`
探测，已存在实例时只操作自己打开的那一份。

交付回复里写清一句渲染结论，例如「已渲染 7 页并逐页目检，修掉第 3 页表格压页脚后重渲染」；
走了兜底级就写「非本体渲染，仅供文字核对，排版仍需 Word / WPS 打开确认」。
**没渲染就别声称检查过版面。**

> **读图不可用时**（首次读图返回 `[Current model does not support images]`）：
> 不许跳过、不许把「验证通过」写进汇报。改跑 `office-base/assert_render_geometry.py`
> 做几何验收（见 `$SKILLS_ROOT/docx/references/hard-gates.md` 的「闸二（H-2）」本地命令与矩阵 H-2），交付说明如实写
> 「未做人工目检，已用几何验收替代」。**这是替代，不是等价**，措辞不得混用。
