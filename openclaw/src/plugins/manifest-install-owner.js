const PLUGIN_MANIFEST_INSTALL_OWNER = Symbol.for("openclaw.pluginManifestInstallOwner");
export function recordPluginManifestInstallOwner(record, installOwner, ambiguous = false) {
    if (!installOwner && !ambiguous) {
        return record;
    }
    Object.defineProperty(record, PLUGIN_MANIFEST_INSTALL_OWNER, {
        configurable: false,
        enumerable: true,
        value: ambiguous ? { ambiguous: true } : { installOwner },
    });
    return record;
}
function readPluginManifestInstallOwner(record) {
    return record[PLUGIN_MANIFEST_INSTALL_OWNER];
}
export function resolvePluginManifestInstallOwner(record) {
    return readPluginManifestInstallOwner(record)?.installOwner;
}
export function isPluginManifestInstallOwnerAmbiguous(record) {
    return readPluginManifestInstallOwner(record)?.ambiguous === true;
}
