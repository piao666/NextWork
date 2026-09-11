export const CORE_BOARD_DATA_BINDING_IDS = [
    "sessions.list",
    "usage.status",
    "usage.cost",
    "cron.list",
    "cron.status",
    "agents.list",
    "health",
];
const CORE_BOARD_ACTION_VERB_IDS = ["cron.trigger"];
/** Widget grants share one string namespace across reads and actions. */
export const CORE_BOARD_HOST_CAPABILITY_IDS = [
    ...CORE_BOARD_DATA_BINDING_IDS,
    ...CORE_BOARD_ACTION_VERB_IDS,
];
