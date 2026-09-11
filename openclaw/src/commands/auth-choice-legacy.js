import { resolveManifestDeprecatedProviderAuthChoice } from "../plugins/provider-auth-choices.js";
const LEGACY_REPLACEMENT_AUTH_CHOICES = new Set(["claude-cli"]);
function resolveLegacyCliBackendChoice(choice, params) {
    if (!LEGACY_REPLACEMENT_AUTH_CHOICES.has(choice)) {
        return undefined;
    }
    return resolveManifestDeprecatedProviderAuthChoice(choice, params);
}
function resolveReplacementLabel(choiceLabel) {
    return choiceLabel.trim() || "the replacement auth choice";
}
/** Map old onboard auth choices to their current provider-backed choices. */
export function normalizeLegacyOnboardAuthChoice(authChoice, params) {
    if (authChoice === "oauth") {
        // Pre-manifest spelling of Anthropic setup-token auth. Normalizing here is
        // what keeps it out of the CLI choice lists: every onboard surface runs this
        // first, so no downstream validator ever sees "oauth".
        return "setup-token";
    }
    if (typeof authChoice === "string") {
        const deprecatedChoice = resolveLegacyCliBackendChoice(authChoice, params);
        if (deprecatedChoice) {
            return deprecatedChoice.choiceId;
        }
    }
    return authChoice;
}
/** Return true when an auth choice is a deprecated provider alias. */
export function isDeprecatedAuthChoice(authChoice, params) {
    return (typeof authChoice === "string" && Boolean(resolveLegacyCliBackendChoice(authChoice, params)));
}
/** Resolve the current replacement and warning text for a deprecated auth choice. */
export function resolveDeprecatedAuthChoiceReplacement(authChoice, params) {
    if (typeof authChoice !== "string") {
        return undefined;
    }
    const deprecatedChoice = resolveLegacyCliBackendChoice(authChoice, params);
    if (!deprecatedChoice) {
        return undefined;
    }
    const replacementLabel = resolveReplacementLabel(deprecatedChoice.choiceLabel);
    return {
        normalized: deprecatedChoice.choiceId,
        message: `Auth choice "${authChoice}" is deprecated; using ${replacementLabel} setup instead.`,
    };
}
/** Format the non-interactive error shown when a deprecated auth choice was supplied. */
export function formatDeprecatedNonInteractiveAuthChoiceError(authChoice, params) {
    const replacement = resolveDeprecatedAuthChoiceReplacement(authChoice, params);
    if (!replacement) {
        return undefined;
    }
    return [
        `Auth choice "${authChoice}" is deprecated.`,
        `Use "--auth-choice ${replacement.normalized}".`,
    ].join("\n");
}
