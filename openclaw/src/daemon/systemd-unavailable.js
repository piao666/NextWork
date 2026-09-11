/** Classifies systemd/systemctl unavailable errors into user-facing categories. */
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
// Normalizes platform command output before matching known systemd failure families.
function normalizeDetail(detail) {
    return normalizeLowercaseStringOrEmpty(detail);
}
export function isSystemctlMissingDetail(detail) {
    const normalized = normalizeDetail(detail);
    return (normalized.includes("not found") ||
        normalized.includes("no such file or directory") ||
        normalized.includes("spawn systemctl enoent") ||
        normalized.includes("spawn systemctl eacces") ||
        normalized.includes("systemctl not available"));
}
export function isSystemdUserBusUnavailableDetail(detail) {
    const normalized = normalizeDetail(detail);
    return (normalized.includes("failed to connect to bus") ||
        normalized.includes("failed to connect to user scope bus") ||
        normalized.includes("dbus_session_bus_address") ||
        normalized.includes("xdg_runtime_dir") ||
        normalized.includes("enomedium") ||
        normalized.includes("no medium found"));
}
export function classifySystemdUnavailableDetail(detail) {
    const normalized = normalizeDetail(detail);
    if (!normalized) {
        return null;
    }
    // Order matters: missing systemctl has different remediation from a live
    // systemd install whose user bus is unavailable.
    if (isSystemctlMissingDetail(normalized)) {
        return "missing_systemctl";
    }
    if (isSystemdUserBusUnavailableDetail(normalized)) {
        return "user_bus_unavailable";
    }
    if (normalized.includes("systemctl --user unavailable") ||
        normalized.includes("systemd user services are required") ||
        normalized.includes("not been booted with systemd") ||
        normalized.includes("not supported")) {
        return "generic_unavailable";
    }
    return null;
}
