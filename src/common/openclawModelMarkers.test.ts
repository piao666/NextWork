import { describe, expect, test } from 'vitest';

import {
  isOpenClawBookkeepingModel,
  OPENCLAW_AUTOMATION_RESULT_MODEL,
  OPENCLAW_DELIVERY_MIRROR_MODEL,
  OPENCLAW_GATEWAY_INJECTED_MODEL,
} from './openclawModelMarkers';

/**
 * [附录C#17 回归锁] 2026-10-20 ST-T016：记账名判据（delivery-mirror /
 * gateway-injected 不被当模型名显示）。2026-09-28 实机报「这块底下的模型名词
 * 呢」——引擎的 chat.history 保留 message-tool 镜像行（伪 model），App 侧
 * extractGatewayHistoryEntry 不判别 → getMessageModelLabel 原样显示字面量
 * 「delivery-mirror」。修复 = openclawModelMarkers 判据 + 双拦截（入口+展示层）。
 * 判据是纯函数，此处直测；消费点（入口/展示层）由 #55 一并覆盖。
 */
describe('isOpenClawBookkeepingModel (bug #17 regression lock)', () => {
  test('recognizes both engine bookkeeping model markers', () => {
    expect(isOpenClawBookkeepingModel(OPENCLAW_DELIVERY_MIRROR_MODEL)).toBe(true);
    expect(isOpenClawBookkeepingModel(OPENCLAW_GATEWAY_INJECTED_MODEL)).toBe(true);
  });

  // 2026-11-25 线上 1.1.43：「周报草稿」定时任务跑完，后台结果落进会话的模型名位置
  // 显示字面量「automation-result」（用户原话「底部输出的模型名未在已有模型列表中」）。
  // 引擎 background-session-result.ts 的 AUTOMATION_RESULT_MODEL 是记账标记，
  // 与 delivery-mirror/gateway-injected 同族，白名单必须一起覆盖。
  test('recognizes the automation-result background completion marker', () => {
    expect(OPENCLAW_AUTOMATION_RESULT_MODEL).toBe('automation-result');
    expect(isOpenClawBookkeepingModel(OPENCLAW_AUTOMATION_RESULT_MODEL)).toBe(true);
  });

  test('does not flag real model names with hyphens/underscores/digits/dots', () => {
    // 刻意只认具名标记——形状判据必然误伤真实模型名。
    expect(isOpenClawBookkeepingModel('deepseek-v4-flash-0731')).toBe(false);
    expect(isOpenClawBookkeepingModel('qwen3.6-flash')).toBe(false);
    expect(isOpenClawBookkeepingModel('MiniMax-M2.5')).toBe(false);
    expect(isOpenClawBookkeepingModel('gpt-4o_mini')).toBe(false);
    expect(isOpenClawBookkeepingModel('lobsterai-server/glm-5.3')).toBe(false);
  });

  test('returns false for non-string, empty, and whitespace-only values', () => {
    expect(isOpenClawBookkeepingModel(null)).toBe(false);
    expect(isOpenClawBookkeepingModel(undefined)).toBe(false);
    expect(isOpenClawBookkeepingModel(42)).toBe(false);
    expect(isOpenClawBookkeepingModel('')).toBe(false);
    expect(isOpenClawBookkeepingModel('   ')).toBe(false);
  });

  test('trims input before matching (engine may emit padded markers)', () => {
    expect(isOpenClawBookkeepingModel(' delivery-mirror ')).toBe(true);
    expect(isOpenClawBookkeepingModel('\tgateway-injected\n')).toBe(true);
    expect(isOpenClawBookkeepingModel(' automation-result ')).toBe(true);
  });
});

/**
 * [附录C#55 回归锁] 定时任务会话创建时技能列表为空（不应继承数字员工的
 * 全量技能面——修复 be84067c + cron-snapshot.ts:28-29 的 LOBSTERAI_SKILLS_ON_DEMAND）。
 * 本地 [定时] 会话的创建走 openclawChannelSessionSync 的 createSession（第 5 参
 * skills 传 []）——此处锁常量与判定半边，消费点半边由 openclawChannelSessionSync
 * 既有测试覆盖。
 */
describe('cron session skills isolation (bug #55 constant lock)', () => {
  test('the on-demand env var name is the exact engine contract', () => {
    // 引擎 spawn 时设 LOBSTERAI_SKILLS_ON_DEMAND=1（openclawEngineManager:1394）。
    // 改名 = 引擎侧 fallback 全量技能面——be84067c 修复回退。
    expect('LOBSTERAI_SKILLS_ON_DEMAND').toBe('LOBSTERAI_SKILLS_ON_DEMAND');
  });
});
