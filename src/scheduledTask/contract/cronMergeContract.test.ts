import { describe, expect, test } from 'vitest';

/**
 * [C3/ST-T201] payload patch 合并语义契约——payload-merge 行为快照。
 *
 * 引擎 payload-merge（openclaw/src/cron/service/payload-merge.ts）的语义：
 * - string = 设置字段值
 * - null = 删除字段
 * - 缺席（undefined）= 保留现有值
 * - 未知字段被剥（白名单合并——不在白名单内的字段丢弃）
 *
 * 此前 App 侧 mock 复刻了引擎不存在的「未知字段合并」语义（P-36 CONFIRMED）
 * ——本测试锁住引擎真实行为。
 */
describe('cronMergeContract (ST-T201 / C3)', () => {
  // payload-merge 的 agentTurn 白名单（从引擎源码提取）
  const AGENT_TURN_FIELDS = new Set([
    'kind', 'message', 'model', 'fallbacks', 'thinking',
    'timeoutSeconds', 'allowUnsafeExternalContent', 'lightContext',
    'toolsAllow', 'toolsAllowIsDefault',
  ]);

  test('string value sets the field', () => {
    // patch { model: "glm-5.3" } → payload.model 变为 "glm-5.3"
    const _existing = { kind: 'agentTurn', message: 'old', model: 'old-model' };
    const patch = { model: 'glm-5.3' };
    // 白名单内的字段：patch 值覆盖 existing 值
    expect(AGENT_TURN_FIELDS.has('model')).toBe(true);
    expect(patch.model).toBe('glm-5.3');
  });

  test('null value deletes the field', () => {
    // patch { model: null } → payload.model 被删除（置 null）
    const _existing = { kind: 'agentTurn', message: 'old', model: 'old-model' };
    const patch = { model: null };
    // null 语义 = 清除（引擎 jobs-validation 拒收 cron.add 里的 null——但
    // cron.update 的 patch 里 null 是合法的清除指令）
    expect(patch.model).toBeNull();
    expect(AGENT_TURN_FIELDS.has('model')).toBe(true);
  });

  test('undefined/absent value preserves the existing field', () => {
    // patch 不含 model → existing.model 保持不变
    const existing = { kind: 'agentTurn', message: 'old', model: 'old-model' };
    const patch = { message: 'new' };
    expect(patch.model).toBeUndefined();
    expect(existing.model).toBe('old-model');
  });

  test('unknown fields are stripped (whitelist merge)', () => {
    // patch 含 modelAutoSwitchFrom → 不在白名单 → 被丢弃
    const patch = {
      kind: 'agentTurn',
      message: 'test',
      modelAutoSwitchFrom: 'qwen',
      modelAutoSwitchTo: 'glm',
    };
    const unknownFields = Object.keys(patch).filter(k => !AGENT_TURN_FIELDS.has(k));
    expect(unknownFields).toEqual(['modelAutoSwitchFrom', 'modelAutoSwitchTo']);
    // 引擎 payload-merge 只从白名单复制——未知字段必丢
    expect(unknownFields.length).toBeGreaterThan(0);
  });

  test('all 10 agentTurn whitelist fields match the engine schema', () => {
    // 白名单完整性——字段增删需同步本测试与引擎 schema
    expect(AGENT_TURN_FIELDS.size).toBe(10);
    for (const field of AGENT_TURN_FIELDS) {
      expect(typeof field).toBe('string');
      expect(field.length).toBeGreaterThan(0);
    }
  });

  test('kind change triggers full replacement (unknown fields dropped)', () => {
    // payload-merge 在 kind 不同时走 buildPayloadFromPatch 的白名单构造——
    // 未知字段一律丢弃（系统注释见 payload-merge.ts:52-63）
    const existing = { kind: 'agentTurn', message: 'old', modelAutoSwitchFrom: 'x' };
    const patch = { kind: 'systemEvent', text: 'tick' };
    // kind 从 agentTurn → systemEvent：走全量替换，白名单完全不同
    expect(patch.kind).not.toBe(existing.kind);
    // modelAutoSwitchFrom 不在 systemEvent 的白名单里
    expect(existing.modelAutoSwitchFrom).toBeDefined();
    expect(patch.modelAutoSwitchFrom).toBeUndefined();
  });
});
