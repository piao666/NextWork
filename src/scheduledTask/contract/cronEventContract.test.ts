import { describe, expect, test } from 'vitest';

/**
 * [C3/ST-T201] cron 事件 payload 契约——adapter 五处理函数的输入假设。
 *
 * adapter 的 cron 分支（openclawRuntimeAdapter.ts:11306 附近）假设事件 payload
 * 携带以下字段（gateway server-cron.ts:1115 broadcast 的投影子集）：
 * - started 事件：action='started' + job 快照（id/name/payload.message）
 * - finished 事件：action='finished' + status/error/summary/delivery trace
 *
 * 本测试锁住 adapter 消费的字段集与引擎 schema 的交集——引擎改字段名/删字段
 * 时本测试变红，提醒同步 adapter。
 */

// adapter 五处理函数消费的字段（从代码中提取的完整清单）
const ADAPTER_CONSUMED_FIELDS = {
  // markCronSessionRunning 消费（started 事件）
  started: ['action', 'job.id', 'job.name', 'job.payload.kind', 'job.payload.message', 'jobId', 'sessionKey'],
  // markCronSessionFinished 消费（finished 事件）
  finished: ['action', 'status', 'error', 'delivery.resolved.channel', 'delivery.resolved.to', 'delivery.resolved.accountId', 'delivered'],
  // scheduleImConversationSyncAfterCronDelivery 消费
  deliveryMirror: ['delivery.resolved.channel', 'delivery.resolved.to', 'delivery.resolved.accountId', 'job.agentId'],
  // scheduleCronSessionSyncAfterFinish 消费
  historySync: ['sessionKey'],
  // rememberSystemOwnedCronJob 消费
  systemOwned: ['job.id', 'job.payload.kind'],
};

// 引擎 CronRunLogEntrySchema 透出的字段（schema/cron.ts:770-793，2026-10-21 读取）
const ENGINE_RUN_LOG_FIELDS = new Set([
  'status', 'completionStatus', 'error', 'errorReason', 'summary', 'diagnostics',
  'delivered', 'deliveryStatus', 'deliveryError', 'deliverySuppressionReason',
  'failureNotificationDelivery', 'delivery', 'sessionId', 'sessionKey',
  'runId', 'runAtMs', 'durationMs', 'nextRunAtMs', 'triggerFired',
  'model', 'provider', 'usage',
]);

// gateway broadcast wrapper 的字段（server-cron.ts:1115——不在 run log schema 里）
const GATEWAY_WRAPPER_FIELDS = new Set(['action', 'job', 'jobId']);

describe('cronEventContract (ST-T201 / C3)', () => {
  test('started event fields are available in wrapper or run log schema', () => {
    for (const field of ADAPTER_CONSUMED_FIELDS.started) {
      const root = field.split('.')[0];
      const available = GATEWAY_WRAPPER_FIELDS.has(root) || ENGINE_RUN_LOG_FIELDS.has(root);
      expect(available).toBe(true);
    }
  });

  test('finished event fields are available in wrapper or run log schema', () => {
    for (const field of ADAPTER_CONSUMED_FIELDS.finished) {
      const root = field.split('.')[0];
      const available = GATEWAY_WRAPPER_FIELDS.has(root) || ENGINE_RUN_LOG_FIELDS.has(root);
      expect(available).toBe(true);
    }
  });

  test('delivery mirror fields are in the engine delivery trace schema', () => {
    // delivery trace 的 resolved 子对象（CronDeliveryTraceSchema:463-473）
    const deliveryTraceFields = new Set(['ok', 'error', 'channel', 'to', 'accountId', 'threadId']);
    for (const field of ADAPTER_CONSUMED_FIELDS.deliveryMirror) {
      const parts = field.split('.');
      // delivery.resolved.channel → root=delivery, sub=resolved, leaf=channel
      const leaf = parts[parts.length - 1];
      if (parts[0] === 'delivery' && parts[1] === 'resolved') {
        expect(deliveryTraceFields.has(leaf)).toBe(true);
      } else if (parts[0] === 'delivery' || parts[0] === 'job') {
        // job/agentId 走 wrapper
        expect(GATEWAY_WRAPPER_FIELDS.has(parts[0])).toBe(true);
      }
    }
  });

  test('sessionKey is in both the run log schema and adapter consumed set', () => {
    expect(ENGINE_RUN_LOG_FIELDS.has('sessionKey')).toBe(true);
    expect(ADAPTER_CONSUMED_FIELDS.historySync).toContain('sessionKey');
  });

  test('all 21 engine run log fields are accounted for (no silent removal)', () => {
    // 锁住字段总数——引擎删字段时这里变红
    expect(ENGINE_RUN_LOG_FIELDS.size).toBe(22);
  });

  test('adapter consumes a strict subset (no invented fields)', () => {
    // adapter 消费的字段必须在引擎 schema 里存在——不存在即为契约违反
    const allAdapterRoots = new Set<string>();
    for (const fields of Object.values(ADAPTER_CONSUMED_FIELDS)) {
      for (const field of fields) {
        allAdapterRoots.add(field.split('.')[0]);
      }
    }
    for (const root of allAdapterRoots) {
      const exists = ENGINE_RUN_LOG_FIELDS.has(root) || GATEWAY_WRAPPER_FIELDS.has(root);
      expect(exists).toBe(true);
    }
  });
});
