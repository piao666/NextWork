// Gateway Client WebSocket helpers normalize transport payloads without a core dependency.
import { Buffer } from "node:buffer";
export function rawDataToString(data, encoding = "utf8") {
    if (Array.isArray(data)) {
        return Buffer.concat(data).toString(encoding);
    }
    return data instanceof ArrayBuffer
        ? Buffer.from(data).toString(encoding)
        : data.toString(encoding);
}
