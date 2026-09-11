/** Isolate diagnostic observers from authoritative service-control mutations. */
export function createGatewayLifecycleMutationReporter(onMutation) {
    return (mode) => {
        try {
            onMutation?.({ mode });
        }
        catch {
            // Audit observers are diagnostic; never interrupt service control.
        }
    };
}
