/** Builds a failed system.run approval guard result with a structured code. */
export function systemRunApprovalGuardError(params) {
    const details = params.details ? { ...params.details } : {};
    return {
        ok: false,
        message: params.message,
        details: {
            code: params.code,
            ...details,
        },
    };
}
/** Builds the standard response for system.run calls that still need approval. */
export function systemRunApprovalRequired(runId) {
    return systemRunApprovalGuardError({
        code: "APPROVAL_REQUIRED",
        message: "approval required",
        details: { runId },
    });
}
