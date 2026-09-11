import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
export function isStringOption(value, options) {
    return (typeof value === "string" &&
        (Array.isArray(options)
            ? options.includes(value)
            : options.has(value)));
}
export function readTrimmedStringAlias(record, keys) {
    for (const key of keys) {
        const value = normalizeOptionalString(record[key]);
        if (value !== undefined) {
            return value;
        }
    }
    return undefined;
}
export function stripChannelPrefix(value, channelId) {
    if (!value) {
        return undefined;
    }
    const genericPrefixes = ["channel:", "chat:", "user:"];
    for (const prefix of genericPrefixes) {
        if (value.startsWith(prefix)) {
            return value.slice(prefix.length);
        }
    }
    const prefix = `${channelId}:`;
    return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}
