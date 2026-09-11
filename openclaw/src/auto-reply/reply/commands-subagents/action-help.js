import { commandReply } from "../command-gates.js";
import { buildSubagentsHelp } from "./shared.js";
export function handleSubagentsHelpAction() {
    return commandReply(buildSubagentsHelp());
}
