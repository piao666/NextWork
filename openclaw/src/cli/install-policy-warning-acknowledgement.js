import { sanitizeTerminalText } from "../../packages/terminal-core/src/safe-text.js";
import { promptText } from "./prompt.js";
function canPromptForInstallPolicyWarning() {
    return process.stdin.isTTY && process.stdout.isTTY;
}
export function resolveInstallPolicyWarningAcknowledgementCliOptions(params) {
    const canPrompt = !params.acknowledgeInstallPolicyWarning &&
        params.allowPrompt !== false &&
        canPromptForInstallPolicyWarning();
    return {
        ...(params.dangerouslyForceUnsafeInstall ? { dangerouslyForceUnsafeInstall: true } : {}),
        ...(params.acknowledgeInstallPolicyWarning
            ? {
                onInstallPolicyWarning: async () => ({ status: "approved" }),
            }
            : canPrompt
                ? {
                    onInstallPolicyWarning: async (request) => {
                        const targetName = sanitizeTerminalText(request.targetName);
                        const answer = await promptText(`type: '${targetName}' to ${request.requestMode} anyway\n> `);
                        return answer.trim() === targetName ? { status: "approved" } : { status: "declined" };
                    },
                }
                : {}),
    };
}
