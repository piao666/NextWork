// Cron doctor migration for managed memory dreaming jobs created before isolated agent-turn shape.
import { normalizeOptionalLowercaseString, normalizeOptionalString, } from "../../../../packages/normalization-core/src/string-coerce.js";
import { MANAGED_MEMORY_DREAMING_CRON_NAME, MANAGED_MEMORY_DREAMING_CRON_TAG, MEMORY_DREAMING_SYSTEM_EVENT_TEXT, } from "../../../memory-host-sdk/dreaming.js";
function isManagedDreamingJob(raw) {
    const description = normalizeOptionalString(raw.description);
    if (description?.includes(MANAGED_MEMORY_DREAMING_CRON_TAG)) {
        return true;
    }
    const name = normalizeOptionalString(raw.name);
    if (name !== MANAGED_MEMORY_DREAMING_CRON_NAME) {
        return false;
    }
    const payload = raw.payload ?? undefined;
    const payloadKind = normalizeOptionalLowercaseString(payload?.kind);
    if (payloadKind === "systemevent") {
        return normalizeOptionalString(payload?.text) === MEMORY_DREAMING_SYSTEM_EVENT_TEXT;
    }
    if (payloadKind === "agentturn") {
        return normalizeOptionalString(payload?.message) === MEMORY_DREAMING_SYSTEM_EVENT_TEXT;
    }
    return false;
}
function isStaleDreamingJob(raw) {
    const sessionTarget = normalizeOptionalLowercaseString(raw.sessionTarget);
    if (sessionTarget !== "isolated") {
        return true;
    }
    const payload = raw.payload ?? undefined;
    const payloadKind = normalizeOptionalLowercaseString(payload?.kind);
    if (payloadKind !== "agentturn") {
        return true;
    }
    if (payload?.lightContext !== true) {
        return true;
    }
    const delivery = raw.delivery ?? undefined;
    const deliveryMode = normalizeOptionalLowercaseString(delivery?.mode);
    if (deliveryMode !== "none") {
        return true;
    }
    return false;
}
function rewriteDreamingJobShape(raw) {
    raw.sessionTarget = "isolated";
    raw.payload = {
        kind: "agentTurn",
        message: MEMORY_DREAMING_SYSTEM_EVENT_TEXT,
        lightContext: true,
    };
    raw.delivery = { mode: "none" };
}
/** Rewrite managed dreaming jobs to the isolated light-context agent-turn shape. */
export function migrateLegacyDreamingPayloadShape(jobs) {
    let rewrittenCount = 0;
    for (const raw of jobs) {
        if (!isManagedDreamingJob(raw)) {
            continue;
        }
        if (!isStaleDreamingJob(raw)) {
            continue;
        }
        rewriteDreamingJobShape(raw);
        rewrittenCount += 1;
    }
    return { changed: rewrittenCount > 0, rewrittenCount };
}
/** Count managed dreaming jobs that still need payload/session/delivery migration. */
export function countStaleDreamingJobs(jobs) {
    let count = 0;
    for (const raw of jobs) {
        if (isManagedDreamingJob(raw) && isStaleDreamingJob(raw)) {
            count += 1;
        }
    }
    return count;
}
