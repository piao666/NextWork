import { createHash } from "node:crypto";
import { stableStringify } from "@openclaw/normalization-core";
export function digestClawAgentConfig(agent) {
    return `sha256:${createHash("sha256").update(stableStringify(agent)).digest("hex")}`;
}
