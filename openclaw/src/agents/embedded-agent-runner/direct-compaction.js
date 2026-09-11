/** Coordinates one direct compaction attempt through explicit lifecycle phases. */
import { formatErrorMessage } from "../../infra/errors.js";
import { executePreparedCompactionSession } from "./compaction-session-execution.js";
import { prepareDirectCompactionAttempt, } from "./direct-compaction-preparation.js";
import { buildPreparedCompactionRuntime, } from "./prepared-compaction-runtime.js";
export async function compactEmbeddedAgentSessionDirectOnce(params) {
    const preparation = await prepareDirectCompactionAttempt(params);
    if (!preparation.ok) {
        return preparation.result;
    }
    let runtime;
    try {
        runtime = await buildPreparedCompactionRuntime(preparation.value);
        return await executePreparedCompactionSession(runtime);
    }
    catch (err) {
        return preparation.value.fail(formatErrorMessage(err), err);
    }
    finally {
        await runtime?.dispose();
    }
}
