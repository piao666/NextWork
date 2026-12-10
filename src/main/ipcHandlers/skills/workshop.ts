/**
 * 技能自进化（进化工坊）IPC —— 把引擎的 skills.proposals.* 转发给渲染层。
 *
 * 契约见 src/shared/skills/workshop.ts 顶部注释；这里只做三件事：
 *   ① 引擎就绪闸（没就绪就回 engineNotReady，别让渲染层把「引擎没起」报成「操作失败」）
 *   ② 把网关错误压成 { error, code }（乐观锁冲突靠 details.code 判，不能按文案匹配）
 *   ③ 自主进化开关落客户端配置 → 触发配置同步（引擎侧不看这个字段时默认是 auto，会
 *      自动应用提案，所以必须显式下发）
 *
 * 注意 historyScan 是一次**长耗时阻塞调用**（引擎内部跑一整个模型 run，且同方向并发会
 * 被去重复用、反方向并发直接 reject），所以它的超时给得比其他方法宽得多，前端靠 await
 * 而不是轮询拿结果——引擎没有进度/ job id 的对外接口。
 */
import { ipcMain } from 'electron';

import {
  type SkillHistoryScanResult,
  type SkillProposalApplyResult,
  type SkillProposalEvaluateResult,
  type SkillProposalInspectResult,
  type SkillProposalListResult,
  type SkillProposalMergeMarketResult,
  type SkillProposalRecord,
  type SkillProposalRequestRevisionResult,
  type SkillProposalRollbackResult,
  SkillWorkshopIpcChannel,
  type SkillWorkshopIpcResponse,
  type SkillWorkshopSettings,
} from '../../../shared/skills/workshop';
// 只管要那个常量（默认托管 agent = 'main'），别把整个 channel sync 的语义带进来。
import { DEFAULT_MANAGED_AGENT_ID } from '../../libs/openclawChannelSessionSync';

export interface SkillWorkshopHandlerDeps {
  getOpenClawRuntimeAdapter: () => {
    connectGatewayIfNeeded: () => Promise<void>;
    getEngineStatusSnapshot: () => { phase: string };
    getGatewayClient: () => {
      request: <T = Record<string, unknown>>(
        method: string,
        params?: unknown,
        opts?: { timeoutMs?: number },
      ) => Promise<T>;
    } | null;
  } | null;
  getSettings: () => SkillWorkshopSettings;
  saveSettings: (patch: Partial<SkillWorkshopSettings>) => void;
  /**
   * 把本产品的会话 id 换成引擎能路由的 sessionKey。格式权威在
   * openclawChannelSessionSync.resolveEngineSessionKey（裸 uuid 会被引擎拒收），
   * 所以不在这里拼字符串，也不让渲染层自己拼。
   */
  resolveSessionKey: (coworkSessionId: string) => { sessionKey: string; agentId: string } | null;
  /**
   * 配置变更后推给引擎。restartGatewayIfRunning 走既有护栏（有活跃任务会推迟，
   * 5 分钟后硬超时穿透）。工坊设置**不要**传它——`skills.*` 是引擎的 hot 段，
   * 热下发即可，传了就会在「有轮次在跑」时攒出一次无谓的硬重启。
   */
  syncOpenClawConfig: (options: {
    reason: string;
    restartGatewayIfRunning?: boolean;
  }) => Promise<{ success: boolean; changed: boolean }>;
}

const DEFAULT_TIMEOUT_MS = 20_000;
/**
 * 【2026-12-08 测试机 1.2.3】读提案详情（inspect）的等待上限，比默认的 20s 宽。
 *
 * 现场：进化工坊后提案已显示出来，但「采纳」置灰，切走再切回才恢复。日志里引擎在
 * 09:15:47 刚就绪，inspect 在引擎侧**成功**返回、耗时 19800ms；客户端上限是 20s，
 * 主进程先判了超时 ⇒ 界面拿不到 revisionHash ⇒ 按钮灰。
 * 引擎刚就绪的头几十秒里请求会被启动收尾拖慢（本机实测就绪后 37 秒内 inspect 平均
 * 12 秒、最大 34 秒），20s 对这条接口没有余量。inspect 只是读一条提案记录，正常只要
 * 几十到几百毫秒，放宽上限不会让用户多等 —— 结果一到就返回，上限只在引擎卡住时才生效。
 * 取 60s：覆盖已观测到的最大值并留出余量，同时仍是「引擎卡住了就失败」的有限等待。
 */
const INSPECT_TIMEOUT_MS = 60_000;
/**
 * historyScan 内部是一个完整模型 run，扫描越多会话越久。既不能像普通 RPC 那样 20s 掐死，
 * 也不该无限等——30 分钟封顶，超出说明引擎卡住了，让它失败比让界面永远转圈好。
 */
const HISTORY_SCAN_TIMEOUT_MS = 30 * 60_000;
/** 修订请求同样要起一个完整 agent run，但比全历史扫描轻，2 分钟封顶。 */
const REQUEST_REVISION_TIMEOUT_MS = 120_000;
/**
 * 【1118 S5】市场融合也是一整个模型 run（引擎侧 MERGE_TIMEOUT_MS 5 分钟封顶），
 * 客户端超时档位对齐放宽到 6 分钟：留出网关转发与 result 投影的余量。
 */
const MERGE_MARKET_TIMEOUT_MS = 6 * 60_000;

/**
 * 【2026-10-28】修订指令的**硬约束前缀**，与用户填的修订意见拼成一段再发给引擎。
 *
 * 为什么要在客户端拼：引擎侧 `buildRevisionAgentInstruction`
 * （openclaw/src/gateway/server-methods/skills.ts）拼的那段固定指令里**一个字都没提字段名**
 * —— 只说了 inspect → revise、id/hash 由 run 绑定、不要 apply/reject。而
 * `skill_workshop` 的 schema 在**所有模式**下都挂着 `collection`
 * （skill-workshop-tool-schema.ts:175），`proposal_content` 的描述又写着
 * 「On revise, omit this field to preserve the current body」，模型于是把正文写进了
 * `collection[].content`。可 revise 分支根本不读 `collection`
 * （唯一消费点是 reconcile 的 `readCollectionPlanParam`），于是 `reviseSkillProposal`
 * 的五字段闸直接抛 `Skill proposal revision requires at least one changed field.`。
 *
 * 现场（2026-10-28 15:36 那条「调整技能提案」会话）：同一个错误连撞 12 次，
 * 被 runaway 保护掐掉整轮，界面上只剩一句「连续 12 次工具调用失败」——
 * 跟真实原因（字段名用错）毫无关系，用户完全无从下手。
 *
 * 为什么两边都改：引擎侧那三处（schema 去掉 revise 的 `collection`、`proposal_content`
 * 描述改写、固定指令补字段名）是根治，但要重建 vendor runtime 才在开发机生效；
 * 这一段是**立即生效**的兜底，重启 dev 就能验。两处说法必须一致 ——
 * 改引擎那份指令时记得回来同步这里，别让模型收到互相矛盾的指引。
 */
const REVISION_INSTRUCTIONS_PREFIX = [
  '调用 `skill_workshop` 时请遵守以下约束：',
  '- `action=revise` 必须至少给出 `proposal_content` / `description` / `goal` / `evidence` 中的一个，否则引擎会直接报错拒绝。',
  '- 要改技能正文（含 frontmatter）时，把**完整新正文**放进 `proposal_content`，不要用 `collection`；`collection` 只用于 inventory 模式，revise 模式会完全忽略它。',
  '- `proposal_content` 要给完整正文，不要只给差异片段。',
  '',
  '修订意见：',
].join('\n');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * 引擎错误码。优先取 details.code：乐观锁冲突时顶层 code 是通用的 INVALID_REQUEST，
 * 真正的判据 SKILL_PROPOSAL_REVISION_CHANGED 在 details 里。
 */
const gatewayErrorCode = (error: unknown): string | undefined => {
  if (!isRecord(error)) return undefined;
  const details = error.details;
  if (isRecord(details) && typeof details.code === 'string' && details.code) {
    return details.code;
  }
  return typeof error.code === 'string' && error.code ? error.code : undefined;
};

export function registerSkillWorkshopHandlers(deps: SkillWorkshopHandlerDeps): void {
  const { getOpenClawRuntimeAdapter } = deps;

  /**
   * 统一的网关调用 + 响应包装。注意这里**不做** skills:refreshPluginSkillIds 那种「只认
   * running」的硬闸：那条闸是为了挡住 App 挂载期的无条件连接（会把网关 fork 在配置同步
   * 之前，触发引擎整杀重启）。本组 IPC 全部由用户点击触发，跟 skills:setEnabled 同类，
   * 按需连接是对的。
   */
  const respond = async <T>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ): Promise<SkillWorkshopIpcResponse<T>> => {
    const adapter = getOpenClawRuntimeAdapter();
    if (!adapter) {
      return { success: false, error: 'openclaw-runtime-unavailable', engineNotReady: true };
    }
    try {
      await adapter.connectGatewayIfNeeded();
    } catch (error) {
      return { success: false, error: errorMessage(error), engineNotReady: true };
    }
    const client = adapter.getGatewayClient();
    if (!client) {
      return { success: false, error: 'gateway-client-not-connected', engineNotReady: true };
    }
    try {
      const value = await client.request<T>(method, params, { timeoutMs });
      return { success: true, data: value };
    } catch (error) {
      const code = gatewayErrorCode(error);
      return {
        success: false,
        error: errorMessage(error),
        ...(code ? { code } : {}),
      };
    }
  };

  /**
   * 给每个网关调用补上 agentId。
   *
   * ⚠️ **2026-10-23：这里以前是「调用方没传就不带 agentId」**（原注释还写着「省略时引擎取
   * 默认 agent」）—— **那个假设只在单 agent 配置下成立**。引擎侧 `agent-scope-config.ts:47`
   * 的规则是：配了多个 agent 时，凡是「没有明确 owner」的 surface 一律拒绝，报
   * `Multiple agents are configured, but skills workspace has no explicit owner.`
   * 本机（dev）就是多 agent 配置 ⇒ **整组 skills.proposals.* 全部 INVALID_REQUEST**。
   *
   * 这个坑被假数据遮了一整天：`WorkshopView` 的 `DEMO_MODE` 短路时一次 IPC 都不发，
   * 所以「列表根本拉不到」直到撤掉假数据当天才暴露。
   *
   * 兜底值取客户端的默认托管 agent（`DEFAULT_MANAGED_AGENT_ID` = `main`），
   * **不把 agent 概念引入渲染层**：工坊界面没有 agent 选择器，语义上只有一个 owner。
   * 调用方仍可显式覆盖（`options.agentId` 优先）。
   * requestRevision 那条更特殊 —— 它用会话解析出来的 agentId，见下面那处。
   */
  const withAgent = (agentId: string | undefined, params: Record<string, unknown>) => ({
    agentId: agentId?.trim() || DEFAULT_MANAGED_AGENT_ID,
    ...params,
  });

  ipcMain.handle(
    SkillWorkshopIpcChannel.List,
    async (_event, options?: { agentId?: string }): Promise<SkillWorkshopIpcResponse<SkillProposalListResult>> =>
      respond<SkillProposalListResult>(
        'skills.proposals.list',
        withAgent(options?.agentId, {}),
      ),
  );

  ipcMain.handle(
    SkillWorkshopIpcChannel.Inspect,
    async (
      _event,
      options: { agentId?: string; proposalId: string },
    ): Promise<SkillWorkshopIpcResponse<SkillProposalInspectResult>> =>
      respond<SkillProposalInspectResult>(
        'skills.proposals.inspect',
        withAgent(options?.agentId, { proposalId: options?.proposalId }),
        INSPECT_TIMEOUT_MS,
      ),
  );

  ipcMain.handle(
    SkillWorkshopIpcChannel.Apply,
    async (
      _event,
      options: { agentId?: string; proposalId: string; expectedRevisionHash: string },
    ): Promise<SkillWorkshopIpcResponse<SkillProposalApplyResult>> =>
      respond<SkillProposalApplyResult>(
        'skills.proposals.apply',
        withAgent(options?.agentId, {
          proposalId: options?.proposalId,
          expectedRevisionHash: options?.expectedRevisionHash,
        }),
      ),
  );

  ipcMain.handle(
    SkillWorkshopIpcChannel.Reject,
    async (
      _event,
      options: { agentId?: string; proposalId: string; expectedRevisionHash: string; reason?: string },
    ): Promise<SkillWorkshopIpcResponse<SkillProposalRecord>> =>
      // reject 返回的是裸 record，不是包装对象——别照 apply 的壳去解。
      respond<SkillProposalRecord>(
        'skills.proposals.reject',
        withAgent(options?.agentId, {
          proposalId: options?.proposalId,
          expectedRevisionHash: options?.expectedRevisionHash,
          ...(options?.reason ? { reason: options.reason } : {}),
        }),
      ),
  );

  ipcMain.handle(
    SkillWorkshopIpcChannel.Evaluate,    async (
      _event,
      options: { agentId?: string; proposalId: string; expectedRevisionHash?: string },
    ): Promise<SkillWorkshopIpcResponse<SkillProposalEvaluateResult>> =>
      respond<SkillProposalEvaluateResult>(
        'skills.proposals.evaluate',
        withAgent(options?.agentId, {
          proposalId: options?.proposalId,
          ...(options?.expectedRevisionHash
            ? { expectedRevisionHash: options.expectedRevisionHash }
            : {}),
        }),
      ),
  );

  ipcMain.handle(
    SkillWorkshopIpcChannel.Rollback,
    async (
      _event,
      options: { agentId?: string; proposalId: string; expectedRevisionHash: string },
    ): Promise<SkillWorkshopIpcResponse<SkillProposalRollbackResult>> =>
      // 1118（自进化 S4）：引擎网关 skills.proposals.rollback。回退到哪一版由引擎侧
      // 回退链决定；skipped（含 reason）原样透传给渲染层展示。乐观锁与 apply 同款
      // （expectedRevisionHash 必填），代码靠 SKILL_PROPOSAL_REVISION_CHANGED 判。
      // 1125c：撤销/不采纳线已按产品口径删除，最后一个版本回退 = 原版 skipped 提示。
      respond<SkillProposalRollbackResult>(
        'skills.proposals.rollback',
        withAgent(options?.agentId, {
          proposalId: options?.proposalId,
          expectedRevisionHash: options?.expectedRevisionHash,
        }),
      ),
  );

  ipcMain.handle(
    SkillWorkshopIpcChannel.MergeMarket,
    async (
      _event,
      options: { agentId?: string; skillKey: string; marketContent: string },
    ): Promise<SkillWorkshopIpcResponse<SkillProposalMergeMarketResult>> =>
      // 1118（自进化 S5）：引擎网关 skills.proposals.mergeMarket。marketContent 是
      // 客户端下载市场包后抽出的 SKILL.md 全文；本地版本引擎自己读磁盘（权威源）。
      // 融合是一个完整模型 run（超时 5 分钟），超时档位给宽。
      respond<SkillProposalMergeMarketResult>(
        'skills.proposals.mergeMarket',
        withAgent(options?.agentId, {
          skillKey: options?.skillKey,
          marketContent: options?.marketContent,
        }),
        MERGE_MARKET_TIMEOUT_MS,
      ),
  );

  ipcMain.handle(
    SkillWorkshopIpcChannel.RequestRevision,
    async (
      _event,
      options: {
        agentId?: string;
        /** 本产品的会话 id。引擎要求 sessionKey 必填——修订请求是被转发进 chat.send 执行的。 */
        coworkSessionId: string;
        proposalId: string;
        expectedRevisionHash: string;
        instructions: string;
        idempotencyKey: string;
      },
    ): Promise<SkillWorkshopIpcResponse<SkillProposalRequestRevisionResult>> => {
      const resolved = deps.resolveSessionKey(options?.coworkSessionId);
      if (!resolved) {
        return { success: false, error: `cowork-session-not-found:${options?.coworkSessionId}` };
      }
      return respond<SkillProposalRequestRevisionResult>(
        'skills.proposals.requestRevision',
        {
          agentId: options?.agentId ?? resolved.agentId,
          proposalId: options?.proposalId,
          expectedRevisionHash: options?.expectedRevisionHash,
          // 2026-10-28：如果给用户的修订意见前面拼上字段约束（见 REVISION_INSTRUCTIONS_PREFIX
          // 的注释，那里写了根因与现场）。用户没写意见时不要拼——空指令会让引擎那边
          // 收到一段「只有约束、没有要求」的话，模型更不知道该改什么。
          instructions: options?.instructions?.trim()
            ? `${REVISION_INSTRUCTIONS_PREFIX}\n${options.instructions}`
            : options?.instructions,
          sessionKey: resolved.sessionKey,
          sessionId: options?.coworkSessionId,
          idempotencyKey: options?.idempotencyKey,
        },
        // 修订要起一整个 agent run，给宽一点。
        REQUEST_REVISION_TIMEOUT_MS,
      );
    },
  );

  ipcMain.handle(
    SkillWorkshopIpcChannel.HistoryStatus,
    async (_event, options?: { agentId?: string }): Promise<SkillWorkshopIpcResponse<SkillHistoryScanResult>> =>
      respond<SkillHistoryScanResult>(
        'skills.proposals.historyStatus',
        withAgent(options?.agentId, {}),
      ),
  );

  ipcMain.handle(
    SkillWorkshopIpcChannel.HistoryScan,
    async (
      _event,
      options?: { agentId?: string; direction?: 'older' | 'newer' },
    ): Promise<SkillWorkshopIpcResponse<SkillHistoryScanResult>> =>
      respond<SkillHistoryScanResult>(
        'skills.proposals.historyScan',
        withAgent(options?.agentId, options?.direction ? { direction: options.direction } : {}),
        HISTORY_SCAN_TIMEOUT_MS,
      ),
  );

  ipcMain.handle(
    SkillWorkshopIpcChannel.GetSettings,
    async (): Promise<SkillWorkshopIpcResponse<SkillWorkshopSettings>> => {
      try {
        return { success: true, data: deps.getSettings() };
      } catch (error) {
        return { success: false, error: errorMessage(error) };
      }
    },
  );

  // Serialize settings writes with delivery so an older request cannot publish after a newer one.
  // Keep failed delivery dirty: an unchanged retry must still be able to reach the gateway.
  let settingsUpdateTail: Promise<unknown> = Promise.resolve();
  let settingsSyncPending = false;
  ipcMain.handle(
    SkillWorkshopIpcChannel.SetSettings,
    (
      _event,
      patch: Partial<SkillWorkshopSettings>,
    ): Promise<SkillWorkshopIpcResponse<SkillWorkshopSettings>> => {
      const update = settingsUpdateTail.then(async (): Promise<SkillWorkshopIpcResponse<SkillWorkshopSettings>> => {
        try {
          const current = deps.getSettings();
          const changed: Partial<SkillWorkshopSettings> = {};
          if (patch.autonomousEnabled !== undefined && patch.autonomousEnabled !== current.autonomousEnabled) {
            changed.autonomousEnabled = patch.autonomousEnabled;
          }
          if (patch.scanIntervalDays !== undefined && patch.scanIntervalDays !== current.scanIntervalDays) {
            changed.scanIntervalDays = patch.scanIntervalDays;
          }
          if (Object.keys(changed).length > 0) {
            deps.saveSettings(changed);
            settingsSyncPending = true;
          }
          if (settingsSyncPending) {
            // Local settings remain authoritative on failure; retry on the next settings request.
            // skills.workshop.autonomous.* is hot-reloadable: never request a gateway restart for these settings.
            try {
              const result = await deps.syncOpenClawConfig({ reason: 'skill-workshop-settings' });
              settingsSyncPending = !result.success;
              if (!result.success) console.warn('[skill-workshop] Settings config delivery was unsuccessful');
            } catch (error) {
              console.warn('[skill-workshop] Config sync after settings change failed', error);
            }
          }
          return { success: true, data: deps.getSettings() };
        } catch (error) {
          return { success: false, error: errorMessage(error) };
        }
      });
      settingsUpdateTail = update.catch((): undefined => undefined);
      return update;
    },
  );
}