'use strict';

const fs = require('fs');
const path = require('path');
const ResEdit = require('resedit');
const replacementRetryDelays = [250, 500, 1000, 2000, 4000, 8000, 12000, 16000, 16000];
const retryableReplacementErrors = new Set(['EPERM', 'EACCES', 'EBUSY']);

function formatReplacementError(error) {
  return [
    `code=${error?.code ?? 'unknown'}`,
    error?.syscall ? `syscall=${error.syscall}` : null,
    error?.path ? `path=${error.path}` : null,
    error?.dest ? `dest=${error.dest}` : null,
    error?.message ? `message=${error.message}` : null,
  ].filter(Boolean).join(', ');
}

async function replaceExecutable(temporaryPath, exePath, {
  rename = fs.renameSync,
  wait = delay => new Promise(resolve => setTimeout(resolve, delay)),
  retryDelays = replacementRetryDelays,
  warn = console.warn,
} = {}) {
  let waitedMs = 0;
  for (let attempt = 0; ; attempt += 1) {
    try {
      rename(temporaryPath, exePath);
      return;
    } catch (error) {
      if (!retryableReplacementErrors.has(error.code)) throw error;
      const errorDetails = formatReplacementError(error);
      if (attempt >= retryDelays.length) {
        throw new Error(`[WinExeResources] Windows still blocks replacement of ${path.basename(exePath)} after ${attempt + 1} attempts and ${waitedMs}ms of bounded retries. Last error: ${errorDetails}. Close processes using the package and inspect file-protection logs. The original executable was not deleted.`, { cause: error });
      }
      const delay = retryDelays[attempt];
      warn(`[WinExeResources] Executable replacement attempt ${attempt + 1}/${retryDelays.length + 1} is blocked; retrying in ${delay}ms (${errorDetails}).`);
      waitedMs += delay;
      await wait(delay);
    }
  }
}

function windowsVersionParts(version) {
  const parts = String(version).split('.').map(Number);
  if (!/^\d+(?:\.\d+){2,3}$/.test(String(version)) || parts.some(part => !Number.isInteger(part) || part > 65535)) {
    throw new Error(`[WinExeResources] Invalid Windows version: ${version}`);
  }
  while (parts.length < 4) parts.push(0);
  return parts;
}

function updateExecutionLevel(entries, level) {
  if (level == null || level === 'asInvoker') return;
  if (!['highestAvailable', 'requireAdministrator'].includes(level)) throw new Error(`[WinExeResources] Invalid execution level: ${level}`);
  const manifests = entries.filter(entry => entry.type === 24);
  if (!manifests.length) throw new Error('[WinExeResources] Executable is missing its application manifest.');
  for (const manifest of manifests) {
    const bytes = Buffer.from(manifest.bin);
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8';
    let updated = false;
    const text = bytes.toString(encoding).replace(/<requestedExecutionLevel\b[^>]*>/gi, tag => tag.replace(/\blevel\s*=\s*(["'])[^"']*\1/i, (_match, quote) => {
      updated = true;
      return `level=${quote}${level}${quote}`;
    }));
    if (!updated) throw new Error('[WinExeResources] Application manifest has no requested execution level.');
    manifest.bin = Uint8Array.from(Buffer.from(text, encoding)).buffer;
  }
}

async function editWindowsExecutableResources(exePath, {
  productName, version, productVersion = version, companyName, copyright, iconPath,
  internalName = productName, originalFilename = path.basename(exePath), legalTrademarks, requestedExecutionLevel,
}) {
  const executable = ResEdit.NtExecutable.from(fs.readFileSync(exePath));
  const resources = ResEdit.NtExecutableResource.from(executable);
  const versions = ResEdit.Resource.VersionInfo.fromEntries(resources.entries);
  const iconGroups = ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries);
  if (versions.length === 0 || (iconPath && iconGroups.length === 0)) {
    throw new Error('[WinExeResources] Executable is missing version or icon resources.');
  }

  const versionParts = windowsVersionParts(version);
  const productVersionParts = windowsVersionParts(productVersion);

  for (const versionInfo of versions) {
    versionInfo.setFileVersion(...versionParts);
    versionInfo.setProductVersion(...productVersionParts);
    const languages = versionInfo.getAvailableLanguages();
    if (languages.length === 0) {
      throw new Error('[WinExeResources] Executable has no version-info languages.');
    }
    for (const language of languages) {
      versionInfo.setStringValues(language, {
        FileDescription: productName,
        ProductName: productName,
        CompanyName: companyName,
        LegalCopyright: copyright,
        FileVersion: versionParts.join('.'),
        ProductVersion: productVersionParts.join('.'),
        InternalName: internalName,
        OriginalFilename: originalFilename,
        ...(legalTrademarks == null ? {} : { LegalTrademarks: legalTrademarks }),
      });
    }
    versionInfo.outputToResourceEntries(resources.entries);
  }

  const icons = iconPath ? ResEdit.Data.IconFile.from(fs.readFileSync(iconPath)) : null;
  for (const iconGroup of icons ? iconGroups : []) {
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
      resources.entries,
      iconGroup.id,
      iconGroup.lang,
      icons.icons.map((icon) => icon.data),
    );
  }
  updateExecutionLevel(resources.entries, requestedExecutionLevel);

  resources.outputResource(executable);
  const output = Buffer.from(executable.generate());
  const verified = ResEdit.NtExecutableResource.from(ResEdit.NtExecutable.from(output));
  const editedVersions = ResEdit.Resource.VersionInfo.fromEntries(verified.entries);
  const editedIcons = ResEdit.Resource.IconGroupEntry.fromEntries(verified.entries);
  if (editedVersions.length !== versions.length || !editedVersions.every(editedVersion => editedVersion.getAvailableLanguages().every((language) => {
    const values = editedVersion.getStringValues(language);
    return values.ProductName === productName && values.FileDescription === productName
      && values.CompanyName === companyName && values.FileVersion === versionParts.join('.') && values.ProductVersion === productVersionParts.join('.')
      && values.InternalName === internalName && values.OriginalFilename === originalFilename && values.LegalCopyright === copyright
      && (legalTrademarks == null || values.LegalTrademarks === legalTrademarks);
  })) || editedIcons.length !== iconGroups.length || (icons && editedIcons.some((group) => group.icons.length !== icons.icons.length))) {
    throw new Error('[WinExeResources] Executable resource verification failed.');
  }

  const temporaryPath = `${exePath}.resources.tmp`;
  try {
    fs.writeFileSync(temporaryPath, output);
    await replaceExecutable(temporaryPath, exePath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
  console.log(`[WinExeResources] Updated ${path.basename(exePath)} resources and verified version ${versionParts.join('.')} before signing.`);
}

module.exports = { editWindowsExecutableResources, replaceExecutable };
