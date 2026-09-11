export function resolveSessionLane(key) {
    const cleaned = key.trim() || "main" /* CommandLane.Main */;
    return cleaned.startsWith("session:") ? cleaned : `session:${cleaned}`;
}
export function resolveGlobalLane(lane) {
    const cleaned = lane?.trim();
    // Cron jobs hold the cron lane slot; inner operations need a dedicated lane
    // to avoid deadlock without widening shared nested flows.
    if (cleaned === "cron" /* CommandLane.Cron */) {
        return "cron-nested" /* CommandLane.CronNested */;
    }
    return cleaned ? cleaned : "main" /* CommandLane.Main */;
}
export function resolveEmbeddedSessionLane(key) {
    return resolveSessionLane(key);
}
