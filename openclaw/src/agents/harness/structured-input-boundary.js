import { truncateUtf16Safe } from "../../utils.js";
const MAX_SNAPSHOT_DEPTH = 8;
const MAX_SNAPSHOT_NODES = 256;
const MAX_SNAPSHOT_OBJECT_KEYS = 32;
const MAX_SNAPSHOT_ARRAY_ITEMS = 16;
const MAX_SNAPSHOT_TEXT = 65536;
const MAX_FIELD_NAME = 256;
/** Copies only bounded, enumerable own data properties without invoking accessors. */
export function snapshotStructuredInput(value) {
    let nodes = 0;
    const visit = (current, depth) => {
        nodes += 1;
        if (nodes > MAX_SNAPSHOT_NODES || depth > MAX_SNAPSHOT_DEPTH) {
            return undefined;
        }
        if (current === null || typeof current === "boolean") {
            return current;
        }
        if (typeof current === "number") {
            return Number.isFinite(current) ? current : undefined;
        }
        if (typeof current === "string") {
            return current.length <= MAX_SNAPSHOT_TEXT ? current : undefined;
        }
        if (typeof current !== "object") {
            return undefined;
        }
        if (Array.isArray(current)) {
            if (Object.getPrototypeOf(current) !== Array.prototype ||
                current.length > MAX_SNAPSHOT_ARRAY_ITEMS) {
                return undefined;
            }
            const descriptors = Object.getOwnPropertyDescriptors(current);
            const keys = Reflect.ownKeys(descriptors);
            if (keys.some((key) => typeof key !== "string" || (key !== "length" && !/^(?:0|[1-9]\d*)$/u.test(key)))) {
                return undefined;
            }
            const result = [];
            for (let index = 0; index < current.length; index += 1) {
                const descriptor = descriptors[String(index)];
                if (!descriptor?.enumerable || !("value" in descriptor)) {
                    return undefined;
                }
                const item = visit(descriptor.value, depth + 1);
                if (item === undefined) {
                    return undefined;
                }
                result.push(item);
            }
            return result;
        }
        const descriptors = Object.getOwnPropertyDescriptors(current);
        const keys = Reflect.ownKeys(descriptors);
        if (keys.length > MAX_SNAPSHOT_OBJECT_KEYS ||
            keys.some((key) => typeof key !== "string" || key.length > MAX_FIELD_NAME)) {
            return undefined;
        }
        const result = Object.create(null);
        for (const key of keys) {
            if (typeof key !== "string") {
                return undefined;
            }
            const descriptor = descriptors[key];
            if (!descriptor?.enumerable || !("value" in descriptor)) {
                return undefined;
            }
            if (descriptor.value === undefined) {
                continue;
            }
            const item = visit(descriptor.value, depth + 1);
            if (item === undefined) {
                return undefined;
            }
            Object.defineProperty(result, key, {
                configurable: true,
                enumerable: true,
                value: item,
                writable: true,
            });
        }
        return result;
    };
    return visit(value, 0);
}
export function isStructuredInputRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
export function structuredInputEntries(record, maximum) {
    const entries = Object.entries(record);
    return entries.length <= maximum ? entries : undefined;
}
export function structuredInputValue(record, key) {
    return Object.hasOwn(record, key) ? record[key] : undefined;
}
export function structuredInputString(record, key) {
    const value = structuredInputValue(record, key);
    return typeof value === "string" ? value : undefined;
}
export function structuredInputRecord(record, key) {
    const value = structuredInputValue(record, key);
    return isStructuredInputRecord(value) ? value : undefined;
}
export function structuredInputArray(record, key, maximum) {
    const value = structuredInputValue(record, key);
    return Array.isArray(value) && value.length <= maximum ? value : undefined;
}
export function structuredInputFiniteNumber(record, key) {
    const value = structuredInputValue(record, key);
    if (value === undefined || value === null) {
        return value;
    }
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}
export function structuredInputInteger(record, key, minimum) {
    const value = structuredInputFiniteNumber(record, key);
    if (value === undefined || value === null) {
        return value;
    }
    return Number.isInteger(value) && value >= minimum ? value : null;
}
export function readStructuredInputText(value, maximum) {
    return typeof value === "string" && value.length <= maximum && !hasUnsafeVisibleCharacters(value)
        ? value
        : undefined;
}
export function hasUnsafeVisibleCharacters(value) {
    for (const character of value) {
        const codePoint = character.codePointAt(0) ?? 0;
        if (codePoint <= 0x1f ||
            (codePoint >= 0x7f && codePoint <= 0x9f) ||
            (codePoint >= 0x200b && codePoint <= 0x200f) ||
            (codePoint >= 0x2028 && codePoint <= 0x202e) ||
            codePoint === 0x2060 ||
            (codePoint >= 0x2066 && codePoint <= 0x2069) ||
            codePoint === 0xfeff) {
            return true;
        }
    }
    return false;
}
export function boundStructuredInputText(value, maximum) {
    return value.length <= maximum ? value : `${truncateUtf16Safe(value, maximum - 1)}…`;
}
export function quoteStructuredInputValue(value) {
    return JSON.stringify(value ?? "unknown");
}
