import { stdin, stdout } from "node:process";
import { promptYesNo } from "./prompt.js";
export function resolveClawHubInstallConfirmation() {
    if (!stdin.isTTY || !stdout.isTTY) {
        return undefined;
    }
    return async () => await promptYesNo("Proceed with installation?");
}
