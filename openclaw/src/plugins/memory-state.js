/** Registry state for plugin memory runtimes, prompt supplements, and flush planning. */
import { AsyncLocalStorage } from "node:async_hooks";
import { filterStringEntries } from "@openclaw/normalization-core/string-normalization";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { normalizePluginsConfig, resolveEffectivePluginActivationState } from "./config-state.js";
import { requireActivePluginRegistry, resolveDirectPluginRegistrationOwner } from "./runtime.js";
const log = createSubsystemLogger("plugins/memory-state");
export function resolveMemoryCapabilityRegistration(registrations) {
    let effective;
    for (const registration of registrations) {
        const existing = effective?.capability;
        // An artifact bridge layers onto the selected memory runtime without taking ownership of it.
        const preserveExisting = existing &&
            Boolean(registration.capability.publicArtifacts) &&
            !registration.capability.promptBuilder &&
            !registration.capability.flushPlanResolver &&
            !registration.capability.runtime;
        effective = {
            pluginId: registration.pluginId,
            capability: {
                ...(preserveExisting ? existing : {}),
                ...registration.capability,
            },
        };
    }
    return effective;
}
const getMemoryCapability = () => resolveMemoryCapabilityRegistration(requireActivePluginRegistry().memoryCapabilities);
const preparedMemoryPromptSections = new WeakSet();
const activePreparedMemoryPromptSection = new AsyncLocalStorage();
export function registerMemoryCorpusSupplement(requestedPluginId, supplement) {
    const pluginId = resolveDirectPluginRegistrationOwner(requestedPluginId) ?? requestedPluginId;
    const registry = requireActivePluginRegistry();
    registry.memoryCorpusSupplements = registry.memoryCorpusSupplements
        .filter((registration) => registration.pluginId !== pluginId)
        .concat({ pluginId, supplement });
}
export function registerMemoryCapability(requestedPluginId, capability) {
    const pluginId = resolveDirectPluginRegistrationOwner(requestedPluginId) ?? requestedPluginId;
    const registry = requireActivePluginRegistry();
    registry.memoryCapabilities.push({ pluginId, capability });
}
export function getMemoryCapabilityRegistration() {
    const capability = getMemoryCapability();
    return capability
        ? {
            pluginId: capability.pluginId,
            capability: { ...capability.capability },
        }
        : undefined;
}
export function listMemoryCorpusSupplements() {
    return [...requireActivePluginRegistry().memoryCorpusSupplements];
}
function adoptEligibleRuntimeMemoryRegistrations(target, runtime, canAdopt) {
    const pluginIds = new Set(target.map((registration) => registration.pluginId));
    let adopted;
    for (const registration of runtime) {
        if (pluginIds.has(registration.pluginId) || !canAdopt(registration.pluginId)) {
            continue;
        }
        (adopted ??= [...target]).push(registration);
        pluginIds.add(registration.pluginId);
    }
    return adopted ?? target;
}
/**
 * Discovery scopes cannot safely rerun full memory plugin setup.
 * Reuse exact root sidecars only while activation and source ownership still match.
 */
export function adoptRuntimeMemoryRegistrations(targetRegistry, runtimeRegistry, config) {
    const normalizedConfig = normalizePluginsConfig(config.plugins);
    const canAdopt = (pluginId) => {
        const targetOwner = targetRegistry.plugins.find((plugin) => plugin.id === pluginId);
        const runtimeOwner = runtimeRegistry.plugins.find((plugin) => plugin.id === pluginId);
        if (runtimeOwner?.status !== "loaded" ||
            !resolveEffectivePluginActivationState({
                id: runtimeOwner.id,
                origin: runtimeOwner.origin,
                config: normalizedConfig,
                rootConfig: config,
                enabledByDefault: runtimeOwner.activationSource === "default",
            }).enabled ||
            (targetOwner &&
                (targetOwner.status !== "loaded" || targetOwner.source !== runtimeOwner.source))) {
            return false;
        }
        return true;
    };
    const memoryCorpusSupplements = adoptEligibleRuntimeMemoryRegistrations(targetRegistry.memoryCorpusSupplements, runtimeRegistry.memoryCorpusSupplements, canAdopt);
    const memoryPromptPreparations = adoptEligibleRuntimeMemoryRegistrations(targetRegistry.memoryPromptPreparations, runtimeRegistry.memoryPromptPreparations, canAdopt);
    const memoryPromptSupplements = adoptEligibleRuntimeMemoryRegistrations(targetRegistry.memoryPromptSupplements, runtimeRegistry.memoryPromptSupplements, canAdopt);
    return memoryCorpusSupplements === targetRegistry.memoryCorpusSupplements &&
        memoryPromptPreparations === targetRegistry.memoryPromptPreparations &&
        memoryPromptSupplements === targetRegistry.memoryPromptSupplements
        ? targetRegistry
        : {
            ...targetRegistry,
            memoryCorpusSupplements,
            memoryPromptPreparations,
            memoryPromptSupplements,
        };
}
export function registerMemoryPromptSupplement(requestedPluginId, builder) {
    const pluginId = resolveDirectPluginRegistrationOwner(requestedPluginId) ?? requestedPluginId;
    const registry = requireActivePluginRegistry();
    registry.memoryPromptSupplements = registry.memoryPromptSupplements
        .filter((registration) => registration.pluginId !== pluginId)
        .concat({ pluginId, builder });
}
export function registerMemoryPromptPreparation(requestedPluginId, prepare) {
    const pluginId = resolveDirectPluginRegistrationOwner(requestedPluginId) ?? requestedPluginId;
    const registry = requireActivePluginRegistry();
    registry.memoryPromptPreparations = registry.memoryPromptPreparations
        .filter((registration) => registration.pluginId !== pluginId)
        .concat({ pluginId, prepare });
}
function buildSynchronousMemoryPromptSection(params) {
    const registry = requireActivePluginRegistry();
    const primary = filterStringEntries(resolveMemoryCapabilityRegistration(registry.memoryCapabilities)?.capability.promptBuilder?.(params) ?? []);
    const supplements = registry.memoryPromptSupplements
        // Keep supplement order stable even if plugin registration order changes.
        .toSorted((left, right) => left.pluginId.localeCompare(right.pluginId))
        .map((registration) => ({
        pluginId: registration.pluginId,
        lines: filterStringEntries(registration.builder(params)),
    }));
    return { primary, supplements };
}
function cloneMemoryPromptSectionParams(params) {
    return {
        availableTools: new Set(params.availableTools),
        citationsMode: params.citationsMode,
        agentId: params.agentId,
        agentSessionKey: params.agentSessionKey,
        sandboxed: params.sandboxed,
    };
}
function snapshotMemoryPromptContext(params) {
    return Object.freeze({
        availableTools: Object.freeze([...params.availableTools].toSorted()),
        citationsMode: params.citationsMode,
        agentId: params.agentId,
        agentSessionKey: params.agentSessionKey,
        sandboxed: params.sandboxed === true,
    });
}
function preparedMemoryPromptContextMatches(prepared, params) {
    const current = snapshotMemoryPromptContext(params);
    return (prepared.context.citationsMode === current.citationsMode &&
        prepared.context.agentId === current.agentId &&
        prepared.context.agentSessionKey === current.agentSessionKey &&
        prepared.context.sandboxed === current.sandboxed &&
        prepared.context.availableTools.length === current.availableTools.length &&
        prepared.context.availableTools.every((tool, index) => tool === current.availableTools[index]));
}
/** Prepare one immutable memory prompt snapshot for a run. */
export async function prepareMemoryPromptSection(params) {
    const runParams = cloneMemoryPromptSectionParams(params);
    const context = snapshotMemoryPromptContext(runParams);
    const synchronous = buildSynchronousMemoryPromptSection(cloneMemoryPromptSectionParams(runParams));
    const preparationRegistrations = [...requireActivePluginRegistry().memoryPromptPreparations];
    const preparedSupplements = await Promise.all(preparationRegistrations.map(async (registration) => ({
        pluginId: registration.pluginId,
        lines: filterStringEntries(await registration.prepare(cloneMemoryPromptSectionParams(runParams))),
    })));
    const lines = Object.freeze([
        ...synchronous.primary,
        ...[...synchronous.supplements, ...preparedSupplements]
            .toSorted((left, right) => left.pluginId.localeCompare(right.pluginId))
            .flatMap((registration) => registration.lines),
    ]);
    const prepared = Object.freeze({
        context,
        lines,
    });
    preparedMemoryPromptSections.add(prepared);
    return prepared;
}
/** Keep async preparation run-scoped while a context engine assembles synchronously. */
export async function runWithPreparedMemoryPromptSection(params, run) {
    const prepared = await prepareMemoryPromptSection(params);
    return activePreparedMemoryPromptSection.run(prepared, run);
}
export function getActivePreparedMemoryPromptSection() {
    return activePreparedMemoryPromptSection.getStore();
}
export function buildMemoryPromptSection(params, prepared) {
    if (prepared) {
        // Run-scoped prompt state must never cross agent/session/tool boundaries.
        if (!preparedMemoryPromptSections.has(prepared) ||
            !preparedMemoryPromptContextMatches(prepared, params)) {
            throw new Error("prepared memory prompt section does not match the current run");
        }
        return [...prepared.lines];
    }
    const synchronous = buildSynchronousMemoryPromptSection(params);
    return [...synchronous.primary, ...synchronous.supplements.flatMap((entry) => entry.lines)];
}
export function listMemoryPromptSupplements() {
    return [...requireActivePluginRegistry().memoryPromptSupplements];
}
export function listMemoryPromptPreparations() {
    return [...requireActivePluginRegistry().memoryPromptPreparations];
}
export function resolveMemoryFlushPlan(params) {
    return getMemoryCapability()?.capability.flushPlanResolver?.(params) ?? null;
}
export function getMemoryRuntime() {
    return getMemoryCapability()?.capability.runtime;
}
let standaloneMemoryManagerActive = false;
// Standalone managers are intentionally absent from the active plugin registry.
export function setStandaloneMemoryManagerActive(active) {
    standaloneMemoryManagerActive = active;
}
export function hasMemoryRuntime() {
    return standaloneMemoryManagerActive || getMemoryRuntime() !== undefined;
}
function cloneMemoryPublicArtifact(artifact) {
    const agentIds = Array.isArray(artifact.agentIds) ? artifact.agentIds : [];
    return {
        ...artifact,
        agentIds: [...agentIds],
    };
}
// The sort below dereferences these fields, so a plugin-supplied artifact
// missing any of them would crash every status/bridge consumer.
function isValidMemoryPublicArtifact(artifact) {
    return (typeof artifact?.kind === "string" &&
        typeof artifact.workspaceDir === "string" &&
        typeof artifact.relativePath === "string" &&
        typeof artifact.absolutePath === "string" &&
        typeof artifact.contentType === "string");
}
export async function listActiveMemoryPublicArtifacts(params) {
    const capability = getMemoryCapability();
    const pluginId = capability?.pluginId;
    const listed = (await capability?.capability.publicArtifacts?.listArtifacts(params)) ?? [];
    if (!Array.isArray(listed)) {
        log.warn(`ignoring public memory artifacts from plugin "${pluginId}": not an array`);
        return [];
    }
    const artifacts = listed.filter(isValidMemoryPublicArtifact);
    if (artifacts.length < listed.length) {
        log.warn(`ignoring ${listed.length - artifacts.length} malformed public memory artifact(s) from plugin "${pluginId}": artifacts must include string kind, workspaceDir, relativePath, absolutePath, and contentType`);
    }
    return artifacts.map(cloneMemoryPublicArtifact).toSorted((left, right) => {
        const workspaceOrder = left.workspaceDir.localeCompare(right.workspaceDir);
        if (workspaceOrder !== 0) {
            return workspaceOrder;
        }
        const relativePathOrder = left.relativePath.localeCompare(right.relativePath);
        if (relativePathOrder !== 0) {
            return relativePathOrder;
        }
        const kindOrder = left.kind.localeCompare(right.kind);
        if (kindOrder !== 0) {
            return kindOrder;
        }
        const contentTypeOrder = left.contentType.localeCompare(right.contentType);
        if (contentTypeOrder !== 0) {
            return contentTypeOrder;
        }
        const agentOrder = left.agentIds.join("\0").localeCompare(right.agentIds.join("\0"));
        if (agentOrder !== 0) {
            return agentOrder;
        }
        return left.absolutePath.localeCompare(right.absolutePath);
    });
}
export function clearMemoryPluginState() {
    const registry = requireActivePluginRegistry();
    registry.memoryCapabilities = [];
    registry.memoryCorpusSupplements = [];
    registry.memoryPromptPreparations = [];
    registry.memoryPromptSupplements = [];
}
