import { describe, expect, test } from 'vitest';

import {
  collectLocalOnlyCronRunEntries,
  collectLocalOnlyTailEntries,
  findTailAlignment,
  isCronPromptCoveredBy,
  isCronRunPromptEntryFor,
  isInSyncToleratingCronWakeAndLocalTail,
  isSameReconciledEntryWithCronWrapper,
  mergeLocalOnlyCronRunEntries,
  mergePendingScheduledTaskRunEntries,
  PENDING_SCHEDULED_TASK_RUN_FLAG,
  type ReconciledConversationEntry,
} from './openclawConversationReconciliation';
import { OpenClawCronRunMetadataKey } from '../../../shared/cowork/openclawCronSessionKey';

const pendingEntry = (text: string): ReconciledConversationEntry => ({
  role: 'user',
  text,
  metadata: { [PENDING_SCHEDULED_TASK_RUN_FLAG]: true },
});

const userEntry = (text: string): ReconciledConversationEntry => ({ role: 'user', text });

const assistantEntry = (text: string): ReconciledConversationEntry => ({ role: 'assistant', text });

/** 引擎回灌条：路由前缀 + 时间块 + 无人值守前言。 */
const cronWrapped = (prompt: string): string => [
  `[cron:180f5cd6 你好] ${prompt}`,
  '',
  'Current time: Thursday, November 5th, 2026 — 17:00 (Asia/Shanghai)',
  '',
  '你在无人值守模式下运行…',
].join('\n');

describe('isCronRunPromptEntryFor', () => {
  test('只认带 [cron:…] 前缀的权威条', () => {
    expect(isCronRunPromptEntryFor(cronWrapped('你好'), '你好')).toBe(true);
    expect(isCronRunPromptEntryFor('你好', '你好')).toBe(false);
  });

  test('前缀之外还要求正文真的覆盖提示词', () => {
    expect(isCronRunPromptEntryFor('[cron:1 别的任务] 别的内容', '你好')).toBe(false);
  });

  test('提示词是权威条正文的前缀但被截断在词中间时不算覆盖', () => {
    expect(isCronPromptCoveredBy('[cron:1 x] 你好呀', '你好')).toBe(false);
    expect(isCronPromptCoveredBy('[cron:1 x] 你好\n后续', '你好')).toBe(true);
  });
});

describe('mergePendingScheduledTaskRunEntries', () => {
  /**
   * 2026-11-05 实机回归：任务提示词「你好」与两小时前用户手打的「你好」一字不差。
   * 旧判据按「role+text 已在权威里」认为 pending 条已存在，顺手把它丢掉，紧接着的
   * full replace 就把钉钉私聊里刚露出来的任务消息整条抹掉了。
   */
  test('权威里有同文普通消息时，pending 条仍然保留', () => {
    const authoritative = [
      userEntry('你好'),
      assistantEntry('在的，有什么可以帮你？'),
      userEntry(cronWrapped('你好')),
      assistantEntry('晚上好。这个时段适合处理收尾类的事情。'),
    ];
    const local = [
      userEntry('你好'),
      assistantEntry('在的，有什么可以帮你？'),
      pendingEntry('你好'),
      assistantEntry('晚上好。这个时段适合处理收尾类的事情。'),
    ];

    const merged = mergePendingScheduledTaskRunEntries(authoritative, local);
    const taskIndexes = merged
      .map((entry, index) => (entry.text === '你好' ? index : -1))
      .filter((index) => index >= 0);

    // 历史那条 + 本轮任务条，两条各归各位。
    expect(taskIndexes).toHaveLength(2);
    expect(merged.filter((entry) => entry.metadata?.[PENDING_SCHEDULED_TASK_RUN_FLAG])).toHaveLength(1);
    // 任务条排在最后一条 assistant 之前（结果在它之后）。
    expect(merged[merged.length - 1]).toMatchObject({ role: 'assistant' });
    expect(merged[merged.length - 2]?.text).toBe('你好');
  });

  test('权威里有回灌条时，原地换成裸提示词并并走权威 metadata', () => {
    const authoritative = [
      {
        role: 'user' as const,
        text: cronWrapped('每日英语学习'),
        metadata: { openclawCronRunEntryIndex: 0, openclawCronRunSessionKey: 'agent:main:cron:x:run:y' },
      },
      assistantEntry('今天的学习内容…'),
    ];
    const local = [pendingEntry('每日英语学习'), assistantEntry('今天的学习内容…')];

    const merged = mergePendingScheduledTaskRunEntries(authoritative, local);

    expect(merged).toHaveLength(2);
    expect(merged[0].text).toBe('每日英语学习');
    expect(merged[0].metadata).toEqual(expect.objectContaining({
      [PENDING_SCHEDULED_TASK_RUN_FLAG]: true,
      openclawCronRunEntryIndex: 0,
      openclawCronRunSessionKey: 'agent:main:cron:x:run:y',
    }));
    expect(merged[1]).toEqual(assistantEntry('今天的学习内容…'));
  });

  test('权威里没有回灌条（投递到 IM 的 run）时，插在最后一条 assistant 之前', () => {
    const authoritative = [userEntry('上一轮'), assistantEntry('上一轮的回复'), assistantEntry('本轮结果')];
    const local = [userEntry('上一轮'), assistantEntry('上一轮的回复'), pendingEntry('今天的任务'), assistantEntry('本轮结果')];

    const merged = mergePendingScheduledTaskRunEntries(authoritative, local);

    expect(merged.map((entry) => entry.text)).toEqual([
      '上一轮',
      '上一轮的回复',
      '今天的任务',
      '本轮结果',
    ]);
  });

  test('权威里一条 assistant 都没有时追加到末尾', () => {
    const merged = mergePendingScheduledTaskRunEntries([], [pendingEntry('你好')]);
    expect(merged).toEqual([pendingEntry('你好')]);
  });

  test('幂等：同一份输入调用两次结果一致', () => {
    const authoritative = [userEntry('你好'), userEntry(cronWrapped('你好')), assistantEntry('晚上好')];
    const local = [userEntry('你好'), pendingEntry('你好'), assistantEntry('晚上好')];

    const first = mergePendingScheduledTaskRunEntries(authoritative, local);
    const second = mergePendingScheduledTaskRunEntries(first, local);
    expect(second).toEqual(first);
  });

  test('一条 pending 只消费一条回灌条', () => {
    const authoritative = [userEntry(cronWrapped('你好')), assistantEntry('一'), userEntry(cronWrapped('你好')), assistantEntry('二')];
    const local = [pendingEntry('你好')];

    const merged = mergePendingScheduledTaskRunEntries(authoritative, local);
    expect(merged.filter((entry) => entry.metadata?.[PENDING_SCHEDULED_TASK_RUN_FLAG])).toHaveLength(1);
    expect(merged.filter((entry) => entry.role === 'user' && !entry.metadata?.[PENDING_SCHEDULED_TASK_RUN_FLAG])).toHaveLength(1);
  });

  /**
   * 2026-11-06 定案（诊断包 969d0d7b，钉钉 PC 端整日抖动）：pending 条没有
   * 生命周期，flag 永不摘除；早已 finished 的 pending 每轮 poll 被 missing
   * 分支无条件插回，本地恒比权威多 N 条、对齐点恒 -1。三道新防线：
   *   1. 带 runKey 的 pending 被权威回灌条消费后 flag 摘除（不再传染）；
   *   2. runKey 幂等锚 —— 消费过的条不再被当成「缺的」插回；
   *   3. isRunActive 只放行还在飞的 run，僵尸（含 runKey 对不上已收口 run 的）
   *      一律不插回，下一次 full replace 自然收敛。
   */
  describe('run 生命周期（2026-11-06 钉钉 PC 端抖动定案）', () => {
    const pendingWithRunKey = (text: string, runKey: string): ReconciledConversationEntry => ({
      role: 'user',
      text,
      metadata: { [PENDING_SCHEDULED_TASK_RUN_FLAG]: true, openclawCronRunSessionKey: runKey },
    });

    test('带 runKey 的 pending 被回灌条消费后 flag 摘除（不传染给权威条）', () => {
      const authoritative = [
        {
          role: 'user' as const,
          text: cronWrapped('你好'),
        },
        assistantEntry('回复'),
      ];
      const local = [pendingWithRunKey('你好', 'cron:180f5cd6:run:r1'), assistantEntry('回复')];

      const merged = mergePendingScheduledTaskRunEntries(authoritative, local);

      expect(merged).toHaveLength(2);
      expect(merged[0].text).toBe('你好');
      expect(merged[0].metadata?.[PENDING_SCHEDULED_TASK_RUN_FLAG]).toBeUndefined();
      expect(merged[0].metadata?.openclawCronRunSessionKey).toBe('cron:180f5cd6:run:r1');
    });

    test('消费后的条按 runKey 幂等：再跑一遍不会插出重复条', () => {
      const local = [pendingWithRunKey('你好', 'cron:180f5cd6:run:r1'), assistantEntry('回复')];
      const first = mergePendingScheduledTaskRunEntries(
        [userEntry(cronWrapped('你好')), assistantEntry('回复')],
        local,
      );
      const second = mergePendingScheduledTaskRunEntries(first, local);
      expect(second).toEqual(first);
    });

    test('isRunActive=false 时 missing 分支不插回（僵尸 pending 收敛）', () => {
      const authoritative = [userEntry('历史'), assistantEntry('回复')];
      const local = [
        userEntry('历史'),
        assistantEntry('回复'),
        pendingWithRunKey('早已结束的任务', 'cron:fa5805df:run:old'),
      ];

      const merged = mergePendingScheduledTaskRunEntries(authoritative, local, {
        isRunActive: () => false,
      });

      expect(merged).toHaveLength(2);
      expect(merged.some((entry) => entry.metadata?.[PENDING_SCHEDULED_TASK_RUN_FLAG])).toBe(false);
    });

    test('isRunActive 只放行还在飞的 run', () => {
      const authoritative = [userEntry('历史'), assistantEntry('回复')];
      const local = [
        userEntry('历史'),
        assistantEntry('回复'),
        pendingWithRunKey('在飞的', 'cron:a:run:live'),
        pendingWithRunKey('已收口的', 'cron:b:run:dead'),
      ];

      const merged = mergePendingScheduledTaskRunEntries(authoritative, local, {
        isRunActive: (runKey) => runKey === 'cron:a:run:live',
      });

      expect(merged.map((entry) => entry.text)).toEqual(['历史', '在飞的', '回复']);
    });

    test('isRunActive 对无 runKey 的 pending（判不出归属）不放行', () => {
      const merged = mergePendingScheduledTaskRunEntries(
        [userEntry('历史'), assistantEntry('回复')],
        [userEntry('历史'), assistantEntry('回复'), pendingEntry('无主条')],
        { isRunActive: (runKey) => runKey != null },
      );

      expect(merged).toHaveLength(2);
    });
  });
});

describe('tail collection', () => {
  test('pending 条不进 local-only tail', () => {
    const authoritative = [userEntry('上一轮'), assistantEntry('上一轮的回复')];
    const local = [...authoritative, pendingEntry('今天的任务'), assistantEntry('本轮结果')];

    const tail = collectLocalOnlyTailEntries(authoritative, local);
    expect(tail.map((entry) => entry.text)).toEqual(['本轮结果']);
  });

  test('findTailAlignment 在只有 assistant 前缀错位时仍能对上前缀', () => {
    const alignment = findTailAlignment(
      [assistantEntry('孤儿'), userEntry('问题'), assistantEntry('答案')],
      [userEntry('问题'), assistantEntry('答案')],
    );
    expect(alignment).toEqual({ localIdx: 1, authIdx: 0 });
  });
});

/**
 * 2026-11-19 歌曲分享 2bd592a8 现场（诊断包「微信 主对话框.zip」）：
 * 微信投递失败（对方 48h 未说话、上下文过期）的两轮 cron 产出只写进本地
 * （CronHistorySync 带 `openclawCronRunSessionKey`），引擎 IM transcript 里
 * 没有这一轮。后面成功轮落在尾部、权威能对上，`collectLocalOnlyTailEntries`
 * 第一步就 break，夹在中间的两条失败轮正文被 16:40:25 的
 * `full replace local: 7 → auth: 4` 整窗抹掉 —— 用户看到「执行成功、运行历史
 * 有内容、对话框里什么都没有」。
 */
describe('本地独有 cron 轮条目保护（投递失败轮正文不被 full replace 抹掉）', () => {
  const cronRunKey = 'cron:21e110af:run:36d5c362';

  const cronRunEntry = (
    text: string,
    timestamp: number,
    role: 'user' | 'assistant' = 'assistant',
  ): ReconciledConversationEntry => ({
    role,
    text,
    timestamp,
    metadata: { [OpenClawCronRunMetadataKey.SessionKey]: cronRunKey },
  });

  const stamped = (
    entry: ReconciledConversationEntry,
    timestamp: number,
  ): ReconciledConversationEntry => ({ ...entry, timestamp });

  test('夹在中间、尾部能对上的失败轮条目会被捞出来', () => {
    const authoritative = [
      stamped(userEntry('你干嘛呢'), 500),
      stamped(assistantEntry('《后来》'), 1500),
      stamped(assistantEntry('刚才在查你那个歌曲分享定时任务…'), 1600),
      stamped(assistantEntry('《晴天》'), 2500),
      stamped(assistantEntry('《起风了》'), 3500),
    ];
    const local = [
      stamped(userEntry('你干嘛呢'), 500),
      cronRunEntry('《漂洋过海来看你》', 700),
      cronRunEntry('《小幸运》', 900),
      ...authoritative.slice(1),
    ];

    // 原有尾部口径捞不到（尾部能对上，第一步就 break）。
    expect(collectLocalOnlyTailEntries(authoritative, local)).toEqual([]);

    const collected = collectLocalOnlyCronRunEntries(authoritative, local);
    expect(collected.map((entry) => entry.text)).toEqual(['《漂洋过海来看你》', '《小幸运》']);
  });

  test('无 cron run 标记的本地独有条不在此保护（仍走尾部口径，防僵尸条抖动）', () => {
    const authoritative = [stamped(userEntry('问题'), 500), stamped(assistantEntry('答案'), 1500)];
    const local = [
      stamped(userEntry('问题'), 500),
      assistantEntry('没有标记的本地独有条'),
      stamped(assistantEntry('答案'), 1500),
    ];

    expect(collectLocalOnlyCronRunEntries(authoritative, local)).toEqual([]);
  });

  test('merge 按落库时间插回原位，不改变权威顺序、不重复', () => {
    const authoritative = [
      stamped(userEntry('你干嘛呢'), 500),
      stamped(assistantEntry('《后来》'), 1500),
      stamped(assistantEntry('《晴天》'), 2500),
    ];
    const local = [
      stamped(userEntry('你干嘛呢'), 500),
      cronRunEntry('《漂洋过海来看你》', 700),
      cronRunEntry('《小幸运》', 900),
      ...authoritative.slice(1),
    ];

    const merged = mergeLocalOnlyCronRunEntries(authoritative, local, authoritative);
    expect(merged.map((entry) => entry.text)).toEqual([
      '你干嘛呢',
      '《漂洋过海来看你》',
      '《小幸运》',
      '《后来》',
      '《晴天》',
    ]);
    // 幂等：已在结果里的条目不会重复插入。
    expect(mergeLocalOnlyCronRunEntries(merged, local, authoritative)).toEqual(merged);
  });

  test('容忍判据把这些结构性差异算作已同步，避免每轮重写抖动', () => {
    const authoritative = [
      stamped(userEntry('你干嘛呢'), 500),
      stamped(assistantEntry('《后来》'), 1500),
    ];
    const withCronRun = [
      stamped(userEntry('你干嘛呢'), 500),
      cronRunEntry('《漂洋过海来看你》', 700),
      stamped(assistantEntry('《后来》'), 1500),
    ];
    expect(isInSyncToleratingCronWakeAndLocalTail(withCronRun, authoritative)).toBe(true);

    // 同样的差异但没有 cron run 标记 → 不支持，交回原替换路径。
    const withoutMark = [
      stamped(userEntry('你干嘛呢'), 500),
      stamped(assistantEntry('《漂洋过海来看你》'), 700),
      stamped(assistantEntry('《后来》'), 1500),
    ];
    expect(isInSyncToleratingCronWakeAndLocalTail(withoutMark, authoritative)).toBe(false);
  });
});

/**
 * 对齐判据必须认「本地裸提示词 pending 条 ≡ 引擎 [cron:…] 回灌条」。
 * 2026-11-05 实机（诊断包 969d0d7b）：会话 975 次 reconcile 里 633 次 full
 * replace + 593 次 tail replace，11:12:20 一秒内 3 次替换、3 次 renderer 重载
 * —— 用户看到的就是钉钉私聊界面频繁抖动闪烁。根因正是对齐拿 role+text 严格
 * === 比对，pending 条永远对不上回灌条，对齐点退到 -1，每轮 poll 都重写整段
 * 历史再触发 reloadActive。
 */
describe('findTailAlignment 认 cron 包装等价', () => {
  test('本地 pending 裸提示词对上引擎回灌条，对齐点不再退到 -1', () => {
    const alignment = findTailAlignment(
      [userEntry('上一问'), assistantEntry('上一答'), pendingEntry('每日英语学习'), assistantEntry('今天的学习内容…')],
      [userEntry(cronWrapped('每日英语学习')), assistantEntry('今天的学习内容…')],
    );
    expect(alignment).toEqual({ localIdx: 2, authIdx: 0 });
  });

  test('等价只认带 pending 标记的本地条：普通 user 消息不与回灌条互通', () => {
    const alignment = findTailAlignment(
      [userEntry('你好'), assistantEntry('答')],
      [userEntry(cronWrapped('你好')), assistantEntry('答')],
    );
    // 没有 pending 标记就没有宽松比对的依据 —— 两边正文确实不是同一条。
    expect(alignment).toBeNull();
  });

  test('存量混合态（pending 正文已是引擎包装全文）也能对上', () => {
    // 2026-11-05 之前 findCronRunHistoryLocalIndexMatch 曾把 pending 条正文覆盖
    // 成 4945 字包装全文；存量数据修不回来，等价判据得两向都认。
    const alignment = findTailAlignment(
      [pendingEntry(cronWrapped('你好')), assistantEntry('答')],
      [userEntry(cronWrapped('你好')), assistantEntry('答')],
    );
    expect(alignment).toEqual({ localIdx: 0, authIdx: 0 });
  });

  test('isSameReconciledEntryWithCronWrapper 对 pending ≡ 回灌条返回 true', () => {
    expect(isSameReconciledEntryWithCronWrapper(
      pendingEntry('你好'),
      userEntry(cronWrapped('你好')),
    )).toBe(true);
    // 正文不同又不构成回灌覆盖 → 不等价。
    expect(isSameReconciledEntryWithCronWrapper(
      pendingEntry('你好'),
      userEntry('别的消息'),
    )).toBe(false);
  });

  test('对上之后是稳态：同一输入再对齐仍是 tail in sync 的前缀', () => {
    // mergePendingScheduledTaskRunEntries 把权威条原地换成裸提示词之后，
    // 下一轮 poll 的快路径与尾部比对都必须判「已同步」，抖动链就此收敛。
    const local = [
      userEntry('上一问'),
      assistantEntry('上一答'),
      pendingEntry('每日英语学习'),
      assistantEntry('今天的学习内容…'),
    ];
    const authoritative = [
      userEntry('上一问'),
      assistantEntry('上一答'),
      userEntry(cronWrapped('每日英语学习')),
      assistantEntry('今天的学习内容…'),
    ];
    expect(local.every((entry, idx) =>
      isSameReconciledEntryWithCronWrapper(entry, authoritative[idx]),
    )).toBe(true);
  });
});

/**
 * 2026-11-11 本机现场（微信私聊 / job 955dccb3「娱乐新闻推荐」/ 会话 26c9acfb）：
 * 手动触发后马上退出应用，重进看到「失败 · 2m · 这一轮没有跑完」，可微信会话里
 * 一条报错都没有。
 *
 * 日志时序钉死病根：
 *   18:31:46.370  surfaced cron task message up front（唤醒条落库）
 *   18:31:49.827  [Reconcile] full replace — local: 11 → auth: 10 alignIdx: -1
 *                 （3 秒后唤醒条就被整段替换抹掉）
 *   18:33:59.171  interrupted-run reconcile: no wake message in the run window;
 *                 skipping（闸③ 找不到唤醒条，直接早退）
 *
 * 为什么唤醒条会被抹：引擎的 cron `started` 事件**不带 runId**，sessionKey 又
 * 是 legacy `cron:<jobId>` 写法（无 `:run:` 段）—— resolveOpenClawCronRunHistoryKey
 * 两条路都拿不到 runId，pending 条 metadata 里因此没有 openclawCronRunSessionKey。
 * 旧实现 isRunActive 对 runKey=null 一律返回 false，这条**正在飞的**唤醒条就被
 * 当成僵尸条丢掉。
 */
describe('runKey 缺席的 pending（2026-11-11 微信现场）', () => {
  const pendingWithoutRunKey = (text: string, timestamp?: number): ReconciledConversationEntry => ({
    role: 'user',
    text,
    ...(timestamp !== undefined ? { timestamp } : {}),
    metadata: { [PENDING_SCHEDULED_TASK_RUN_FLAG]: true },
  });

  test('runKey 为 null 时回调拿到 timestamp，可据此判活', () => {
    const seen: Array<{ runKey: string | null; timestamp: number | undefined }> = [];
    const authoritative = [userEntry('历史'), assistantEntry('回复')];
    const local = [
      userEntry('历史'),
      assistantEntry('回复'),
      pendingWithoutRunKey('每天推荐2个热度最高的娱乐新闻给我', 1_000),
    ];

    const merged = mergePendingScheduledTaskRunEntries(authoritative, local, {
      isRunActive: (runKey, timestamp) => {
        seen.push({ runKey, timestamp });
        return true;
      },
    });

    expect(seen).toHaveLength(1);
    expect(seen[0].runKey).toBeNull();
    expect(seen[0].timestamp).toBe(1_000);
    // 判活 → 插回最后一条 assistant 之前。
    expect(merged.map((entry) => entry.text)).toEqual([
      '历史',
      '每天推荐2个热度最高的娱乐新闻给我',
      '回复',
    ]);
  });

  test('runKey 为 null 且判不活跃 → 照旧收敛（不养僵尸）', () => {
    const authoritative = [userEntry('历史'), assistantEntry('回复')];
    const local = [
      userEntry('历史'),
      assistantEntry('回复'),
      pendingWithoutRunKey('早已结束的任务', 1_000),
    ];

    const merged = mergePendingScheduledTaskRunEntries(authoritative, local, {
      isRunActive: () => false,
    });

    expect(merged).toHaveLength(2);
  });
});

/**
 * 2026-11-12 钉钉私聊现场（诊断包 b697a64e，job 3e2624f6「英语学习」每 15 分钟一轮）：
 *
 * 17:36:30 [Reconcile] full replace — local: 100 → auth: 43, alignIdx: -1。
 * 本地 = 网关权威 43 条 + 4 条唤醒条（17:00/17:15/17:30/17:35 各轮 app surface
 * 的任务提示词，权威 IM transcript 里永远没有）→ user 锚匹配全灭 → 对齐 -1
 * → full replace 把唤醒条整批洗掉 → assistant/system 失去 user 分轮，
 * buildConversationTurns 归并进同一个 orphan turn 堆成一块。
 *
 * 17:45 之后每 10 秒：full replace — local: 44 → auth: 43, alignIdx: 0,
 * preservedLocalTail: 1 —— 剩下一条本地独有的半截 thinking 条让长度恒差 1，
 * 每轮 poll 整窗重写（当天 25 次 full replace）。
 *
 * 判稳口径：滤掉唤醒条 + 剥掉本地独有尾部后与权威逐条全等 → 已经同步，
 * 不再重写。job 3e2624f6「英语学习」每 15 分钟一轮。
 */
describe('isInSyncToleratingCronWakeAndLocalTail（2026-11-12 钉钉私聊现场）', () => {
  test('本地 = 权威 + 唤醒条（run 已收口，b697a64e 17:36 洗条形态）→ 判稳', () => {
    const authoritative = [
      userEntry('10:14 的 IM 用户消息'),
      assistantEntry('10:30 第四十二期正文'),
    ];
    const local = [
      userEntry('10:14 的 IM 用户消息'),
      pendingEntry('英语学习提示词（17:00 轮）'),
      assistantEntry('10:30 第四十二期正文'),
    ];

    expect(isInSyncToleratingCronWakeAndLocalTail(local, authoritative)).toBe(true);
  });

  test('唤醒条夹在多轮之间 + 本地独有 thinking 尾巴 → 判稳（洗条 + 10 秒风暴双形态）', () => {
    const authoritative = [
      userEntry('10:14 的 IM 用户消息'),
      assistantEntry('10:30 第四十二期正文'),
      assistantEntry('17:36 第四十三期正文'),
    ];
    const local = [
      userEntry('10:14 的 IM 用户消息'),
      pendingEntry('英语学习提示词（17:00 轮）'),
      pendingEntry('英语学习提示词（17:15 轮）'),
      assistantEntry('10:30 第四十二期正文'),
      pendingEntry('英语学习提示词（17:35 轮）'),
      assistantEntry('17:36 第四十三期正文'),
      // 17:45 轮 run 死后留下的半截思维链条目：isFinal 永远 false。
      { role: 'assistant', text: 'Let me check the latest…', metadata: { isThinking: true } },
    ];

    expect(isInSyncToleratingCronWakeAndLocalTail(local, authoritative)).toBe(true);
  });

  test('权威有本地缺的新条（真分歧）→ 不判稳，交回替换路径', () => {
    const authoritative = [
      assistantEntry('10:30 正文'),
      assistantEntry('17:36 新投递（本地还没落库）'),
    ];
    const local = [
      assistantEntry('10:30 正文'),
      pendingEntry('17:35 轮提示词'),
    ];

    expect(isInSyncToleratingCronWakeAndLocalTail(local, authoritative)).toBe(false);
  });

  test('本地比权威多老前缀（bounded 窗口）→ 不判稳，走 tail replace 保前缀', () => {
    const authoritative = [
      userEntry('窗口内的 user'),
      assistantEntry('窗口内的回复'),
    ];
    const local = [
      userEntry('滚出窗口的老消息'),
      assistantEntry('滚出窗口的老回复'),
      userEntry('窗口内的 user'),
      assistantEntry('窗口内的回复'),
    ];

    expect(isInSyncToleratingCronWakeAndLocalTail(local, authoritative)).toBe(false);
  });

  test('权威为空 → 不判稳（保持旧早退语义）', () => {
    expect(isInSyncToleratingCronWakeAndLocalTail([userEntry('本地')], [])).toBe(false);
  });

  test('本地 = 权威（完全相等）→ 判稳', () => {
    const entries = [userEntry('问'), assistantEntry('答')];
    expect(isInSyncToleratingCronWakeAndLocalTail(entries, entries)).toBe(true);
  });

  test('独有尾部条恰与权威某条同文时不误剥（剥尾遇到权威全集内的文本即停）', () => {
    const authoritative = [
      assistantEntry('投递正文'),
      assistantEntry('新的投递正文'),
    ];
    const local = [
      assistantEntry('投递正文'),
      // 这条与权威第 1 条同文：剥尾循环会在这里停住，core 长度对不上 → 不判稳。
      assistantEntry('投递正文'),
    ];

    expect(isInSyncToleratingCronWakeAndLocalTail(local, authoritative)).toBe(false);
  });
});
