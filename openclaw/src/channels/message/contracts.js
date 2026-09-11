import { channelMessageLiveCapabilities, channelMessageReceiveAckPolicies, durableFinalDeliveryCapabilities, livePreviewFinalizerCapabilities, } from "./types.js";
/**
 * Lists declared receive acknowledgement policies, including the default policy fallback.
 */
function listDeclaredReceiveAckPolicies(receive) {
    const declared = receive?.supportedAckPolicies?.length
        ? receive.supportedAckPolicies
        : receive?.defaultAckPolicy
            ? [receive.defaultAckPolicy]
            : [];
    return channelMessageReceiveAckPolicies.filter((policy) => declared.includes(policy));
}
/**
 * Verifies proof callbacks for every declared durable-final delivery capability.
 */
export async function verifyDurableFinalCapabilityProofs(params) {
    const results = [];
    for (const capability of durableFinalDeliveryCapabilities) {
        // Iterate over the canonical capability list so missing declarations still produce
        // not_declared records and result ordering stays stable for tests and reports.
        if (params.capabilities?.[capability] !== true) {
            results.push({ capability, status: "not_declared" });
            continue;
        }
        const proof = params.proofs[capability];
        if (!proof) {
            throw new Error(`${params.adapterName} declares durable final capability "${capability}" without a contract proof`);
        }
        await proof();
        results.push({ capability, status: "verified" });
    }
    return results;
}
/**
 * Verifies proof callbacks for every declared live-preview finalizer capability.
 */
async function verifyLivePreviewFinalizerCapabilityProofs(params) {
    const results = [];
    for (const capability of livePreviewFinalizerCapabilities) {
        if (params.capabilities?.[capability] !== true) {
            results.push({ capability, status: "not_declared" });
            continue;
        }
        const proof = params.proofs[capability];
        if (!proof) {
            throw new Error(`${params.adapterName} declares live preview finalizer capability "${capability}" without a contract proof`);
        }
        await proof();
        results.push({ capability, status: "verified" });
    }
    return results;
}
/**
 * Verifies proof callbacks for every declared live message capability.
 */
async function verifyChannelMessageLiveCapabilityProofs(params) {
    const results = [];
    for (const capability of channelMessageLiveCapabilities) {
        if (params.capabilities?.[capability] !== true) {
            results.push({ capability, status: "not_declared" });
            continue;
        }
        const proof = params.proofs[capability];
        if (!proof) {
            throw new Error(`${params.adapterName} declares live capability "${capability}" without a contract proof`);
        }
        await proof();
        results.push({ capability, status: "verified" });
    }
    return results;
}
/**
 * Verifies proof callbacks for every declared receive acknowledgement policy.
 */
async function verifyChannelMessageReceiveAckPolicyProofs(params) {
    const declared = new Set(listDeclaredReceiveAckPolicies(params.receive));
    const results = [];
    for (const policy of channelMessageReceiveAckPolicies) {
        if (!declared.has(policy)) {
            results.push({ policy, status: "not_declared" });
            continue;
        }
        const proof = params.proofs[policy];
        if (!proof) {
            throw new Error(`${params.adapterName} declares receive ack policy "${policy}" without a contract proof`);
        }
        await proof();
        results.push({ policy, status: "verified" });
    }
    return results;
}
/**
 * Verifies durable-final proofs from a channel message adapter declaration.
 */
export async function verifyChannelMessageAdapterCapabilityProofs(params) {
    return await verifyDurableFinalCapabilityProofs({
        adapterName: params.adapterName,
        capabilities: params.adapter.durableFinal?.capabilities,
        proofs: params.proofs,
    });
}
/**
 * Verifies receive acknowledgement proofs from a channel message adapter declaration.
 */
export async function verifyChannelMessageReceiveAckPolicyAdapterProofs(params) {
    return await verifyChannelMessageReceiveAckPolicyProofs({
        adapterName: params.adapterName,
        receive: params.adapter.receive,
        proofs: params.proofs,
    });
}
/**
 * Verifies live-preview finalizer proofs from a channel message adapter declaration.
 */
export async function verifyChannelMessageLiveFinalizerProofs(params) {
    return await verifyLivePreviewFinalizerCapabilityProofs({
        adapterName: params.adapterName,
        capabilities: params.adapter.live?.finalizer?.capabilities,
        proofs: params.proofs,
    });
}
/**
 * Verifies live message capability proofs from a channel message adapter declaration.
 */
export async function verifyChannelMessageLiveCapabilityAdapterProofs(params) {
    return await verifyChannelMessageLiveCapabilityProofs({
        adapterName: params.adapterName,
        capabilities: params.adapter.live?.capabilities,
        proofs: params.proofs,
    });
}
