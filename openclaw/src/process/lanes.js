// Keep the exported diagnostics inventory closed so per-session lanes cannot
// turn a saturation snapshot into an unbounded payload.
export const STATIC_COMMAND_LANES = [
    "main" /* CommandLane.Main */,
    "system-agent" /* CommandLane.SystemAgent */,
    "cron" /* CommandLane.Cron */,
    "cron-nested" /* CommandLane.CronNested */,
    "hook-dispatch" /* CommandLane.HookDispatch */,
    "skill-workshop-review" /* CommandLane.SkillWorkshopReview */,
    "subagent" /* CommandLane.Subagent */,
    "nested" /* CommandLane.Nested */,
];
