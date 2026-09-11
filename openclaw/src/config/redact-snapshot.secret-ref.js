/** Narrows plain objects that carry the minimum SecretRef fields used by redaction. */
export function isSecretRefShape(value) {
    return typeof value.source === "string" && typeof value.id === "string";
}
/** Redacts a SecretRef id while preserving non-secret structural fields for restore matching. */
export function redactSecretRefId(params) {
    const { value, values, redactedSentinel, isEnvVarPlaceholder } = params;
    const redacted = { ...value };
    if (!isEnvVarPlaceholder(value.id)) {
        // `${ENV_VAR}` placeholders are already indirect references; collect and redact only concrete
        // ids so raw replacement cannot erase harmless template syntax.
        values.push(value.id);
        redacted.id = redactedSentinel;
    }
    return redacted;
}
