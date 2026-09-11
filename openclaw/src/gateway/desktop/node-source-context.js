export const NODE_DESKTOP_SERVICE_CONTEXT = Symbol("openclaw.nodeDesktopService");
export function getNodeDesktopService(context) {
    return context[NODE_DESKTOP_SERVICE_CONTEXT];
}
