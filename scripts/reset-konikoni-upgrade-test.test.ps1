# Run with Windows PowerShell 5.1. Uses isolated fixtures only, never real APPDATA.
$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot 'reset-konikoni-upgrade-test.ps1'
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
# Load helpers without executing the real reset entrypoint.
foreach ($definition in $ast.EndBlock.Statements) {
  if ($definition -is [Management.Automation.Language.FunctionDefinitionAst]) {
    . ([scriptblock]::Create($definition.Extent.Text))
  }
}
function Assert-True($Value, [string]$Message) {
  if (-not $Value) { throw $Message }
}
function Assert-Throws([scriptblock]$Action, [string]$ExpectedMessage) {
  $failed = $false
  try { & $Action } catch {
    $failed = $true
    if ($ExpectedMessage -and -not $_.Exception.Message.Contains($ExpectedMessage)) {
      throw "Unexpected error: $($_.Exception.Message)"
    }
  }
  Assert-True $failed 'Expected failure did not occur'
}
# Only fixture APPDATA is passed to the reset script. Do not stop real applications.
function Get-Process { param($Name, $ErrorAction) }
$fixture = Join-Path ([IO.Path]::GetPathRoot($PSScriptRoot)) ('konikoni-reset-fixture-' + [guid]::NewGuid())
[IO.Directory]::CreateDirectory($fixture) | Out-Null
$oldAppData = $env:APPDATA
try {
  $env:APPDATA = Join-Path $fixture 'Roaming'
  $legacy = Join-Path $env:APPDATA 'NextWorkTest'
  $source = Join-Path $env:APPDATA 'KoniKoniTest.konikoni-migration-stage'
  $activeSource = Join-Path $env:APPDATA 'KoniKoniTest'
  $external = Join-Path $fixture 'external'
  $backupRoot = Join-Path $fixture 'backups'
  foreach ($dir in @($legacy, $source, $activeSource, $external, (Join-Path $source 'nested\empty'))) {
    [IO.Directory]::CreateDirectory($dir) | Out-Null
  }
  [IO.File]::WriteAllText((Join-Path $legacy 'nextclaw.sqlite'), 'legacy-db')
  [IO.File]::WriteAllText((Join-Path $activeSource 'local.txt'), 'active-data')
  [IO.File]::WriteAllText((Join-Path $external 'sentinel.txt'), 'DO NOT TOUCH')
  [IO.File]::WriteAllText((Join-Path $source 'nested\data[1].txt'), 'test-data')
  $hidden = Join-Path $source 'hidden.txt'
  [IO.File]::WriteAllText($hidden, 'hidden-data')
  [IO.File]::SetAttributes($hidden, [IO.FileAttributes]::Hidden)
  New-Item -ItemType Junction -Path (Join-Path $source 'browser-automation') -Target $external | Out-Null
  New-Item -ItemType Junction -Path (Join-Path $source 'cycle') -Target $source | Out-Null
  # Match the reported state: an existing app directory, but missing SKILLs.
  $removedInstall = Join-Path $activeSource 'SKILLs'
  [IO.Directory]::CreateDirectory($removedInstall) | Out-Null
  $workspace = Join-Path $source 'openclaw-8.1\state\workspace-agent-测试 [1]'
  [IO.Directory]::CreateDirectory($workspace) | Out-Null
  New-Item -ItemType Junction -Path (Join-Path $workspace 'skills') -Target $removedInstall | Out-Null
  Assert-True ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($removedInstall)) -eq $activeSource) 'Unsafe fixture path'
  [IO.Directory]::Delete($removedInstall, $false)

  & $scriptPath -BackupRoot $backupRoot -WhatIf
  Assert-True (Test-Path -LiteralPath $source) 'WhatIf removed source'
  Assert-True (-not (Test-Path -LiteralPath $backupRoot)) 'WhatIf created backup'
  Write-Host 'PASS: WhatIf has no side effects, cyclic junction not traversed'

  $linkedBackup = Join-Path $fixture 'linked-backup'
  New-Item -ItemType Junction -Path $linkedBackup -Target $external | Out-Null
  Assert-Throws { & $scriptPath -BackupRoot $linkedBackup }
  Assert-True (Test-Path -LiteralPath $source) 'Linked backup failure removed source'
  Write-Host 'PASS: linked backup root rejected'

  $blockedSource = Join-Path $env:APPDATA 'KoniKoniTest.chromium'
  New-Item -ItemType Junction -Path $blockedSource -Target $external | Out-Null
  Assert-Throws { & $scriptPath -BackupRoot $backupRoot }
  Remove-CheckedTree -Path $blockedSource -AllowedRoot $fixture
  Assert-True (Test-Path -LiteralPath $source) 'Linked source failure removed source'
  Write-Host 'PASS: linked source root rejected'

  # Fail before backup if the required Node.js is unavailable.
  function Get-Command { param($Name, $CommandType, $ErrorAction) }
  try { Assert-Throws { & $scriptPath -BackupRoot (Join-Path $fixture 'no-node') } '未找到 Node.js' }
  finally { Remove-Item Function:\Get-Command }
  Assert-True (-not (Test-Path -LiteralPath (Join-Path $fixture 'no-node'))) 'Missing Node created a backup'
  Assert-True (Test-Path -LiteralPath $activeSource) 'Missing Node removed source'
  Write-Host 'PASS: missing Node fails before backup or cleanup'

  # Model a native link writer returning a failure, after the first root is copied.
  function Invoke-FailedLinkWriter { $global:LASTEXITCODE = 1; '{"code":"EPERM"}' }
  function Get-Command {
    param($Name, $CommandType, $ErrorAction)
    [pscustomobject]@{ Source = 'Invoke-FailedLinkWriter' }
  }
  try { Assert-Throws { & $scriptPath -BackupRoot (Join-Path $fixture 'failed-backup') } 'EPERM' }
  finally {
    Remove-Item Function:\Get-Command
    Remove-Item Function:\Invoke-FailedLinkWriter
  }
  Assert-True (Test-Path -LiteralPath (Join-Path $source 'nested\data[1].txt')) 'Copy failure removed stage'
  Assert-True ([IO.File]::ReadAllText((Join-Path $activeSource 'local.txt')) -eq 'active-data') 'Copy failure removed first source'
  Write-Host 'PASS: link-copy failure preserves all sources'

  # Simulate a corrupt backup through the hash verification path.
  function Get-FileHash {
    param($LiteralPath, $Algorithm)
    if ($LiteralPath.StartsWith((Join-Path $fixture 'corrupt-backup'))) {
      return [pscustomobject]@{ Hash = 'CORRUPT' }
    }
    Microsoft.PowerShell.Utility\Get-FileHash -LiteralPath $LiteralPath -Algorithm $Algorithm
  }
  try { Assert-Throws { & $scriptPath -BackupRoot (Join-Path $fixture 'corrupt-backup') } '备份文件校验失败' }
  finally { Remove-Item Function:\Get-FileHash }
  Assert-True (Test-Path -LiteralPath (Join-Path $source 'nested\data[1].txt')) 'Verification failure removed source'
  Write-Host 'PASS: verification failure preserves source'

  & $scriptPath -BackupRoot $backupRoot
  $backup = @(Get-ChildItem -LiteralPath $backupRoot -Directory)
  Assert-True ($backup.Count -eq 1) 'Expected one backup'
  $copy = Join-Path $backup[0].FullName 'KoniKoniTest.konikoni-migration-stage'
  Assert-True (-not (Test-Path -LiteralPath $source)) 'Stage not reset'
  Assert-True (-not (Test-Path -LiteralPath $activeSource)) 'Active source not reset'
  Assert-True ([IO.File]::ReadAllText((Join-Path $backup[0].FullName 'KoniKoniTest\local.txt')) -eq 'active-data') 'Active data missing'
  $dangling = Get-Item -LiteralPath (Join-Path $copy 'openclaw-8.1\state\workspace-agent-测试 [1]\skills') -Force
  Assert-True ($dangling.LinkType -eq 'Junction' -and $dangling.Target[0] -ceq $removedInstall) 'Dangling junction not preserved'
  Assert-True (-not (Test-Path -LiteralPath $removedInstall)) 'Missing target was created'
  Write-Host 'PASS: dangling workspace skills junction copied verbatim without creating its target'
  Assert-True ([IO.File]::ReadAllText((Join-Path $copy 'nested\data[1].txt')) -eq 'test-data') 'Data not backed up'
  Assert-True (Test-Path -LiteralPath (Join-Path $copy 'nested\empty')) 'Empty directory missing'
  Assert-True ([IO.File]::ReadAllText((Join-Path $copy 'hidden.txt')) -eq 'hidden-data') 'Hidden data missing'
  $link = Get-Item -LiteralPath (Join-Path $copy 'browser-automation') -Force
  Assert-True ($link.LinkType -eq 'Junction' -and $link.Target[0] -eq $external) 'Link not preserved'
  Assert-True ([IO.File]::ReadAllText((Join-Path $external 'sentinel.txt')) -eq 'DO NOT TOUCH') 'External target changed'
  Assert-True (@(Get-ChildItem -LiteralPath $external -Force).Count -eq 1) 'External directory changed'
  Assert-True ([IO.File]::ReadAllText((Join-Path $legacy 'nextclaw.sqlite')) -eq 'legacy-db') 'Legacy database changed'
  Write-Host 'PASS: real reset preserves links, external target, hidden files, empty directories, legacy data'

  # The preserved cycle now points at a missing source. Must not follow it on removal.
  Remove-CheckedTree -Path $copy -AllowedRoot $fixture
  Assert-True ([IO.File]::ReadAllText((Join-Path $external 'sentinel.txt')) -eq 'DO NOT TOUCH') 'Unlink damaged external target'
  Write-Host 'PASS: dangling junction removal does not follow target'
} finally {
  $env:APPDATA = $oldAppData
  # Explicitly validate the generated fixture before any cleanup. Never recurse through links.
  $absolute = [IO.Path]::GetFullPath($fixture)
  if ([IO.Path]::GetDirectoryName($absolute) -ne [IO.Path]::GetPathRoot($PSScriptRoot) -or
      [IO.Path]::GetFileName($absolute) -notlike 'konikoni-reset-fixture-*') {
    throw 'Unsafe fixture cleanup path'
  }
  Assert-NoLinkedAncestor -Path $absolute
  foreach ($item in Get-ChildItem -LiteralPath $absolute -Force) {
    Remove-CheckedTree -Path $item.FullName -AllowedRoot $absolute
  }
  [IO.Directory]::Delete($absolute, $false)
}