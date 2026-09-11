// Exposes lifecycle-owned file lock managers with fs-safe defaults.
import "./fs-safe-defaults.js";
// Process-local file lock manager used by code that needs explicit lifecycle
// control instead of a one-shot withFileLock call.
export { acquireFileLockSync, createFileLockManager } from "@openclaw/fs-safe/file-lock";
/** Recover the full runtime Root type for core-only lockRoot use. */
export function asFsSafeFileLockRoot(root) {
    return root;
}
