// Process-wide models.json coordination state. Dynamic imports can load this
// module multiple times, so Symbol.for keeps write locks and ready-cache shared.
import { KeyedAsyncQueue } from "../plugin-sdk/keyed-async-queue.js";
const MODELS_JSON_STATE_KEY = Symbol.for("openclaw.modelsJsonState");
export const MODELS_JSON_STATE = (() => {
    const globalState = globalThis;
    if (!globalState[MODELS_JSON_STATE_KEY]) {
        globalState[MODELS_JSON_STATE_KEY] = {
            writeQueue: new KeyedAsyncQueue(),
            readyCache: new Map(),
        };
    }
    return globalState[MODELS_JSON_STATE_KEY];
})();
