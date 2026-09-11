// Shared formatting contract for restart diagnostics that report active tasks.
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
export function formatActiveTaskRestartBlocker(task) {
    return [
        `taskId=${task.taskId}`,
        task.runId ? `runId=${task.runId}` : null,
        `status=${task.status}`,
        `runtime=${task.runtime}`,
        task.label ? `label=${task.label}` : null,
        task.title ? `title=${truncateUtf16Safe(task.title, 80)}` : null,
    ]
        .filter((value) => Boolean(value))
        .join(" ");
}
