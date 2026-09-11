import { note } from "../../packages/terminal-core/src/note.js";
import { formatErrorMessage } from "../infra/errors.js";
import { shortenHomePath } from "../utils.js";
/** Keep one unusable agent database from aborting sibling Doctor work. */
export function runDoctorAgentDatabaseOperation(params) {
    try {
        return { ok: true, value: params.run() };
    }
    catch (error) {
        note(`- Agent ${params.agentId} database ${shortenHomePath(params.path)}: ${formatErrorMessage(error)}`, "Doctor warnings");
        return { ok: false };
    }
}
