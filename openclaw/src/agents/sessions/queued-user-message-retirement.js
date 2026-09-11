const queuedUserMessageRetirements = new WeakMap();
/** Binds one runtime message to the exact display entry created for it. */
export function registerQueuedUserMessageRetirement(message, retire) {
    queuedUserMessageRetirements.set(message, retire);
}
/** Consumes the display retirement owned by this exact runtime message. */
export function retireQueuedUserMessage(message) {
    const retire = queuedUserMessageRetirements.get(message);
    if (!retire) {
        return false;
    }
    queuedUserMessageRetirements.delete(message);
    return retire();
}
