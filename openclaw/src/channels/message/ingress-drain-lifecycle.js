/** Maps a drain lifecycle onto the reply-lane ownership surface. */
export function bindIngressLifecycleToReplyOptions(lifecycle) {
    return {
        turnAdoptionLifecycle: {
            admission: "exclusive",
            onAdopted: lifecycle.onAdopted,
            onDeferred: lifecycle.onDeferred,
            onDeferredHeartbeat: lifecycle.onDeferredHeartbeat,
            onAbandoned: lifecycle.onAbandoned,
            abortSignal: lifecycle.abortSignal,
        },
    };
}
// onAdoptionFinalizing stays drain-only (not reply-options); channels call it
// via the spooled-replay ALS lifecycle frame during settlement hold.
