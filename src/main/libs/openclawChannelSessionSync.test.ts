import { expect, test, vi } from 'vitest';

import { DeliveryMode } from '../../scheduledTask/constants';
import {
  buildChannelDisplayName,
  buildManagedSessionKey,
  DEFAULT_MANAGED_AGENT_ID,
  isCronSessionKey,
  isHeartbeatWakeChannelKey,
  isManagedSessionKey,
  OpenClawChannelSessionSync,
  parseChannelSessionKey,
  parseManagedSessionKey,
  resolveEngineSessionKey,
} from './openclawChannelSessionSync';

function createSync() {
  return new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: () => null,
      createSession: () => {
        throw new Error('createSession should not be called in this test');
      },
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/tmp',
  });
}

test('parseManagedSessionKey handles raw local session keys', () => {
  expect(parseManagedSessionKey('lobsterai:abc-123')).toEqual({
    agentId: null,
    sessionId: 'abc-123',
  });
});

test('parseManagedSessionKey handles canonical local session keys', () => {
  expect(parseManagedSessionKey('agent:main:lobsterai:abc-123')).toEqual({
    agentId: 'main',
    sessionId: 'abc-123',
  });
});

test('buildManagedSessionKey emits canonical local session keys', () => {
  expect(
    buildManagedSessionKey('abc-123'),
  ).toBe(`agent:${DEFAULT_MANAGED_AGENT_ID}:lobsterai:abc-123`);
  expect(
    buildManagedSessionKey('abc-123', 'secondary'),
  ).toBe('agent:secondary:lobsterai:abc-123');
});

test('resolveEngineSessionKey replaces keys the engine cannot route', () => {
  // Agent-scoped keys (managed / cron / dashboard) are routable — keep as-is.
  expect(resolveEngineSessionKey('abc-123', 'main', 'agent:main:lobsterai:abc-123')).toBe(
    'agent:main:lobsterai:abc-123',
  );
  expect(resolveEngineSessionKey('abc-123', 'main', 'agent:main:dashboard:child-1')).toBe(
    'agent:main:dashboard:child-1',
  );
  // Bare uuid from the legacy `claude_session_id` column must be rebuilt.
  expect(resolveEngineSessionKey('abc-123', 'main', '5e7e7ccc-e7d9-4b43-a607-8a87aed271ef')).toBe(
    'agent:main:lobsterai:abc-123',
  );
  expect(resolveEngineSessionKey('abc-123', 'secondary', 'cron:job-1')).toBe(
    'agent:secondary:lobsterai:abc-123',
  );
  // Null / blank / missing agent id all fall back to the managed default.
  expect(resolveEngineSessionKey('abc-123', null, null)).toBe(
    `agent:${DEFAULT_MANAGED_AGENT_ID}:lobsterai:abc-123`,
  );
  expect(resolveEngineSessionKey('abc-123', '   ', '  ')).toBe(
    `agent:${DEFAULT_MANAGED_AGENT_ID}:lobsterai:abc-123`,
  );
});

test('parseChannelSessionKey ignores managed local session keys', () => {
  expect(parseChannelSessionKey('lobsterai:abc-123')).toBe(null);
  expect(parseChannelSessionKey('agent:main:lobsterai:abc-123')).toBe(null);
});

test('channel sync does not treat managed local session keys as channel sessions', () => {
  const sync = createSync();

  expect(isManagedSessionKey('agent:main:lobsterai:abc-123')).toBe(true);
  expect(sync.isChannelSessionKey('agent:main:lobsterai:abc-123')).toBe(false);
  expect(sync.resolveOrCreateSession('agent:main:lobsterai:abc-123')).toBe(null);
  expect(sync.resolveOrCreateMainAgentSession('agent:main:lobsterai:abc-123')).toBe(null);
});

test('channel sync still recognizes real channel session keys', () => {
  const sync = createSync();

  expect(parseChannelSessionKey('agent:main:feishu:dm:ou_123')).toEqual({
    platform: 'feishu',
    conversationId: 'dm:ou_123',
  });
  expect(sync.isChannelSessionKey('agent:main:main')).toBe(true);
});

test('parseChannelSessionKey rejects keys whose peer id is the channel name itself', () => {
  // 2026-10-13 客户机实证：模型在定时任务里自己调 message 工具往钉钉发，引擎拿渠道名
  // 兜底填进 peerId 并真的投递出去（引擎的 message 闸门只校验「有没有传 target」，
  // 不校验目标是不是真实会话）。这类 key 每投递一次就让 Sidebar 多出一对空会话。
  expect(parseChannelSessionKey('agent:main:dingtalk-connector:group:dingtalk')).toBe(null);
  expect(parseChannelSessionKey('agent:main:dingtalk-connector:default:direct:dingtalk')).toBe(null);
  expect(parseChannelSessionKey('agent:main:dingtalk-connector:group:dingtalk-connector')).toBe(null);
  // 别把渠道别名当垃圾漏掉：wecom 的别名是 wecom-openclaw-plugin。
  expect(parseChannelSessionKey('agent:main:wecom-openclaw-plugin:group:wecom-openclaw-plugin')).toBe(null);

  // 真实钉钉私聊必须照旧：peerId 是真实 userId，不是渠道名。
  expect(parseChannelSessionKey(
    'agent:main:dingtalk-connector:bfefa552:direct:060600286821508330',
  )).toEqual({
    platform: 'dingtalk',
    conversationId: 'bfefa552:direct:060600286821508330',
  });
});

test('channel sync does not create sessions for channel-name placeholder targets', () => {
  const sync = createSync();

  expect(sync.isChannelSessionKey('agent:main:dingtalk-connector:group:dingtalk')).toBe(false);
  expect(sync.resolveOrCreateSession('agent:main:dingtalk-connector:group:dingtalk')).toBe(null);
  expect(sync.resolveOrCreateSession(
    'agent:main:dingtalk-connector:default:direct:dingtalk',
  )).toBe(null);
});

test('channel sync recognizes OpenClaw cron run-scoped session keys', () => {
  const sync = createSync();

  expect(isCronSessionKey('cron:daily-monitor')).toBe(true);
  expect(isCronSessionKey('agent:ops:cron:daily-monitor')).toBe(true);
  expect(isCronSessionKey('agent:ops:cron:daily-monitor:run:run-1')).toBe(true);
  expect(sync.isChannelSessionKey('agent:ops:cron:daily-monitor:run:run-1')).toBe(true);
  expect(isCronSessionKey('agent:ops:slack:cron:daily-monitor:run:run-1')).toBe(false);
});

test('channel sync reuses one local session for run-scoped cron session keys', () => {
  let nextId = 0;
  const createSession = vi.fn((
    title: string,
    cwd: string,
    systemPrompt: string,
    executionMode: 'local',
    activeSkillIds: string[],
    agentId: string,
  ) => ({
    id: `cron-session-${++nextId}`,
    title,
    claudeSessionId: null,
    scheduledTaskId: null,
    status: 'idle' as const,
    pinned: false,
    cwd,
    systemPrompt,
    modelOverride: '',
    executionMode,
    activeSkillIds,
    agentId,
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  }));
  const getDefaultCwd = vi.fn((agentId?: string) => `/repo/${agentId || 'main'}`);
  const resolveJobName = vi.fn((jobId: string) =>
    jobId === 'daily-monitor' ? 'Daily Monitor' : null,
  );
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: () => null,
      createSession,
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd,
    resolveJobName,
  });

  expect(sync.resolveSession('agent:ops:cron:daily-monitor:run:probe')).toBeNull();
  expect(sync.resolveOrCreateCronSession('agent:ops:cron:daily-monitor:run:run-1')).toBe('cron-session-1');
  expect(sync.resolveOrCreateCronSession('agent:ops:cron:daily-monitor:run:run-2')).toBe('cron-session-1');
  expect(sync.resolveOrCreateCronSession('agent:ops:cron:daily-monitor')).toBe('cron-session-1');
  expect(sync.resolveSession('agent:ops:cron:daily-monitor:run:run-3')).toBe('cron-session-1');

  expect(createSession).toHaveBeenCalledTimes(1);
  expect(createSession).toHaveBeenCalledWith(
    expect.stringContaining('Daily Monitor'),
    '/repo/ops',
    '',
    'local',
    [],
    'ops',
    '',
    { scheduledTaskId: 'daily-monitor' },
  );
  expect(getDefaultCwd).toHaveBeenCalledWith('ops');
  expect(resolveJobName).toHaveBeenCalledWith('daily-monitor');

  const internalState = sync as unknown as {
    syncedSessionKeys: Map<string, string>;
    rejectedKeys: Set<string>;
  };
  expect(Array.from(internalState.syncedSessionKeys.entries())).toEqual([
    // 键是 cacheKey（已按 jobId 归一），不是原始 sessionKey ——
    // legacy `cron:<jobId>` 与 agent `agent:<aid>:cron:<jobId>:run:<rid>` 共享这一条。
    ['cron:daily-monitor', 'cron-session-1'],
  ]);
  expect(internalState.rejectedKeys.size).toBe(0);
});

test('rebindCronSession 把该 job 的所有写法都指到新会话，缓存转冷后也不退回', () => {
  const sessionRecord = (id: string) => ({
    id,
    title: '[定时] Daily Monitor',
    claudeSessionId: null,
    scheduledTaskId: 'daily-monitor',
    status: 'completed' as const,
    pinned: false,
    cwd: '/tmp',
    systemPrompt: '',
    modelOverride: '',
    executionMode: 'local' as const,
    activeSkillIds: [],
    agentId: 'main',
    messages: [],
    messagesOffset: 0,
    totalMessages: 0,
    createdAt: 1,
    updatedAt: 1,
  });
  const getSessionIdByScheduledTaskId = vi.fn(() => 'old-cron-session');
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: (id: string) => sessionRecord(id),
      getSessionIdByScheduledTaskId,
      updateSession: () => {},
      createSession: () => {
        throw new Error('createSession should not be called in this test');
      },
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/tmp',
  });

  // 引擎对同一个 job 会同时用两种写法广播事件，两种都得先认到旧会话。
  expect(sync.resolveOrCreateCronSession('cron:daily-monitor')).toBe('old-cron-session');
  expect(sync.resolveOrCreateCronSession('agent:ops:cron:daily-monitor:run:run-1'))
    .toBe('old-cron-session');

  sync.rebindCronSession('daily-monitor', 'new-cron-session');

  expect(sync.resolveOrCreateCronSession('cron:daily-monitor')).toBe('new-cron-session');
  expect(sync.resolveOrCreateCronSession('agent:ops:cron:daily-monitor:run:run-2'))
    .toBe('new-cron-session');

  const internalState = sync as unknown as {
    syncedSessionKeys: Map<string, string>;
    rejectedKeys: Set<string>;
  };
  // 所有写法都清掉、只留规范那一条 —— 残留任何一种写法，下一次事件仍会被引回旧会话。
  expect(Array.from(internalState.syncedSessionKeys.entries())).toEqual([
    ['cron:daily-monitor', 'new-cron-session'],
  ]);
  expect(internalState.rejectedKeys.size).toBe(0);

  // 缓存转冷（重启 / clearCache）后解析只能走库。库那一层由
  // coworkStore.rebindScheduledTaskSession 负责，这里模拟它已经改过。
  sync.clearCache();
  getSessionIdByScheduledTaskId.mockReturnValue('new-cron-session');
  expect(sync.resolveOrCreateCronSession('cron:daily-monitor')).toBe('new-cron-session');
});

test('channel sync reuses a persisted scheduled task session after restart', () => {
  const getSessionIdByScheduledTaskId = vi.fn(() => 'persisted-cron-session');
  const getSession = vi.fn(() => ({
    id: 'persisted-cron-session',
    title: '[Cron] Daily Monitor',
    claudeSessionId: null,
    scheduledTaskId: 'daily-monitor',
    status: 'completed' as const,
    pinned: false,
    cwd: '/repo/old',
    systemPrompt: '',
    modelOverride: '',
    executionMode: 'local' as const,
    activeSkillIds: [],
    agentId: 'ops',
    messages: [],
    messagesOffset: 0,
    totalMessages: 0,
    createdAt: 1,
    updatedAt: 1,
  }));
  const updateSession = vi.fn();
  const createSession = vi.fn(() => {
    throw new Error('createSession should not be called for a persisted scheduled task session');
  });
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession,
      getSessionIdByScheduledTaskId,
      updateSession,
      createSession,
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/repo/ops',
  });

  expect(sync.resolveOrCreateCronSession('agent:ops:cron:daily-monitor:run:run-1')).toBe(
    'persisted-cron-session',
  );
  expect(sync.resolveOrCreateCronSession('agent:ops:cron:daily-monitor:run:run-2')).toBe(
    'persisted-cron-session',
  );
  expect(getSessionIdByScheduledTaskId).toHaveBeenCalledTimes(1);
  expect(getSessionIdByScheduledTaskId).toHaveBeenCalledWith('daily-monitor', 'ops');
  expect(getSession).toHaveBeenCalledWith('persisted-cron-session', 0);
  // [2026-11-20 方案 A] 复用不再纠正 cwd（单向泵拆除）：/repo/old 原样保留。
  expect(updateSession).not.toHaveBeenCalled();
  expect(createSession).not.toHaveBeenCalled();
});

test('channel sync replaces a stale persisted scheduled task lookup', () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const createSession = vi.fn(() => ({ id: 'replacement-cron-session' }));
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: () => null,
      getSessionIdByScheduledTaskId: () => 'deleted-cron-session',
      createSession,
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/repo/ops',
    resolveJobName: () => 'Daily Monitor',
  });

  try {
    expect(sync.resolveOrCreateCronSession('agent:ops:cron:daily-monitor:run:run-1'))
      .toBe('replacement-cron-session');
    expect(createSession).toHaveBeenCalledWith(
      expect.stringContaining('Daily Monitor'),
      '/repo/ops',
      '',
      'local',
      [],
      'ops',
      '',
      { scheduledTaskId: 'daily-monitor' },
    );
    expect(warnSpy).toHaveBeenCalledWith(
      '[ChannelSessionSync] ignored stale persisted cron session lookup:',
      expect.objectContaining({ sessionId: 'deleted-cron-session' }),
    );
  } finally {
    warnSpy.mockRestore();
  }
});

test('channel sync resolves the conversation record for a delivery target', () => {
  const knownSessions = new Set(['weixin-live', 'feishu-live']);
  const mappings = [
    {
      imConversationId: 'weixin-bot-1:direct:wxid_zhangsan@im.wechat',
      platform: 'weixin',
      coworkSessionId: 'weixin-live',
      agentId: 'main',
      openClawSessionKey:
        'agent:main:openclaw-weixin:weixin-bot-1:direct:wxid_zhangsan@im.wechat',
      createdAt: 1,
      lastActiveAt: 3,
    },
    {
      // Stale mapping from a replaced bot account without a session key.
      imConversationId: 'direct:wxid_zhangsan@im.wechat',
      platform: 'weixin',
      coworkSessionId: 'weixin-old',
      agentId: 'main',
      createdAt: 1,
      lastActiveAt: 2,
    },
    {
      imConversationId: 'd1d2f8d1:direct:ou_c167',
      platform: 'feishu',
      coworkSessionId: 'feishu-live',
      agentId: 'main',
      openClawSessionKey: 'agent:main:feishu:d1d2f8d1:direct:ou_c167',
      createdAt: 1,
      lastActiveAt: 1,
    },
  ];
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: (id: string) => (knownSessions.has(id) ? { id } : null),
      createSession: () => {
        throw new Error('createSession should not be called in this test');
      },
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
      listSessionMappings: (platform: string) =>
        mappings.filter(m => m.platform === platform),
    },
    getDefaultCwd: () => '/tmp',
  });

  // Delivery targets keep the channel-native casing; mappings are lowercase.
  expect(
    sync.resolveConversationByDeliveryTarget(
      'openclaw-weixin',
      'WxId_ZhangSan@im.wechat',
      'weixin-bot-1',
    ),
  ).toEqual({
    sessionId: 'weixin-live',
    sessionKey:
      'agent:main:openclaw-weixin:weixin-bot-1:direct:wxid_zhangsan@im.wechat',
  });

  expect(sync.resolveConversationByDeliveryTarget('feishu', 'ou_c167')).toEqual({
    sessionId: 'feishu-live',
    sessionKey: 'agent:main:feishu:d1d2f8d1:direct:ou_c167',
  });

  // Unknown peers and unknown channels resolve to nothing.
  expect(sync.resolveConversationByDeliveryTarget('feishu', 'ou_unknown')).toBe(null);
  expect(sync.resolveConversationByDeliveryTarget('not-a-channel', 'ou_c167')).toBe(null);
});

test('channel sync resolves account-less group delivery target by selected bot binding', () => {
  const knownSessions = new Set(['feishu-main-group', 'feishu-bound-group']);
  const mappings = [
    {
      imConversationId: 'group:oc_zhangsan_group',
      platform: 'feishu',
      coworkSessionId: 'feishu-main-group',
      agentId: 'main',
      openClawSessionKey: 'agent:main:feishu:group:oc_zhangsan_group',
      createdAt: 1,
      lastActiveAt: 3,
    },
    {
      imConversationId: 'group:oc_zhangsan_group',
      platform: 'feishu',
      coworkSessionId: 'feishu-bound-group',
      agentId: 'agent-feishu-bot-1',
      openClawSessionKey:
        'agent:agent-feishu-bot-1:feishu:group:oc_zhangsan_group',
      createdAt: 1,
      lastActiveAt: 2,
    },
  ];
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: (id: string) => (knownSessions.has(id) ? { id } : null),
      createSession: () => {
        throw new Error('createSession should not be called in this test');
      },
    },
    imStore: {
      getSessionMapping: () => null,
      getIMSettings: () => ({
        platformAgentBindings: {
          'feishu:feishu-bot-1': 'agent-feishu-bot-1',
        },
      }),
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
      listSessionMappings: (platform: string) =>
        mappings.filter(m => m.platform === platform),
    },
    getDefaultCwd: () => '/tmp',
  });

  expect(
    sync.resolveConversationByDeliveryTarget(
      'feishu',
      'oc_zhangsan_group',
      'feishu-bot-1',
    ),
  ).toEqual({
    sessionId: 'feishu-bound-group',
    sessionKey: 'agent:agent-feishu-bot-1:feishu:group:oc_zhangsan_group',
  });
});

test('channel sync resolves Feishu group delivery mirrors as separate direct conversations', () => {
  const createSession = vi.fn((
    title: string,
    cwd: string,
    systemPrompt: string,
    executionMode: 'local',
    activeSkillIds: string[],
    agentId: string,
  ) => ({
    id: 'feishu-mirror-direct',
    title,
    claudeSessionId: null,
    status: 'idle' as const,
    pinned: false,
    cwd,
    systemPrompt,
    modelOverride: '',
    executionMode,
    activeSkillIds,
    agentId,
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  }));
  const createSessionMapping = vi.fn();
  const updateSessionOpenClawSessionKey = vi.fn();
  const updateSessionLastActive = vi.fn();
  const mappings = [
    {
      imConversationId: 'group:oc_zhangsan_group',
      platform: 'feishu',
      coworkSessionId: 'feishu-bound-group',
      agentId: 'agent-feishu-bot-1',
      openClawSessionKey:
        'agent:agent-feishu-bot-1:feishu:group:oc_zhangsan_group',
      createdAt: 1,
      lastActiveAt: 2,
    },
  ];
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: (id: string) => (id === 'feishu-bound-group' ? { id } : null),
      createSession,
    },
    imStore: {
      getSessionMappingByOpenClawSessionKey: (sessionKey: string) =>
        mappings.find(m => m.openClawSessionKey === sessionKey) ?? null,
      getSessionMapping: (conversationId: string, platform: string, agentId?: string) =>
        mappings.find(m =>
          m.imConversationId === conversationId &&
          m.platform === platform &&
          (!agentId || m.agentId === agentId),
        ) ?? null,
      updateSessionOpenClawSessionKey,
      updateSessionLastActive,
      deleteSessionMapping: () => {},
      createSessionMapping,
      listSessionMappings: (platform: string) =>
        mappings.filter(m => m.platform === platform),
    },
    getDefaultCwd: () => '/tmp/agent-feishu-bot-1',
  });

  const directMirrorKey = 'agent:agent-feishu-bot-1:feishu:feishu-bot-1:direct:oc_zhangsan_group';
  expect(
    sync.resolveOrCreateConversationForDeliveryMirror(
      'feishu',
      'oc_zhangsan_group',
      'feishu-bot-1',
      'agent-feishu-bot-1',
    ),
  ).toEqual({
    sessionId: 'feishu-mirror-direct',
    sessionKey: directMirrorKey,
  });
  expect(createSession).toHaveBeenCalledWith(
    expect.any(String),
    '/tmp/agent-feishu-bot-1',
    '',
    'local',
    [],
    'agent-feishu-bot-1',
  );
  expect(createSessionMapping).toHaveBeenCalledWith(
    'feishu-bot-1:direct:oc_zhangsan_group',
    'feishu',
    'feishu-mirror-direct',
    'agent-feishu-bot-1',
    directMirrorKey,
  );
  expect(updateSessionOpenClawSessionKey).not.toHaveBeenCalled();
  expect(updateSessionLastActive).not.toHaveBeenCalled();
});

test('channel sync keeps non-Feishu delivery mirror resolution unchanged', () => {
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: (id: string) => (id === 'weixin-live' ? { id } : null),
      createSession: () => {
        throw new Error('createSession should not be called in this test');
      },
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
      listSessionMappings: () => [{
        imConversationId: 'weixin-bot-1:direct:wxid_zhangsan@im.wechat',
        platform: 'weixin',
        coworkSessionId: 'weixin-live',
        agentId: 'main',
        openClawSessionKey:
          'agent:main:openclaw-weixin:weixin-bot-1:direct:wxid_zhangsan@im.wechat',
        createdAt: 1,
        lastActiveAt: 1,
      }],
    },
    getDefaultCwd: () => '/tmp',
  });

  expect(
    sync.resolveOrCreateConversationForDeliveryMirror(
      'openclaw-weixin',
      'WxId_ZhangSan@im.wechat',
      'weixin-bot-1',
      'main',
    ),
  ).toEqual({
    sessionId: 'weixin-live',
    sessionKey:
      'agent:main:openclaw-weixin:weixin-bot-1:direct:wxid_zhangsan@im.wechat',
  });
});

test('channel sync suppresses local cron sessions for IM-announce jobs', () => {
  let nextId = 0;
  const createSession = vi.fn((
    title: string,
    cwd: string,
    systemPrompt: string,
    executionMode: 'local',
    activeSkillIds: string[],
    agentId: string,
  ) => ({
    id: `cron-session-${++nextId}`,
    title,
    claudeSessionId: null,
    scheduledTaskId: null,
    status: 'idle' as const,
    pinned: false,
    cwd,
    systemPrompt,
    modelOverride: '',
    executionMode,
    activeSkillIds,
    agentId,
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  }));
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: () => null,
      createSession,
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/repo/main',
    resolveJobName: () => 'WeChat brief',
    resolveJobDelivery: (jobId: string) => {
      if (jobId === 'wx-job') {
        return { mode: DeliveryMode.Announce, channel: 'openclaw-weixin' };
      }
      if (jobId === 'last-job') {
        return { mode: DeliveryMode.Announce, channel: 'last' };
      }
      if (jobId === 'plain-job') {
        return { mode: DeliveryMode.None };
      }
      return null;
    },
  });

  // IM-announce jobs deliver into the IM conversation record instead.
  expect(sync.resolveOrCreateCronSession('agent:main:cron:wx-job:run:run-1')).toBe(null);
  expect(createSession).not.toHaveBeenCalled();

  // Non-IM announce targets and delivery-less jobs keep their local session.
  expect(sync.resolveOrCreateCronSession('agent:main:cron:last-job:run:run-1')).toBe(
    'cron-session-1',
  );
  expect(sync.resolveOrCreateCronSession('agent:main:cron:plain-job:run:run-1')).toBe(
    'cron-session-2',
  );
  // Jobs the cache hasn't learned about yet (before the first poll) get no local
  // session either: routing is unknown, and a session created on that guess is
  // never renamed — it stays stuck on a "[定时] <jobId 前 8 位>" title that names
  // no task the user can recognize. The next poll resolves it.
  expect(sync.resolveOrCreateCronSession('agent:main:cron:unknown-job:run:run-1')).toBe(null);
});

// 场景（2026-09-28 用户报障）：科技早报的投递是 announce → 钉钉，结果落进一个 IM
// 会话。那个会话自己不属于这个任务（scheduled_task_id 必须留空，否则侧边栏把它
// 当任务会话渲染、丢掉钉钉图标），可用户在钉钉里看的就是它 —— 输入框底部要显示
// 任务真正在跑的模型，否则「消息里跑 deepseek、底部写着 Auto」照旧对不上。所以
// 归属那一刻顺手把任务 id 记下来。
test('IM-announce cron run records which task the IM session is carrying', () => {
  const setSessionAttributedTaskId = vi.fn();
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: (id: string) => (id === 'dingtalk-live' ? { id } : null),
      createSession: () => {
        throw new Error('the IM conversation already exists; createSession should not be called');
      },
      setSessionAttributedTaskId,
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
      // 真实的钉钉私聊映射（2026-09-28 实机）：账号 49f7dd23 下的 peer
      // 300249264926180255，正是任务的 delivery.to。
      listSessionMappings: () => [{
        imConversationId: '49f7dd23:direct:300249264926180255',
        platform: 'dingtalk',
        coworkSessionId: 'dingtalk-live',
        agentId: 'main',
        openClawSessionKey:
          'agent:main:dingtalk-connector:49f7dd23:direct:300249264926180255',
        createdAt: 1,
        lastActiveAt: 1,
      }],
    },
    getDefaultCwd: () => '/tmp',
    resolveJobDelivery: () => ({
      mode: DeliveryMode.Announce,
      channel: 'dingtalk-connector',
      to: '300249264926180255',
      accountId: '49f7dd23',
    }),
  });

  // 这一轮的事件归到用户真正在看的那个 IM 会话，而不是另建一个本地 "[定时]" 会话
  // —— createSession 的替身是抛错的，真建了这里就炸。
  expect(sync.resolveOrCreateCronSession('agent:main:cron:keji-job:run:run-1'))
    .toBe('dingtalk-live');
  // 同时把任务 id 记在那个会话上，界面才知道该显示哪个模型。
  expect(setSessionAttributedTaskId).toHaveBeenCalledWith('dingtalk-live', 'keji-job');
});

// 场景：投递路由要等轮询缓存热了才查得到。缓存冷的头几轮，announce→IM 的任务会
// 被当成「判不出投递目标」而先建出一个本地 "[定时]" 会话；缓存热了之后必须把那条
// 绑定摘掉 —— IM 分支不写 syncedSessionKeys，不摘的话陈旧绑定会一直活着，等下一次
// 「判不出 IM」的调用翻出来用。2026-09-27 22:32 实测就是这个漏：started 事件归属
// fadf60a7（IM 私聊），3 秒后同一个 run 的 finished 事件归属 f26561a6（本地
// "[定时]"），一份科技早报正文落了两个会话，看起来像「两个对话都执行了」。
test('channel sync drops the stale local cron binding once the job is known to announce to IM', () => {
  let nextId = 0;
  const createSession = vi.fn((
    title: string,
    cwd: string,
    systemPrompt: string,
    executionMode: 'local',
    activeSkillIds: string[],
    agentId: string,
  ) => ({
    id: `cron-session-${++nextId}`,
    title,
    claudeSessionId: null,
    scheduledTaskId: null,
    status: 'idle' as const,
    pinned: false,
    cwd,
    systemPrompt,
    modelOverride: '',
    executionMode,
    activeSkillIds,
    agentId,
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  }));
  // 投递路由的三个阶段：轮询还没跑过（未知）→ 第一轮落地（本地投递）→ 任务改成
  // 播报到 IM。2026-09-27 22:32 那个漏就出在第二阶段建出来的会话上：同一份正文
  // 后来在两个会话各落一次，看起来像「两个对话都执行了」。
  let deliveryPhase: 'unknown' | 'local' | 'im' = 'unknown';
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: () => null,
      createSession,
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/repo/main',
    resolveJobName: () => 'Tech brief',
    resolveJobDelivery: (jobId: string) => {
      if (jobId !== 'tech-brief') return null;
      if (deliveryPhase === 'unknown') return null;
      if (deliveryPhase === 'local') return { mode: DeliveryMode.None };
      return { mode: DeliveryMode.Announce, channel: 'openclaw-weixin' };
    },
  });

  // 1. 缓存冷：投递路由还判不出来，**不建** —— 宁可这一轮空着，也不赌一个可能被
  //    误建的本地壳（标题写一次就定死，误建出来就永远和任务名对不上）。
  //    轮询是恢复路径，下一轮自然会重试。
  expect(sync.resolveOrCreateCronSession('cron:tech-brief')).toBe(null);
  expect(createSession).not.toHaveBeenCalled();

  // 2. 第一轮轮询落地，确认是本地投递：建本地 "[定时]" 会话，这是正常形态。
  deliveryPhase = 'local';
  expect(sync.resolveOrCreateCronSession('cron:tech-brief')).toBe('cron-session-1');

  // 3. 任务改成播报到 IM：不再建，并把第 2 步那条陈旧绑定摘掉。
  deliveryPhase = 'im';
  expect(sync.resolveOrCreateCronSession('cron:tech-brief')).toBe(null);

  const internalState = sync as unknown as { syncedSessionKeys: Map<string, string> };
  expect(internalState.syncedSessionKeys.has('cron:tech-brief')).toBe(false);
});

// 同一个任务名下有多条本地 "[定时]" 会话时（冷缓存窗口反复误建留下的），只有最近
// 那条会被复用，其余是永远清不掉的死壳 —— getSessionIdByScheduledTaskId 只取
// ORDER BY created_at DESC LIMIT 1。2026-10-13 客户库里就有两组：「小妙招分享」
// 和「成语」各两条，taskId 完全相同，侧边栏看起来就是「一个任务两个对话」。
test('channel sync reclaims the extra local cron sessions of a job that keeps a local one', () => {
  const deleteSessions = vi.fn(() => []);
  const notifySessionsRemoved = vi.fn();
  const listSessionIdsByScheduledTaskId = vi.fn(() => ['live-session', 'stale-session']);
  const getSession = vi.fn((id: string) => ({
    id,
    title: '[定时] 小妙招分享',
    claudeSessionId: null,
    scheduledTaskId: 'fanout-job',
    status: 'idle' as const,
    pinned: false,
    cwd: '/repo/main',
    systemPrompt: '',
    modelOverride: '',
    executionMode: 'local' as const,
    activeSkillIds: [],
    agentId: 'main',
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  }));

  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession,
      createSession: () => {
        throw new Error('createSession should not be called: the job already has a session');
      },
      getSessionIdByScheduledTaskId: () => 'live-session',
      listSessionIdsByScheduledTaskId,
      deleteSessions,
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/repo/main',
    resolveJobName: () => '小妙招分享',
    resolveJobDelivery: () => ({ mode: DeliveryMode.None }),
    notifySessionsRemoved,
  });

  // 复用的还是最近那条；回收的只有死壳 —— 正在用的那条绝不能被删。
  expect(sync.resolveOrCreateCronSession('cron:fanout-job')).toBe('live-session');
  expect(listSessionIdsByScheduledTaskId).toHaveBeenCalledWith('fanout-job', 'main');
  expect(deleteSessions).toHaveBeenCalledWith(['stale-session']);
  // reclaim 是主进程发起的删除：不广播 cowork:sessions:changed 的话渲染侧
  // 侧边栏会留着死条目（2026-11-09 现场）。
  expect(notifySessionsRemoved).toHaveBeenCalledWith(['stale-session']);
});

// 正在跑的 run 不能被回收掉：下一轮还会往它写，界面会瞬间闪空。
test('channel sync keeps a reclaimable cron session that is still running', () => {
  const deleteSessions = vi.fn(() => []);
  const notifySessionsRemoved = vi.fn();
  const getSession = vi.fn((id: string) => ({
    id,
    title: '[定时] 小妙招分享',
    claudeSessionId: null,
    scheduledTaskId: 'fanout-job',
    status: (id === 'live-session' ? 'running' : 'idle') as 'running' | 'idle',
    pinned: false,
    cwd: '/repo/main',
    systemPrompt: '',
    modelOverride: '',
    executionMode: 'local' as const,
    activeSkillIds: [],
    agentId: 'main',
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  }));

  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession,
      createSession: () => {
        throw new Error('createSession should not be called: the job already has a session');
      },
      getSessionIdByScheduledTaskId: () => 'live-session',
      listSessionIdsByScheduledTaskId: () => ['live-session'],
      deleteSessions,
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/repo/main',
    resolveJobName: () => '小妙招分享',
    resolveJobDelivery: () => ({ mode: DeliveryMode.None }),
    notifySessionsRemoved,
  });

  expect(sync.resolveOrCreateCronSession('cron:fanout-job')).toBe('live-session');
  expect(deleteSessions).not.toHaveBeenCalled();
  // 没有回收就不得广播，否则渲染侧会误删还活着的会话条目。
  expect(notifySessionsRemoved).not.toHaveBeenCalled();
});

test('channel sync treats stale agent ids as non-current after platform binding changes', () => {
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: () => null,
      createSession: () => {
        throw new Error('createSession should not be called in this test');
      },
    },
    imStore: {
      getIMSettings: () => ({
        skillsEnabled: true,
        platformAgentBindings: {
          weixin: 'agent-2',
        },
      }),
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/tmp',
  });

  expect(sync.isCurrentBindingKey('agent:main:openclaw-weixin:bot-1:direct:user-1')).toBe(false);
  expect(sync.isCurrentBindingKey('agent:agent-2:openclaw-weixin:bot-1:direct:user-1')).toBe(true);
});

test('channel sync stores the real OpenClaw session key when creating a mapping', () => {
  const createSessionMapping = vi.fn();
  const getDefaultCwd = vi.fn((agentId?: string) => `/tmp/${agentId || 'fallback'}`);
  const createSession = vi.fn((
    title: string,
    cwd: string,
    systemPrompt: string,
    executionMode: 'local',
    activeSkillIds: string[],
    agentId: string,
  ) => ({
    id: 'cowork-1',
    title,
    claudeSessionId: null,
    status: 'idle' as const,
    pinned: false,
    cwd,
    systemPrompt,
    modelOverride: '',
    executionMode,
    activeSkillIds,
    agentId,
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  }));
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: () => null,
      createSession,
    },
    imStore: {
      getIMSettings: () => ({ skillsEnabled: true }),
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping,
    },
    getDefaultCwd,
  });

  const sessionKey = 'agent:main:feishu:dm:ou_123';

  expect(sync.resolveOrCreateSession(sessionKey)).toBe('cowork-1');
  expect(getDefaultCwd).toHaveBeenCalledWith('main');
  expect(createSession).toHaveBeenCalledWith(
    expect.any(String),
    '/tmp/main',
    '',
    'local',
    [],
    'main',
  );
  expect(createSessionMapping).toHaveBeenCalledWith(
    'dm:ou_123',
    'feishu',
    'cowork-1',
    'main',
    sessionKey,
  );
});

test('channel sync backfills the real OpenClaw session key for existing mappings', () => {
  const updateSessionOpenClawSessionKey = vi.fn();
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: () => ({
        id: 'cowork-1',
        title: '[Feishu] ou_123',
        claudeSessionId: null,
        status: 'idle',
        pinned: false,
        cwd: '/tmp',
        systemPrompt: '',
        modelOverride: '',
        executionMode: 'local',
        activeSkillIds: [],
        agentId: 'main',
        messages: [],
        createdAt: 1,
        updatedAt: 1,
      }),
      createSession: () => {
        throw new Error('createSession should not be called');
      },
    },
    imStore: {
      getIMSettings: () => ({ skillsEnabled: true }),
      getSessionMapping: () => ({
        imConversationId: 'dm:ou_123',
        platform: 'feishu',
        coworkSessionId: 'cowork-1',
        agentId: 'main',
        createdAt: 1,
        lastActiveAt: 1,
      }),
      updateSessionOpenClawSessionKey,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/tmp',
  });

  const sessionKey = 'agent:main:feishu:dm:ou_123';

  expect(sync.resolveOrCreateSession(sessionKey)).toBe('cowork-1');
  expect(updateSessionOpenClawSessionKey).toHaveBeenCalledWith('dm:ou_123', 'feishu', sessionKey, 'main');
});

// [2026-11-20 方案 A·单向泵拆除] 改 agent 默认目录不再改写已有 IM 会话的 cwd：
// 11-19 现场（微信会话 931e5b01 被 refresh 批量刷成 D:\test，清空后无人回刷，
// 死路径留库弹恢复窗）。现在复用已有会话必须原样保留其 cwd —— 目录真丢了由
// 恢复弹窗（渲染层）/ resolveTaskWorkingDirectory 静默回退（主进程）兜底。
test('channel sync reuses an existing mapping without touching its cwd', () => {
  const updateSession = vi.fn();
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: () => ({
        id: 'cowork-1',
        title: '[Feishu] ou_123',
        claudeSessionId: null,
        status: 'idle',
        pinned: false,
        cwd: '/tmp/old',
        systemPrompt: '',
        modelOverride: '',
        executionMode: 'local',
        activeSkillIds: [],
        agentId: 'writer',
        messages: [],
        createdAt: 1,
        updatedAt: 1,
      }),
      createSession: () => {
        throw new Error('createSession should not be called');
      },
      updateSession,
    },
    imStore: {
      getIMSettings: () => ({
        skillsEnabled: true,
        platformAgentBindings: {
          feishu: 'writer',
        },
      }),
      getSessionMapping: () => ({
        imConversationId: 'dm:ou_123',
        platform: 'feishu',
        coworkSessionId: 'cowork-1',
        agentId: 'writer',
        openClawSessionKey: 'agent:writer:feishu:dm:ou_123',
        createdAt: 1,
        lastActiveAt: 1,
      }),
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: (agentId?: string) => `/repo/${agentId || 'main'}`,
  });

  const sessionKey = 'agent:writer:feishu:dm:ou_123';

  expect(sync.resolveOrCreateSession(sessionKey)).toBe('cowork-1');
  expect(updateSession).not.toHaveBeenCalled();
});

test('channel sync creates separate local sessions for the same group under different agents', () => {
  let nextId = 0;
  const mappings: Array<{
    imConversationId: string;
    platform: 'feishu';
    coworkSessionId: string;
    agentId: string;
    openClawSessionKey?: string;
    createdAt: number;
    lastActiveAt: number;
  }> = [
    {
      imConversationId: 'group:oc_sanitized',
      platform: 'feishu',
      coworkSessionId: 'cowork-main',
      agentId: 'main',
      openClawSessionKey: 'agent:main:feishu:group:oc_sanitized',
      createdAt: 1,
      lastActiveAt: 1,
    },
  ];
  const createSession = vi.fn(((
    title: string,
    cwd: string,
    systemPrompt: string,
    executionMode: 'local',
    activeSkillIds: string[],
    agentId: string,
  ) => ({
    id: `cowork-${++nextId}`,
    title,
    claudeSessionId: null,
    status: 'idle' as const,
    pinned: false,
    cwd,
    systemPrompt,
    modelOverride: '',
    executionMode,
    activeSkillIds,
    agentId,
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  })));
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: (id: string) => (
        id === 'cowork-main'
          ? {
            id,
            title: '[Feishu] group:oc_sanitized',
            claudeSessionId: null,
            status: 'idle',
            pinned: false,
            cwd: '/repo/main',
            systemPrompt: '',
            modelOverride: '',
            executionMode: 'local',
            activeSkillIds: [],
            agentId: 'main',
            messages: [],
            createdAt: 1,
            updatedAt: 1,
          }
          : null
      ),
      createSession,
    },
    imStore: {
      getIMSettings: () => ({
        skillsEnabled: true,
        platformAgentBindings: {
          feishu: 'main',
        },
      }),
      getSessionMappingByOpenClawSessionKey: (sessionKey: string) =>
        mappings.find(mapping => mapping.openClawSessionKey === sessionKey) ?? null,
      getSessionMapping: (conversationId: string, platform: 'feishu', agentId?: string) =>
        mappings.find(mapping =>
          mapping.imConversationId === conversationId
          && mapping.platform === platform
          && (!agentId || mapping.agentId === agentId),
        ) ?? null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: (
        imConversationId: string,
        platform: 'feishu',
        coworkSessionId: string,
        agentId: string,
        openClawSessionKey: string,
      ) => {
        mappings.push({
          imConversationId,
          platform,
          coworkSessionId,
          agentId,
          openClawSessionKey,
          createdAt: 1,
          lastActiveAt: 1,
        });
      },
    },
    getDefaultCwd: (agentId?: string) => `/repo/${agentId || 'main'}`,
  });

  expect(sync.isCurrentBindingKey('agent:agent-2:feishu:group:oc_sanitized')).toBe(true);
  expect(sync.resolveOrCreateSession('agent:agent-2:feishu:group:oc_sanitized')).toBe('cowork-1');

  expect(createSession).toHaveBeenCalledWith(
    expect.any(String),
    '/repo/agent-2',
    '',
    'local',
    [],
    'agent-2',
  );
  expect(mappings).toEqual([
    expect.objectContaining({
      coworkSessionId: 'cowork-main',
      agentId: 'main',
      openClawSessionKey: 'agent:main:feishu:group:oc_sanitized',
    }),
    expect.objectContaining({
      coworkSessionId: 'cowork-1',
      agentId: 'agent-2',
      openClawSessionKey: 'agent:agent-2:feishu:group:oc_sanitized',
    }),
  ]);
});

// --- buildChannelDisplayName ---

test('buildChannelDisplayName strips email domain and removes direct prefix', () => {
  expect(buildChannelDisplayName('direct:alice@corp.example.com')).toBe('alice');
});

test('buildChannelDisplayName keeps group prefix', () => {
  expect(buildChannelDisplayName('group:zhangsan@popo.example.com')).toBe('group:zhangsan');
});

test('buildChannelDisplayName handles account:direct:peer format', () => {
  expect(buildChannelDisplayName('bot1:direct:zhangsan@corp.example.com')).toBe('zhangsan');
});

test('buildChannelDisplayName handles account:group:peer format', () => {
  expect(buildChannelDisplayName('bot1:group:lisi@popo.example.com')).toBe('group:lisi');
});

test('buildChannelDisplayName handles channel peerKind', () => {
  expect(buildChannelDisplayName('channel:room-abc')).toBe('ch:room-abc');
});

test('buildChannelDisplayName passes through plain ids', () => {
  expect(buildChannelDisplayName('123456789')).toBe('123456789');
});

test('buildChannelDisplayName passes through non-email conversationId without peerKind', () => {
  expect(buildChannelDisplayName('dm:ou_123')).toBe('dm:ou_123');
});

test('buildChannelDisplayName truncates long results to 20 chars', () => {
  const result = buildChannelDisplayName('direct:a_very_long_username_that_exceeds_limit@example.com');
  expect(result.length).toBeLessThanOrEqual(20);
  expect(result).toBe('a_very_long_username');
});

test('buildChannelDisplayName truncates long fallback ids to 20 chars', () => {
  const result = buildChannelDisplayName('abcdefghijklmnopqrstuvwxyz1234567890');
  expect(result.length).toBeLessThanOrEqual(20);
  // fallback uses slice(-20)
  expect(result).toBe('qrstuvwxyz1234567890');
});

// BUG-005：微信 direct 的 openid 是 28 位不可读 id，20 位截断无省略号提示，
// 用户读成「显示没显示全」。与钉钉同口径落「私聊」。
test('buildChannelDisplayName maps weixin direct openid to the 私聊 fallback', () => {
  expect(buildChannelDisplayName('direct:o9cq80xtkffxzppsulxyjjvxvu48', 'weixin')).toBe('私聊');
});

test('buildChannelDisplayName keeps platforms outside the fallback map unaffected', () => {
  // fallback 表按平台整体生效（微信的 direct peer 全是 openid，没有可读形态）；
  // 表外平台（如 feishu）的 direct peer 仍按原逻辑剥前缀显示。
  expect(buildChannelDisplayName('direct:alice@corp.example.com', 'feishu')).toBe('alice');
});

// 2026-11-11 本机现场（微信私聊 / job 955dccb3「娱乐新闻推荐」）：应用退出打断
// 在跑的 cron run，引擎侧 job.state 落 error（`cron: job interrupted by gateway
// restart`）、运行历史弹窗能拿到会话，可左侧列表一行报错都没有 —— reconcile 闸①
// 直接打 `no local session for the job; skipping` 早退了。
//
// 根因：findCronSessionIdByJobId 原先对「播报到 IM」的 job 一律返回 null。那条
// 取舍抄自 findExistingCronSessionId（「别给 IM 播报型任务另建本地 [定时] 壳」），
// 但这里查的是**已存在的会话**，播报型任务的结果恰恰落在 attributed 会话里 ——
// 那条就是用户在列表里盯着的行。
test('findCronSessionIdByJobId 对 IM 播报型任务回到 attributed 会话，不再一律 null', () => {
  const imSession = { id: 'weixin-live' };
  const localSession = { id: 'local-cron' };
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: (id: string) => (
        id === imSession.id ? imSession : id === localSession.id ? localSession : null
      ),
      // 本地 "[定时]" 型任务：scheduled_task_id 命中。
      getSessionIdByScheduledTaskId: (taskId: string) => (
        taskId === 'local-job' ? localSession.id : null
      ),
      // IM 播报型任务：结果写进 IM 会话，只记 attributed。
      getSessionIdByAttributedTaskId: (taskId: string) => (
        taskId === 'im-job' ? imSession.id : null
      ),
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/tmp',
    resolveJobDelivery: (jobId: string) => (
      jobId === 'im-job'
        ? {
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80@im.wechat',
          accountId: '57bf1451bd53-im-bot',
        }
        : { mode: DeliveryMode.None }
    ),
  });

  // 播报型任务：必须拿得到那条 IM 会话 —— reconcile 靠它落报错条、置 error。
  expect(sync.findCronSessionIdByJobId('im-job')).toBe(imSession.id);
  // 本地型任务照旧。
  expect(sync.findCronSessionIdByJobId('local-job')).toBe(localSession.id);
  // 两类都落空 → null（只读不建，不会凭空造会话）。
  expect(sync.findCronSessionIdByJobId('unknown-job')).toBeNull();
});

// 反面：attributed 会话已被回收（getSession 查不到）时仍然返回 null —— 宁缺勿错，
// 不能把报错条写进一条已经不存在的会话。
test('findCronSessionIdByJobId 对已回收的 attributed 会话返回 null', () => {
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: () => null,
      getSessionIdByScheduledTaskId: () => null,
      getSessionIdByAttributedTaskId: () => 'gone-session',
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/tmp',
    resolveJobDelivery: () => ({
      mode: DeliveryMode.Announce,
      channel: 'openclaw-weixin',
      to: 'o9cq80@im.wechat',
    }),
  });

  expect(sync.findCronSessionIdByJobId('im-job')).toBeNull();
});

// 2026-11-12 灰度包现场（生活妙招分享 / 每 5 分钟）：任务通知从「不通知」切到
// 微信、再切回「不通知」，每切一次左侧对话列表就多一条任务记录，旧的那条在
// DB 里已被 reclaim 删掉、点开 not found。根因：announce 分支把该 job 名下本地
// 「[定时]」会话全删（包括「不通知」时期的正主），切回后复用查询落空只能新建。
// 修法：announce 期间正主**休眠保留**（事件照旧只归 IM 会话），切回后原对话续写。
test('渠道来回切换时本地任务会话休眠保留、切回不通知后原对话续写', () => {
  const createSession = vi.fn(() => {
    throw new Error('切换渠道绝不允许新建任务会话');
  });
  const deleteSessions = vi.fn(() => []);
  const notifySessionsRemoved = vi.fn();
  const setSessionAttributedTaskId = vi.fn();
  const localSession = {
    id: 'cron-live',
    title: '[定时] 生活妙招分享',
    claudeSessionId: null,
    scheduledTaskId: 'tips-job',
    status: 'idle' as const,
    pinned: false,
    cwd: '/repo/main',
    systemPrompt: '',
    modelOverride: '',
    executionMode: 'local' as const,
    activeSkillIds: [],
    agentId: 'main',
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  };
  const weixinSession = { id: 'weixin-live' };
  let deliveryPhase: 'none' | 'announce' = 'none';

  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: (id: string, _depth?: number) => (
        id === localSession.id ? localSession
          : id === weixinSession.id ? weixinSession
            : null
      ),
      createSession,
      getSessionIdByScheduledTaskId: (taskId: string) => (
        taskId === 'tips-job' ? localSession.id : null
      ),
      listSessionIdsByScheduledTaskId: () => [localSession.id],
      deleteSessions,
      setSessionAttributedTaskId,
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
      listSessionMappings: () => [{
        imConversationId: '57bf1451bd53-im-bot:direct:o9cq80@im.wechat',
        platform: 'weixin',
        coworkSessionId: weixinSession.id,
        agentId: 'main',
        openClawSessionKey:
          'agent:main:openclaw-weixin:57bf1451bd53-im-bot:direct:o9cq80@im.wechat',
        createdAt: 1,
        lastActiveAt: 1,
      }],
    },
    getDefaultCwd: () => '/repo/main',
    resolveJobName: () => '生活妙招分享',
    resolveJobDelivery: () => (
      deliveryPhase === 'announce'
        ? {
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80@im.wechat',
          accountId: '57bf1451bd53-im-bot',
        }
        : { mode: DeliveryMode.None }
    ),
    notifySessionsRemoved,
  });

  // 1. 不通知时期：事件落到本地任务会话（既有行为）。
  expect(sync.resolveOrCreateCronSession('agent:main:cron:tips-job:run:r1')).toBe(localSession.id);

  // 2. 切到微信播报：这一轮归属 IM 会话（既有行为不变）……
  deliveryPhase = 'announce';
  expect(sync.resolveOrCreateCronSession('agent:main:cron:tips-job:run:r2')).toBe(weixinSession.id);
  expect(setSessionAttributedTaskId).toHaveBeenCalledWith(weixinSession.id, 'tips-job');
  // ……但本地任务会话必须休眠保留，不能被回收 —— 这是「每切一次多一条记录」的病根。
  expect(deleteSessions).not.toHaveBeenCalled();
  expect(notifySessionsRemoved).not.toHaveBeenCalled();

  // 3. 切回不通知：复用最开始那条本地会话续写，而不是新建。
  deliveryPhase = 'none';
  expect(sync.resolveOrCreateCronSession('agent:main:cron:tips-job:run:r3')).toBe(localSession.id);
  expect(createSession).not.toHaveBeenCalled();
  expect(deleteSessions).not.toHaveBeenCalled();
});

// announce 分支的回收从「全删」改成「保最近一条」之后，多余死壳仍要清掉：
// 冷缓存窗口反复误建留下的旧壳（2026-10-13 现象）不能借这次修复还魂。
test('IM 播报期回收只清多余死壳，保留最近那条休眠会话', () => {
  const deleteSessions = vi.fn(() => []);
  const notifySessionsRemoved = vi.fn();
  const getSession = vi.fn((id: string) => ({
    id,
    title: '[定时] 生活妙招分享',
    claudeSessionId: null,
    scheduledTaskId: 'tips-job',
    status: 'idle' as const,
    pinned: false,
    cwd: '/repo/main',
    systemPrompt: '',
    modelOverride: '',
    executionMode: 'local' as const,
    activeSkillIds: [],
    agentId: 'main',
    messages: [],
    createdAt: id === 'stale-shell' ? 0 : 1,
    updatedAt: 1,
  }));

  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession,
      createSession: () => {
        throw new Error('announce 期不该新建本地会话');
      },
      getSessionIdByScheduledTaskId: () => 'cron-live',
      listSessionIdsByScheduledTaskId: () => ['cron-live', 'stale-shell'],
      deleteSessions,
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/repo/main',
    resolveJobDelivery: () => ({
      mode: DeliveryMode.Announce,
      channel: 'openclaw-weixin',
      // 不带 to：resolveImDeliverySession 解析不出 IM 会话返回 null，
      // 正好把测试聚焦在「回收保留了谁」上。
    }),
    notifySessionsRemoved,
  });

  expect(sync.resolveOrCreateCronSession('agent:main:cron:tips-job:run:r1')).toBeNull();
  // 死壳被清，正主保留。
  expect(deleteSessions).toHaveBeenCalledWith(['stale-shell']);
  expect(deleteSessions).not.toHaveBeenCalledWith(['cron-live']);
  expect(deleteSessions).not.toHaveBeenCalledWith(['cron-live', 'stale-shell']);
  expect(notifySessionsRemoved).toHaveBeenCalledWith(['stale-shell']);
});

// 休眠保留之后，「announce 型 job 名下有本地会话」不再是空集 —— 归属查询必须
// 投递感知：announce 期 attributed（用户正盯着的 IM 会话）优先，休眠壳只做兜底；
// 不通知期正主优先，上一段播报期留下的 attributed 残留不能抢归属。
test('findCronSessionIdByJobId 在本地会话休眠保留后按投递形态排序归属', () => {
  const imSession = { id: 'weixin-live' };
  const localSession = { id: 'cron-live' };
  let deliveryPhase: 'none' | 'announce' = 'announce';

  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: (id: string) => (
        id === imSession.id ? imSession : id === localSession.id ? localSession : null
      ),
      // 两种归属同时存在（休眠壳 + IM 归属）。
      getSessionIdByScheduledTaskId: () => localSession.id,
      getSessionIdByAttributedTaskId: () => imSession.id,
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/tmp',
    resolveJobDelivery: () => (
      deliveryPhase === 'announce'
        ? {
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80@im.wechat',
          accountId: '57bf1451bd53-im-bot',
        }
        : { mode: DeliveryMode.None }
    ),
  });

  // 播报期：错误/打断对账要落进用户盯着的 IM 会话，不是休眠壳。
  expect(sync.findCronSessionIdByJobId('tips-job')).toBe(imSession.id);
  // 切回不通知：正主接回归属，IM 那条 attributed 是残留，不能抢。
  deliveryPhase = 'none';
  expect(sync.findCronSessionIdByJobId('tips-job')).toBe(localSession.id);
});

// --- 引擎占位账号（default）会话键 ---

/**
 * 2026-11-17 现场（任务 21e110af「歌曲分享」，用户 zskjyxgs）：定时任务的
 * delivery 不带 accountId，引擎造投递镜像路由键时把空账号兜底成
 * DEFAULT_ACCOUNT_ID（`default`），gateway 里就多出
 * `agent:main:openclaw-weixin:default:direct:<peer>` 这条会话。应用侧若照常
 * 建壳，左侧同一个人会冒出「[微信] 私聊」第 2、第 3 条，且后续每轮投递都往
 * 最新那条里写。这里钉住：占位账号键只能归并到 peer 的已有会话。
 */
test('channel sync maps engine placeholder-account weixin keys onto the peer conversation', () => {
  const peer = 'o9cq80xtkffxzppsulxyijvxvu48@im.wechat';
  const mappings = [
    {
      imConversationId: `108e2f3d7b4b-im-bot:direct:${peer}`,
      platform: 'weixin' as const,
      coworkSessionId: 'cowork-weixin',
      agentId: 'main',
      openClawSessionKey: `agent:main:openclaw-weixin:108e2f3d7b4b-im-bot:direct:${peer}`,
      createdAt: 1,
      lastActiveAt: 2,
    },
  ];
  const createSession = vi.fn();
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: (id: string) => (id === 'cowork-weixin'
        ? {
          id,
          title: '[微信] 私聊',
          claudeSessionId: null,
          status: 'idle' as const,
          pinned: false,
          cwd: '/tmp',
          systemPrompt: '',
          modelOverride: '',
          executionMode: 'local',
          activeSkillIds: [],
          agentId: 'main',
          messages: [],
          createdAt: 1,
          updatedAt: 1,
        }
        : null),
      createSession,
    },
    imStore: {
      getIMSettings: () => ({ skillsEnabled: true, platformAgentBindings: {} }),
      getSessionMapping: () => null,
      listSessionMappings: () => mappings,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/tmp',
  });

  const placeholderKey = `agent:main:openclaw-weixin:default:direct:${peer}`;
  expect(sync.isChannelSessionKey(placeholderKey)).toBe(true);
  expect(sync.resolveOrCreateSession(placeholderKey)).toBe('cowork-weixin');
  expect(sync.resolveSession(placeholderKey)).toBe('cowork-weixin');
  expect(createSession).not.toHaveBeenCalled();
});

test('channel sync skips engine placeholder-account weixin keys without a real conversation', () => {
  const createSession = vi.fn();
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: () => null,
      createSession,
    },
    imStore: {
      getIMSettings: () => ({ skillsEnabled: true, platformAgentBindings: {} }),
      getSessionMapping: () => null,
      listSessionMappings: () => [],
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/tmp',
  });

  const placeholderKey = 'agent:main:openclaw-weixin:default:direct:o9cq80@im.wechat';
  expect(sync.resolveOrCreateSession(placeholderKey)).toBe(null);
  expect(createSession).not.toHaveBeenCalled();
});

/**
 * 微信重扫码换绑（2026-11-17 现场）：插件按同一 userId 删掉旧 bot 账号，旧
 * 账号名下的会话再也收不到消息。新账号与同一 peer 的会话若照常新建，左侧就会
 * 多出一条「[微信] 私聊」，用户看到「旧对话不再继续」。这里钉住接管逻辑。
 */
function makeWeixinRebindSync(options: {
  mappings: Array<Record<string, unknown>>;
  liveAccountIds: string[];
}) {
  const createSession = vi.fn();
  const createSessionMapping = vi.fn();
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: (id: string) => (id === 'cowork-old'
        ? {
          id,
          title: '[微信] 私聊',
          claudeSessionId: null,
          status: 'idle' as const,
          pinned: false,
          cwd: '/tmp',
          systemPrompt: '',
          modelOverride: '',
          executionMode: 'local',
          activeSkillIds: [],
          agentId: 'main',
          messages: [],
          createdAt: 1,
          updatedAt: 1,
        }
        : null),
      createSession,
    },
    imStore: {
      getIMSettings: () => ({ skillsEnabled: true, platformAgentBindings: {} }),
      getSessionMapping: () => null,
      listSessionMappings: () => options.mappings,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping,
    },
    getDefaultCwd: () => '/tmp',
    isWeixinAccountLive: accountId => options.liveAccountIds.includes(accountId),
  });
  return { sync, createSession, createSessionMapping };
}

test('channel sync rebinds a dead weixin account conversation onto the new account', () => {
  const peer = 'o9cq80xtkffxzppsulxyijvxvu48@im.wechat';
  const { sync, createSession, createSessionMapping } = makeWeixinRebindSync({
    mappings: [
      {
        imConversationId: `373f6ccf35e6-im-bot:direct:${peer}`,
        platform: 'weixin',
        coworkSessionId: 'cowork-old',
        agentId: 'main',
        openClawSessionKey: `agent:main:openclaw-weixin:373f6ccf35e6-im-bot:direct:${peer}`,
        createdAt: 1,
        lastActiveAt: 1,
      },
    ],
    liveAccountIds: ['108e2f3d7b4b-im-bot'],
  });

  const sessionKey = `agent:main:openclaw-weixin:108e2f3d7b4b-im-bot:direct:${peer}`;
  expect(sync.resolveOrCreateSession(sessionKey)).toBe('cowork-old');
  expect(createSession).not.toHaveBeenCalled();
  expect(createSessionMapping).toHaveBeenCalledWith(
    `108e2f3d7b4b-im-bot:direct:${peer}`,
    'weixin',
    'cowork-old',
    'main',
    sessionKey,
  );
});

test('channel sync keeps separate conversations when both weixin accounts are live', () => {
  const peer = 'o9cq80xtkffxzppsulxyijvxvu48@im.wechat';
  const { sync, createSession, createSessionMapping } = makeWeixinRebindSync({
    mappings: [
      {
        imConversationId: `373f6ccf35e6-im-bot:direct:${peer}`,
        platform: 'weixin',
        coworkSessionId: 'cowork-old',
        agentId: 'main',
        openClawSessionKey: `agent:main:openclaw-weixin:373f6ccf35e6-im-bot:direct:${peer}`,
        createdAt: 1,
        lastActiveAt: 1,
      },
    ],
    liveAccountIds: ['373f6ccf35e6-im-bot', '108e2f3d7b4b-im-bot'],
  });
  // createSession 会抛错，说明走到了新建分支（本用例只关心不该接管）。
  createSession.mockImplementation(() => {
    throw new Error('createSession called');
  });

  expect(() => sync.resolveOrCreateSession(
    `agent:main:openclaw-weixin:108e2f3d7b4b-im-bot:direct:${peer}`,
  )).toThrow('createSession called');
  expect(createSessionMapping).not.toHaveBeenCalled();
});

// ─────────────────────────────────────────────────────────────────────────────
// 2026-11-19 微信 26ec8f9e 现场回归：引擎心跳唤醒键（渠道键 + `:heartbeat` 尾串）。
// 引擎 wake 触发在渠道会话键尾部拼 `:heartbeat` 跑内部轮询（heartbeat-runner-session.ts），
// 模型被要求回 NO_REPLY、final 无正文。客户端此前不认识这个后缀：整个尾串被并进
// conversationId → 建了一条用户可见的「[微信] 私聊」→ 空正文落「未收到有效回复」
// 假错误卡 → status=error 左侧红叉。三条闸 + 一条存量清理在此钉住。
// ─────────────────────────────────────────────────────────────────────────────

test('isHeartbeatWakeChannelKey matches engine heartbeat wake keys and nothing else', () => {
  const peer = 'o9cq80xtkffxzppsulxyijvxvu48@im.wechat';
  // 现场 16:32:07 的原样键。
  expect(isHeartbeatWakeChannelKey(
    `agent:main:openclaw-weixin:108e2f3d7b4b-im-bot:direct:${peer}:heartbeat`,
  )).toBe(true);
  // 引擎的 wake 嵌套重入会产生重复后缀（heartbeat-runner-session.ts 520 行）。
  expect(isHeartbeatWakeChannelKey(
    `agent:main:openclaw-weixin:108e2f3d7b4b-im-bot:direct:${peer}:heartbeat:heartbeat`,
  )).toBe(true);
  // 普通用户会话键不是心跳键 —— 这是消息还能正常落进正主会话的底线。
  expect(isHeartbeatWakeChannelKey(
    `agent:main:openclaw-weixin:108e2f3d7b4b-im-bot:direct:${peer}`,
  )).toBe(false);
  // 其他渠道同款。
  expect(isHeartbeatWakeChannelKey('agent:main:dingtalk-connector:befa:direct:0606002:heartbeat')).toBe(true);
  expect(isHeartbeatWakeChannelKey('agent:main:dingtalk-connector:befa:direct:0606002')).toBe(false);
  // 剥掉后缀不是渠道键的（managed / cron / 杂串）不判心跳 —— 交给各自的路径。
  expect(isHeartbeatWakeChannelKey('agent:main:lobsterai:abc-123:heartbeat')).toBe(false);
  expect(isHeartbeatWakeChannelKey('agent:main:cron:job-1:heartbeat')).toBe(false);
  // 用户真配置了以 :heartbeat 结尾的键（引擎 types.ts 警告的形态）：剥完仍是
  // 渠道键的按引擎口径属于新 base —— 但 conversationId 不可能长这样，负例钉住。
  expect(isHeartbeatWakeChannelKey('agent:main:main:heartbeat')).toBe(false);
  expect(isHeartbeatWakeChannelKey('')).toBe(false);
});

test('channel sync never creates a session for a heartbeat wake key', () => {
  const peer = 'o9cq80xtkffxzppsulxyijvxvu48@im.wechat';
  const createSession = vi.fn(() => {
    throw new Error('createSession must not be called for heartbeat wake keys');
  });
  const createSessionMapping = vi.fn();
  const sync = new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: () => null,
      createSession,
    },
    imStore: {
      getSessionMapping: () => null,
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      createSessionMapping,
    },
    getDefaultCwd: () => '/tmp',
  });

  const heartbeatKey = `agent:main:openclaw-weixin:108e2f3d7b4b-im-bot:direct:${peer}:heartbeat`;
  expect(sync.resolveOrCreateSession(heartbeatKey)).toBe(null);
  // 二次调用（缓存路径）同样拒绝。
  expect(sync.resolveOrCreateSession(heartbeatKey)).toBe(null);
  expect(createSessionMapping).not.toHaveBeenCalled();
  // 同会话的**正主键**不受影响：仍走原路径（这里解析不到映射 → createSession 抛错
  // 证明走到了新建分支，即没有被误伤）。
  expect(() => sync.resolveOrCreateSession(
    `agent:main:openclaw-weixin:108e2f3d7b4b-im-bot:direct:${peer}`,
  )).toThrow('createSession must not be called for heartbeat wake keys');
});

test('channel sync removes legacy heartbeat sessions and broadcasts on construction', () => {
  const peer = 'o9cq80xtkffxzppsulxyijvxvu48@im.wechat';
  const deleteSession = vi.fn();
  const deleteMappingByCowork = vi.fn();
  const notifySessionsRemoved = vi.fn();
  const realMapping = {
    imConversationId: `108e2f3d7b4b-im-bot:direct:${peer}`,
    platform: 'weixin',
    coworkSessionId: 'cowork-real',
    agentId: 'main',
    openClawSessionKey: `agent:main:openclaw-weixin:108e2f3d7b4b-im-bot:direct:${peer}`,
    createdAt: 1,
    lastActiveAt: 1,
  };
  const heartbeatMapping = {
    // 2026-11-19 现场落库原样：conversationId 尾部带 :heartbeat。
    imConversationId: `108e2f3d7b4b-im-bot:direct:${peer}:heartbeat`,
    platform: 'weixin',
    coworkSessionId: 'cowork-heartbeat-junk',
    agentId: 'main',
    openClawSessionKey: `agent:main:openclaw-weixin:108e2f3d7b4b-im-bot:direct:${peer}:heartbeat`,
    createdAt: 1,
    lastActiveAt: 2,
  };
  new OpenClawChannelSessionSync({
    coworkStore: {
      getSession: () => null,
      createSession: () => {
        throw new Error('createSession should not be called');
      },
      deleteSession,
    },
    imStore: {
      getSessionMapping: () => null,
      listSessionMappings: () => [heartbeatMapping, realMapping],
      updateSessionLastActive: () => {},
      deleteSessionMapping: () => {},
      deleteSessionMappingByCoworkSessionId: deleteMappingByCowork,
      createSessionMapping: () => {},
    },
    getDefaultCwd: () => '/tmp',
    notifySessionsRemoved,
  });

  // 假会话双腿删除 + 广播；真实会话一根汗毛不动。
  expect(deleteSession).toHaveBeenCalledWith('cowork-heartbeat-junk');
  expect(deleteMappingByCowork).toHaveBeenCalledWith('cowork-heartbeat-junk');
  expect(notifySessionsRemoved).toHaveBeenCalledWith(['cowork-heartbeat-junk']);
});
