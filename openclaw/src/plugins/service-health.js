/** Keeps plugin service failures scoped to the registry generation that owns them. */
import { formatErrorMessage } from "../infra/errors.js";
const states = new WeakMap();
export function createPluginServiceHealthGeneration(registry) {
    const generation = Symbol("plugin-service-health-generation");
    const state = { generation, failures: new Map() };
    states.set(registry, state);
    const ownsGeneration = () => states.get(registry)?.generation === generation;
    return {
        createReporter(service) {
            let active = true;
            const canReport = () => active && ownsGeneration();
            return {
                health: {
                    reportFailure: (error) => {
                        if (!canReport()) {
                            return;
                        }
                        state.failures.set(service.service.id, {
                            pluginId: service.pluginId,
                            serviceId: service.service.id,
                            origin: service.origin,
                            error: formatErrorMessage(error),
                        });
                    },
                    clearFailure: () => {
                        if (canReport()) {
                            state.failures.delete(service.service.id);
                        }
                    },
                },
                revoke: () => {
                    active = false;
                },
            };
        },
        retire: () => {
            if (ownsGeneration()) {
                states.delete(registry);
            }
        },
    };
}
export function listPluginServiceHealthFailures(registry) {
    return [...(states.get(registry)?.failures.values() ?? [])].toSorted((left, right) => left.pluginId.localeCompare(right.pluginId) || left.serviceId.localeCompare(right.serviceId));
}
