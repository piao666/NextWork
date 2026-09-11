import { resolveGlobalMap } from "../../shared/global-singleton.js";
const registeredConfiguredBindingConsumers = resolveGlobalMap(Symbol.for("openclaw.configuredBindingConsumers"), "plugin-registry");
/**
 * Lists registered configured binding consumers in registration order.
 */
export function listConfiguredBindingConsumers() {
    return [...registeredConfiguredBindingConsumers.values()];
}
/**
 * Finds the first configured binding consumer that supports a raw binding rule.
 */
export function resolveConfiguredBindingConsumer(binding) {
    for (const consumer of listConfiguredBindingConsumers()) {
        if (consumer.supports(binding)) {
            return consumer;
        }
    }
    return null;
}
/**
 * Registers a configured binding consumer idempotently by trimmed id.
 */
export function registerConfiguredBindingConsumer(consumer) {
    const id = consumer.id.trim();
    if (!id) {
        throw new Error("Configured binding consumer id is required");
    }
    const existing = registeredConfiguredBindingConsumers.get(id);
    if (existing) {
        return;
    }
    registeredConfiguredBindingConsumers.set(id, {
        ...consumer,
        id,
    });
}
