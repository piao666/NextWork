/** Materializes trusted plugin secret-provider integrations into exec provider configs. */
import fs from "node:fs";
import path from "node:path";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { isPathInside } from "../infra/path-guards.js";
import { normalizePluginsConfig } from "../plugins/config-state.js";
import { shouldRejectHardlinkedPluginFiles } from "../plugins/hardlink-policy.js";
import { isActivatedManifestOwner } from "../plugins/manifest-owner-policy.js";
import { isValidSecretProviderAlias } from "./ref-contract.js";
const NODE_COMMAND_PLACEHOLDER = "${node}";
const PLUGIN_INTEGRATION_PROVIDER_ID_MAX_LENGTH = 128;
function resolvePluginRelativePath(value, pluginRoot) {
    const resolved = path.resolve(pluginRoot, value);
    return isPathInside(pluginRoot, resolved) ? resolved : undefined;
}
function isPluginRelativeEntrypoint(value) {
    return value.startsWith("./");
}
function resolveArg(arg, pluginRoot) {
    if (!arg.startsWith("./") && !arg.startsWith("../")) {
        return arg;
    }
    return resolvePluginRelativePath(arg, pluginRoot);
}
function withNodeCommandTrustedDir(command, pluginRoot) {
    // The ${node} placeholder executes the current Node binary with a plugin-owned entrypoint.
    // Trust both the Node binary dir and plugin root so resolver path checks accept that shape.
    return command === NODE_COMMAND_PLACEHOLDER
        ? [...new Set([path.dirname(process.execPath), pluginRoot])]
        : [pluginRoot];
}
function isSecurePosixPathStat(stat) {
    if (process.platform === "win32") {
        return true;
    }
    if ((stat.mode & 0o022) !== 0) {
        return false;
    }
    if (typeof process.getuid !== "function" || typeof stat.uid !== "number") {
        return true;
    }
    const uid = process.getuid();
    return stat.uid === uid || stat.uid === 0;
}
function pathSegmentsBetween(rootDir, targetDir) {
    if (!isPathInside(rootDir, targetDir)) {
        return undefined;
    }
    const relative = path.relative(rootDir, targetDir);
    if (relative === "") {
        return [];
    }
    return relative.split(path.sep).filter(Boolean);
}
function isSecurePluginEntrypointPath(params) {
    if (process.platform === "win32") {
        return true;
    }
    const originalSegments = pathSegmentsBetween(path.resolve(params.pluginRoot), path.dirname(path.resolve(params.resolvedEntrypoint)));
    const realpathSegments = pathSegmentsBetween(params.pluginRootRealpath, path.dirname(params.entrypointRealpath));
    if (!originalSegments || !realpathSegments) {
        return false;
    }
    // Validate both lexical and realpath parent chains. The lexical chain catches symlink tricks
    // inside the plugin tree; the realpath chain catches world-writable resolved directories.
    let originalDir = path.resolve(params.pluginRoot);
    for (const [index, segment] of ["", ...originalSegments].entries()) {
        if (segment) {
            originalDir = path.join(originalDir, segment);
        }
        const stat = fs.lstatSync(originalDir);
        if (index === 0 && stat.isSymbolicLink()) {
            continue;
        }
        if (!stat.isDirectory() || stat.isSymbolicLink() || !isSecurePosixPathStat(stat)) {
            return false;
        }
    }
    let realpathDir = params.pluginRootRealpath;
    for (const segment of ["", ...realpathSegments]) {
        if (segment) {
            realpathDir = path.join(realpathDir, segment);
        }
        const stat = fs.lstatSync(realpathDir);
        if (!stat.isDirectory() || !isSecurePosixPathStat(stat)) {
            return false;
        }
    }
    return true;
}
function resolveNodeEntrypointArg(params) {
    const entrypoint = params.integration.args?.[0];
    if (!entrypoint || !isPluginRelativeEntrypoint(entrypoint)) {
        return undefined;
    }
    let pluginRootRealpath;
    try {
        pluginRootRealpath = fs.realpathSync(params.pluginRoot);
    }
    catch {
        return undefined;
    }
    const resolved = resolvePluginRelativePath(entrypoint, params.pluginRoot);
    if (!resolved) {
        return undefined;
    }
    let stat;
    try {
        stat = fs.lstatSync(resolved);
    }
    catch {
        return undefined;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
        return undefined;
    }
    if (params.rejectHardlinks && stat.nlink > 1) {
        return undefined;
    }
    if (!isSecurePosixPathStat(stat)) {
        return undefined;
    }
    try {
        const realpath = fs.realpathSync(resolved);
        if (!isPathInside(pluginRootRealpath, realpath)) {
            return undefined;
        }
        if (!isSecurePluginEntrypointPath({
            pluginRoot: params.pluginRoot,
            pluginRootRealpath,
            resolvedEntrypoint: resolved,
            entrypointRealpath: realpath,
        })) {
            return undefined;
        }
        return realpath;
    }
    catch {
        return undefined;
    }
}
function materializeExecProviderConfig(integration, record, env) {
    const pluginRoot = record.rootDir;
    if (integration.command !== NODE_COMMAND_PLACEHOLDER) {
        return undefined;
    }
    const rejectHardlinks = shouldRejectHardlinkedPluginFiles({
        origin: record.origin,
        rootDir: pluginRoot,
        env,
    });
    const nodeEntrypoint = resolveNodeEntrypointArg({
        integration,
        pluginRoot,
        rejectHardlinks,
    });
    if (!nodeEntrypoint) {
        return undefined;
    }
    const args = integration.args
        ?.map((arg, index) => nodeEntrypoint && index === 0 ? nodeEntrypoint : resolveArg(arg, pluginRoot))
        .filter((arg) => arg !== undefined);
    if (integration.args && args?.length !== integration.args.length) {
        return undefined;
    }
    const trustedDirs = withNodeCommandTrustedDir(integration.command, pluginRoot);
    return {
        source: "exec",
        command: process.execPath,
        ...(args ? { args } : {}),
        ...(integration.timeoutMs !== undefined ? { timeoutMs: integration.timeoutMs } : {}),
        ...(integration.noOutputTimeoutMs !== undefined
            ? { noOutputTimeoutMs: integration.noOutputTimeoutMs }
            : {}),
        ...(integration.maxOutputBytes !== undefined
            ? { maxOutputBytes: integration.maxOutputBytes }
            : {}),
        ...(integration.jsonOnly === false ? { jsonOnly: false } : {}),
        ...(integration.env ? { env: integration.env } : {}),
        ...(integration.passEnv ? { passEnv: integration.passEnv } : {}),
        trustedDirs,
    };
}
function canExposeSecretProviderIntegrations(params) {
    if (params.record.origin !== "bundled" && params.record.origin !== "global") {
        return false;
    }
    return isActivatedManifestOwner({
        plugin: params.record,
        normalizedConfig: params.normalizedConfig,
        rootConfig: params.config,
    });
}
function integrationDisplayName(record, integrationId, integration) {
    return (normalizeOptionalString(integration.displayName) ??
        normalizeOptionalString(record.name) ??
        integrationId);
}
function createPluginIntegrationProviderConfig(params) {
    return {
        source: "exec",
        pluginIntegration: {
            pluginId: params.pluginId,
            integrationId: params.integrationId,
        },
    };
}
function isValidPluginIntegrationProviderId(value) {
    return value.length > 0 && value.length <= PLUGIN_INTEGRATION_PROVIDER_ID_MAX_LENGTH;
}
/** Narrows a secret provider config to the plugin-integration exec shape. */
export function isPluginIntegrationSecretProviderConfig(value) {
    return (typeof value === "object" &&
        value !== null &&
        "source" in value &&
        value.source === "exec" &&
        "pluginIntegration" in value &&
        typeof value.pluginIntegration === "object" &&
        value.pluginIntegration !== null &&
        "pluginId" in value.pluginIntegration &&
        typeof value.pluginIntegration.pluginId === "string" &&
        value.pluginIntegration.pluginId.trim().length > 0 &&
        "integrationId" in value.pluginIntegration &&
        typeof value.pluginIntegration.integrationId === "string" &&
        value.pluginIntegration.integrationId.trim().length > 0);
}
/** Materializes an active trusted plugin secret-provider integration into an exec provider. */
/** Resolves a trusted plugin secret-provider integration into executable provider config. */
export function resolveSecretProviderIntegrationConfig(params) {
    const config = params.config ?? {};
    const normalizedConfig = normalizePluginsConfig(config.plugins);
    const env = params.env ?? process.env;
    const { pluginId, integrationId } = params.providerConfig.pluginIntegration;
    if (!isValidSecretProviderAlias(params.providerAlias)) {
        return {
            ok: false,
            reason: `provider alias "${params.providerAlias}" is invalid`,
        };
    }
    const record = params.manifestRegistry.plugins.find((candidate) => candidate.id === pluginId);
    if (!record) {
        return {
            ok: false,
            reason: `plugin "${pluginId}" is not installed`,
        };
    }
    if (!canExposeSecretProviderIntegrations({ record, normalizedConfig, config })) {
        return {
            ok: false,
            reason: `plugin "${pluginId}" is not active or is not from a trusted install origin`,
        };
    }
    const integration = record.secretProviderIntegrations?.[integrationId];
    if (!integration) {
        return {
            ok: false,
            reason: `plugin "${record.id}" does not declare secret provider integration "${integrationId}"`,
        };
    }
    const materialized = materializeExecProviderConfig(integration, record, env);
    if (!materialized) {
        return {
            ok: false,
            reason: `plugin "${record.id}" integration "${integrationId}" could not be materialized`,
        };
    }
    return {
        ok: true,
        providerConfig: materialized,
    };
}
/** Lists plugin secret-provider presets available to interactive configure flows. */
export function listSecretProviderIntegrationPresets(params) {
    const presets = [];
    const config = params.config ?? {};
    const normalizedConfig = normalizePluginsConfig(config.plugins);
    const env = params.env ?? process.env;
    for (const record of params.manifestRegistry.plugins) {
        if (!canExposeSecretProviderIntegrations({ record, normalizedConfig, config })) {
            continue;
        }
        for (const [integrationId, integration] of Object.entries(record.secretProviderIntegrations ?? {})) {
            const providerAlias = normalizeOptionalString(integration.providerAlias) ?? integrationId;
            if (!isValidSecretProviderAlias(providerAlias) ||
                !isValidPluginIntegrationProviderId(record.id) ||
                !isValidPluginIntegrationProviderId(integrationId)) {
                continue;
            }
            const providerConfig = materializeExecProviderConfig(integration, record, env);
            if (!providerConfig) {
                continue;
            }
            presets.push({
                id: integrationId,
                pluginId: record.id,
                providerAlias,
                displayName: integrationDisplayName(record, integrationId, integration),
                ...(integration.description ? { description: integration.description } : {}),
                providerConfig: createPluginIntegrationProviderConfig({
                    pluginId: record.id,
                    integrationId,
                }),
            });
        }
    }
    return presets.toSorted((left, right) => `${left.displayName}:${left.providerAlias}`.localeCompare(`${right.displayName}:${right.providerAlias}`));
}
