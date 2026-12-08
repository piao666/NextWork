[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$BackupRoot = 'D:\KoniKoni-upgrade-test-backups'
)

$ErrorActionPreference = 'Stop'

function Assert-TestAppsStopped {
  if (Get-Process -Name 'KoniKoni Test', 'NextWork Test' -ErrorAction SilentlyContinue) {
    throw '测试版还在运行，请从托盘彻底退出后再试。'
  }
}

function Assert-NoLinkedAncestor([string]$Path) {
  $cursor = [IO.Path]::GetFullPath($Path)
  while ($cursor) {
    if (Test-Path -LiteralPath $cursor) {
      $item = Get-Item -LiteralPath $cursor -Force
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "拒绝符号链接或目录联接：$cursor"
      }
      if (-not $item.PSIsContainer) { throw "不是目录：$cursor" }
    }
    $cursor = [IO.Path]::GetDirectoryName($cursor)
  }
}

# 只支持可明确识别的链接；其他重解析点（例如挂载点）仍拒绝处理。
function Assert-SupportedLink($Item) {
  if ($Item.LinkType -notin @('Junction', 'SymbolicLink') -or
      @($Item.Target).Count -ne 1 -or [string]::IsNullOrWhiteSpace([string]$Item.Target[0])) {
    throw "无法安全备份此重解析点，未清理原目录：$($Item.FullName)"
  }
  if ($Item.LinkType -eq 'Junction' -and [string]$Item.Target[0] -notmatch '^[A-Za-z]:\\') {
    throw "仅支持指向本地目录的 Junction，未清理原目录：$($Item.FullName)"
  }
}

function Get-CheckedTree([string]$Path) {
  $item = Get-Item -LiteralPath $Path -Force
  $item
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    Assert-SupportedLink -Item $item
    # 绝不进入链接指向的目录，包括断开的链接和循环链接。
    return
  }
  if ($item.PSIsContainer) {
    foreach ($child in Get-ChildItem -LiteralPath $Path -Force) {
      Get-CheckedTree -Path $child.FullName
    }
  }
}

function Initialize-LinkWriter {
  # 与本项目构建使用同一个 Node.js；提前检查，避免复制大量文件后才发现不可用。
  $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $node) { throw '未找到 Node.js，请在能执行 npm 的终端运行本脚本。尚未开始备份或清理。' }
  $script:linkWriterNode = $node.Source
}

function New-BackupLink($Item, [string]$Destination) {
  Assert-SupportedLink -Item $Item
  Assert-NoLinkedAncestor -Path ([IO.Path]::GetDirectoryName($Destination))
  $type = if ($Item.LinkType -eq 'Junction') { 'junction' } elseif ($Item.PSIsContainer) { 'dir' } else { 'file' }
  # PS 5.1 的 New-Item 会检查目标存在性；Node 直接创建链接，可原样保留断链。
  # 通过 Base64 JSON 传值，路径中的空格、中文、引号或 shell 字符不会被当作命令。
  $json = @{ target = [string]$Item.Target[0]; destination = $Destination; type = $type } | ConvertTo-Json -Compress
  $payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))
  $code = @'
try {
  const value = JSON.parse(Buffer.from(process.argv[1], 'base64').toString('utf8'));
  require('node:fs').symlinkSync(value.target, value.destination, value.type);
} catch (error) {
  // ASCII JSON avoids PowerShell 5.1 native-output encoding loss in error paths.
  console.log(JSON.stringify({ code: error.code || 'LINK_CREATE_FAILED' }));
  process.exitCode = 1;
}
'@
  $output = & $script:linkWriterNode --eval $code $payload
  if ($LASTEXITCODE -ne 0) {
    throw "无法备份链接，尚未开始清理源目录：$($Item.FullName)。Node.js：$output"
  }
}

function Copy-CheckedTree([string]$Source, [string]$Destination) {
  foreach ($item in Get-CheckedTree -Path $Source) {
    $relative = $item.FullName.Substring($Source.Length).TrimStart([char]92)
    $copyPath = if ($relative) { Join-Path $Destination $relative } else { $Destination }
    Assert-NoLinkedAncestor -Path ([IO.Path]::GetDirectoryName($copyPath))
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      New-BackupLink -Item $item -Destination $copyPath
    } elseif ($item.PSIsContainer) {
      [IO.Directory]::CreateDirectory($copyPath) | Out-Null
    } else {
      Copy-Item -LiteralPath $item.FullName -Destination $copyPath -Force
    }
  }
}

function Assert-BackupMatches([string]$Source, [string]$Destination) {
  Assert-NoLinkedAncestor -Path $Source
  Assert-NoLinkedAncestor -Path $Destination
  $original = @(Get-CheckedTree -Path $Source)
  $copied = @(Get-CheckedTree -Path $Destination)
  if ($original.Count -ne $copied.Count) {
    throw "备份条目数量不一致，未清理原目录：$Source"
  }
  foreach ($item in $original) {
    $relative = $item.FullName.Substring($Source.Length).TrimStart([char]92)
    $copyPath = if ($relative) { Join-Path $Destination $relative } else { $Destination }
    Assert-NoLinkedAncestor -Path ([IO.Path]::GetDirectoryName($item.FullName))
    Assert-NoLinkedAncestor -Path ([IO.Path]::GetDirectoryName($copyPath))
    $copy = Get-Item -LiteralPath $copyPath -Force
    $isLink = [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
    $copyIsLink = [bool]($copy.Attributes -band [IO.FileAttributes]::ReparsePoint)
    if ($isLink -ne $copyIsLink -or $item.PSIsContainer -ne $copy.PSIsContainer) {
      throw "备份条目类型不一致：$copyPath"
    }
    if ($isLink) {
      Assert-SupportedLink -Item $copy
      if ($item.LinkType -cne $copy.LinkType -or [string]$item.Target[0] -cne [string]$copy.Target[0]) {
        throw "备份链接目标不一致，未清理原目录：$($item.FullName)"
      }
    } elseif (-not $item.PSIsContainer) {
      if ($item.Length -ne $copy.Length -or
          (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash -ne
          (Get-FileHash -LiteralPath $copyPath -Algorithm SHA256).Hash) {
        throw "备份文件校验失败，未清理原目录：$($item.FullName)"
      }
    }
  }
}

function Remove-CheckedTree([string]$Path, [string]$AllowedRoot) {
  $absolute = [IO.Path]::GetFullPath($Path)
  if (-not $absolute.StartsWith($AllowedRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw "清理路径超出范围：$absolute"
  }
  Assert-NoLinkedAncestor -Path ([IO.Path]::GetDirectoryName($absolute))
  $item = Get-Item -LiteralPath $absolute -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    Assert-SupportedLink -Item $item
    # Windows PowerShell 5.1 下不用 Remove-Item -Recurse 处理链接。
    # .NET 非递归删除仅解除当前链接，不遍历或删除链接目标。
    if ($item.PSIsContainer) { [IO.Directory]::Delete($absolute, $false) }
    else { [IO.File]::Delete($absolute) }
    return
  }
  if ($item.PSIsContainer) {
    foreach ($child in Get-ChildItem -LiteralPath $absolute -Force) {
      Remove-CheckedTree -Path $child.FullName -AllowedRoot $AllowedRoot
    }
    [IO.Directory]::Delete($absolute, $false)
  } else {
    Remove-Item -LiteralPath $absolute -Force
  }
}

Assert-TestAppsStopped
$root = [IO.Path]::GetFullPath($env:APPDATA).TrimEnd([char]92)
Assert-NoLinkedAncestor -Path $root
$legacyDb = Join-Path $root 'NextWorkTest\nextclaw.sqlite'
if (-not (Test-Path -LiteralPath $legacyDb -PathType Leaf)) {
  throw '没有找到 NextWorkTest 的旧数据库，请先运行旧版并准备测试数据。'
}

$targets = @(Get-ChildItem -LiteralPath $root -Directory -Force | Where-Object {
  $_.Name -eq 'KoniKoniTest' -or
  $_.Name -eq 'KoniKoniTest.chromium' -or
  $_.Name -like 'KoniKoniTest.chromium.stage-*' -or
  $_.Name -like 'KoniKoniTest.bootstrap-preserved-*' -or
  $_.Name -like 'KoniKoniTest.before-migration-*' -or
  $_.Name -eq 'KoniKoniTest.konikoni-migration-stage' -or
  $_.Name -like 'KoniKoniTest.konikoni-migration-stage.preserved-*'
})
if ($targets.Count -eq 0) {
  Write-Host '没有需要重置的新测试版数据。'
  return
}

$base = [IO.Path]::GetFullPath($BackupRoot)
Assert-NoLinkedAncestor -Path $base
$backup = [IO.Path]::GetFullPath((Join-Path $base ('KoniKoni-upgrade-test-backup-' + [guid]::NewGuid())))
foreach ($item in $targets) {
  $source = [IO.Path]::GetFullPath($item.FullName)
  if ([IO.Path]::GetDirectoryName($source) -ne $root -or
      $backup.StartsWith($source + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw "目录检查未通过，已停止：$source"
  }
  Assert-NoLinkedAncestor -Path $source
  Get-CheckedTree -Path $source | Out-Null
}

if (-not $PSCmdlet.ShouldProcess(($targets.FullName -join ', '), "备份到 $backup，全部校验成功后移除原目录")) {
  return
}
Initialize-LinkWriter
Write-Host "备份位置：$backup"
New-Item -ItemType Directory -Path $backup -Force | Out-Null
Assert-NoLinkedAncestor -Path $backup
$manifest = Join-Path $backup 'manifest.json'
$targets | Select-Object Name, FullName | ConvertTo-Json | Set-Content -LiteralPath $manifest -Encoding UTF8

# 跨盘目录不依赖 Move-Item。先完成所有复制和 SHA256 校验，再开始清理。
foreach ($item in $targets) {
  Assert-TestAppsStopped
  $source = [IO.Path]::GetFullPath($item.FullName)
  $destination = [IO.Path]::GetFullPath((Join-Path $backup $item.Name))
  if ([IO.Path]::GetDirectoryName($destination) -ne $backup) { throw '备份目标超出范围。' }
  if (Test-Path -LiteralPath $destination) { throw "备份目标已存在：$destination" }
  Write-Host "正在复制并校验：$($item.Name)"
  Copy-CheckedTree -Source $source -Destination $destination
  Assert-BackupMatches -Source $source -Destination $destination
}

Assert-TestAppsStopped
foreach ($item in $targets) {
  $source = [IO.Path]::GetFullPath($item.FullName)
  if ([IO.Path]::GetDirectoryName($source) -ne $root) { throw "清理路径超出范围：$source" }
  Assert-NoLinkedAncestor -Path $source
  Get-CheckedTree -Path $source | Out-Null
}
foreach ($item in $targets) {
  Assert-TestAppsStopped
  $source = [IO.Path]::GetFullPath($item.FullName)
  $destination = Join-Path $backup $item.Name
  if ([IO.Path]::GetDirectoryName($source) -ne $root) { throw "清理路径超出范围：$source" }
  Assert-NoLinkedAncestor -Path $source
  # 再次校验，避免长时间复制其他目录时源内容发生变化。
  Assert-BackupMatches -Source $source -Destination $destination
  Remove-CheckedTree -Path $source -AllowedRoot $root
  Write-Host "已备份并重置：$($item.Name)"
}
Write-Host "`n重置完成，备份位置：$backup"
Write-Host '备份中的链接仍指向原目标；未复制链接目标内容。请勿进入备份链接修改目标文件。'
Write-Host 'NextWorkTest 旧版数据未修改。请勿在重置过程中重新启动测试版。'