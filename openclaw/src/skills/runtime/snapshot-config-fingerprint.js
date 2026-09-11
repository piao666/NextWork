import crypto from "node:crypto";
import { stableStringify } from "@openclaw/normalization-core";
import { redactConfigObject } from "../../config/redact-snapshot.js";
let configFingerprints = new WeakMap();
export function fingerprintSkillSnapshotConfig(config) {
    const cached = configFingerprints.get(config);
    if (cached) {
        return cached;
    }
    const fingerprint = crypto
        .createHash("sha256")
        .update(stableStringify(redactConfigObject(config)))
        .digest("hex");
    configFingerprints.set(config, fingerprint);
    return fingerprint;
}
export function resetSkillSnapshotConfigFingerprintCache() {
    configFingerprints = new WeakMap();
}
