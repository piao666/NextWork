import { isRecord } from "@openclaw/normalization-core/record-coerce";
const MODEL_CONTEXT_TOKENS_REPLACEMENT = "models.providers.<provider>.models[].contextTokens";
function hasLegacyContextBudgetConfig(root) {
    const providers = isRecord(root.models) ? root.models.providers : undefined;
    if (isRecord(providers) &&
        Object.values(providers).some((provider) => isRecord(provider) &&
            (Object.hasOwn(provider, "contextTokens") || Object.hasOwn(provider, "contextWindow")))) {
        return true;
    }
    const agents = root.agents;
    if (!isRecord(agents)) {
        return false;
    }
    if (isRecord(agents.defaults) && Object.hasOwn(agents.defaults, "contextTokens")) {
        return true;
    }
    if (isRecord(agents.entries) &&
        Object.values(agents.entries).some((entry) => isRecord(entry) && Object.hasOwn(entry, "contextTokens"))) {
        return true;
    }
    return (Array.isArray(agents.list) &&
        agents.list.some((entry) => isRecord(entry) && Object.hasOwn(entry, "contextTokens")));
}
function removeAgentContextTokens(root, changes, warnings) {
    const agents = root.agents;
    if (!isRecord(agents)) {
        return;
    }
    const removeContextTokens = (record, path) => {
        if (!isRecord(record) || !Object.hasOwn(record, "contextTokens")) {
            return;
        }
        delete record.contextTokens;
        changes.push({ path, message: `Removed ${path}.` });
        warnings.push({
            path,
            message: `${path} cannot be represented per model; use ${MODEL_CONTEXT_TOKENS_REPLACEMENT} instead.`,
        });
    };
    removeContextTokens(agents.defaults, "agents.defaults.contextTokens");
    const entries = agents.entries;
    if (isRecord(entries)) {
        for (const [agentId, entry] of Object.entries(entries)) {
            removeContextTokens(entry, `agents.entries.${agentId}.contextTokens`);
        }
    }
    if (Array.isArray(agents.list)) {
        for (const [index, entry] of agents.list.entries()) {
            removeContextTokens(entry, `agents.list[${index}].contextTokens`);
        }
    }
}
function migrateProviderContextBudgets(root, changes, warnings) {
    const providers = isRecord(root.models) ? root.models.providers : undefined;
    if (!isRecord(providers)) {
        return;
    }
    for (const [providerId, provider] of Object.entries(providers)) {
        if (!isRecord(provider)) {
            continue;
        }
        for (const key of ["contextTokens", "contextWindow"]) {
            if (!Object.hasOwn(provider, key)) {
                continue;
            }
            const sourcePath = `models.providers.${providerId}.${key}`;
            if (Array.isArray(provider.models) && provider.models.length > 0) {
                for (const [index, model] of provider.models.entries()) {
                    if (!isRecord(model) || model[key] !== undefined) {
                        continue;
                    }
                    model[key] = provider[key];
                    changes.push({
                        path: sourcePath,
                        message: `${sourcePath} → models.providers.${providerId}.models[${index}].${key}.`,
                    });
                }
                delete provider[key];
                changes.push({
                    path: sourcePath,
                    message: `Removed ${sourcePath} after baking it into explicit model entries.`,
                });
                continue;
            }
            delete provider[key];
            changes.push({ path: sourcePath, message: `Removed ${sourcePath}.` });
            warnings.push({
                path: sourcePath,
                message: `${sourcePath} had no explicit model entries to receive its value; use ${MODEL_CONTEXT_TOKENS_REPLACEMENT} instead.`,
            });
        }
    }
}
export function migrateLegacyContextBudgetConfig(raw) {
    if (!isRecord(raw) || !hasLegacyContextBudgetConfig(raw)) {
        return { config: raw, changed: false, changes: [], warnings: [] };
    }
    const next = structuredClone(raw);
    const changes = [];
    const warnings = [];
    migrateProviderContextBudgets(next, changes, warnings);
    removeAgentContextTokens(next, changes, warnings);
    return changes.length > 0
        ? { config: next, changed: true, changes, warnings }
        : { config: raw, changed: false, changes, warnings };
}
