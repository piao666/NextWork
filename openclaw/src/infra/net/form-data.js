export function isFormDataLike(value) {
    return (typeof value === "object" &&
        value !== null &&
        typeof value.entries === "function" &&
        value[Symbol.toStringTag] === "FormData");
}
