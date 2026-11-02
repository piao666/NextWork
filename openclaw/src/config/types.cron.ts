// Defines cron scheduling configuration types.
import type { SecretInput } from "./types.secrets.js";
import type { SsrFPolicyConfig } from "./types.ssrf.js";

export type CronFailureAlertConfig = {
  enabled?: boolean;
  after?: number;
  cooldownMs?: number;
  includeSkipped?: boolean;
  mode?: "announce" | "webhook";
  accountId?: string;
  channel?: string;
  to?: string;
};

export type CronFailureDestinationConfig = {
  channel?: string;
  to?: string;
  accountId?: string;
  mode?: "announce" | "webhook";
};

export type CronConfig = {
  enabled?: boolean;
  /** Allow fresh channel-admitted user turns to schedule with their existing tool authority. */
  allowChannelScheduling?: boolean;
  /** Skip startup catch-up for recurring jobs that became due while the gateway was offline. */
  skipMissedJobs?: boolean;
  triggers?: {
    enabled?: boolean;
  };
  /** Bearer token for cron webhook POST delivery. */
  webhookToken?: SecretInput;
  /** SSRF policy for all outbound cron webhook deliveries. */
  webhookSsrfPolicy?: SsrFPolicyConfig;
  /**
   * How long to retain completed cron run sessions before automatic pruning.
   * Accepts a duration string (e.g. "24h", "7d", "1h30m") or `false` to disable pruning.
   * A zero duration (e.g. "0h") also disables pruning; negative durations are invalid.
   * Default: "24h".
   */
  sessionRetention?: string | false;
  failureAlert?: CronFailureAlertConfig;
  /**
   * [S4/P-02] Retention window (in days) for cron run history rows in the task
   * ledger before maintenance prunes them. Default 7 (matches upstream
   * DEFAULT_TASK_RETENTION_MS). Set higher (e.g. 90) for desktop users who
   * expect their run history to persist; set 0 to disable pruning entirely.
   */
  runRetentionDays?: number;
};
