// Approval request delivery fans out external routes while preserving the
// approval record's visibility boundary for mobile and browser push targets.
import { GATEWAY_CLIENT_IDS } from "../../../packages/gateway-protocol/src/client-info.js";
import { isApprovalRecordVisibleToClient } from "./approval-shared.js";
function resolveFirstSuccessfulApprovalDelivery(deliveryTasks) {
    return new Promise((resolve) => {
        let remaining = deliveryTasks.length;
        for (const delivery of deliveryTasks) {
            void delivery.then((delivered) => {
                if (delivered) {
                    resolve(true);
                    return;
                }
                remaining -= 1;
                if (remaining === 0) {
                    resolve(false);
                }
            });
        }
    });
}
/** Runs external approval deliveries concurrently and reports whether any route accepted. */
export function runApprovalRequestDeliveries(params) {
    const isTargetVisible = (target) => isApprovalRecordVisibleToClient({
        record: params.record,
        client: {
            connect: {
                client: { id: GATEWAY_CLIENT_IDS.IOS_APP },
                device: { id: target.deviceId },
                scopes: [...target.scopes],
            },
        },
    });
    const deliveryTasks = [params.forward, params.iosPush].flatMap((delivery) => {
        if (!delivery) {
            return [];
        }
        const [run, errorLabel] = delivery;
        return [
            run(isTargetVisible).catch((err) => {
                params.context.logGateway?.error?.(`${errorLabel}: ${String(err)}`);
                return false;
            }),
        ];
    });
    try {
        const webPushDelivery = params.context.approvalWebPushDelivery?.handleRequested(params.record);
        if (webPushDelivery !== false && webPushDelivery !== undefined) {
            deliveryTasks.push(Promise.resolve(webPushDelivery).catch((err) => {
                params.context.logGateway?.error?.(`approval Web Push request failed: ${String(err)}`);
                return false;
            }));
        }
    }
    catch (err) {
        params.context.logGateway?.error?.(`approval Web Push request failed: ${String(err)}`);
    }
    if (deliveryTasks.length === 0) {
        return false;
    }
    // A delivered route must unblock approval while other started routes keep
    // their error handlers and can finish without delaying the requester.
    return resolveFirstSuccessfulApprovalDelivery(deliveryTasks);
}
