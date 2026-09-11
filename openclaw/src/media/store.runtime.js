// Media store runtime facade loads filesystem-safe store implementation.
import "../infra/fs-safe-defaults.js";
import { FsSafeError, readLocalFileSafely as readLocalFileSafelyImpl, } from "../infra/fs-safe.js";
/** fs-safe local file reader re-exported for media-store test/runtime injection. */
export const readLocalFileSafely = readLocalFileSafelyImpl;
/** Narrows fs-safe failures without exposing the full infra error class to store callers. */
export function isFsSafeError(error) {
    return error instanceof FsSafeError;
}
