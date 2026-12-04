<#
.SYNOPSIS
    PDF → 逐页 PNG，用 Windows 自带的 WinRT PDF 渲染器。

.DESCRIPTION
    为什么不用 Edge：`msedge --screenshot` 打开 file:///...pdf 只输出一张空白页
    （Edge headless 不带 PDF 插件）。所以 PDF 转图必须走 WinRT 的
    Windows.Data.Pdf.PdfDocument。

    为什么必须用 Windows PowerShell 5.1：PowerShell 7 加载不到这些 WinRT 类型。
    调用方须显式指定：
        & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
            -NoProfile -File render_pdf.ps1 -PdfPath <abs.pdf> -OutDir <abs dir>

    这是 docx / xlsx 共用的渲染后端。之所以抽成脚本而不是让模型去抄另一份
    markdown 里的代码：跨文件抄代码是隐式依赖，源文件一改就静默失效。

.PARAMETER PdfPath
    PDF 绝对路径。

.PARAMETER OutDir
    输出目录绝对路径。不存在会自动创建。

.PARAMETER Width
    每页 PNG 的目标宽度（像素）。默认 1240（约 150 DPI @ A4）。

.PARAMETER Pages
    只渲染指定页，如 "1-3,7"。省略则全部渲染。

.EXAMPLE
    powershell -NoProfile -File render_pdf.ps1 -PdfPath "E:/out/out.pdf" -OutDir "E:/out/_preview"

.OUTPUTS
    每行一个 PNG 绝对路径，最后一行是 RENDER_SUMMARY {...} 结构化摘要。

.NOTES
    2026-12-04 从 docx/SKILL.md 的示例代码抽取为独立脚本（原为「让模型自己写」）。
    原代码段的两个坑已固化在此：PdfPage 没有 Close()；RenderToStreamAsync 返回
    非泛型 IAsyncAction，不能走泛型 Await。
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$PdfPath,

    [Parameter(Mandatory = $true)]
    [string]$OutDir,

    [int]$Width = 1240,

    [string]$Pages = ''
)

$ErrorActionPreference = 'Stop'

function Write-Fail {
    param([string]$Message, [string]$Code = 'RENDER_FAILED')
    $obj = [ordered]@{
        error    = $Message
        code     = $Code
        renderer = 'winrt-pdf'
    }
    [Console]::Error.WriteLine('RENDER_SUMMARY ' + ($obj | ConvertTo-Json -Compress))
    exit 1
}

# ---- 入参校验 ----
if (-not (Test-Path -LiteralPath $PdfPath)) {
    Write-Fail "PDF 不存在：$PdfPath" 'PDF_NOT_FOUND'
}
$PdfPath = (Resolve-Path -LiteralPath $PdfPath).Path
if ([System.IO.Path]::GetExtension($PdfPath).ToLowerInvariant() -ne '.pdf') {
    Write-Fail "只接受 .pdf，收到 '$PdfPath'" 'NOT_A_PDF'
}

if (-not (Test-Path -LiteralPath $OutDir)) {
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}
$OutDir = (Resolve-Path -LiteralPath $OutDir).Path

# ---- 解析 Pages 参数（"1-3,7" -> [1,2,3,7]，1-based）----
$wanted = $null
if ($Pages -and $Pages.Trim()) {
    $set = New-Object System.Collections.Generic.HashSet[int]
    foreach ($part in $Pages.Split(',')) {
        $p = $part.Trim()
        if (-not $p) { continue }
        if ($p -match '^(\d+)-(\d+)$') {
            $a = [int]$Matches[1]; $b = [int]$Matches[2]
            if ($a -gt $b) { $t = $a; $a = $b; $b = $t }
            for ($i = $a; $i -le $b; $i++) { [void]$set.Add($i) }
        }
        elseif ($p -match '^\d+$') {
            [void]$set.Add([int]$p)
        }
        else {
            Write-Fail "无法解析 -Pages '$p'（应形如 1-3,7）" 'BAD_PAGES'
        }
    }
    if ($set.Count -gt 0) { $wanted = $set }
}

# ---- 加载 WinRT 类型 ----
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime]

# 取 AsTask 重载：泛型（IAsyncOperation<T>）与无返回值（IAsyncAction）必须分开取，
# 混用会报「无法将 ComObject 转换为 IAsyncOperation`1」。
$m = [System.WindowsRuntimeSystemExtensions].GetMethods()
$asTaskGeneric = ($m | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
$asTaskAction = ($m | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
    })[0]

if (-not $asTaskGeneric -or -not $asTaskAction) {
    Write-Fail '找不到 AsTask 重载。确认当前是 Windows PowerShell 5.1（PowerShell 7 加载不到 WinRT 类型）' 'WRONG_HOST'
}

function Await($op, $t) {
    $task = $asTaskGeneric.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(); $task.Result
}
function AwaitAction($action) { $asTaskAction.Invoke($null, @($action)).Wait() }

# ---- 渲染 ----
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($PdfPath)) ([Windows.Storage.StorageFile])
$pdfDoc = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])

$written = New-Object System.Collections.Generic.List[string]
$skipped = 0
for ($i = 0; $i -lt $pdfDoc.PageCount; $i++) {
    $pageNo = $i + 1
    if ($wanted -and -not $wanted.Contains($pageNo)) { $skipped++; continue }

    $page = $pdfDoc.GetPage($i)          # 注意：PdfPage 没有 Close()，调了会 MethodNotFound
    $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
    $opts = [Windows.Data.Pdf.PdfPageRenderOptions]::new()
    $opts.DestinationWidth = [uint32]$Width
    # RenderToStreamAsync 返回非泛型 IAsyncAction，不能走泛型 Await
    AwaitAction ($page.RenderToStreamAsync($stream, $opts))

    $stream.Seek(0)
    $reader = [Windows.Storage.Streams.DataReader]::new($stream)
    $size = [uint32]$stream.Size
    Await ($reader.LoadAsync($size)) ([uint32]) | Out-Null
    $bytes = New-Object byte[] $size
    $reader.ReadBytes($bytes)

    $out = Join-Path $OutDir ('page-{0:D2}.png' -f $pageNo)
    [System.IO.File]::WriteAllBytes($out, $bytes)
    $reader.Dispose(); $stream.Dispose()

    $written.Add($out)
    Write-Output $out
}

if ($written.Count -eq 0) {
    Write-Fail "没有任何页被渲染（总页数 $($pdfDoc.PageCount)，Pages 过滤 '$Pages'）" 'NO_PAGE_RENDERED'
}

$summary = [ordered]@{
    renderer      = 'winrt-pdf'      # 非 COM，也不是 Edge：这是系统自带 PDF 引擎
    native        = $true            # 还原的是 PDF 本体的真实排版
    pdf           = $PdfPath
    page_count    = $pdfDoc.PageCount
    pages_written = $written.Count
    pages_skipped = $skipped
    width_px      = $Width
    out_dir       = $OutDir
}
Write-Output ('RENDER_SUMMARY ' + ($summary | ConvertTo-Json -Compress))

# WinRT 在进程退出时偶发 0xC0000005（access violation，退出码 -1073741819），
# PNG 其实已经写完了。普通 `exit 0` 压不住，必须用 Environment.Exit(0)。
[Environment]::Exit(0)