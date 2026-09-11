import { rawDataToString as gatewayRawDataToString } from "@openclaw/gateway-client/websocket-data";
// Keep the declaration owner stable for the shipped webhook-ingress SDK export;
// WebSocket conversion itself is canonical in @openclaw/gateway-client.
export function rawDataToString(data, encoding = "utf8") {
    return gatewayRawDataToString(data, encoding);
}
export function rawDataByteLength(data) {
    return Array.isArray(data)
        ? data.reduce((total, chunk) => total + chunk.byteLength, 0)
        : data.byteLength;
}
