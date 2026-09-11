// Defines core dangerous config flag metadata for security audits.
import { listAgentEntriesWithSource } from "../agents/agent-scope-config.js";
import { DANGEROUS_SANDBOX_DOCKER_BOOLEAN_KEYS } from "../agents/sandbox/config.js";
import { isRecord } from "../utils.js";
import { collectCoreInsecureOrDangerousFlags } from "./core-dangerous-config-flags.js";
function formatDangerousConfigFlagValue(value) {
    return value === null ? "null" : String(value);
}
function getAgentDangerousFlagPathSegment(listed) {
    if (listed.source.kind === "entries") {
        return `agents.entries.${listed.source.key}`;
    }
    return typeof listed.entry.id === "string" && listed.entry.id.length > 0
        ? `agents.entries.${listed.entry.id}`
        : `agents.list.${listed.source.index}`;
}
function collectExactPluginConfigContractMatches({ pathPattern, root, }) {
    // Core fallback only understands exact config keys; manifest-aware callers inject
    // the shared matcher so path patterns keep one implementation.
    return Object.hasOwn(root, pathPattern) ? [{ path: pathPattern, value: root[pathPattern] }] : [];
}
/**
 * Return every enabled dangerous flag from core config plus plugin config contracts.
 * The returned strings are stable audit/report labels, not user-edited config paths.
 */
export function collectEnabledInsecureOrDangerousFlagsFromContracts(cfg, inputs = {}) {
    const enabledFlags = collectCoreInsecureOrDangerousFlags(cfg);
    const collectSandboxDockerDangerousFlags = (docker, pathPrefix) => {
        if (!isRecord(docker)) {
            return;
        }
        for (const key of DANGEROUS_SANDBOX_DOCKER_BOOLEAN_KEYS) {
            if (docker[key] === true) {
                enabledFlags.push(`${pathPrefix}.${key}=true`);
            }
        }
    };
    if (cfg.hooks?.allowRequestSessionKey === true) {
        enabledFlags.push("hooks.allowRequestSessionKey=true");
    }
    if (cfg.browser?.ssrfPolicy?.dangerouslyAllowPrivateNetwork === true) {
        enabledFlags.push("browser.ssrfPolicy.dangerouslyAllowPrivateNetwork=true");
    }
    if (cfg.tools?.fs?.workspaceOnly === false) {
        enabledFlags.push("tools.fs.workspaceOnly=false");
    }
    collectSandboxDockerDangerousFlags(isRecord(cfg.agents?.defaults?.sandbox?.docker)
        ? cfg.agents?.defaults?.sandbox?.docker
        : undefined, "agents.defaults.sandbox.docker");
    for (const listed of listAgentEntriesWithSource(cfg)) {
        const agent = listed.entry;
        collectSandboxDockerDangerousFlags(isRecord(agent?.sandbox?.docker) ? agent.sandbox.docker : undefined, `${getAgentDangerousFlagPathSegment(listed)}.sandbox.docker`);
    }
    const pluginEntries = cfg.plugins?.entries;
    if (!isRecord(pluginEntries)) {
        return enabledFlags;
    }
    const configContracts = inputs.configContractsById ?? new Map();
    const collectPluginConfigContractMatches = inputs.collectPluginConfigContractMatches ?? collectExactPluginConfigContractMatches;
    const seenFlags = new Set();
    for (const [pluginId, metadata] of configContracts.entries()) {
        const dangerousFlags = metadata.configContracts.dangerousFlags;
        if (!dangerousFlags?.length) {
            continue;
        }
        const pluginEntry = pluginEntries[pluginId];
        if (!isRecord(pluginEntry) || !isRecord(pluginEntry.config)) {
            continue;
        }
        for (const flag of dangerousFlags) {
            for (const match of collectPluginConfigContractMatches({
                root: pluginEntry.config,
                pathPattern: flag.path,
            })) {
                if (!Object.is(match.value, flag.equals)) {
                    continue;
                }
                const rendered = `plugins.entries.${pluginId}.config.${match.path}` +
                    `=${formatDangerousConfigFlagValue(flag.equals)}`;
                if (seenFlags.has(rendered)) {
                    continue;
                }
                seenFlags.add(rendered);
                enabledFlags.push(rendered);
            }
        }
    }
    return enabledFlags;
}
