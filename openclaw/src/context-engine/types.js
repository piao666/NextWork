/**
 * Resolve the post-compaction live transcript identity from a compact result.
 *
 * Prefers the typed `sessionTarget`. Reading the raw fields is the named
 * compat path for shipped third-party engines that predate `sessionTarget`;
 * it is removed together with the deprecated `sessionFile` result field.
 */
export function resolveCompactionSuccessorTranscript(result) {
    const target = result.result?.sessionTarget;
    return {
        sessionId: target?.sessionId ?? result.result?.sessionId,
        // Storage-neutral targets carry no raw locator; the deprecated raw field on
        // the result remains the only file-era locator shipped engines report.
        sessionFile: result.result?.sessionFile,
    };
}
