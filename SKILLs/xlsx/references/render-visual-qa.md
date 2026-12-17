# 产物本体渲染门禁：完整操作细节

> 本文件是 [SKILL.md](../SKILL.md) 的按需参考，不要求默认先读。适用条件：在交付前执行产物本体渲染、目检、故障排查或撰写渲染结论时必读；入口「产物本体渲染门禁」已列明强制顺序、三级路径与安全红线。入口已保留全部硬规则与默认路径；这里只展开操作细节、示例或历史记录。

**结构 QA 通过 ≠ 观感合格。两者都要过；只过前者不算交付。**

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

**交付前必须做：渲染自己的工作簿 → 用看图工具逐屏看 → 发现问题 → 修生成器 → 重渲染。**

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
3. **Edge headless 渲染 HTML 等价预览**（第三级，非本体预览；不是交付通道的 fallback）：把 sheet 单元格按行列还原成 HTML 表格再截图。
   **这一级必须在回复里显式标注「非本体渲染」** —— 它还原的是数据网格，不还原真实行高、
   字体度量、打印分页与图片锚点，观感结论不得等同于 Excel / WPS 里的实际效果。

安全条款（与入口 [SKILL.md](../SKILL.md)「本客户端环境约束（nextclaw 注入）与 Office COM 红线」及 `office-base`「并发与 COM 实例纪律」一致，不得绕过）：**只 `Workbook.Close()`，
绝不调用应用的退出方法**。用户已开着 Excel 时 COM 会附着到用户正在用的那个实例，
退出应用等于关掉用户自己的窗口与未保存改动。先用
`[Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application')` 探测，
已存在实例时只操作自己打开的那一份。

渲染会打开文件，因此**只渲染另存出来的新文件，不要回头去渲染用户的源文件**（源文件可能是
WPS 私有图片包，Excel/WPS 打开时若触发自动修复会动到原文件）。
交付回复里写清一句渲染结论，例如「已导出 3 个 sheet 并逐屏目检，修掉 A 列行高不足导致的
文字截断后重导出」；只做到第三级预览就写「非本体渲染，仅供数据核对，排版仍需 Excel / WPS 打开确认」。
**没渲染就别声称检查过观感；交付说明与回复中的声明都不得超出实际检查，按完整权威表 `$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md`（交付保真检查清单，按作用域）的 H-5 如实表述；`office-base` 入口同名节仅稳定速查，不取代完整权威表。**
