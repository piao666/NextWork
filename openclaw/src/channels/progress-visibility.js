/** Await progress without changing the legacy `void` acceptance contract. */
export async function settleProgressVisibilityCallbackResult(callbackResult) {
    const result = await callbackResult;
    return { result, visible: result !== false };
}
