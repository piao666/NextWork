export function formatPluginCompatibilityNotice(notice) {
    return `${notice.pluginId} ${notice.message}`;
}
export function summarizePluginCompatibility(notices) {
    return {
        noticeCount: notices.length,
        pluginCount: new Set(notices.map((notice) => notice.pluginId)).size,
    };
}
