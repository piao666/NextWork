// Loads and saves JSON files with symlink backup handling.
import "./fs-safe-defaults.js";
import fs from "node:fs";
import path from "node:path";
import { tryReadJsonSync, writeJsonSync } from "@openclaw/fs-safe/json";
function resolveJsonSymlinkTarget(pathname) {
    let stat;
    try {
        stat = fs.lstatSync(pathname);
    }
    catch (error) {
        if (error.code === "ENOENT") {
            return undefined;
        }
        throw error;
    }
    if (!stat.isSymbolicLink()) {
        return undefined;
    }
    return path.resolve(path.dirname(pathname), fs.readlinkSync(pathname));
}
function resolveJsonSaveTarget(pathname) {
    const target = resolveJsonSymlinkTarget(pathname);
    if (!target) {
        return pathname;
    }
    fs.statSync(path.dirname(target));
    return target;
}
export function writeJsonTarget(pathname, data) {
    writeJsonSync(resolveJsonSaveTarget(pathname), data);
}
// oxlint-disable-next-line typescript-eslint/no-unnecessary-type-parameters -- legacy typed JSON loader alias.
export function loadJsonFileThroughSymlink(pathname) {
    const direct = tryReadJsonSync(pathname);
    if (direct !== null) {
        return direct;
    }
    const target = resolveJsonSymlinkTarget(pathname);
    return target ? (tryReadJsonSync(target) ?? undefined) : undefined;
}
