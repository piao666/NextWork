import { runPreparedEmbeddedLoop } from "./run-loop.js";
/** Runs one fully prepared embedded-agent request. */
export function executePreparedEmbeddedRun(input) {
    return runPreparedEmbeddedLoop(input);
}
