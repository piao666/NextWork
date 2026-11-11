$ErrorActionPreference = 'Stop'

# =============================================================================
# L2-chain 对照实验起跑脚本（worktree 内 Chain B 实例）
# 版本：v1 · 2026-11-10（v2.1 拍板 P1–P5 + D1–D8 + 用户授权三项裁决）
# 用法：在 worktree 根目录调用本脚本；不启动主 checkout 的 Stage2 灰度实例
# =============================================================================

$Repo = 'E:\Nextwork\nextclaw-model-router'
$KeyFile = 'E:\Nextwork\.cowork-temp\laya-probe\New_api_key.txt'

# ───────────────── 前置自检（与主 checkout start-active-test.ps1 同形态）─────
if (Get-Process -Name electron -ErrorAction SilentlyContinue) {
  throw '已有 Electron 进程在跑——主 checkout 的 Stage2 灰度或者残留进程；先收尾再起。'
}
if (Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in @(5181, 47912, 47915, 47918) }) {
  throw 'Test Profile 端口被占用。'
}

# ───────────────── 公共 dev env（与主 checkout start-active-test.ps1 同形态）─
$env:TEMP                              = 'E:\Nextwork\audit-tmp-20261031'
$env:TMP                               = $env:TEMP
$env:USERPROFILE                       = 'E:\Nextwork\.cache\nextwork-test-home'
$env:LOBSTERAI_DEV_START_TIMEOUT_MS    = '900000'
$env:NEXTWORK_DEV_APP_DATA_ROOT        = 'E:\Nextwork\.cache\nextwork-l2-chain-appdata'   # 独立 UserData（Q1=A）
$env:NEXTWORK_APP_PROFILE              = 'test'
$env:ELECTRON_EXTRA_ARGS               = '--no-sandbox --remote-debugging-port=9222'
$env:NEXTWORK_BROWSER_NO_SANDBOX       = '1'
$env:NEXTWORK_BROWSER_TAB_BINDING      = '0'
$env:npm_config_fetch_retries          = '0'
$env:npm_config_fetch_timeout          = '8000'

# ──────────────── Laya API key（与主 checkout 同一文件源）────────────────────
$env:NEXTWORK_LAYA_ACTIVE_API_KEY = [IO.File]::ReadAllText($KeyFile).Trim()
if (-not $env:NEXTWORK_LAYA_ACTIVE_API_KEY -or $env:NEXTWORK_LAYA_ACTIVE_API_KEY -match '\s') {
  throw 'API key file must contain a single nonempty token.'
}

# ──────────────── Stage2 灰度 env（不动，与主 checkout 同值）─────────────────
$env:NEXTWORK_LAYA_ACTIVE_ENABLED          = '1'
$env:NEXTWORK_LAYA_ACTIVE_MODE             = 'active'
$env:NEXTWORK_LAYA_ACTIVE_SCOPE            = 'all'
$env:NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT  = '50'
$env:NEXTWORK_LAYA_ACTIVE_MIN_CONFIDENCE   = '0'    # 2026-11-11：主门控改 margin，confidence 关闭
$env:NEXTWORK_LAYA_ACTIVE_MIN_MARGIN      = '0.10' # margin（第一 - 第二）门限
$env:NEXTWORK_LAYA_ACTIVE_TIMEOUT_MS       = '900'
$env:NEXTWORK_LAYA_ACTIVE_ENDPOINT         = 'https://model-api-test.maas.com.cn/v1/systemone'
$env:NEXTWORK_LAYA_ACTIVE_MODEL            = 'xjyh-jev-1.1'

# ──────────────── 意图路由轴（P4 / P5 拍板）─────────────────────────────────
$env:COWORK_ROUTING_CHAIN = 'next'      # P5：摘旧 L1/L3 shadow
$env:COWORK_L3_MODE       = 'strict'    # P4：切新四规则（旧宽词表退出 strong 判定）

# ──────────────── L2 实验轴（本次实验新增）─────────────────────────────────
$env:COWORK_L2_CHAIN                = 'laya'        # 链路 B 生效（可切 'race' 对照）
$env:COWORK_L2_SHADOW_RACE          = '1'           # C3 影子 race 调用开关
$env:COWORK_L2_LAYA_TIMEOUT_MS      = '2000'        # Laya 主路径超时（< race 2500ms）
$env:COWORK_L2_LAYA_FALLBACK_MODEL  = 'ic-model'    # 兜底腿（可切 'ic-model-bk'）

# ──────────────── Laya 端点（Q2=B：显式赋值，预留独立端点位置）──────────────
# 与 NEXTWORK_LAYA_ACTIVE_* 同值——本期 L2 与 Stage2 共用同一网关；
# 未来 L2 用独立 stage endpoint 时只改这里，工作树代码零改动。
$env:COWORK_L2_LAYA_ENDPOINT = 'https://model-api-test.maas.com.cn/v1/systemone'
$env:COWORK_L2_LAYA_MODEL    = 'xjyh-jev-1.1'
$env:COWORK_L2_LAYA_API_KEY  = $env:NEXTWORK_LAYA_ACTIVE_API_KEY

# ──────────────── 可观测性 trace 子轴（与主 checkout gray 同形态）───────────
$env:LAYA_NATIVE_TRACE_ENABLED = '1'
$env:LAYA_NATIVE_TRACE_BATCH   = 'l2-chain-' + [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTimeOffset]::UtcNow, 'China Standard Time').ToString('yyyyMMdd-HHmmss')

# ──────────────── 起跑留痕（写到 worktree install）──────────────────────────
$stamp = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTimeOffset]::UtcNow, 'China Standard Time').ToString('yyyyMMdd-HHmmss')
$launchDir = Join-Path $PSScriptRoot ('launch-' + $stamp)
New-Item -ItemType Directory -Path $launchDir -Force | Out-Null
$envVars = [ordered]@{
  LauncherPid = $PID
  Profile     = 'test'
  UserData    = Join-Path $env:NEXTWORK_DEV_APP_DATA_ROOT 'NextWorkTest'
  TraceBatch  = $env:LAYA_NATIVE_TRACE_BATCH
  RoutingChain = $env:COWORK_ROUTING_CHAIN
  L3Mode       = $env:COWORK_L3_MODE
  L2Chain      = $env:COWORK_L2_CHAIN
  L2ShadowRace = $env:COWORK_L2_SHADOW_RACE
  L2TimeoutMs  = $env:COWORK_L2_LAYA_TIMEOUT_MS
  L2FallbackModel = $env:COWORK_L2_LAYA_FALLBACK_MODEL
  L2Endpoint   = $env:COWORK_L2_LAYA_ENDPOINT
  L2Model      = $env:COWORK_L2_LAYA_MODEL
  ApiKeyLoaded = [bool]$env:COWORK_L2_LAYA_API_KEY
  Stage2Active = @{
    Enabled      = $env:NEXTWORK_LAYA_ACTIVE_ENABLED
    Mode         = $env:NEXTWORK_LAYA_ACTIVE_MODE
    Scope        = $env:NEXTWORK_LAYA_ACTIVE_SCOPE
    ControlPct   = $env:NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT
    MinConfidence = $env:NEXTWORK_LAYA_ACTIVE_MIN_CONFIDENCE
    MinMargin     = $env:NEXTWORK_LAYA_ACTIVE_MIN_MARGIN
    TimeoutMs    = $env:NEXTWORK_LAYA_ACTIVE_TIMEOUT_MS
    Endpoint     = $env:NEXTWORK_LAYA_ACTIVE_ENDPOINT
    Model        = $env:NEXTWORK_LAYA_ACTIVE_MODEL
  }
}
$envVars | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $launchDir 'env.json') -Encoding utf8
Write-Host ("[l2-chain] launch env recorded to " + (Join-Path $launchDir 'env.json'))

# ──────────────── 启动 electron dev:profile:test ────────────────────────────
Set-Location -LiteralPath $Repo
& (Get-Command npm.cmd -ErrorAction Stop).Source run electron:dev:profile:test
