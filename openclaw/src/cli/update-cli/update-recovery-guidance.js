import { formatCliCommand } from "../command-format.js";
export function resolveUnsafeUpdateRecoveryGuidance(reason) {
    const updateCommand = formatCliCommand("openclaw update");
    if (reason === "rollback-checkout-dirty") {
        return `From the update root shown above, run \`git status --short\`, resolve the reported changes, then rerun \`${updateCommand}\`.`;
    }
    return `Review the failed recovery step above, repair the checkout or installation, then rerun \`${updateCommand}\`.`;
}
