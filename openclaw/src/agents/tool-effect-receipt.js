const toolEffectReceipts = new WeakMap();
/** Resolve the strongest effect fact available at the terminal lifecycle owner. */
export function buildToolEffectReceipt(params) {
    if (!params.executionStarted) {
        // Hooks and approvals may have run before implementation entry. Only their
        // explicit no-start proof can upgrade this otherwise-uncertain boundary.
        return { state: "uncertain" };
    }
    if (params.replaySafe) {
        return {
            state: params.outcome === "success" ? "read_completed" : "failed_no_effect",
        };
    }
    return {
        state: params.mutatingAction && params.outcome === "success" ? "mutation_committed" : "uncertain",
    };
}
/** Bind provenance to the exact host-owned value crossing the next boundary. */
export function registerToolEffectReceipt(target, receipt) {
    if ((typeof target === "object" && target !== null) || typeof target === "function") {
        toolEffectReceipts.set(target, receipt);
    }
    return target;
}
/** Move one receipt across a host-owned projection without making it model-visible. */
export function transferToolEffectReceipt(source, target) {
    const receipt = consumeToolEffectReceipt(source);
    if (receipt) {
        registerToolEffectReceipt(target, receipt);
    }
}
/** Consume provenance once so copied or replayed values cannot inherit authority. */
export function consumeToolEffectReceipt(target) {
    if ((typeof target !== "object" || target === null) && typeof target !== "function") {
        return undefined;
    }
    const receipt = toolEffectReceipts.get(target);
    toolEffectReceipts.delete(target);
    return receipt;
}
/** Return whether one recorded operation state proves that no mutation could have occurred. */
export function toolEffectStateProvesNoEffect(state) {
    return state === "not_started" || state === "read_completed" || state === "failed_no_effect";
}
