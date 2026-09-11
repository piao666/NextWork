import { randomUUID } from "node:crypto";
export function createSessionDiffBaselineCaptureClaim() {
    return { version: 1, captureId: randomUUID(), status: "pending" };
}
