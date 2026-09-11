import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyMergePatch } from "../../config/merge-patch.js";
import { writeJson } from "../../infra/json-files.js";
import { isRecord } from "../bundle-mcp-adapter.js";
export function injectBundleMcpBackendArgs(backend, inject) {
    return {
        ...backend,
        args: inject(backend.args),
        resumeArgs: inject(backend.resumeArgs ?? backend.args ?? []),
    };
}
export async function writeTemporaryBundleMcpJson(prefix, value, fileName = "settings.json", atomic = true) {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    const filePath = path.join(tempDir, fileName);
    if (atomic) {
        await writeJson(filePath, value, { trailingNewline: true });
    }
    else {
        await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf-8");
    }
    return {
        filePath,
        cleanup: () => fs.rm(tempDir, { recursive: true, force: true }),
    };
}
export function withOpenClawMcpCaptureHeader(config, captureKey, missingServerError) {
    const mcpServers = isRecord(config.mcpServers) ? config.mcpServers : {};
    const openclaw = isRecord(mcpServers.openclaw) ? mcpServers.openclaw : undefined;
    if (!openclaw && missingServerError) {
        throw new Error(missingServerError);
    }
    return applyMergePatch(config, {
        mcpServers: {
            openclaw: {
                headers: {
                    "x-openclaw-cli-capture-key": captureKey,
                },
            },
        },
    });
}
