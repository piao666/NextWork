import { isPromiseLike } from "@openclaw/normalization-core/promise-like";
/** Contains failures from untracked subscriber presentation and telemetry callbacks. */
export function runBestEffortCallback(params) {
    try {
        const result = params.callback();
        if (isPromiseLike(result)) {
            void Promise.resolve(result).catch((error) => {
                params.log.warn(`${params.label} callback failed: ${String(error)}`);
            });
        }
    }
    catch (error) {
        params.log.warn(`${params.label} callback failed: ${String(error)}`);
    }
}
