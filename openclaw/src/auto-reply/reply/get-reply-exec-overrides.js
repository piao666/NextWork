/** Resolves effective exec defaults for a reply run. */
export function resolveReplyExecOverrides(params) {
    const host = params.directives.execHost ??
        params.sessionEntry?.execHost ??
        params.agentExecDefaults?.host;
    const security = params.directives.execSecurity ?? params.agentExecDefaults?.security;
    const ask = params.directives.execAsk ?? params.agentExecDefaults?.ask;
    const node = params.directives.execNode ?? params.sessionEntry?.execNode ?? params.agentExecDefaults?.node;
    const nodeCwd = node && node === params.sessionEntry?.execNode ? params.sessionEntry.execCwd : undefined;
    if (!host && !security && !ask && !node && !nodeCwd) {
        return undefined;
    }
    return { host, security, ask, node, ...(nodeCwd ? { nodeCwd } : {}) };
}
