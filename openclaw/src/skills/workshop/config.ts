// Workshop config helpers resolve skill workshop settings from OpenClaw config.
import { asNullableRecord } from "@openclaw/normalization-core/record-coerce";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import type { SkillsWorkshopAutonomousMode } from "../../config/types.skills.js";

/** Runtime configuration for the skill workshop proposal flow. */
type SkillWorkshopConfig = {
  autonomous: {
    mode: SkillsWorkshopAutonomousMode;
    historyScanIntervalDays: number;
  };
  allowSymlinkTargetWrites: boolean;
  /** 1120：客户端下发的 C 端隐藏技能 key（有道系等）——自进化链路跳过它们。 */
  hiddenSkillKeys: readonly string[];
  approvalPolicy: "pending" | "auto";
  maxPending: number;
  maxSkillBytes: number;
};

const DEFAULT_CONFIG: SkillWorkshopConfig = {
  autonomous: {
    mode: "auto",
    historyScanIntervalDays: 0,
  },
  allowSymlinkTargetWrites: false,
  hiddenSkillKeys: [],
  approvalPolicy: "auto",
  maxPending: 50,
  maxSkillBytes: 40_000,
};

function readBooleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function readInteger(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(Math.max(Math.trunc(value), min), max)
    : fallback;
}

/**
 * Reads the history-scan interval in **days**, keeping fractions.
 *
 * Unlike `readInteger`, this must not truncate: the client exposes 3/5/10-minute
 * test intervals, which are ~0.002083/0.003472/0.006944 days. Truncating them
 * would silently turn the interval into 0 ("disabled") and the cron job would
 * never be scheduled. Only exact 0 disables the feature; anything in (0, 1]
 * is a legitimately sub-day interval.
 */
function readIntervalDays(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(Math.max(value, min), max)
    : fallback;
}

function readAutonomousMode(
  value: unknown,
  fallback: SkillsWorkshopAutonomousMode,
): SkillsWorkshopAutonomousMode {
  return value === "off" || value === "propose" || value === "auto" ? value : fallback;
}

function readApprovalPolicy(value: unknown, fallback: SkillWorkshopConfig["approvalPolicy"]) {
  return value === "pending" || value === "auto" ? value : fallback;
}

export function resolveSkillWorkshopConfig(config?: OpenClawConfig): SkillWorkshopConfig {
  const raw = asNullableRecord(config?.skills?.workshop) ?? {};
  const autonomous = asNullableRecord(raw.autonomous) ?? {};
  return {
    autonomous: {
      mode: readAutonomousMode(autonomous.mode, DEFAULT_CONFIG.autonomous.mode),
      historyScanIntervalDays: readIntervalDays(
        autonomous.historyScanIntervalDays,
        DEFAULT_CONFIG.autonomous.historyScanIntervalDays,
        0,
        30,
      ),
    },
    hiddenSkillKeys: Array.isArray(raw.hiddenSkillKeys)
      ? (raw.hiddenSkillKeys.filter((k): k is string => typeof k === "string" && k.length > 0))
      : [],
    allowSymlinkTargetWrites: readBooleanOr(
      raw.allowSymlinkTargetWrites,
      DEFAULT_CONFIG.allowSymlinkTargetWrites,
    ),
    approvalPolicy: readApprovalPolicy(raw.approvalPolicy, DEFAULT_CONFIG.approvalPolicy),
    maxPending: readInteger(raw.maxPending, DEFAULT_CONFIG.maxPending, 1, 200),
    maxSkillBytes: readInteger(raw.maxSkillBytes, DEFAULT_CONFIG.maxSkillBytes, 1024, 200_000),
  };
}
