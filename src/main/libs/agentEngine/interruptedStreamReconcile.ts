/**
 * 悬空流式消息收口（2026-11-25，会话 7d755520 报障「底部没模型名」）。
 *
 * 事故链：终稿 assistant 消息流式输出刚开始（0.6 秒的 delta）整个应用被硬杀
 * （主进程日志戛然而止——无 before-quit、无崩溃报告），81 秒后新进程启动。
 * 模型名的写入时机**刻意**绑定在轮子收尾（chat.final / usage 事件 /
 * finalizeStoppedStreamingMessage，见 openclawRuntimeAdapter segment-create 处
 * 的注释），而那些收尾路径全部活在主进程内存里——进程级死亡把它们整个跳过。
 * 重启后打开会话只是原样读库，那条消息永远停在 `isStreaming:true /
 * isFinal:false`，正文半截、底部模型名缺失（渲染侧 meta 行的 turnMetadata
 * 就取这条消息的 metadata，见 AssistantTurnBlock deferredMetaTarget）。
 *
 * 修复：cowork:session:get 读会话前先扫一遍，把**跨进程**悬空的流式 assistant
 * 消息收口成终态，模型名按 routing 台账（effectiveModel = 本轮实际执行模型，
 * 分类时即已知——信息从来没丢，缺的只是落库）回填。
 *
 * 护栏（顺序有讲究，别乱动）：
 * 1. 只碰 `type === 'assistant'` 且 `isStreaming === true && isFinal !== true`；
 * 2. isThinking / isCommentary / supersededByRecovery 的行不碰——它们有各自的
 *    归位逻辑（preamble 合并、incomplete-turn 取证，openclawRuntimeAdapter
 *    12740 行附近注释写明那些半截行是刻意留的现场证据），误碰会把半截思考
 *    升格成终稿正文；
 * 3. `timestamp >= 本进程启动` 的消息不碰——那是本进程在飞轮，终态由活跃轮
 *    自己的收尾路径负责（stopSession / 错误事件 / chat.final）。这条护栏
 *    同时保证窗口期内 session:get 高频重放不会误伤正在流式的轮。
 */
import { isOpenClawBookkeepingModel } from '../../../common/openclawModelMarkers';
import type { CoworkMessage, CoworkMessageMetadata, CoworkStore } from '../../coworkStore';
import { readRecentRoutingLedgerBySession } from './routingLedger';

/**
 * 进程启动时刻（模块加载时取一次）。晚于它的消息属于本进程的轮次。
 * 取「模块加载」而不是「首次调用」：main.ts 顶部即 import，早于任何
 * IPC / 轮次，足够保守。
 */
const PROCESS_START_MS = Date.now();

/** 本进程已扫过的会话（纯优化；真正的幂等靠库层 isFinal 翻转）。 */
const reconciledSessions = new Set<string>();

/**
 * 台账行与悬空消息的配对窗口：台账 ts 是轮子开头的分类时刻，悬空消息在
 * 轮中产生，恒有 台账 ts < 消息 ts。窗口只用来排除「消息之后才开始的新轮」
 * （重启后用户又发了一条），别放大——放大会把新轮的模型安到旧轮头上。
 */
const LEDGER_MATCH_WINDOW_MS = 60_000;

/** 会话尾部扫描长度（user/assistant 计）。悬空消息永远靠近轮尾，200 条足够。 */
const SCAN_TAIL_LIMIT = 200;

/** 测试复位：清会话去重表。台账自身的复位走 routingLedger 的 reset。 */
export function resetInterruptedStreamReconcileForTest(): void {
  reconciledSessions.clear();
}

const isDanglingStreamingAssistantMessage = (message: CoworkMessage, nowMs: number): boolean => {
  if (message.type !== 'assistant') return false;
  const metadata = message.metadata;
  if (!metadata || typeof metadata !== 'object') return false;
  if (metadata.isStreaming !== true) return false;
  if (metadata.isFinal === true) return false;
  if (metadata.isThinking === true) return false;
  if (metadata.isCommentary === true) return false;
  if (metadata.supersededByRecovery === true) return false;
  // 本进程在飞轮（含引擎 payload 自带 timestamp 的行）一律跳过。
  if (message.timestamp >= nowMs) return false;
  return true;
};

/**
 * 按路由台账解析悬空消息所属轮次的实际执行模型。
 * 取「消息时间窗内最新一条」的 effectiveModel（注意不是 `model` 字段——那是
 * 分类器模型；effectiveModel 才是本轮执行模型，openclaw 侧写入）。窗口内最新
 * 一条不可用（缺 / 空 / 记账标记）就返回 null——宁可模型名空着，也不拿更早
 * 轮次的模型冒充（诚实空值，同台账 effectiveModel 的口径）。
 */
export function resolveInterruptedTurnModelFromLedger(
  sessionId: string,
  messageTimestampMs: number,
): string | null {
  const entries = readRecentRoutingLedgerBySession(sessionId, 5);
  for (const entry of entries) {
    const ts = Date.parse(typeof entry?.ts === 'string' ? entry.ts : '');
    if (!Number.isFinite(ts)) continue;
    if (ts > messageTimestampMs + LEDGER_MATCH_WINDOW_MS) continue;
    const model = typeof entry.effectiveModel === 'string' ? entry.effectiveModel.trim() : '';
    if (!model || isOpenClawBookkeepingModel(model)) return null;
    return model;
  }
  return null;
}

/**
 * 收口一个会话里跨进程悬空的流式 assistant 消息。
 * 返回收口条数。幂等（库层 isFinal 翻转 + 进程内 Set），失败不抛——读路径
 * （cowork:session:get）绝不能因为补偿逻辑挂掉而读不出会话。
 */
export function reconcileInterruptedStreamingMessages(
  store: CoworkStore,
  sessionId: string,
  options: {
    nowMs?: number;
    resolveTurnModel?: (sessionId: string, messageTimestampMs: number) => string | null;
  } = {},
): number {
  try {
    if (reconciledSessions.has(sessionId)) return 0;
    reconciledSessions.add(sessionId);

    if (!store.getSession(sessionId)) return 0;

    const nowMs = options.nowMs ?? PROCESS_START_MS;
    const resolveTurnModel = options.resolveTurnModel ?? resolveInterruptedTurnModelFromLedger;
    const candidates = store.getRecentConversationMessages(sessionId, SCAN_TAIL_LIMIT);

    let finalizedCount = 0;
    for (const message of candidates) {
      if (!isDanglingStreamingAssistantMessage(message, nowMs)) continue;

      const existingModel = typeof message.metadata?.model === 'string' && message.metadata.model.trim()
        ? message.metadata.model
        : '';
      // 与 finalizeStoppedStreamingMessage 同口径：剥掉残留空串再 spread，
      // 别让流式阶段的 `model: ''` 穿过守卫活到终态。
      const { model: _staleEmptyModel, ...existingMetadata } = message.metadata ?? {};
      const backfilledModel = existingModel
        || resolveTurnModel(sessionId, message.timestamp)
        || '';
      const metadata: CoworkMessageMetadata = {
        ...existingMetadata,
        isStreaming: false,
        isFinal: true,
        interruptedByRestart: true,
        ...(backfilledModel ? { model: backfilledModel } : {}),
      };
      store.updateMessage(sessionId, message.id, { metadata });
      finalizedCount += 1;

      // [CoworkModelLabel] 契约（openclawRuntimeAdapter.logAssistantModelLabel）：
      // metadata.model 的每个写入方都在这个前缀下留痕，否则下次排查模型名问题
      // 时日志链就断在我们手里。
      console.log(
        `[CoworkModelLabel] restart-reconcile session=${sessionId} message=${message.id} `
        + `before=${existingModel || 'none'} after=${backfilledModel || 'none'} `
        + `source=${existingModel ? 'existing' : backfilledModel ? 'routing-ledger' : 'none'}`,
      );
      console.log(
        `[InterruptedStreamReconcile] finalized dangling streaming message in session ${sessionId} `
        + `(created ${new Date(message.timestamp).toISOString()}), model=${backfilledModel || 'unknown'}.`,
      );
    }
    return finalizedCount;
  } catch (error) {
    // 补偿逻辑永远不挡读路径。
    console.warn(
      '[InterruptedStreamReconcile] failed (session load continues):',
      error instanceof Error ? error.message : String(error),
    );
    return 0;
  }
}
