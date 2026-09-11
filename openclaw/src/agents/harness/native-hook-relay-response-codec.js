/** Render the native Codex hook responses shared by server and cold client paths. */
export const codexNativeHookRelayResponseCodec = {
    renderNoopResponse() {
        // Codex treats empty stdout plus exit 0 as no decision/no additional context.
        return { stdout: "", stderr: "", exitCode: 0 };
    },
    renderPreToolUseBlockResponse(reason, failureDisposition) {
        return {
            stdout: `${JSON.stringify({
                hookSpecificOutput: {
                    hookEventName: "PreToolUse",
                    permissionDecision: "deny",
                    permissionDecisionReason: reason,
                },
            })}\n`,
            stderr: "",
            exitCode: 0,
            ...(failureDisposition ? { failureDisposition } : {}),
        };
    },
    renderPermissionDecisionResponse(decision, message) {
        return {
            stdout: `${JSON.stringify({
                hookSpecificOutput: {
                    hookEventName: "PermissionRequest",
                    decision: decision === "allow"
                        ? { behavior: "allow" }
                        : {
                            behavior: "deny",
                            message: message?.trim() || "Denied by OpenClaw",
                        },
                },
            })}\n`,
            stderr: "",
            exitCode: 0,
        };
    },
};
