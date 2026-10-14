'use strict';

const fs = require('fs');
const path = require('path');
const ResEdit = require('resedit');

function editWindowsExecutableResources(exePath, { productName, version, companyName, copyright, iconPath }) {
  const executable = ResEdit.NtExecutable.from(fs.readFileSync(exePath));
  const resources = ResEdit.NtExecutableResource.from(executable);
  const versions = ResEdit.Resource.VersionInfo.fromEntries(resources.entries);
  const iconGroups = ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries);
  if (versions.length === 0 || iconGroups.length === 0) {
    throw new Error('[WinExeResources] Executable is missing version or icon resources.');
  }

  const versionParts = version.split('.').map(Number);
  if (versionParts.length < 3 || versionParts.length > 4 || versionParts.some((part) => !Number.isInteger(part) || part < 0 || part > 65535)) {
    throw new Error(`[WinExeResources] Invalid Windows version: ${version}`);
  }
  while (versionParts.length < 4) versionParts.push(0);

  for (const versionInfo of versions) {
    versionInfo.setFileVersion(...versionParts);
    versionInfo.setProductVersion(...versionParts);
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
        InternalName: productName,
        OriginalFilename: `${productName}.exe`,
      });
    }
    versionInfo.outputToResourceEntries(resources.entries);
  }

  const icons = ResEdit.Data.IconFile.from(fs.readFileSync(iconPath));
  for (const iconGroup of iconGroups) {
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
      resources.entries,
      iconGroup.id,
      iconGroup.lang,
      icons.icons.map((icon) => icon.data),
    );
  }

  resources.outputResource(executable);
  const output = Buffer.from(executable.generate());
  const verified = ResEdit.NtExecutableResource.from(ResEdit.NtExecutable.from(output));
  const editedVersion = ResEdit.Resource.VersionInfo.fromEntries(verified.entries)[0];
  const editedIcons = ResEdit.Resource.IconGroupEntry.fromEntries(verified.entries);
  if (!editedVersion.getAvailableLanguages().every((language) => {
    const values = editedVersion.getStringValues(language);
    return values.ProductName === productName && values.FileDescription === productName
      && values.CompanyName === companyName && values.FileVersion === versionParts.join('.');
  }) || editedIcons.length !== iconGroups.length || editedIcons.some((group) => group.icons.length !== icons.icons.length)) {
    throw new Error('[WinExeResources] Executable resource verification failed.');
  }

  const temporaryPath = `${exePath}.resources.tmp`;
  try {
    fs.writeFileSync(temporaryPath, output);
    fs.renameSync(temporaryPath, exePath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
  console.log(`[WinExeResources] Updated ${path.basename(exePath)} icon and version to ${versionParts.join('.')} before manual signing.`);
}

module.exports = { editWindowsExecutableResources };
