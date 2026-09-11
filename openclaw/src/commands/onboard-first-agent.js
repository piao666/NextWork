import { validateFirstOnboardingAgentName } from "./onboard-agent.js";
export async function promptFirstOnboardingAgent(hasAuthoredRoster, requestedName, prompter, nonInteractive = false) {
    if (hasAuthoredRoster) {
        return undefined;
    }
    const name = requestedName ??
        (nonInteractive
            ? "main"
            : await prompter.text({
                message: "What should we call your first agent?",
                initialValue: "main",
                validate: validateFirstOnboardingAgentName,
            }));
    return { name };
}
export async function showSessionMigrationWarnings(prompter, warnings) {
    if (warnings?.length) {
        await prompter.note(warnings.join("\n"), "Session history migration");
    }
}
