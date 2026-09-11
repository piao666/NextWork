const fullContextToolPayloadRedaction = Symbol("full-context-tool-payload-redaction");
export const fullContextToolPayloadRedactionState = {
    mark(loggingConfig) {
        return {
            ...loggingConfig,
            [fullContextToolPayloadRedaction]: true,
        };
    },
    isMarked(loggingConfig) {
        return Boolean(loggingConfig?.[fullContextToolPayloadRedaction]);
    },
};
