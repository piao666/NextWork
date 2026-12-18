# 产物本体渲染门禁：完整操作细节

> 本文件是 [SKILL.md](../SKILL.md) 的按需参考，不要求默认先读。适用条件：在交付前执行产物本体渲染、目检、故障排查或撰写渲染结论时必读；入口「产物本体渲染门禁」已列明顺序、三级路径与红线，这里展开无头 CLI、故障跳过与声明示例。

**结构 QA 通过 ≠ 观感合格。有可用渲染路径时两者都须检查；无路径则跳过取图并如实披露，不把结构通过冒称视觉通过。**

> `pptx` 技能自带 `scripts/render_preview.ps1` 是「产物 → 逐页 PNG」的固化实现
> （三级降级 + 结构化摘要 + 安全关窗），xlsx 的渲染步骤照下面的路径手跑，
> 写法与摘要格式参考那个脚本。

`content_assert.py` / `xlsx_probe.py` / 读回自检查的是 part 是否齐、计数有没有掉、公式是不是字符串，
**查不出**下面这些 —— 它们全在渲染结果里，XML 断言一条都覆盖不到：

- **压字 / 文字截断**：行高不够、列宽不够，长文本被单元格边界切掉半行；自动换行没开却塞了长串，
  屏幕上只见半截。XML 里 `sharedStrings` 的文本是完整的，所以任何文本长度断言都会通过。
- **行高不足**：设置了固定行高而内容需要两行，第二行被裁。
- **插图变形**：图片宽高比被拉扁/拉长（`xdr:ext cx/cy` 与原图比例不符），或图片压住相邻单元格文字。
- 列宽按字符数估算导致的中文挤爆、表头折行后与数据错位、合并单元格内的文字被裁。

**有可用路径时，交付前必须做：渲染自己的工作簿 → 用 `read` 逐屏看 → 发现问题 → 修生成器 → 重渲染。**

**无可用路径才跳过并披露**：仅在首选/次选 COM 均不可用，且无可用后台无头 CLI 时（预检 `system.headless_browser.available=false`，或可用但启动/执行失败、未产出可读 PNG）跳过取图，如实写「未渲染目检」，不阻断结构校验与交付。**不得**改用交互式 `browser`/`computer-use`、可见/最小化浏览器窗口、切换桌面或为本地产物起本机 HTTP 服务；无头测试勿重试多轮探路或把跳过写成视觉通过。只要有一条获准路径可用，仍须渲染目检。

> **看图工具用 `read` 直接读 PNG 文件**；`view_image` 拒收工作区路径时换 read，
> **严禁手抄 base64 进工具参数**（会撞单轮输出上限，E1 真实事故，见 office-base
> 「渲染目检工具纪律」）。**并发场景 COM 必须 New-Object 私有实例**，禁止
> GetActiveObject 抓共享活实例（E2 五连崩根因，见 office-base「并发与 COM 实例纪律」）。

渲染路径（三级降级，按顺序探测，如实报告实际走了哪一级）：

1. **Excel COM → PDF → 图片**（首选，真正渲染 XLSX 本体）：
   ```powershell
   # 默认新建私有实例：多任务/多子代理并发时，GetActiveObject 抓到的共享实例会被
   # 并行会话同时操作，一方崩溃或关簿会殃及另一方（实测 0x800706BA 连崩）。
   # 只有在**确认当前无并发**、且用户希望复用已开实例时，才改用 GetActiveObject 附着
   # （见下方注释），且仍然只 Close() 自己的工作簿。
   $excel = New-Object -ComObject Excel.Application
   $excel.Visible = $false
   $excel.DisplayAlerts = $false
   # —— 无并发时可用这个替代上面三行 ——
   # $excel = [Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application')
   $wb = $null
   try {
       $wb = $excel.Workbooks.Open($src, 0, $true)      # ReadOnly=$true
       $null = $wb.ExportAsFixedFormat(0, $pdf)         # 0 = xlTypePDF
   } finally {
       if ($wb) { $wb.Close($false) }                   # 只关自己的工作簿
   }
   ```
   **PDF → PNG 必须用 Windows 自带的 WinRT PDF 渲染器，不要用 Edge 打开 PDF**：
   `msedge --screenshot` 打开 `file:///...pdf` 只渲染出空白页（实测）。
   **不要现场重写这段渲染代码** —— 已固化为共享脚本，docx 与 xlsx 共用同一个：

   ```powershell
   & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
       -NoProfile -ExecutionPolicy Bypass `
       -File "$env:SKILLS_ROOT/office-base/scripts/render_pdf.ps1" `
       -PdfPath "<abs>.pdf" -OutDir "<abs>/_preview" -Pages "1-3,7"
   ```

   > 两个必踩的点已固化在脚本里：必须用 **Windows PowerShell 5.1**（PowerShell 7 加载不到
   > WinRT 类型）；脚本必须带 **UTF-8 BOM**（5.1 读无 BOM 的 UTF-8 会按 ANSI 解析，
   > 中文注释会打断语法）。`-ExecutionPolicy Bypass` 也必须给，否则被执行策略拦住。
   > 脚本最后一行输出 `RENDER_SUMMARY {...}`，`native:true` / `renderer:"winrt-pdf"`。
   > 导 PDF 前如需避免列被切到第二页，可设 `$wb.PageSetup.Zoom = $false;
   > $wb.PageSetup.FitToPagesWide = 1`（只改内存副本，**不要保存**，更不要改用户的源文件分页设置）。
2. **WPS 表格 COM**（次选）：ProgID `KET.Application`，方法名同上。
3. **后台无头 CLI HTML 等价预览**（第三级，仅无头 CLI，不是交付通道的 fallback）：只有前两级无可用路径且预检返回 `system.headless_browser.available:true` 时，才用其 `path` 对应的 Chromium 系浏览器（Chrome/Chromium/Edge/Brave）把 sheet 单元格按行列还原成 HTML 表格，再从本地 `file://` HTML 无头截图。预检只探测可执行文件、不启动 GUI。
   - **只用后台无头 CLI**：禁止为本地产物调用交互式 `browser`、`computer-use` 等桌面工具或 headed Playwright/Puppeteer；禁止打开可见、最小化或会抢焦点的浏览器窗口，禁止切换桌面；**禁止为本地产物启动 `http.server` 或其他本机 HTTP 服务供截图/展示**。例如 macOS 预检 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` 后，以参数数组直接执行（Windows/Linux 也使用预检 `path`，不假定 PATH 里有 `chrome`/`edge`）：
     ```bash
     # HTML_URI 是本地 HTML 绝对路径的 file:// URI；TMP_DIR 为自建私有临时目录的绝对路径
     "$HEADLESS_BROWSER" --headless=new --no-first-run --disable-extensions \
       --user-data-dir="$TMP_DIR/profile" --window-size=1200,800 \
       --screenshot="$TMP_DIR/preview.png" "$HTML_URI"
     ```
     **不要加 `--disable-gpu`**：部分 macOS/受限环境会因它报 `GPU process isn't usable` 而截不出图。**受限沙箱**若因浏览器沙箱限制无法启动（如报 sandbox 相关错误），本次调用改用 `--headless=new --no-sandbox`（不带 `--disable-gpu`）；否则会出现预检 `available:true` 但第 3 级无法出图。`--no-sandbox` 只用于这里受控的本地 HTML 无头 CLI，不写入全局或日常浏览器配置，也不作为可见通道的替代。
     用 Python 调 `subprocess.run([headless_browser, ...], ...)` 时同样逐项传参数，避免 shell 引号歧义；`HEADLESS_BROWSER` 只能取预检 `system.headless_browser.path`。旧版 Chromium 若不识别 `--headless=new` 才可试 `--headless`，仍为无头 CLI；失败不换可见通道、不起 HTTP 服务。只清理自己创建的临时目录，不删交付物、快照或用户数据。
   - **必须在回复里显式标注「非本体渲染」**：它还原的是数据网格，不还原真实行高、字体度量、打印分页与图片锚点，结论不得等同 Excel / WPS 里的实际效果。回复例：`非本体渲染，仅供数据核对，排版仍需 Excel/WPS 打开确认`。
   - `available:false`、CLI 失败或截图未产出时按上方「无可用路径才跳过并披露」处理，不反复重试或尝试其它可见通道。

安全条款（与入口 [SKILL.md](../SKILL.md)「本客户端环境约束（nextclaw 注入）与 Office COM 红线」及 `office-base`「并发与 COM 实例纪律」一致，不得绕过）：**只 `Workbook.Close()`，
绝不调用应用的退出方法**。用户已开着 Excel 时 COM 会附着到用户正在用的那个实例，
退出应用等于关掉用户自己的窗口与未保存改动。默认 `New-Object` 新建私有实例；仅确认全机无并发且需复用已开实例时才允许用
`[Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application')` 附着，且仍只操作自己打开的那一份；并发禁止 `GetActiveObject`。

渲染会打开文件，因此**只渲染另存出来的新文件，不要回头去渲染用户的源文件**（源文件可能是
WPS 私有图片包，Excel/WPS 打开时若触发自动修复会动到原文件）。
交付回复里写清一句渲染结论，例如「已导出 3 个 sheet 并逐屏目检，修掉 A 列行高不足导致的
文字截断后重导出」；只做到第三级预览就写「非本体渲染，仅供数据核对，排版仍需 Excel / WPS 打开确认」。
三级均不可用而跳过取图时写「未渲染目检（无可用 Excel/WPS COM 或无头 CLI），版面与观感未核；结构门禁通过不等于观感合格」，不得写已目检、排版无误或视觉通过。
**没渲染就别声称检查过观感；交付说明与回复中的声明都不得超出实际检查，按完整权威表 `$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md`（交付保真检查清单，按作用域）的 H-5 如实表述；`office-base` 入口同名节仅稳定速查，不取代完整权威表。**
