import { describe, expect, test } from 'vitest';

import {
  extractCronDeliveredTarget,
  extractCronFinishedSessionKey,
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

  test('keeps syncing a delivered IM run to its own local cron session', () => {
    // 2026-10-13 取舍反转：播报到 IM 的 run 同样有本地 "[定时]" 会话，它的转录
    // 照样要拉回来。原先这里靠 extractCronDeliveredTarget 短路成 null，判据是
    // 「正文已经落到 IM 会话，别再同步一份」——投递镜像下线后这条不再成立。
    expect(extractCronFinishedSessionKey(finishedPayload()))
      .toBe('agent:main:cron:job-1:run:run-1');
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
