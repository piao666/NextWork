// Doctor helpers for installing plugins required by configured agent runtimes.
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { collectConfiguredAgentHarnessRuntimes, } from "../../../agents/harness-runtimes.js";
export const CONFIGURED_RUNTIME_PLUGIN_INSTALL_CANDIDATES = [
    {
        pluginId: "acpx",
        label: "ACPX Runtime",
        npmSpec: "@openclaw/acpx",
        trustedSourceLinkedOfficialInstall: true,
    },
    // Runtime-only configs do not have a provider/channel integration catalog entry.
    {
        pluginId: "codex",
        label: "Codex",
        npmSpec: "@openclaw/codex",
        trustedSourceLinkedOfficialInstall: true,
        versionBoundToOpenClaw: true,
    },
];
export const VERSION_BOUND_RUNTIME_PLUGIN_IDS = new Set(CONFIGURED_RUNTIME_PLUGIN_INSTALL_CANDIDATES.filter((candidate) => candidate.versionBoundToOpenClaw).map((candidate) => candidate.pluginId));
export const VERSION_BOUND_RUNTIME_PLUGIN_POLICY_IDS_BY_SURFACE = {
    allow: VERSION_BOUND_RUNTIME_PLUGIN_IDS,
    deny: VERSION_BOUND_RUNTIME_PLUGIN_IDS,
    entries: VERSION_BOUND_RUNTIME_PLUGIN_IDS,
};
/** Resolve the official install candidate for a configured runtime id. */
export function resolveConfiguredRuntimePluginInstallCandidate(runtimeId) {
    return CONFIGURED_RUNTIME_PLUGIN_INSTALL_CANDIDATES.find((candidate) => candidate.pluginId === runtimeId);
}
function acpxRuntimeIsConfigured(cfg) {
    const acp = asOptionalRecord(cfg.acp);
    const backend = typeof acp?.backend === "string" ? acp.backend.trim().toLowerCase() : "";
    return ((backend === "acpx" ||
        acp?.enabled === true ||
        asOptionalRecord(acp?.dispatch)?.enabled === true) &&
        (!backend || backend === "acpx"));
}
/** Collect runtime plugin ids implied by configured harness runtimes and ACPX settings. */
export function collectConfiguredRuntimePluginIds(cfg, options) {
    const ids = new Set(collectConfiguredAgentHarnessRuntimes(cfg, options));
    if (acpxRuntimeIsConfigured(cfg)) {
        ids.add("acpx");
    }
    return [...ids].toSorted((left, right) => left.localeCompare(right));
}
