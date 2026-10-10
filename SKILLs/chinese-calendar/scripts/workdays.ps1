# Chinese Calendar - 中国法定节假日/工作日计算 CLI 入口 (Windows PowerShell)
# 用法: powershell -File workdays.ps1 --month 2026-09
#
# 与 workdays.sh 等价的 Windows 包装：只负责找 Node 运行时并透传参数，
# 计算逻辑全在同目录的 workdays.js，保证跨平台结果一致。

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$SkillDir = Split-Path -Parent $ScriptDir

# ---- Resolve Node.js runtime ----
# 优先系统 node；没装则退回产品自带的 Electron 运行时（ELECTRON_RUN_AS_NODE=1）。
$NodeBin = $null
$EnvVars = @{}

# Try system node first
$nodePath = Get-Command node -ErrorAction SilentlyContinue
if ($nodePath) {
    $NodeBin = $nodePath.Path
} elseif ($env:LOBSTERAI_ELECTRON_PATH -and (Test-Path $env:LOBSTERAI_ELECTRON_PATH)) {
    $NodeBin = $env:LOBSTERAI_ELECTRON_PATH
    $EnvVars["ELECTRON_RUN_AS_NODE"] = "1"
} else {
    Write-Output '{"success":false,"error":"未找到 Node.js 运行时。请安装 Node.js 或确保 LobsterAI Electron 可用。"}'
    exit 1
}

# ---- Load .env configuration ----
$envFile = Join-Path $SkillDir ".env"
if (Test-Path $envFile) {
    Get-Content $envFile | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith("#")) {
            $eqIdx = $line.IndexOf("=")
            if ($eqIdx -gt 0) {
                $key = $line.Substring(0, $eqIdx).Trim()
                $value = $line.Substring($eqIdx + 1).Trim()
                [System.Environment]::SetEnvironmentVariable($key, $value, "Process")
            }
        }
    }
}

foreach ($key in $EnvVars.Keys) {
    [System.Environment]::SetEnvironmentVariable($key, $EnvVars[$key], "Process")
}

# ---- Execute core script ----
$jsScript = Join-Path $ScriptDir "workdays.js"
& $NodeBin $jsScript @args
exit $LASTEXITCODE