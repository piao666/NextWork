import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { registerContextEngineInRegistry } from "../context-engine/registry.js";
import { registerPluginInteractiveHandlerInRegistry } from "./interactive-registry.js";
import { defaultSlotIdForKey } from "./slots.js";
export function createCapabilityRegistrars(state) {
    const { registry, reportRegistrationError, reportRegistrationWarning } = state;
    const registerDetachedTaskRuntime = (record, runtime) => {
        const existing = registry.detachedTaskRuntimes[0];
        if (existing && existing.pluginId !== record.id) {
            reportRegistrationError(record, `detached task runtime already registered by ${existing.pluginId}`);
            return;
        }
        const next = { pluginId: record.id, runtime };
        if (existing) {
            registry.detachedTaskRuntimes.splice(0, 1, next);
        }
        else {
            registry.detachedTaskRuntimes.push(next);
        }
    };
    const registerInteractiveHandler = (record, registration) => {
        const result = registerPluginInteractiveHandlerInRegistry(registry, record.id, registration, {
            pluginName: record.name,
            pluginRoot: record.rootDir,
        });
        if (!result.ok) {
            reportRegistrationWarning(record, result.error ?? "interactive handler registration failed");
        }
    };
    const registerContextEngine = (record, id, factory, registrationMode) => {
        const normalizedId = normalizeOptionalString(id) ?? "";
        if (!normalizedId) {
            reportRegistrationError(record, "context engine registration missing id");
            return;
        }
        if (typeof factory !== "function") {
            reportRegistrationError(record, `context engine "${normalizedId}" registration missing factory`);
            return;
        }
        if (normalizedId === defaultSlotIdForKey("contextEngine")) {
            reportRegistrationError(record, `context engine id reserved by core: ${normalizedId}`);
            return;
        }
        const result = registerContextEngineInRegistry(registry, normalizedId, factory, `plugin:${record.id}`, {
            allowSameOwnerRefresh: true,
            lifecycle: registrationMode === "full" ? "runtime" : "readOnlyDiscovery",
        });
        if (!result.ok) {
            reportRegistrationError(record, `context engine already registered: ${normalizedId} (${result.existingOwner})`);
            return;
        }
        if (!record.contextEngineIds?.includes(normalizedId)) {
            record.contextEngineIds = [...(record.contextEngineIds ?? []), normalizedId];
        }
    };
    const registerCompactionProvider = (record, provider) => {
        const id = normalizeOptionalString(provider
            ?.id);
        if (!id) {
            reportRegistrationError(record, "compaction provider registration missing id");
            return;
        }
        if (typeof provider?.summarize !== "function") {
            reportRegistrationError(record, `compaction provider "${id}" registration missing summarize`);
            return;
        }
        const existing = registry.compactionProviders.find((entry) => entry.provider.id === id);
        if (existing) {
            const ownerDetail = existing.ownerPluginId ? ` (owner: ${existing.ownerPluginId})` : "";
            reportRegistrationError(record, `compaction provider already registered: ${id}${ownerDetail}`);
            return;
        }
        registry.compactionProviders.push({ provider, ownerPluginId: record.id });
    };
    return {
        registerDetachedTaskRuntime,
        registerInteractiveHandler,
        registerContextEngine,
        registerCompactionProvider,
    };
}
