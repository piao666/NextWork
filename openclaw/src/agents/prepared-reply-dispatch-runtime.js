import { createAbortError, racePromiseWithAbortSignal } from "../infra/abort-signal.js";
import { resolvePublishedModelCatalogOwner } from "./prepared-model-catalog-owner.js";
import { PreparedModelRuntimeOwnerNotPublishedError } from "./prepared-model-runtime.errors.js";
const EMPTY_REPLY_DISPATCH_PUBLICATION = Object.freeze({
    runtimes: Object.freeze([]),
});
function createReplyDispatchRuntime(runtimeOwner) {
    const snapshot = runtimeOwner.snapshot;
    const owner = resolvePublishedModelCatalogOwner(snapshot);
    const pluginGeneration = runtimeOwner.pluginGeneration;
    const inboundPluginRegistry = pluginGeneration?.inboundPluginRegistry;
    if (!pluginGeneration || !inboundPluginRegistry) {
        throw new PreparedModelRuntimeOwnerNotPublishedError(`prepared inbound plugin registry was not published for ${snapshot.agentDir}`);
    }
    return Object.freeze({
        agentId: owner.agentId,
        agentDir: owner.agentDir,
        workspaceDir: owner.workspaceDir,
        config: owner.config,
        modelCatalog: owner.modelCatalog,
        inboundPluginRegistry,
        pluginGeneration,
    });
}
function buildReplyDispatchPublication(owners) {
    const runtimes = [...owners]
        .filter((owner) => owner.provenance === "configured")
        .map((owner) => {
        if (!owner.snapshot || owner.needsRefresh || owner.pending) {
            throw new PreparedModelRuntimeOwnerNotPublishedError(`prepared reply dispatch runtime owner was not published for ${owner.input.agentId ?? owner.input.agentDir}`);
        }
        return createReplyDispatchRuntime(owner);
    })
        .toSorted((left, right) => left.agentId.localeCompare(right.agentId));
    if (new Set(runtimes.map((runtime) => runtime.agentId)).size !== runtimes.length) {
        throw new PreparedModelRuntimeOwnerNotPublishedError("prepared reply dispatch runtime publication contains duplicate configured agents");
    }
    return Object.freeze({ runtimes: Object.freeze(runtimes) });
}
function removeReplyDispatchRuntimeProjections(publication, agentIds) {
    if (agentIds.size === 0) {
        return publication;
    }
    return Object.freeze({
        runtimes: Object.freeze(publication.runtimes.filter((runtime) => !agentIds.has(runtime.agentId))),
    });
}
function replaceReplyDispatchRuntimeProjections(publication, replacement, agentIds) {
    return Object.freeze({
        runtimes: Object.freeze([
            ...publication.runtimes.filter((runtime) => !agentIds.has(runtime.agentId)),
            ...replacement.runtimes,
        ].toSorted((left, right) => left.agentId.localeCompare(right.agentId))),
    });
}
/** Reads one immutable configured Gateway dispatch generation without activating an owner. */
export class PreparedReplyDispatchPublicationOwner {
    host;
    #publication = EMPTY_REPLY_DISPATCH_PUBLICATION;
    constructor(host) {
        this.host = host;
    }
    clear() {
        this.#publication = EMPTY_REPLY_DISPATCH_PUBLICATION;
    }
    advanceConfig(config) {
        this.#publication = Object.freeze({
            runtimes: Object.freeze(this.#publication.runtimes.map((runtime) => Object.freeze({ ...runtime, config }))),
        });
    }
    rebuild(owners) {
        this.#publication = this.host.isGatewayLifecycleActive()
            ? buildReplyDispatchPublication(owners)
            : EMPTY_REPLY_DISPATCH_PUBLICATION;
    }
    remove(agentIds) {
        this.#publication = removeReplyDispatchRuntimeProjections(this.#publication, agentIds);
    }
    replace(owners) {
        const replacements = buildReplyDispatchPublication(owners);
        this.#publication = replaceReplyDispatchRuntimeProjections(this.#publication, replacements, new Set(replacements.runtimes.map((runtime) => runtime.agentId)));
    }
    load = async ({ agentId, abortSignal, }) => {
        for (;;) {
            if (abortSignal?.aborted) {
                throw createAbortError("Prepared reply dispatch admission aborted", {
                    cause: abortSignal.reason,
                });
            }
            if (!this.host.isGatewayLifecycleActive()) {
                return undefined;
            }
            const replacement = this.host.getPendingReplacement();
            if (replacement) {
                await racePromiseWithAbortSignal(replacement, abortSignal);
                continue;
            }
            const pendingOwner = this.host.getPendingOwnerPublication(agentId);
            if (pendingOwner) {
                await racePromiseWithAbortSignal(pendingOwner, abortSignal);
                continue;
            }
            const matches = this.#publication.runtimes.filter((runtime) => runtime.agentId === agentId);
            if (matches.length !== 1) {
                throw new PreparedModelRuntimeOwnerNotPublishedError(`prepared reply dispatch runtime owner was not published for ${agentId}`);
            }
            return matches[0];
        }
    };
}
