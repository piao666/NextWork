import { stableStringify } from "@openclaw/normalization-core";
import { sha256Base64Url } from "../infra/crypto-digest.js";
export function resolveCronListSnapshotRevision(jobs) {
    // Cover the full sorted result, not only one page, so clients can reject
    // offset pages produced before and after any mutation.
    return `sha256:${sha256Base64Url(stableStringify(jobs))}`;
}
