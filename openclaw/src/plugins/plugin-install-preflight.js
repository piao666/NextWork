import { resolvePluginInstallRequestContext, } from "../cli/plugin-install-config-policy.js";
import { parseClawHubPluginSpec } from "../infra/clawhub-spec.js";
import { loadInstalledPluginIndexInstallRecords } from "./installed-plugin-index-records.js";
/** Resolves one installed plugin by its stable ClawHub package identity. */
export async function resolveInstalledClawHubPlugin(params) {
    const records = await (params.loadInstallRecords ?? loadInstalledPluginIndexInstallRecords)();
    const matches = Object.entries(records).filter(([, record]) => (record.clawhubPackage ??
        parseClawHubPluginSpec(record.spec ?? "")?.name ??
        parseClawHubPluginSpec(record.resolvedSpec ?? "")?.name) === params.clawhubPackage);
    if (matches.length === 0) {
        return { status: "missing" };
    }
    if (matches.length > 1) {
        return { status: "ambiguous", pluginIds: matches.map(([pluginId]) => pluginId).toSorted() };
    }
    const match = matches[0];
    if (!match) {
        return { status: "missing" };
    }
    const [pluginId, record] = match;
    return {
        status: "found",
        pluginId,
        record,
        installedVersion: record.resolvedVersion ?? record.version,
    };
}
export async function preflightPluginInstall(params) {
    const resolved = resolvePluginInstallRequestContext({
        rawSpec: params.rawSpec,
        ...(params.marketplace ? { marketplace: params.marketplace } : {}),
        installKind: "plugin",
    });
    if (!resolved.ok) {
        return { ok: false, code: "invalid_plugin_spec", error: resolved.error };
    }
    const records = await (params.loadInstallRecords ?? loadInstalledPluginIndexInstallRecords)();
    const installedEntry = Object.entries(records).find(([, record]) => (record.clawhubPackage ?? parseClawHubPluginSpec(record.spec ?? "")?.name) ===
        params.clawhubPackage);
    const installedId = installedEntry?.[0];
    const installed = installedEntry?.[1];
    const installedVersion = installed?.resolvedVersion ?? installed?.version;
    if (!installedVersion || !installedId) {
        return { ok: true, action: "install", request: resolved.request };
    }
    if (installedVersion === params.expectedVersion) {
        return {
            ok: true,
            action: "reuse",
            request: resolved.request,
            installedId,
            installedVersion,
            ...(installed?.integrity ? { installedIntegrity: installed.integrity } : {}),
            ...(installed?.installedAt ? { installedAt: installed.installedAt } : {}),
        };
    }
    return {
        ok: false,
        code: "plugin_version_conflict",
        request: resolved.request,
        installedVersion,
        expectedVersion: params.expectedVersion,
    };
}
