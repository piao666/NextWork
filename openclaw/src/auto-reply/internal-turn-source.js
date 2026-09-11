import { isStringOption } from "../utils/string-readers.js";
function legacyInternalTurnSource(value) {
    switch (value) {
        case "heartbeat":
            return "heartbeat";
        case "cron-event":
            return "cron";
        case "exec-event":
            return "exec";
        default:
            return undefined;
    }
}
/** Fold shipped SDK source labels at ingress; runtime channels describe transport only. */
export function normalizeInternalTurnContext(ctx) {
    const source = isStringOption(ctx.InternalTurnSource, ["heartbeat", "cron", "exec"])
        ? ctx.InternalTurnSource
        : legacyInternalTurnSource(ctx.Provider);
    if (source) {
        ctx.InternalTurnSource = source;
    }
    else {
        delete ctx.InternalTurnSource;
    }
    for (const field of ["Provider", "Surface", "OriginatingChannel"]) {
        if (legacyInternalTurnSource(ctx[field])) {
            delete ctx[field];
        }
    }
}
