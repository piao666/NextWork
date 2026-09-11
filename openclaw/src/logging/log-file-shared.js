export const LOG_PREFIX = "openclaw";
export const LOG_SUFFIX = ".log";
export function canUseNodeFs() {
    const getBuiltinModule = process.getBuiltinModule;
    if (typeof getBuiltinModule !== "function") {
        return false;
    }
    try {
        return getBuiltinModule("fs") !== undefined;
    }
    catch {
        return false;
    }
}
export function formatLocalDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}
