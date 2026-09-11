import { hasKind } from "./slots.js";
export function createMemoryRegistrars(state) {
    const { registry, reportRegistrationError, reportRegistrationWarning } = state;
    const requireMemorySlot = (record, surface) => {
        if (!hasKind(record.kind, "memory")) {
            throw new Error(`only memory plugins can register a memory ${surface}`);
        }
        if (Array.isArray(record.kind) && record.kind.length > 1 && !record.memorySlotSelected) {
            reportRegistrationWarning(record, `dual-kind plugin not selected for memory slot; skipping memory ${surface} registration`);
            return false;
        }
        return true;
    };
    const registerMemoryCapability = (record, capability) => {
        if (requireMemorySlot(record, "capability")) {
            registry.memoryCapabilities.push({ pluginId: record.id, capability });
        }
    };
    const registerMemoryPromptSupplement = (record, builder) => {
        if (typeof builder !== "function") {
            reportRegistrationError(record, "memory prompt supplement registration missing builder");
            return;
        }
        registry.memoryPromptSupplements = registry.memoryPromptSupplements.filter((entry) => entry.pluginId !== record.id);
        registry.memoryPromptSupplements.push({ pluginId: record.id, builder });
    };
    const registerMemoryPromptPreparation = (record, prepare) => {
        if (typeof prepare !== "function") {
            reportRegistrationError(record, "memory prompt preparation registration missing prepare function");
            return;
        }
        registry.memoryPromptPreparations = registry.memoryPromptPreparations.filter((entry) => entry.pluginId !== record.id);
        registry.memoryPromptPreparations.push({ pluginId: record.id, prepare });
    };
    const registerMemoryCorpusSupplement = (record, supplement) => {
        registry.memoryCorpusSupplements = registry.memoryCorpusSupplements.filter((entry) => entry.pluginId !== record.id);
        registry.memoryCorpusSupplements.push({ pluginId: record.id, supplement });
    };
    return {
        registerMemoryCapability,
        registerMemoryPromptSupplement,
        registerMemoryPromptPreparation,
        registerMemoryCorpusSupplement,
    };
}
