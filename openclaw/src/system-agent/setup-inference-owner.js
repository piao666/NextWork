import { isDeepStrictEqual } from "node:util";
import { formatErrorMessage } from "../infra/errors.js";
import { revalidateSetupInferenceOwner } from "./revalidate-inference-owner.js";
import { SetupInferenceOwnerDriftError, } from "./setup-inference-core.js";
function hasSameOwnerPluginArtifacts(binding, snapshot) {
    return (isDeepStrictEqual(binding.ownerPluginIds, snapshot.ownerPluginIds) &&
        isDeepStrictEqual(binding.ownerPluginArtifacts, snapshot.ownerPluginArtifacts));
}
/**
 * Revalidate the successful probe's owner against current config. Any drift
 * throws SetupInferenceOwnerDriftError, which activation returns as an auth
 * failure result — a throw that escapes here would crash the onboarding ladder.
 */
export async function revalidateStableSetupInferenceOwner(params) {
    let binding;
    try {
        binding = await revalidateSetupInferenceOwner({
            route: params.route,
            auth: params.auth,
            deps: params.deps,
        });
    }
    catch (error) {
        throw new SetupInferenceOwnerDriftError(`The verified inference owner changed before activation completed. Retry the inference check. (${formatErrorMessage(error)})`, { cause: error });
    }
    if (!params.stagedOwnerPluginArtifacts ||
        !hasSameOwnerPluginArtifacts(binding, params.stagedOwnerPluginArtifacts)) {
        throw new SetupInferenceOwnerDriftError("The verified inference owner changed before activation completed. Retry the inference check. (The owner plugin runtime changed during its live test.)");
    }
    return binding;
}
