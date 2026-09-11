import { waitForHttpRequestRejection } from "../../infra/http-request-lifecycle.js";
import { tryBeginGatewayRootWorkAdmission } from "../../process/gateway-work-admission.js";
async function runWithGatewayBoundaryWorkAdmission(reject, run) {
    const admission = tryBeginGatewayRootWorkAdmission();
    if (!admission) {
        reject();
        return true;
    }
    try {
        return await admission.run(async () => await run());
    }
    finally {
        admission.release();
    }
}
/** Runs one HTTP user-work route under the same root fence as Gateway RPCs. */
export async function runWithGatewayHttpWorkAdmission(res, run) {
    return await runWithGatewayBoundaryWorkAdmission(() => {
        res.statusCode = 503;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Retry-After", "1");
        res.end(JSON.stringify({
            error: {
                message: "Gateway is temporarily unavailable while suspending or restarting",
                type: "service_unavailable",
                code: "gateway_unavailable",
            },
        }));
    }, async () => {
        try {
            return await run();
        }
        finally {
            await waitForHttpRequestRejection(res.req);
        }
    });
}
export function writeGatewayUpgradeServiceUnavailable(socket, body) {
    socket.write("HTTP/1.1 503 Service Unavailable\r\n" +
        "Connection: close\r\n" +
        "Content-Type: text/plain; charset=utf-8\r\n" +
        `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n` +
        "\r\n" +
        body);
}
/** Holds upgrade admission until one plugin handler owns or declines the socket. */
export async function runWithGatewayUpgradeWorkAdmission(socket, run) {
    return await runWithGatewayBoundaryWorkAdmission(() => {
        writeGatewayUpgradeServiceUnavailable(socket, "Gateway websocket admission closed");
        socket.destroy();
    }, run);
}
