import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { acquireFileLockSyncWithRetry } from "../../infra/file-lock-sync.js";
import { CONFIG_DIR_NAME } from "../config.js";
export const SETTINGS_SCOPES = ["global", "project"];
export class FileSettingsStorage {
    paths;
    constructor(cwd, agentDir) {
        this.paths = {
            global: join(agentDir, "settings.json"),
            project: join(cwd, CONFIG_DIR_NAME, "settings.json"),
        };
    }
    readSettingsScope(scope) {
        const path = this.paths[scope];
        if (!existsSync(path)) {
            return undefined;
        }
        const release = acquireFileLockSyncWithRetry(path);
        try {
            return readFileSync(path, "utf-8");
        }
        finally {
            release();
        }
    }
    withLock(scope, fn) {
        const path = this.paths[scope];
        const dir = dirname(path);
        if (!existsSync(dir)) {
            mkdirSync(dir, { recursive: true });
        }
        // Lock before reading, or concurrent first writers can merge from the same empty state.
        const release = acquireFileLockSyncWithRetry(path);
        try {
            const current = existsSync(path) ? readFileSync(path, "utf-8") : undefined;
            const next = fn(current);
            if (next !== undefined) {
                writeFileSync(path, next, "utf-8");
            }
        }
        finally {
            release();
        }
    }
}
export class InMemorySettingsStorage {
    values = {
        global: undefined,
        project: undefined,
    };
    withLock(scope, fn) {
        const next = fn(this.values[scope]);
        if (next !== undefined) {
            this.values[scope] = next;
        }
    }
}
