// Streams one-property legacy JSON object stores without buffering the whole file.
import { createHash } from "node:crypto";
const JSON_WHITESPACE = new Set([" ", "\t", "\r", "\n"]);
class JsonCharacterCursor {
    chunks;
    chunk = "";
    offset = 0;
    constructor(chunks) {
        this.chunks = chunks[Symbol.asyncIterator]();
    }
    async fill() {
        while (this.offset >= this.chunk.length) {
            const next = await this.chunks.next();
            if (next.done) {
                return false;
            }
            this.chunk = next.value;
            this.offset = 0;
        }
        return true;
    }
    async peek() {
        return (await this.fill()) ? (this.chunk[this.offset] ?? null) : null;
    }
    async take() {
        if (!(await this.fill())) {
            return null;
        }
        return this.chunk[this.offset++] ?? null;
    }
    async skipWhitespace() {
        while (true) {
            const next = await this.peek();
            if (next === null || !JSON_WHITESPACE.has(next)) {
                return;
            }
            await this.take();
        }
    }
}
function parseLegacyJson(raw) {
    try {
        return JSON.parse(raw);
    }
    catch {
        // V8 parse errors can quote source bytes. Legacy state may contain device
        // credentials, so Doctor warnings must expose only a content-free message.
        throw new Error("legacy JSON store contains invalid JSON");
    }
}
async function expectCharacter(cursor, expected) {
    await cursor.skipWhitespace();
    const actual = await cursor.take();
    if (actual !== expected) {
        throw new Error(`expected ${JSON.stringify(expected)} in legacy JSON store`);
    }
}
async function readJsonString(cursor) {
    await cursor.skipWhitespace();
    if ((await cursor.take()) !== '"') {
        throw new Error("expected string in legacy JSON store");
    }
    let raw = '"';
    let escaped = false;
    while (true) {
        const character = await cursor.take();
        if (character === null) {
            throw new Error("unterminated string in legacy JSON store");
        }
        raw += character;
        if (escaped) {
            escaped = false;
            continue;
        }
        if (character === "\\") {
            escaped = true;
            continue;
        }
        if (character === '"') {
            const parsed = parseLegacyJson(raw);
            if (typeof parsed !== "string") {
                throw new Error("invalid string in legacy JSON store");
            }
            return parsed;
        }
    }
}
async function readJsonObject(cursor) {
    await cursor.skipWhitespace();
    if ((await cursor.take()) !== "{") {
        throw new Error("legacy JSON entries must be objects");
    }
    let raw = "{";
    let depth = 1;
    let escaped = false;
    let inString = false;
    while (depth > 0) {
        const character = await cursor.take();
        if (character === null) {
            throw new Error("unterminated object in legacy JSON store");
        }
        raw += character;
        if (inString) {
            if (escaped) {
                escaped = false;
            }
            else if (character === "\\") {
                escaped = true;
            }
            else if (character === '"') {
                inString = false;
            }
            continue;
        }
        if (character === '"') {
            inString = true;
        }
        else if (character === "{") {
            depth += 1;
        }
        else if (character === "}") {
            depth -= 1;
        }
    }
    return parseLegacyJson(raw);
}
async function parseSinglePropertyObject(params) {
    const cursor = new JsonCharacterCursor(params.chunks);
    await expectCharacter(cursor, "{");
    const property = await readJsonString(cursor);
    if (property !== params.property) {
        throw new Error(`legacy JSON store must contain only ${params.property}`);
    }
    await expectCharacter(cursor, ":");
    await expectCharacter(cursor, "{");
    await cursor.skipWhitespace();
    if ((await cursor.peek()) !== "}") {
        while (true) {
            const key = await readJsonString(cursor);
            await expectCharacter(cursor, ":");
            params.onEntry(key, await readJsonObject(cursor));
            await cursor.skipWhitespace();
            const separator = await cursor.take();
            if (separator === "}") {
                break;
            }
            if (separator !== ",") {
                throw new Error("expected comma or object end in legacy JSON store");
            }
        }
    }
    else {
        await cursor.take();
    }
    await expectCharacter(cursor, "}");
    await cursor.skipWhitespace();
    if ((await cursor.take()) !== null) {
        throw new Error("legacy JSON store has trailing content");
    }
}
async function* decodeUtf8Chunks(params) {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const stream = params.handle.createReadStream({ autoClose: false, start: 0 });
    for await (const rawChunk of stream) {
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        params.hash.update(chunk);
        params.onBytes(chunk.byteLength);
        const text = decoder.decode(chunk, { stream: true });
        if (text) {
            yield text;
        }
    }
    const tail = decoder.decode();
    if (tail) {
        yield tail;
    }
}
function assertStableRead(before, after, bytesRead) {
    if (before.dev !== after.dev ||
        before.ino !== after.ino ||
        before.mtimeMs !== after.mtimeMs ||
        before.size !== after.size ||
        bytesRead !== after.size) {
        throw new Error("legacy JSON store changed while it was being read");
    }
}
/** Hash a safely opened file, optionally parsing its single object property entry by entry. */
export async function readLegacyJsonObjectStream(params) {
    const opened = await params.stateRoot.open(params.relativePath, {
        hardlinks: "reject",
        symlinks: "reject",
    });
    const hash = createHash("sha256");
    let size = 0;
    try {
        const before = opened.stat;
        if (params.property && params.onEntry) {
            const chunks = decodeUtf8Chunks({
                handle: opened.handle,
                hash,
                onBytes: (length) => {
                    size += length;
                },
            });
            await parseSinglePropertyObject({
                chunks,
                property: params.property,
                onEntry: params.onEntry,
            });
        }
        else {
            const stream = opened.handle.createReadStream({ autoClose: false, start: 0 });
            for await (const rawChunk of stream) {
                const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
                hash.update(chunk);
                size += chunk.byteLength;
            }
        }
        const after = await opened.handle.stat();
        assertStableRead(before, after, size);
        return {
            dev: after.dev,
            ino: after.ino,
            mtimeMs: after.mtimeMs,
            sha256: hash.digest("hex"),
            size,
        };
    }
    catch (error) {
        if (error instanceof TypeError && /encoded data was not valid/i.test(error.message)) {
            throw new Error("legacy JSON store is not valid UTF-8", { cause: error });
        }
        throw error;
    }
    finally {
        await opened[Symbol.asyncDispose]();
    }
}
