<#
.SYNOPSIS
    把 PPTX 产物渲染成逐页 PNG，供「产物本体渲染门禁」用眼睛核对版面。

.DESCRIPTION
    固定技能自带的渲染入口，避免每次现写长脚本（现写脚本是本客户端单轮耗时的主要来源之一）。

    三级降级，按顺序探测，并用 RENDER_SUMMARY 如实报告实际走了哪一级：
      1. powerpoint-com  —— 首选，真正渲染 PPTX 本体。
      2. wps-com         —— 次选，真正渲染 PPTX 本体（ProgID: KWPP.Application）。
      3. edge-html       —— 兜底，**非本体渲染**：只还原文字内容与顺序，
                            不还原版面/字体/图片/位置，观感结论不得等同于 PPTX 本体。

.PARAMETER Path
    产物文件绝对路径（.pptx / .pptm）。

.PARAMETER OutDir
    输出目录。省略时用产物同级的 `_preview` 子目录。

.PARAMETER Pages
    可选页码范围，如 `1-3,5,7`。省略即全部页。

.PARAMETER Width
    导出宽度（像素）。0 = 按幻灯片尺寸自动算（不低于 1280）。

.PARAMETER Height
    导出高度（像素）。0 = 按幻灯片尺寸自动算。

.PARAMETER PrivateInstance
    并发安全开关（2026-12-02 E2 事故后新增）：跳过 GetActiveObject 附着，
    直接 New-Object 新建私有 COM 实例。多子代理/多任务并行渲染时必须带此开关——
    共享活实例被并行会话同时操作会互相殃及（0x800706BA RPC 服务器不可用）。
    仍然绝不 Quit()，只 Close() 自己的文稿。

.EXAMPLE
    powershell -NoProfile -File render_preview.ps1 "E:/out/deck.pptx" "E:/out/_preview"

.EXAMPLE
    powershell -NoProfile -File render_preview.ps1 "E:/out/deck.pptx" "E:/out/_preview" -Pages "1-3,7"

.NOTES
    安全条款（硬性，勿改）：本脚本绝不退出 Office 应用进程。
    Windows 上 PowerPoint / WPS 是单实例 COM 服务器，用户已打开应用时 COM 会附着到
    用户正在用的那个实例；调用应用的退出方法会关掉用户自己的窗口，正在编辑的
    文稿与未保存改动全部丢失（2026-11-18 真实事故）。
    本脚本只做两件事：探测/附着已有实例 -> 打开自己的那份文稿 -> 只 Close() 自己的文稿。
    应用进程保持原样，用户会话不受影响。
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Path,

    [Parameter(Position = 1)]
    [string]$OutDir,

    [string]$Pages = '',

    [int]$Width = 0,

    [int]$Height = 0,

    [switch]$PrivateInstance
)

$ErrorActionPreference = 'Stop'

$script:Renderer = $null
$script:Native = $false
$script:Notes = New-Object System.Collections.Generic.List[string]

function Write-Fail {
    param([string]$Message)
    [Console]::Error.WriteLine("[ERROR] $Message")
    exit 1
}

function Write-Warn2 {
    param([string]$Message)
    [Console]::Error.WriteLine("[WARN] $Message")
}

# ---------------------------------------------------------------------------
# 参数归一
# ---------------------------------------------------------------------------

$resolved = Resolve-Path -LiteralPath $Path -ErrorAction SilentlyContinue
if (-not $resolved) { Write-Fail "找不到产物文件：$Path" }

$srcPath = $resolved.ProviderPath
if (-not (Test-Path -LiteralPath $srcPath -PathType Leaf)) { Write-Fail "产物路径不是文件：$srcPath" }

$ext = [System.IO.Path]::GetExtension($srcPath).ToLowerInvariant()
if ($ext -eq '.ppt') {
    Write-Fail "不支持 legacy .ppt：请先用 PowerPoint / WPS 另存为 .pptx 再渲染（本机无 LibreOffice，不能自动转换）。"
}
if ($ext -ne '.pptx' -and $ext -ne '.pptm') {
    Write-Fail "只支持 .pptx / .pptm，收到扩展名 '$ext'（文件：$srcPath）"
}

if ([string]::IsNullOrWhiteSpace($OutDir)) {
    $OutDir = Join-Path ([System.IO.Path]::GetDirectoryName($srcPath)) '_preview'
}
if (-not [System.IO.Path]::IsPathRooted($OutDir)) {
    $OutDir = Join-Path (Get-Location).Path $OutDir
}
if (-not (Test-Path -LiteralPath $OutDir)) {
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}
$OutDir = (Resolve-Path -LiteralPath $OutDir).ProviderPath

function Convert-PageSpec {
    param([string]$Spec, [int]$Total)

    if ([int]$Total -le 0) { throw '文档里没有任何一页，无法渲染。' }
    if ([string]::IsNullOrWhiteSpace($Spec)) { return @(1..$Total) }

    $set = New-Object 'System.Collections.Generic.SortedSet[int]'
    foreach ($chunk in ($Spec -split '[,;\s]+')) {
        if ([string]::IsNullOrWhiteSpace($chunk)) { continue }
        if ($chunk -match '^(\d+)\s*-\s*(\d+)$') {
            $a = [int]$Matches[1]; $b = [int]$Matches[2]
            if ($a -gt $b) { $t = $a; $a = $b; $b = $t }
            for ($i = $a; $i -le $b; $i++) {
                if ($i -ge 1 -and $i -le $Total) { [void]$set.Add($i) }
            }
        }
        elseif ($chunk -match '^\d+$') {
            $v = [int]$chunk
            if ($v -ge 1 -and $v -le $Total) { [void]$set.Add($v) }
        }
        else {
            throw "页码参数无法解析：'$chunk'（示例：1-3,5,7）"
        }
    }
    if ($set.Count -eq 0) {
        throw "页码参数 '$Spec' 在 1..$Total 范围内没有任何有效页。"
    }
    return @($set)
}

function Get-SlidePixelSize {
    param([double]$SlideWidthPt, [double]$SlideHeightPt)

    if ($SlideWidthPt -le 0 -or $SlideHeightPt -le 0) {
        $SlideWidthPt = 960.0
        $SlideHeightPt = 540.0
    }
    $aspect = $SlideHeightPt / $SlideWidthPt

    # 显式给了尺寸就按给的来；只给一边时按幻灯片比例补齐另一边。
    if ($Width -gt 0 -and $Height -gt 0) { return @($Width, $Height) }
    if ($Width -gt 0) { return @($Width, [int][Math]::Round([double]$Width * $aspect)) }
    if ($Height -gt 0) { return @([int][Math]::Round([double]$Height / $aspect), $Height) }

    # 96 dpi：pt * 96 / 72
    $w = [int][Math]::Round($SlideWidthPt * 96.0 / 72.0)
    $h = [int][Math]::Round($SlideHeightPt * 96.0 / 72.0)
    if ($w -lt 1280) {
        $ratio = 1280.0 / [double]$w
        $w = 1280
        $h = [int][Math]::Round([double]$h * $ratio)
    }
    return @($w, $h)
}

# ---------------------------------------------------------------------------
# 第 1 / 2 级：Office COM（PowerPoint 优先，WPS 次选）
# ---------------------------------------------------------------------------

function Invoke-ComRenderer {
    param(
        [string]$ProgId,
        [string]$RendererName
    )

    $app = $null
    $attached = $false

    # 先探测用户是否已经开着应用：已存在就只附着，绝不影响用户会话。
    # -PrivateInstance（并发场景）跳过附着，避免多会话共用同一实例互相殃及。
    if (-not $PrivateInstance) {
        try {
            $app = [Runtime.InteropServices.Marshal]::GetActiveObject($ProgId)
            $attached = $true
        }
        catch {
            $app = $null
            $attached = $false
        }
    }

    if (-not $app) {
        $app = New-Object -ComObject $ProgId
    }

    $pres = $null
    $files = New-Object System.Collections.Generic.List[string]
    $pageList = $null

    try {
        # ReadOnly=$true  Untitled=$false  WithWindow=$false
        # 只以只读、无窗口方式打开「自己的」这一份，不碰用户的其他文稿。
        $pres = $app.Presentations.Open($srcPath, $true, $false, $false)

        $total = [int]$pres.Slides.Count
        if ($total -le 0) { throw "文稿打开成功但页数为 0：$srcPath" }
        $pageList = Convert-PageSpec -Spec $Pages -Total $total

        $sizePtW = 0.0
        $sizePtH = 0.0
        try {
            $sizePtW = [double]$pres.PageSetup.SlideWidth
            $sizePtH = [double]$pres.PageSetup.SlideHeight
        }
        catch {
            $sizePtW = 0.0
            $sizePtH = 0.0
        }
        $px = Get-SlidePixelSize -SlideWidthPt $sizePtW -SlideHeightPt $sizePtH
        $pxW = $px[0]
        $pxH = $px[1]

        foreach ($i in $pageList) {
            $outFile = Join-Path $OutDir ('slide-{0:D2}.png' -f $i)
            if (Test-Path -LiteralPath $outFile) { Remove-Item -LiteralPath $outFile -Force -ErrorAction SilentlyContinue }

            $slide = $null
            try {
                $slide = $pres.Slides.Item($i)
                $slide.Export($outFile, 'PNG', $pxW, $pxH)
            }
            finally {
                if ($slide) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($slide) }
            }

            if (-not (Test-Path -LiteralPath $outFile)) {
                throw "第 $i 页导出后没有生成文件：$outFile"
            }
            $len = (Get-Item -LiteralPath $outFile).Length
            if ($len -le 0) {
                throw "第 $i 页导出结果为空文件（0 字节）：$outFile"
            }
            $files.Add($outFile)
        }

        $script:Renderer = $RendererName
        $script:Native = $true
        if ($attached) {
            [void]$script:Notes.Add("附着到用户已运行的 $ProgId 实例，只关闭了本次打开的文稿。")
        }
        else {
            [void]$script:Notes.Add("新建了 $ProgId 实例，只关闭了本次打开的文稿，应用进程保持运行。")
        }

        return [pscustomobject]@{
            Files     = $files
            PageList  = $pageList
            Total     = $total
            PixelSize = "${pxW}x${pxH}"
        }
    }
    finally {
        # 只关自己打开的那一份文稿；绝不退出应用进程。
        if ($pres) {
            try { $pres.Close() } catch { }
            try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($pres) } catch { }
        }
    }
}

# ---------------------------------------------------------------------------
# 第 3 级：Edge headless（非本体渲染）
# ---------------------------------------------------------------------------

function Get-EdgePath {
    $candidates = New-Object System.Collections.Generic.List[string]
    if ($env:ProgramFiles) {
        $candidates.Add((Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'))
    }
    $pf86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
    if ($pf86) {
        $candidates.Add((Join-Path $pf86 'Microsoft\Edge\Application\msedge.exe'))
    }
    if ($env:LOCALAPPDATA) {
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\Application\msedge.exe'))
    }
    foreach ($c in $candidates) {
        if (Test-Path -LiteralPath $c) { return $c }
    }
    foreach ($name in @('msedge.exe', 'msedge')) {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue
        if ($cmd) { return $cmd.Source }
    }
    return $null
}

function Convert-HtmlEscape {
    param([string]$Text)
    if ($null -eq $Text) { return '' }
    return $Text.Replace('&', '&amp;').Replace('<', '&lt;').Replace('>', '&gt;').Replace('"', '&quot;')
}

function Get-SlideTextList {
    param([string]$PptxPath)

    Add-Type -AssemblyName 'System.IO.Compression' -ErrorAction SilentlyContinue | Out-Null
    Add-Type -AssemblyName 'System.IO.Compression.FileSystem' -ErrorAction SilentlyContinue | Out-Null

    $zip = [System.IO.Compression.ZipFile]::OpenRead($PptxPath)
    try {
        $ridToTarget = @{}
        $relsEntry = $zip.GetEntry('ppt/_rels/presentation.xml.rels')
        if ($relsEntry) {
            $reader = New-Object System.IO.StreamReader($relsEntry.Open(), [System.Text.Encoding]::UTF8)
            try { $relsXml = $reader.ReadToEnd() } finally { $reader.Dispose() }
            foreach ($m in [regex]::Matches($relsXml, '<Relationship\b[^>]*>')) {
                $tag = $m.Value
                $idM = [regex]::Match($tag, 'Id\s*=\s*"([^"]+)"')
                $tgM = [regex]::Match($tag, 'Target\s*=\s*"([^"]+)"')
                if ($idM.Success -and $tgM.Success) {
                    $ridToTarget[$idM.Groups[1].Value] = $tgM.Groups[1].Value
                }
            }
        }

        $ordered = New-Object System.Collections.Generic.List[string]
        $presEntry = $zip.GetEntry('ppt/presentation.xml')
        if ($presEntry) {
            $reader = New-Object System.IO.StreamReader($presEntry.Open(), [System.Text.Encoding]::UTF8)
            try { $presXml = $reader.ReadToEnd() } finally { $reader.Dispose() }
            foreach ($m in [regex]::Matches($presXml, '<p:sldId\b[^>]*>')) {
                $rid = [regex]::Match($m.Value, 'r:id\s*=\s*"([^"]+)"')
                if (-not $rid.Success) { continue }
                $rid2 = $rid.Groups[1].Value
                if (-not $ridToTarget.ContainsKey($rid2)) { continue }
                $target = $ridToTarget[$rid2]
                if ($target.StartsWith('/')) {
                    $entryName = $target.TrimStart('/')
                }
                else {
                    $entryName = 'ppt/' + $target
                }
                $entryName = $entryName -replace '/\./', '/'
                if ($zip.GetEntry($entryName)) { $ordered.Add($entryName) }
            }
        }

        if ($ordered.Count -eq 0) {
            # 兜底：按 slideN.xml 的序号排（极少数包缺 rels 时用）
            $pairs = @()
            foreach ($e in $zip.Entries) {
                $mm = [regex]::Match($e.FullName, '^ppt/slides/slide(\d+)\.xml$')
                if ($mm.Success) {
                    $pairs += [pscustomobject]@{ N = [int]$mm.Groups[1].Value; Name = $e.FullName }
                }
            }
            foreach ($p in ($pairs | Sort-Object N)) { $ordered.Add($p.Name) }
        }

        $result = New-Object System.Collections.Generic.List[object]
        foreach ($entryName in $ordered) {
            $e = $zip.GetEntry($entryName)
            if (-not $e) { continue }
            $reader = New-Object System.IO.StreamReader($e.Open(), [System.Text.Encoding]::UTF8)
            try { $xml = $reader.ReadToEnd() } finally { $reader.Dispose() }

            $lines = New-Object System.Collections.Generic.List[string]
            foreach ($m in [regex]::Matches($xml, '<a:t>(.*?)</a:t>', 'Singleline')) {
                $t = [System.Net.WebUtility]::HtmlDecode($m.Groups[1].Value).Trim()
                if ($t) { $lines.Add($t) }
            }
            $result.Add([pscustomobject]@{ Entry = $entryName; Lines = @($lines) })
        }
        return $result
    }
    finally {
        $zip.Dispose()
    }
}

function Invoke-EdgeRenderer {
    $edge = Get-EdgePath
    if (-not $edge) {
        throw '找不到 msedge.exe（已探测 Program Files / Program Files (x86) / LOCALAPPDATA / PATH）。'
    }

    $slides = Get-SlideTextList -PptxPath $srcPath
    if ($slides.Count -eq 0) {
        throw '解包后没有找到任何 ppt/slides/slideN.xml，无法生成等价预览。'
    }

    $pageList = Convert-PageSpec -Spec $Pages -Total $slides.Count
    $px = Get-SlidePixelSize -SlideWidthPt 960.0 -SlideHeightPt 540.0
    $pxW = $px[0]
    $pxH = $px[1]

    $htmlDir = Join-Path $OutDir '_html'
    if (-not (Test-Path -LiteralPath $htmlDir)) {
        New-Item -ItemType Directory -Path $htmlDir -Force | Out-Null
    }
    $profileDir = Join-Path $env:TEMP ('nc-render-' + [Guid]::NewGuid().ToString('N'))

    $files = New-Object System.Collections.Generic.List[string]

    try {
        foreach ($i in $pageList) {
            $slide = $slides[$i - 1]
            $htmlPath = Join-Path $htmlDir ('slide-{0:D2}.html' -f $i)

            $body = New-Object System.Text.StringBuilder
            [void]$body.Append('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>slide ')
            [void]$body.Append($i)
            [void]$body.Append('</title><style>')
            [void]$body.Append('*{box-sizing:border-box}')
            [void]$body.Append('body{margin:0;padding:22px;background:#eef0f3;font-family:"Microsoft YaHei","Segoe UI",sans-serif;color:#1f2329}')
            [void]$body.Append('.badge{display:inline-block;margin-bottom:10px;padding:4px 10px;border-radius:4px;background:#fff3cd;border:1px solid #ffe08a;color:#8a6d3b;font-size:13px}')
            [void]$body.Append('.page{background:#fff;border:1px solid #dcdfe6;border-radius:6px;padding:26px 30px}')
            [void]$body.Append('.num{font-size:12px;color:#8f959e;letter-spacing:.08em;margin-bottom:14px}')
            [void]$body.Append('p{margin:0 0 9px;line-height:1.6;font-size:17px;white-space:pre-wrap;word-break:break-word}')
            [void]$body.Append('.empty{color:#c0c4cc;font-size:15px}')
            [void]$body.Append('</style></head><body><div class="badge">非本体渲染 · Edge HTML 等价预览（仅文字，不含版面）</div>')
            [void]$body.Append('<div class="page"><div class="num">SLIDE ')
            [void]$body.Append($i)
            [void]$body.Append(' / ')
            [void]$body.Append($slides.Count)
            [void]$body.Append('</div>')
            if ($slide.Lines.Count -eq 0) {
                [void]$body.Append('<p class="empty">（本页没有可提取的文字，可能是纯图形页）</p>')
            }
            else {
                foreach ($line in $slide.Lines) {
                    [void]$body.Append('<p>')
                    [void]$body.Append((Convert-HtmlEscape $line))
                    [void]$body.Append('</p>')
                }
            }
            [void]$body.Append('</div></body></html>')

            [System.IO.File]::WriteAllText($htmlPath, $body.ToString(), (New-Object System.Text.UTF8Encoding($true)))

            $outFile = Join-Path $OutDir ('slide-{0:D2}.png' -f $i)
            if (Test-Path -LiteralPath $outFile) { Remove-Item -LiteralPath $outFile -Force -ErrorAction SilentlyContinue }

            $url = ([System.Uri]$htmlPath).AbsoluteUri
            $common = @(
                '--disable-gpu',
                '--hide-scrollbars',
                '--no-first-run',
                '--no-default-browser-check',
                '--disable-extensions',
                "--user-data-dir=$profileDir",
                "--window-size=$pxW,$pxH",
                '--virtual-time-budget=3000',
                "--screenshot=$outFile",
                $url
            )

            $ok = $false
            foreach ($mode in @('--headless=new', '--headless')) {
                $argv = @($mode) + $common
                # Start-Process -ArgumentList 只是把数组用空格拼起来，路径含空格就会断，
                # 所以这里自己加引号（内层双引号转义成 \"）。
                $argLine = ($argv | ForEach-Object {
                        if ($_ -match '\s') { '"' + $_.Replace('"', '\"') + '"' } else { $_ }
                    }) -join ' '
                # 必须用 Start-Process 隔离输出流：Edge 每次都会往 stderr 写噪声
                # （如 "QQBrowser user data path not found"），若用 `& ... 2>&1`，
                # 脚本顶部的 $ErrorActionPreference='Stop' 会把它当成终止性错误，
                # 进程在 PNG 落盘前就被打断 —— 实测过的坑，不要改回调用运算符。
                try {
                    $null = Start-Process -FilePath $edge -ArgumentList $argLine `
                        -NoNewWindow -Wait -PassThru `
                        -RedirectStandardOutput (Join-Path $htmlDir "edge-$i.out.txt") `
                        -RedirectStandardError (Join-Path $htmlDir "edge-$i.err.txt")
                }
                catch {
                    # 忽略：个别 Edge 版本非零退出但截图已完成，下面按文件判定
                }
                if ((Test-Path -LiteralPath $outFile) -and ((Get-Item -LiteralPath $outFile).Length -gt 0)) {
                    $ok = $true
                    break
                }
            }

            if (-not $ok) {
                throw "Edge headless 未能为第 $i 页生成截图：$outFile（HTML 已保留在 $htmlPath）"
            }
            $files.Add($outFile)
        }

        $script:Renderer = 'edge-html'
        $script:Native = $false
        [void]$script:Notes.Add("Edge HTML 等价预览只还原文字内容与顺序，不还原版面、字体、图片、颜色与位置。")

        return [pscustomobject]@{
            Files     = $files
            PageList  = $pageList
            Total     = $slides.Count
            PixelSize = "${pxW}x${pxH}"
        }
    }
    finally {
        if (Test-Path -LiteralPath $profileDir) {
            Remove-Item -LiteralPath $profileDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

# ---------------------------------------------------------------------------
# 主流程：按顺序降级
# ---------------------------------------------------------------------------

$attemptErrors = New-Object System.Collections.Generic.List[string]
$result = $null

$tiers = @(
    @{ Name = 'powerpoint-com'; ProgId = 'PowerPoint.Application'; Run = $null },
    @{ Name = 'wps-com'; ProgId = 'KWPP.Application'; Run = $null }
)

foreach ($tier in $tiers) {
    $progId = $tier.ProgId
    $tierName = $tier.Name
    try {
        $result = Invoke-ComRenderer -ProgId $progId -RendererName $tierName
        break
    }
    catch {
        $msg = $_.Exception.Message
        if ($msg -and $msg.Length -gt 400) { $msg = $msg.Substring(0, 400) + '…' }
        $attemptErrors.Add("${tierName}: $msg")
        Write-Warn2 "第 $tierName 级失败，继续降级：$msg"
        $result = $null
    }
}

if (-not $result) {
    try {
        $result = Invoke-EdgeRenderer
    }
    catch {
        $msg = $_.Exception.Message
        $attemptErrors.Add("edge-html: $msg")
        Write-Warn2 "第 edge-html 级失败：$msg"
        $result = $null
    }
}

if (-not $result) {
    [Console]::Error.WriteLine('[ERROR] 三级渲染全部失败，未产出任何图片。')
    foreach ($e in $attemptErrors) {
        [Console]::Error.WriteLine("  - $e")
    }
    [Console]::Error.WriteLine('  排查建议：确认 PowerPoint 或 WPS 已安装、msedge.exe 存在；确认产物是有效的 .pptx。')
    exit 1
}

# ---------------------------------------------------------------------------
# 输出：逐行绝对路径 + 一行结构化摘要
# ---------------------------------------------------------------------------

if (-not $script:Native) {
    Write-Warn2 '本次为非本体渲染（Edge HTML 等价预览）：观感结论不得等同于 PPTX 本体，排版仍需 PowerPoint / WPS 打开复核。'
}

foreach ($f in $result.Files) {
    Write-Output $f
}

$summary = [ordered]@{
    file       = $srcPath
    renderer   = $script:Renderer
    native     = $script:Native
    pages      = $result.Files.Count
    pageNumbers = @($result.PageList)
    totalPages = $result.Total
    pixelSize  = $result.PixelSize
    outputDir  = $OutDir
    files      = @($result.Files)
    notes      = @($script:Notes)
}
Write-Output ('RENDER_SUMMARY ' + ($summary | ConvertTo-Json -Compress -Depth 6))

Write-Output '[HINT] 用看图工具逐张打开上面的绝对路径核对版面：文字溢出/截断、元素重叠、压字、页脚相撞、边距过窄、对齐不一。发现问题必须修生成器后重渲染，不得只过结构校验就交付。'

exit 0
