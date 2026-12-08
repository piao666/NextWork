import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

test.skipIf(process.platform !== 'win32')('executes installer shortcut cleanup against temporary per-user/public shortcut fixtures', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konikoni-shortcuts-'));
  try {
    const installer = fs.readFileSync('scripts/nsis-installer.nsh', 'utf8');
    const region = installer.split('  InstallFinalizeNoRename:')[1].split('  LegacyShortcutCleanupDone:')[0];
    let command = region.split('-Command "\\')[1].split('"\'')[0]
      .replace(/\\\r?\n/g, '').replace(/\\"/g, '"').replace(/\$\$/g, '$')
      .replace(/\$\{PRODUCT_FILENAME\}/g, 'KoniKoni Test')
      .replace(/\$\{KONIKONI_LEGACY_PRODUCT\}/g, 'NextWork Test');
    // Never enumerate the real desktop or start menu in an executable test.
    command = command.replace(/\[Environment\]::GetFolderPath\("([^"]+)"\)/g, (_, name) => `(Join-Path $fixture '${name}')`)
      .replace(/"\$DESKTOP"/g, "(Join-Path $fixture 'Desktop')")
      .replace(/"\$SMPROGRAMS"/g, "(Join-Path $fixture 'Programs')");
    const script = `
$ErrorActionPreference = 'Stop'
$fixture = $env:KONIKONI_SHORTCUT_FIXTURE
$env:KONIKONI_INSTALL_ROOT = Join-Path $fixture 'KoniKoni Test'
$env:KONIKONI_PREVIOUS_ROOT = Join-Path $fixture 'NextWork Test'
$env:KONIKONI_REGISTERED_ROOT = $env:KONIKONI_PREVIOUS_ROOT
New-Item -ItemType Directory -Path $env:KONIKONI_INSTALL_ROOT | Out-Null
$shell = New-Object -ComObject WScript.Shell
foreach ($folder in @('Desktop','CommonDesktopDirectory','Programs','CommonPrograms')) {
  $dir = Join-Path $fixture $folder
  New-Item -ItemType Directory -Path $dir | Out-Null
  $link = $shell.CreateShortcut((Join-Path $dir 'NextWork Test.lnk'))
  $link.TargetPath = Join-Path $env:KONIKONI_PREVIOUS_ROOT 'NextWork Test.exe'
  $link.Save()
  $other = $shell.CreateShortcut((Join-Path $dir 'NextWork.lnk'))
  $other.TargetPath = Join-Path $fixture 'unrelated.exe'
  $other.Save()
}
$nested = Join-Path (Join-Path $fixture 'Programs') 'NextWork Test'
New-Item -ItemType Directory -Path $nested | Out-Null
$link = $shell.CreateShortcut((Join-Path $nested 'NextWork Test.lnk'))
$link.TargetPath = Join-Path $fixture 'independent-install/NextWork Test.exe'
$link.Save()
${command}
`;
    const file = path.join(root, 'fixture.ps1');
    fs.writeFileSync(file, '\ufeff' + script);
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], {
      windowsHide: true, timeout: 20000, env: { ...process.env, KONIKONI_SHORTCUT_FIXTURE: root },
    });
    for (const folder of ['Desktop', 'CommonDesktopDirectory', 'Programs', 'CommonPrograms']) {
      expect(fs.existsSync(path.join(root, folder, 'NextWork Test.lnk'))).toBe(false);
      expect(fs.existsSync(path.join(root, folder, 'NextWork.lnk'))).toBe(true);
    }
    expect(fs.existsSync(path.join(root, 'Programs', 'NextWork Test', 'NextWork Test.lnk'))).toBe(true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
