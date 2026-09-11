// Parses provider batch output lines into the custom-id embedding map.
const DEFAULT_BATCH_OUTPUT_RECORD_MAX_BYTES = 4 * 1024 * 1024;
const INITIAL_BATCH_OUTPUT_RECORD_BYTES = 64 * 1024;
/** Stream bounded JSONL records without buffering the provider output file. */
export async function readEmbeddingBatchJsonl(response, options) {
    const reader = response.body?.getReader();
    if (!reader) {
        return;
    }
    const maxRecordBytes = options.maxRecordBytes ?? DEFAULT_BATCH_OUTPUT_RECORD_MAX_BYTES;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let recordCount = 0;
    let recordBytes = 0;
    let recordBuffer;
    const appendRecordPart = (part) => {
        if (part.byteLength === 0) {
            return;
        }
        const nextRecordBytes = recordBytes + part.byteLength;
        if (nextRecordBytes > maxRecordBytes) {
            throw new Error(`${options.label}: JSONL record exceeds ${maxRecordBytes} bytes`);
        }
        if (!recordBuffer || recordBuffer.byteLength < nextRecordBytes) {
            const nextCapacity = Math.min(maxRecordBytes, Math.max(nextRecordBytes, recordBuffer
                ? recordBuffer.byteLength * 2
                : Math.min(INITIAL_BATCH_OUTPUT_RECORD_BYTES, maxRecordBytes)));
            const nextBuffer = new Uint8Array(nextCapacity);
            if (recordBuffer) {
                nextBuffer.set(recordBuffer.subarray(0, recordBytes));
            }
            recordBuffer = nextBuffer;
        }
        recordBuffer.set(part, recordBytes);
        recordBytes = nextRecordBytes;
    };
    const emitRecord = () => {
        // Count physical rows before trimming so blank rows cannot bypass the
        // provider's one-output-row-per-input budget.
        recordCount += 1;
        if (recordCount > options.maxRecords) {
            throw new Error(`${options.label}: JSONL output exceeds ${options.maxRecords} records`);
        }
        let text;
        try {
            text = decoder.decode(recordBuffer?.subarray(0, recordBytes)).trim();
        }
        catch {
            recordBytes = 0;
            throw new Error(`${options.label}: malformed JSONL record`);
        }
        recordBytes = 0;
        if (!text) {
            return true;
        }
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch {
            throw new Error(`${options.label}: malformed JSONL record`);
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error(`${options.label}: malformed JSONL record`);
        }
        return options.onRecord(parsed);
    };
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            // Frame raw bytes so split UTF-8 sequences cannot evade the byte cap.
            let offset = 0;
            for (let index = 0; index < value.byteLength; index += 1) {
                if (value[index] !== 0x0a) {
                    continue;
                }
                appendRecordPart(value.subarray(offset, index));
                if (!emitRecord()) {
                    // Release the reader without waiting for a retained capture tee.
                    void reader.cancel().catch(() => { });
                    return;
                }
                offset = index + 1;
            }
            appendRecordPart(value.subarray(offset));
        }
        if (recordBytes > 0) {
            emitRecord();
        }
    }
    catch (error) {
        void reader.cancel().catch(() => { });
        throw error;
    }
    finally {
        reader.releaseLock();
    }
}
/** Apply one output line, collecting errors and successful embeddings by custom id. */
export function applyEmbeddingBatchOutputLine(params) {
    const customId = params.line.custom_id;
    if (!customId) {
        return;
    }
    params.remaining.delete(customId);
    const errorMessage = params.line.error?.message;
    if (errorMessage) {
        params.errors.push(`${customId}: ${errorMessage}`);
        return;
    }
    const response = params.line.response;
    const statusCode = response?.status_code ?? 0;
    if (statusCode >= 400) {
        const messageFromObject = response?.body && typeof response.body === "object"
            ? response.body.error?.message
            : undefined;
        const messageFromString = typeof response?.body === "string" ? response.body : undefined;
        params.errors.push(`${customId}: ${messageFromObject || messageFromString || response?.message || "unknown error"}`);
        return;
    }
    const data = response?.body && typeof response.body === "object" ? (response.body.data ?? []) : [];
    const embedding = data[0]?.embedding ?? [];
    if (!Array.isArray(embedding) || embedding.length === 0 || !embedding.every(Number.isFinite)) {
        params.errors.push(`${customId}: ${embedding?.length ? "invalid" : "empty"} embedding`);
        return;
    }
    params.byCustomId.set(customId, embedding);
}
