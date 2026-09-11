import { isGatewayRestartDrainError, runWithGatewayIndependentRootWorkAdmission, } from "../process/gateway-work-admission.js";
/** Schedules one low-priority task, retrying until the gateway has no active request roots. */
export function scheduleGatewayIdleTask(params) {
    let stopped = false;
    let timer = null;
    const schedule = (delayMs) => {
        if (stopped || params.isClosing()) {
            return;
        }
        timer = setTimeout(() => {
            timer = null;
            if (stopped || params.isClosing()) {
                return;
            }
            if (params.isBusy()) {
                schedule(params.retryDelayMs);
                return;
            }
            void runWithGatewayIndependentRootWorkAdmission(async () => {
                if (stopped || params.isClosing()) {
                    return;
                }
                // Recheck inside admission so work that arrived while this task was
                // joining the root set gets priority over non-urgent maintenance.
                if (params.isBusy()) {
                    schedule(params.retryDelayMs);
                    return;
                }
                await params.run();
            }).catch((error) => {
                if (!isGatewayRestartDrainError(error)) {
                    params.log.warn(`${params.errorMessage}: ${String(error)}`);
                }
            });
        }, delayMs);
        timer.unref?.();
    };
    schedule(params.delayMs);
    return {
        stop: () => {
            stopped = true;
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
        },
    };
}
