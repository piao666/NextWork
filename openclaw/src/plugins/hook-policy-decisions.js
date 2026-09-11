export function resolvePromptInjectionAllowed(policy) {
    return policy?.allowPromptInjection !== false;
}
export function resolveConversationAccessAllowed(origin, policy) {
    return origin === "bundled"
        ? policy?.allowConversationAccess !== false
        : policy?.allowConversationAccess === true;
}
