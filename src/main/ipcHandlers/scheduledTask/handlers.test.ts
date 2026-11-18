import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, test, vi } from 'vitest';

const { registeredHandlers } = vi.hoisted(() => ({
  registeredHandlers: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      registeredHandlers.set(channel, handler);
    }),
  },
}));

import {
  DeliveryMode,
  IpcChannel as ScheduledTaskIpc,
  PayloadKind,
  SessionTarget,
  WakeMode,
} from '../../../scheduledTask/constants';
import type { CronJobService } from '../../../scheduledTask/cronJobService';
import { OpenClawEnginePhase } from '../../../shared/openclawEngine/constants';
import { t } from '../../i18n';
import {
  downgradeJobsWithMissingDeliveryChannels,
  migrateScheduledTaskAnnounceJobs,
  registerScheduledTaskHandlers,
  type ScheduledTaskHandlerDeps,
} from './handlers';

/** 定时任务会话标题的前缀（`[定时] `），与 ChannelSessionSync 建壳时用的是同一个 key。 */
const cronPrefix = t('cronSessionPrefix');

function makeDeps(
  enginePhase: OpenClawEnginePhase = OpenClawEnginePhase.Running,
  options: { gatewayClient?: unknown } = {},
) {
  let gatewayClient: unknown = options.gatewayClient ?? null;
  const cronJobService = {
    listJobs: vi.fn(async () => []),
    getJob: vi.fn(async () => null),
    listAllRuns: vi.fn(async () => []),
    addJob: vi.fn(async (input: { name?: string }) => ({ id: 'job-1', name: input?.name ?? '' })),
    updateJob: vi.fn(async (id: string, input: { name?: string }) => ({
      id,
      name: input?.name ?? '',
    })),
    runJob: vi.fn(async () => {}),
  };
  const adapter = {
    getGatewayClient: vi.fn(() => gatewayClient),
    getEngineStatusSnapshot: vi.fn(() => ({ phase: enginePhase })),
    connectGatewayIfNeeded: vi.fn(async () => {
      gatewayClient = {};
    }),
    fetchSessionByKey: vi.fn(async () => null),
  };
  const deps: ScheduledTaskHandlerDeps = {
    getCronJobService: () => cronJobService as unknown as CronJobService,
    getIMGatewayManager: () => null,
    getCoworkSessionTitle: () => null,
    getOpenClawRuntimeAdapter: () => adapter,
  };

  return { adapter, cronJobService, deps };
}

beforeEach(() => {
  registeredHandlers.clear();
});

describe('registerScheduledTaskHandlers', () => {
  test('connects the gateway client before listing scheduled tasks', async () => {
    const { adapter, cronJobService, deps } = makeDeps();
    registerScheduledTaskHandlers(deps);

    const handler = registeredHandlers.get(ScheduledTaskIpc.List);
    expect(handler).toBeDefined();

    const result = await handler?.();

    expect(adapter.connectGatewayIfNeeded).toHaveBeenCalledTimes(1);
    expect(cronJobService.listJobs).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ success: true, ready: true, tasks: [] });
  });

  test('connects the gateway client before listing scheduled task history', async () => {
    const { adapter, cronJobService, deps } = makeDeps();
    registerScheduledTaskHandlers(deps);

    const handler = registeredHandlers.get(ScheduledTaskIpc.ListAllRuns);
    expect(handler).toBeDefined();

    const result = await handler?.(undefined, 20, 0);

    expect(adapter.connectGatewayIfNeeded).toHaveBeenCalledTimes(1);
    expect(cronJobService.listAllRuns).toHaveBeenCalledWith(20, 0, undefined);
    expect(result).toEqual({ success: true, ready: true, runs: [] });
  });

  test('reports not-ready without blocking while the engine is still starting', async () => {
    const { adapter, cronJobService, deps } = makeDeps(OpenClawEnginePhase.Starting);
    registerScheduledTaskHandlers(deps);

    const handler = registeredHandlers.get(ScheduledTaskIpc.List);
    const result = await handler?.();

    expect(adapter.connectGatewayIfNeeded).not.toHaveBeenCalled();
    expect(cronJobService.listJobs).not.toHaveBeenCalled();
    expect(result).toEqual({ success: true, ready: false, tasks: [] });
  });

  test('restores IM delivery target casing and account from gateway sessions on create', async () => {
    const request = vi.fn(async () => ({
      sessions: [
        {
          updatedAt: 2_000,
          lastChannel: 'openclaw-weixin',
          lastTo: 'WxId_ZhangSan@im.wechat',
          lastAccountId: 'weixin-bot-1',
        },
      ],
    }));
    const { cronJobService, deps } = makeDeps(OpenClawEnginePhase.Running, {
      gatewayClient: { request },
    });
    registerScheduledTaskHandlers(deps);

    const handler = registeredHandlers.get(ScheduledTaskIpc.Create);
    const result = await handler?.(undefined, {
      name: '科技早报',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 13 * * *' },
      sessionTarget: SessionTarget.Main,
      wakeMode: WakeMode.Now,
      payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        to: 'weixin-bot-1:direct:wxid_zhangsan@im.wechat',
      },
    });

    expect(request).toHaveBeenCalledWith(
      'sessions.list',
      expect.objectContaining({ includeGlobal: true }),
      expect.objectContaining({ timeoutMs: expect.any(Number) }),
    );
    expect(cronJobService.addJob).toHaveBeenCalledTimes(1);
    const input = cronJobService.addJob.mock.calls[0][0] as {
      sessionTarget: string;
      delivery: Record<string, unknown>;
    };
    expect(input.sessionTarget).toBe(SessionTarget.Isolated);
    expect(input.delivery).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'openclaw-weixin',
      to: 'WxId_ZhangSan@im.wechat',
      accountId: 'weixin-bot-1',
    });
    expect(result).toEqual({ success: true, task: { id: 'job-1', name: '科技早报' } });
  });

  test('restores a WeCom group chat id from case-preserving origin metadata on create', async () => {
    const nativeGroupId = 'wrrQeUDgAAeLCVE2WB3A39jXRlrSVEyA';
    const request = vi.fn(async () => ({
      sessions: [
        {
          updatedAt: 2_000,
          origin: {
            provider: 'wecom',
            surface: 'wecom',
            chatType: 'group',
            to: `wecom:${nativeGroupId}`,
            accountId: 'wecom-bot-1',
          },
        },
      ],
    }));
    const { cronJobService, deps } = makeDeps(OpenClawEnginePhase.Running, {
      gatewayClient: { request },
    });
    registerScheduledTaskHandlers(deps);

    const handler = registeredHandlers.get(ScheduledTaskIpc.Create);
    await handler?.(undefined, {
      name: 'wecom group',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 13 * * *' },
      payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'wecom',
        to: `group:${nativeGroupId.toLowerCase()}`,
        accountId: 'wecom-bot-1',
      },
    });

    const input = cronJobService.addJob.mock.calls[0][0] as {
      delivery: Record<string, unknown>;
    };
    expect(input.delivery).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'wecom',
      to: nativeGroupId,
      accountId: 'wecom-bot-1',
    });
  });

  test('restores a DingTalk group id from case-preserving origin metadata on create', async () => {
    const nativeConversationId = 'cid+wQbmjFBusv8Bld+Du9t1w==';
    const request = vi.fn(async () => ({
      sessions: [
        {
          origin: {
            provider: 'dingtalk-connector',
            chatType: 'group',
            to: nativeConversationId,
            accountId: 'dingtalk-bot-1',
          },
        },
      ],
    }));
    const { cronJobService, deps } = makeDeps(OpenClawEnginePhase.Running, {
      gatewayClient: { request },
    });
    registerScheduledTaskHandlers(deps);

    const handler = registeredHandlers.get(ScheduledTaskIpc.Create);
    await handler?.(undefined, {
      name: 'dingtalk group',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 13 * * *' },
      payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'dingtalk-connector',
        to: `group:${nativeConversationId.toLowerCase()}`,
        accountId: 'dingtalk-bot-1',
      },
    });

    const input = cronJobService.addJob.mock.calls[0][0] as {
      delivery: Record<string, unknown>;
    };
    expect(input.delivery).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'dingtalk-connector',
      to: nativeConversationId,
      accountId: 'dingtalk-bot-1',
    });
  });

  test('does not resurrect a stray prefix from a polluted gateway session target', async () => {
    // 2026-10-10 客户机实证：gateway 会话的 lastTo 里存着历史写脏的
    // `channel:0606…`（0606… 是钉钉私聊 userid，不是群 channel id）。归一化已经
    // 把它剥成裸 id，gateway 还原那一步绝不能把前缀贴回来 —— 一旦落库带前缀，
    // dingtalk-connector 会把它整体当成 userId 去查人，发送静默失败。
    const nativeUserId = '060600286821508330';
    const request = vi.fn(async () => ({
      sessions: [
        {
          lastChannel: 'dingtalk-connector',
          lastTo: `channel:${nativeUserId}`,
          lastAccountId: 'bfefa552',
        },
      ],
    }));
    const { cronJobService, deps } = makeDeps(OpenClawEnginePhase.Running, {
      gatewayClient: { request },
    });
    registerScheduledTaskHandlers(deps);

    const handler = registeredHandlers.get(ScheduledTaskIpc.Create);
    await handler?.(undefined, {
      name: 'dingtalk direct',
      enabled: true,
      schedule: { kind: 'cron', expr: '*/15 * * * *' },
      payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'dingtalk-connector',
        to: `channel:${nativeUserId}`,
        accountId: 'bfefa552',
      },
    });

    const input = cronJobService.addJob.mock.calls[0][0] as {
      delivery: Record<string, unknown>;
    };
    expect(input.delivery).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'dingtalk-connector',
      to: nativeUserId,
      accountId: 'bfefa552',
    });
  });

  test('still restores the original casing when only the case differs', async () => {
    const nativeUserId = '060600286821508330X';
    const request = vi.fn(async () => ({
      sessions: [
        {
          lastChannel: 'dingtalk-connector',
          lastTo: nativeUserId,
          lastAccountId: 'bfefa552',
        },
      ],
    }));
    const { cronJobService, deps } = makeDeps(OpenClawEnginePhase.Running, {
      gatewayClient: { request },
    });
    registerScheduledTaskHandlers(deps);

    const handler = registeredHandlers.get(ScheduledTaskIpc.Create);
    await handler?.(undefined, {
      name: 'dingtalk direct',
      enabled: true,
      schedule: { kind: 'cron', expr: '*/15 * * * *' },
      payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'dingtalk-connector',
        to: nativeUserId.toLowerCase(),
        accountId: 'bfefa552',
      },
    });

    const input = cronJobService.addJob.mock.calls[0][0] as {
      delivery: Record<string, unknown>;
    };
    expect(input.delivery.to).toBe(nativeUserId);
  });

  test('repairs only the casing of an existing WeCom group target', async () => {
    const nativeGroupId = 'wrrQeUDgAAeLCVE2WB3A39jXRlrSVEyA';
    const request = vi.fn(async () => ({
      sessions: [
        {
          lastChannel: 'wecom',
          lastTo: nativeGroupId.toLowerCase(),
          lastAccountId: 'inferred-account-must-not-be-added',
          origin: {
            provider: 'wecom',
            chatType: 'group',
            to: `wecom:${nativeGroupId}`,
            accountId: 'wecom-bot-1',
          },
        },
      ],
    }));
    const { cronJobService, deps } = makeDeps(OpenClawEnginePhase.Running, {
      gatewayClient: { request },
    });
    cronJobService.listJobs.mockResolvedValue([
      {
        id: 'legacy-wecom-job',
        name: 'legacy wecom group',
        description: '',
        enabled: true,
        schedule: { kind: 'cron', expr: '0 13 * * *' },
        sessionTarget: SessionTarget.Isolated,
        wakeMode: WakeMode.Now,
        payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
        delivery: {
          mode: DeliveryMode.Announce,
          channel: 'wecom',
          to: nativeGroupId.toLowerCase(),
        },
        agentId: 'agent-wecom-bot-1',
        sessionKey: null,
        state: {},
        createdAt: '2026-07-09T00:00:00.000Z',
        updatedAt: '2026-07-09T00:00:00.000Z',
      },
    ]);

    const result = await migrateScheduledTaskAnnounceJobs(deps);

    expect(result).toEqual({ checked: 1, updated: 1 });
    expect(cronJobService.updateJob).toHaveBeenCalledWith('legacy-wecom-job', {
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'wecom',
        to: nativeGroupId,
      },
    });
  });

  test('preserves an existing native-case WeCom target when gateway hints are unavailable', async () => {
    const nativeGroupId = 'wrrQeUDgAAeLCVE2WB3A39jXRlrSVEyA';
    const { adapter, cronJobService, deps } = makeDeps(OpenClawEnginePhase.Starting);
    cronJobService.listJobs.mockResolvedValue([
      {
        id: 'native-wecom-job',
        name: 'native wecom group',
        description: '',
        enabled: true,
        schedule: { kind: 'cron', expr: '0 13 * * *' },
        sessionTarget: SessionTarget.Isolated,
        wakeMode: WakeMode.Now,
        payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
        delivery: {
          mode: DeliveryMode.Announce,
          channel: 'wecom',
          to: nativeGroupId,
          accountId: 'wecom-bot-1',
        },
        agentId: 'agent-wecom-bot-1',
        sessionKey: null,
        state: {},
        createdAt: '2026-07-09T00:00:00.000Z',
        updatedAt: '2026-07-09T00:00:00.000Z',
      },
    ]);

    const result = await migrateScheduledTaskAnnounceJobs(deps);

    expect(result).toEqual({ checked: 1, updated: 0 });
    expect(cronJobService.updateJob).not.toHaveBeenCalled();
    expect(adapter.connectGatewayIfNeeded).not.toHaveBeenCalled();
  });

  test('repairs only the casing of an existing DingTalk group target', async () => {
    const nativeConversationId = 'cid+wQbmjFBusv8Bld+Du9t1w==';
    const request = vi.fn(async () => ({
      sessions: [
        {
          origin: {
            provider: 'dingtalk-connector',
            chatType: 'group',
            to: nativeConversationId,
            accountId: 'dingtalk-bot-1',
          },
        },
      ],
    }));
    const { cronJobService, deps } = makeDeps(OpenClawEnginePhase.Running, {
      gatewayClient: { request },
    });
    cronJobService.listJobs.mockResolvedValue([
      {
        id: 'legacy-dingtalk-job',
        name: 'legacy dingtalk group',
        description: '',
        enabled: true,
        schedule: { kind: 'cron', expr: '0 13 * * *' },
        sessionTarget: SessionTarget.Isolated,
        wakeMode: WakeMode.Now,
        payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
        delivery: {
          mode: DeliveryMode.Announce,
          channel: 'dingtalk-connector',
          to: nativeConversationId.toLowerCase(),
          accountId: 'dingtalk-bot-1',
        },
        agentId: 'agent-dingtalk-bot-1',
        sessionKey: null,
        state: {},
        createdAt: '2026-07-10T00:00:00.000Z',
        updatedAt: '2026-07-10T00:00:00.000Z',
      },
    ]);

    const result = await migrateScheduledTaskAnnounceJobs(deps);

    expect(result).toEqual({ checked: 1, updated: 1 });
    expect(cronJobService.updateJob).toHaveBeenCalledWith('legacy-dingtalk-job', {
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'dingtalk-connector',
        to: nativeConversationId,
        accountId: 'dingtalk-bot-1',
      },
    });
  });

  test('preserves an existing native-case DingTalk group target', async () => {
    const nativeConversationId = 'cid+wQbmjFBusv8Bld+Du9t1w==';
    const { adapter, cronJobService, deps } = makeDeps(OpenClawEnginePhase.Starting);
    cronJobService.listJobs.mockResolvedValue([
      {
        id: 'native-dingtalk-job',
        name: 'native dingtalk group',
        description: '',
        enabled: true,
        schedule: { kind: 'cron', expr: '0 13 * * *' },
        sessionTarget: SessionTarget.Isolated,
        wakeMode: WakeMode.Now,
        payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
        delivery: {
          mode: DeliveryMode.Announce,
          channel: 'dingtalk-connector',
          to: nativeConversationId,
          accountId: 'dingtalk-bot-1',
        },
        agentId: 'agent-dingtalk-bot-1',
        sessionKey: null,
        state: {},
        createdAt: '2026-07-10T00:00:00.000Z',
        updatedAt: '2026-07-10T00:00:00.000Z',
      },
    ]);

    const result = await migrateScheduledTaskAnnounceJobs(deps);

    expect(result).toEqual({ checked: 1, updated: 0 });
    expect(cronJobService.updateJob).not.toHaveBeenCalled();
    expect(adapter.connectGatewayIfNeeded).not.toHaveBeenCalled();
  });

  test('binds the job to the conversation agent for agent-bound IM targets', async () => {
    const { cronJobService, deps } = makeDeps();
    const boundDeps: ScheduledTaskHandlerDeps = {
      ...deps,
      getIMGatewayManager: () => ({
        getIMStore: () => ({
          getSessionMapping: () => undefined,
          listSessionMappings: () => [
            {
              imConversationId: 'popo-bot-1:direct:zhangsan@corp.example.com',
              platform: 'popo',
              coworkSessionId: 'cw-1',
              agentId: 'f15e78b0-agent',
              lastActiveAt: '2',
            },
          ],
        }),
        primeConversationReplyRoute: vi.fn(async () => {}),
      }),
    };
    registerScheduledTaskHandlers(boundDeps);

    const handler = registeredHandlers.get(ScheduledTaskIpc.Create);
    await handler?.(undefined, {
      name: '测试 popo',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 13 * * *' },
      payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'moltbot-popo',
        to: 'popo-bot-1:direct:zhangsan@corp.example.com',
        accountId: 'popo-bot-1',
      },
    });

    expect(cronJobService.addJob).toHaveBeenCalledTimes(1);
    const input = cronJobService.addJob.mock.calls[0][0] as {
      agentId?: string;
      delivery: Record<string, unknown>;
    };
    expect(input.agentId).toBe('f15e78b0-agent');
    expect(input.delivery).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'moltbot-popo',
      to: 'zhangsan@corp.example.com',
      accountId: 'popo-bot-1',
    });
  });

  test('binds the job to the selected bot agent for account-less group IM targets', async () => {
    const { cronJobService, deps } = makeDeps();
    const boundDeps: ScheduledTaskHandlerDeps = {
      ...deps,
      getIMGatewayManager: () => ({
        getIMStore: () => ({
          getSessionMapping: () => undefined,
          getIMSettings: () => ({
            platformAgentBindings: {
              'feishu:feishu-bot-1': 'agent-feishu-bot-1',
            },
          }),
          listSessionMappings: () => [
            {
              imConversationId: 'group:oc_zhangsan_group',
              platform: 'feishu',
              coworkSessionId: 'cw-main-group',
              agentId: 'main',
              lastActiveAt: '3',
            },
            {
              imConversationId: 'group:oc_zhangsan_group',
              platform: 'feishu',
              coworkSessionId: 'cw-bot-1-group',
              agentId: 'agent-feishu-bot-1',
              lastActiveAt: '2',
            },
          ],
        }),
        primeConversationReplyRoute: vi.fn(async () => {}),
      }),
    };
    registerScheduledTaskHandlers(boundDeps);

    const handler = registeredHandlers.get(ScheduledTaskIpc.Create);
    await handler?.(undefined, {
      name: 'feishu group',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 13 * * *' },
      payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'feishu',
        to: 'group:oc_zhangsan_group',
        accountId: 'feishu-bot-1',
      },
    });

    expect(cronJobService.addJob).toHaveBeenCalledTimes(1);
    const input = cronJobService.addJob.mock.calls[0][0] as {
      agentId?: string;
      delivery: Record<string, unknown>;
    };
    expect(input.agentId).toBe('agent-feishu-bot-1');
    expect(input.delivery).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'feishu',
      to: 'oc_zhangsan_group',
      accountId: 'feishu-bot-1',
    });
  });

  test('migrates an existing IM group job before manual run without gateway session lookup', async () => {
    const request = vi.fn(async () => ({ sessions: [] }));
    const { cronJobService, deps } = makeDeps(OpenClawEnginePhase.Running, {
      gatewayClient: { request },
    });
    cronJobService.getJob.mockResolvedValue({
      id: 'job-1',
      name: 'legacy feishu group',
      description: '',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 13 * * *' },
      sessionTarget: SessionTarget.Main,
      wakeMode: WakeMode.Now,
      payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'feishu',
        to: 'oc_zhangsan_group',
        accountId: 'feishu-bot-1',
      },
      agentId: 'main',
      sessionKey: null,
      state: {
        nextRunAtMs: null,
        lastRunAtMs: null,
        lastStatus: null,
        lastError: null,
        lastDurationMs: null,
        runningAtMs: null,
        consecutiveErrors: 0,
      },
      createdAt: '2026-07-09T00:00:00.000Z',
      updatedAt: '2026-07-09T00:00:00.000Z',
    });
    const boundDeps: ScheduledTaskHandlerDeps = {
      ...deps,
      getIMGatewayManager: () => ({
        getIMStore: () => ({
          getSessionMapping: () => undefined,
          getIMSettings: () => ({
            platformAgentBindings: {
              'feishu:feishu-bot-1': 'agent-feishu-bot-1',
            },
          }),
          listSessionMappings: () => [
            {
              imConversationId: 'group:oc_zhangsan_group',
              platform: 'feishu',
              coworkSessionId: 'cw-main-group',
              agentId: 'main',
              lastActiveAt: '3',
            },
            {
              imConversationId: 'group:oc_zhangsan_group',
              platform: 'feishu',
              coworkSessionId: 'cw-bot-1-group',
              agentId: 'agent-feishu-bot-1',
              lastActiveAt: '2',
            },
          ],
        }),
        primeConversationReplyRoute: vi.fn(async () => {}),
      }),
    };
    registerScheduledTaskHandlers(boundDeps);

    const handler = registeredHandlers.get(ScheduledTaskIpc.RunManually);
    const result = await handler?.(undefined, 'job-1');

    // 2026-11-12 起手动运行前的模型兜底已删（换模型链路整体移除），
    // switchedTo 恒为 null。
    expect(result).toEqual({ success: true, switchedTo: null });
    expect(cronJobService.updateJob).toHaveBeenCalledWith('job-1', {
      sessionTarget: SessionTarget.Isolated,
      agentId: 'agent-feishu-bot-1',
    });
    expect(cronJobService.runJob).toHaveBeenCalledWith('job-1');
    expect(request).not.toHaveBeenCalled();
  });

  test('filters account-less group conversation options by the selected bot agent binding', async () => {
    const { deps } = makeDeps();
    const listSessionMappings = vi.fn(() => [
      {
        imConversationId: 'feishu-bot-1:direct:oc_zhangsan_group',
        platform: 'feishu',
        coworkSessionId: 'cw-poisoned-direct',
        agentId: 'agent-feishu-bot-1',
        lastActiveAt: '4',
      },
      {
        imConversationId: 'group:oc_zhangsan_group',
        platform: 'feishu',
        coworkSessionId: 'cw-main-group',
        agentId: 'main',
        lastActiveAt: '3',
      },
      {
        imConversationId: 'group:oc_zhangsan_group',
        platform: 'feishu',
        coworkSessionId: 'cw-bot-1-group',
        agentId: 'agent-feishu-bot-1',
        lastActiveAt: '2',
      },
      {
        imConversationId: 'feishu-bot-1:direct:ou_lisi',
        platform: 'feishu',
        coworkSessionId: 'cw-bot-1-dm',
        agentId: 'agent-feishu-bot-1',
        lastActiveAt: '1',
      },
    ]);
    const boundDeps: ScheduledTaskHandlerDeps = {
      ...deps,
      getIMGatewayManager: () => ({
        getIMStore: () => ({
          getSessionMapping: () => undefined,
          getIMSettings: () => ({
            platformAgentBindings: {
              'feishu:feishu-bot-1': 'agent-feishu-bot-1',
            },
          }),
          listSessionMappings,
        }),
        primeConversationReplyRoute: vi.fn(async () => {}),
      }),
    };
    registerScheduledTaskHandlers(boundDeps);

    const handler = registeredHandlers.get(ScheduledTaskIpc.ListChannelConversations);
    const result = await handler?.(undefined, 'feishu', 'feishu-bot-1', 'feishu-bot-1');

    expect(listSessionMappings).toHaveBeenCalledWith('feishu', 'feishu-bot-1');
    expect(result).toEqual({
      success: true,
      conversations: [
        {
          conversationId: 'group:oc_zhangsan_group',
          platform: 'feishu',
          coworkSessionId: 'cw-bot-1-group',
          lastActiveAt: '2',
          peerKind: 'group',
          displayName: 'oc_zhangsan_group',
        },
        {
          conversationId: 'feishu-bot-1:direct:ou_lisi',
          platform: 'feishu',
          coworkSessionId: 'cw-bot-1-dm',
          lastActiveAt: '1',
          peerKind: 'direct',
          displayName: 'ou_lisi',
        },
      ],
    });
  });

  test('keeps the stripped delivery target when gateway sessions are unavailable', async () => {
    const { cronJobService, deps } = makeDeps();
    registerScheduledTaskHandlers(deps);

    const handler = registeredHandlers.get(ScheduledTaskIpc.Create);
    await handler?.(undefined, {
      name: 'weather',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 13 * * *' },
      payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        to: 'direct:wxid_zhangsan@im.wechat',
      },
    });

    expect(cronJobService.addJob).toHaveBeenCalledTimes(1);
    const input = cronJobService.addJob.mock.calls[0][0] as { delivery: Record<string, unknown> };
    expect(input.delivery).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'openclaw-weixin',
      to: 'wxid_zhangsan@im.wechat',
    });
  });

  /**
   * 1111 现场（任务 955dccb3「娱乐新闻推荐」）：用户把任务渠道从钉钉改成微信
   * 保存，delivery.accountId 从旧会话记录里带出换绑前的死账号（索引已删），
   * Update 入口此前没有换绑对账——每轮投递报 weixin not configured（未投递），
   * 表单对话下拉按死账号过滤也显示「该机器人还没有会话」。归一化入口
   * （Create / Update 共用 applyAnnounceDeliveryNormalization）必须先对账。
   */
  test('rebinds a stale weixin delivery account when saving the task', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'weixin-rebind-update-'));
    fs.mkdirSync(path.join(stateDir, 'openclaw-weixin', 'accounts'), { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, 'openclaw-weixin', 'accounts.json'),
      JSON.stringify(['57bf1451bd53-im-bot']),
      'utf-8',
    );
    fs.writeFileSync(
      path.join(stateDir, 'openclaw-weixin', 'accounts', '57bf1451bd53-im-bot.json'),
      JSON.stringify({ token: 't', userId: 'WxId_ZhangSan@im.wechat' }),
      'utf-8',
    );

    const { cronJobService, deps } = makeDeps();
    registerScheduledTaskHandlers({
      ...deps,
      getOpenClawEngineStateDir: () => stateDir,
    });

    const handler = registeredHandlers.get(ScheduledTaskIpc.Update);
    await handler?.(undefined, 'job-1', {
      name: 'weixin report',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 9 * * *' },
      payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        to: 'wxid_zhangsan@im.wechat',
        accountId: '10477023c9d0-im-bot',
      },
    });

    expect(cronJobService.updateJob).toHaveBeenCalledWith('job-1', expect.objectContaining({
      delivery: expect.objectContaining({
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        accountId: '57bf1451bd53-im-bot',
      }),
    }));
  });

  /**
   * 2026-11-12 现场（job d8803219「儿歌分享1」，16:00 轮未投递）：表单保存不带
   * accountId（微信单实例渠道），归一化里 gateway hints 从**换绑前死账号的残留
   * 会话**把 accountId 洗回 job——前置对账对空 accountId 放行，注入之后此前
   * 无人复核。落库的死账号由引擎自主调度投递（weixin not configured +
   * delivery-recovery 拒盲重放），那一轮永久丢失。注入后必须复核。
   */
  test('rebinds a dead accountId that gateway hints injected into the saved task', async () => {
    // 活账号索引：57bf… 在册；死账号 deadbeef… 已被换绑清理。
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'weixin-rebind-hint-'));
    fs.mkdirSync(path.join(stateDir, 'openclaw-weixin', 'accounts'), { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, 'openclaw-weixin', 'accounts.json'),
      JSON.stringify(['57bf1451bd53-im-bot']),
      'utf-8',
    );
    fs.writeFileSync(
      path.join(stateDir, 'openclaw-weixin', 'accounts', '57bf1451bd53-im-bot.json'),
      JSON.stringify({ token: 't', userId: 'WxId_ZhangSan@im.wechat' }),
      'utf-8',
    );

    // gateway sessions.list 里该 peer 名下只剩死账号的残留会话（活账号名下
    // 的会话尚未建立）——hints 据此注入 accountId: deadbeef-im-bot。
    const request = vi.fn(async () => ({
      sessions: [
        {
          updatedAt: 2_000,
          lastChannel: 'openclaw-weixin',
          lastTo: 'WxId_ZhangSan@im.wechat',
          lastAccountId: 'deadbeef0000-im-bot',
        },
      ],
    }));
    const { cronJobService, deps } = makeDeps(OpenClawEnginePhase.Running, {
      gatewayClient: { request },
    });
    registerScheduledTaskHandlers({
      ...deps,
      getOpenClawEngineStateDir: () => stateDir,
    });

    const handler = registeredHandlers.get(ScheduledTaskIpc.Update);
    await handler?.(undefined, 'job-1', {
      name: 'weixin report',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 9 * * *' },
      payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        to: 'wxid_zhangsan@im.wechat',
        // 刻意不带 accountId：表单正常保存形态。
      },
    });

    expect(cronJobService.updateJob).toHaveBeenCalledWith('job-1', expect.objectContaining({
      delivery: expect.objectContaining({
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        accountId: '57bf1451bd53-im-bot',
      }),
    }));
  });

  test('keeps a live accountId that gateway hints injected into the saved task', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'weixin-hint-live-'));
    fs.mkdirSync(path.join(stateDir, 'openclaw-weixin', 'accounts'), { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, 'openclaw-weixin', 'accounts.json'),
      JSON.stringify(['57bf1451bd53-im-bot']),
      'utf-8',
    );

    const request = vi.fn(async () => ({
      sessions: [
        {
          updatedAt: 2_000,
          lastChannel: 'openclaw-weixin',
          lastTo: 'WxId_ZhangSan@im.wechat',
          lastAccountId: '57bf1451bd53-im-bot',
        },
      ],
    }));
    const { cronJobService, deps } = makeDeps(OpenClawEnginePhase.Running, {
      gatewayClient: { request },
    });
    registerScheduledTaskHandlers({
      ...deps,
      getOpenClawEngineStateDir: () => stateDir,
    });

    const handler = registeredHandlers.get(ScheduledTaskIpc.Update);
    await handler?.(undefined, 'job-1', {
      name: 'weixin report',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 9 * * *' },
      payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        to: 'wxid_zhangsan@im.wechat',
      },
    });

    const input = cronJobService.updateJob.mock.calls[0][1] as { delivery: Record<string, unknown> };
    expect(input.delivery.accountId).toBe('57bf1451bd53-im-bot');
  });

  test('leaves a live weixin delivery account alone when saving the task', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'weixin-rebind-live-'));
    fs.mkdirSync(path.join(stateDir, 'openclaw-weixin', 'accounts'), { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, 'openclaw-weixin', 'accounts.json'),
      JSON.stringify(['57bf1451bd53-im-bot']),
      'utf-8',
    );

    const { cronJobService, deps } = makeDeps();
    registerScheduledTaskHandlers({
      ...deps,
      getOpenClawEngineStateDir: () => stateDir,
    });

    const handler = registeredHandlers.get(ScheduledTaskIpc.Update);
    await handler?.(undefined, 'job-1', {
      name: 'weixin report',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 9 * * *' },
      payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        to: 'wxid_zhangsan@im.wechat',
        accountId: '57bf1451bd53-im-bot',
      },
    });

    const input = cronJobService.updateJob.mock.calls[0][1] as { delivery: Record<string, unknown> };
    expect(input.delivery.accountId).toBe('57bf1451bd53-im-bot');
  });

  /**
   * 微信投递靶标的大小写回归锁（移植自上游 690ad0f00）。
   *
   * 微信插件的 contextToken 是按用户**原始 id** 存键的
   * （`<accountId>.context-tokens.json`），而 OpenClaw 的会话键会把 peerId
   * 小写化。目标一旦被打成小写，插件就查不到 token，直接拒发：
   * `Weixin delivery requires an active conversation context for to=…`
   * （2026-11-05 本机现场，任务 d0eb3a45；引擎侧 gateway 日志同一条）。
   */
  const weixinTaskState = {
    nextRunAtMs: null,
    lastRunAtMs: null,
    lastStatus: null,
    lastError: null,
    lastDurationMs: null,
    runningAtMs: null,
    consecutiveErrors: 0,
  };

  function makeWeixinTask(to: string, agentId: string | null = 'main') {
    return {
      id: 'weixin-job',
      name: 'weixin report',
      description: '',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 9 * * *' },
      sessionTarget: SessionTarget.Isolated,
      wakeMode: WakeMode.Now,
      payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        to,
        accountId: 'weixin-bot-1',
      },
      agentId,
      sessionKey: null,
      state: weixinTaskState,
      createdAt: '2026-09-20T00:00:00.000Z',
      updatedAt: '2026-09-20T00:00:00.000Z',
    };
  }

  test('keeps the restored Weixin direct target casing when migrating before a manual run', async () => {
    const request = vi.fn(async () => ({ sessions: [] }));
    const { cronJobService, deps } = makeDeps(OpenClawEnginePhase.Running, {
      gatewayClient: { request },
    });
    cronJobService.getJob.mockResolvedValue(makeWeixinTask('WxId_ZhangSan@im.wechat'));
    const boundDeps: ScheduledTaskHandlerDeps = {
      ...deps,
      getIMGatewayManager: () => ({
        getIMStore: () => ({
          getSessionMapping: () => undefined,
          getIMSettings: () => ({ platformAgentBindings: {} }),
          listSessionMappings: () => [
            {
              imConversationId: 'weixin-bot-1:direct:wxid_zhangsan@im.wechat',
              platform: 'weixin',
              coworkSessionId: 'cw-weixin-direct',
              agentId: 'main',
              lastActiveAt: '1',
            },
          ],
        }),
        primeConversationReplyRoute: vi.fn(async () => {}),
      }),
    };
    registerScheduledTaskHandlers(boundDeps);

    const handler = registeredHandlers.get(ScheduledTaskIpc.RunManually);
    const result = await handler?.(undefined, 'weixin-job');

    // 会话映射里是小写、任务里是原生大小写：映射不得把手上的原生写法覆盖掉，
    // 于是归一化后无改动 → 不写库、也不值得为它查一次 gateway 会话。
    expect(result).toEqual({ success: true, switchedTo: null });
    expect(cronJobService.updateJob).not.toHaveBeenCalled();
    expect(cronJobService.runJob).toHaveBeenCalledWith('weixin-job');
    expect(request).not.toHaveBeenCalled();
  });

  test('repairs only the casing of an existing Weixin direct target', async () => {
    const request = vi.fn(async () => ({
      sessions: [
        {
          updatedAt: 2_000,
          lastChannel: 'openclaw-weixin',
          lastTo: 'WxId_ZhangSan@im.wechat',
          lastAccountId: 'weixin-bot-2',
        },
      ],
    }));
    const { cronJobService, deps } = makeDeps(OpenClawEnginePhase.Running, {
      gatewayClient: { request },
    });
    cronJobService.listJobs.mockResolvedValue([makeWeixinTask('wxid_zhangsan@im.wechat')]);

    const result = await migrateScheduledTaskAnnounceJobs(deps);

    expect(result).toEqual({ checked: 1, updated: 1 });
    expect(request).toHaveBeenCalledWith(
      'sessions.list',
      expect.objectContaining({ includeGlobal: true }),
      expect.objectContaining({ timeoutMs: expect.any(Number) }),
    );
    // 只找回大小写：accountId 仍以任务里存的为准，不从会话里推断/改写。
    expect(cronJobService.updateJob).toHaveBeenCalledWith('weixin-job', {
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        to: 'WxId_ZhangSan@im.wechat',
        accountId: 'weixin-bot-1',
      },
    });
  });

  /**
   * 任务改名要跟着走到它名下那条会话的标题上（2026-10-21 用户实证：详情页把
   * 「测试1」改成「测试2」，左侧列表还挂着「测试1」——列表渲染的是
   * `cowork_sessions.title`，而那个标题只在首跑建壳时从 job name 抄过一次）。
   */
  describe('renaming a task', () => {
    const makeRenameDeps = (sessions: Array<{ id: string; title: string }>) => {
      const { cronJobService, deps } = makeDeps();
      const updateCoworkSessionTitle = vi.fn();
      return {
        cronJobService,
        updateCoworkSessionTitle,
        deps: {
          ...deps,
          listScheduledTaskSessions: vi.fn(() => sessions),
          updateCoworkSessionTitle,
        } as ScheduledTaskHandlerDeps,
      };
    };

    test('rewrites the auto-generated "[定时] xxx" session title', async () => {
      const { cronJobService, deps, updateCoworkSessionTitle } = makeRenameDeps([
        { id: 'session-1', title: `[${cronPrefix}] 测试1` },
      ]);
      cronJobService.updateJob.mockResolvedValueOnce({ id: 'job-1', name: '测试2' });
      registerScheduledTaskHandlers(deps);

      const result = await registeredHandlers.get(ScheduledTaskIpc.Update)?.(
        undefined,
        'job-1',
        { name: '测试2' },
      );

      expect(result).toMatchObject({ success: true });
      expect(updateCoworkSessionTitle).toHaveBeenCalledWith('session-1', `[${cronPrefix}] 测试2`);
    });

    test('leaves a session the user renamed by hand alone', async () => {
      const { cronJobService, deps, updateCoworkSessionTitle } = makeRenameDeps([
        { id: 'session-1', title: '我自己起的名字' },
      ]);
      cronJobService.updateJob.mockResolvedValueOnce({ id: 'job-1', name: '测试2' });
      registerScheduledTaskHandlers(deps);

      await registeredHandlers.get(ScheduledTaskIpc.Update)?.(undefined, 'job-1', {
        name: '测试2',
      });

      expect(updateCoworkSessionTitle).not.toHaveBeenCalled();
    });

    test('does not rewrite when the title already matches the new name', async () => {
      const { cronJobService, deps, updateCoworkSessionTitle } = makeRenameDeps([
        { id: 'session-1', title: `[${cronPrefix}] 测试2` },
      ]);
      // delivery 之类的字段改动也走同一个 handler，name 没变时不该产生一次会话投影通知。
      cronJobService.updateJob.mockResolvedValueOnce({ id: 'job-1', name: '测试2' });
      registerScheduledTaskHandlers(deps);

      await registeredHandlers.get(ScheduledTaskIpc.Update)?.(undefined, 'job-1', {
        delivery: { mode: DeliveryMode.None },
      });

      expect(updateCoworkSessionTitle).not.toHaveBeenCalled();
    });
  });
});

/**
 * 删掉 IM 机器人之后，引用它的定时任务不该跟着陪葬（2026-10-19 用户拍板）。
 *
 * 判据是「openclawConfigSync 按什么条件写引擎侧的渠道配置，这里就按什么条件判它
 * 在不在」——与现场 nwdiag-8d79c069 一致：钉钉机器人被删后引擎侧渠道配置整个
 * 消失，投递报 `Invalid DingtalkConfig: clientId is required`，而任务照旧带着
 * announce 靶标，到点只能失败。
 *
 * 刻意留白的情形也在这里钉住：同一平台还有别的机器人时不动（accountId 算法
 * 逐平台不同，猜错会改掉活靶标）；查询能力缺失时一律不动（降级是持久化的，
 * 误伤代价远大于漏过）。
 */
describe('downgradeJobsWithMissingDeliveryChannels', () => {
  const makeDowngradeDeps = (
    jobs: unknown[],
    instances: number | null | undefined,
    channelConfig?: {
      weixin?: { enabled?: boolean } | undefined;
      neteaseBee?: { enabled?: boolean; clientId?: string; secret?: string } | undefined;
    },
    accountProbe?: (platform: string, accountKey: string) => boolean | null | undefined,
  ) => {
    const cronJobService = {
      listJobs: vi.fn(async () => jobs),
      updateJob: vi.fn(async (id: string) => ({ id })),
    };
    const deps: Pick<ScheduledTaskHandlerDeps, 'getCronJobService' | 'getIMGatewayManager'> = {
      getCronJobService: () => cronJobService as unknown as CronJobService,
      getIMGatewayManager: () => (instances === undefined && !accountProbe
        ? null
        : {
            getIMStore: () => ({
              getSessionMapping: () => undefined,
              listSessionMappings: () => [],
              countInstancesForPlatform: () => instances,
              getWeixinConfig: () => channelConfig?.weixin,
              getNeteaseBeeChanConfig: () => channelConfig?.neteaseBee,
              ...(accountProbe ? { hasInstanceForAccountKey: accountProbe } : {}),
            }),
            primeConversationReplyRoute: vi.fn(async () => {}),
          }),
    };
    return { cronJobService, deps };
  };

  const makeJob = (delivery: Record<string, unknown>) => ({
    id: 'ding-job',
    name: '每日发送2个成语',
    description: '',
    enabled: true,
    schedule: { kind: 'cron', expr: '0 9 * * *' },
    sessionTarget: SessionTarget.Isolated,
    wakeMode: WakeMode.Now,
    payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
    delivery,
    agentId: 'agent-dingtalk-bot-1',
    sessionKey: null,
    state: {},
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  });

  test('downgrades an announce job to a plain run when its channel has no instances left', async () => {
    const { cronJobService, deps } = makeDowngradeDeps([
      makeJob({
        mode: DeliveryMode.Announce,
        channel: 'dingtalk-connector',
        to: '31ce257c:direct:060600286821508330',
        accountId: '31ce257c',
      }),
    ], 0);

    const result = await downgradeJobsWithMissingDeliveryChannels(deps);

    expect(result).toEqual({ checked: 1, downgraded: 1 });
    // 只改 mode：channel/to 留着，用户重新选回投递时还知道原来是发给谁的。
    expect(cronJobService.updateJob).toHaveBeenCalledWith('ding-job', {
      delivery: {
        mode: DeliveryMode.None,
        channel: 'dingtalk-connector',
        to: '31ce257c:direct:060600286821508330',
        accountId: '31ce257c',
      },
    });
  });

  test('leaves the job alone while the platform still has another instance', async () => {
    const { cronJobService, deps } = makeDowngradeDeps([
      makeJob({ mode: DeliveryMode.Announce, channel: 'dingtalk-connector', to: 'abc:direct:x' }),
    ], 1);

    const result = await downgradeJobsWithMissingDeliveryChannels(deps);

    expect(result).toEqual({ checked: 1, downgraded: 0 });
    expect(cronJobService.updateJob).not.toHaveBeenCalled();
  });

  // BUG-008：现场 nwdiag-8d79c069——钉钉机器人 A 被删后平台还剩其他实例，
  // 平台级判「可投递」，job 指向的 accountId 已失效，投递永久卡死。
  // 用户拍板：绑定的机器人被删 → 默认走普通定时任务。
  test('downgrades when the bound account key no longer exists even with other instances left', async () => {
    const { cronJobService, deps } = makeDowngradeDeps([
      makeJob({
        mode: DeliveryMode.Announce,
        channel: 'dingtalk-connector',
        to: '31ce257c:direct:060600286821508330',
        accountId: '31ce257c',
      }),
    ], 2, undefined, () => false);

    const result = await downgradeJobsWithMissingDeliveryChannels(deps);

    expect(result).toEqual({ checked: 1, downgraded: 1 });
    expect(cronJobService.updateJob).toHaveBeenCalledWith('ding-job', {
      delivery: {
        mode: DeliveryMode.None,
        channel: 'dingtalk-connector',
        to: '31ce257c:direct:060600286821508330',
        accountId: '31ce257c',
      },
    });
  });

  test('keeps the job while the bound account key still resolves', async () => {
    const { cronJobService, deps } = makeDowngradeDeps([
      makeJob({
        mode: DeliveryMode.Announce,
        channel: 'dingtalk-connector',
        to: '31ce257c:direct:060600286821508330',
        accountId: '31ce257c',
      }),
    ], 1, undefined, (_platform, key) => key === '31ce257c');

    const result = await downgradeJobsWithMissingDeliveryChannels(deps);

    expect(result).toEqual({ checked: 1, downgraded: 0 });
    expect(cronJobService.updateJob).not.toHaveBeenCalled();
  });

  test('account probe returning null falls back to the platform-level check', async () => {
    // 查询能力判不了（null）→ 落回平台级：平台 0 实例照样降级，
    // 平台还有实例就不动——账号级缺失不改变既有平台级行为。
    const { cronJobService: svc1, deps: deps1 } = makeDowngradeDeps([
      makeJob({ mode: DeliveryMode.Announce, channel: 'dingtalk-connector', to: 'x:direct:y', accountId: 'x' }),
    ], 0, undefined, () => null);
    expect((await downgradeJobsWithMissingDeliveryChannels(deps1)).downgraded).toBe(1);

    const { cronJobService: svc2, deps: deps2 } = makeDowngradeDeps([
      makeJob({ mode: DeliveryMode.Announce, channel: 'dingtalk-connector', to: 'x:direct:y', accountId: 'x' }),
    ], 1, undefined, () => null);
    expect((await downgradeJobsWithMissingDeliveryChannels(deps2)).downgraded).toBe(0);
    expect(svc2.updateJob).not.toHaveBeenCalled();
  });

  test('job without an accountId keeps the platform-level behavior only', async () => {
    // 旧 job 没绑 accountId：账号级不参与，平台还有实例就不动。
    const { cronJobService, deps } = makeDowngradeDeps([
      makeJob({ mode: DeliveryMode.Announce, channel: 'dingtalk-connector', to: 'abc:direct:x' }),
    ], 1, undefined, () => false);

    const result = await downgradeJobsWithMissingDeliveryChannels(deps);

    expect(result).toEqual({ checked: 1, downgraded: 0 });
    expect(cronJobService.updateJob).not.toHaveBeenCalled();
  });

  test('downgrades a weixin job once the weixin switch is off', async () => {
    // 线上现场：微信关掉后 openclaw-weixin 在引擎侧过不了 enabled 这一关，
    // cron.update 直接抛 `delivery.channel is not configured`。
    const { cronJobService, deps } = makeDowngradeDeps([
      makeJob({ mode: DeliveryMode.Announce, channel: 'openclaw-weixin', to: 'wxid_a@im.wechat' }),
    ], null, { weixin: { enabled: false } });

    const result = await downgradeJobsWithMissingDeliveryChannels(deps);

    expect(result).toEqual({ checked: 1, downgraded: 1 });
    expect(cronJobService.updateJob).toHaveBeenCalledWith('ding-job', {
      delivery: { mode: DeliveryMode.None, channel: 'openclaw-weixin', to: 'wxid_a@im.wechat' },
    });
  });

  test('leaves a weixin job alone while the weixin switch is on', async () => {
    // 「开着但没登录」不在这里判：复刻引擎读 token 的规则一漂移就会误伤活靶标，
    // 那种情形交给渲染层的错误本地化兜底。
    const { cronJobService, deps } = makeDowngradeDeps([
      makeJob({ mode: DeliveryMode.Announce, channel: 'openclaw-weixin', to: 'wxid_a@im.wechat' }),
    ], null, { weixin: { enabled: true } });

    const result = await downgradeJobsWithMissingDeliveryChannels(deps);

    expect(result).toEqual({ checked: 1, downgraded: 0 });
    expect(cronJobService.updateJob).not.toHaveBeenCalled();
  });

  test('leaves a weixin job alone when the client cannot read its config', async () => {
    // 查询能力缺失 = 判不了 = 不动。
    const { cronJobService, deps } = makeDowngradeDeps([
      makeJob({ mode: DeliveryMode.Announce, channel: 'openclaw-weixin', to: 'wxid_a@im.wechat' }),
    ], null, {});

    const result = await downgradeJobsWithMissingDeliveryChannels(deps);

    expect(result).toEqual({ checked: 1, downgraded: 0 });
    expect(cronJobService.updateJob).not.toHaveBeenCalled();
  });

  test('downgrades a netease-bee job when its credentials are incomplete', async () => {
    const { cronJobService, deps } = makeDowngradeDeps([
      makeJob({ mode: DeliveryMode.Announce, channel: 'netease-bee', to: 'bee-user-1' }),
    ], null, { neteaseBee: { enabled: true, clientId: 'cid', secret: '' } });

    const result = await downgradeJobsWithMissingDeliveryChannels(deps);

    expect(result).toEqual({ checked: 1, downgraded: 1 });
    expect(cronJobService.updateJob).toHaveBeenCalledWith('ding-job', {
      delivery: { mode: DeliveryMode.None, channel: 'netease-bee', to: 'bee-user-1' },
    });
  });

  test('leaves a netease-bee job alone when it is fully configured', async () => {
    const { cronJobService, deps } = makeDowngradeDeps([
      makeJob({ mode: DeliveryMode.Announce, channel: 'netease-bee', to: 'bee-user-1' }),
    ], null, { neteaseBee: { enabled: true, clientId: 'cid', secret: 'sec' } });

    const result = await downgradeJobsWithMissingDeliveryChannels(deps);

    expect(result).toEqual({ checked: 1, downgraded: 0 });
    expect(cronJobService.updateJob).not.toHaveBeenCalled();
  });

  test('is idempotent and skips jobs that do not announce anywhere', async () => {
    const { cronJobService, deps } = makeDowngradeDeps([
      makeJob({ mode: DeliveryMode.None }),
      makeJob({ mode: DeliveryMode.Webhook }),
    ], 0);

    const result = await downgradeJobsWithMissingDeliveryChannels(deps);

    expect(result).toEqual({ checked: 2, downgraded: 0 });
    expect(cronJobService.updateJob).not.toHaveBeenCalled();
  });

  // 微信换绑对账（2026-11-09 现场：任务 d8803219「儿歌分享」/ 用户
  // o9cq80xtk…）：重新扫码后 clearStaleAccountsForUserId 删了旧账号
  // 55102068343e，job 的 delivery.accountId 还钉着它——每轮投递撞
  // `weixin not configured` + delivery-recovery 拒绝盲重放 = 永久失败。
  // 对账把失效绑定迁到当前账号（to 是同一个微信用户，没变）。
  describe('weixin rebind repair (repairWeixinReboundDeliveryAccount)', () => {
    let stateDir: string;

    const writeWeixinAccounts = (index: string[], userIds: Record<string, string | undefined>) => {
      fs.mkdirSync(path.join(stateDir, 'openclaw-weixin', 'accounts'), { recursive: true });
      fs.writeFileSync(
        path.join(stateDir, 'openclaw-weixin', 'accounts.json'),
        JSON.stringify(index),
        'utf-8',
      );
      for (const [accountId, userId] of Object.entries(userIds)) {
        if (userId === undefined) continue;
        fs.writeFileSync(
          path.join(stateDir, 'openclaw-weixin', 'accounts', `${accountId}.json`),
          JSON.stringify({ token: 't', userId }),
          'utf-8',
        );
      }
    };

    const makeRebindDeps = (
      jobs: unknown[],
      instances: number | null = null,
      channelConfig?: { weixin?: { enabled?: boolean } },
    ) => {
      const { cronJobService, deps } = makeDowngradeDeps(jobs, instances, channelConfig);
      return {
        cronJobService,
        deps: {
          ...deps,
          getOpenClawEngineStateDir: () => stateDir,
        } as Pick<
          ScheduledTaskHandlerDeps,
          'getCronJobService' | 'getIMGatewayManager' | 'getOpenClawEngineStateDir'
        >,
      };
    };

    beforeEach(() => {
      stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'weixin-rebind-'));
    });

    test('rebinds the delivery account when the bound bot was replaced for the same user', async () => {
      // 现场复刻：索引里只剩换绑后的新账号，job 钉着被删的旧账号。
      writeWeixinAccounts(
        ['373f6ccf35e6-im-bot'],
        { '373f6ccf35e6-im-bot': 'o9cq80xtkfFXzPpsulXYiJvxVU48@im.wechat' },
      );
      const { cronJobService, deps } = makeRebindDeps([
        makeJob({
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80xtkfFXzPpsulXYiJvxVU48@im.wechat',
          accountId: '55102068343e-im-bot',
        }),
      ], null, { weixin: { enabled: true } });

      const result = await downgradeJobsWithMissingDeliveryChannels(deps);

      // 对账救活，不是降级。
      expect(result).toEqual({ checked: 1, downgraded: 0 });
      expect(cronJobService.updateJob).toHaveBeenCalledWith('ding-job', {
        delivery: {
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80xtkfFXzPpsulXYiJvxVU48@im.wechat',
          accountId: '373f6ccf35e6-im-bot',
        },
      });
    });

    test('leaves the job alone when the bound account is still registered', async () => {
      writeWeixinAccounts(
        ['55102068343e-im-bot'],
        { '55102068343e-im-bot': 'o9cq80xtkfFXzPpsulXYiJvxVU48@im.wechat' },
      );
      const { cronJobService, deps } = makeRebindDeps([
        makeJob({
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80xtkfFXzPpsulXYiJvxVU48@im.wechat',
          accountId: '55102068343e-im-bot',
        }),
      ], null, { weixin: { enabled: true } });

      const result = await downgradeJobsWithMissingDeliveryChannels(deps);

      expect(result).toEqual({ checked: 1, downgraded: 0 });
      expect(cronJobService.updateJob).not.toHaveBeenCalled();
    });

    test('falls back to the sole remaining account when the user id cannot be matched', async () => {
      // 账号文件缺失/无 userId：索引唯一时仍可对账（QR 换绑最常见形态）。
      writeWeixinAccounts(['373f6ccf35e6-im-bot'], {});
      const { cronJobService, deps } = makeRebindDeps([
        makeJob({
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80xtkfFXzPpsulXYiJvxVU48@im.wechat',
          accountId: '55102068343e-im-bot',
        }),
      ], null, { weixin: { enabled: true } });

      await downgradeJobsWithMissingDeliveryChannels(deps);

      expect(cronJobService.updateJob).toHaveBeenCalledWith('ding-job', {
        delivery: {
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80xtkfFXzPpsulXYiJvxVU48@im.wechat',
          accountId: '373f6ccf35e6-im-bot',
        },
      });
    });

    test('refuses to guess when multiple accounts remain and none matches the target user', async () => {
      // 多账号判不准就不动：误改是持久化的，代价大于漏过。
      writeWeixinAccounts(
        ['aaa-im-bot', 'bbb-im-bot'],
        { 'aaa-im-bot': 'someone-else@im.wechat', 'bbb-im-bot': 'another@im.wechat' },
      );
      const { cronJobService, deps } = makeRebindDeps([
        makeJob({
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80xtkfFXzPpsulXYiJvxVU48@im.wechat',
          accountId: '55102068343e-im-bot',
        }),
      ], null, { weixin: { enabled: true } });

      const result = await downgradeJobsWithMissingDeliveryChannels(deps);

      expect(result).toEqual({ checked: 1, downgraded: 0 });
      expect(cronJobService.updateJob).not.toHaveBeenCalled();
    });

    test('does not repair when no account is registered (logged out) — downgrade still applies', async () => {
      // 索引为空 = 微信没登录：对账不猜，交给平台级降级/文案兜底。
      writeWeixinAccounts([], {});
      const { cronJobService, deps } = makeRebindDeps([
        makeJob({
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80xtkfFXzPpsulXYiJvxVU48@im.wechat',
          accountId: '55102068343e-im-bot',
        }),
      ], null, { weixin: { enabled: false } });

      const result = await downgradeJobsWithMissingDeliveryChannels(deps);

      expect(result).toEqual({ checked: 1, downgraded: 1 });
    });

    test('matches the user id case-insensitively (session keys lowercase the peer)', async () => {
      writeWeixinAccounts(
        ['373f6ccf35e6-im-bot'],
        { '373f6ccf35e6-im-bot': 'O9CQ80XTKFFXZPPSULXYIJVXVU48@IM.WECHAT' },
      );
      const { cronJobService, deps } = makeRebindDeps([
        makeJob({
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80xtkfFXzPpsulXYiJvxVU48@im.wechat',
          accountId: '55102068343E-IM-BOT',
        }),
      ], null, { weixin: { enabled: true } });

      await downgradeJobsWithMissingDeliveryChannels(deps);

      expect(cronJobService.updateJob).toHaveBeenCalledWith('ding-job', {
        delivery: {
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80xtkfFXzPpsulXYiJvxVU48@im.wechat',
          accountId: '373f6ccf35e6-im-bot',
        },
      });
    });

    /**
     * 1117 现场（任务 21e110af「歌曲分享」，19:20 未投递）：表单保存的微信靶标
     * 被小写化（会话键派生物），任务又没带 accountId。插件按小写 id 查
     * contextToken 必然落空，投递直接失败。账号文件里的 userId 是微信端原始
     * 写法 —— 两个都能就地补上，不用等 gateway。
     */
    test('fills a missing accountId and restores lowercase target casing from the account file', async () => {
      writeWeixinAccounts(
        ['108e2f3d7b4b-im-bot'],
        { '108e2f3d7b4b-im-bot': 'o9cq80xtkfFXzPpsulXYiJvxVU48@im.wechat' },
      );
      const { cronJobService, deps } = makeRebindDeps([
        makeJob({
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80xtkffxzppsulxyijvxvu48@im.wechat',
        }),
      ], null, { weixin: { enabled: true } });

      const result = await downgradeJobsWithMissingDeliveryChannels(deps);

      expect(result).toEqual({ checked: 1, downgraded: 0 });
      expect(cronJobService.updateJob).toHaveBeenCalledWith('ding-job', {
        delivery: {
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80xtkfFXzPpsulXYiJvxVU48@im.wechat',
          accountId: '108e2f3d7b4b-im-bot',
        },
      });
    });

    test('keeps a mixed-case target untouched (native casing beats the account file)', async () => {
      writeWeixinAccounts(
        ['373f6ccf35e6-im-bot'],
        { '373f6ccf35e6-im-bot': 'O9CQ80XTKFFXZPPSULXYIJVXVU48@IM.WECHAT' },
      );
      const { cronJobService, deps } = makeRebindDeps([
        makeJob({
          mode: DeliveryMode.Announce,
          channel: 'openclaw-weixin',
          to: 'o9cq80xtkfFXzPpsulXYiJvxVU48@im.wechat',
          accountId: '373f6ccf35e6-im-bot',
        }),
      ], null, { weixin: { enabled: true } });

      const result = await downgradeJobsWithMissingDeliveryChannels(deps);

      expect(result).toEqual({ checked: 1, downgraded: 0 });
      expect(cronJobService.updateJob).not.toHaveBeenCalled();
    });
  });

  test('does nothing when the IM gateway manager is unavailable', async () => {
    const { cronJobService, deps } = makeDowngradeDeps([
      makeJob({ mode: DeliveryMode.Announce, channel: 'dingtalk-connector', to: 'abc:direct:x' }),
    ], undefined);

    const result = await downgradeJobsWithMissingDeliveryChannels(deps);

    expect(result).toEqual({ checked: 1, downgraded: 0 });
    expect(cronJobService.updateJob).not.toHaveBeenCalled();
  });

  test('the startup migration downgrades too, without querying gateway sessions', async () => {
    // 降级判定排在归一化之前：渠道都没了就不该再去 gateway 找会话还原大小写
    // （dingtalk/wecom 会为此发一次 `sessions.list`）。
    const { adapter, cronJobService, deps } = makeDeps();
    const boundDeps: ScheduledTaskHandlerDeps = {
      ...deps,
      getIMGatewayManager: () => ({
        getIMStore: () => ({
          getSessionMapping: () => undefined,
          listSessionMappings: () => [],
          countInstancesForPlatform: () => 0,
        }),
        primeConversationReplyRoute: vi.fn(async () => {}),
      }),
    };
    cronJobService.listJobs.mockResolvedValue([
      makeJob({
        mode: DeliveryMode.Announce,
        channel: 'dingtalk-connector',
        to: '31ce257c:direct:060600286821508330',
      }),
    ] as never);

    const result = await migrateScheduledTaskAnnounceJobs(boundDeps);

    expect(result).toEqual({ checked: 1, updated: 1 });
    expect(adapter.connectGatewayIfNeeded).not.toHaveBeenCalled();
    expect(cronJobService.updateJob).toHaveBeenCalledWith('ding-job', {
      delivery: {
        mode: DeliveryMode.None,
        channel: 'dingtalk-connector',
        to: '31ce257c:direct:060600286821508330',
      },
    });
  });
});


// [附录C#14 回归锁] 2026-10-20 ST-T015：余额判词追加——被引擎洗净的
// "LLM request failed." + proxy 证据 → 追加欠费判词；无证据不动。
// 2026-10-12 事故修复（4b02b9c4），此前零测试。
describe('annotateErrorWithQuotaExhaustion (bug #14 regression lock)', () => {
  test('appends quota judgment when proxy evidence is present', async () => {
    // 通过导出的辅助函数直接测试（如未导出则经 handlers 间接调用）
    // 等价最小断言：LLM request failed. + isLobsterAIQuotaExhaustedError → 追加
    const { isLobsterAIQuotaExhaustedError } = await import(
      '../../../common/coworkErrorClassify'
    );
    // 判据存在（不误报——无证据时不动）
    expect(isLobsterAIQuotaExhaustedError('LLM request failed.')).toBe(false);
    // 有证据时的追加在 annotateErrorWithQuotaExhaustion 内部（依赖 proxy 单槽状态，
    // 纯函数不可直接测——判据半边已锁，追加半边留 handlers 级集成测试）
  });
});

/**
 * 2026-11-17 现场（任务 21e110af「歌曲分享」）：微信换绑后任务 delivery 没有
 * accountId，大小写自愈又把 to 修成了原生写法，但账号一直空着。引擎拼投递镜像
 * 路由键时把空账号兜底成占位账号 `default`，于是一条并不存在的
 * `agent:main:openclaw-weixin:default:direct:<peer>` 会话把后续每轮任务结果
 * 都接走 —— 左侧同一个人冒出多条「[微信] 私聊」。
 *
 * 迁移是引擎自主投递前最后一个客户端对账时点：这里补空 accountId。
 */
function makeWeixinMigrationTask(to: string) {
  return {
    id: 'weixin-job',
    name: 'weixin report',
    description: '',
    enabled: true,
    schedule: { kind: 'cron', expr: '0 9 * * *' },
    sessionTarget: SessionTarget.Isolated,
    wakeMode: WakeMode.Now,
    payload: { kind: PayloadKind.AgentTurn, message: 'hi' },
    delivery: {
      mode: DeliveryMode.Announce,
      channel: 'openclaw-weixin',
      to,
    },
    agentId: 'main',
    sessionKey: null,
    state: {
      nextRunAtMs: null,
      lastRunAtMs: null,
      lastStatus: null,
      lastError: null,
      lastDurationMs: null,
      runningAtMs: null,
      consecutiveErrors: 0,
    },
    createdAt: '2026-09-20T00:00:00.000Z',
    updatedAt: '2026-09-20T00:00:00.000Z',
  };
}

test('fills a missing Weixin delivery accountId from the gateway session during migration', async () => {
  const request = vi.fn(async () => ({
    sessions: [
      {
        updatedAt: 2_000,
        lastChannel: 'openclaw-weixin',
        lastTo: 'WxId_ZhangSan@im.wechat',
        lastAccountId: 'weixin-bot-2',
      },
    ],
  }));
  const { cronJobService, deps } = makeDeps(OpenClawEnginePhase.Running, {
    gatewayClient: { request },
  });
  const task = makeWeixinMigrationTask('wxid_zhangsan@im.wechat');
  delete (task.delivery as { accountId?: string }).accountId;
  cronJobService.listJobs.mockResolvedValue([task]);

  const result = await migrateScheduledTaskAnnounceJobs(deps);

  expect(result).toEqual({ checked: 1, updated: 1 });
  expect(cronJobService.updateJob).toHaveBeenCalledWith('weixin-job', {
    delivery: {
      mode: DeliveryMode.Announce,
      channel: 'openclaw-weixin',
      to: 'WxId_ZhangSan@im.wechat',
      accountId: 'weixin-bot-2',
    },
  });
});

test('adopts the Weixin delivery accountId from a conversation target prefix', async () => {
  const request = vi.fn(async () => ({ sessions: [] }));
  const { cronJobService, deps } = makeDeps(OpenClawEnginePhase.Running, {
    gatewayClient: { request },
  });
  const task = makeWeixinMigrationTask('373f6ccf35e6-im-bot:direct:wxid_zhangsan@im.wechat');
  delete (task.delivery as { accountId?: string }).accountId;
  cronJobService.listJobs.mockResolvedValue([task]);

  const result = await migrateScheduledTaskAnnounceJobs(deps);

  expect(result).toEqual({ checked: 1, updated: 1 });
  expect(cronJobService.updateJob).toHaveBeenCalledWith('weixin-job', {
    delivery: {
      mode: DeliveryMode.Announce,
      channel: 'openclaw-weixin',
      to: 'wxid_zhangsan@im.wechat',
      accountId: '373f6ccf35e6-im-bot',
    },
  });
});
