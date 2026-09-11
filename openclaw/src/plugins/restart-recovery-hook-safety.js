import { hasGlobalHooks } from "./hook-runner-global.js";
const RESTART_RECOVERY_UNSAFE_CHAT_ADMISSION_HOOKS = [
    "before_dispatch",
    "before_agent_run",
    "before_message_write",
    "reply_dispatch",
];
/** Initial chat admission defers before_agent_reply until after its durable checkpoint. */
export function findRestartRecoveryUnsafeChatAdmissionHook(dispatchKind) {
    return RESTART_RECOVERY_UNSAFE_CHAT_ADMISSION_HOOKS.find((hookName) => hookName === "reply_dispatch"
        ? hasGlobalHooks(hookName, { dispatchKind })
        : hasGlobalHooks(hookName));
}
