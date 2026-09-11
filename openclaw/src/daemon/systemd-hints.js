/** Renders Linux systemd availability hints for gateway service commands. */
import { formatCliCommand } from "../cli/command-format.js";
import { resolveDaemonContainerContext } from "./container-context.js";
import { classifySystemdUnavailableDetail, } from "./systemd-unavailable.js";
/** Detects details that should get systemd availability repair hints. */
export function isSystemdUnavailableDetail(detail) {
    return classifySystemdUnavailableDetail(detail) !== null;
}
function renderSystemdHeadlessServerHints() {
    return [
        "On a headless server (SSH/no desktop session): run `sudo loginctl enable-linger $(whoami)` to persist your systemd user session across logins.",
        "Also ensure XDG_RUNTIME_DIR is set: `export XDG_RUNTIME_DIR=/run/user/$(id -u)`, then retry.",
    ];
}
export function renderSystemdUnavailableHints(options = {}) {
    if (options.wsl) {
        // WSL requires systemd opt-in at distro boot, not just a package install.
        return [
            "WSL2 needs systemd enabled: edit /etc/wsl.conf with [boot]\\nsystemd=true",
            "Then run: wsl --shutdown (from PowerShell) and reopen your distro.",
            "Verify: systemctl --user status",
        ];
    }
    return [
        "systemd user services are unavailable; install/enable systemd or run the gateway under your supervisor.",
        ...(resolveDaemonContainerContext(options.env) || options.kind !== "user_bus_unavailable"
            ? []
            : renderSystemdHeadlessServerHints()),
        `If you're in a container, run the gateway in the foreground instead of \`${formatCliCommand("openclaw gateway", options.env)}\`.`,
    ];
}
