const SYSTEM_AGENT_UI_CONTEXT_PAGE_PATTERN = /^[A-Za-z0-9/_-]{1,64}$/u;
export function sanitizeSystemAgentChatParams(params) {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
        return params;
    }
    const record = params;
    const context = record.context;
    if (context === undefined) {
        return params;
    }
    if (record.delegation !== undefined ||
        !context ||
        typeof context !== "object" ||
        Array.isArray(context)) {
        const { context: _droppedContext, ...rest } = record;
        return rest;
    }
    const contextRecord = context;
    const page = typeof contextRecord.page === "string" ? contextRecord.page.trim() : "";
    if (!SYSTEM_AGENT_UI_CONTEXT_PAGE_PATTERN.test(page)) {
        const { context: _droppedContext, ...rest } = record;
        return rest;
    }
    return { ...record, context: { page } };
}
