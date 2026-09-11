const factsByIngress = new WeakMap();
export function attachAgentCommandAdmissionFacts(ingress, facts) {
    factsByIngress.set(ingress, facts);
}
export function getAgentCommandAdmissionFacts(ingress) {
    return factsByIngress.get(ingress);
}
/** Records the exact system attribution only after the recovery owner admits the attempt. */
export function attachAgentCommandRecoveryAdmissionFacts(ingress) {
    attachAgentCommandAdmissionFacts(ingress, {
        ingress: {
            kind: "recovery",
            boundary: "gateway.main-session-recovery",
            state: "present",
        },
        invoker: {
            state: "present",
            kind: "system",
            rawPrincipalRef: "openclaw.main-session-recovery",
        },
        assurance: [
            {
                kind: "runtime-binding",
                rawEvidenceRef: "gateway.main-session-recovery-owner",
                strength: "boundary-verified",
            },
        ],
    });
}
