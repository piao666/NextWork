const channelAgentToolMeta = new WeakMap();
/** Read channel metadata attached to a channel-owned agent tool. */
export function getChannelAgentToolMeta(tool) {
    return channelAgentToolMeta.get(tool);
}
/** Attach channel ownership metadata to a concrete agent tool. */
export function setChannelAgentToolMeta(tool, meta) {
    channelAgentToolMeta.set(tool, meta);
}
/** Copy channel metadata when wrapping or replacing a channel-owned tool. */
export function copyChannelAgentToolMeta(source, target) {
    const meta = channelAgentToolMeta.get(source);
    if (meta) {
        channelAgentToolMeta.set(target, meta);
    }
}
