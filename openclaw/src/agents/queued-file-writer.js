/**
 * Per-path queued append writer for logs and transcripts.
 *
 * Serializes writes, bounds queue/file growth, and exposes diagnostics for stuck-write probes.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { appendRegularFile } from "../infra/fs-safe.js";
async function safeAppendFile(filePath, line, options) {
    await appendRegularFile({
        filePath,
        content: line,
        maxFileBytes: options.maxFileBytes,
        rejectSymlinkParents: true,
    });
}
function waitForImmediate() {
    return new Promise((resolve) => {
        setImmediate(resolve);
    });
}
/** Returns the cached writer for a path or creates a new ordered append queue. */
export function getQueuedFileWriter(writers, filePath, options = {}) {
    const existing = writers.get(filePath);
    if (existing) {
        return existing;
    }
    const dir = path.dirname(filePath);
    const ready = fs.mkdir(dir, { recursive: true, mode: 0o700 }).catch(() => undefined);
    let queue = Promise.resolve();
    let pendingWrites = 0;
    let queuedBytes = 0;
    let activeOperation = "idle";
    let activeWriteBytes;
    const writer = {
        filePath,
        write: (line) => {
            const lineBytes = Buffer.byteLength(line, "utf8");
            if (options.maxQueuedBytes !== undefined &&
                queuedBytes + lineBytes > options.maxQueuedBytes) {
                // Backpressure is lossy by design for diagnostics/log queues; callers can inspect "dropped".
                return "dropped";
            }
            pendingWrites += 1;
            queuedBytes += lineBytes;
            queue = queue
                .then(async () => {
                activeOperation = "mkdir";
                await ready;
            })
                .then(async () => {
                if (options.yieldBeforeWrite) {
                    activeOperation = "yield";
                    await waitForImmediate();
                }
            })
                .then(async () => {
                activeOperation = "file-append";
                activeWriteBytes = lineBytes;
                await safeAppendFile(filePath, line, options);
            })
                .catch(() => undefined)
                .finally(() => {
                pendingWrites = Math.max(0, pendingWrites - 1);
                queuedBytes = Math.max(0, queuedBytes - lineBytes);
                activeWriteBytes = undefined;
                // Preserve the current operation while more writes are chained behind this one.
                activeOperation = pendingWrites > 0 ? activeOperation : "idle";
            });
            return "queued";
        },
        flush: async () => {
            await queue;
        },
        describeQueue: () => ({
            pendingWrites,
            queuedBytes,
            activeOperation,
            activeWriteBytes,
            maxFileBytes: options.maxFileBytes,
            maxQueuedBytes: options.maxQueuedBytes,
            yieldBeforeWrite: options.yieldBeforeWrite === true,
        }),
    };
    writers.set(filePath, writer);
    return writer;
}
