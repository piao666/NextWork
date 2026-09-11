// Shares SQLite row mapping helpers between task registry persistence modules.
import { safeParseJson } from "@openclaw/normalization-core";
import { isRecord } from "../utils.js";
import { normalizeDeliveryContext } from "../utils/delivery-context.shared.js";
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Persisted JSON columns are typed by the receiving field.
export function parseSqliteJsonValue(raw) {
    if (!raw?.trim()) {
        return undefined;
    }
    return safeParseJson(raw);
}
export function parseDeliveryContextJson(raw) {
    const parsed = parseSqliteJsonValue(raw);
    if (!isRecord(parsed)) {
        return undefined;
    }
    return normalizeDeliveryContext({
        channel: typeof parsed.channel === "string" ? parsed.channel : undefined,
        to: typeof parsed.to === "string" ? parsed.to : undefined,
        accountId: typeof parsed.accountId === "string" ? parsed.accountId : undefined,
        threadId: typeof parsed.threadId === "string" || typeof parsed.threadId === "number"
            ? parsed.threadId
            : undefined,
    });
}
