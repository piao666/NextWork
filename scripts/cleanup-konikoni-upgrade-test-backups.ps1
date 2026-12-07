<#
.SYNOPSIS
  清理 Konikoni 升级测试在 C 盘（%APPDATA%）和 D 盘累积的备份 / 暂存目录，释放磁盘空间。

.DESCRIPTION
  只删除白名单内的目录；NextWorkTest / NextWork 等正式数据永不删除。
  删除由 Node.js 的 fs.rmSync 完成：遇到 Junction / SymbolicLink 只删除链接本身，
  绝不进入链接目标，并支持超长路径与只读文件。

.EXAMPLE
  # 预览会删除什么（不实际删除）
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\cleanup-konikoni-upgrade-test-backups.ps1 -WhatIf

.EXAMPLE
  # 实际清理
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\cleanup-konikoni-upgrade-test-backups.ps1

.EXAMPLE
  # 连测试版自身的配置目录一起清掉（会丢失测试版登录状态）
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\cleanup-konikoni-upgrade-test-backups.ps1 -IncludeActiveProfile
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$AppDataRoot = $env:APPDATA,
  [string[]]$ExtraBackupRoot = @('D:\KoniKoni-upgrade-test-backups'),
  [switch]$IncludeActiveProfile
)

$ErrorActionPreference = 'Stop'

# 白名单：只有直接位于 AppDataRoot 下、且匹配这些模式的目录才会被删除。
$patterns = @(
  'KoniKoni-upgrade-test-backup-*'
  'KoniKoniTest.before-migration-*'
  'KoniKoniTest.konikoni-migration-stage'
  'KoniKoniTest.konikoni-migration-stage.preserved-*'
  'KoniKoniTest.chromium.stage-*'
  'KoniKoniTest.bootstrap-preserved-*'
  'KoniKoniDev.before-migration-*'
  'KoniKoniDev.konikoni-migration-stage'
  'KoniKoniDev.konikoni-migration-stage.preserved-*'
  'KoniKoniDev.chromium.stage-*'
  'KoniKoniDev.bootstrap-preserved-*'
)
if ($IncludeActiveProfile) {
  $patterns += @('KoniKoniTest', 'KoniKoniTest.chromium', 'KoniKoniDev', 'KoniKoniDev.chromium')
}

function Assert-NoLinkedAncestor([string]$Path) {
  $cursor = [IO.Path]::GetFullPath($Path)
  while ($cursor) {
    if (Test-Path -LiteralPath $cursor) {
      $item = Get-Item -LiteralPath $cursor -Force
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "拒绝在符号链接 / 目录联接之下操作：$cursor"
      }
      if (-not $item.PSIsContainer) { throw "不是目录：$cursor" }
    }
    $cursor = [IO.Path]::GetDirectoryName($cursor)
  }
}

function Format-Size([double]$Bytes) {
  if ($Bytes -ge 1GB) { return ('{0,9:N2} GB' -f ($Bytes / 1GB)) }
  if ($Bytes -ge 1MB) { return ('{0,9:N1} MB' -f ($Bytes / 1MB)) }
  return ('{0,9:N0} KB' -f ($Bytes / 1KB))
}
function Initialize-NodeTools {
  # 与本项目构建使用同一个 Node.js；提前检查，避免删到一半才发现不可用。
  $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $node) { throw '未找到 Node.js，请在能执行 npm 的终端运行本脚本。尚未删除任何内容。' }
  $script:NodePath = $node.Source
}

function Invoke-NodeScript([string]$Code, [object]$Payload) {
  $json = $Payload | ConvertTo-Json -Compress -Depth 6
  $payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))
  $output = & $script:NodePath --eval $Code $payload
  if ($LASTEXITCODE -ne 0) { throw "Node.js 执行失败：$output" }
  if ([string]::IsNullOrWhiteSpace($output)) { return }
  $parsed = $output |ConvertFrom-Json
  return $parsed
}

$scanCode = @"
const fs = require('node:fs');
const path = require('node:path');
const input = JSON.parse(Buffer.from(process.argv[1], 'base64').toString('utf8'));
const result = [];
for (const root of input.roots) {
  let bytes = 0, files = 0, dirs = 0, links = 0;
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    let stat;
    try { stat = fs.lstatSync(current); } catch { continue; }
    if (stat.isSymbolicLink()) { links++; continue; }
    if (stat.isDirectory()) {
      dirs++;
      let entries = [];
      try { entries = fs.readdirSync(current); } catch { continue; }
      for (const entry of entries) stack.push(path.join(current, entry));
    } else { files++; bytes += stat.size; }
  }
  result.push({ root: root, bytes: bytes, files: files, dirs: dirs, links: links });
}
process.stdout.write(JSON.stringify(result));
"@

$deleteCode = @"
const fs = require('node:fs');
const input = JSON.parse(Buffer.from(process.argv[1], 'base64').toString('utf8'));
const result = [];
for (const target of input.paths) {
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    result.push({ path: target, ok: true });
  } catch (error) {
    result.push({ path: target, ok: false, code: error.code || 'ERROR', message: String(error.message) });
  }
}
process.stdout.write(JSON.stringify(result));
"@

$appData = [IO.Path]::GetFullPath($AppDataRoot).TrimEnd([char]92)
Assert-NoLinkedAncestor -Path $appData

$running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
  $_.ProcessName -match 'KoniKoni|NextWork' -and $_.ProcessName -match 'Test|Dev'
})
if ($running.Count -gt 0) {
  throw "测试版还在运行，请先从托盘彻底退出后再清理：$(($running.ProcessName | Sort-Object -Unique) -join ', ')"
}

$allowedRoots = New-Object System.Collections.Generic.List[string]
$allowedRoots.Add($appData)
foreach ($extra in $ExtraBackupRoot) {
  if ([string]::IsNullOrWhiteSpace($extra)) { continue }
  $allowedRoots.Add([IO.Path]::GetFullPath($extra).TrimEnd([char]92))
}

$targets = New-Object System.Collections.Generic.List[string]
$seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)

foreach ($pattern in $patterns) {
  Get-ChildItem -LiteralPath $appData -Directory -Force -Filter $pattern -ErrorAction SilentlyContinue | ForEach-Object {
    if ($seen.Add($_.FullName)) { $targets.Add($_.FullName) }
  }
}
foreach ($root in $allowedRoots) {
  if ($root -eq $appData) { continue }
  if (-not (Test-Path -LiteralPath $root -PathType Container)) { continue }
  Assert-NoLinkedAncestor -Path ([IO.Path]::GetDirectoryName($root))
  Get-ChildItem -LiteralPath $root -Directory -Force -Filter 'KoniKoni-upgrade-test-backup-*' -ErrorAction SilentlyContinue | ForEach-Object {
    if ($seen.Add($_.FullName)) { $targets.Add($_.FullName) }
  }
}

if ($targets.Count -eq 0) {
  Write-Host '没有找到需要清理的升级测试目录。'
  return
}

Initialize-NodeTools

$scanResults = @(Invoke-NodeScript -Code $scanCode -Payload @{ roots = @($targets) })
$totalBytes = [long]0
Write-Host ''
Write-Host '将要删除以下目录：'
foreach ($result in $scanResults) {
  $totalBytes += [long]$result.bytes
  Write-Host ('  {0}  {1,8:N0} 个文件  {2}' -f (Format-Size ([double]$result.bytes)), [double]$result.files, $result.root)
}
Write-Host ('  {0}  合计' -f (Format-Size ([double]$totalBytes)))
Write-Host ''

$deletedBytes = [long]0
$deletedCount = 0
foreach ($result in $scanResults) {
  $target = [string]$result.root
  $parent = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($target))
  if (-not $allowedRoots.Contains($parent)) { throw "清理路径超出白名单：$target" }
  $item = Get-Item -LiteralPath $target -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    Write-Warning "跳过符号链接 / 目录联接（不删除链接目标）：$target"
    continue
  }
  if (-not $PSCmdlet.ShouldProcess($target, '删除')) { continue }
  $outcome = @(Invoke-NodeScript -Code $deleteCode -Payload @{ paths = @($target) })
  if (-not $outcome[0].ok) {
    throw "删除失败：$target（$($outcome[0].code)：$($outcome[0].message)）"
  }
  $deletedBytes += [long]$result.bytes
  $deletedCount++
  Write-Host "已删除：$target"
}

Write-Host ''
Write-Host ('清理完成：删除 {0} 个目录，释放约 {1:N1} MB。' -f $deletedCount, ($deletedBytes / 1MB))
Write-Host 'NextWorkTest / NextWork 等正式数据未做任何改动。'