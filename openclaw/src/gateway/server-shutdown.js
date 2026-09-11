import { formatErrorMessage } from "../infra/errors.js";
/** Run every shutdown step even when one owner fails, with the failed owner named. */
export async function runGatewayShutdownSteps(params) {
    for (const step of params.steps) {
        try {
            await step.run();
        }
        catch (error) {
            params.onError(`shutdown step failed (${step.name}): ${formatErrorMessage(error)}`);
        }
    }
}
