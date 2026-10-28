'use strict';

const path = require('path');

const configuredPackagers = new WeakSet();

async function prepareWindowsExecutableResources(context) {
  if (context.electronPlatformName !== 'win32' || process.env.LOBSTERAI_PREPACKAGED_SIGNED_WIN === '1') return;
  const packager = context.packager;
  const manualSigning = process.env.NEXTWORK_MANUAL_WIN_SIGN === '1';
  if (!manualSigning && packager.platformSpecificBuildOptions.signAndEditExecutable === false) return;
  if (!manualSigning && configuredPackagers.has(packager)) return;
  if (typeof packager.getIconPath !== 'function' || (!manualSigning
    && (typeof packager.sign !== 'function' || typeof packager.signAndEditResources !== 'function'))) {
    throw new Error('[WinExeResources] Unsupported electron-builder Windows resource/signing API. Update the adapter before packaging.');
  }
  const { editWindowsExecutableResources } = require('./edit-win-executable-resources.cjs');
  const edit = async (file, internalName, requestedExecutionLevel) => {
    const appInfo = packager.appInfo;
    await editWindowsExecutableResources(file, {
      productName: appInfo.productName,
      version: appInfo.shortVersion || appInfo.buildVersion,
      productVersion: appInfo.shortVersionWindows || appInfo.getVersionInWeirdWindowsForm(),
      companyName: appInfo.companyName || appInfo.productName,
      copyright: appInfo.copyright,
      internalName: internalName ?? appInfo.productName,
      originalFilename: path.basename(file),
      legalTrademarks: packager.platformSpecificBuildOptions.legalTrademarks,
      requestedExecutionLevel,
      iconPath: await packager.getIconPath(),
    });
  };
  if (manualSigning) {
    await edit(path.join(context.appOutDir, `${packager.appInfo.productFilename}.exe`), packager.appInfo.productFilename,
      packager.platformSpecificBuildOptions.requestedExecutionLevel);
    return;
  }
  packager.signAndEditResources = async (file, _arch, _outDir, internalName, requestedExecutionLevel) => {
    await edit(file, internalName, requestedExecutionLevel);
    await packager.sign(file);
  };
  configuredPackagers.add(packager);
  console.log('[WinExeResources] Using resedit for Windows executable resources; electron-builder signing remains enabled.');
}

module.exports = { prepareWindowsExecutableResources };
