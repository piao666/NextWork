// Product/package naming constants that bridge current OpenClaw manifests with
// legacy Clawdbot keys still seen in older configs and packages.
const PROJECT_NAME = "openclaw";
const LEGACY_PROJECT_NAMES = ["clawdbot"];
export const MANIFEST_KEY = PROJECT_NAME;
/** Manifest keys accepted only for legacy compatibility. */
export const LEGACY_MANIFEST_KEYS = LEGACY_PROJECT_NAMES;
