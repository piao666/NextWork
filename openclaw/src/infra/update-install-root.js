import fs from "node:fs";
import path from "node:path";
/** Resolve the canonical identity of an update checkout/install root. */
export function resolveUpdateInstallRoot(root) {
    try {
        return fs.realpathSync.native(root);
    }
    catch {
        return path.resolve(root);
    }
}
export function updateInstallRootsMatch(left, right) {
    return resolveUpdateInstallRoot(left) === resolveUpdateInstallRoot(right);
}
