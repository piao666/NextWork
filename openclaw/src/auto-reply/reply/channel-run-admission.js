import { createOperationalRunInstanceRef, prepareAgentRunAdmission, } from "../../agents/admitted-run-context.js";
import { consumeChannelAdmissionEvidence, recordChannelAdmissionDecision, } from "../../channels/message-access/admission-evidence.js";
/** Adapt one opaque channel carrier to the canonical admitted-run facts and decision FIFO. */
export function consumeChannelRunAdmission(evidence) {
    const admission = consumeChannelAdmissionEvidence(evidence);
    return Object.freeze({
        ingressState: admission.ingressState,
        facts: Object.freeze({
            invoker: admission.invoker,
            ...(admission.assuranceRef
                ? {
                    assurance: [
                        {
                            kind: "channel-admission",
                            rawEvidenceRef: admission.assuranceRef,
                            // Core verified the registered record/epoch/scope handoff; the
                            // native plugin remains the remote participant-fact producer.
                            strength: "boundary-verified",
                        },
                    ],
                }
                : {}),
        }),
        onAdmitted: (context) => {
            const token = context.executionIdentityToken;
            if (token && admission.decisionCoverage && admission.identifierAuthentication) {
                recordChannelAdmissionDecision({
                    contextId: token.contextId,
                    executionId: token.executionId,
                    runId: token.runId,
                    occurredAt: token.createdAt,
                    coverageState: admission.decisionCoverage,
                    identifierAuthentication: admission.identifierAuthentication,
                });
            }
        },
    });
}
/** Defer evidence consumption until the selected runtime actually admits the run. */
export function prepareChannelRunAdmission(params) {
    const operationalRunInstance = createOperationalRunInstanceRef(params.runId);
    let prepared;
    let closed = false;
    return Object.freeze({
        operationalRunInstance,
        admit: (runtimeKind, runtimeInstanceId) => {
            if (closed) {
                return Promise.reject(new Error("prepared execution context is already closed"));
            }
            if (!prepared) {
                const channelAdmission = consumeChannelRunAdmission(params.evidence);
                prepared = prepareAgentRunAdmission({
                    cfg: params.cfg,
                    operationalRunInstance,
                    facts: {
                        runId: params.runId,
                        agentId: params.agentId,
                        ingress: {
                            kind: params.ingressKind,
                            boundary: params.boundary,
                            state: channelAdmission.ingressState,
                        },
                        ...channelAdmission.facts,
                    },
                    onAdmitted: (context) => {
                        channelAdmission.onAdmitted(context);
                        params.onAdmitted?.(context);
                    },
                });
            }
            return prepared.admit(runtimeKind, runtimeInstanceId);
        },
        close: () => {
            closed = true;
            prepared?.close();
        },
    });
}
