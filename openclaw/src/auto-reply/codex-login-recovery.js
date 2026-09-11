const AUTH_PROFILE_LOGIN_REASONS = new Set([
    "auth",
    "auth_permanent",
    "session_expired",
]);
/** Builds login recovery only from OAuth evidence, never from a provider name alone. */
export function buildCodexLoginRecovery(evidence) {
    const provider = evidence.provider?.trim().toLowerCase().replace(/_/gu, "-");
    const needsLogin = evidence.oauthReason !== null && evidence.oauthReason !== undefined
        ? true
        : evidence.authMode === "oauth" &&
            evidence.failoverReason !== undefined &&
            AUTH_PROFILE_LOGIN_REASONS.has(evidence.failoverReason);
    if ((provider !== "openai" && provider !== "codex") || !needsLogin) {
        return undefined;
    }
    return {
        hint: "OpenAI needs a new login. Send `/login codex` from a private chat or Web UI session. Where shown, you can also select **Log in to Codex**.",
        presentation: {
            blocks: [
                {
                    type: "buttons",
                    buttons: [
                        {
                            label: "Log in to Codex",
                            action: { type: "command", command: "/login codex" },
                        },
                    ],
                },
            ],
        },
    };
}
