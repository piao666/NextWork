import { describe, expect, test } from 'vitest';

import {
  describeOpenClawGatewayStall,
  GATEWAY_STALL_HEARTBEAT_OVERDUE_THRESHOLD_MS,
  parseOpenClawGatewayStall,
  parseOpenClawGatewayStruggle,
} from './openclawGatewayStall';

// Verbatim gateway output from the 2026-08-18 field report, where moltbot-popo
// ran `npm install -g @fabric/cli` through execFileSync on the start path.
const BLOCKED_LINE = '2026-08-18T11:41:00.739+08:00 [diagnostic] liveness warning: '
  + 'reasons=event_loop_utilization interval=62s eventLoopDelayP99Ms=0 eventLoopDelayMaxMs=0 '
  + 'eventLoopUtilization=1 cpuCoreRatio=0.044 active=0 waiting=0 queued=0 '
  + 'recentPhases=sidecars.plugin-services:20ms,sidecars.memory:0ms,sidecars.total:179ms,'
  + 'gateway.ready:1309ms,sidecars.model-prewarm:60583ms,post-ready.agent-runtime-plugins:168ms';

// Same warning shape from the same session while the gateway was merely busy.
const BUSY_LINE = '2026-08-18T10:00:33.689+08:00 [diagnostic] liveness warning: '
  + 'reasons=event_loop_delay interval=30s eventLoopDelayP99Ms=48.9 eventLoopDelayMaxMs=1560.3 '
  + 'eventLoopUtilization=0.061 cpuCoreRatio=0.014 active=0 waiting=0 queued=0 '
  + 'recentPhases=sidecars.main-session-recovery:0ms,post-attach.update-check:1ms';

describe('parseOpenClawGatewayStall', () => {
  test('detects a fully blocked event loop and names the phase that consumed it', () => {
    const stall = parseOpenClawGatewayStall(BLOCKED_LINE);

    expect(stall).toEqual({
      intervalSeconds: 62,
      eventLoopUtilization: 1,
      slowestPhase: { name: 'sidecars.model-prewarm', durationMs: 60583 },
    });
  });

  test('ignores a busy but responsive event loop', () => {
    expect(parseOpenClawGatewayStall(BUSY_LINE)).toBeNull();
  });

  test('ignores lines that are not liveness warnings', () => {
    const heartbeat = '2026-08-18T10:32:04.173+08:00 [diagnostic] heartbeat: '
      + 'webhooks=0/0/0 active=0 waiting=0 queued=0';

    expect(parseOpenClawGatewayStall(heartbeat)).toBeNull();
  });

  test('ignores a blocked sample too short to be worth reporting', () => {
    const brief = '[diagnostic] liveness warning: interval=2s eventLoopUtilization=1';

    expect(parseOpenClawGatewayStall(brief)).toBeNull();
  });

  test('reports a stall without a phase breakdown', () => {
    const noPhases = '[diagnostic] liveness warning: interval=30s eventLoopUtilization=0.98';

    expect(parseOpenClawGatewayStall(noPhases)).toEqual({
      intervalSeconds: 30,
      eventLoopUtilization: 0.98,
      slowestPhase: null,
    });
  });
});

describe('describeOpenClawGatewayStall', () => {
  test('summary carries the duration and the blocking phase', () => {
    const stall = parseOpenClawGatewayStall(BLOCKED_LINE);
    const summary = describeOpenClawGatewayStall(stall!);

    expect(summary).toContain('~62s');
    expect(summary).toContain('sidecars.model-prewarm (60583ms)');
  });

  test('summary stays useful when the gateway reported no phases', () => {
    const summary = describeOpenClawGatewayStall({
      intervalSeconds: 30,
      eventLoopUtilization: 1,
      slowestPhase: null,
    });

    expect(summary).toContain('unknown');
  });
});

/**
 * 2026-12-01（诊断包 056f25d7，歌词技能轮被硬上限误杀）：网关自报卡顿的宽口径
 * 识别。与 parseOpenClawGatewayStall 的区别：这边还认「心跳明显迟到」——现场
 * 网关 11:14:58 / 11:16:03 两次自报 overdue=26112ms / 35723ms，事件循环占用
 * 并未满载，旧解析器不认，判定拿不到证据。
 * 下面的日志行均取自该诊断包 main 日志原文。
 */
describe('parseOpenClawGatewayStruggle', () => {
  const struggleLine = (overdueMs: number, elapsedMs: number): string =>
    `[diagnostic] liveness heartbeat delayed: overdue=${overdueMs}ms elapsed=${elapsedMs}ms; deferring recovery decisions`;

  test('recognises a clearly delayed heartbeat (the 2026-12-01 incident lines)', () => {
    expect(parseOpenClawGatewayStruggle(struggleLine(26_112, 56_112))).toEqual({
      kind: 'heartbeat-delayed',
      durationMs: 26_112,
    });
    expect(parseOpenClawGatewayStruggle(struggleLine(35_723, 65_723))).toEqual({
      kind: 'heartbeat-delayed',
      durationMs: 35_723,
    });
    // 现场更早的两条（引擎启动被饿）。
    expect(parseOpenClawGatewayStruggle(struggleLine(65_147, 95_147))).toEqual({
      kind: 'heartbeat-delayed',
      durationMs: 65_147,
    });
  });

  test('recognises an event-loop-blocked liveness warning as a struggle too', () => {
    expect(parseOpenClawGatewayStruggle(BLOCKED_LINE)).toEqual({
      kind: 'event-loop-blocked',
      durationMs: 62_000,
    });
    // 2026-12-01 11:12:59 原文：占用 0.999（过满载阈值 0.95）。
    const incident = '2026-12-01T11:12:59.124+08:00 [diagnostic] liveness warning: '
      + 'reasons=event_loop_delay,event_loop_utilization interval=30s degradedFor=60s '
      + 'eventLoopDelayP99Ms=12230.6 eventLoopDelayMaxMs=12230.6 eventLoopUtilization=0.999 '
      + 'cpuCoreRatio=0.871 active=1 waiting=0 queued=0';
    expect(parseOpenClawGatewayStruggle(incident)).toEqual({
      kind: 'event-loop-blocked',
      durationMs: 30_000,
    });
  });

  test('ignores normal heartbeat jitter (not evidence of a struggle)', () => {
    // 2026-12-01 11:14:01 原文：overdue=2839ms 是正常抖动，不能当卡顿证据。
    expect(parseOpenClawGatewayStruggle(struggleLine(2_839, 32_839))).toBeNull();
    expect(parseOpenClawGatewayStruggle(struggleLine(0, 30_000))).toBeNull();
    expect(
      parseOpenClawGatewayStruggle(struggleLine(GATEWAY_STALL_HEARTBEAT_OVERDUE_THRESHOLD_MS - 1, 40_000)),
    ).toBeNull();
  });

  test('threshold is inclusive: exactly at the threshold counts', () => {
    expect(
      parseOpenClawGatewayStruggle(struggleLine(GATEWAY_STALL_HEARTBEAT_OVERDUE_THRESHOLD_MS, 40_000)),
    ).toEqual({ kind: 'heartbeat-delayed', durationMs: GATEWAY_STALL_HEARTBEAT_OVERDUE_THRESHOLD_MS });
  });

  test('ignores busy-but-responsive warnings and non-liveness lines', () => {
    // 占用 0.061、只是 event_loop_delay —— 网关忙但在响应，不算卡顿。
    expect(parseOpenClawGatewayStruggle(BUSY_LINE)).toBeNull();
    expect(parseOpenClawGatewayStruggle(
      '2026-08-18T10:32:04.173+08:00 [diagnostic] heartbeat: webhooks=0/0/0 active=0 waiting=0 queued=0',
    )).toBeNull();
    expect(parseOpenClawGatewayStruggle('[diagnostic] long-running session: sessionId=x age=162s')).toBeNull();
    expect(parseOpenClawGatewayStruggle('')).toBeNull();
  });

  test('does not misread a malformed overdue field', () => {
    expect(parseOpenClawGatewayStruggle('[diagnostic] liveness heartbeat delayed: overdue=abcms')).toBeNull();
    expect(parseOpenClawGatewayStruggle('[diagnostic] liveness heartbeat delayed: no number here')).toBeNull();
  });
});
