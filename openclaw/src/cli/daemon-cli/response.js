// JSON/text response helpers for Gateway service lifecycle commands.
import { Writable } from "node:stream";
import { isSystemdUnavailableDetail, renderSystemdUnavailableHints, } from "../../daemon/systemd-hints.js";
import { classifySystemdUnavailableDetail } from "../../daemon/systemd-unavailable.js";
import { isWSL } from "../../infra/wsl.js";
import { defaultRuntime } from "../../runtime.js";
function emitDaemonActionJson(payload) {
    defaultRuntime.writeJson(payload);
}
function classifyDaemonHintText(text) {
    if (/\b(gateway|node) install\b/u.test(text) || text.startsWith("Service not installed. Run:")) {
        return "install";
    }
    if (text.startsWith("Restart the container or the service that manages it for ")) {
        return "container-restart";
    }
    if (text.startsWith("systemd user services are unavailable;")) {
        return "systemd-unavailable";
    }
    if (text.startsWith("On a headless server (SSH/no desktop session):") ||
        text.startsWith("Also ensure XDG_RUNTIME_DIR is set:")) {
        return "systemd-headless";
    }
    if (text.startsWith("If you're in a container, run the gateway in the foreground instead of")) {
        return "container-foreground";
    }
    if (text.startsWith("WSL2 needs systemd enabled:") ||
        text.startsWith("Then run: wsl --shutdown") ||
        text.startsWith("Verify: systemctl --user status")) {
        return "wsl-systemd";
    }
    return "generic";
}
/** Classify plain-text hints for JSON daemon responses. */
function buildDaemonHintItems(hints) {
    if (!hints?.length) {
        return undefined;
    }
    return hints.map((text) => ({ kind: classifyDaemonHintText(text), text }));
}
/** Build the service metadata snapshot embedded in JSON action responses. */
export function buildDaemonServiceSnapshot(service, loaded) {
    return {
        label: service.label,
        loaded,
        loadedText: service.loadedText,
        notLoadedText: service.notLoadedText,
    };
}
/** Emit a lifecycle result and mirror its message to text output. */
function emitDaemonActionMessage(params) {
    params.emit(params.payload);
    if (!params.json && params.payload.message) {
        defaultRuntime.log(params.payload.message);
    }
}
/** Emit the no-op success returned when a service is already running. */
export function emitDaemonAlreadyRunning(params) {
    const message = params.pid === undefined
        ? `${params.serviceNoun} service already running.`
        : `${params.serviceNoun} service already running (pid ${params.pid}).`;
    emitDaemonActionMessage({
        json: params.json,
        emit: params.emit,
        payload: {
            ok: true,
            result: "already-running",
            message,
            service: buildDaemonServiceSnapshot(params.service, true),
            warnings: params.warnings.length ? params.warnings : undefined,
        },
    });
}
/** Emit a service-manager restart that has been accepted but not completed. */
export function emitDaemonScheduledRestart(params) {
    emitDaemonActionMessage({
        json: params.json,
        emit: params.emit,
        payload: {
            ok: true,
            result: params.result,
            message: params.message,
            service: buildDaemonServiceSnapshot(params.service, params.loaded),
            warnings: params.warnings.length ? params.warnings : undefined,
        },
    });
    return true;
}
/** Writable sink used when JSON output should suppress service command stdout. */
export function createNullWriter() {
    return new Writable({
        write(_chunk, _encoding, callback) {
            callback();
        },
    });
}
/** Create stdout/warning/emit/fail helpers for one daemon lifecycle action. */
export function createDaemonActionContext(params) {
    const warnings = [];
    const stdout = params.json ? createNullWriter() : process.stdout;
    const emit = (payload) => {
        if (!params.json) {
            return;
        }
        emitDaemonActionJson({
            action: params.action,
            ...payload,
            hintItems: payload.hintItems ?? buildDaemonHintItems(payload.hints),
            warnings: payload.warnings ?? (warnings.length ? warnings : undefined),
        });
    };
    const fail = (message, hints) => {
        if (params.json) {
            emit({
                ok: false,
                error: message,
                hints,
            });
        }
        else {
            defaultRuntime.error(message);
            if (hints?.length) {
                for (const hint of hints) {
                    defaultRuntime.log(`Tip: ${hint}`);
                }
            }
        }
        defaultRuntime.exit(1);
    };
    return { stdout, warnings, emit, fail };
}
async function buildInstallFailureHints(error) {
    const detail = String(error);
    if (process.platform !== "linux" || !isSystemdUnavailableDetail(detail)) {
        return undefined;
    }
    return renderSystemdUnavailableHints({
        wsl: await isWSL(),
        kind: classifySystemdUnavailableDetail(detail),
    });
}
/** Install a service, convert platform install failures to hints, and emit the final response. */
export async function installDaemonServiceAndEmit(params) {
    try {
        await params.install();
    }
    catch (err) {
        params.fail(`${params.serviceNoun} install failed: ${String(err)}`, await buildInstallFailureHints(err));
        return;
    }
    let installed;
    try {
        installed = await params.service.isLoaded({ env: process.env });
    }
    catch (err) {
        params.fail(`${params.serviceNoun} install verification failed: ${String(err)}`, await buildInstallFailureHints(err));
        return;
    }
    if (!installed) {
        params.fail(`${params.serviceNoun} install verification failed: service is not ${params.service.loadedText}.`);
        return;
    }
    // Post-success diagnostics run only on the verified-success path, so a
    // failed install or verification never carries their warnings.
    if (params.onVerified) {
        try {
            await params.onVerified();
        }
        catch (err) {
            params.fail(`${params.serviceNoun} post-install check failed: ${String(err)}`);
            return;
        }
    }
    params.emit({
        ok: true,
        result: "installed",
        service: buildDaemonServiceSnapshot(params.service, installed),
        warnings: params.warnings.length ? params.warnings : undefined,
    });
}
