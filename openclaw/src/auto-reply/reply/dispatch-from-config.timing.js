import { createSubsystemLogger } from "../../logging/subsystem.js";
import { createReplyTimingTracker } from "./reply-timing-tracker.js";
const replyHotPathTimingLog = createSubsystemLogger("auto-reply/reply-timing");
export function createReplyHotPathTimingTracker(options = {}) {
    const timing = createReplyTimingTracker({
        log: replyHotPathTimingLog,
        enabled: options.profilerEnabled === true,
        formatMessage: (params, summary, stages) => `reply hot path timings channel=${params.channel} messageId=${params.messageId ?? "unknown"} sessionKey=${params.sessionKey ?? "unknown"} outcome=${params.outcome} totalMs=${summary.totalMs} stages=${stages}${params.reason ? ` reason=${params.reason}` : ""}`,
        detailKeys: () => ["channel", "messageId", "sessionKey", "outcome", "reason"],
    });
    return {
        measure: timing.measure,
        logIfSlow(params) {
            timing.logIfSlow(params);
        },
    };
}
