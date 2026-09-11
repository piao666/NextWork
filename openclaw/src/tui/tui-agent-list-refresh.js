import { err, ok } from "@openclaw/normalization-core/result";
import { formatTuiErrorMessage } from "./tui-formatters.js";
/** Refresh an authoritative agent roster without discarding the last good snapshot on failure. */
export async function refreshTuiAgentList(params) {
    try {
        params.apply(await params.load());
        return ok(undefined);
    }
    catch (error) {
        const message = formatTuiErrorMessage(error);
        params.reportError(message);
        return err(message);
    }
}
