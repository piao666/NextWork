export function resolveUserTurnTranscriptAdmission(params) {
    return "logicalTurnId" in params.receipt
        ? params.receipt
        : {
            ...params.receipt,
            logicalTurnId: params.logicalTurnId,
            role: "user",
        };
}
