/** JSON codec for cron delivery configuration and explicit destination clears. */
import { isRecord } from "@openclaw/normalization-core/record-coerce";
const FAILURE_DESTINATION_FIELDS = ["channel", "to", "accountId", "mode"];
/** Encodes explicitly undefined failure overrides as durable JSON null values. */
export function deliveryToJson(delivery) {
    const failureDestination = delivery.failureDestination;
    if (!failureDestination) {
        return { ...delivery };
    }
    return {
        ...delivery,
        failureDestination: Object.fromEntries(FAILURE_DESTINATION_FIELDS.filter((field) => Object.hasOwn(failureDestination, field)).map((field) => [field, failureDestination[field] ?? null])),
    };
}
/** Restores JSON null overrides as present-but-undefined runtime properties. */
export function deliveryFromJson(value) {
    if (!isRecord(value) ||
        (value.mode !== "none" && value.mode !== "announce" && value.mode !== "webhook")) {
        return undefined;
    }
    const failureDestination = value.failureDestination;
    if (!isRecord(failureDestination)) {
        return value;
    }
    return {
        ...value,
        failureDestination: Object.fromEntries(FAILURE_DESTINATION_FIELDS.filter((field) => Object.hasOwn(failureDestination, field)).map((field) => [field, failureDestination[field] ?? undefined])),
    };
}
