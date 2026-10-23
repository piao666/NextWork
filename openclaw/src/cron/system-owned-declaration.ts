import { HEARTBEAT_TASK_DECLARATION_PREFIX } from "./heartbeat-task.js";
import { SKILL_COLLECTION_REVIEW_DECLARATION_PREFIX } from "./skill-collection-review-monitor.js";
import { SKILL_HISTORY_SCAN_DECLARATION_PREFIX } from "./skill-history-scan-monitor.js";

/** Declaration-key namespaces reserved for jobs the gateway converges itself. */
const SYSTEM_OWNED_DECLARATION_PREFIXES = [
  HEARTBEAT_TASK_DECLARATION_PREFIX,
  SKILL_COLLECTION_REVIEW_DECLARATION_PREFIX,
  SKILL_HISTORY_SCAN_DECLARATION_PREFIX,
];

export function systemOwnedDeclarationKeyNamespace(
  declarationKey: string | undefined,
): string | undefined {
  return SYSTEM_OWNED_DECLARATION_PREFIXES.find((prefix) => declarationKey?.startsWith(prefix));
}
