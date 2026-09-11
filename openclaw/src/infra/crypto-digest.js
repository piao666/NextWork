import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
export function sha256Hex(input) {
    return createHash("sha256").update(input).digest("hex");
}
export function sha256Base64(input) {
    return createHash("sha256").update(input).digest("base64");
}
export function sha256Base64Url(input) {
    return createHash("sha256").update(input).digest("base64url");
}
export function sha256Base64UrlPrefix(input, length) {
    return sha256Base64Url(input).slice(0, length);
}
export function sha256HexPrefixCore(input, length) {
    return sha256Hex(input).slice(0, length);
}
export async function sha256File(filePath) {
    const digest = createHash("sha256");
    try {
        for await (const chunk of createReadStream(filePath)) {
            digest.update(chunk);
        }
    }
    catch (err) {
        throw new Error(`Failed to hash file ${filePath}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    return digest.digest("hex");
}
