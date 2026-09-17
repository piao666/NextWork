import type { CommandReceipt } from '../../../shared/commandDispatcher/constants';

export interface CommandReceiptDeps {
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
  getCommandReportUrl: () => string;
}

const REPORT_RETRY_DELAYS_MS = [500, 2_000, 5_000];
const REPORT_TIMEOUT_MS = 10_000;

/**
 * Fire-and-forget receipt upload. The endpoint is unauthenticated by contract,
 * so retries are safe and duplicates are deduplicated server-side by
 * dispatchId. Failures are logged and dropped (3 attempts total, matching the
 * doc's FAQ Q2).
 */
export const reportCommandReceipt = async (
  receipt: CommandReceipt,
  deps: CommandReceiptDeps,
): Promise<boolean> => {
  for (let attempt = 0; attempt <= REPORT_RETRY_DELAYS_MS.length; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, REPORT_RETRY_DELAYS_MS[attempt - 1]));
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REPORT_TIMEOUT_MS);
    try {
      const response = await deps.fetchImpl(deps.getCommandReportUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(receipt),
        signal: controller.signal,
      });
      if (response.ok) return true;
      console.warn(`[CommandDispatcher] receipt report HTTP ${response.status} (attempt ${attempt + 1})`);
    } catch (error) {
      console.warn(`[CommandDispatcher] receipt report failed (attempt ${attempt + 1}):`, error);
    } finally {
      clearTimeout(timeout);
    }
  }
  return false;
};

export const truncateForReceipt = (value: string, maxLength: number): string =>
  value.length > maxLength ? value.slice(0, maxLength) : value;
