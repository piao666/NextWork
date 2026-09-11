/**
 * Conversation binding record facade.
 *
 * Routes binding CRUD helpers through the shared session binding service.
 */
import { getSessionBindingService, } from "../infra/outbound/session-binding-service.js";
export async function createConversationBindingRecord(input) {
    return await getSessionBindingService().bind(input);
}
export function resolveConversationBindingRecord(conversation) {
    return getSessionBindingService().resolveByConversation(conversation);
}
export function touchConversationBindingRecord(bindingId, at) {
    const service = getSessionBindingService();
    if (typeof at === "number") {
        service.touch(bindingId, at);
        return;
    }
    service.touch(bindingId);
}
export async function unbindConversationBindingRecord(input) {
    return await getSessionBindingService().unbind(input);
}
