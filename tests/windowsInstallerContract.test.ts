import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, test } from 'vitest';

const repoFile = (path: string): string => readFileSync(resolve(process.cwd(), path), 'utf8');

const installerInclude = repoFile('scripts/nsis-installer.nsh');
test('retires only same-channel legacy executables and exact-target shortcuts', () => {
  const cleanup = installerInclude.split('  InstallFinalizeNoRename:')[1].split('  LegacyShortcutCleanupDone:')[0];
  expect(cleanup).toContain('[IO.Path]::GetFileName($$root) -eq');
  expect(cleanup).toContain('[IO.Path]::GetFileName($$parent) -eq');
  expect(cleanup).toContain('$$old.VersionInfo.ProductName -ne');
  expect(cleanup).toContain('[IO.FileAttributes]::ReparsePoint');
  expect(cleanup).toContain('$$directory = $$directory.Parent');
  expect(cleanup).toContain('Move-Item -LiteralPath $$file');
  expect(cleanup).toContain('.pre-konikoni-');
  expect(cleanup).toContain('$$shell.CreateShortcut($$link).TargetPath -eq $$expected');
  expect(cleanup).not.toContain('-Recurse');
  expect(cleanup).toContain('phase=legacy-brand-cleanup attempt_id=');
});

const assistedTemplate = repoFile('node_modules/app-builder-lib/templates/nsis/assistedInstaller.nsh');

test('preserves update and same-channel registered installation paths before applying the new brand suffix', () => {
  const directoryPre = assistedTemplate.split('Function instFilesPre')[1].split('FunctionEnd')[0];
  expect(directoryPre).toContain('${If} ${isUpdated}\n        Return');
  expect(directoryPre).toContain('ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation');
  expect(directoryPre).toContain('GetFullPathName $1 "$INSTDIR"');
  expect(directoryPre).toContain('${If} $0 == $1\n          Return');
  expect(directoryPre.indexOf('ReadRegStr')).toBeLessThan(directoryPre.indexOf('${StrContains}'));
});
const appBuilderPatch = repoFile('patches/app-builder-lib+24.13.3.patch');
const stockInstallSection = repoFile(
  'node_modules/app-builder-lib/templates/nsis/installSection.nsh',
);
const installSection = repoFile('node_modules/app-builder-lib/templates/nsis/installSection.nsh');
const installUtilTemplate = repoFile(
  'node_modules/app-builder-lib/templates/nsis/include/installUtil.nsh',
);
const extractTemplate = repoFile(
  'node_modules/app-builder-lib/templates/nsis/include/extractAppPackage.nsh',
);
const installerTemplate = repoFile(
  'node_modules/app-builder-lib/templates/nsis/include/installer.nsh',
);
const rootInstallerTemplate = repoFile('node_modules/app-builder-lib/templates/nsis/installer.nsi');
const webPackageTemplate = repoFile(
  'node_modules/app-builder-lib/templates/nsis/include/webPackage.nsh',
);
const multiUserTemplate = repoFile('node_modules/app-builder-lib/templates/nsis/multiUser.nsh');
const differentialUpdateInfoBuilder = repoFile(
  'node_modules/app-builder-lib/out/targets/differentialUpdateInfoBuilder.js',
);
const gateScript = repoFile('scripts/verify-installer-patches.cjs');
const webBuildScript = repoFile('scripts/dist-win-web.cjs');
const builderHooks = repoFile('scripts/electron-builder-hooks.cjs');
const packageScripts = (JSON.parse(repoFile('package.json')) as { scripts: Record<string, string> })
  .scripts;
const electronBuilderConfig = JSON.parse(repoFile('electron-builder.json')) as {
  nsis?: { deleteAppDataOnUninstall?: boolean };
};

// NSIS `${U+XXXX}` escapes keep scripts/nsis-installer.nsh pure ASCII while
// still shipping Chinese copy. Decode them so the dialog wording asserted here
// stays readable in this test instead of as escape soup.
const decodeNsisUnicode = (text: string): string =>
  text.replace(/\$\{U\+([0-9A-Fa-f]{4,6})\}/g, (_match, hex: string) =>
    String.fromCodePoint(parseInt(hex, 16)),
  );

const classifyFreshTarget = ({
  hasRegistrationEvidence,
  entries,
  enumerationError,
}: {
  hasRegistrationEvidence: boolean;
  entries?: string[];
  enumerationError?: number;
}): 'fresh-install' | 'possible-existing' => {
  if (hasRegistrationEvidence) {
    return 'possible-existing';
  }
  if (enumerationError !== undefined) {
    return enumerationError === 2 || enumerationError === 3 || enumerationError === 18
      ? 'fresh-install'
      : 'possible-existing';
  }
  return entries?.some(entry => entry !== '.' && entry !== '..')
    ? 'possible-existing'
    : 'fresh-install';
};

describe('Windows installer hardening contracts', () => {
  // Fork divergence: upstream 8.26 asserts its own extraction-verify template layout
  // (customBeforeRegistryAddInstallInfo / TarExtractVerifySkills / .unpack-cfmind-ok sentinel)
  // which this fork deliberately replaced with the watchdog + Defender + skills-backup flow.
  // Those upstream tests are intentionally not ported; the fork-specific equivalents below
  // cover the local scheme.
  test('can force channel double-click installs into silent mode before init logging', () => {
    const start = installerInclude.indexOf('!macro customInit');
    const end = installerInclude.indexOf('!macroend', start);
    const init = installerInclude.slice(start, end);
    const setSilent = init.indexOf('SetSilent silent');
    const initLog = init.indexOf('phase=custom-init-start');

    expect(installerInclude).toContain('Var lobsterSilentSource');
    expect(init).toContain('$%LOBSTERAI_CHANNEL_BUILD%');
    expect(init).toContain('$%LOBSTERAI_SILENT_ON_DOUBLE_CLICK%');
    expect(init).toContain('StrCpy $lobsterSilentSource "argv"');
    expect(init).toContain('StrCpy $lobsterSilentSource "build-flag"');
    expect(init).toContain('${If} ${isUpdated}');
    expect(init).toContain('silent_source=$lobsterSilentSource');
    expect(setSilent).toBeGreaterThan(-1);
    expect(initLog).toBeGreaterThan(setSilent);
  });

  test('hides the silent banner only for double-click-silent dictbind artifacts', () => {
    const policyEnd = installerInclude.indexOf('Var lobsterCurrentProcessPid');
    const policy = installerInclude.slice(0, policyEnd);
    const checkStart = installerInclude.indexOf('!macro customCheckAppRunning');
    const checkEnd = installerInclude.indexOf('!macroend', checkStart);
    const check = installerInclude.slice(checkStart, checkEnd);
    const bannerGuard = check.indexOf('!ifndef LOBSTERAI_HIDE_SILENT_BANNER');
    const bannerShow = check.indexOf('Banner::show /NOUNLOAD');

    expect(policy).toContain('!if "$%KEYFROM%" == "dictbind"');
    expect(policy).toContain('!if "$%LOBSTERAI_CHANNEL_BUILD%" == "1"');
    expect(policy).toContain('!if "$%LOBSTERAI_SILENT_ON_DOUBLE_CLICK%" == "1"');
    expect(policy).toContain('!define LOBSTERAI_HIDE_SILENT_BANNER');
    expect(bannerGuard).toBeGreaterThan(-1);
    expect(bannerShow).toBeGreaterThan(bannerGuard);
    expect(check.slice(bannerGuard, bannerShow)).not.toContain('!else');
    expect(installerInclude.match(/Banner::show \/NOUNLOAD/g)).toHaveLength(1);
  });
  test('keeps the stock old-uninstaller failure dialog silent-safe', () => {
    // handleUninstallResult fires when every legacy-uninstaller attempt
    // failed (field dialog "Failed to uninstall old application files...: 2",
    // 2026-09-01). Stock code had no silent default, so the dialog popped out
    // of /S channel installs; the exit path must stay SetErrorLevel-readable
    // instead.
    expect(installUtilTemplate).toContain(
      'MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0" /SD IDOK',
    );
    expect(appBuilderPatch).toContain('"$(uninstallFailed): $R0" /SD IDOK');
  });

  test('releases the installer current-directory lock before the old-install rename', () => {
    const switchOutPath = installerInclude.indexOf('SetOutPath "$PLUGINSDIR"');
    const rename = installerInclude.indexOf(
      'MoveFileW(w "$lobsterOldInstallOriginalPath", w "$lobsterOldInstallBackupPath")',
    );

    expect(switchOutPath).toBeGreaterThan(-1);
    expect(rename).toBeGreaterThan(switchOutPath);
    expect(installerInclude).toContain('"install-location-mismatch"');
    expect(installerInclude).toContain('"ambiguous-dual-registration"');
    expect(installerInclude).toContain('phase=old-install-rename-attempt');
    expect(installerInclude).toContain('phase=old-install-rename-complete attempt_id=');
    expect(installerInclude).toContain('status=$lobsterOldInstallRenameStatus');
    expect(installerInclude).not.toContain('phase=old-install-cleanup-complete');
  });

  test('offers the rename fast path to manual overwrite installs, not only updates', () => {
    // Field logs 2026-09-01: manual/channel overwrite installs fell back to
    // the legacy uninstaller, whose stock un.atomicRMDir (--updated is always
    // passed) moves the whole tree file-by-file into the unexcluded %TEMP%
    // plugins dir -- 79s..31min per attempt, and one locked file aborts it
    // wholesale after five silent retries (exit=2 dialog). Eligibility must
    // therefore be decided by the registration ladder alone; no
    // invocation-mode gate may sit between the rename-start log and the
    // ladder.
    const ladder = installerInclude.slice(
      installerInclude.indexOf('phase=old-install-rename-start'),
      installerInclude.indexOf('OldInstallRenameEligible:'),
    );
    expect(ladder).toContain('"registered-install-missing"');
    expect(ladder).toContain('"install-location-mismatch"');
    expect(ladder).toContain('"ambiguous-dual-registration"');
    expect(ladder).toContain('"install-files-missing"');
    expect(ladder).not.toContain('isUpdated');
    expect(installerInclude).not.toContain('${IfNot} ${isUpdated}');
  });

  test('captures shortcut state before rename and explicitly controls old uninstallers', () => {
    const oldUninstaller = appBuilderPatch.indexOf(
      '!insertmacro customUninstallOldVersion SHELL_CONTEXT',
    );
    const postUninstallHook = appBuilderPatch.indexOf(
      '!insertmacro customAfterUninstallOldVersions',
    );
    // Pristine 24.13.3 runs these hooks before installApplicationFiles; verify
    // against the actual stock template (patches are not applied everywhere).
    const installFiles = stockInstallSection.indexOf('!insertmacro installApplicationFiles');
    const setOutPath = stockInstallSection.indexOf('SetOutPath $INSTDIR');

    expect(appBuilderPatch).toContain(
      'A custom update fast path may rename $INSTDIR in CHECK_APP_RUNNING.',
    );
    expect(appBuilderPatch).toContain('Var /GLOBAL keepShortcuts');
    expect(oldUninstaller).toBeGreaterThan(-1);
    expect(postUninstallHook).toBeGreaterThan(oldUninstaller);
    expect(installFiles).toBeGreaterThan(setOutPath);
    expect(installerInclude).toContain('phase=old-uninstaller-skipped');
    expect(installerInclude).toContain('phase=old-uninstaller-start');
    expect(installerInclude).toContain('phase=old-uninstaller-returned');
    expect(installerInclude).toContain('phase=old-uninstaller-complete');
  });

  test('applies and verifies Defender exclusion only after legacy uninstallers', () => {
    expect(installerInclude).toContain('!macro customAfterUninstallOldVersions');
    expect(installerInclude).toContain('point=post-old-uninstaller');
    expect(installerInclude).toContain(String.raw`$$target = $$env:LOBSTERAI_INSTALL_ROOT;`);
    expect(installerInclude).toContain('before_count=');
    expect(installerInclude).toContain('remove=');
    expect(installerInclude).toContain('after_count=');
    expect(installerInclude).toContain('Remove-MpPreference -ExclusionPath $$targets');
    expect(installerInclude).toContain('phase=old-install-cleanup-scheduled');
    expect(installerInclude).toContain('${If} $lobsterOldInstallRenameStatus == "committed"');
    expect(installerInclude).toContain('target=exact-current-backup');
    expect(installerInclude).not.toContain('target_pattern=$INSTDIR.old');
    expect(installerInclude.indexOf('phase=old-install-cleanup-scheduled')).toBeGreaterThan(
      installerInclude.indexOf('phase=defender-exclusion-rebalance-complete'),
    );
  });

  test('splits embedded package extraction, copying, cache, and size phases', () => {
    expect(appBuilderPatch).toContain('customAppPackageMaterializeStart');
    expect(appBuilderPatch).toContain('customAppPackageMaterializeEnd');
    expect(appBuilderPatch).toContain('customAppPackageExtractStart "staging" "${FILE}"');
    expect(appBuilderPatch).toContain('customAppPackageExtractEnd "staging" "unchecked"');
    expect(appBuilderPatch).toContain('customAppPackageCopyStart');
    expect(appBuilderPatch).toContain('customAppPackageCopyEnd "success"');
    expect(appBuilderPatch).toContain('customAppPackageCopyEnd "error"');
    expect(appBuilderPatch).toContain('customInstallerCacheCopyStart "installer"');
    expect(appBuilderPatch).toContain('customInstallerCacheCopyEnd "installer" "success"');
    expect(appBuilderPatch).toContain('customEstimatedSizeKnown');
    expect(appBuilderPatch).toContain('customEstimatedSizeScanStart');
    expect(appBuilderPatch).toContain('customEstimatedSizeScanEnd "$0"');

    const copyStart = appBuilderPatch.indexOf('customAppPackageCopyStart');
    const clearErrors = appBuilderPatch.indexOf('ClearErrors', copyStart);
    const copyFiles = appBuilderPatch.indexOf('CopyFiles /SILENT', copyStart);
    const copyErrorCheck = appBuilderPatch.indexOf('IfErrors CopyExtract7zaFailed', copyStart);
    expect(clearErrors).toBeGreaterThan(copyStart);
    expect(clearErrors).toBeLessThan(copyFiles);
    expect(copyFiles).toBeLessThan(copyErrorCheck);
  });

  test('rolls a renamed installation back before every controlled failure exit', () => {
    expect(installerInclude).toContain('Function lobsterRollbackOldInstall');
    expect(installerInclude).toContain('phase=old-install-rollback-start');
    expect(installerInclude).toContain('phase=old-install-rollback-complete');
    expect(installerInclude).toContain('phase=old-install-commit-complete');
    expect(installerInclude).toContain('phase=skill-backup-failed-abort');
    expect(installerInclude).toContain('phase=skill-restore-failed');
    expect(installerInclude).toContain('StrCmp $lobsterOldInstallRollbackStatus "success"');
    expect(installerInclude).toContain('!macro customBeforeInstallerQuit REASON');
    expect(appBuilderPatch).toContain('!define MUI_CUSTOMFUNCTION_ABORT');
    expect(appBuilderPatch).toContain('Function .onInstFailed');
    expect(appBuilderPatch).toContain(
      '!insertmacro customBeforeInstallerQuit "payload-copy-aborted"',
    );
    expect(appBuilderPatch).toContain(
      '!insertmacro customBeforeInstallerQuit "web-package-download-cancelled"',
    );

    const commit = installerInclude.indexOf('phase=old-install-commit-complete');
    const cleanup = installerInclude.indexOf('phase=old-install-cleanup-scheduled');
    expect(commit).toBeGreaterThan(-1);
    expect(cleanup).toBeGreaterThan(commit);
  });

  test('salvages user data from the backup tree before scheduling its deletion', () => {
    // 2026-11-13 incident: a user pointed their working directory inside the
    // install directory; the update flow renamed the tree aside and the
    // scheduled Remove-Item took their work with it. Before any cleanup the
    // installer must move top-level entries the new tree does not own back
    // into $INSTDIR, and only a verified "preserved" may reach the deletion.
    const committed = installerInclude.indexOf(
      '${If} $lobsterOldInstallRenameStatus == "committed"',
    );
    const preserveLog = installerInclude.indexOf('phase=user-data-preserve-complete');
    const preserveAbort = installerInclude.indexOf('phase=user-data-preserve-abort');
    expect(committed).toBeGreaterThan(-1);
    expect(preserveLog).toBeGreaterThan(committed);
    expect(preserveLog).toBeLessThan(
      installerInclude.indexOf('LobsterExecHiddenDetached', preserveLog),
    );
    expect(preserveAbort).toBeGreaterThan(preserveLog);
    // The abort block physically follows the cleanup dispatch (it is a jump
    // target inside the committed branch), so ordering is asserted through
    // the gate below, not by byte offsets here.

    // The gate: anything but "preserved" diverts away from the cleanup
    // dispatch (the Remove-Item push) into the fail-closed abort branch.
    const gate = installerInclude.indexOf(
      'StrCmp $lobsterUserDataPreserveStatus "preserved" 0 UserDataPreserveNotClean',
    );
    expect(gate).toBeGreaterThan(preserveLog);
    expect(gate).toBeLessThan(
      installerInclude.indexOf('SetEnvironmentVariable(t "LOBSTERAI_OLD_CLEANUP_PATH"'),
    );

    // Slice to the Quit after the abort's own SetErrorLevel, not the first
    // ${EndIf}: the branch contains an inner ${If} ${Silent} block whose
    // ${EndIf} comes before the exit.
    const abortEnd = installerInclude.indexOf('SetErrorLevel 4', preserveAbort);
    expect(abortEnd).toBeGreaterThan(preserveAbort);
    const abort = installerInclude.slice(
      preserveAbort,
      installerInclude.indexOf('Quit', abortEnd) + 'Quit'.length,
    );
    expect(abort).toContain('SetErrorLevel 4');

    // The helper travels through the hidden launcher with env-var inputs
    // (never interpolated paths) and moves only entries the new tree lacks.
    // The command line is a multi-line continuation string, so all assertions
    // run against the block from the env-var setup through the ToStack call.
    const helperBlock = installerInclude.slice(
      installerInclude.indexOf('LOBSTERAI_PRESERVE_BACKUP'),
      installerInclude.indexOf(
        '!insertmacro LobsterExecHiddenToStack',
        installerInclude.indexOf('LOBSTERAI_PRESERVE_BACKUP'),
      ),
    );
    expect(helperBlock).toContain(
      'Push \'"$lobsterTrustedPowerShellPath" -NoProfile -NonInteractive -Command',
    );
    expect(helperBlock).toContain('if (Test-Path -LiteralPath $$dest) { continue };');
    expect(helperBlock).toContain(
      'Move-Item -LiteralPath $$e.FullName -Destination $$dest -ErrorAction Stop',
    );
    expect(helperBlock).toContain('Get-ChildItem -LiteralPath $$backup -Force -ErrorAction Stop');
    // Enumeration failures must fail the helper, not be swallowed as an empty
    // listing (which would classify every user file as deletable).
    expect(helperBlock).toContain('preserve-enumerate-failed');
    expect(helperBlock).toContain('exit 22');
    expect(helperBlock).toContain('exit 24');

    // The abort dialog tells the user, in Chinese, that their files are in
    // the backup directory instead of vanishing behind a non-zero exit.
    const abortDialog = decodeNsisUnicode(installerInclude.slice(preserveAbort, abortEnd));
    expect(abortDialog).toContain('已原样保留在备份目录中');
    expect(abortDialog).toContain('请手动把需要的文件从备份目录移出');
  });

  test('gates every Windows installer build on applied patches and these contracts', () => {
    // The NSIS fixes live in patches/ and only reach node_modules via
    // patch-package (postinstall). A build machine that pulled a newer patch
    // without reinstalling would ship an installer without the fixes, so
    // dist:win and the web stub-only pass both run the gate first.
    expect(packageScripts['verify:installer-patches']).toBe(
      'node scripts/verify-installer-patches.cjs',
    );
    expect(packageScripts['dist:win'].startsWith('npm run verify:installer-patches && ')).toBe(
      true,
    );
    expect(gateScript).toContain("'--error-on-fail'");
    expect(gateScript).toContain("path.join('tests', 'windowsInstallerContract.test.ts')");
    expect(gateScript).toContain('process.exit(1)');

    const gateCall = webBuildScript.indexOf("'verify-installer-patches.cjs'");
    const builderSpawn = webBuildScript.indexOf('const result = spawnSync(command, args, {');
    expect(gateCall).toBeGreaterThan(-1);
    expect(builderSpawn).toBeGreaterThan(gateCall);
    expect(webBuildScript.slice(gateCall, builderSpawn)).toContain(
      'process.exit(gate.status ?? 1)',
    );
  });

  test('resolves the per-user install dir without a fixed-size struct read', () => {
    // electron-builder#7921: setInstallModePerUser used to fetch
    // SHGetKnownFolderPath(FOLDERID_UserProgramFiles) and read the returned
    // ~100-byte CoTaskMem string as an NSIS_MAX_STRLEN-wide struct (16KB with
    // the 8192-char build), faulting in System.dll+0x1581 on fresh per-user
    // installs whenever the following page was unmapped. The value was
    // discarded anyway (System::Store L restored $0), so the block is gone.
    const macroStart = multiUserTemplate.indexOf('!macro setInstallModePerUser');
    const macroEnd = multiUserTemplate.indexOf('!macroend', macroStart);
    expect(macroStart).toBeGreaterThan(-1);
    const stripComments = (text: string): string =>
      text
        .split(/\r?\n/)
        .filter(line => !/^\s*[#;]/.test(line))
        .join('\n');
    const macroCode = stripComments(multiUserTemplate.slice(macroStart, macroEnd));
    expect(macroCode).not.toContain('SHGetKnownFolderPath');
    expect(macroCode).not.toContain('System::Store');
    expect(macroCode).not.toContain("System::Call '*");
    expect(macroCode).toContain('StrCpy $0 "$LocalAppData\\Programs"');
    expect(macroCode).toContain('StrCpy $INSTDIR "$0\\${APP_FILENAME}"');

    // No fixed-size struct read of a foreign pointer anywhere in the template.
    expect(stripComments(multiUserTemplate)).not.toContain('(&w${NSIS_MAX_STRLEN}');

    expect(appBuilderPatch).toContain('templates/nsis/multiUser.nsh');
    expect(appBuilderPatch).toContain('-      System::Store S');
    expect(appBuilderPatch).toContain("-        System::Call '*$2(&w${NSIS_MAX_STRLEN} .s)'");
  });

  test('does not block silent web installs on a download failure prompt', () => {
    const failureMessage = webPackageTemplate
      .split(/\r?\n/)
      .find(line => line.includes('Messagebox MB_RETRYCANCEL|MB_ICONEXCLAMATION'));

    expect(failureMessage).toContain('/SD IDCANCEL IDRETRY download');
    expect(appBuilderPatch).toContain('/SD IDCANCEL IDRETRY download');
  });

  test('hardens the web download against hangs and fake success', () => {
    // Every inetc transfer carries explicit WinINet timeouts; without them a
    // half-open connection blocks the transfer thread forever and the
    // installer sits at 0% CPU with no way to finish.
    const inetcCalls = webPackageTemplate
      .split(/\r?\n/)
      .filter(line => line.includes('inetc::get'));
    expect(inetcCalls).toHaveLength(2);
    for (const call of inetcCalls) {
      expect(call).toContain('/CONNECTTIMEOUT 30 /RECEIVETIMEOUT 60');
    }

    // Silent installs must never reach the retry dialog: the failure branch
    // retries a bounded number of times under ${Silent} and keeps the dialog
    // in the non-silent branch only.
    const failureBranch = webPackageTemplate.slice(
      webPackageTemplate.indexOf('${elseif} $0 != "OK"'),
      webPackageTemplate.indexOf('ShowWindow $R9 5'),
    );
    const silentGuard = failureBranch.indexOf('${if} ${Silent}');
    const boundedRetry = failureBranch.indexOf('$webDownloadAttempt < 3');
    const interactiveBranch = failureBranch.indexOf('${else}');
    const retryDialog = failureBranch.indexOf('Messagebox MB_RETRYCANCEL');
    expect(silentGuard).toBeGreaterThan(-1);
    expect(boundedRetry).toBeGreaterThan(silentGuard);
    expect(interactiveBranch).toBeGreaterThan(boundedRetry);
    expect(retryDialog).toBeGreaterThan(interactiveBranch);

    // A failed download exits with code 4 (set after the dialog, before the
    // quit hook) so the invoking channel can tell failure from the default
    // Quit code 0; a user cancel exits with the NSIS convention 1.
    const failureExitCode = failureBranch.indexOf('SetErrorLevel 4');
    const failureQuitHook = failureBranch.indexOf(
      '!insertmacro customBeforeInstallerQuit "web-package-download-failed"',
    );
    expect(failureExitCode).toBeGreaterThan(retryDialog);
    expect(failureQuitHook).toBeGreaterThan(failureExitCode);
    const cancelledBranches = webPackageTemplate.split('${if} $0 == "Cancelled"').slice(1);
    expect(cancelledBranches).toHaveLength(2);
    for (const branch of cancelledBranches) {
      expect(branch.indexOf('SetErrorLevel 1')).toBeGreaterThan(-1);
    }

    expect(appBuilderPatch).toContain('/CONNECTTIMEOUT 30 /RECEIVETIMEOUT 60');
    expect(appBuilderPatch).toContain('$webDownloadAttempt < 3');
  });

  test('acquires the web payload before anything destructive runs', () => {
    // Download-first ordering: the payload must be resolved (and verified)
    // before CHECK_APP_RUNNING stops processes and before the old version is
    // uninstalled — a failed download then leaves the previous install
    // intact instead of stranding the user with no app.
    const acquireCall = installSection.indexOf('!insertmacro acquireWebPackage');
    const checkAppRunning = installSection.indexOf('!insertmacro CHECK_APP_RUNNING');
    const uninstallOld = installSection.indexOf('customUninstallOldVersion');
    expect(acquireCall).toBeGreaterThan(-1);
    expect(checkAppRunning).toBeGreaterThan(acquireCall);
    expect(uninstallOld).toBeGreaterThan(acquireCall);

    // The acquire call exists only for web builds.
    const guardIdx = installSection.lastIndexOf('!ifdef APP_PACKAGE_URL', acquireCall);
    expect(guardIdx).toBeGreaterThan(-1);
    expect(installSection.indexOf('!endif', guardIdx)).toBeGreaterThan(acquireCall);

    // installApplicationFiles no longer downloads anything: the only
    // downloadApplicationFiles call site lives inside acquireWebPackage.
    const installFilesStart = installerTemplate.indexOf('!macro installApplicationFiles');
    const installFilesEnd = installerTemplate.indexOf('!macroend', installFilesStart);
    const installFilesBody = installerTemplate.slice(installFilesStart, installFilesEnd);
    expect(installFilesBody).not.toContain('downloadApplicationFiles');
    expect(installFilesBody).not.toContain('StdUtils.GetParameter');
    const acquireMacroStart = webPackageTemplate.indexOf('!macro acquireWebPackage');
    const acquireMacroEnd = webPackageTemplate.indexOf('!macroend', acquireMacroStart);
    const acquireBody = webPackageTemplate.slice(acquireMacroStart, acquireMacroEnd);
    expect(acquireBody).toContain('!insertmacro downloadApplicationFiles');

    expect(appBuilderPatch).toContain('!insertmacro acquireWebPackage');
  });

  test('reuses cached payloads and verifies downloads before extraction', () => {
    const acquireMacroStart = webPackageTemplate.indexOf('!macro acquireWebPackage');
    const acquireMacroEnd = webPackageTemplate.indexOf('!macroend', acquireMacroStart);
    const acquireBody = webPackageTemplate.slice(acquireMacroStart, acquireMacroEnd);

    // Resolution order: sibling package (next to the installer), then the
    // cached payload from a previous install, then the network download.
    const siblingCheck = acquireBody.indexOf('${StdUtils.HashFile} $3 "SHA2-512" "$packageFile"');
    const cacheCheck = acquireBody.indexOf(
      '${StdUtils.HashFile} $3 "SHA2-512" "$LOCALAPPDATA\\${APP_PACKAGE_STORE_FILE}"',
    );
    const download = acquireBody.indexOf('!insertmacro downloadApplicationFiles');
    expect(siblingCheck).toBeGreaterThan(-1);
    expect(cacheCheck).toBeGreaterThan(siblingCheck);
    expect(download).toBeGreaterThan(cacheCheck);

    // The cache probe only runs with a known expected hash — the hash is the
    // version gate, since the store file name is version-less.
    const cacheGuard = acquireBody.indexOf('${if} $webPackageExpectedHash != ""');
    expect(cacheGuard).toBeGreaterThan(-1);
    expect(cacheGuard).toBeLessThan(cacheCheck);

    // A stale sibling package must not block silent installs on a dialog.
    const siblingMismatchDialog = acquireBody
      .split(/\r?\n/)
      .find(line => line.includes('found locally, but checksum'));
    expect(siblingMismatchDialog).toContain('/SD IDOK');

    // Downloaded payloads are hash-verified; a mismatch is fed back into the
    // bounded retry dispatch as a failed attempt and never reaches extraction.
    const downloadMacroStart = webPackageTemplate.indexOf('!macro downloadApplicationFiles');
    const downloadMacroEnd = webPackageTemplate.indexOf('!macroend', downloadMacroStart);
    const downloadBody = webPackageTemplate.slice(downloadMacroStart, downloadMacroEnd);
    const noProxyCall = downloadBody.indexOf('inetc::get /NOPROXY');
    const verify = downloadBody.indexOf(
      '${StdUtils.HashFile} $3 "SHA2-512" "$PLUGINSDIR\\package.7z"',
    );
    const mismatchStatus = downloadBody.indexOf('StrCpy $0 "Checksum Mismatch"');
    const failureDispatch = downloadBody.indexOf('${elseif} $0 != "OK"');
    expect(verify).toBeGreaterThan(noProxyCall);
    expect(mismatchStatus).toBeGreaterThan(verify);
    expect(failureDispatch).toBeGreaterThan(mismatchStatus);
    expect(downloadBody.slice(verify, mismatchStatus)).toContain(
      'Delete "$PLUGINSDIR\\package.7z"',
    );

    // A cache hit must not be moved onto itself — the moveFile copy+delete
    // fallback would destroy the cached payload.
    const installFilesStart = installerTemplate.indexOf('!macro installApplicationFiles');
    const installFilesEnd = installerTemplate.indexOf('!macroend', installFilesStart);
    const installFilesBody = installerTemplate.slice(installFilesStart, installFilesEnd);
    const moveGuard = installFilesBody.indexOf(
      '${if} $packageFile != "$LOCALAPPDATA\\${APP_PACKAGE_STORE_FILE}"',
    );
    const moveCall = installFilesBody.indexOf('!insertmacro moveFile "$packageFile"');
    expect(moveGuard).toBeGreaterThan(-1);
    expect(moveCall).toBeGreaterThan(moveGuard);
    expect(installFilesBody).toContain(
      '!insertmacro customInstallerCacheCopyEnd "package" "reused"',
    );

    // Acquisition and verification are visible in install-timing.log.
    expect(installerInclude).toContain('!macro customWebPackageAcquireStart');
    expect(installerInclude).toContain('!macro customWebPackageAcquireEnd SOURCE');
    expect(installerInclude).toContain('!macro customWebPackageVerifyStart');
    expect(installerInclude).toContain('!macro customWebPackageVerifyEnd RESULT');
    expect(installerInclude).toContain('phase=web-package-acquire-start');
    expect(installerInclude).toContain('phase=web-package-acquire-complete');
    expect(installerInclude).toContain('phase=web-package-verify-complete');
    for (const source of ['"explicit"', '"sibling"', '"cache"', '"download"']) {
      expect(acquireBody).toContain(`!insertmacro customWebPackageAcquireEnd ${source}`);
    }

    expect(appBuilderPatch).toContain('Checksum Mismatch');
    expect(appBuilderPatch).toContain('"package" "reused"');
  });

  test('logs web download boundaries and every installer quit', () => {
    // Both inetc transfers are bracketed by timing hooks, so a timing log
    // whose last line is web-package-download-start means the process died
    // inside the transfer. Before these hooks that window had no logging.
    const proxyStart = webPackageTemplate.indexOf(
      '!insertmacro customWebPackageDownloadStart "proxy"',
    );
    const proxyEnd = webPackageTemplate.indexOf(
      '!insertmacro customWebPackageDownloadEnd "proxy" "$0"',
    );
    const noproxyStart = webPackageTemplate.indexOf(
      '!insertmacro customWebPackageDownloadStart "noproxy"',
    );
    const noproxyEnd = webPackageTemplate.indexOf(
      '!insertmacro customWebPackageDownloadEnd "noproxy" "$0"',
    );
    expect(proxyStart).toBeGreaterThan(-1);
    expect(proxyEnd).toBeGreaterThan(proxyStart);
    expect(noproxyStart).toBeGreaterThan(proxyEnd);
    expect(noproxyEnd).toBeGreaterThan(noproxyStart);

    expect(installerInclude).toContain('!macro customWebPackageDownloadStart MODE');
    expect(installerInclude).toContain('!macro customWebPackageDownloadEnd MODE STATUS');
    expect(installerInclude).toContain('phase=web-package-download-start');
    expect(installerInclude).toContain('phase=web-package-download-exit');

    // customBeforeInstallerQuit writes its own line before the rollback: the
    // rollback returns without logging when no fast-path rename happened,
    // which previously let a silent web-download failure quit without a trace.
    const quitMacroStart = installerInclude.indexOf('!macro customBeforeInstallerQuit REASON');
    const quitMacroEnd = installerInclude.indexOf('!macroend', quitMacroStart);
    const quitMacro = installerInclude.slice(quitMacroStart, quitMacroEnd);
    const quitLog = quitMacro.indexOf('!insertmacro LobsterLogInstallerQuit "${REASON}"');
    const quitRollback = quitMacro.indexOf('customRollbackOldInstall');
    expect(quitLog).toBeGreaterThan(-1);
    expect(quitRollback).toBeGreaterThan(quitLog);
    expect(installerInclude).toContain('phase=installer-quit');
  });

  test('reuses an uploaded web payload without appending another block map', () => {
    expect(differentialUpdateInfoBuilder).toContain(
      'process.env.LOBSTERAI_REUSE_NSIS_WEB_PACKAGE === "1"',
    );
    expect(differentialUpdateInfoBuilder).toContain('footer.readUInt32BE(0)');
    expect(differentialUpdateInfoBuilder).toContain('"reusing existing embedded block map"');
    expect(differentialUpdateInfoBuilder).toContain('hash_1.hashFile)(file)');
    expect(appBuilderPatch).toContain('LOBSTERAI_REUSE_NSIS_WEB_PACKAGE');
  });

  test('terminates the attempt after rename verification rollback', () => {
    const start = installerInclude.indexOf('OldInstallRenameVerificationFailed:');
    const end = installerInclude.indexOf('OldInstallRenameComplete:', start);
    const failure = installerInclude.slice(start, end);

    expect(failure).toContain('!insertmacro customRollbackOldInstall "rename-verification-failed"');
    expect(failure).toContain(
      'StrCmp $lobsterOldInstallRollbackStatus "success" OldInstallRenameVerificationRestored',
    );
    expect(failure).toContain('outcome=recovery-required');
    expect(failure).toContain('outcome=restored');
    expect(failure).toContain('SetErrorLevel 3');
    expect(failure).toContain('SetErrorLevel 2');
    expect(failure.match(/^\s+Quit$/gm)).toHaveLength(2);
    expect(failure).not.toContain('Goto OldInstallRenameComplete');
  });

  test('classifies fresh installs before helpers and keeps existing-install fallbacks', () => {
    const checkStart = installerInclude.indexOf('!macro customCheckAppRunning');
    const checkEnd = installerInclude.indexOf('!macro customUninstallOldVersion', checkStart);
    const check = installerInclude.slice(checkStart, checkEnd);
    const preflight = check.indexOf('!insertmacro DetectFreshOrPossibleExisting');
    const sourceProbe = check.indexOf('phase=legacy-skills-source-preflight');
    const resolver = check.indexOf('!insertmacro ResolveTrustedPowerShell');
    const stop = check.indexOf('!insertmacro stopNextWorkProcesses');
    const backup = check.indexOf('phase=skill-backup-complete');

    expect(preflight).toBeGreaterThan(-1);
    expect(sourceProbe).toBeGreaterThan(preflight);
    expect(resolver).toBeGreaterThan(sourceProbe);
    expect(stop).toBeGreaterThan(resolver);
    expect(backup).toBeGreaterThan(stop);
    expect(check).toContain(
      'StrCmp $lobsterInstallScenario "fresh-install" CustomCheckFreshInstall',
    );
    expect(check).toContain('phase=fresh-install-old-flow-skipped');
    expect(check).toContain('"legacy-not-applicable-fresh-install"');
    expect(check).toContain('"registered-install-missing"');
    expect(check).toContain('"install-location-mismatch"');
    expect(check).toContain('"ambiguous-dual-registration"');
  });

  test('re-kills processes on every stop round and logs survivors on failure', () => {
    const start = installerInclude.indexOf('!macro stopNextWorkProcesses');
    const end = installerInclude.indexOf('!macroend', start);
    const stopMacro = installerInclude.slice(start, end);

    // The kill must live inside the poll loop: a kill-once-then-observe gate
    // loses against slow teardown and respawned processes.
    const loop = stopMacro.indexOf('for ($$i = 0; $$i -lt 30; $$i++)');
    const emptyCheck = stopMacro.indexOf('if ($$procs.Count -eq 0) { exit 0 }');
    const liveness = stopMacro.indexOf('$$exited = $$p.HasExited');
    const kill = stopMacro.indexOf('$$p.Kill()');
    const aliveCheck = stopMacro.indexOf('if ($$alive -eq 0) { exit 0 }');
    const sleep = stopMacro.indexOf('Start-Sleep -Milliseconds 500');
    expect(loop).toBeGreaterThan(-1);
    expect(emptyCheck).toBeGreaterThan(loop);
    expect(liveness).toBeGreaterThan(emptyCheck);
    expect(kill).toBeGreaterThan(liveness);
    expect(aliveCheck).toBeGreaterThan(kill);
    expect(sleep).toBeGreaterThan(aliveCheck);
    expect(stopMacro).toContain('exit 3');

    // Liveness must be decided per process by HasExited (GetExitCodeProcess),
    // never by the enumeration that produced the list: a process in kernel
    // termination stays enumerable while it is already dead, and counting it
    // as a survivor is what failed the gate closed on 2026-11-17.
    expect(stopMacro).not.toContain('Stop-Process -Force -ErrorAction SilentlyContinue');
    expect(stopMacro).toContain(
      'try { $$exited = $$p.HasExited } catch { $$exited = -not (Get-Process -Id $$targetPid -ErrorAction SilentlyContinue) }',
    );

    // A rejected kill (Access denied) is written to the log instead of being
    // swallowed: that verdict is the only way to distinguish a privilege
    // mismatch from slow teardown after the fact.
    expect(stopMacro).toContain('try { $$p.Kill() } catch { $$killError = $$_.Exception.Message }');
    expect(stopMacro).toContain('phase=process-kill-error attempt_id=$$attemptId');
    expect(stopMacro).toContain('error=$$msg');

    // Survivor dump runs only on the exit-3 verdict, receives its inputs via
    // the child environment, and always clears them afterwards.
    expect(stopMacro).toContain('StrCmp $R2 "3" 0 StopNextWorkProcessesLog');
    expect(stopMacro).toContain(
      'SetEnvironmentVariable(t "LOBSTERAI_STOP_LOG_PATH", t "$nextworkAppDataDir\\install-timing.log")',
    );
    expect(stopMacro).toContain(
      'SetEnvironmentVariable(t "LOBSTERAI_STOP_ATTEMPT_ID", t "$lobsterInstallerAttemptId")',
    );
    expect(stopMacro).toContain('SetEnvironmentVariable(t "LOBSTERAI_STOP_LOG_PATH", t "")');
    expect(stopMacro).toContain('SetEnvironmentVariable(t "LOBSTERAI_STOP_ATTEMPT_ID", t "")');
    expect(stopMacro).toContain(
      'phase=process-stop-survivor attempt_id=$$env:LOBSTERAI_STOP_ATTEMPT_ID',
    );
    expect(stopMacro).toContain('name=$$($$p.ProcessName) pid=$$($$p.Id) path=$$fp');
    expect(stopMacro).toContain('phase=process-stop-survivors-logged');

    // Ghost encoding: the dump classifies each survivor by whether its
    // executable path is still readable, and encodes both counts into the
    // exit code (10 * pathless + readable). A readable survivor is a live
    // process and must never be bypassed by the rename probe.
    expect(stopMacro).toContain(
      'if ($$fp -eq \\"unknown\\") { $$pathless++ } else { $$readable++ }',
    );
    expect(stopMacro).toContain('exit (10 * $$pathless + $$readable)');
    const decodeKnown = stopMacro.indexOf('IntOp $2 $1 % 10');
    const decodePathless = stopMacro.indexOf('IntOp $3 $1 / 10');
    const knownGate = stopMacro.indexOf('IntCmp $2 0 0 +2');
    const ghostEligible = stopMacro.indexOf('StrCpy $lobsterTargetProcessesStopGhostEligible "1"');
    expect(decodeKnown).toBeGreaterThan(-1);
    expect(decodePathless).toBeGreaterThan(decodeKnown);
    expect(knownGate).toBeGreaterThan(decodePathless);
    expect(ghostEligible).toBeGreaterThan(knownGate);
    expect(stopMacro).toContain('StrCpy $lobsterTargetProcessesStopGhostEligible "0"');
    expect(stopMacro).toContain('helper_exit=$1 readable=$2 pathless=$3');
  });

  test('ghost-only survivors get a rename probe instead of a dead end', () => {
    const insert = installerInclude.indexOf('!insertmacro stopNextWorkProcesses');
    const stopped = installerInclude.indexOf('TargetProcessesStopped:', insert);
    const gate = installerInclude.slice(insert, stopped);

    // The gate still requires "success"; only a ghost-only verdict (every
    // survivor pathless) is allowed to earn success through the probe.
    const statusCheck = gate.indexOf(
      'StrCmp $lobsterTargetProcessesStopStatus "success" TargetProcessesStopped',
    );
    const eligibleCheck = gate.indexOf(
      'StrCmp $lobsterTargetProcessesStopGhostEligible "1" 0 TargetProcessesStopFailed',
    );
    expect(statusCheck).toBeGreaterThan(-1);
    expect(eligibleCheck).toBeGreaterThan(statusCheck);

    // Probe ordering: capture the original CWD, park outside the tree, then
    // rename the install directory out. Parking uses SetCurrentDirectoryW --
    // never SetOutPath, which would redirect the File extraction below.
    const cwdCapture = gate.indexOf('GetFullPathName $lobsterGhostProbeOriginalCwd "."');
    const park = gate.indexOf('kernel32::SetCurrentDirectoryW(w "$TEMP")i');
    const probeRename = gate.indexOf(
      'kernel32::MoveFileW(w "$INSTDIR", w "$lobsterGhostProbePath") i .r4 ?e',
    );
    expect(cwdCapture).toBeGreaterThan(-1);
    expect(park).toBeGreaterThan(cwdCapture);
    expect(probeRename).toBeGreaterThan(park);
    // No SetOutPath *instruction* in the probe window (the explanatory
    // comment may name it): SetOutPath would redirect the File extraction.
    expect(gate.match(/^[ \t]*SetOutPath\b/m)).toBeNull();

    // A blocked probe rename fails closed. A successful one must restore the
    // directory within the 20 x 500ms budget before reporting success, and a
    // restore that never lands is its own "stranded" status with a named
    // recovery path in the log.
    //
    // The probe rename itself is retried on the same budget: the first
    // attempt fires milliseconds after the kill budget runs out, while the
    // blocker's image section is still being released -- treating that single
    // ERROR_ACCESS_DENIED as a live holder is what produced the 2026-11-17
    // "please reboot" dialog on a machine whose blocker was already dead.
    expect(gate).toContain('LobsterGhostProbeRenameAttempt:');
    expect(gate).toContain(
      'IntOp $lobsterGhostProbeRenameAttempts $lobsterGhostProbeRenameAttempts + 1',
    );
    expect(gate).toContain(
      'IntCmp $lobsterGhostProbeRenameAttempts 20 LobsterGhostProbeHeld LobsterGhostProbeRenameRetry LobsterGhostProbeHeld',
    );
    expect(gate).toContain('LobsterGhostProbeRenameRetry:');
    expect(gate).toContain('StrCpy $lobsterGhostProbeRenameAttempts 0');
    expect(gate).toContain('rename_attempts=$lobsterGhostProbeRenameAttempts');
    expect(gate).toContain(
      'IntCmp $lobsterGhostProbeRestoreAttempts 20 LobsterGhostProbeRestoreStranded',
    );
    expect(gate).toContain('LobsterGhostProbeRestoreSucceeded:');
    expect(gate).toContain(
      'phase=process-stop-ghost-probe attempt_id=$lobsterInstallerAttemptId status=$lobsterGhostProbeStatus',
    );
    expect(gate).toContain(
      'StrCmp $lobsterTargetProcessesStopStatus "success" TargetProcessesStopped',
    );
    expect(gate).toContain('LobsterGhostProbeDirAbsent:');

    // Dialog triage: a locked directory tells the user to restart Windows
    // (retrying cannot clear a kernel-terminating process); a stranded tree
    // also names the recovery folder; the live-survivor path keeps the
    // original close-and-retry wording. Copy is Chinese now -- the raw file
    // carries it as ${U+XXXX} escapes, so decode before asserting.
    const gateDialogs = decodeNsisUnicode(gate);
    expect(gateDialogs).toContain('请先重启 Windows，再运行安装程序。');
    expect(gateDialogs).toContain('恢复目录：$lobsterGhostProbePath');
    expect(gateDialogs).toContain('KoniKoni 仍在运行，旧版本未被替换。');
    expect(gateDialogs).toContain('请先手动退出 KoniKoni（含托盘图标），再运行安装程序。');
    expect(gateDialogs).toContain('有无法结束的 KoniKoni 进程仍占用安装目录，旧版本未被替换。');
    expect(gateDialogs).toContain('详情日志：$nextworkAppDataDir\\install-timing.log');
    expect(gate).toContain('StrCmp $lobsterGhostProbeStatus "failed" 0 +3');
    expect(gate).toContain('StrCmp $lobsterGhostProbeStatus "stranded" 0 +3');

    // Failure logging stays honest about what was touched: untouched unless
    // the probe stranded the tree at the recovery path.
    expect(gate).toContain('action=old-install-untouched ghost_probe=$lobsterGhostProbeStatus');
    expect(gate).toContain(
      'action=old-install-relocated ghost_probe=$lobsterGhostProbeStatus probe_path=$lobsterGhostProbePath',
    );
    expect(gate).toContain('SetErrorLevel 2');
    expect(gate).toContain('Quit');
  });

  test('probes the install directory instead of trusting a stuck retry dialog', () => {
    // Field report (2026-11-05): an update stalled on "NextWork 无法关闭。
    // 请手动关闭它，然后单击重试以继续。" while nothing actually held the tree.
    // Both remaining sources of that dialog -- the legacy uninstaller budget in
    // installUtil.nsh and the payload copy budget in extractAppPackage.nsh --
    // now ask the directory itself before asking the user.
    expect(installerInclude).toContain('Function lobsterProbeDirectoryLock');
    expect(installerInclude).toContain('!macro LobsterProbeDirectoryLock DIR');

    const probeStart = installerInclude.indexOf('Function lobsterProbeDirectoryLock');
    const probeEnd = installerInclude.indexOf('FunctionEnd', probeStart);
    const probe = installerInclude.slice(probeStart, probeEnd);

    // MoveFileW is the operation the install needs, so its return value is the
    // verdict: nonzero = success, zero = still held. ?e is only trustworthy on
    // failure, so the status must never be derived from the error code.
    expect(probe).toContain('kernel32::MoveFileW(w "$R1", w "$lobsterProbeLockPath") i .R4 ?e');
    expect(probe).toContain(
      'IntCmp $R4 0 LobsterProbeHeld LobsterProbeRestore LobsterProbeRestore',
    );
    expect(probe).toContain('StrCpy $lobsterProbeLockStatus "holder"');
    expect(probe).toContain('StrCpy $lobsterProbeLockStatus "no-holder"');
    expect(probe).toContain('StrCpy $lobsterProbeLockStatus "stranded"');
    expect(probe).toContain('StrCpy $lobsterProbeLockStatus "absent"');
    expect(probe).toContain('StrCpy $lobsterProbeLockStatus "not-run"');
    // A failed restore keeps counting to a bounded budget, then names the
    // folder it parked the tree in.
    expect(probe).toContain(
      'IntCmp $lobsterProbeLockRestoreAttempts 20 LobsterProbeStranded LobsterProbeRestoreSleep LobsterProbeStranded',
    );
    // Registry InstallLocation values can carry a trailing backslash, which
    // GetFullPathName keeps; "$dir\\.lockprobe..." would be an invalid path and
    // the probe would report a phantom holder. Trim it, but never a bare root.
    expect(probe).toContain(
      'IntCmp $R3 3 LobsterProbeTrimmed LobsterProbeTrimmed LobsterProbeTrimCut',
    );
    // "dir\\*.*" answers for an empty directory too, unlike a bare path.
    expect(probe).toContain('IfFileExists "$R1\\*.*" 0 LobsterProbeAbsent');
    // A current directory inside the tree would block the rename on our own
    // account; park it and put it back on every exit path.
    expect(probe).toContain('GetFullPathName $lobsterProbeLockOriginalCwd "."');
    expect(probe).toContain('kernel32::SetCurrentDirectoryW(w "$TEMP")i');
    expect(probe).toContain('kernel32::SetCurrentDirectoryW(w "$lobsterProbeLockOriginalCwd")i');

    // The probe must not use SetOutPath: it redirects the File extractions.
    expect(probe.match(/^[ \t]*SetOutPath\b/m)).toBeNull();
  });

  test('a free install directory lets the update continue past a dead legacy uninstaller', () => {
    // Six automatic attempts failed, but the old tree is gone or free: the
    // uninstaller failed on its own account. Retrying forever and telling the
    // user to close an app that is already closed is the reported bug.
    expect(installerInclude).toContain('!macro customOldUninstallerBlocked');
    expect(appBuilderPatch).toContain('!ifmacrodef customOldUninstallerBlocked');
    expect(appBuilderPatch).toContain('!insertmacro customOldUninstallerBlocked');

    // The hook runs before the stock dialog, and only a positive verdict
    // overrides the failure -- an unset verdict must fall back to stock.
    const hook = appBuilderPatch.indexOf('!insertmacro customOldUninstallerBlocked');
    const stockDialog = appBuilderPatch.indexOf(
      'MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY OneMoreAttempt',
    );
    expect(hook).toBeGreaterThan(-1);
    expect(stockDialog).toBeGreaterThan(hook);
    expect(appBuilderPatch).toContain('${if} $lobsterOldUninstallerBlockProbe != ""');
    expect(appBuilderPatch).toContain('${if} $lobsterOldUninstallerBlockProbe == "proceed"');
    // A proceed verdict is carried by $R0 alone, and the log write above must
    // not leave NSIS' error flag looking like a failed launch.
    expect(appBuilderPatch).toContain('StrCpy $R0 0');
    expect(appBuilderPatch).toContain('ClearErrors');

    const macroStart = installerInclude.indexOf('!macro customOldUninstallerBlocked');
    const macroEnd = installerInclude.indexOf('!macroend', macroStart);
    const macro = installerInclude.slice(macroStart, macroEnd);
    expect(macro).toContain('!insertmacro LobsterProbeDirectoryLock "$installationDir"');
    expect(macro).toContain('StrCpy $lobsterOldUninstallerBlockProbe "proceed"');
    expect(macro).toContain('StrCpy $lobsterOldUninstallerBlockProbe "blocked"');
    expect(macro).toContain(
      'phase=old-uninstaller-blocked attempt_id=$lobsterInstallerAttemptId install_dir=$installationDir probe=$lobsterProbeLockStatus',
    );
    // Only the two "nothing holds it" verdicts let the install continue.
    expect(macro).toContain(
      'StrCmp $lobsterProbeLockStatus "absent" LobsterOldUninstallerBlockProceed',
    );
    expect(macro).toContain(
      'StrCmp $lobsterProbeLockStatus "no-holder" LobsterOldUninstallerBlockProceed',
    );
    expect(macro).toContain(
      'StrCmp $lobsterProbeLockStatus "holder" LobsterOldUninstallerBlockHolder',
    );

    const dialogs = decodeNsisUnicode(macro);
    expect(dialogs).toContain('更新已停止：KoniKoni 仍在占用安装目录，旧版本未能完成卸载。');
    expect(dialogs).toContain('恢复目录：$lobsterProbeLockPath');
    expect(dialogs).toContain('详情日志：$nextworkAppDataDir\\install-timing.log');
  });

  test('a stuck payload copy asks before destroying the install tree', () => {
    // Stock: after five failed CopyFiles attempts the dialog defaults to
    // RETRY (/SD IDRETRY), and every answer -- the silent default included --
    // falls into Nsis7z::Extract, which overwrites files non-atomically and
    // ignores errors. A silent channel install therefore never stops; it just
    // ruins the tree quietly.
    expect(installerInclude).toContain('!macro customPayloadCopyBlocked');
    expect(appBuilderPatch).toContain('!ifmacrodef customPayloadCopyBlocked');
    expect(appBuilderPatch).toContain('!insertmacro customPayloadCopyBlocked');

    const hook = appBuilderPatch.indexOf('!insertmacro customPayloadCopyBlocked');
    const stockDialog = appBuilderPatch.indexOf(
      'MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDRETRY IDCANCEL AbortExtract7za',
    );
    expect(hook).toBeGreaterThan(-1);
    expect(stockDialog).toBeGreaterThan(hook);
    // Retry hands the copy loop a fresh automatic budget; cancel leaves through
    // the normal abort path, which rolls the old install back.
    expect(appBuilderPatch).toContain('StrCmp $lobsterPayloadCopyChoice "retry" RetryExtract7za');
    expect(appBuilderPatch).toContain('StrCmp $lobsterPayloadCopyChoice "cancel" AbortExtract7za');
    // The stock non-atomic fallback must stay unreachable from the hook path.
    const macroStart = installerInclude.indexOf('!macro customPayloadCopyBlocked');
    const macroEnd = installerInclude.indexOf('!macroend', macroStart);
    const macro = installerInclude.slice(macroStart, macroEnd);
    expect(macro).toContain('!insertmacro LobsterProbeDirectoryLock "$OUTDIR"');
    expect(macro).toContain('StrCpy $lobsterPayloadCopyChoice "cancel"');
    expect(macro).toContain('StrCpy $lobsterPayloadCopyChoice "retry"');
    expect(macro).toContain('StrCpy $R1 0');
    expect(macro).toContain(
      'phase=payload-copy-blocked attempt_id=$lobsterInstallerAttemptId target=$OUTDIR probe=$lobsterProbeLockStatus',
    );
    expect(macro).toContain(
      'phase=payload-copy-decision attempt_id=$lobsterInstallerAttemptId choice=$lobsterPayloadCopyChoice',
    );
    // The silent default is CANCEL here: silence must never pick the
    // destructive branch.
    expect(macro).toContain('/SD IDCANCEL IDRETRY LobsterPayloadCopyRetry');

    const dialogs = decodeNsisUnicode(macro);
    expect(dialogs).toContain('更新文件写入失败：安装目录仍被其他程序占用，旧版本尚未被替换。');
    expect(dialogs).toContain(
      '更新文件写入失败：安装目录没有被其他程序占用，可能是磁盘空间不足或被安全软件拦截。',
    );
  });

  test('a blocked old uninstaller reports failure without repeating itself in English', () => {
    // handleUninstallResult returns as soon as customUnInstallCheck is defined,
    // so the custom implementation owns the whole tail: the exit code must
    // still be 2 or the updater believes the update succeeded.
    expect(installerInclude).toContain('!macro customUnInstallCheck');
    expect(installerInclude).toContain('!macro customUnInstallCheckCurrentUser');

    const fnStart = installerInclude.indexOf('Function lobsterOldUninstallerFailureExit');
    const fnEnd = installerInclude.indexOf('FunctionEnd', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    const fn = installerInclude.slice(fnStart, fnEnd);
    expect(fn).toContain(
      'StrCmp $lobsterOldUninstallerBlockProbe "blocked" LobsterUninstallFailureBlocked',
    );
    expect(fn).toContain('MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0" /SD IDOK');
    expect(fn).toContain('SetErrorLevel 2');
    expect(fn).toContain('Quit');
    // "Could not launch the uninstaller at all" keeps the stock dialog-free path.
    expect(fn).toContain('IfErrors 0 LobsterUninstallFailureCheck');
  });

  test('treats only an enumerably empty target as fresh', () => {
    expect(classifyFreshTarget({ hasRegistrationEvidence: false, entries: [] })).toBe(
      'fresh-install',
    );
    expect(
      classifyFreshTarget({
        hasRegistrationEvidence: false,
        entries: ['.', '..'],
      }),
    ).toBe('fresh-install');
    expect(
      classifyFreshTarget({
        hasRegistrationEvidence: false,
        entries: ['.', '..', 'leftover'],
      }),
    ).toBe('possible-existing');
    expect(
      classifyFreshTarget({
        hasRegistrationEvidence: true,
        entries: [],
      }),
    ).toBe('possible-existing');
    expect(
      classifyFreshTarget({
        hasRegistrationEvidence: false,
        enumerationError: 2,
      }),
    ).toBe('fresh-install');
    expect(
      classifyFreshTarget({
        hasRegistrationEvidence: false,
        enumerationError: 3,
      }),
    ).toBe('fresh-install');
    expect(
      classifyFreshTarget({
        hasRegistrationEvidence: false,
        enumerationError: 18,
      }),
    ).toBe('fresh-install');
    expect(
      classifyFreshTarget({
        hasRegistrationEvidence: false,
        enumerationError: 5,
      }),
    ).toBe('possible-existing');

    // The enumeration runs through the System plug-in so the terminating
    // Win32 error is captured in the same call (?e). NSIS FindNext plus a
    // separate GetLastError read a stale value, never saw
    // ERROR_NO_MORE_FILES and classified every install as possible-existing
    // (field logs 2026-08-20..09-02: 46 of 46 preflights).
    const start = installerInclude.indexOf('!macro DetectFreshOrPossibleExisting');
    const end = installerInclude.indexOf('!macroend', start);
    const detector = installerInclude.slice(start, end);
    expect(detector).toContain(String.raw`kernel32::FindFirstFileW(w "$INSTDIR\*", p r6) p .r4 ?e`);
    expect(detector).toContain(String.raw`kernel32::FindNextFileW(p r4, p r6) i .r0 ?e`);
    expect(detector).toContain('StrCmp $5 "."');
    expect(detector).toContain('StrCmp $5 ".."');
    expect(detector).toContain('IntCmp $5 2 LobsterInstallPreflightFresh');
    expect(detector).toContain('IntCmp $5 3 LobsterInstallPreflightFresh');
    expect(detector).toContain('IntCmp $5 18 LobsterInstallPreflightFresh');
    expect(detector).toContain('System::Free $6');
    expect(detector).not.toContain('FindNext $4 $5');
    expect(detector).not.toContain('kernel32::GetLastError()');
    expect(detector).not.toContain('IfFileExists "$INSTDIR\\*"');
    expect(detector).not.toContain('IfFileExists "$INSTDIR\\*.*"');
  });

  test('resolves PowerShell and tar only from trusted absolute system paths', () => {
    expect(installerInclude).toContain(
      String.raw`$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe`,
    );
    expect(installerInclude).toContain(
      String.raw`$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe`,
    );
    expect(installerInclude).toContain(String.raw`$WINDIR\Sysnative\tar.exe`);
    expect(installerInclude).toContain(String.raw`$WINDIR\System32\tar.exe`);
    expect(installerInclude).toContain(String.raw`Push '"$lobsterTrustedTarPath" -xf`);
    expect(installerInclude).not.toMatch(
      /(?:nsExec::\w+|Exec|Push)\s+['"][^'"\n]*\bpowershell(?:\.exe)?\b/i,
    );
    expect(installerInclude).not.toContain(String.raw`$SYSDIR\tar.exe`);

    // Every interpreted helper command line is pushed for the hidden launcher
    // and names only the resolved absolute PowerShell path; inputs travel
    // through the child environment, never through string interpolation.
    const interpretedCommands = installerInclude
      .split('\n')
      .filter(line => /^\s*Push\s+'.*-Command/.test(line));
    expect(interpretedCommands.length).toBeGreaterThan(0);
    for (const command of interpretedCommands) {
      expect(command).toContain('$lobsterTrustedPowerShellPath');
      expect(command).not.toMatch(/\$(?:INSTDIR|APPDATA|lobsterOldInstall\w*)/);
    }
  });

  test('rebalances Defender exclusions in one helper launch', () => {
    // Trim (install-scope root + legacy SKILLs entry) always runs; the
    // permanent re-add is gated by /NoDefenderExclusion through the child
    // environment, so the opt-out keeps removing without ever adding.
    const start = installerInclude.indexOf(
      '; -- Rebalance Defender exclusions now that extraction is done --',
    );
    expect(start).toBeGreaterThan(-1);
    const rebalance = installerInclude.slice(
      start,
      installerInclude.indexOf('phase=defender-exclusion-rebalance-complete', start),
    );
    expect(rebalance).toContain('${GetOptions} $R9 "/NoDefenderExclusion" $R8');
    expect(rebalance).toContain(
      'SetEnvironmentVariable(t "LOBSTERAI_DEFENDER_ADD_PERMANENT", t "$R7")',
    );
    expect(rebalance).toContain(
      'SetEnvironmentVariable(t "LOBSTERAI_DEFENDER_ADD_PERMANENT", t "")',
    );
    expect(rebalance).toContain(
      'Remove-MpPreference -ExclusionPath $$trimTargets -ErrorAction SilentlyContinue',
    );
    expect(rebalance).toContain(
      String.raw`if ($$env:LOBSTERAI_DEFENDER_ADD_PERMANENT -ne \"1\") { $$permanent = \"skipped:opt-out\" }`,
    );
    expect(rebalance).toContain('Add-MpPreference -ExclusionPath $$addTargets -ErrorAction Stop');
    for (const entry of [
      String.raw`resources\cfmind\"`,
      String.raw`resources\python-win\"`,
      String.raw`resources\app.asar.unpacked\"`,
      String.raw`resources\app.asar\"`,
      String.raw`resources\win-resources.tar\"`,
      String.raw`resources\SKILLs\"`,
    ]) {
      expect(rebalance).toContain(entry);
    }
    expect(rebalance.match(/!insertmacro LobsterExecHiddenToStack/g)).toHaveLength(1);
    expect(installerInclude).toContain('permanent_requested=$R7');
    expect(installerInclude).not.toContain('phase=defender-exclusion-trim-complete');
    expect(installerInclude).not.toContain('phase=defender-exclusion-permanent-complete');
  });

  test('uses typed helper outcomes and a marker-backed ten-minute watchdog', () => {
    const watchdogStart = installerInclude.indexOf('LOBSTERAI_WATCHDOG_MARKER_PATH');
    const watchdogEnd = installerInclude.indexOf('TarExtractVerify:', watchdogStart);
    const watchdog = installerInclude.slice(watchdogStart, watchdogEnd);

    expect(installerInclude).toContain('"process-start-blocked"');
    expect(installerInclude).toContain('"numeric-exit-code"');
    expect(installerInclude).toContain('"legacy-helper-launch-failed"');
    expect(watchdog).toContain('WaitForExit(600000)');
    expect(watchdog).toContain('WaitForExit(30000)');
    expect(watchdog).toContain('"process-timeout"');
    expect(watchdog).toContain('"process-termination-failed"');
    expect(watchdog).toContain('LOBSTERAI_WATCHDOG_TIMEOUT');
    expect(watchdog).toContain('LOBSTERAI_WATCHDOG_TERMINATION_FAILED');
    expect(watchdog).toContain('function Write-LobsterWatchdogMarker');
    expect(watchdog).toContain('LOBSTERAI_WATCHDOG_MARKER_WRITE_FAILED:');
    expect(watchdog.match(/Set-Content -LiteralPath \$\$marker/g)).toHaveLength(1);
    expect(watchdog.indexOf('StrCmp $R2 "error"')).toBeLessThan(watchdog.indexOf('IntCmp $R2 0'));
    expect(watchdog).toContain('StrCmp $R2 "126" TarExtractTerminationFailed');
    expect(watchdog.indexOf('StrCmp $R2 "126" TarExtractTerminationFailed')).toBeLessThan(
      watchdog.indexOf('StrCmp $R4 "process-termination-failed" TarExtractTerminationFailed'),
    );
    expect(watchdog).toContain('StrCmp $R4 "process-timeout" 0 TarExtractNumericResult');
    expect(watchdog).toContain('StrCmp $R2 "124" TarExtractTimeout');
  });

  test('requires complete OpenClaw bundle assets, Skills, and Python before committing an installation', () => {
    const extractVerifyStart = installerInclude.indexOf('TarExtractVerify:');
    const extractVerifyEnd = installerInclude.indexOf(
      'TarExtractProcessFailed:',
      extractVerifyStart,
    );
    const extractVerify = installerInclude.slice(extractVerifyStart, extractVerifyEnd);
    expect(extractVerify).toContain('TarExtractVerifyBundleAssets:');
    expect(extractVerify).toContain(String.raw`resources\cfmind\web-tree-sitter.wasm`);
    expect(extractVerify).toContain('TarExtractVerifySkills:');
    expect(extractVerify).toContain(String.raw`resources\SKILLs\*.*`);
    expect(extractVerify).toContain(String.raw`resources\python-win\python.exe`);
    expect(extractVerify).toContain(String.raw`resources\python-win\python3.exe`);
    expect(extractVerify).toContain('TarExtractRequiredResourceMissing:');

    const prevalidateStart = installerInclude.indexOf('NewInstallPrevalidateBundleAssets:');
    const prevalidateEnd = installerInclude.indexOf(
      'NewInstallPrevalidateSucceeded:',
      prevalidateStart,
    );
    const prevalidate = installerInclude.slice(prevalidateStart, prevalidateEnd);
    expect(prevalidate).toContain('NewInstallPrevalidateBundleAssets:');
    expect(prevalidate).toContain(String.raw`resources\cfmind\web-tree-sitter.wasm`);
    expect(prevalidate).toContain(String.raw`resources\SKILLs\*.*`);
    expect(prevalidate).toContain(String.raw`resources\python-win\python.exe`);
    expect(prevalidate).toContain(String.raw`resources\python-win\python3.exe`);
  });

  test('binds Skills backup and restore to the current attempt manifest', () => {
    expect(installerInclude).toContain('backup-manifest.json');
    expect(installerInclude).toContain('schemaVersion = 1');
    expect(installerInclude).toContain('attemptId = $$attempt');
    expect(installerInclude).toContain('source = $$src');
    expect(installerInclude).toContain('oldVersion = $$oldVer');
    expect(installerInclude).toContain('skills = @($$userSkills.Name');
    expect(installerInclude).toContain('directories = $$directories');
    expect(installerInclude).toContain('files = $$files');
    expect(installerInclude).toContain('statistics = [ordered]@{');
    expect(installerInclude).toContain('Get-FileHash -LiteralPath');
    expect(installerInclude).toContain('$$verified.validation.status = \\"verified\\"');
    expect(installerInclude).toContain(
      'StrCmp $lobsterLegacySkillsStatus "legacy-backup-succeeded" 0 SkipSkillRestore',
    );
    expect(installerInclude).toContain('if ($$manifest.attemptId -ne $$attempt)');
    expect(installerInclude).toContain('if ($$manifest.source -ne $$source)');
    expect(installerInclude).toContain(String.raw`skills-backup\$lobsterInstallerAttemptId`);
    expect(installerInclude).not.toContain(String.raw`skills-backup\*.*`);

    const restoreStart = installerInclude.indexOf(
      'StrCmp $lobsterLegacySkillsStatus "legacy-backup-succeeded" 0 SkipSkillRestore',
    );
    const restoreEnd = installerInclude.indexOf('SkipSkillRestore:', restoreStart);
    const restore = installerInclude.slice(restoreStart, restoreEnd);
    expect(restore).toContain(
      'IfFileExists "$nextworkAppDataDir\\skills-backup\\$lobsterInstallerAttemptId\\backup-manifest.json" SkillRestoreAttemptBackupReady',
    );
    expect(restore).toContain('"legacy-restore-backup-missing"');
    expect(restore).toContain('Write-Output (\\"name-conflict:\\"');
    expect(restore).toContain('exit 20');
    expect(restore).toContain('"legacy-restore-name-conflict"');
    expect(restore).toContain('phase=skill-restore-conflict-preserved');
    expect(restore).toContain('phase=skill-restore-degraded');
    expect(restore.indexOf('$$conflicts = @(')).toBeLessThan(
      restore.indexOf('Remove-Item -LiteralPath $$backup'),
    );
  });

  test('drives Skills backup state from helper exit codes, never stdout text', () => {
    const defines: Record<string, string> = {};
    for (const match of installerInclude.matchAll(
      /!define (LOBSTER_SKILL_BACKUP_EXIT_\w+) "(\d+)"/g,
    )) {
      defines[match[1]] = match[2];
    }
    expect(defines).toEqual({
      LOBSTER_SKILL_BACKUP_EXIT_VERIFIED: '0',
      LOBSTER_SKILL_BACKUP_EXIT_INSPECT_FAILED: '10',
      LOBSTER_SKILL_BACKUP_EXIT_COPY_FAILED: '11',
      LOBSTER_SKILL_BACKUP_EXIT_VERIFY_FAILED: '12',
      LOBSTER_SKILL_BACKUP_EXIT_NO_USER_SKILLS: '13',
    });
    expect(new Set(Object.values(defines)).size).toBe(Object.keys(defines).length);

    // The helper exits and the NSIS status mapping both use the named codes,
    // so the protocol has a single source of truth.
    for (const name of Object.keys(defines)) {
      expect(installerInclude).toContain(`exit \${${name}}`);
      expect(installerInclude).toContain(`StrCmp $R2 "\${${name}}"`);
    }

    // stdout must never drive control flow: ExecToStack returns the helper
    // output with its trailing CRLF, so an exact text comparison silently
    // fails (the 2026.7.23 spurious legacy-restore-backup-missing bug).
    expect(installerInclude).not.toMatch(/StrCmp \$1 "legacy-/);
  });

  test('retries transient skill backup failures and records the failing skill', () => {
    expect(installerInclude).toContain('foreach ($$copyAttempt in 1..3)');
    expect(installerInclude).toContain('Start-Sleep -Milliseconds (500 * $$copyAttempt)');
    expect(installerInclude).toContain('if ($$null -ne $$copyError) { throw $$copyError }');
    expect(installerInclude).toContain(
      'legacy-backup-failed phase=\\" + $$phase + \\" skill=\\" + $$currentSkill + \\" error=\\" + $$errorText',
    );
    expect(installerInclude).toContain(
      '$$legacyBundled = @(\\"qwen-image\\", \\"technology-search\\")',
    );
  });

  test('re-checks the attempt manifest after a verified backup before replacing the old install', () => {
    const backupComplete = installerInclude.indexOf('phase=skill-backup-complete');
    const postcheck = installerInclude.indexOf(
      'IfFileExists "$nextworkAppDataDir\\skills-backup\\$lobsterInstallerAttemptId\\backup-manifest.json" SkillBackupValidated',
    );
    const postcheckLog = installerInclude.indexOf('phase=skill-backup-manifest-postcheck-missing');
    const failedAbort = installerInclude.indexOf('SkillBackupFailedAbort:');
    const swapStart = installerInclude.indexOf('phase=old-install-rename-start');

    expect(backupComplete).toBeGreaterThan(-1);
    expect(postcheck).toBeGreaterThan(backupComplete);
    expect(postcheck).toBeLessThan(swapStart);
    expect(postcheckLog).toBeGreaterThan(postcheck);
    expect(postcheckLog).toBeLessThan(failedAbort);
    // A missing manifest downgrades to the existing fail-closed abort path
    // while the old install is still intact.
    expect(installerInclude.slice(postcheck, failedAbort)).toContain(
      'StrCpy $lobsterLegacySkillsStatus "legacy-backup-verify-failed"',
    );
  });

  test('isolates degraded restore outcomes from the name-conflict branch', () => {
    const failurePreserved = installerInclude.indexOf('SkillRestoreFailurePreserved:');
    const conflictLabel = installerInclude.indexOf(
      'SkillRestoreConflictPreserved:',
      failurePreserved,
    );
    expect(failurePreserved).toBeGreaterThan(-1);
    expect(conflictLabel).toBeGreaterThan(failurePreserved);
    const degraded = installerInclude.slice(failurePreserved, conflictLabel);

    // Both degraded paths end at the shared terminal label instead of
    // falling through into the conflict branch.
    expect(degraded.match(/Goto SkillRestoreValidated/g)).toHaveLength(2);
    const instructions = degraded
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.length > 0 && !line.startsWith(';'));
    expect(instructions[instructions.length - 1]).toBe('Goto SkillRestoreValidated');

    // Only restore exit code 20 may enter the conflict branch.
    expect(installerInclude).toContain('StrCmp $R2 "20" SkillRestoreConflictPreserved');
    expect(installerInclude.match(/SkillRestoreConflictPreserved/g)).toHaveLength(2);

    // The degraded dialog states exactly what survives: a missing backup is
    // reported as missing, a preserved backup with its on-disk path.
    expect(degraded).toContain('action=continue-with-attempt-backup-preserved');
    expect(degraded).toContain('action=continue-no-backup-found');
    expect(degraded).toContain(
      'The recovery backup was preserved at $nextworkAppDataDir\\skills-backup\\$lobsterInstallerAttemptId',
    );
    expect(degraded).not.toContain('was not deleted');
  });

  test('appends attempt-correlated logs and records conservative provenance', () => {
    const initStart = installerInclude.indexOf('!macro customInit');
    const initEnd = installerInclude.indexOf('!macroend', initStart);
    const init = installerInclude.slice(initStart, initEnd);
    expect(installerInclude).toContain("System::Call 'ole32::CoCreateGuid(g .s)'");
    expect(installerInclude).toContain('RequestExecutionLevel admin');
    expect(init).toContain('!insertmacro EnsureInstallerAttemptId');
    expect(init.indexOf('!insertmacro EnsureInstallerAttemptId')).toBeLessThan(
      init.indexOf('FileOpen $9'),
    );
    expect(init).toContain('FileOpen $9 "$nextworkAppDataDir\\install-timing.log" a');
    expect(init).toContain('FileSeek $9 0 END');
    expect(init).not.toContain('FileOpen $9 "$nextworkAppDataDir\\install-timing.log" w');
    expect(init).toContain('StrCpy $lobsterInvocationSource "unknown"');
    expect(init).toContain('${If} ${isUpdated}');
    expect(init).toContain('${AndIf} ${isForceRun}');
    expect(init).toContain('StrCpy $lobsterInvocationSource "app-update"');
    expect(init).toContain('launcher_fallback=$lobsterLauncherFallback');

    const phaseWrites = installerInclude
      .split('\n')
      .filter(line => /FileWrite .*phase=/.test(line));
    expect(phaseWrites.length).toBeGreaterThan(0);
    for (const phaseWrite of phaseWrites) {
      expect(phaseWrite).toContain('attempt_id=');
    }
  });

  test('aborts failed extraction and never treats recovery artifacts as success', () => {
    const failure = installerInclude.slice(
      installerInclude.indexOf('TarExtractFailed:'),
      installerInclude.indexOf('TarExtractDone:'),
    );

    expect(failure).toContain('!insertmacro customRollbackOldInstall "resource-extraction-failed"');
    expect(failure).toContain('SetErrorLevel 3');
    expect(failure).toContain('Quit');
    expect(installerInclude).toContain(
      'IfFileExists "$INSTDIR\\resources\\cfmind\\gateway-bundle.mjs"',
    );
    expect(installerInclude).not.toContain('runtime-and-recovery-artifacts-missing');
    expect(installerInclude).not.toContain('retry the extraction automatically');
    expect(installerInclude.indexOf('TarExtractSucceeded:')).toBeLessThan(
      installerInclude.indexOf('Delete "$INSTDIR\\resources\\win-resources.tar"'),
    );
    expect(installerInclude).toContain('Recovery files (if any):');
    expect(installerInclude).not.toContain('Previous files (if staged):');
  });

  test('relaunches a verified old app only for interactive update intent', () => {
    const start = installerInclude.indexOf('Function lobsterTryRelaunchOldApp');
    const end = installerInclude.indexOf('FunctionEnd', start);
    const relaunch = installerInclude.slice(start, end);

    expect(relaunch).toContain('${StdUtils.TestParameter} $0 "updated"');
    expect(relaunch).toContain('${StdUtils.TestParameter} $0 "force-run"');
    expect(relaunch).toContain('IfSilent 0 LobsterOldAppRelaunchInteractive');
    expect(relaunch).toContain('StrCmp $lobsterTargetProcessesStopStatus "success"');
    expect(installerInclude).toContain(
      'StrCpy $lobsterOldAppAsarPath "$INSTDIR\\resources\\app.asar"',
    );
    expect(relaunch).toContain('$lobsterOldAppAsarPath');
    expect(relaunch).toContain('IntOp $1 $0 & 0x410');
    expect(relaunch).toContain(
      '${StdUtils.ExecShellAsUser} $0 "$lobsterOldAppExecutablePath" "open" ""',
    );
    expect(relaunch).toContain('StrCmp $0 "0" LobsterOldAppRelaunchSucceeded');
    expect(relaunch).toContain('"old-app-relaunch-failed"');
    expect(installerInclude).toContain(
      'StrCmp $lobsterOldInstallRollbackStatus "success" 0 LobsterRollbackDone',
    );
  });

  test('preserves userData on uninstall by default', () => {
    expect(electronBuilderConfig.nsis?.deleteAppDataOnUninstall).toBe(false);
  });

  test('declares the installer DPI-aware so high-DPI icons and text stay crisp', () => {
    // electron-builder's template never emits a dpiAware manifest element, so
    // Windows bitmap-scales the whole wizard on 125%-200% displays and the
    // title-bar/header icons render blurry. The attribute is global, so it
    // must come from customHeader (file scope of installer.nsi), not from a
    // section or function, and it must be emitted for the uninstaller pass
    // too, i.e. outside any BUILD_UNINSTALLER guard.
    expect(rootInstallerTemplate).toContain('!insertmacro customHeader');
    expect(installerInclude.match(/^\s*ManifestDPIAware\b/gm)?.length).toBe(1);
    const headerStart = installerInclude.indexOf('!macro customHeader');
    const header = installerInclude.slice(
      headerStart,
      installerInclude.indexOf('!macroend', headerStart),
    );
    expect(header).toContain('ManifestDPIAware true');
    const afterUninstallerGuard = header.slice(header.indexOf('!endif'));
    expect(afterUninstallerGuard).toContain('ManifestDPIAware true');
  });

  test('replaces the bitmap-strike CJK fonts pinned by the NSIS language files', () => {
    // NSIS's SimpChinese/TradChinese/Japanese/Korean .nlf files set the dialog
    // font to SimSun/PMingLiU/MS PGothic/Gulim 9pt. GDI draws those from their
    // embedded bitmap strikes with no anti-aliasing, so every label on the
    // Chinese wizard is jagged. SetFont /LANG is a file-scope attribute and
    // LANG_* only exists once addLangs has run, so the overrides must live in
    // customHeader (inserted after addLangs) and outside the BUILD_UNINSTALLER
    // guard so the uninstaller dialogs get them too.
    const addLangs = rootInstallerTemplate.indexOf('!insertmacro addLangs');
    expect(addLangs).toBeGreaterThan(-1);
    expect(rootInstallerTemplate.indexOf('!insertmacro customHeader')).toBeGreaterThan(addLangs);

    const headerStart = installerInclude.indexOf('!macro customHeader');
    const header = installerInclude.slice(
      headerStart,
      installerInclude.indexOf('!macroend', headerStart),
    );
    const afterUninstallerGuard = header.slice(header.indexOf('!endif'));
    const overrides: Array<[string, string]> = [
      ['SIMPCHINESE', 'Microsoft YaHei UI'],
      ['TRADCHINESE', 'Microsoft JhengHei UI'],
      ['JAPANESE', 'Yu Gothic UI'],
      ['KOREAN', 'Malgun Gothic'],
    ];
    for (const [lang, font] of overrides) {
      expect(afterUninstallerGuard).toMatch(
        new RegExp(
          `!ifdef LANG_${lang}\\s+SetFont /LANG=\\$\\{LANG_${lang}\\} "${font}" 9\\s+!endif`,
        ),
      );
    }
    // Per-language only: a global SetFont would restyle every language and
    // take precedence over all /LANG overrides.
    expect(installerInclude.match(/^\s*SetFont\b/gm)?.length).toBe(overrides.length);
    expect(installerInclude).not.toMatch(/^\s*SetFont\s+"/m);
  });

  test('stages the embedded package through a selectable staging directory', () => {
    // Template contract: default init -> selection hook -> materialize hook ->
    // File materialize, all against $appPackageStagingDir, so the preflight
    // runs before any payload byte is written.
    const x64 = extractTemplate.slice(
      extractTemplate.indexOf('!macro x64_app_files'),
      extractTemplate.indexOf('!macro ia32_app_files'),
    );
    const defaultInit = x64.indexOf('StrCpy $appPackageStagingDir "$PLUGINSDIR"');
    const selectHook = x64.indexOf('!insertmacro customSelectAppPackageStagingDir');
    const materializeHook = x64.indexOf('!insertmacro customAppPackageMaterializeStart');
    const materialize = x64.indexOf(
      'File /oname=$appPackageStagingDir\\app-64.${COMPRESSION_METHOD}',
    );
    expect(defaultInit).toBeGreaterThan(-1);
    expect(selectHook).toBeGreaterThan(defaultInit);
    expect(materializeHook).toBeGreaterThan(selectHook);
    expect(materialize).toBeGreaterThan(materializeHook);

    // The variable is declared at installer.nsi file scope so both the
    // custom include's functions and every template site can reference it.
    expect(rootInstallerTemplate).toContain('Var appPackageStagingDir');

    // Every staging-path usage goes through the variable; the web-installer
    // path (which skips the embedded materialize step) falls back to
    // $PLUGINSDIR before first use.
    expect(extractTemplate).toContain('StrCmp $appPackageStagingDir "" 0 +2');
    expect(extractTemplate).toContain('CreateDirectory "$appPackageStagingDir\\7z-out"');
    expect(extractTemplate).toContain('SetOutPath "$appPackageStagingDir\\7z-out"');
    expect(extractTemplate).toContain(
      'CopyFiles /SILENT "$appPackageStagingDir\\7z-out\\*" $OUTDIR',
    );
    expect(extractTemplate).toContain('RMDir /r "$appPackageStagingDir\\7z-out"');
    expect(extractTemplate).toContain(
      '!insertmacro extractUsing7za "$appPackageStagingDir\\app-$packageArch.7z"',
    );
    expect(extractTemplate).not.toContain(String.raw`$PLUGINSDIR\7z-out`);
    expect(extractTemplate).not.toContain(String.raw`/oname=$PLUGINSDIR\app-`);
  });

  test('web install runs the staging preflight before extracting the downloaded package', () => {
    // The web installer never materializes an embedded package, but
    // extractUsing7za still stages the extracted tree in
    // $appPackageStagingDir\7z-out, so the same default-init -> selection
    // hook ordering must run before extraction. This is also what keeps
    // lobsterSelectPayloadStagingDir referenced in nsis-web compiles: with
    // the hook only in the embedded path, makensis failed the WebSetup build
    // with warning 6010 (unreferenced install function) treated as an error.
    const installFilesStart = installerTemplate.indexOf('!macro installApplicationFiles');
    const installFilesEnd = installerTemplate.indexOf('!macroend', installFilesStart);
    const installFilesBody = installerTemplate.slice(installFilesStart, installFilesEnd);
    const webBranchStart = installFilesBody.indexOf('!ifdef APP_PACKAGE_URL');
    expect(webBranchStart).toBeGreaterThan(-1);
    const webBranch = installFilesBody.slice(
      webBranchStart,
      installFilesBody.indexOf('!else', webBranchStart),
    );
    const defaultInit = webBranch.indexOf('StrCpy $appPackageStagingDir "$PLUGINSDIR"');
    const selectGuard = webBranch.indexOf('!ifmacrodef customSelectAppPackageStagingDir');
    const selectHook = webBranch.indexOf('!insertmacro customSelectAppPackageStagingDir');
    const extract = webBranch.indexOf('!insertmacro extractUsing7za "$packageFile"');
    expect(defaultInit).toBeGreaterThan(-1);
    expect(selectGuard).toBeGreaterThan(defaultInit);
    expect(selectHook).toBeGreaterThan(selectGuard);
    expect(extract).toBeGreaterThan(selectHook);
  });

  test('validates the staged payload against build-time sizes before CopyFiles', () => {
    // Template ordering: the extract-end hook (which validates) sits between
    // Nsis7z::Extract and the CopyFiles commit loop.
    const extractCall = extractTemplate.indexOf('Nsis7z::Extract');
    const extractEndHook = extractTemplate.indexOf(
      'customAppPackageExtractEnd "staging" "unchecked"',
    );
    const copyFiles = extractTemplate.indexOf('CopyFiles /SILENT');
    expect(extractCall).toBeGreaterThan(-1);
    expect(extractEndHook).toBeGreaterThan(extractCall);
    expect(extractEndHook).toBeLessThan(copyFiles);

    // The nsh wires validation into the extract-end hook for both the staged
    // and the fallback-direct trees.
    expect(installerInclude).toContain('!macro LobsterValidateStagedPayload MODE');
    expect(installerInclude).toContain('!insertmacro LobsterValidateStagedPayload "${MODE}"');

    const validate = installerInclude.slice(
      installerInclude.indexOf('!macro LobsterValidateStagedPayload MODE'),
      installerInclude.indexOf(
        '!macroend',
        installerInclude.indexOf('!macro LobsterValidateStagedPayload MODE'),
      ),
    );
    expect(validate).toContain(String.raw`"$0\${APP_EXECUTABLE_FILENAME}"`);
    expect(validate).toContain(String.raw`"$0\resources\win-resources.tar"`);
    expect(validate).toContain('"app-executable-missing"');
    expect(validate).toContain('"resources-tar-missing"');
    expect(validate).toContain('"resources-tar-size-mismatch"');
    // The exact byte compare stays 64-bit safe: a decimal string comparison
    // against the build-time size, never 32-bit IntCmp arithmetic.
    expect(validate).toContain('${ElseIf} $2 != "${LOBSTER_WIN_RESOURCES_TAR_BYTES}"');
    expect(validate).toContain('phase=payload-staging-validation-failed');
    expect(validate).toContain('found_bytes=$2 expected_bytes=$3');
    expect(validate).toContain('action=abort-install');
    expect(validate).toContain(
      '!insertmacro customBeforeInstallerQuit "payload-staging-validation-failed"',
    );
    expect(validate).toContain('SetErrorLevel 2');
    expect(validate).toContain('phase=payload-staging-validated');
    // A failed size probe on an existing file logs but does not abort.
    expect(validate).toContain('"size-query-failed"');

    // 64-bit file size probe used for the compare.
    expect(installerInclude).toContain('Function lobsterQueryFileSizeBytes');
    expect(installerInclude).toContain('kernel32::GetFileSizeEx');

    // The expected size comes from the generated build fragment; packaging
    // builds fail loudly when it is missing.
    expect(installerInclude).toContain(
      '!include "${PROJECT_DIR}\\build-tar\\win-installer-payload-size.nsh"',
    );
  });

  test('generates the payload size fragment during Windows packaging', () => {
    expect(builderHooks).toContain('function writeWindowsPayloadSizeFragment');
    expect(builderHooks).toContain('LOBSTER_WIN_RESOURCES_TAR_BYTES');
    expect(builderHooks).toContain('LOBSTER_WIN_RESOURCES_TAR_MB');
    expect(builderHooks).toContain('LOBSTER_PAYLOAD_UNPACKED_MB');
    expect(builderHooks).toContain("'win-installer-payload-size.nsh'");

    // afterPack is the generation point: extraResources are in place and the
    // NSIS targets have not archived appOutDir yet.
    const afterPack = builderHooks.slice(builderHooks.indexOf('async function afterPack'));
    expect(afterPack).toContain('writeWindowsPayloadSizeFragment(context)');

    // A build machine that itself truncated the extraResources copy must
    // fail the build instead of baking the wrong "expected" size in.
    expect(builderHooks).toContain('packagedTarBytes !== tarBytes');
    expect(builderHooks).toContain(
      "path.join(context.appOutDir, 'resources', 'win-resources.tar')",
    );
  });

  test('captures a bounded tar failure tail without changing exit semantics', () => {
    expect(installerInclude).not.toContain(String.raw`nsExec::ExecToLog '"$lobsterTrustedTarPath"`);
    const tarStart = installerInclude.indexOf(String.raw`Push '"$lobsterTrustedTarPath" -xf`);
    const tarEnd = installerInclude.indexOf('TarExtractElectron:', tarStart);
    const tar = installerInclude.slice(tarStart, tarEnd);

    // Exit code and output are always both popped (stack balance), and the
    // original exit-code dispatch survives verbatim.
    expect(tar).toContain('!insertmacro LobsterExecHiddenToStack');
    expect(tar).toContain('Pop $0');
    expect(tar).toContain('Pop $R6');
    expect(tar).toContain('IntCmp $R2 0 TarExtractVerify TarExtractElectron TarExtractElectron');

    // The failure tail is captured before the dispatch can leave for the
    // electron fallback, from the same non-success condition.
    const capture = tar.indexOf('phase=tar-extract-output');
    expect(capture).toBeGreaterThan(-1);
    expect(tar.slice(0, capture)).toContain('Call lobsterBuildSingleLineTail');
    expect(capture).toBeLessThan(
      tar.indexOf('IntCmp $R2 0 TarExtractVerify TarExtractElectron TarExtractElectron'),
    );
    expect(tar).toContain('text=$R6');

    // The sanitizer bounds the text and collapses it to one line.
    const sanitizer = installerInclude.slice(
      installerInclude.indexOf('Function lobsterBuildSingleLineTail'),
      installerInclude.indexOf(
        'FunctionEnd',
        installerInclude.indexOf('Function lobsterBuildSingleLineTail'),
      ),
    );
    expect(sanitizer).toContain('StrCpy $0 $0 512 $1');
    expect(sanitizer).toContain('StrCmp $2 "$\\r" LobsterTailBlank');
    expect(sanitizer).toContain('StrCmp $2 "$\\n" LobsterTailBlank');
  });

  test('records Win32 error and destination free space for failed cache copies', () => {
    const start = installerInclude.indexOf('!macro customInstallerCacheCopyEnd');
    const end = installerInclude.indexOf('!macroend', start);
    const macro = installerInclude.slice(start, end);

    expect(macro).toContain("System::Call 'kernel32::GetLastError() i .r2'");
    expect(macro).toContain('win32_error=$2 dest_free_mb=$3');
    expect(macro).toContain('Call lobsterQueryFreeMegabytes');
    // The success line keeps its original shape; only the error line grows
    // the diagnostic keys, and the failure stays non-fatal (no Quit/abort).
    expect(macro).toContain('result=${RESULT} elapsed_ms=$1');
    expect(macro).not.toContain('Quit');
    expect(macro).not.toContain('Abort');
  });

  test('persists every template hook in the version-pinned patch', () => {
    expect(appBuilderPatch).toContain('templates/nsis/installSection.nsh');
    expect(appBuilderPatch).toContain('templates/nsis/installer.nsi');
    expect(appBuilderPatch).toContain('templates/nsis/include/extractAppPackage.nsh');
    expect(appBuilderPatch).toContain('templates/nsis/include/installer.nsh');
    expect(appBuilderPatch).toContain('templates/nsis/include/webPackage.nsh');
    expect(appBuilderPatch).toContain('customAfterUninstallOldVersions');
    expect(appBuilderPatch).toContain('customBeforeRegistryAddInstallInfo');
    expect(appBuilderPatch).toContain('customAppPackageExtractStart');
    expect(appBuilderPatch).toContain('customInstallerCacheCopyStart');
    expect(appBuilderPatch).toContain('customSelectAppPackageStagingDir');
    expect(appBuilderPatch).toContain('Var appPackageStagingDir');

    // Preserve the existing explicit web-package URL behavior while updating
    // the larger patch file.
    expect(appBuilderPatch).toContain('Computed URLs point at a directory');
    expect(appBuilderPatch).toContain('defines.APP_PACKAGE_URL_IS_INCOMPLETE = null;');
  });

  test('probes a rename-failed locked install dir before any legacy uninstaller attempt', () => {
    // Field 2026-11-16: the fast-path rename failed on a held tree, the stock
    // uninstallOldVersion loop then ran the legacy uninstaller five times
    // (~105s each, 11+ minutes total) with zero wizard feedback before the
    // user killed it. The gate must ask the directory first.
    const gateStart = installerInclude.indexOf(
      '; -- Pre-uninstaller directory lock gate (2026-11-16 field case) --',
    );
    expect(gateStart).toBeGreaterThan(-1);

    const renameComplete = installerInclude.indexOf('OldInstallRenameComplete:');
    const macroEnd = installerInclude.indexOf('!macroend', gateStart);
    expect(gateStart).toBeGreaterThan(renameComplete);
    expect(gateStart).toBeLessThan(macroEnd);

    // Only a rename failure with the source tree still standing arms the gate.
    // gateBody spans the whole gate including both stop branches, bounded by
    // the next top-level statement (the Defender-exclusion comment).
    const gateBody = installerInclude.slice(
      gateStart,
      installerInclude.indexOf('    ; The install-scope Defender exclusion', gateStart),
    );
    expect(gateBody).toContain(`\${If} $lobsterOldInstallRenameStatus == "failed"`);
    expect(gateBody).toContain(`\${AndIf} $2 == "true"`);
    expect(gateBody).toContain(`!insertmacro LobsterProbeDirectoryLock "$lobsterOldInstallOriginalPath"`);

    // Every gate decision is observable in install-timing.log.
    expect(gateBody).toContain('phase=pre-uninstaller-lock-gate');

    // holder / stranded stop the install with a Chinese explanation before
    // the first legacy uninstaller spawn; absent / no-holder fall through to
    // the stock fallback untouched.
    // 2026-11-20: holder no longer stops on first sight -- the field case
    // (杜机) proved the holder is usually a transient external handle, and
    // the immediate stop traded the only working path (the legacy uninstaller
    // grinding through) for a prompt loop. The gate now re-probes with
    // backoff: 10 rounds x 3s (probe_round logged per round), only the hold
    // outliving that budget reaches the Chinese dialog + error level 2.
    expect(gateBody.indexOf('PreUninstallerGateHolder:')).toBeGreaterThan(-1);
    expect(gateBody.indexOf('PreUninstallerGateStranded:')).toBeGreaterThan(-1);
    expect(gateBody).toContain('Goto CustomCheckInstallerDone');
    expect(gateBody).toContain('PreUninstallerGateProbeLoop:');
    expect(gateBody).toContain('PreUninstallerGateHolderWait:');
    expect(gateBody).toContain('Sleep 3000');
    expect(gateBody).toContain('probe_round=$R8');
    expect(gateBody.match(/SetErrorLevel 2/g)).toHaveLength(2);
    expect(gateBody.match(/Quit/g)).toHaveLength(2);

    // The stock six-attempt fallback itself stays intact: the gate only
    // short-circuits verifiably-held trees.
    expect(installUtilTemplate).toContain('UninstallLoop:');
    expect(installUtilTemplate).toContain(String.raw`StrCpy $R5 0`);
  });
});

test('legacy shortcut cleanup includes previous and sibling installs plus per-user and public shell folders', () => {
  const cleanup = installerInclude.split('  InstallFinalizeNoRename:')[1].split('  LegacyShortcutCleanupDone:')[0];
  // The launcher is an NSIS variable, unlike the escaped PowerShell variables.
  expect(cleanup).toContain('"$lobsterTrustedPowerShellPath" -NoProfile');
  expect(cleanup).not.toContain('$$lobsterTrustedPowerShellPath');
  expect(cleanup).toContain('KONIKONI_PREVIOUS_ROOT');
  expect(cleanup).toContain('KONIKONI_REGISTERED_ROOT');
  expect(cleanup).toContain('$$sibling = Join-Path $$parent');
  expect(cleanup).toContain('$$siblingExe).VersionInfo.ProductName -eq');
  expect(cleanup).toContain('CommonDesktopDirectory');
  expect(cleanup).toContain('CommonPrograms');
  expect(cleanup).toContain('$$location in @($$folder');
  expect(cleanup).toContain('$$directory.Exists');
  expect(cleanup).not.toMatch(/(?<!\$)\$(?:roots|sibling|previous|folders|candidate)\b/);
});
