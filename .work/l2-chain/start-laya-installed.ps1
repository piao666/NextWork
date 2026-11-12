# -*- coding: utf-8 -*-
# ============================================================================
#  start-laya-installed.ps1
#  双击 start-laya-installed.cmd 即可：以「laya 灰度全开」的环境变量启动
#  **已安装** 的 NextWork Test（安装版），不需要 clone 仓库、不需要 dev。
#
#  与 .work/l2-chain/start-l2-chain.ps1（dev 版启动器）完全同源：
#  env 块逐项一致，区别只有启动目标（安装版 exe 替代 npm run dev）。
#
#  测试人员准备（一次性）：
#    1) 安装 NextWork Test 包（NextWork-Test-Setup-*.exe，正常下一步装完）；
#    2) 把维护者发来的 key 文件命名为 New_api_key.txt，与本文件放同一目录
#       （或放 $env:NEXTWORK_LAYA_KEY_FILE 指定的任意路径）；
#    3) 双击 start-laya-installed.cmd —— 就是灰度环境。
#
#  直接双击桌面上的 NextWork Test 图标 = 普通（非灰度）模式，两者互不污染。
#
#  观测位置（灰度模式启动后）：
#    日志   %APPDATA%\NextWorkTest\logs\main-YYYY-MM-DD.log
#    trace  %APPDATA%\NextWorkTest\native-trace\*.jsonl
#    台账   %APPDATA%\NextWorkTest\routing-ledger\ledger-*.jsonl
# ============================================================================
param(
  # 显式覆盖安装版 exe 路径（缺省自动探测 per-user NSIS 默认位置）
  [string]$ExePath = '',
  # 只做环境自检（key / exe / 参数），不启动 —— 首次接手先跑一次核对
  [switch]$Check
)

$ErrorActionPreference = 'Stop'

# ── 0. 安装版 exe 自动探测（per-user NSIS 默认） ─────────────────────────────
$candidates = @(
  @(
    $ExePath,
    (Join-Path $env:LOCALAPPDATA 'Programs\NextWork Test\NextWork Test.exe'),
    (Join-Path $env:ProgramFiles 'NextWork Test\NextWork Test.exe')
  ) | Where-Object { $_ -and (Test-Path $_) }
)

if (-not $candidates -or $candidates.Count -eq 0) {
  Write-Host '[X] 找不到安装版 NextWork Test.exe' -ForegroundColor Red
  Write-Host '    已探测：'
  Write-Host ('      ' + (Join-Path $env:LOCALAPPDATA 'Programs\NextWork Test\NextWork Test.exe'))
  Write-Host ('      ' + (Join-Path $env:ProgramFiles 'NextWork Test\NextWork Test.exe'))
  Write-Host '    请先安装 NextWork-Test-Setup-*.exe；或用 -ExePath "<完整 exe 路径>" 指定位置。'
  exit 2
}
$AppExe = $candidates[0]

# ── 1. API key（fail-fast：缺 key 不启动，防止「以为在测灰度实际回退」） ─────
$KeyCandidates = @(
  @(
    (Join-Path $PSScriptRoot 'New_api_key.txt'),
    $env:NEXTWORK_LAYA_KEY_FILE,
    'E:\Nextwork\.cowork-temp\laya-probe\New_api_key.txt'
  ) | Where-Object { $_ -and (Test-Path $_) }
)

if (-not $KeyCandidates -or $KeyCandidates.Count -eq 0) {
  Write-Host '[X] 找不到 API key 文件（New_api_key.txt）' -ForegroundColor Red
  Write-Host '    请把维护者发来的 key 文件放到本脚本同一目录，命名为 New_api_key.txt；'
  Write-Host '    或设置环境变量 NEXTWORK_LAYA_KEY_FILE 指向它的实际路径。'
  exit 2
}
$KeyFile = $KeyCandidates[0]
$keyText = [IO.File]::ReadAllText($KeyFile).Trim()
if (-not $keyText -or $keyText -match '\s') {
  Write-Host ('[X] key 文件内容异常（为空或含空白）：' + $KeyFile) -ForegroundColor Red
  exit 2
}

# ── 2. 单实例守卫：灰度 env 只对本次启动的进程生效 ─────────────────────────
# Electron 有单实例锁：若已有 NextWork Test 在跑，本次启动会把命令转给旧实例
# 然后立即退出 —— 灰度环境变量全部落空。必须先退出旧实例。
$running = Get-Process -Name 'NextWork Test' -ErrorAction SilentlyContinue
if ($running) {
  Write-Host '[!] 检测到 NextWork Test 已在运行 —— 灰度 env 不会生效！' -ForegroundColor Yellow
  Write-Host '    请先完全退出正在运行的 NextWork Test（托盘图标右键退出），再双击本启动器。'
  if (-not $Check) {
    exit 3
  }
}

# ── 3. 灰度环境变量（与 dev 版 start-l2-chain.ps1 逐项同源） ─────────────────
$env:NEXTWORK_APP_PROFILE             = 'test'          # 幂等；安装版已烤入，保底
$env:NEXTWORK_BROWSER_TAB_BINDING      = '0'

# Stage2 Skill 灰度
$env:NEXTWORK_LAYA_ACTIVE_API_KEY      = $keyText
$env:NEXTWORK_LAYA_ACTIVE_ENABLED      = '1'
$env:NEXTWORK_LAYA_ACTIVE_MODE         = 'active'
$env:NEXTWORK_LAYA_ACTIVE_SCOPE        = 'all'
$env:NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT = '50'
$env:NEXTWORK_LAYA_ACTIVE_MIN_CONFIDENCE  = '0'    # 2026-11-11：主门控改 margin，confidence 关闭
$env:NEXTWORK_LAYA_ACTIVE_MIN_MARGIN  = '0.10'    # margin（第一 − 第二）门限
$env:NEXTWORK_LAYA_ACTIVE_TIMEOUT_MS   = '900'
$env:NEXTWORK_LAYA_ACTIVE_ENDPOINT     = 'https://model-api-test.maas.com.cn/v1/systemone'
$env:NEXTWORK_LAYA_ACTIVE_MODEL        = 'xjyh-jev-1.1'

# 路由 / L3 轴
$env:COWORK_ROUTING_CHAIN = 'next'      # P5：摘旧 L1/L3 shadow
$env:COWORK_L3_MODE       = 'strict'    # P4：新四规则生效

# L2 链路 B（与 Stage2 共用同一测试网关）
$env:COWORK_L2_CHAIN                = 'laya'
$env:COWORK_L2_SHADOW_RACE          = '1'
$env:COWORK_L2_LAYA_TIMEOUT_MS      = '2000'
$env:COWORK_L2_LAYA_FALLBACK_MODEL  = 'ic-model'
$env:COWORK_L2_LAYA_ENDPOINT        = 'https://model-api-test.maas.com.cn/v1/systemone'
$env:COWORK_L2_LAYA_MODEL           = 'xjyh-jev-1.1'
$env:COWORK_L2_LAYA_API_KEY         = $keyText

# 可观测性
$stamp = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId(
  [DateTimeOffset]::UtcNow, 'China Standard Time').ToString('yyyyMMdd-HHmmss')
$env:LAYA_NATIVE_TRACE_ENABLED = '1'
$env:LAYA_NATIVE_TRACE_BATCH   = 'installed-' + $stamp

# ── 4. 起跑留痕（写脚本目录，便于核对本次注入了什么） ─────────────────────────
$launchDir = Join-Path $PSScriptRoot ('launch-installed-' + $stamp)
New-Item -ItemType Directory -Path $launchDir -Force | Out-Null
$envVars = [ordered]@{
  LauncherPid = $PID
  Mode        = 'installed-gray'
  AppExe      = $AppExe
  KeyFile     = $KeyFile
  UserData    = Join-Path $env:APPDATA 'NextWorkTest'
  TraceBatch  = $env:LAYA_NATIVE_TRACE_BATCH
  RoutingChain = $env:COWORK_ROUTING_CHAIN
  L3Mode       = $env:COWORK_L3_MODE
  L2Chain      = $env:COWORK_L2_CHAIN
  L2ShadowRace = $env:COWORK_L2_SHADOW_RACE
  L2TimeoutMs  = $env:COWORK_L2_LAYA_TIMEOUT_MS
  L2FallbackModel = $env:COWORK_L2_LAYA_FALLBACK_MODEL
  L2Endpoint   = $env:COWORK_L2_LAYA_ENDPOINT
  L2Model      = $env:COWORK_L2_LAYA_MODEL
  ApiKeyLoaded = [bool]$env:LAYA_NATIVE_TRACE_ENABLED -and $true
  Stage2Active = @{
    Enabled       = $env:NEXTWORK_LAYA_ACTIVE_ENABLED
    Mode          = $env:NEXTWORK_LAYA_ACTIVE_MODE
    Scope         = $env:NEXTWORK_LAYA_ACTIVE_SCOPE
    ControlPct    = $env:NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT
    MinConfidence = $env:NEXTWORK_LAYA_ACTIVE_MIN_CONFIDENCE
    MinMargin     = $env:NEXTWORK_LAYA_ACTIVE_MIN_MARGIN
    TimeoutMs     = $env:NEXTWORK_LAYA_ACTIVE_TIMEOUT_MS
    Endpoint      = $env:NEXTWORK_LAYA_ACTIVE_ENDPOINT
    Model         = $env:NEXTWORK_LAYA_ACTIVE_MODEL
  }
}
$envVars | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $launchDir 'env.json') -Encoding utf8
Write-Host ('[i] 本次启动留痕已写入: ' + (Join-Path $launchDir 'env.json'))

# ── 5. 自检摘要（-Check 模式到此为止，不启动） ───────────────────────────────
Write-Host ''
Write-Host '================ 灰度环境自检 ================' -ForegroundColor Cyan
Write-Host ('exe       : ' + $AppExe)
Write-Host ('key 文件  : ' + $KeyFile + '  ✔ 已读取')
Write-Host ('userData  : ' + (Join-Path $env:APPDATA 'NextWorkTest'))
Write-Host ('日  志    : ' + (Join-Path $env:APPDATA 'NextWorkTest\logs'))
Write-Host ('trace     : ' + (Join-Path $env:APPDATA 'NextWorkTest\native-trace'))
Write-Host ('批次名    : ' + $env:LAYA_NATIVE_TRACE_BATCH)
Write-Host '----------------------------------------------'
Write-Host ('路由链    : ' + $env:COWORK_ROUTING_CHAIN + '   L3: ' + $env:COWORK_L3_MODE + '   L2链: ' + $env:COWORK_L2_CHAIN)
Write-Host ('Stage2    : enabled=' + $env:NEXTWORK_LAYA_ACTIVE_ENABLED + ' 50/50 灰度  margin门=' + $env:NEXTWORK_LAYA_ACTIVE_MIN_MARGIN + '  confidence门=' + $env:NEXTWORK_LAYA_ACTIVE_MIN_CONFIDENCE + '（关）')
Write-Host ('L2 三要素 : endpoint/model/apiKey = 已配齐')
Write-Host '===============================================' -ForegroundColor Cyan
Write-Host ''
if ($Check) {
  Write-Host '[i] -Check 模式：只自检不启动。一切就绪，去掉 -Check 双击 cmd 即可灰度启动。'
  exit 0
}

# ── 6. 启动（安装版命令行参数：CDP 端口便于外部驱动） ────────────────────────
Write-Host ('[i] 正在启动灰度环境: ' + $AppExe)
Start-Process -FilePath $AppExe -ArgumentList '--remote-debugging-port=9222'
Write-Host '[i] 已启动。观测方法见测试报告 §4.4（目录为 %APPDATA%\NextWorkTest）。'
Write-Host ''
