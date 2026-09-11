/**
 * Infers a non-interactive auth choice from explicit CLI flags.
 *
 * This keeps setup deterministic when users provide API-key flags without also
 * passing `--auth`, including plugin-defined provider auth flags.
 */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveProviderOnboardAuthFlags } from "../../../plugins/provider-auth-choices.js";
import { CORE_ONBOARD_AUTH_FLAGS } from "../../onboard-core-auth-flags.js";
function hasStringValue(value) {
    return typeof value === "string" ? Boolean(normalizeOptionalString(value)) : Boolean(value);
}
/** Infers auth choice from core, plugin, and custom provider API-key flags. */
export function inferAuthChoiceFromFlags(opts, params) {
    const flags = [
        ...CORE_ONBOARD_AUTH_FLAGS,
        // Only trusted manifests can influence implicit auth choice; untrusted
        // workspace plugins require the user to choose them explicitly.
        ...resolveProviderOnboardAuthFlags({
            config: params?.config,
            workspaceDir: params?.workspaceDir,
            env: params?.env,
            includeUntrustedWorkspacePlugins: false,
        }),
    ];
    const matches = flags
        .filter(({ optionKey }) => hasStringValue(opts[optionKey]))
        .map((flag) => ({
        optionKey: flag.optionKey,
        authChoice: flag.authChoice,
        label: flag.cliFlag,
    }));
    if (hasStringValue(opts.customBaseUrl) ||
        hasStringValue(opts.customModelId) ||
        hasStringValue(opts.customApiKey)) {
        matches.push({
            optionKey: "customBaseUrl",
            authChoice: "custom-api-key",
            label: "--custom-base-url/--custom-model-id/--custom-api-key",
        });
    }
    return {
        choice: matches[0]?.authChoice,
        matches,
    };
}
