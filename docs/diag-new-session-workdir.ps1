# 新建对话工作目录诊断脚本（只读：只复制日志和数据库，不改任何数据）
# 用法：右键「使用 PowerShell 运行」，或在 PowerShell 里执行：
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\diag-new-session-workdir.ps1
# 产物：桌面 nextwork-diag-<时间戳>\ 目录 + 同名 zip

$ErrorActionPreference = 'Continue'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$out = Join-Path $env:USERPROFILE "Desktop\nextwork-diag-$stamp"
New-Item -ItemType Directory -Path $out -Force | Out-Null
$report = Join-Path $out 'report.txt'

# 应用数据目录：正式包 / 开发包的名字都看一眼，存在哪个收哪个
$roots = @('NextWork', 'NextWorkDev', 'LobsterAI') |
  ForEach-Object { Join-Path $env:APPDATA $_ } |
  Where-Object { Test-Path $_ }

$lines = @()
$lines += "time: $stamp"
$lines += "whoami: $(whoami)"
$lines += "USERPROFILE: $env:USERPROFILE"
$lines += "default project dir exists: $(Test-Path (Join-Path $env:USERPROFILE 'NextWork\project'))"
$lines += ""
$lines += "C:\Users 下的目录:"
Get-ChildItem 'C:\Users' -Directory -ErrorAction SilentlyContinue | ForEach-Object { $lines += "  $($_.Name)" }
$lines += ""
$lines += "默认项目目录内容（最多 30 项）:"
$defaultDir = Join-Path $env:USERPROFILE 'NextWork\project'
if (Test-Path $defaultDir) {
  Get-ChildItem $defaultDir -ErrorAction SilentlyContinue | Select-Object -First 30 |
    ForEach-Object { $lines += "  $($_.LastWriteTime)  $($_.Name)" }
} else {
  $lines += "  (不存在)"
}
$lines += ""
$lines += "找到的应用数据目录:"
$roots | ForEach-Object { $lines += "  $_" }
$lines | Out-File -FilePath $report -Encoding utf8

$since = (Get-Date).AddDays(-3)
foreach ($root in $roots) {
  $name = Split-Path $root -Leaf

  # 主进程日志：只收最近 3 天的
  $logsDir = Join-Path $root 'logs'
  if (Test-Path $logsDir) {
    $dst = Join-Path $out "logs-$name"
    New-Item -ItemType Directory -Path $dst -Force | Out-Null
    Get-ChildItem $logsDir -File -ErrorAction SilentlyContinue |
      Where-Object { $_.LastWriteTime -ge $since } |
      Copy-Item -Destination $dst -ErrorAction SilentlyContinue
  }

  # 网关日志：只收最近 3 天的
  $gwDir = Join-Path $root 'openclaw\logs'
  if (Test-Path $gwDir) {
    $dst = Join-Path $out "openclaw-logs-$name"
    New-Item -ItemType Directory -Path $dst -Force | Out-Null
    Get-ChildItem $gwDir -File -ErrorAction SilentlyContinue |
      Where-Object { $_.LastWriteTime -ge $since } |
      Copy-Item -Destination $dst -ErrorAction SilentlyContinue
  }

  # 数据库快照：当前库是 nextclaw.sqlite（lobsterai.sqlite 是旧品牌遗留）。
  # db / wal / shm 一起带走，否则 WAL 里刚写的数据看不到。
  # 只收三件套本体：不能用 nextclaw.sqlite* 通配，那会把一堆 .bak-* 备份也带上。
  $db = Join-Path $root 'nextclaw.sqlite'
  if (Test-Path $db) {
    $dst = Join-Path $out "db-$name"
    New-Item -ItemType Directory -Path $dst -Force | Out-Null
    foreach ($name3 in 'nextclaw.sqlite', 'nextclaw.sqlite-wal', 'nextclaw.sqlite-shm') {
      $src = Join-Path $root $name3
      if (Test-Path $src) { Copy-Item $src -Destination $dst -ErrorAction SilentlyContinue }
    }
  }
  $legacyDb = Join-Path $root 'lobsterai.sqlite'
  if (Test-Path $legacyDb) {
    $dst = Join-Path $out "db-legacy-$name"
    New-Item -ItemType Directory -Path $dst -Force | Out-Null
    Get-ChildItem $root -Filter 'lobsterai.sqlite*' -File -ErrorAction SilentlyContinue |
      Copy-Item -Destination $dst -ErrorAction SilentlyContinue
  }
}

# 应用生成的 openclaw.json 里也记录了 workspace，一并带上
foreach ($root in $roots) {
  $cfg = Join-Path $root 'openclaw\state\openclaw.json'
  if (Test-Path $cfg) {
    Copy-Item $cfg -Destination (Join-Path $out "openclaw-$(Split-Path $root -Leaf).json") -ErrorAction SilentlyContinue
  }
}

$zip = "$out.zip"
Compress-Archive -Path $out -DestinationPath $zip -Force
Write-Host ''
Write-Host "完成。把桌面上这个文件传回来："
Write-Host $zip
Write-Host ''
Get-Content $report
Write-Host ''
Write-Host '按回车关闭窗口'
Read-Host | Out-Null
