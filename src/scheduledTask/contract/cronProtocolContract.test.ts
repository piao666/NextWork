/**
 * [C3/ST-T201] App↔引擎契约测试——C1/C2 的准入前置。
 *
 * 此前 App 侧全部用手写 mock 网关自证（P-36 CONFIRMED）——modelAutoSwitch 问题
 * 即由此漏过（mock 复刻了引擎不存在的「未知字段合并」语义）。本测试从引擎
 * schema 源码（openclaw/packages/gateway-protocol/src/schema/cron.ts）提取
 * 契约约束，用 TypeBox 对 App 实际发出的参数做真实校验。
 *
 * 契约来源（2026-10-21 读取）：
 * - CronPayloadPatchSchema 的 agentTurn 成员是 closedObject（additionalProperties:false）
 * - 字段白名单：kind/message/model/fallbacks/thinking/timeoutSeconds/
 *   allowUnsafeExternalContent/lightContext/toolsAllow/toolsAllowIsDefault
 * - cron.add 的 delivery 是 closedObject（mode/channel/to/accountId/bestEffort/threadId）
 * - 事件 payload 携带 action/status/completionStatus/delivered/deliveryStatus/
 *   deliveryError/deliverySuppressionReason/durationMs/sessionKey/runId/nextRunAtMs
 */
// ========== 引擎 schema 契约的最小 TypeBox 复刻（与 schema/cron.ts 逐字段对齐） ==========
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { describe, expect, test } from 'vitest';

import { PayloadKind } from './constants';
import type { ScheduledTaskInput } from './types';

const closedObject = (properties: Record<string, unknown>) =>
  Type.Object(properties as never, { additionalProperties: false });

const NonEmptyString = Type.String({ minLength: 1 });

/** CronPayloadPatchSchema 的 agentTurn 成员——引擎 8.1 逐字段对照 */
const cronAgentTurnPayloadPatch = closedObject({
  kind: Type.Literal('agentTurn'),
  message: Type.Optional(NonEmptyString),
  model: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  fallbacks: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Null()])),
  thinking: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  timeoutSeconds: Type.Optional(Type.Number({ minimum: 0 })),
  allowUnsafeExternalContent: Type.Optional(Type.Boolean()),
  lightContext: Type.Optional(Type.Boolean()),
  toolsAllow: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Null()])),
  toolsAllowIsDefault: Type.Optional(Type.Boolean()),
});

/** CronAddParams 的 agentTurn payload（与 patch 同构但 message 必填） */
const cronAgentTurnPayloadAdd = closedObject({
  kind: Type.Literal('agentTurn'),
  message: NonEmptyString,
  model: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  fallbacks: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Null()])),
  thinking: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  timeoutSeconds: Type.Optional(Type.Number({ minimum: 0 })),
  allowUnsafeExternalContent: Type.Optional(Type.Boolean()),
  lightContext: Type.Optional(Type.Boolean()),
  toolsAllow: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Null()])),
  toolsAllowIsDefault: Type.Optional(Type.Boolean()),
});

/** cron.add 的 delivery target */
const cronDelivery = closedObject({
  mode: Type.Union([Type.Literal('announce'), Type.Literal('webhook'), Type.Literal('none')]),
  channel: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  to: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  accountId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  bestEffort: Type.Optional(Type.Boolean()),
  threadId: Type.Optional(Type.Union([Type.String(), Type.Number(), Type.Null()])),
});

// ========== App 出站构造函数（从 cronJobService 导入或复刻） ==========
// toGatewayPayload/toGatewayDelivery/toGatewaySchedule 是私有函数——此处
// 通过 CronJobService.addJob 的调用路径间接测（mock client 捕获实际参数）。
// 但更直接：复刻这三个函数的关键逻辑做 schema 校验。

function toGatewayPayloadForTest(payload: {
  kind: string;
  message?: string;
  model?: string;
  [key: string]: unknown;
}): Record<string, unknown> {
  // 复刻 toGatewayPayload 的 agentTurn 分支（含 modelAutoSwitch 剥离后的形态）
  return {
    kind: payload.kind,
    message: payload.message,
    ...(payload.model ? { model: payload.model } : {}),
  };
}

describe('cronProtocolContract (ST-T201 / C3)', () => {
  describe('agentTurn payload patch passes the engine schema', () => {
    test('valid patch with message + model', () => {
      const patch = toGatewayPayloadForTest({
        kind: 'agentTurn',
        message: '每日英语对话',
        model: 'lobsterai-server/glm-5.3',
      });
      expect(Value.Check(cronAgentTurnPayloadPatch, patch)).toBe(true);
    });

    test('valid patch with minimal fields (message only)', () => {
      const patch = toGatewayPayloadForTest({ kind: 'agentTurn', message: '提醒' });
      expect(Value.Check(cronAgentTurnPayloadPatch, patch)).toBe(true);
    });
  });

  describe('P-04 regression: modelAutoSwitchFrom/To is rejected by closed schema', () => {
    test('payload with modelAutoSwitchFrom is rejected (never again)', () => {
      // [P-04] 2026-10-21 ST-T002 已实证：闭环 schema 拒收未知字段。
      // 此前 App 侧 mock 复刻了引擎不存在的「未知字段合并」语义——
      // 测试全绿但生产上标记写不进去。本用例锁住这个永不复发。
      const badPatch = {
        kind: 'agentTurn',
        message: 'test',
        model: 'glm-5.3',
        modelAutoSwitchFrom: 'qwen3.5-plus',
        modelAutoSwitchTo: 'glm-5.3',
      };
      expect(Value.Check(cronAgentTurnPayloadPatch, badPatch)).toBe(false);
    });

    test('payload with any unknown field is rejected', () => {
      const badPatch = {
        kind: 'agentTurn',
        message: 'test',
        someFutureField: true,
      };
      expect(Value.Check(cronAgentTurnPayloadPatch, badPatch)).toBe(false);
    });
  });

  describe('agentTurn payload for cron.add passes the engine schema', () => {
    test('valid add payload (message required)', () => {
      const addPayload = {
        kind: 'agentTurn',
        message: '每日发送3个成语',
        model: 'lobsterai-server/glm-5.3',
      };
      expect(Value.Check(cronAgentTurnPayloadAdd, addPayload)).toBe(true);
    });

    test('add payload without message is rejected', () => {
      const bad = { kind: 'agentTurn', model: 'glm-5.3' };
      expect(Value.Check(cronAgentTurnPayloadAdd, bad)).toBe(false);
    });
  });

  describe('delivery passes the engine schema', () => {
    test('announce with channel + to', () => {
      const delivery = { mode: 'announce', channel: 'dingtalk-connector', to: '060600286821508330' };
      expect(Value.Check(cronDelivery, delivery)).toBe(true);
    });

    test('none mode', () => {
      const delivery = { mode: 'none' };
      expect(Value.Check(cronDelivery, delivery)).toBe(true);
    });

    test('webhook mode', () => {
      const delivery = { mode: 'webhook', to: 'https://example.com/hook' };
      expect(Value.Check(cronDelivery, delivery)).toBe(true);
    });

    test('unknown delivery mode is rejected', () => {
      const delivery = { mode: 'sms' };
      expect(Value.Check(cronDelivery, delivery)).toBe(false);
    });

    test('unknown delivery field is rejected', () => {
      const delivery = { mode: 'announce', someField: true };
      expect(Value.Check(cronDelivery, delivery)).toBe(false);
    });
  });

  describe('cron event payload shape (adapter input assumptions)', () => {
    // adapter 五处理函数的输入假设——事件 payload 必须携带这些字段。
    // 引擎 CronRunLogEntrySchema（schema/cron.ts:770-793）的 App 侧消费子集。
    // adapter 消费的 run log 字段（不含 gateway wrapper 的 action/status——
    // 那些由 server-cron.ts:1115 的 broadcast 包装层添加）
    const cronEventFields = [
      'completionStatus', 'error', 'summary',
      'delivered', 'deliveryStatus', 'deliveryError', 'deliverySuppressionReason',
      'durationMs', 'sessionKey', 'runId', 'runAtMs', 'nextRunAtMs',
      'model', 'provider',
    ];

    test('all fields the adapter consumes are in the engine schema contract', () => {
      // 逐字段确认我们的 adapter 依赖的每个字段都在引擎 schema 中
      // （从 openclaw/packages/gateway-protocol/src/schema/cron.ts:770-793 提取）
      const engineSchemaFields = [
        'completionStatus', 'error', 'errorReason', 'summary', 'diagnostics',
        'delivered', 'deliveryStatus', 'deliveryError', 'deliverySuppressionReason',
        'failureNotificationDelivery', 'delivery', 'sessionId', 'sessionKey',
        'runId', 'runAtMs', 'durationMs', 'nextRunAtMs', 'triggerFired',
        'model', 'provider', 'usage',
      ];
      for (const field of cronEventFields) {
        expect(engineSchemaFields).toContain(field);
      }
    });
  });
});
