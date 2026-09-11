/** Adds protocol-vintage metadata without changing the schema's validated value shape. */
export function withSince(train, schema) {
    Object.assign(schema, { "x-openclaw-since": train });
    return schema;
}
