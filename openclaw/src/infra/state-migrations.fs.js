// Filesystem primitives used by legacy state migration code.
import fs from "node:fs";
import { parseJsonWithJson5Fallback } from "../utils/parse-json-compat.js";
/** Reads directory entries or returns an empty list when the directory is missing/unreadable. */
export function safeReadDir(dir) {
    try {
        return fs.readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return [];
    }
}
/** Returns whether a path exists and resolves to a directory. */
export function existsDir(dir) {
    try {
        return fs.existsSync(dir) && fs.statSync(dir).isDirectory();
    }
    catch {
        return false;
    }
}
/** Creates a directory tree for migration targets. */
export function ensureMigrationDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}
/** Returns whether a path exists and resolves to a regular file. */
export function migrationFileExists(p) {
    try {
        return fs.existsSync(p) && fs.statSync(p).isFile();
    }
    catch {
        return false;
    }
}
/** Reads a session store from disk, accepting JSON first and JSON5 as legacy/operator input. */
export function readSessionStoreJson5(storePath) {
    try {
        const raw = fs.readFileSync(storePath, "utf-8");
        return parseSessionStoreJson5(raw);
    }
    catch {
        // ignore
    }
    return { store: {}, ok: false };
}
/** Parses session-store text, preferring strict JSON before JSON5 compatibility. */
export function parseSessionStoreJson5(raw) {
    try {
        const parsed = parseJsonWithJson5Fallback(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return { store: parsed, ok: true };
        }
    }
    catch {
        // ignore
    }
    return { store: {}, ok: false };
}
