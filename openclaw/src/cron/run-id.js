/** Builds the stable diagnostic/session execution id for a single cron run. */
export function createCronExecutionId(jobId, startedAt) {
    return `cron:${jobId}:${startedAt}`;
}
