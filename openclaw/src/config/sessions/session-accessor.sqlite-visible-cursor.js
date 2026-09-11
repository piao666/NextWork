const VISIBLE_MESSAGE_CURSOR_VERSION = 1;
export const DEFAULT_VISIBLE_MESSAGE_MAX_MESSAGES = 1000;
export const DEFAULT_VISIBLE_MESSAGE_MAX_BYTES = 1000000;
export const MAX_VISIBLE_MESSAGE_MAX_MESSAGES = 10000;
export const MAX_VISIBLE_MESSAGE_MAX_BYTES = 64 * 1024 * 1024;
export function normalizeVisibleMessageLimit(value, fallback, maximum, name) {
    const resolved = value ?? fallback;
    if (!Number.isInteger(resolved) || resolved < 1 || resolved > maximum) {
        throw new RangeError(`${name} must be an integer between 1 and ${String(maximum)}`);
    }
    return resolved;
}
export function encodeVisibleMessageCursor(cursor) {
    return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}
export function createVisibleMessageCursor(params) {
    return {
        ...params,
        lastEventSeq: -1,
        lastMessagePosition: -1,
        version: VISIBLE_MESSAGE_CURSOR_VERSION,
    };
}
export function parseVisibleMessageCursor(value) {
    // Accept only exact encoder output so aliases and unknown fields cannot resume or be re-emitted.
    // The caller still revalidates this continuation hint against the current scope and projection.
    if (value.length > 4096) {
        return undefined;
    }
    try {
        const bytes = Buffer.from(value, "base64url");
        if (bytes.toString("base64url") !== value) {
            return undefined;
        }
        const parsed = JSON.parse(bytes.toString("utf8"));
        if (parsed.version !== VISIBLE_MESSAGE_CURSOR_VERSION ||
            typeof parsed.agentId !== "string" ||
            typeof parsed.sessionId !== "string" ||
            typeof parsed.generation !== "string" ||
            typeof parsed.lastEventSeq !== "number" ||
            !Number.isSafeInteger(parsed.lastEventSeq) ||
            parsed.lastEventSeq < -1 ||
            typeof parsed.lastMessagePosition !== "number" ||
            !Number.isSafeInteger(parsed.lastMessagePosition) ||
            parsed.lastMessagePosition < -1 ||
            (parsed.lastEventSeq === -1) !== (parsed.lastMessagePosition === -1)) {
            return undefined;
        }
        const cursor = {
            agentId: parsed.agentId,
            generation: parsed.generation,
            sessionId: parsed.sessionId,
            lastEventSeq: parsed.lastEventSeq,
            lastMessagePosition: parsed.lastMessagePosition,
            version: parsed.version,
        };
        return encodeVisibleMessageCursor(cursor) === value ? cursor : undefined;
    }
    catch {
        return undefined;
    }
}
