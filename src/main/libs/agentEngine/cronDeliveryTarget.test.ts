import { describe, expect, test } from 'vitest';

import {
  extractCronDeliveredTarget,
  extractCronFinishedSessionKey,
  extractCronJobName,
} from './cronDeliveryTarget';

function finishedPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    jobId: 'job-1',
    action: 'finished',
    status: 'ok',
    delivered: true,
    deliveryStatus: 'delivered',
    delivery: {
      intended: { channel: 'openclaw-weixin', to: 'WxId_ZhangSan@im.wechat' },
      resolved: {
        ok: true,
        channel: 'openclaw-weixin',
        to: 'WxId_ZhangSan@im.wechat',
        accountId: 'weixin-bot-1',
        source: 'explicit',
      },
      delivered: true,
    },
    sessionKey: 'agent:main:cron:job-1:run:run-1',
    ...overrides,
  };
}

describe('extractCronDeliveredTarget', () => {
  test('extracts the resolved target from a delivered finished event', () => {
    expect(extractCronDeliveredTarget(finishedPayload())).toEqual({
      channel: 'openclaw-weixin',
      to: 'WxId_ZhangSan@im.wechat',
      accountId: 'weixin-bot-1',
      agentId: 'main',
    });
  });

  test('prefers the job agent over the run session key agent', () => {
    expect(
      extractCronDeliveredTarget(
        finishedPayload({
          job: { agentId: 'agent-feishu-bot-1' },
          sessionKey: 'agent:main:cron:job-1:run:run-1',
        }),
      ),
    ).toMatchObject({ agentId: 'agent-feishu-bot-1' });
  });

  test('ignores non-finished and undelivered events', () => {
    expect(extractCronDeliveredTarget(finishedPayload({ action: 'started' }))).toBeNull();
    expect(
      extractCronDeliveredTarget(
        finishedPayload({ delivered: false, delivery: { delivered: false } }),
      ),
    ).toBeNull();
    expect(extractCronDeliveredTarget(null)).toBeNull();
    expect(extractCronDeliveredTarget('junk')).toBeNull();
  });

  test('accepts the delivered flag from the delivery object alone', () => {
    const payload = finishedPayload({ delivered: undefined });
    expect(extractCronDeliveredTarget(payload)).not.toBeNull();
  });

  test('requires a resolved channel and target', () => {
    expect(
      extractCronDeliveredTarget(finishedPayload({ delivery: { delivered: true } })),
    ).toBeNull();
    expect(
      extractCronDeliveredTarget(
        finishedPayload({
          delivery: { delivered: true, resolved: { channel: 'feishu', to: '  ' } },
        }),
      ),
    ).toBeNull();
  });

  test('omits a blank accountId', () => {
    const payload = finishedPayload({
      delivery: {
        delivered: true,
        resolved: { channel: 'feishu', to: 'ou_c167', accountId: '  ' },
      },
    });
    expect(extractCronDeliveredTarget(payload)).toEqual({
      channel: 'feishu',
      to: 'ou_c167',
      agentId: 'main',
    });
  });
});

describe('extractCronFinishedSessionKey', () => {
  test('prefers a persistent UI session target', () => {
    expect(extractCronFinishedSessionKey({
      action: 'finished',
      sessionKey: 'agent:main:cron:job-1:run:run-1',
      job: {
        sessionTarget: 'session:agent:research:lobsterai:session-42',
        sessionKey: 'agent:research:lobsterai:session-42',
      },
    })).toBe('agent:research:lobsterai:session-42');
  });

  test('returns an isolated cron run key for local history sync', () => {
    expect(extractCronFinishedSessionKey({
      action: 'finished',
      sessionKey: 'agent:main:cron:job-1:run:run-1',
      job: { sessionTarget: 'isolated' },
    })).toBe('agent:main:cron:job-1:run:run-1');
  });

  test('skips a delivered IM run to avoid duplicate conversation sync', () => {
    expect(extractCronFinishedSessionKey(finishedPayload())).toBeNull();
  });

  test('uses the legacy managed job session key when the event omits one', () => {
    expect(extractCronFinishedSessionKey({
      action: 'finished',
      job: {
        sessionTarget: 'main',
        sessionKey: 'agent:main:lobsterai:session-42',
      },
    })).toBe('agent:main:lobsterai:session-42');
  });

  test('syncs a current-target run back to its original managed conversation', () => {
    expect(extractCronFinishedSessionKey({
      action: 'finished',
      sessionKey: 'agent:research:cron:job-1:run:run-1',
      job: {
        sessionTarget: 'current',
        sessionKey: 'agent:research:lobsterai:session-42',
      },
    })).toBe('agent:research:lobsterai:session-42');
  });
});

// 2026-11-07：`daily-idiom-share` 这类任务在侧栏「[定时] xxx」标题里也显示成英文 slug。
// 引擎的 job 有两套名字：name 是路由/去重身份，displayName 才是给人看的。
describe('extractCronJobName', () => {
  test('prefers the human-readable displayName over the routing name', () => {
    expect(
      extractCronJobName({
        job: { name: 'daily-idiom-share', displayName: '每日成语分享' },
      }),
    ).toBe('每日成语分享');
  });

  test('falls back to name when displayName is absent or blank', () => {
    expect(extractCronJobName({ job: { name: '科技早报' } })).toBe('科技早报');
    expect(extractCronJobName({ job: { name: '科技早报', displayName: '   ' } })).toBe('科技早报');
  });

  test('returns null when the snapshot carries no usable name', () => {
    expect(extractCronJobName({ job: { name: '   ' } })).toBeNull();
    expect(extractCronJobName({ job: {} })).toBeNull();
    expect(extractCronJobName(null)).toBeNull();
  });
});
