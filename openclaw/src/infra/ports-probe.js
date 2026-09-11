// Probes local ports and reports listener availability.
import net from "node:net";
import { isErrno, toErrorObject } from "./errors.js";
const PORT_PROBE_HOSTS = ["127.0.0.1", "0.0.0.0", "::1", "::"];
export const LOOPBACK_PORT_PROBE_HOSTS = ["127.0.0.1"];
export async function tryListenOnPort(params) {
    if (params.signal?.aborted) {
        throw params.signal.reason;
    }
    const listenOptions = { port: params.port };
    if (params.host) {
        listenOptions.host = params.host;
    }
    if (typeof params.exclusive === "boolean") {
        listenOptions.exclusive = params.exclusive;
    }
    if (params.signal) {
        listenOptions.signal = params.signal;
    }
    return await new Promise((resolve, reject) => {
        const clearAbort = () => params.signal?.removeEventListener("abort", onAbort);
        const onAbort = () => {
            clearAbort();
            reject(toErrorObject(params.signal?.reason, "Port probe aborted"));
        };
        params.signal?.addEventListener("abort", onAbort, { once: true });
        const tester = net
            .createServer()
            .once("error", (error) => {
            clearAbort();
            reject(error);
        })
            .once("listening", () => {
            const address = tester.address();
            if (!address || typeof address === "string") {
                tester.close(() => {
                    clearAbort();
                    reject(new Error("expected TCP listener address"));
                });
                return;
            }
            // Binding succeeded; close immediately so the real server can claim the same port.
            tester.close(() => {
                clearAbort();
                resolve(params.port === 0 ? address.port : undefined);
            });
        })
            .listen(listenOptions);
    });
}
async function probePortOnHost(port, host) {
    try {
        await tryListenOnPort({ port, host, exclusive: true });
        return "free";
    }
    catch (err) {
        if (isErrno(err) && err.code === "EADDRINUSE") {
            return "busy";
        }
        if (isErrno(err) && (err.code === "EADDRNOTAVAIL" || err.code === "EAFNOSUPPORT")) {
            return "skip";
        }
        return "unknown";
    }
}
/** Checks selected local addresses without resolving listener diagnostics. */
export async function probePortUsage(port, probeHosts = PORT_PROBE_HOSTS) {
    let sawUnknown = false;
    for (const host of probeHosts) {
        const result = await probePortOnHost(port, host);
        if (result === "busy") {
            return "busy";
        }
        if (result === "unknown") {
            sawUnknown = true;
        }
    }
    return sawUnknown ? "unknown" : "free";
}
