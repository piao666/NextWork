/** Convert bridge and transcript values into detached JSON-compatible data. */
export function toToolSearchJsonSafe(value) {
    if (value === undefined) {
        return null;
    }
    try {
        const serialized = JSON.stringify(value);
        return serialized === undefined ? null : JSON.parse(serialized);
    }
    catch {
        if (value instanceof Error) {
            return value.message;
        }
        if (value === null) {
            return null;
        }
        switch (typeof value) {
            case "string":
                return value;
            case "number":
            case "boolean":
            case "bigint":
            case "symbol":
            case "function":
                return String(value);
            default:
                return Object.prototype.toString.call(value);
        }
    }
}
