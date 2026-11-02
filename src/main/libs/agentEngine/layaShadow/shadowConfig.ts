/**
 * Shadow feature-flag management. Default OFF; enabled only via the
 * `LAYA_SHADOW_ENABLED` env var or explicit runtime toggle. No config-file
 * surface (minimizing the App's config footprint per repo policy).
 */
import type { ShadowEgressPolicy, ShadowInputClass } from './types';

const ENV_FLAG = 'LAYA_SHADOW_ENABLED';
const ENV_EGRESS_POLICY = 'LAYA_SHADOW_EGRESS_POLICY';
const ENV_INPUT_CLASS = 'LAYA_SHADOW_INPUT_CLASS';

let runtimeEnabled: boolean | undefined;

export function isShadowEnabled(): boolean {
  if (runtimeEnabled !== undefined) return runtimeEnabled;
  return process.env[ENV_FLAG] === '1';
}

export function setShadowEnabled(value: boolean): void {
  runtimeEnabled = value;
}

export function getShadowEndpoint(): string {
  return process.env.LAYA_SHADOW_ENDPOINT || 'https://xjyh-dec.maas.com.cn/v1/systemone';
}

export function getShadowTimeoutMs(): number {
  const parsed = Number(process.env.LAYA_SHADOW_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 5_000;
}

/**
 * 外发策略（P2 §3.3-172）。
 *
 * 默认 `synthetic_only`：只有调用方显式声明本轮输入为合成数据时才发原文，
 * 否则降级为摘要。这样即使误开 Shadow，也不会把真实任务原文送出去。
 */
export function getShadowEgressPolicy(): ShadowEgressPolicy {
  const raw = (process.env[ENV_EGRESS_POLICY] || '').trim();
  if (raw === 'digest_only' || raw === 'sanitized_authorized' || raw === 'synthetic_only') {
    return raw;
  }
  return 'synthetic_only';
}

/**
 * 本轮输入类别。默认 `real`（保守）：未显式声明合成/脱敏时，原文不外发。
 */
export function getShadowInputClass(): ShadowInputClass {
  const raw = (process.env[ENV_INPUT_CLASS] || '').trim();
  if (raw === 'synthetic' || raw === 'sanitized') return raw;
  return 'real';
}

// ── Ledger directory resolution ────────────────────────────────────────
// The adapter (which has electron `app` access) sets this on startup.
// Unit tests can use the setter or the env var; if neither is provided,
// falls back to OS tmpdir (never writes to unexpected places in dev).
let ledgerDir: string | undefined;

export function setShadowLedgerDir(dir: string): void {
  ledgerDir = dir;
}

export function getShadowLedgerDir(): string {
  if (ledgerDir !== undefined) return ledgerDir;
  return process.env.LAYA_SHADOW_LEDGER_DIR || (process.env.TEMP || '/tmp') + '/laya-shadow-logs';
}
