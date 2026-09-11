import { getMachineOutputCommandPath } from "../machine-output-argv.js";
export function isNodesMachineOutput(argv) {
    const [, command] = getMachineOutputCommandPath(argv, 2);
    return command === "invoke" || command === "approve" || command === "reject";
}
