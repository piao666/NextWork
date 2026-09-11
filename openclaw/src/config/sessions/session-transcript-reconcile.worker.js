/** Worker entrypoint for transcript parsing and active-branch resolution only. */
import { parentPort, workerData } from "node:worker_threads";
import { closeOpenClawAgentDatabaseByPath, openOpenClawAgentDatabase, } from "../../state/openclaw-agent-db.js";
import { listSessionsNeedingTranscriptIndexReconcile } from "./session-transcript-index.js";
import { prepareSessionTranscriptProjection, } from "./session-transcript-projection-rebuild.js";
const ACTIVE_ROWS_PER_CHUNK = 512;
const FTS_ROWS_PER_CHUNK = 128;
const FTS_TEXT_BYTES_PER_CHUNK = 256 * 1024;
function parseWorkerInput(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return undefined;
    }
    const input = value;
    if (typeof input.agentId !== "string" || typeof input.path !== "string") {
        return undefined;
    }
    if (input.preferredSessionId !== undefined && typeof input.preferredSessionId !== "string") {
        return undefined;
    }
    return {
        agentId: input.agentId,
        path: input.path,
        ...(typeof input.preferredSessionId === "string"
            ? { preferredSessionId: input.preferredSessionId }
            : {}),
    };
}
function orderSessionIds(sessionIds, preferredSessionId) {
    if (!preferredSessionId || !sessionIds.includes(preferredSessionId)) {
        return sessionIds;
    }
    return [
        preferredSessionId,
        ...sessionIds.filter((sessionId) => sessionId !== preferredSessionId),
    ];
}
const input = parseWorkerInput(workerData);
if (!parentPort || !input) {
    throw new Error("session transcript reconcile worker requires valid worker data");
}
const port = parentPort;
const reconcileInput = input;
function waitForContinue() {
    return new Promise((resolve, reject) => {
        port.once("message", (message) => {
            if (message?.type !== "continue" || typeof message.accepted !== "boolean") {
                reject(new Error("session transcript reconcile worker received an invalid command"));
                return;
            }
            resolve(message.accepted);
        });
    });
}
async function postAndWait(message, transferList = []) {
    port.postMessage(message, transferList);
    return await waitForContinue();
}
function encodeFtsChunk(rows) {
    const encoder = new TextEncoder();
    const encoded = rows.map((row) => ({ bytes: encoder.encode(row.text), row }));
    const textBytes = new Uint8Array(encoded.reduce((total, entry) => total + entry.bytes.length, 0));
    let textByteOffset = 0;
    const metadata = encoded.map(({ bytes, row }) => {
        textBytes.set(bytes, textByteOffset);
        const result = {
            messageId: row.messageId,
            role: row.role,
            textByteLength: bytes.length,
            textByteOffset,
            timestamp: row.timestamp,
        };
        textByteOffset += bytes.length;
        return result;
    });
    return { rows: metadata, textBytes };
}
function takeFtsChunkEnd(rows, start) {
    let bytes = 0;
    let end = start;
    while (end < rows.length && end - start < FTS_ROWS_PER_CHUNK) {
        const rowBytes = Buffer.byteLength(rows[end]?.text ?? "", "utf8");
        if (end > start && bytes + rowBytes > FTS_TEXT_BYTES_PER_CHUNK) {
            break;
        }
        bytes += rowBytes;
        end += 1;
    }
    return end;
}
async function streamPreparedProjection(plan) {
    const { activeRows, ftsRows, ...metadata } = plan;
    if (!(await postAndWait({ type: "plan-start", plan: metadata }))) {
        return;
    }
    for (let offset = 0; offset < activeRows.length; offset += ACTIVE_ROWS_PER_CHUNK) {
        if (!(await postAndWait({
            type: "active-chunk",
            rows: activeRows.slice(offset, offset + ACTIVE_ROWS_PER_CHUNK),
            sessionId: plan.sessionId,
        }))) {
            return;
        }
    }
    for (let offset = 0; offset < ftsRows.length;) {
        const end = takeFtsChunkEnd(ftsRows, offset);
        const chunk = encodeFtsChunk(ftsRows.slice(offset, end));
        const accepted = await postAndWait({ type: "fts-chunk", chunk, sessionId: plan.sessionId }, [
            chunk.textBytes.buffer,
        ]);
        if (!accepted) {
            return;
        }
        offset = end;
    }
    await postAndWait({ type: "plan-finish", sessionId: plan.sessionId });
}
async function run() {
    let terminalMessage;
    try {
        const database = openOpenClawAgentDatabase({
            agentId: reconcileInput.agentId,
            path: reconcileInput.path,
        });
        const sessionIds = orderSessionIds(listSessionsNeedingTranscriptIndexReconcile(database.db), reconcileInput.preferredSessionId);
        for (const sessionId of sessionIds) {
            const plan = prepareSessionTranscriptProjection(database.db, sessionId);
            if (plan) {
                await streamPreparedProjection(plan);
            }
        }
        terminalMessage = { type: "done" };
    }
    catch (error) {
        terminalMessage = {
            type: "failed",
            error: error instanceof Error ? error.message : String(error),
        };
    }
    try {
        // The parent terminates this worker as soon as it receives a terminal
        // message, so release the durable database lease before reporting one.
        closeOpenClawAgentDatabaseByPath(reconcileInput.path);
        port.postMessage(terminalMessage);
    }
    finally {
        port.close();
    }
}
void run();
