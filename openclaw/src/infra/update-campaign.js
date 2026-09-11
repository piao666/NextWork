// Coordinates the process-local idle/countdown window before an automatic update.
import { randomUUID } from "node:crypto";
import { createGatewayActiveWorkSnapshot, } from "./gateway-active-work.js";
const CAMPAIGN_FORCE_DELAY_MS = 15 * 60000;
const CAMPAIGN_COUNTDOWN_MS = 60000;
const CAMPAIGN_HOLD_MS = 60 * 60000;
const CAMPAIGN_POLL_MS = 5000;
function sameTarget(a, b) {
    if (a.kind !== b.kind) {
        return false;
    }
    if (a.kind === "package" && b.kind === "package") {
        return a.version === b.version;
    }
    return (a.kind === "git" &&
        b.kind === "git" &&
        a.upstreamRef === b.upstreamRef &&
        a.upstreamSha === b.upstreamSha &&
        a.commitsBehind === b.commitsBehind);
}
/** Owns the single in-memory automatic-update campaign for this process. */
export class UpdateCampaignController {
    dependencies;
    campaign;
    target;
    announcement;
    timer;
    held = false;
    constructor(dependencies = {
        now: () => Date.now(),
        setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
        clearTimer: (timer) => clearTimeout(timer),
        createId: randomUUID,
    }) {
        this.dependencies = dependencies;
    }
    getState() {
        return this.campaign;
    }
    announce(announcement) {
        if (this.target && this.campaign && sameTarget(this.target, announcement.target)) {
            this.announcement = announcement;
            this.reconcile();
            return;
        }
        this.cancelTimer();
        this.held = false;
        this.target = announcement.target;
        this.announcement = announcement;
        const now = this.dependencies.now();
        this.campaign = {
            id: this.dependencies.createId(),
            state: "waiting-for-idle",
            announcedAtMs: now,
            forceAtMs: now + CAMPAIGN_FORCE_DELAY_MS,
            updatedAtMs: now,
        };
        announcement.onChange(this.campaign);
        this.reconcile();
    }
    clear() {
        const onChange = this.announcement?.onChange;
        const hadCampaign = this.campaign !== undefined;
        this.reset();
        if (hadCampaign) {
            onChange?.(undefined);
        }
    }
    adopt(expectedTarget) {
        const campaign = this.campaign;
        const target = this.target;
        if (!campaign || !target) {
            return { status: "absent" };
        }
        if (campaign.state === "applying") {
            return { status: "applying" };
        }
        if (expectedTarget &&
            (target.kind !== "git" ||
                target.upstreamRef !== expectedTarget.upstreamRef ||
                target.upstreamSha !== expectedTarget.upstreamSha)) {
            return { status: "mismatch" };
        }
        this.beginApplying(false, false);
        return { status: "adopted", campaignId: campaign.id, target: { ...target } };
    }
    hold(durationMs = CAMPAIGN_HOLD_MS) {
        const campaign = this.campaign;
        if (!campaign || campaign.state === "applying" || this.held) {
            return false;
        }
        this.cancelTimer();
        this.held = true;
        const now = this.dependencies.now();
        const holdUntilMs = now + durationMs;
        this.transition({
            id: campaign.id,
            state: "waiting-for-idle",
            announcedAtMs: campaign.announcedAtMs,
            holdUntilMs,
            forceAtMs: holdUntilMs + CAMPAIGN_FORCE_DELAY_MS,
            updatedAtMs: now,
        });
        this.scheduleNext();
        return true;
    }
    resetForTest() {
        this.reset();
    }
    reset() {
        this.cancelTimer();
        this.campaign = undefined;
        this.target = undefined;
        this.announcement = undefined;
        this.held = false;
    }
    reconcile() {
        const campaign = this.campaign;
        const announcement = this.announcement;
        if (!campaign || !announcement || campaign.state === "applying") {
            return;
        }
        this.cancelTimer();
        const now = this.dependencies.now();
        if (campaign.holdUntilMs !== undefined && now < campaign.holdUntilMs) {
            this.scheduleNext();
            return;
        }
        if (now >= campaign.forceAtMs) {
            this.beginApplying(true, true);
            return;
        }
        if (campaign.state === "waiting-for-idle") {
            let idle = false;
            try {
                idle = createGatewayActiveWorkSnapshot(announcement.inspect, {
                    ignoreTerminalSessions: true,
                }).idle;
            }
            catch {
                // Inspection failure must not erase the hard deadline or force an unsafe early apply.
            }
            if (!idle) {
                this.scheduleNext();
                return;
            }
            this.transition({
                id: campaign.id,
                state: "countdown",
                announcedAtMs: campaign.announcedAtMs,
                applyAtMs: now + CAMPAIGN_COUNTDOWN_MS,
                ...(campaign.holdUntilMs === undefined ? {} : { holdUntilMs: campaign.holdUntilMs }),
                forceAtMs: campaign.forceAtMs,
                updatedAtMs: now,
            });
            this.scheduleNext();
            return;
        }
        if (campaign.applyAtMs !== undefined && now >= campaign.applyAtMs) {
            this.beginApplying(false, true);
            return;
        }
        this.scheduleNext();
    }
    transition(next) {
        const current = this.campaign;
        const unchanged = current?.state === next.state &&
            current.applyAtMs === next.applyAtMs &&
            current.holdUntilMs === next.holdUntilMs &&
            current.forceAtMs === next.forceAtMs;
        if (unchanged) {
            return;
        }
        this.campaign = next;
        this.announcement?.onChange(next);
    }
    beginApplying(forced, runApply) {
        const campaign = this.campaign;
        const announcement = this.announcement;
        if (!campaign || !announcement) {
            return;
        }
        this.cancelTimer();
        const now = this.dependencies.now();
        this.transition({
            id: campaign.id,
            state: "applying",
            announcedAtMs: campaign.announcedAtMs,
            ...(campaign.holdUntilMs === undefined ? {} : { holdUntilMs: campaign.holdUntilMs }),
            forceAtMs: campaign.forceAtMs,
            updatedAtMs: now,
        });
        if (runApply) {
            // An apply can settle after clear/new announce; only its originating campaign may be cleared.
            void announcement.apply({ forced }).then((outcome) => {
                if (outcome === "failed" && this.campaign?.id === campaign.id) {
                    this.clear();
                }
            }, () => {
                if (this.campaign?.id === campaign.id) {
                    this.clear();
                }
            });
        }
    }
    scheduleNext() {
        const campaign = this.campaign;
        if (!campaign || campaign.state === "applying") {
            return;
        }
        const now = this.dependencies.now();
        const holdBoundaryMs = campaign.holdUntilMs !== undefined && campaign.holdUntilMs > now
            ? campaign.holdUntilMs
            : Number.POSITIVE_INFINITY;
        const nextBoundaryMs = Math.min(campaign.forceAtMs, campaign.applyAtMs ?? Number.POSITIVE_INFINITY, holdBoundaryMs);
        const delayMs = Math.max(0, Math.min(CAMPAIGN_POLL_MS, nextBoundaryMs - now));
        this.timer = this.dependencies.setTimer(() => this.reconcile(), delayMs);
        this.timer.unref?.();
    }
    cancelTimer() {
        if (this.timer === undefined) {
            return;
        }
        this.dependencies.clearTimer(this.timer);
        this.timer = undefined;
    }
}
export const gatewayUpdateCampaign = new UpdateCampaignController();
