/** Facade-backed doctor checks and cleanup for bundled browser plugin state. */
import fs from "node:fs";
import path from "node:path";
import { note } from "../../packages/terminal-core/src/note.js";
import { loadBundledPluginPublicSurfaceModuleSyncCore } from "../plugin-sdk/facade-loader.js";
import { resolveConfigDir } from "../utils.js";
function loadBrowserDoctorSurface() {
    return loadBundledPluginPublicSurfaceModuleSyncCore({
        dirName: "browser",
        artifactBasename: "browser-doctor.js",
    });
}
/** Repairs only already-owned Chrome native-host registration drift. */
export async function maybeRepairOwnedChromeExtensionNativeHosts() {
    try {
        const repair = loadBrowserDoctorSurface().maybeRepairOwnedChromeExtensionNativeHosts;
        return repair ? await repair() : { changes: [], warnings: [] };
    }
    catch (error) {
        return {
            changes: [],
            warnings: [
                `Browser extension native-host repair is unavailable: ${error instanceof Error ? error.message : String(error)}`,
            ],
        };
    }
}
function mayHaveLegacyClawdBrowserProfileResidue(deps) {
    const configDir = deps?.configDir ?? resolveConfigDir(deps?.env ?? process.env);
    const legacyProfileDir = path.join(configDir, "browser", "clawd");
    const legacyUserDataDir = path.join(legacyProfileDir, "user-data");
    const pathExists = deps?.pathExists ?? fs.existsSync;
    try {
        return pathExists(legacyProfileDir) || pathExists(legacyUserDataDir);
    }
    catch {
        return true;
    }
}
/** Emits browser readiness notes through the bundled browser plugin doctor surface. */
export async function noteChromeMcpBrowserReadiness(cfg, deps) {
    try {
        await loadBrowserDoctorSurface().noteChromeMcpBrowserReadiness(cfg, deps);
    }
    catch (error) {
        const noteFn = deps?.noteFn ?? note;
        const message = error instanceof Error ? error.message : String(error);
        noteFn(`- Browser health check is unavailable: ${message}`, "Browser");
    }
}
/** Detects old clawd browser profile residue without loading plugin cleanup when paths are absent. */
export async function detectLegacyClawdBrowserProfileResidue(cfg, deps) {
    if (!mayHaveLegacyClawdBrowserProfileResidue(deps)) {
        return null;
    }
    const detect = loadBrowserDoctorSurface().detectLegacyClawdBrowserProfileResidue;
    if (!detect) {
        return null;
    }
    return detect(cfg, deps);
}
/** Archives legacy clawd browser profile residue through the browser plugin repair hook. */
export async function maybeArchiveLegacyClawdBrowserProfileResidue(cfg, deps) {
    if (!mayHaveLegacyClawdBrowserProfileResidue(deps)) {
        return { changes: [], warnings: [] };
    }
    try {
        const repair = loadBrowserDoctorSurface().maybeArchiveLegacyClawdBrowserProfileResidue;
        if (!repair) {
            return { changes: [], warnings: [] };
        }
        return await repair(cfg, deps);
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
            changes: [],
            warnings: [`Browser profile cleanup is unavailable: ${message}`],
        };
    }
}
