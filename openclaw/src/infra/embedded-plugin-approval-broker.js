// Provides the process-local plugin approval path used by embedded TUI runs.
import { randomUUID } from "node:crypto";
import { notifyListeners } from "../shared/listeners.js";
import { resolveCanonicalPluginApprovalRequestAllowedDecisions } from "./plugin-approval-canonical-decisions.js";
let activeBroker = null;
export class EmbeddedPluginApprovalBroker {
    pending = new Map();
    listeners = new Set();
    subscribe(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    listPending() {
        return [...this.pending.values()].map((entry) => entry.record);
    }
    async request(params) {
        if (params.signal?.aborted) {
            throw params.signal.reason ?? new Error("approval request aborted");
        }
        const id = `plugin:${randomUUID()}`;
        const createdAtMs = Date.now();
        const record = {
            approvalKind: "plugin",
            id,
            request: params.request,
            createdAtMs,
            expiresAtMs: createdAtMs + params.timeoutMs,
        };
        let resolve;
        let reject;
        const decision = new Promise((resolvePromise, rejectPromise) => {
            resolve = resolvePromise;
            reject = rejectPromise;
        });
        const timer = setTimeout(() => {
            const entry = this.pending.get(id);
            if (!entry) {
                return;
            }
            this.pending.delete(id);
            entry.resolve(null);
            this.emit({ event: "plugin.approval.removed", payload: { id } });
        }, params.timeoutMs);
        timer.unref?.();
        this.pending.set(id, { record, timer, resolve, reject });
        const abort = () => {
            const entry = this.pending.get(id);
            if (!entry) {
                return;
            }
            clearTimeout(entry.timer);
            this.pending.delete(id);
            entry.reject(params.signal?.reason ?? new Error("approval request aborted"));
            this.emit({ event: "plugin.approval.removed", payload: { id } });
        };
        params.signal?.addEventListener("abort", abort, { once: true });
        this.emit({ event: "plugin.approval.requested", payload: record });
        try {
            return { id, decision: await decision };
        }
        finally {
            params.signal?.removeEventListener("abort", abort);
        }
    }
    resolve(id, decision) {
        const entry = this.pending.get(id);
        if (!entry ||
            !resolveCanonicalPluginApprovalRequestAllowedDecisions(entry.record.request).includes(decision)) {
            return false;
        }
        clearTimeout(entry.timer);
        this.pending.delete(id);
        entry.resolve(decision);
        this.emit({
            event: "plugin.approval.resolved",
            payload: {
                id,
                decision,
                resolvedBy: "tui:embedded",
                ts: Date.now(),
                request: entry.record.request,
            },
        });
        return true;
    }
    stop(reason = new Error("embedded plugin approval broker stopped")) {
        for (const [id, entry] of this.pending) {
            clearTimeout(entry.timer);
            entry.reject(reason);
            this.emit({ event: "plugin.approval.removed", payload: { id } });
        }
        this.pending.clear();
        this.listeners.clear();
    }
    emit(event) {
        notifyListeners(this.listeners, event);
    }
}
export function setEmbeddedPluginApprovalBroker(broker) {
    activeBroker = broker;
}
export function clearEmbeddedPluginApprovalBroker(broker) {
    if (activeBroker === broker) {
        activeBroker = null;
    }
}
export function getEmbeddedPluginApprovalBroker() {
    return activeBroker;
}
