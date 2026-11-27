import fs from 'fs';
import path from 'path';
import { describe, expect, test } from 'vitest';

// main.ts is the Electron entry point: importing it boots the whole app, so these
// assertions read the source instead (same approach as main.repairGatewayState.test.ts).
//
// 2026-11-30 根治「标准报价不得低于8折」（诊断包 24ae0ae4 / NextWorkTest 1.1.1）：
// startSession 的 .catch 只广播 cowork:stream:error、不写库 —— pre-engine 阶段
// （ensureGatewayClientReady 网关客户端连接超时，runId 尚未生成）的失败没有任何
// settle，DB 里 status 永远 running，用户切回会话就是「一直在思考/重试」。三处
// IPC catch（startSession / 天气合成轮 continue / 主 continue）原本三份漂移实现，
// 本次收编成 settleCoworkTurnFailure 一份。下面的断言都是 load-bearing：去掉任何
// 一条都会把某个失败面重新裸露出去。
const mainSource = fs.readFileSync(path.resolve('src/main/main.ts'), 'utf8');

const settleHelperSource = (() => {
  const start = mainSource.indexOf('const settleCoworkTurnFailure = (');
  const end = mainSource.indexOf('const shouldRefreshServerQuotaForSession =');
  if (start < 0 || end <= start) {
    return '';
  }
  return mainSource.slice(start, end);
})();

describe('cowork IPC turn-failure settle helper', () => {
  test('reads the helper implementation out of main.ts', () => {
    expect(settleHelperSource).not.toBe('');
  });

  test('persists the error status in the store — the 2026-11-30 root cause', () => {
    // 会话必须在 DB 里落成 error，否则切回会话/重启后 loadSession 读回 running，
    // 界面上就是无休止的「思考中」。这是本次修复的核心断言。
    expect(settleHelperSource).toContain("coworkStore.updateSession(sessionId, { status: 'error' })");
  });

  test('keeps the still-running rejection on its own path without settling', () => {
    // 「上一轮还在跑」不是失败：置 error 会把正在跑的那一轮的终态抹掉
    // （2026-10-13 实证）。必须走 sendCoworkStreamErrorEvent 后 return。
    expect(settleHelperSource).toContain('if (isSessionStillRunningErrorMessage(errorMessage)) {');
    expect(settleHelperSource).toContain('sendCoworkStreamErrorEvent(sessionId, errorMessage);');
  });

  test('keeps the two-condition duplicate short-circuit from the 2026-10-10 incident', () => {
    // status=error 只是必要条件：① 尾条可见错误；② 近 5 条同文案 system。
    // 缺任何一条都会白落消息（「重试后两个报错」）或把新原因的失败误吞成静默。
    expect(settleHelperSource).toContain('if (existing?.status === \'error\') {');
    expect(settleHelperSource).toContain('if (tailIsVisibleError) return;');
    expect(settleHelperSource).toContain('getRecentSessionMessages(sessionId, 5)');
    expect(settleHelperSource).toContain('if (duplicateError) return;');
  });

  test('persists a visible system error message and broadcasts it with persisted:true', () => {
    // 后台失败必须在 store 留痕（2026-09-27 实证），renderer 收 persisted:true
    // 只做收尾、不再补内存消息 —— 同一次失败在对话里只有一条报错。
    expect(settleHelperSource).toContain("coworkStore.addMessage(sessionId, {");
    expect(settleHelperSource).toContain('persisted: true,');
  });

  test('broadcasts the error session status so the left-rail red cross lights up', () => {
    // 左侧任务列表只认 StreamSessionStatus 事件（2026-11-10「什么是星枢」定案，
    // 与 runtime.on('error') 的兜底广播同一理由）。
    expect(settleHelperSource).toContain('CoworkIpcChannel.StreamSessionStatus');
  });

  test('all three IPC runtime catches route through the helper', () => {
    // startSession + 天气合成轮 continue + 主 continue —— 三处各自漂移正是
    // 2026-11-30 事故的根源（贫瘠版 catch 不写库）。任何一处脱离 helper 都会
    // 把那个入口的 pre-engine 失败重新裸露出去。
    const callCount = mainSource.split('settleCoworkTurnFailure(').length - 1;
    // 1 定义 + 3 调用点 = 出现 4 次「settleCoworkTurnFailure(」；定义处是
    // 「settleCoworkTurnFailure = (」，不计数。
    expect(callCount).toBe(3);
  });

  test('settle classifies the error and persists errorKey + localized copy (2026-11-17)', () => {
    // 诊断包 870cb238（「生成一份关于保护环境的md」）：起跑段网关连接超时的
    // system 消息此前只有英文原文 + isError —— 渲染侧 hasNamedCause 对它全假
    // （无 errorKey、原文认不出），错误条（warning 组件）一次都不弹，用户看到
    // 「发了消息没有任何返回」的空跑。用户拍板「要么成功，要么失败；失败显示
    // warning 组件」：settle 现在落 errorKey（渲染侧 key 压过文案的第一判据）
    // + 中文译文正文；原始错误文本保留在 metadata.error。三条断言都是
    // load-bearing，去掉任何一条错误条都会重新哑掉。
    expect(settleHelperSource).toContain('const settledErrorKey = classifyErrorKey(errorMessage);');
    expect(settleHelperSource).toContain('...(settledErrorKey ? { errorKey: settledErrorKey } : {}),');
    expect(settleHelperSource).toContain('const settledDisplayMessage = settledErrorKey ? t(settledErrorKey) : errorMessage;');
  });

  test('pre-engine connect timeout retries the current turn before settling (2026-11-17)', () => {
    // 同一现场的另一半：网关慢启动窗口里起跑超时，不能直接判死会话（用户口径
    // 「空跑实在不行，当前重试」）。三个 IPC catch 都先走
    // retryPreEngineFailureOnce —— 判据只认 GatewayConnectTimeout（唯一实证
    // 「网关稍后必然 ready、重试必解」的形态），每会话一次防循环，redrive 成功
    // 则不落任何错误。缺任何一条接线，那个入口的超时都会跳过重试直接判死。
    const retryHelperSource = (() => {
      const start = mainSource.indexOf('const retryPreEngineFailureOnce = async (');
      const end = mainSource.indexOf('/**\n * IPC 链路 runtime 调用');
      if (start < 0) return '';
      return mainSource.slice(start, end > start ? end : undefined);
    })();
    expect(retryHelperSource).not.toBe('');
    // 判据收窄到这一个 key + 每会话一次的闸。
    expect(retryHelperSource)
      .toContain("classifyErrorKey(errorMessage) !== CoworkErrorI18nKey.GatewayConnectTimeout");
    expect(retryHelperSource).toContain('preEngineRetryUsedSessionIds.has(sessionId)');
    // 三个 catch 点全部接线。
    const wiredCount = mainSource.split('retryPreEngineFailureOnce(').length - 1;
    // 1 定义 + 3 调用点 = 4；定义处是「retryPreEngineFailureOnce = async (」不计数。
    expect(wiredCount).toBe(3);
  });
});
