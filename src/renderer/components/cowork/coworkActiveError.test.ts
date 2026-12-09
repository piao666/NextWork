import { describe, expect, test } from 'vitest';

import { classifyErrorKey, CoworkErrorI18nKey } from '../../../common/coworkErrorClassify';
import { i18nService } from '../../services/i18n';
import type { CoworkMessage } from '../../types/cowork';
import {
  hasSuccessfulReplyAfter,
  hasUserMessageAfter,
  isCoworkErrorBearingMessage,
  isFailureNoticeMessage,
  isTranscriptTurnStillRunning,
  resolveActiveCoworkError,
  resolveCoworkErrorGroupDisplay,
  resolveCoworkErrorGroupDisplaysByRun,
  resolveStaleConversationOnlyErrorIds,
  resolveSupersededCoworkErrorIds,
} from './coworkActiveError';

const message = (
  overrides: Pick<CoworkMessage, 'id' | 'type'> & Partial<CoworkMessage>,
): CoworkMessage => ({
  content: '',
  timestamp: 1,
  ...overrides,
});

/**
 * 【2026-12-07 现场】「查询张尊桥上周的考勤」→ 模型响应超时。
 *
 * 主进程把这类失败落成一条**不带 metadata.error、只带 errorKey 的中性提示**
 *（2026-10-22 的做法，为的是不出现「重试」按钮）。此前渲染层因此不把它当报错：
 * warning 不弹，底部那行「任务执行失败」又因为「warning 没弹」照常显示 → 并排两条。
 *
 * 这组用例钉住用户同日拍板的两条口径：
 *   ① 最新的报错不管什么类型都走 warning（这条也不例外）；
 *   ② err 与 warning 互斥 —— 报错是最新时走 warning，成为历史后走对话流里的文本卡。
 */
const modelResponseTimeoutNotice = (id: string): CoworkMessage => message({
  id,
  type: 'system',
  content: i18nService.t(CoworkErrorI18nKey.ModelResponseTimeoutNotice),
  // 与 openclawRuntimeAdapter handleChatError 的中性提示分支逐字段一致：只有 errorKey。
  metadata: { errorKey: CoworkErrorI18nKey.ModelResponseTimeoutNotice },
});

describe('模型响应超时的中性提示（2026-12-07）', () => {
  test('它是报错：不带 metadata.error 也被认作「这一轮失败了」', () => {
    const notice = modelResponseTimeoutNotice('n-timeout');
    expect(notice.metadata?.error).toBeUndefined();
    expect(isFailureNoticeMessage(notice)).toBe(true);
    expect(isCoworkErrorBearingMessage(notice)).toBe(true);
  });

  test('是最新的报错时上抬 warning，且照常显示「重试」按钮', () => {
    const active = resolveActiveCoworkError([
      message({ id: 'u1', type: 'user', content: '查询张尊桥上周的考勤' }),
      modelResponseTimeoutNotice('n-timeout'),
    ]);
    expect(active).not.toBeNull();
    expect(active?.messageId).toBe('n-timeout');
    expect(active?.title).toBe('模型响应超时，稍后再试，或更换其他模型。');
    // 2026-12-08 用户拍板：这类失败恢复「重试」按钮（重试会带回原图），不再有隐藏按钮的标记。
    expect(active).not.toHaveProperty('retrySuppressed');
    expect(active?.cronAgentDeleted).toBe(false);
  });

  test('网络中断的中性提示同口径', () => {
    const notice = message({
      id: 'n-network',
      type: 'system',
      content: i18nService.t(CoworkErrorI18nKey.NetworkErrorNotice),
      metadata: { errorKey: CoworkErrorI18nKey.NetworkErrorNotice },
    });
    const active = resolveActiveCoworkError([
      message({ id: 'u1', type: 'user', content: '帮我看下这个' }),
      notice,
    ]);
    expect(active?.messageId).toBe('n-network');
    expect(active).not.toHaveProperty('retrySuppressed');
  });

  test('超时那一轮带了附件：重试载荷里留有预览图，重试据此读回原图', () => {
    // 2026-12-08 线上现场（诊断包「合同内容整理(续1)」）：带 10 页 PDF 的那一轮超时，之后
    // 重发出去的请求里一张图都没有，模型回「没有看到附件」。落库的 user 消息里只有预览图
    // （没有 imageAttachments），所以重试能否带回原图，取决于这里有没有把预览图带上。
    const previews = [
      {
        name: '合同.pdf',
        mimeType: 'image/webp',
        base64Data: 'AAAA',
        originalMimeType: 'image/png',
        originalSizeBytes: 10,
        localPath: 'D:\\docs\\合同.pdf',
        isPreview: true as const,
      },
      {
        name: '合同.pdf',
        mimeType: 'image/webp',
        base64Data: 'BBBB',
        originalMimeType: 'image/png',
        originalSizeBytes: 10,
        localPath: 'D:\\docs\\合同.pdf',
        isPreview: true as const,
      },
    ];
    const active = resolveActiveCoworkError([
      message({
        id: 'u1',
        type: 'user',
        content: '根据附件用一段话整理合同交付内容，50~100字',
        metadata: { imageAttachmentPreviews: previews },
      }),
      modelResponseTimeoutNotice('n-timeout'),
    ]);
    expect(active?.retryPrompt).toBe('根据附件用一段话整理合同交付内容，50~100字');
    expect(active?.retryPayload.imageAttachmentPreviews).toEqual(previews);
  });

  test('之后用户又发了消息 → 它成为历史，warning 收掉（回到对话流的文本卡）', () => {
    expect(resolveActiveCoworkError([
      message({ id: 'u1', type: 'user', content: '查询张尊桥上周的考勤' }),
      modelResponseTimeoutNotice('n-timeout'),
      message({ id: 'u2', type: 'user', content: '再试一次' }),
    ])).toBeNull();
  });

  test('只有这两个中性提示算报错：成功告知（静默完成）不算', () => {
    const silent = message({
      id: 'n-silent',
      type: 'system',
      content: i18nService.t(CoworkErrorI18nKey.CronSilentCompletion),
      metadata: { errorKey: CoworkErrorI18nKey.CronSilentCompletion },
    });
    expect(isFailureNoticeMessage(silent)).toBe(false);
    expect(isCoworkErrorBearingMessage(silent)).toBe(false);
  });
});

/**
 * 【2026-12-09 用户口径，最终版】
 *
 *   - 「已自动停止：连续 12 次工具调用失败…」等三种系统硬停 —— 是这一轮的**收场报错**：
 *     落库带 metadata.error + errorKey，是最新一轮时上抬 warning，成为历史后在对话流里
 *     显示文本。
 *   - 「[模型未输出内容] 模型已完成思考但未生成可见回复…」—— **不是报错**：它在一轮还在
 *     执行的中间写入，落库只带正文，在对话的执行记录里显示成一条文本提示（与 1.2.3 及更早
 *     版本一致），永远不上 warning。同日稍早曾让它带上报错标记，结果它和「正在处理工具
 *     结果…」并排挂在输入框上方（Win 测试机 1.2.3「查一下昨天云合霸屏榜前十」、本机会话
 *     0e435a77），用户当场推翻。
 *
 * 这组用例用与主进程落库逐字段一致的消息形态，把两种提示各自的归属钉住。
 * 对应的主进程用例见 openclawRuntimeAdapter.test.ts：
 *   - the consecutive-failure hard stop is stored as an error …
 *   - the thinking-only hint is a plain system notice, not an error …
 */
const systemStoppedTurn = (id: string, content: string): CoworkMessage => message({
  id,
  type: 'assistant',
  content,
  // 与 openclawRuntimeAdapter.stopTurnWithSystemNotice 逐字段一致。
  metadata: { error: content, errorKey: CoworkErrorI18nKey.TurnStoppedBySystem },
});

const thinkingOnlyHint = (id: string): CoworkMessage => message({
  id,
  type: 'system',
  // 与 openclawRuntimeAdapter.completeDeferredChatFinalNow 的提示分支逐字段一致：只有正文。
  content: '[模型未输出内容] 模型已完成思考但未生成可见回复。你可以继续对话，让模型重新输出结果。',
});

describe('系统中止这一轮的提示走 warning（2026-12-09）', () => {
  test('「已自动停止」是报错：带 metadata.error，被认作「这一轮失败了」', () => {
    const stopped = systemStoppedTurn(
      'm-stopped',
      '已自动停止：连续 12 次工具调用失败，为避免无限重试已中止本轮。请稍后重试，或换一种问法。',
    );
    expect(isCoworkErrorBearingMessage(stopped)).toBe(true);
  });

  test('三种「已自动停止」都是报错 —— 不靠整句文案比对，靠 errorKey + metadata.error', () => {
    const copies = [
      '已自动停止：本次对话的工具调用次数超过上限（200 次系统上限）。建议把任务拆成几个更小的步骤再试。',
      '已自动停止：连续 12 次工具调用失败，为避免无限重试已中止本轮。请稍后重试，或换一种问法。',
      '已自动停止：同一个工具调用被用完全相同的参数重复了 20 次，任务没有继续推进。请确认这一步是不是已经做完了，或调整需求后再试。',
    ];
    for (const copy of copies) {
      expect(isCoworkErrorBearingMessage(systemStoppedTurn(`m-${copies.indexOf(copy)}`, copy))).toBe(true);
    }
  });

  test('它是最新消息时上抬 warning：标题是那句原文，重试重发上一条用户消息', () => {
    const copy = '已自动停止：连续 12 次工具调用失败，为避免无限重试已中止本轮。请稍后重试，或换一种问法。';
    const active = resolveActiveCoworkError([
      message({ id: 'u1', type: 'user', content: '调研一下今年春节旅游聚集地及大家出行的热潮，数据类的给我对应的图表展示' }),
      message({ id: 't1', type: 'tool_use', content: 'Using tool: tool_call', metadata: { toolUseId: 'c1', toolName: 'tool_call' } }),
      systemStoppedTurn('m-stopped', copy),
    ]);
    expect(active).not.toBeNull();
    expect(active?.messageId).toBe('m-stopped');
    // 正文带运行时数字，标题就是落库的那句原文，不走 i18n 整句替换。
    expect(active?.title).toBe(copy);
    expect(active?.retryPrompt).toBe('调研一下今年春节旅游聚集地及大家出行的热潮，数据类的给我对应的图表展示');
    // 不属于输出上限 / 上下文溢出那几种形态 —— 那些会被换成提问卡片，不该落到这里。
    expect(active?.outputLimitStopped).toBe(false);
    expect(active?.contextOverflow).toBe(false);
    expect(active?.modelNoVisibleReply).toBe(false);
  });

  test('修复前的形态（只有正文、不带报错标记）仍然不是报错 —— 钉住修复前后的差别', () => {
    const legacy = message({
      id: 'm-legacy',
      type: 'assistant',
      content: '已自动停止：连续 12 次工具调用失败，为避免无限重试已中止本轮。请稍后重试，或换一种问法。',
      metadata: { stoppedByUser: true },
    });
    expect(isCoworkErrorBearingMessage(legacy)).toBe(false);
    // 存量会话里修复前落的那条不会突然弹 warning（它没有报错标记）。
    expect(resolveActiveCoworkError([
      message({ id: 'u1', type: 'user', content: '调研一下' }),
      legacy,
    ])).toBeNull();
  });

  test('之后用户又发了消息 → 它成为历史，warning 收掉', () => {
    expect(resolveActiveCoworkError([
      message({ id: 'u1', type: 'user', content: '调研一下' }),
      systemStoppedTurn('m-stopped', '已自动停止：连续 12 次工具调用失败，为避免无限重试已中止本轮。请稍后重试，或换一种问法。'),
      message({ id: 'u2', type: 'user', content: '换一种问法再试' }),
    ])).toBeNull();
  });

  test('「[模型未输出内容]」不是报错：只在执行记录里显示文本，永远不上 warning', () => {
    // 报错情况：一轮还在执行的中途，客户端等了一会儿没等到后续输出，补了这条提示。
    // 用户口径（2026-12-09）：它在对话的执行记录里跟以前一样显示，不上输入框上方的 warning。
    const hint = thinkingOnlyHint('m-thinking');
    expect(isCoworkErrorBearingMessage(hint)).toBe(false);
    // 即使它是转录的最后一条，也不会被当成「最新的报错」。
    expect(resolveActiveCoworkError([
      message({ id: 'u1', type: 'user', content: '调研一下今年春节旅游聚集地' }),
      hint,
    ])).toBeNull();
    // 它后面跟着别的消息时，同样不影响前面的报错判定（它是中性提示，不算「对话已推进」）。
    const stopped = systemStoppedTurn('m-stopped', '已自动停止：连续 12 次工具调用失败，为避免无限重试已中止本轮。请稍后重试，或换一种问法。');
    const active = resolveActiveCoworkError([
      message({ id: 'u1', type: 'user', content: '调研一下今年春节旅游聚集地' }),
      stopped,
      hint,
    ]);
    expect(active?.messageId).toBe('m-stopped');
  });
});

/**
 * 【2026-12-09 用户口径】「最新的报错走 warning，历史报错走 error 文本；执行过程中正在
 * 执行，不要一直显示 warning；执行完成、成功返回了就不要再显示报错。」
 *
 * 现场（本机会话 0e435a77）：自动重试拿到空结束 → 客户端误写「[模型未输出内容]」并把
 * 会话标成已完成 → 52 秒后引擎里还在跑的原轮被重新接收，界面回到「执行中」，可那条
 * 误报留在转录尾部，warning 在「正在处理工具结果…」上面挂了十分钟。
 *
 * 「执行中不显示」的判据收在 isTranscriptTurnStillRunning；「成功后不显示」「历史走
 * 文本」这两条是 resolveActiveCoworkError 的既有行为，这里一并钉住，三条口径不散架。
 */
describe('执行过程中不显示 warning（2026-12-09）', () => {
  test('会话还在运行 → 仍在执行', () => {
    expect(isTranscriptTurnStillRunning({ sessionStatus: 'running' })).toBe(true);
  });

  test('会话是「已完成」的终态 → 不算执行中（此时最新的报错就该上 warning）', () => {
    for (const sessionStatus of ['completed', 'idle', 'error']) {
      expect(isTranscriptTurnStillRunning({ sessionStatus })).toBe(false);
    }
  });

  test('上下文整理中 / 子代理还在跑 → 仍算执行中（即使父会话已被标成完成）', () => {
    expect(isTranscriptTurnStillRunning({ sessionStatus: 'completed', isContextBusy: true })).toBe(true);
    expect(isTranscriptTurnStillRunning({ sessionStatus: 'completed', hasRunningSubagents: true })).toBe(true);
  });

  test('会话状态未知时不算执行中 —— 状态拿不到不该把 warning 永远挡住', () => {
    expect(isTranscriptTurnStillRunning({})).toBe(false);
    expect(isTranscriptTurnStillRunning({ sessionStatus: null })).toBe(false);
    expect(isTranscriptTurnStillRunning({ sessionStatus: undefined })).toBe(false);
  });

  test('现场还原：执行中转录尾部有报错 → 报错本身仍被认作最新报错（只是不端上 warning）', () => {
    // 报错情况：一轮以「已自动停止」收场（这是真正的收场报错），随后会话仍在执行。
    // activeError 不能因为「执行中」而变空 —— 它还要喂「流式状态残留自动复位」那段自愈。
    const stopped = systemStoppedTurn('m-stopped', '已自动停止：连续 12 次工具调用失败，为避免无限重试已中止本轮。请稍后重试，或换一种问法。');
    const active = resolveActiveCoworkError([
      message({ id: 'u1', type: 'user', content: '调研一下今年春节旅游聚集地' }),
      message({ id: 't1', type: 'tool_use', content: 'Using tool: exec', metadata: { toolUseId: 'c1', toolName: 'exec' } }),
      stopped,
    ]);
    expect(active?.messageId).toBe('m-stopped');
    // 执行中：不显示 warning，这组报错回到对话流按文本显示。
    expect(isTranscriptTurnStillRunning({ sessionStatus: 'running' })).toBe(true);
  });

  // 报错情况：一轮执行到一半报错，随后触发重试（自动或手动）。
  // 用户口径（2026-12-09，原话「大模型自动重试，跟手动重试没区别……只要任务发出，那么就
  // 按照对话过程中处理」）：中断的那一刻走 warning；重试一发起，旧报错退到对话流里按
  // error 文本显示；重试后的新一轮如果又报错，新报错重新走 warning。
  test('重试一发起（活动时间线末条为「正在重试」）就算执行中 —— 哪怕会话状态还没变成运行中', () => {
    // 自动重试**发起**的那一刻，主进程只广播 Retrying，会话状态要等重试真正发出去才变
    // running。所以只靠 sessionStatus 会漏掉这段等待期。
    expect(isTranscriptTurnStillRunning({ sessionStatus: 'completed', isRetrying: true })).toBe(true);
    expect(isTranscriptTurnStillRunning({ sessionStatus: 'idle', isRetrying: true })).toBe(true);
    // 不在重试、也不在运行 → 不算执行中（最新的报错照常上 warning）。
    expect(isTranscriptTurnStillRunning({ sessionStatus: 'idle', isRetrying: false })).toBe(false);
  });

  test('执行完成且成功返回 → 不再显示报错（成功回复之后没有新的报错）', () => {
    const active = resolveActiveCoworkError([
      message({ id: 'u1', type: 'user', content: '调研一下今年春节旅游聚集地' }),
      systemStoppedTurn('m-stopped', '已自动停止：连续 12 次工具调用失败，为避免无限重试已中止本轮。请稍后重试，或换一种问法。'),
      message({ id: 'u2', type: 'user', content: '换一种问法再试' }),
      message({ id: 'a1', type: 'assistant', content: '今年春节国内出游 5.96 亿人次，下面用图表展示。' }),
    ]);
    expect(active).toBeNull();
    expect(isTranscriptTurnStillRunning({ sessionStatus: 'completed' })).toBe(false);
  });

  test('执行完成、以报错收场 → 最新的报错上 warning', () => {
    const active = resolveActiveCoworkError([
      message({ id: 'u1', type: 'user', content: '调研一下今年春节旅游聚集地' }),
      systemStoppedTurn('m-stopped', '已自动停止：连续 12 次工具调用失败，为避免无限重试已中止本轮。请稍后重试，或换一种问法。'),
    ]);
    expect(active?.messageId).toBe('m-stopped');
    expect(isTranscriptTurnStillRunning({ sessionStatus: 'idle' })).toBe(false);
  });
});

/**
 * 【2026-12-09 用户口径】「最终结果执行成功了，报错就走 error，在上下文里面显示」。
 *
 * 报错情况：一轮对话半路报错后继续跑，最终产出了交付文件，但最后一条仍是报错
 *（现场：本机会话 0e435a77，14:25 那一轮 —— 写出 spring-festival-data.md 之后画图表
 * 连续失败、被系统停止，最后一条是「已自动停止」）。这一轮算成功：报错走对话流文本，
 * 不上输入框上方的 warning。
 * 成功的标准（用户选定）：这一轮里有**交付文件**；中途写的脚本不算。
 */
describe('这一轮有交付文件就算成功，报错走对话流文本（2026-12-09）', () => {
  const STOP_COPY = '已自动停止：连续 12 次工具调用失败，为避免无限重试已中止本轮。请稍后重试，或换一种问法。';
  const buildTurn = (): CoworkMessage[] => [
    message({ id: 'u1', type: 'user', content: '调研一下今年春节旅游聚集地' }),
    message({ id: 'w1', type: 'tool_use', content: 'Using tool: write', metadata: { toolUseId: 'call-write', toolName: 'write' } }),
    message({ id: 'r1', type: 'tool_result', content: 'Successfully wrote 6823 bytes', metadata: { toolUseId: 'call-write', toolName: 'write' } }),
    systemStoppedTurn('m-stopped', STOP_COPY),
  ];

  test('现场还原：有交付文件 → 不上 warning', () => {
    expect(resolveActiveCoworkError(buildTurn(), {
      // spring-festival-data.md：界面上那张文件卡片对应的消息。
      artifacts: [{ messageId: 'r1', type: 'markdown' }],
    })).toBeNull();
  });

  test('各种交付文件类型都算：文档、图片、网页、视频、音频、文本', () => {
    for (const type of ['document', 'image', 'html', 'video', 'audio', 'text', 'markdown', 'svg', 'mermaid']) {
      expect(resolveActiveCoworkError(buildTurn(), { artifacts: [{ messageId: 'r1', type }] })).toBeNull();
    }
  });

  test('只有中途写的脚本（code）→ 不算成功，报错照常上 warning', () => {
    const active = resolveActiveCoworkError(buildTurn(), { artifacts: [{ messageId: 'r1', type: 'code' }] });
    expect(active?.messageId).toBe('m-stopped');
  });

  test('没有任何产出文件 → 报错照常上 warning', () => {
    const active = resolveActiveCoworkError(buildTurn(), { artifacts: [] });
    expect(active?.messageId).toBe('m-stopped');
    // 不传产出文件（存量调用方式）时行为不变。
    expect(resolveActiveCoworkError(buildTurn())?.messageId).toBe('m-stopped');
  });

  test('交付文件属于之前某一轮 → 不算本轮成功，本轮的报错照常上 warning', () => {
    const messages: CoworkMessage[] = [
      message({ id: 'u0', type: 'user', content: '上一次的请求' }),
      message({ id: 'r0', type: 'tool_result', content: 'ok', metadata: { toolUseId: 'c0', toolName: 'write' } }),
      message({ id: 'a0', type: 'assistant', content: '上一次的结果。', metadata: { isFinal: true } }),
      ...buildTurn(),
    ];
    expect(resolveActiveCoworkError(messages, { artifacts: [{ messageId: 'r0', type: 'markdown' }] })?.messageId)
      .toBe('m-stopped');
  });

  test('交付文件对应的消息不在对话记录里（已被压缩清掉）→ 不计入', () => {
    expect(resolveActiveCoworkError(buildTurn(), { artifacts: [{ messageId: 'missing', type: 'markdown' }] })?.messageId)
      .toBe('m-stopped');
  });
});

const idleTimeoutError = (id: string): CoworkMessage => message({
  id,
  type: 'system',
  content: 'LLM idle timeout',
  metadata: { error: 'LLM idle timeout', isError: true },
});

test('postpaid active and historical errors change only the balance title', () => {
  const userMessage = message({ id: 'postpaid-user', type: 'user', content: '生成报告' });
  const errorMessage = message({
    id: 'postpaid-error',
    type: 'system',
    content: CoworkErrorI18nKey.InsufficientBalance,
    metadata: {
      isError: true,
      error: 'insufficient_balance',
      errorDetail: { httpCode: '402', rawErrorPreview: 'insufficient_balance' },
    },
  });
  const messages = [userMessage, errorMessage];
  const prepaid = resolveActiveCoworkError(messages, { isPostpaid: false });
  const postpaid = resolveActiveCoworkError(messages, { isPostpaid: true });
  expect(prepaid).not.toBeNull();
  expect(prepaid?.title).toBe(i18nService.t('coworkErrorEnterpriseInsufficientBalance'));
  expect(postpaid).toEqual({
    ...prepaid,
    title: '您的企业使用授信额度不足，请联系商务人员',
  });
  expect(resolveCoworkErrorGroupDisplay([errorMessage], {
    turnStart: userMessage,
    isPostpaid: true,
  })).toEqual({
    ...resolveCoworkErrorGroupDisplay([errorMessage], { turnStart: userMessage }),
    title: postpaid?.title,
  });
});

test('尾部有未处理的错误时才给出可重试的错误状态', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '帮我看下这个' }),
    idleTimeoutError('e1'),
  ]);

  expect(result?.messageId).toBe('e1');
  expect(result?.title).toBe('模型响应超时，请稍后重试，或更换模型。');
  expect(result?.retryPrompt).toBe('帮我看下这个');
  expect(result?.detailLine).toBeNull();
});

test('尾部是正常回复时不展示', () => {
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '帮我看下这个' }),
    message({ id: 'a1', type: 'assistant', content: '好的，我看完了' }),
  ])).toBeNull();
});

// 2026-11-11 微信镜像会话现场（会话 931e5b01）：IM 播报型任务的投递产物没有
// user 唤醒消息分轮 —— 「你好」起的 turn 把后续所有投递条全装在一起，报错与
// 成功投递交替出现。旧判据「turn 内错误之后跟着成功回复 = 已覆盖」把两条历史
// 报错全判过时吞掉（数据在库里、界面看不到）。修法两层：① 终局型错误
// （丢终态/重启打断，run 已死不可能同轮续跑）整族排除在覆盖语义外；② 瞬态
// 错误（余额/限流，同轮充值续跑形态）加 15 分钟同轮窗 + 按窗收窄吞卡粒度。
test('IM 播报 turn 内跨轮成功投递不吞历史报错卡', () => {
  const cronFailure = (id: string, ts: number): CoworkMessage => message({
    id,
    type: 'system',
    content: '本次定时任务运行失败：这一轮没有跑完，也没有任何结果。常见原因是运行过程中应用退出或被重启。',
    timestamp: ts,
    metadata: {
      isError: true,
      error: '本次定时任务运行失败：这一轮没有跑完，也没有任何结果。常见原因是运行过程中应用退出或被重启。',
      errorKey: CoworkErrorI18nKey.CronRunNoResult,
    },
  });
  const delivery = (id: string, ts: number): CoworkMessage => message({
    id,
    type: 'assistant',
    content: '## 娱乐热点速递 · 2026-11-11（深夜场）',
    timestamp: ts,
  });
  // 现场形状：一次 user「你好」之后，投递与报错交替，成功投递在最后（20:43）。
  const items = [
    message({ id: 'u1', type: 'user', content: '你好', timestamp: 20 * 3_600_000 + 13 * 60_000 }),
    delivery('a1', 20 * 3_600_000 + 15 * 60_000),
    cronFailure('e1', 20 * 3_600_000 + 18 * 60_000),   // 20:18 报错
    delivery('a2', 20 * 3_600_000 + 19 * 60_000),
    cronFailure('e2', 20 * 3_600_000 + 39 * 60_000),   // 20:39 报错
    delivery('a3', 20 * 3_600_000 + 43 * 60_000),      // 20:43 成功（新一轮投递）
  ];
  // e1（20:18，InterruptedByRestart）与 e2（20:39，NoResult）都是**终局型**错误
  //（run 已死，不存在同轮续跑）—— 无论后面跟着哪条成功投递、隔多久，都不该被
  // 判 superseded 吞掉；历史报错卡照常渲染。
  const superseded = resolveSupersededCoworkErrorIds(items);
  expect(superseded.has('e1')).toBe(false); // 终局型历史报错必须保留
  expect(superseded.has('e2')).toBe(false); // 终局型最新报错同样不被后续成功投递吞
  expect(superseded.size).toBe(0);
});

// 2026-11-12 钉钉私聊现场（诊断包 b697a64e，job 3e2624f6「英语学习」每 15 分钟一轮）：
// 17:30:08 CronRunDisabledByOperator 暂停卡落库（1112 拍板移出
// CONVERSATION_ONLY_ERROR_KEYS 后落进了 superseded 射程）→ 17:36:28 上一轮
// 延迟投递的成功正文落库，间隔 6 分 18 秒 < 15 分钟窗 → 暂停卡被整组判
// superseded 吞掉（用户原话「这块还有一次任务暂停的错误提示没有了」）。
// 暂停是 run 的终局（操作者亲手停用，引擎不会再续跑），后续成功必属另一轮
// —— 与 CronRunInterruptedByRestart 同族，补进 TERMINAL_RUN_ERROR_KEYS。
test('暂停卡不被窗内后续成功投递吞掉（CronRunDisabledByOperator 终局化）', () => {
  const base = 17 * 3_600_000;
  const items = [
    message({ id: 'u1', type: 'user', content: '你好', timestamp: 10 * 3_600_000 }),
    // 17:00/17:15/17:30 三轮静默完成的告知卡（非错误，不参与判定）。
    message({ id: 's1', type: 'system', content: '这个任务这一轮没有需要发送的内容，模型判断无需回复，已正常完成。', timestamp: base + 15 * 60_000 }),
    // 17:30:08 暂停卡。
    message({
      id: 'e1',
      type: 'system',
      content: '任务已暂停，正在执行的本次运行已取消。',
      timestamp: base + 30 * 60_000 + 8_000,
      metadata: {
        isError: true,
        error: '任务已暂停，正在执行的本次运行已取消。',
        errorKey: CoworkErrorI18nKey.CronRunDisabledByOperator,
      },
    }),
    // 17:36:28 上一轮（17:35）延迟投递的成功正文 —— 落在 15 分钟同轮窗内。
    message({ id: 'a1', type: 'assistant', content: '## 英语学习 · 第四十三期', timestamp: base + 36 * 60_000 + 28_000 }),
  ];
  const superseded = resolveSupersededCoworkErrorIds(items);
  expect(superseded.has('e1')).toBe(false); // 暂停卡必须照常渲染
  expect(superseded.size).toBe(0);
});

// 反向钉住：同轮内「充值后跑成了」的原语义不能被这次修复破坏 —— 错误后 1 分钟内
// 紧跟成功回复（run 内重试成功形态），照旧判覆盖。
test('同轮内错误后紧跟成功回复仍判覆盖（充值后跑成形态保留）', () => {
  const items = [
    message({ id: 'u1', type: 'user', content: '帮我看下', timestamp: 0 }),
    message({
      id: 'e1',
      type: 'system',
      content: '余额不足',
      timestamp: 60_000,
      metadata: { isError: true, error: '余额不足', errorKey: CoworkErrorI18nKey.InsufficientBalance },
    }),
    message({ id: 'a1', type: 'assistant', content: '这次成功了', timestamp: 90_000 }),
  ];
  const superseded = resolveSupersededCoworkErrorIds(items);
  expect(superseded.has('e1')).toBe(true);
});

// 2026-11-11 用户拍板（二次收敛）：**只看报错是不是最新的**。报错之后用户又发了
// 消息 = 对话已推进、报错属于历史 → warning 收掉（历史报错不能再挂 warning，否则
// 新对话会被旧报错拦在输入框上方），报错回到消息流里的卡片样式。
test('错误之后用户又发了消息就不再展示', () => {
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '第一句' }),
    idleTimeoutError('e1'),
    message({ id: 'u2', type: 'user', content: '再试一次' }),
  ])).toBeNull();
});

// 对拍：用户发完新消息之后模型**成功回复**了 —— 同样不弹（user 消息已历史化）。
test('错误之后用户再发消息并得到成功回复，warning 消失', () => {
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '第一句' }),
    idleTimeoutError('e1'),
    message({ id: 'u2', type: 'user', content: '再试一次' }),
    message({ id: 'a1', type: 'assistant', content: '这次成功了' }),
  ])).toBeNull();
});

// 2026-11-11 测试反馈现场（钉钉私聊，余额报错后跟「任务已暂停」通知）：报错后面只
// 跟着**中性系统通知**（不带 error 的暂停告知）时，报错仍是会话里最新的 —— warning
// 照挂。原先「尾部只要不是错误就 return null」把它整个吞掉，报错掉回消息流挂横幅
//（用户原话「这条报错是最新的，应该走 warning」）。
test('报错之后只跟中性通知（如任务已暂停），warning 照挂', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '每次发送2段简短的英语对话给我' }),
    message({
      id: 'e-balance',
      type: 'system',
      content: '当前余额不足，请企业管理员充值后继续使用',
      metadata: {
        isError: true,
        error: '当前余额不足，请企业管理员充值后继续使用',
        errorKey: CoworkErrorI18nKey.InsufficientBalance,
        errorDetail: {
          httpCode: '403',
          rawErrorPreview: '用户额度不足, 剩余额度: ¥0.000000',
        },
      },
    }),
    // 升级前落库的暂停通知（旧形态）：只带 errorKey、不带 error —— 不是错误消息，
    // 但也不是「对话已推进」的信号。
    message({
      id: 's-paused',
      type: 'system',
      content: '任务已暂停，正在执行的本次运行已取消。',
      metadata: { errorKey: CoworkErrorI18nKey.CronRunDisabledByOperator },
    }),
  ]);

  expect(result?.messageId).toBe('e-balance');
  expect(result?.title).toBe('当前余额不足，请企业管理员充值后继续使用');
});

// 2026-12-01 测试反馈（诊断包 生成一个 xlsx 记录本周开支 3b418c3a）：引擎事件循环
// 被占满 → 主进程杀网关重启 → 容忍窗口兜底把在飞轮全部判死，落
// `OpenClaw gateway client disconnected (tolerant window expired)`。它此前误归
// 系统级，warning 不弹 → 消息流红卡「AI 引擎连接中断，请重试…」与 turn 底部
// 「任务执行失败」并排两条（用户原话「两个报错冲突了」「报错没有走warning组件」）。
// 与 RuntimeReloaded / CronRunInterruptedByRestart 移出同款：这条报错只在轮次
// **已被 reject** 之后才落库（非容忍路径 settleActiveTurnsForGatewayStop、容忍兜底
// fallbackFromTolerantDisconnect；容忍窗口内恢复成功 recoverFromTolerantDisconnect
// 不落报错），所以它是当前执行的终局判词，最新时照常上抬 warning。
test('网关断连打死轮次的报错照常上抬 warning（GatewayDisconnected 非系统级）', () => {
  const raw = 'OpenClaw gateway client disconnected (tolerant window expired)';
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '生成一个 xlsx 记录本周开支' }),
    message({
      id: 'e-gw-fallback',
      type: 'system',
      content: raw,
      metadata: { error: raw },
    }),
  ]);

  // 现场落库形态：只有 metadata.error、没有 errorKey（渲染层按原文回落分类）。
  expect(result?.messageId).toBe('e-gw-fallback');
  expect(result?.title).toBe(i18nService.t('coworkErrorGatewayDisconnected'));
});

test('带 errorKey 的 GatewayDisconnected 同样上抬 warning', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '帮我看下这个' }),
    message({
      id: 'e-gw-keyed',
      type: 'system',
      content: i18nService.t('coworkErrorGatewayDisconnected'),
      metadata: {
        isError: true,
        error: 'OpenClaw gateway client disconnected',
        errorKey: CoworkErrorI18nKey.GatewayDisconnected,
      },
    }),
  ]);

  expect(result?.messageId).toBe('e-gw-keyed');
});

test('GatewayDisconnected 之后对话推进，warning 收掉（回到历史卡片）', () => {
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '帮我看下这个' }),
    message({
      id: 'e-gw-old',
      type: 'system',
      content: i18nService.t('coworkErrorGatewayDisconnected'),
      metadata: { error: 'OpenClaw gateway client disconnected' },
    }),
    message({ id: 'u2', type: 'user', content: '再试一次' }),
  ])).toBeNull();
});

// 【2026-12-07 用户拍板，口径翻转】最新的报错不管什么类型都走 warning —— 此前
// 被归为「系统级」（引擎启动 / 网关 / 会话基础设施）的报错，是最新的那条时**也上抬**。
// 决策史见 coworkActiveError.ts 的 RETIRED_SYSTEM_LEVEL_ERROR_KEYS。
test('引擎未就绪是最新的报错时也上抬 warning（不再按「系统级」例外）', () => {
  const engineNotReadyCopy = i18nService.t('coworkErrorEngineNotReady');
  const active = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '帮我看下这个' }),
    message({
      id: 'e-engine-not-ready',
      type: 'system',
      content: engineNotReadyCopy,
      metadata: {
        isError: true,
        error: engineNotReadyCopy,
        errorKey: CoworkErrorI18nKey.EngineNotReady,
      },
    }),
  ]);
  expect(active).not.toBeNull();
  expect(active?.messageId).toBe('e-engine-not-ready');
});

test('系统级报错之后用户又发了消息，同样不弹 warning', () => {
  const engineNotReadyCopy = i18nService.t('coworkErrorEngineNotReady');
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '帮我看下这个' }),
    message({
      id: 'e-engine-not-ready',
      type: 'system',
      content: engineNotReadyCopy,
      metadata: {
        isError: true,
        error: engineNotReadyCopy,
        errorKey: CoworkErrorI18nKey.EngineNotReady,
      },
    }),
    message({ id: 'u2', type: 'user', content: '再试一次' }),
  ])).toBeNull();
});

// 【2026-12-07 用户拍板】「引擎没起来 / 内存不足自动重启」这类报错，最新时同样上抬
// warning —— 与 EngineNotReady 同口径，不再按「系统级」例外。
// ⚠️ GatewayConnectTimeout / ServiceRestart 早已不在例外之列（分别见 2026-11-17、
// 2026-12-02 的拍板），它们的用例在下方，行为不变。
test('GatewayDraining 等原「系统级」key 是最新报错时也上抬 warning', () => {
  for (const key of [
    CoworkErrorI18nKey.GatewayDraining,
    CoworkErrorI18nKey.GatewayHeapOutOfMemory,
  ]) {
    const copy = i18nService.t(key);
    const active = resolveActiveCoworkError([
      message({ id: `u-${key}`, type: 'user', content: '帮我看下这个' }),
      message({
        id: `e-${key}`,
        type: 'system',
        content: copy,
        metadata: { isError: true, error: copy, errorKey: key },
      }),
    ]);
    expect(active, key).not.toBeNull();
    expect(active?.messageId, key).toBe(`e-${key}`);
  }
});

// 2026-12-02 测试反馈（诊断包 619819c9「结合视频写朋友圈文案」）：主进程因配置
// 下发失败硬重启网关，在飞轮被逐条 reject，落「AI 引擎正在重启，请稍后重试。」。
// 用户原话「引擎启动报错，为啥没显示 warning 组件」——这一轮已经被判死，引擎起来
// 后不会替用户续跑，它是当前执行的报错，不是「引擎没起来」的系统事件。
test('ServiceRestart（引擎重启打断了这一轮）是最新报错时上抬 warning', () => {
  const copy = i18nService.t(CoworkErrorI18nKey.ServiceRestart);
  const active = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '结合视频写个朋友圈文案' }),
    message({
      id: 'e-service-restart',
      type: 'system',
      content: copy,
      metadata: { isError: true, error: copy, errorKey: CoworkErrorI18nKey.ServiceRestart },
    }),
  ]);
  expect(active).not.toBeNull();
  expect(active?.messageId).toBe('e-service-restart');
});

// 历史的 ServiceRestart（之后用户又发了消息）仍不上抬：与 RuntimeReloaded 同口径。
test('ServiceRestart 之后用户又发了消息，不再上抬 warning', () => {
  const copy = i18nService.t(CoworkErrorI18nKey.ServiceRestart);
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '结合视频写个朋友圈文案' }),
    message({
      id: 'e-service-restart',
      type: 'system',
      content: copy,
      metadata: { isError: true, error: copy, errorKey: CoworkErrorI18nKey.ServiceRestart },
    }),
    message({ id: 'u2', type: 'user', content: '继续' }),
  ])).toBeNull();
});

// 【2026-12-07 行为变化，待用户确认】这条报错在会话里**仍是最新的一条**（后面没有
// 新的用户消息 / 成功回复），所以按「最新的报错走 warning」它会弹 warning —— 哪怕它
// 是两天前落库的。2026-11-11 那次报障（历史错重放）靠的不再是「系统级」这道闸，
// 而是只看报错在会话里是不是最新：一旦用户又发了消息，它就回到对话流的历史卡片。
test('无 errorKey 的历史报错（引擎原文）：仍是最新一条时上抬 warning', () => {
  const agentMissingRaw = 'Agent "twin-70f40262-f0db-4e00-83a3-ea06dd2f955d" no longer exists in configuration';

  const active = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '提取文件重要内容' }),
    message({
      id: 'e-agent-config',
      type: 'system',
      content: agentMissingRaw,
      metadata: { isError: true, error: agentMissingRaw },
    }),
  ]);
  expect(active).not.toBeNull();
  expect(active?.messageId).toBe('e-agent-config');

  // 对话推进后（用户又发了消息）它就是历史，warning 收掉。
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '提取文件重要内容' }),
    message({
      id: 'e-agent-config',
      type: 'system',
      content: agentMissingRaw,
      metadata: { isError: true, error: agentMissingRaw },
    }),
    message({ id: 'u2', type: 'user', content: '继续' }),
  ])).toBeNull();
});

// 对拍：同样无 errorKey，但原文分到的是**交互链路**的 key（超时）—— 回落分类
// 不能误伤它们，warning 照弹（这条行为由上面的老测试隐式锁定，这里显式钉住
// 「回落只对系统级 key 生效」的边界）。
test('无 errorKey 的交互链路报错（超时原文）回落分类后照常上抬 warning', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '帮我看下这个' }),
    message({
      id: 'e-timeout',
      type: 'system',
      content: 'LLM idle timeout',
      metadata: { isError: true, error: 'LLM idle timeout' },
    }),
  ]);

  expect(result?.messageId).toBe('e-timeout');
});

// 2026-11-11 用户拍板（对着实录纠正，含重复报错 bug）：「应用重启导致这次任务被
// 中断」是**当前执行**的报错，不是「引擎启动 message 报错」那类系统级例外 —— 报错
// 是最新一条时照常上抬 warning。此前误归系统级还制造了重复：warning 不弹 →
// activeError 为空 → suppressFailureActivity 为假，turn 底部「任务执行失败」行
// 与消息流错误卡片并排两条。上抬后两处一起收敛。
test('应用重启打断任务轮的报错照常上抬 warning', () => {
  // 2026-11-11 起文案与定时任务详情页（CronRunNoResult）同句统一。
  const interruptedCopy = '本次定时任务运行失败：这一轮没有跑完，也没有任何结果。常见原因是运行过程中应用退出或被重启。';
  const interrupted = message({
    id: 'e-interrupted',
    type: 'system',
    content: interruptedCopy,
    metadata: {
      isError: true,
      error: interruptedCopy,
      errorKey: CoworkErrorI18nKey.CronRunInterruptedByRestart,
      cronJobId: 'job-1',
    },
  });

  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '每次发送2段简短的英语对话给我' }),
    interrupted,
  ]);

  // 上抬 warning：activeError 非空即连带 suppressFailureActivity=true（收掉底部
  // 「任务执行失败」行）、suppressedMessageIds 覆盖卡片（收掉流内错误卡）——
  // 重复报错从判定链根上消解。
  expect(result?.messageId).toBe('e-interrupted');
  expect(result?.cronJobId).toBe('job-1');
});

// 2026-11-24 用户拍板（诊断包 减肥食谱推荐 533ca878）：任务执行中退出应用 →
// 重开 → 点错误条的「重试」→ 引擎还在重建 model runtime plugin（"prepared model
// runtime plugin generation was superseded"），重试轮 15s 后被打死、落
// RuntimeReloaded。它此前误归系统级（SYSTEM_LEVEL_ERROR_KEYS），warning 不弹 →
// activeError 为空 → suppressFailureActivity 为假，turn 底部「任务执行失败」行
// 与消息流里的系统卡片并排两条（用户原话「为啥展示俩文本报错的提示」）。与
// CronRunInterruptedByRestart 当年移出同款：它就是刚点重试那一轮的当前执行报错，
// 最新时照常上抬 warning —— 两处重复一起收敛。
test('引擎重启打断重试轮的报错照常上抬 warning（RuntimeReloaded 非系统级）', () => {
  const runtimeReloadedCopy = '刚更新了配置或插件，或系统刚从睡眠唤醒，AI 引擎重启了一下，这一轮被中断。请点击重试。';
  const runtimeReloaded = message({
    id: 'e-runtime-reloaded',
    type: 'system',
    content: runtimeReloadedCopy,
    metadata: {
      isError: true,
      error: 'prepared model runtime plugin generation was superseded',
      errorKey: CoworkErrorI18nKey.RuntimeReloaded,
      cronJobId: 'job-1',
    },
  });

  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '每次推荐一个减肥食谱给我' }),
    runtimeReloaded,
  ]);

  // 上抬 warning：连带 suppressFailureActivity=true（收底部「任务执行失败」行）
  // 与 suppressedMessageIds（收流内系统卡片）—— 双文案从判定链根上消解。
  expect(result?.messageId).toBe('e-runtime-reloaded');
  expect(result?.cronJobId).toBe('job-1');
});

// ─── 2026-12-02（诊断包 定时 学习总结 71b61898，线上 NextWork 1.2.0）──────────
//
// 用户原话：「这块定时任务执行，报错了，为啥没走warning组件？」→ 拍板「修，应该
// 走 warning 组件显示」「因为我们有重试按钮，报错了用户自己重试就行了」。
//
// 现场形状（messages.jsonl 末尾四条，逐字按诊断包还原）：上一轮收尾的 thinking
// → 本轮任务入口 user（pendingScheduledTaskRun）→ **一条** system 报错（带
// errorKey=coworkErrorRuntimeReloaded + cronJobId + errorDetail.rawErrorMessage）
// → 用户点重试后新一轮的入口 user。这条报错在渲染层本来就会上抬 warning（上一条
// 用例早已覆盖非系统级）；本案病根在主进程 —— cron 出口把这类失败挂起 5 分钟
// 等一个不存在的自动重试，报错条全靠引擎迟到的 chat.error 从另一条出口补落。
// 这组锁的是**拍板后的展示结果**，以及「对话推进后 warning 收掉、报错回到历史」。
describe('2026-12-02 引擎重启打断定时任务首轮：报错走 warning，出路是重试', () => {
  // 诊断包里的真实原文。
  const rawError = 'prepared model runtime plugin generation was superseded for '
    + 'C:\\Users\\TWT\\AppData\\Roaming\\NextWork\\openclaw-8.1\\state\\agents\\main\\agent';
  const buildError = (copy: string) => message({
    id: 'e-71b61898-first-run',
    type: 'system',
    content: copy,
    metadata: {
      error: copy,
      errorKey: CoworkErrorI18nKey.RuntimeReloaded,
      errorDetail: {
        provider: 'lobsterai-server',
        model: 'glm-5.3',
        modelSource: 'lobsterai-plan',
        rawErrorMessage: rawError,
      },
      cronJobId: '2306c101-e9bc-4ae7-b82a-17da9e765624',
    },
  });
  const entry = (id: string, extra: Record<string, unknown> = {}) => message({
    id,
    type: 'user',
    content: '[cron:2306c101-e9bc-4ae7-b82a-17da9e765624 学习总结] 请整理本周（周一至今天）的学习总结…',
    metadata: extra,
  });

  test('报错是尾部最新一条时上抬 warning，带上任务 id（按钮动作=重跑该任务）', () => {
    const error = buildError(i18nService.t(CoworkErrorI18nKey.RuntimeReloaded));
    const result = resolveActiveCoworkError([
      entry('u-prev-run', { openclawCronRunEntryIndex: 0 }),
      message({ id: 'a-prev-final', type: 'assistant', content: '上周总结已完成…', metadata: { isFinal: true } }),
      entry('u-71b61898-first', { pendingScheduledTaskRun: true }),
      error,
    ], { sessionId: '71b61898-353a-443e-a19a-843f1714026e' });

    expect(result?.messageId).toBe('e-71b61898-first-run');
    expect(result?.cronJobId).toBe('2306c101-e9bc-4ae7-b82a-17da9e765624');
    expect(result?.title).toBe(i18nService.t(CoworkErrorI18nKey.RuntimeReloaded));
    // warning 接管：流内那张系统卡与底部「任务执行失败」行一并收掉，只显示一条。
    expect(result?.suppressedMessageIds).toEqual(['e-71b61898-first-run']);
  });

  test('文案指向「重试」，不再承诺自动重试', () => {
    const title = i18nService.t(CoworkErrorI18nKey.RuntimeReloaded);
    // 空头支票（诊断包日志：NO auto-retry hook claims this failure）。
    expect(title).not.toContain('自动重试');
    expect(title).not.toContain('无需操作');
    expect(title).toContain('请点击重试');
  });

  test('用户点重试、新一轮入口落库后：warning 收掉，报错回到历史', () => {
    const error = buildError(i18nService.t(CoworkErrorI18nKey.RuntimeReloaded));
    const result = resolveActiveCoworkError([
      entry('u-71b61898-first', { pendingScheduledTaskRun: true }),
      error,
      entry('u-71b61898-retry', { openclawCronRunEntryIndex: 0 }),
    ], { sessionId: '71b61898-353a-443e-a19a-843f1714026e' });

    expect(result).toBeNull();
  });

  test('存量会话里落着旧文案（「稍后会自动重试」）的报错条同样上抬 warning', () => {
    // 1.2.0 及更早的包已经把旧文案写进了用户库（metadata.error / content）。
    // 归类走 errorKey，不依赖文案 —— 升级后这些历史报错在尾部时照常弹 warning。
    const legacyCopy = '刚更新了配置或插件，或系统刚从睡眠唤醒，AI 引擎重启了一下，这一轮被中断。稍后会自动重试，无需操作。';
    const result = resolveActiveCoworkError([
      entry('u-legacy-first', { pendingScheduledTaskRun: true }),
      buildError(legacyCopy),
    ], { sessionId: 'legacy-session' });

    expect(result?.messageId).toBe('e-71b61898-first-run');
  });
});

// ─── 2026-12-01 测试反馈（诊断包 钉钉私聊 e9832650，Win 测试机 1.2.1）──────────
//
// 用户原话与三条口径：
//   「任务执行失败，看下这个报错为啥没有走 warning 报错，一下冒出来两个报错？」
//   1. 最新的报错信息，应该显示 warning 组件报错。
//   2. 报错信息只应该显示一条。
//   3. 如果是历史对话报错才显示 error 的文本。
//
// 现场：应用冷启动（网关 160 秒才 ready）后 2 分钟手点「运行」，isolated agent 60 秒
// 没建起来，被引擎启动看门狗掐掉 —— 引擎原文
// `cron: isolated agent setup timed out before runner start`，**模型从未被调用**。
// 这句话此前 ERROR_RULES 一条都不认 → main 侧兜底分叉改写成 Unknown → 渲染侧
// hasNamedCause 把 Unknown 当「说不出原因」→ warning 不弹 → activeError 为空 →
// suppressFailureActivity 为假 → turn 底部「任务执行失败」行照渲染，与流内卡片
// 并排两条。日志留痕 `[CoworkError] 错误条未弹（引擎未给出可识别原因）| filtered=1`。
// 「不弹」与「两条」是同一个原因的两面，不是两个 bug。
const CRON_SETUP_TIMEOUT_COPY =
  '本次定时任务未能开始执行：AI 引擎还在准备中，等待超时，模型尚未被调用。常见原因是应用刚启动或引擎正忙，请稍后重试。';
const CRON_SETUP_TIMEOUT_RAW = 'cron: isolated agent setup timed out before runner start';

const cronSetupTimeoutError = (overrides: Partial<CoworkMessage> = {}): CoworkMessage => message({
  id: 'e-cron-setup-timeout',
  type: 'system',
  content: CRON_SETUP_TIMEOUT_COPY,
  metadata: {
    isError: true,
    error: CRON_SETUP_TIMEOUT_COPY,
    errorKey: CoworkErrorI18nKey.CronSetupTimeout,
    cronJobId: 'job-1',
    // main 侧 surfaceCronRunFailureMessage 现在把引擎原文落进 errorDetail（只带
    // rawErrorMessage 一个字段 —— 模型从未被调用，没有 provider/model/httpCode）。
    errorDetail: { rawErrorMessage: CRON_SETUP_TIMEOUT_RAW },
  },
  ...overrides,
});

test('引擎准备超时掐掉任务轮：最新报错上抬 warning（口径 1）', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '输出一个行数很长的Markdown表格', metadata: { pendingScheduledTaskRun: true } }),
    cronSetupTimeoutError(),
  ]);

  // 口径 1：它是已经把这一轮判死的终局，不是「引擎没起来」的系统级事件 ——
  // 归到 EngineNotReady / ServiceRestart 会被 SYSTEM_LEVEL_ERROR_KEYS 压回对话流，
  // warning 照样不弹（等于白修）。
  expect(result?.messageId).toBe('e-cron-setup-timeout');
  expect(result?.cronJobId).toBe('job-1');
});

test('引擎准备超时掐掉任务轮：只留一条（口径 2）', () => {
  const error = cronSetupTimeoutError();
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '输出一个行数很长的Markdown表格', metadata: { pendingScheduledTaskRun: true } }),
    error,
  ]);

  // 口径 2：两处收敛都挂在同一个 activeError 上 ——
  //   suppressedMessageIds 覆盖这条消息 ⇒ AssistantTurnBlock 不再在流内画卡片；
  //   Boolean(activeError) ⇒ CoworkSessionDetail 传 suppressFailureActivity=true ⇒
  //   RuntimeActivityTimeline 收掉底部「任务执行失败」行。
  // activeError 一旦为 null（修复前的现场），这两处就同时失效、并排两条。
  expect(result).not.toBeNull();
  expect(result?.suppressedMessageIds).toEqual(['e-cron-setup-timeout']);
  expect(Boolean(result)).toBe(true);
});

test('引擎准备超时掐掉任务轮：历史报错回到消息流，不再挂 warning（口径 3）', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '输出一个行数很长的Markdown表格', metadata: { pendingScheduledTaskRun: true } }),
    cronSetupTimeoutError(),
    // 报错之后对话已推进（用户又发了消息）⇒ 报错属于历史。
    message({ id: 'u2', type: 'user', content: '再试一次' }),
    message({ id: 'a2', type: 'assistant', content: '好的，这是表格……' }),
  ]);

  // 口径 3：warning 收掉；这条报错回到消息流，由 AssistantTurnBlock 画成历史卡片。
  expect(result).toBeNull();
});

test('引擎准备超时：消息没带 errorKey（旧包落库形态）也靠原文分类弹出 warning', () => {
  // 2026-10-12 之前 buildRuntimeErrorMetadata 才开始写 errorKey —— 存量消息只有
  // metadata.error / content 与（本修复后补上的）引擎原文。hasNamedCause 末段的
  // 原文分类兜底必须认得出这句话，否则旧消息在新包上还是不弹。
  const legacy = cronSetupTimeoutError({
    metadata: { isError: true, errorDetail: { rawErrorMessage: CRON_SETUP_TIMEOUT_RAW } },
  });
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '输出一个行数很长的Markdown表格', metadata: { pendingScheduledTaskRun: true } }),
    legacy,
  ]);
  expect(result?.messageId).toBe('e-cron-setup-timeout');
});

// 2026-12-03 测试反馈（诊断包 钉钉私聊 e9832650 10:48）：定时任务归属的数字员工已被
// 删除。这一条与上面那条不同 —— 任务会被主进程自动停掉，所以错误条**不给重试**
// （重试走 runManually(resumeIfPaused: true)，点下去会把刚停掉的任务重新打开）。
describe('定时任务归属的数字员工已被删除（CronAgentDeleted）', () => {
  const CRON_AGENT_DELETED_COPY =
    '本次定时任务未能执行：它原本由一个已被删除的数字员工执行，模型尚未被调用。更换模型也无法解决，任务已自动停止。请编辑任务，改选其他数字员工后再重新开启。';
  const CRON_AGENT_DELETED_RAW = 'cron job agent is unavailable: dc864719-943b-4aa4-8a84-78cb988ef9c8';

  const cronAgentDeletedError = (overrides: Partial<CoworkMessage> = {}): CoworkMessage => message({
    id: 'e-cron-agent-deleted',
    type: 'system',
    content: CRON_AGENT_DELETED_COPY,
    metadata: {
      isError: true,
      error: CRON_AGENT_DELETED_COPY,
      errorKey: CoworkErrorI18nKey.CronAgentDeleted,
      cronJobId: 'job-1',
      errorDetail: { rawErrorMessage: CRON_AGENT_DELETED_RAW },
    },
    ...overrides,
  });

  test('最新报错上抬 warning，并标记「不给重试」', () => {
    const result = resolveActiveCoworkError([
      message({ id: 'u1', type: 'user', content: '输出一个行数很长的Markdown表格', metadata: { pendingScheduledTaskRun: true } }),
      cronAgentDeletedError(),
    ]);

    expect(result?.messageId).toBe('e-cron-agent-deleted');
    expect(result?.cronJobId).toBe('job-1');
    expect(result?.cronAgentDeleted).toBe(true);
  });

  test('别的定时任务失败不误标 cronAgentDeleted', () => {
    const result = resolveActiveCoworkError([
      message({ id: 'u1', type: 'user', content: '输出一个行数很长的Markdown表格', metadata: { pendingScheduledTaskRun: true } }),
      cronSetupTimeoutError(),
    ]);

    expect(result?.messageId).toBe('e-cron-setup-timeout');
    expect(result?.cronAgentDeleted).toBe(false);
  });
});

test('工具执行失败不会点亮模型错误条', () => {
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '写个文件' }),
    message({ id: 'a1', type: 'assistant', content: '好的' }),
    message({
      id: 't1',
      type: 'tool_result',
      content: 'write failed',
      metadata: { error: 'write failed', isError: true },
    }),
  ])).toBeNull();
});

test('上下文压缩等无内容的系统消息不遮挡尾部的错误', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '继续' }),
    idleTimeoutError('e1'),
    message({ id: 's1', type: 'system', content: '', metadata: { status: 'running' } }),
  ]);

  expect(result?.messageId).toBe('e1');
});

test('errorDetail 拼成一行技术摘要', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '重跑一下' }),
    message({
      id: 'e1',
      type: 'system',
      content: 'model not found',
      metadata: {
        error: 'model not found',
        isError: true,
        errorDetail: {
          model: 'deepseek-v4-pro-0813',
          providerErrorMessagePreview: 'model not allowed: deepseek-v4-pro',
        },
      },
    }),
  ]);

  expect(result?.detailLine).toBe(
    'deepseek-v4-pro-0813 | 当前模型已不可用，请重新选择: deepseek-v4-pro',
  );
  expect(result?.detailText).toContain(
    '服务端返回: 当前模型已不可用，请重新选择: deepseek-v4-pro',
  );
});

test('没有 errorDetail 时技术摘要为空且详情回落到原始错误', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '再跑一次' }),
    idleTimeoutError('e1'),
  ]);

  expect(result?.detailLine).toBeNull();
  expect(result?.detailText).toContain('LLM idle');
});

test('错误前找不到用户消息时重试载荷为空', () => {
  const result = resolveActiveCoworkError([idleTimeoutError('e1')]);

  expect(result?.retryPrompt).toBeNull();
  expect(result?.retryPayload.imageAttachments).toBeUndefined();
  expect(result?.retryPayload.selectedTextSnippets).toBeUndefined();
});

test('重试会带回上一条用户消息的能力选择、图片与选文', () => {
  const attachment = { name: 'shot.png', mimeType: 'image/png', base64Data: 'AAAA' };
  const snippet = { id: 's1', text: '选中的那段话', createdAt: 1 };
  const result = resolveActiveCoworkError([
    message({
      id: 'u1',
      type: 'user',
      content: '看看这张图',
      metadata: {
        skillIds: ['skin-creator'],
        kitIds: ['ai-skin-designer'],
        imageAttachments: [attachment],
        selectedTextSnippets: [snippet],
      },
    }),
    idleTimeoutError('e1'),
  ]);

  expect(result?.retryPrompt).toBe('看看这张图');
  expect(result?.retryPayload.skillIds).toEqual(['skin-creator']);
  expect(result?.retryPayload.kitIds).toEqual(['ai-skin-designer']);
  expect(result?.retryPayload.imageAttachments).toEqual([attachment]);
  expect(result?.retryPayload.selectedTextSnippets).toEqual([snippet]);
});

test('会话停在 error 但尾部没有错误消息时不弹兜底条', () => {
  // 2026-09-29 用户拍板：不再靠 session 状态硬造报错。原先这里会给一条
  // coworkErrorUnknown + 重试，可整场会话没有任何错误证据 —— 而「执行中有一部分
  // 失败」「引擎结束了还有很多内容没执行完毕」都会落进这个形状。该展示什么，
  // 由引擎写进对话流的内容负责。
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '跑一下这个任务' }),
  ])).toBeNull();
});

test('尾部已有正常回复时不展示', () => {
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '跑一下' }),
    message({ id: 'a1', type: 'assistant', content: '跑完了' }),
  ])).toBeNull();
});

// 【2026-12-07 用户拍板，口径翻转】整组报错都说不出具体原因时**照样上 warning**。
// 此前（2026-09-29）引擎只回一句 GENERIC（"LLM request failed."）时错误条整个不弹：
// 不弹的后果是 warning 没有数据源，底部那行「任务执行失败」却照常显示，用户看到的是
// 一句没有任何解释的失败。现在它照常上 warning，标题是兜底文案，重试是合理出路。
// 现场即用户反馈包 25de0e0b：产物已写成功（46676 bytes），收尾轮 LLM 失败。
test('整组错误都没给出具体原因时也上抬 warning（标题为兜底文案）', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '生成产品雷达' }),
    message({
      id: 'e1',
      type: 'system',
      content: '模型请求失败，请重试。如果问题持续出现，请查看技术详情或检查模型配置。',
      metadata: {
        error: '模型请求失败，请重试。如果问题持续出现，请查看技术详情或检查模型配置。',
        isError: true,
        errorDetail: { model: 'deepseek-v4-pro-0813', rawErrorMessage: 'LLM request failed.' },
      },
    }),
  ]);
  expect(result).not.toBeNull();
  expect(result?.messageId).toBe('e1');
});

test('引擎明说「没留下原始错误文本」时错误条要弹（d55f55f6 形态）', () => {
  // 2026-11-07 诊断包 d55f55f6：那轮失败四个分类字段全空（没有 failoverReason /
  // providerRuntimeFailureKind / providerErrorType / httpCode，连 rawErrorHash 都
  // 没有），落库的 errorDetail 只剩 provider/model 两行 —— 上一条测试的判据链全
  // 落空，错误条一次都不弹，用户只看到会话红。引擎现在对这个形态显式落
  // unclassifiedRawError: "missing"（机器判词，同 stopReason=length 的口径），
  // hasNamedCause 认它。errorKey 刻意带上 ModelRequestFailed —— 落库链本来就会
  // 归到这个 UNNAMED key，证明救活错误条的是 missing 标记、不是 key。
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '整理下这周的数据' }),
    message({
      id: 'e1',
      type: 'system',
      content: '模型请求失败。可以点「重试」把这条消息再发一次；如果反复失败，展开「技术详情」看看具体原因。',
      metadata: {
        error: '模型请求失败。可以点「重试」把这条消息再发一次；如果反复失败，展开「技术详情」看看具体原因。',
        errorKey: CoworkErrorI18nKey.ModelRequestFailed,
        isError: true,
        errorDetail: {
          provider: 'lobsterai-server',
          model: 'glm-5.3',
          unclassifiedRawError: 'missing',
        },
      },
    }),
  ]);

  expect(result).not.toBeNull();
  // LLM 请求失败原样重试是合理出路（不像超时类原样重发必再撞）→ 归「重试」。
  expect(result?.action).toBe('retry');
});

test('限流：结构化字段全空、只剩原文，也要点亮错误条并说明是限流', () => {
  // 2026-10-09 反馈包 01a9b4bb 的现场形态：引擎把上游限流以 user-copy 文本透传，
  // errorDetail 里只剩 { model, rawErrorMessage } —— failoverReason / httpCode /
  // providerErrorType 一个都不带。这条错误条能弹，全靠它读原文再分类：
  //   弹不弹 → hasNamedCause 第 1 步 hasStructuredCoworkErrorCause
  //   说什么 → resolveErrorTitle 的 buildFriendlyCoworkErrorText
  // 两条都走 coworkErrorDisplay 的 classifyRateLimitDetail，而它遍历到的最后一个
  // 候选就是 rawErrorMessage。所以 ERROR_RULES 里那三条 TPM 措辞（同一天补的，
  // 见 common/coworkErrorClassify.ts）是这条链路的唯一支点 —— 少了它，一条本该
  // 弹的限流错误会被判成「引擎说不出原因」静默吞掉。
  // content 刻意写成 GENERIC 兜底文案：真实现场落库的是译文，用兜底更严格 ——
  // 只要标题仍能说成限流，就证明救它的确实是原文那条路，不是 content。
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '更新下数据看板sheet数据' }),
    message({
      id: 'e1',
      type: 'system',
      content: '模型请求失败，请重试。',
      metadata: {
        error: '模型请求失败，请重试。',
        isError: true,
        errorDetail: {
          model: 'deepseek-v4.1-flash',
          rawErrorMessage:
            '⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: deepseek-v4.1-flash',
        },
      },
    }),
  ]);

  expect(result).not.toBeNull();
  expect(result?.title).toBe(i18nService.t(CoworkErrorI18nKey.RateLimit));
  // 限流原样重发可能拿到不同结果 → 归「重试」，不进那三张「原样重发无意义」的表。
  expect(result?.action).toBe('retry');
});

test('组里只要有一条说得清原因，错误条照旧弹', () => {
  // 兜底消息 + 欠费消息同组（2026-09-26 那个现场）时不能一起吞掉：欠费是靠
  // errorDetail 的 httpCode + 余额文案认出来的，与 GENERIC 那条并不同源。
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '生成产品雷达' }),
    message({
      id: 'e1',
      type: 'system',
      content: '模型请求失败，请重试。',
      metadata: {
        error: '模型请求失败，请重试。',
        isError: true,
        errorDetail: { model: 'glm-5', rawErrorMessage: 'LLM request failed.' },
      },
    }),
    message({
      id: 'e2',
      type: 'system',
      content: '当前余额不足',
      metadata: {
        error: '当前余额不足',
        isError: true,
        errorDetail: {
          model: 'glm-5',
          httpCode: '403',
          rawErrorMessage: 'HTTP 403: 用户额度不足, 剩余额度: ¥0.000000',
        },
      },
    }),
  ]);

  expect(result?.messageId).toBe('e2');
  expect(result?.action).toBe('recharge');
});

test('平台模型 gate 拦下的一轮：本地判词也要点亮错误条，两条路径同一句话', () => {
  // 2026-10-09 用户实测：本地选 kimi k3，报错「该平台模型的任务兼容配置不受当前版本
  // 支持。」，界面上却没有 warning 组件。这几句 gate 文案是**主进程自己**下的判词
  //（引擎压根没被调用），原先 classifyErrorKey 一条都不认 → hasNamedCause 判成
  //「引擎说不出原因」→ 错误条整个不弹。
  const gateCopy = '该平台模型的任务兼容配置不受当前版本支持。';

  // 路径一：主进程落库的那条（persistCoworkRunErrorMessage），content 就是 gate 原话。
  const persisted = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '你好' }),
    message({
      id: 'e1',
      type: 'system',
      content: gateCopy,
      metadata: { error: gateCopy, isError: true },
    }),
  ]);
  expect(persisted).not.toBeNull();

  // 路径二：renderer 失败分支落的那条，content 已经被 classifyError 换成了译文
  //（见 services/cowork.ts 的 continueSession 失败段）。两条路径必须给出同一句话，
  // 否则同一次失败在界面上有两种说法。
  const inMemory = resolveActiveCoworkError([
    message({ id: 'u2', type: 'user', content: '你好' }),
    message({
      id: 'e2',
      type: 'assistant',
      content: i18nService.t(CoworkErrorI18nKey.ModelParameterUnsupported),
      metadata: { error: gateCopy, isError: true },
    }),
  ]);
  expect(inMemory).not.toBeNull();
  expect(inMemory?.title).toBe(persisted?.title);
});

test('引擎拒收无 agent 归属的会话 key：错误条要弹，重试入口才露得出来', () => {
  // 2026-10-19 用户报障原话：「这块报错提醒重试，结果没显示重试的组件」。
  //
  // 现场是 renderer 失败分支落的那条：content 已经被 classifyError 换成译文，
  // metadata 里只有 error 原文（既没有 errorKey、也没有 errorDetail，日志实证
  // `错误条未弹（引擎未给出可识别原因） | errorDetail:null`）。新规则之前三步
  // 全落空 → 判成「引擎说不出原因」→ 错误条整个不弹，用户既看不到重试按钮，
  // 也读不到那句「模型请求失败…」之外的任何解释。
  const engineCopy = 'Multiple agents are configured, but session key "5e7e7ccc-e7d9-4b43-a607-8a87aed271ef" '
    + 'has no explicit owner. Use an agent-prefixed session key or select an agent explicitly.';

  // 路径一：renderer 失败分支落的形态（content = 译文，metadata 只有 error 原文）。
  const inMemory = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '帮我看下这个数据' }),
    message({
      id: 'e1',
      type: 'assistant',
      content: i18nService.t(CoworkErrorI18nKey.AgentSelectionRequired),
      metadata: { error: engineCopy, isError: true },
    }),
  ]);
  expect(inMemory).not.toBeNull();
  expect(inMemory?.title).toBe(i18nService.t(CoworkErrorI18nKey.AgentSelectionRequired));
  expect(inMemory?.retryPrompt).toBe('帮我看下这个数据');

  // 路径二：补齐 metadata.errorKey 之后落的形态（判据走 key，不再依赖逐字文案比对）。
  const withKey = resolveActiveCoworkError([
    message({ id: 'u2', type: 'user', content: '帮我看下这个数据' }),
    message({
      id: 'e2',
      type: 'assistant',
      content: i18nService.t(CoworkErrorI18nKey.AgentSelectionRequired),
      metadata: {
        error: engineCopy,
        isError: true,
        errorKey: CoworkErrorI18nKey.AgentSelectionRequired,
      },
    }),
  ]);
  expect(withKey?.messageId).toBe('e2');
  expect(withKey?.title).toBe(inMemory?.title);
});

// ── 输出长度上限（stopReason=length）：错误条换成「继续 / 新建对话」 ──────────
//
// 判定落在 ActiveCoworkError.outputLimitStopped 上（2026-10-10 用户拍板：这是
// 「错误条永远都是重试」的唯一定点例外）。两个落库出口各写各的字段，下面两条
// 分别钉住：
//   出口 A = handleChatFinal 的 stoppedByIncomplete（**顶层** metadata.stopReason）
//   出口 B = handleChatError 的输出上限分支（**结构化** errorDetail.stopReason，
//            即截图里「技术详情 → 停止原因: length」那行）
// content 一律用主进程的真实文案（src/main/i18n.ts 的 coworkErrorOutputLimitReached），
// 别写英文原文 —— renderer 的 ERROR_RULES 里没有任何一条认得出这句，弹不弹条
// 全靠 stopReason 这个机器判据本身（见 hasNamedCause）。

const OUTPUT_LIMIT_COPY =
  '模型单次回复达到了输出长度上限，任务没有完成。点「继续」让它接着写。';

/** 上下文窗口写满那条判词的正文（src/main/i18n.ts 的 coworkErrorOutputLimitNoSpace）。 */
const OUTPUT_LIMIT_NO_SPACE_COPY =
  '这次对话的内容已经超出模型能处理的长度，模型没有空间生成回复。请新建对话继续。';

test('输出上限：顶层 stopReason=length 也要点亮错误条并标记可「继续」', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '对照钉钉通讯录把离职的人删掉' }),
    message({
      id: 'e1',
      type: 'system',
      content: OUTPUT_LIMIT_COPY,
      metadata: {
        error: OUTPUT_LIMIT_COPY,
        isError: true,
        isFinal: true,
        isIncomplete: true,
        isTruncated: true,
        stopReason: 'length',
      },
    }),
  ]);

  expect(result).not.toBeNull();
  expect(result?.outputLimitStopped).toBe(true);
  // 这条路没有 errorDetail，也就没有引擎原文可判「有没有可见回复」—— 一律按
  // 「写不完」处理。**别**因为它没有原文就倒着猜成上下文写满：「继续」是这里
  // 更安全的默认（点错了只是再撞一次，而错判成写满会把已经做好的部分丢掉）。
  expect(result?.outputLimitNoSpace).toBe(false);
  // 标题就是主进程写进转录的那句文案 —— 它既不是 ERROR_RULES 认得出的原文，
  // 也不是 CoworkErrorI18nKey 的译文，全靠「像不像已本地化的文案」那一路透出来。
  // 钉住它：文案改动若把首句换成英文原文，这里立刻红。
  expect(result?.title).toBe(OUTPUT_LIMIT_COPY);
});

test('输出上限：errorDetail 里的「停止原因: length」同样标记可「继续」', () => {
  // 截图那个现场：技术详情只有 服务商 / 模型 / 模型来源 / 停止原因 四行，
  // **没有「原始错误」** —— 引擎没吐出任何可分类的原文，弹条全靠 stopReason。
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '把离职的人从这个表里删除' }),
    message({
      id: 'e1',
      type: 'system',
      content: OUTPUT_LIMIT_COPY,
      metadata: {
        error: OUTPUT_LIMIT_COPY,
        isError: true,
        errorDetail: {
          provider: 'nextwork-server',
          model: 'qwen3.6-flash',
          modelSource: 'lobsterai-plan',
          stopReason: 'length',
        },
      },
    }),
  ]);

  expect(result).not.toBeNull();
  expect(result?.outputLimitStopped).toBe(true);
  // 同上：只有 stopReason、没有引擎原文 —— 按「写不完」处理。
  expect(result?.outputLimitNoSpace).toBe(false);
});

test('输出上限·上下文写满：引擎原文是「没有可见回复」时只给「新建对话」', () => {
  // 诊断包 b8c1ad37 的真实现场：stopReason=length，但这一轮引擎**一个字都没吐
  // 出来**（errorDetail.rawErrorMessage = "Agent couldn't generate a response."
  // —— 引擎 reasoning-only retries exhausted 那条出口的签名）。真身是上下文
  // 窗口被写满、输出额度被夹到 1 个 token：点「继续」发出去的还是那份上下文，
  // 必然原地再撞一次，所以错误条只给「新建对话」。
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '需要' }),
    message({
      id: 'e1',
      type: 'system',
      content: OUTPUT_LIMIT_NO_SPACE_COPY,
      metadata: {
        error: OUTPUT_LIMIT_NO_SPACE_COPY,
        errorDetail: {
          model: 'deepseek-v4-pro-0813',
          stopReason: 'length',
          rawErrorMessage: "⚠️ Agent couldn't generate a response. Please try again.",
        },
      },
    }),
  ]);

  expect(result).not.toBeNull();
  expect(result?.outputLimitStopped).toBe(true);
  expect(result?.outputLimitNoSpace).toBe(true);
  // 标题仍是主进程写进转录的那句「上下文写满」判词。
  expect(result?.title).toBe(OUTPUT_LIMIT_NO_SPACE_COPY);
});

test('输出上限·上下文写满：chat.final 出口只带 errorKey、没有引擎原文时同样只给「新建对话」', () => {
  // 2026-10-14 诊断包 7edb406b 的真实现场：定时任务复用同一个会话跑到 265k tokens
  // 顶穿 200k 窗口，transport 把输出额度夹成 1 个 token，模型每轮只吐两三个字就撞
  // length —— 终态于是走 chat.final 而不是 chat.error，**引擎原文根本不存在**
  //（技术详情里只有「停止原因: length」）。只认 rawErrorMessage 的那条判据在这里
  // 全部落空，会被判成「模型话太多写不完」→ 卡片只给「继续」→ 点一次撞一次。
  // 主进程从 chat.final 出口补落 errorKey 之后，这条必须认出来。
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '继续' }),
    message({
      id: 'e1',
      type: 'system',
      content: OUTPUT_LIMIT_NO_SPACE_COPY,
      metadata: {
        error: OUTPUT_LIMIT_NO_SPACE_COPY,
        errorKey: 'coworkErrorOutputLimitNoSpace',
        isIncomplete: true,
        isTruncated: true,
        stopReason: 'length',
      },
    }),
  ]);

  expect(result).not.toBeNull();
  expect(result?.outputLimitStopped).toBe(true);
  expect(result?.outputLimitNoSpace).toBe(true);
});

test('限流、超时等其它错误不标记可「继续」（仍是重试）', () => {
  const rateLimited = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '更新下数据看板sheet数据' }),
    message({
      id: 'e1',
      type: 'system',
      content: '模型请求失败，请重试。',
      metadata: {
        error: '模型请求失败，请重试。',
        isError: true,
        errorDetail: {
          model: 'deepseek-v4.1-flash',
          rawErrorMessage:
            '⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: deepseek-v4.1-flash',
        },
      },
    }),
  ]);
  expect(rateLimited?.outputLimitStopped).toBe(false);

  const timedOut = resolveActiveCoworkError([
    message({ id: 'u2', type: 'user', content: '帮我看下这个' }),
    idleTimeoutError('e2'),
  ]);
  expect(timedOut?.outputLimitStopped).toBe(false);
});

// ── 「模型这一轮没有生成回复」+ 上下文占用偏高 → 复用 contextFull 卡片 ──────────
//
// 2026-10-31 用户现场（截图）：长会话压缩后占用仍接近上限，下一轮模型只出思考、
// 一个字没吐，输入框上方弹的是红条 warning（「模型这一轮没有生成回复…」）。用户拍板：
// 「本身只是内容很长了，不是报错……直接组件复用就行」—— danger 档（≥90%）时改走
// ask_user 提问卡片（contextFull 形态），红条不弹。这里的用例钉住判据字段本身；
// 「要不要出卡片」的结合判定（+ contextUsage）在 CoworkSessionDetail。

test('「没有生成回复」：errorKey 落库时标记 modelNoVisibleReply（渲染层据此换卡片）', () => {
  // 没有旧判据里的 stopReason —— reasoning-only 轮连终态 stopReason 都没有，
  // 与「上下文写满」的差别全在这。
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '继续优化下一个' }),
    message({
      id: 'e1',
      type: 'system',
      content: '模型请求失败，请重试。',
      metadata: {
        error: '模型请求失败，请重试。',
        isError: true,
        errorKey: 'coworkErrorModelNoVisibleReply',
      },
    }),
  ]);

  expect(result).not.toBeNull();
  expect(result?.modelNoVisibleReply).toBe(true);
  // 它不是超限三形态 —— 停在这层只提供判据，不改变提问模式的判定。
  expect(result?.outputLimitStopped).toBe(false);
  expect(result?.outputLimitNoSpace).toBe(false);
  expect(result?.contextOverflow).toBe(false);
});

test('「没有生成回复」：历史消息没有 errorKey 时靠引擎原文认出来', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '继续' }),
    message({
      id: 'e1',
      type: 'system',
      content: '模型请求失败，请重试。',
      metadata: {
        error: '模型请求失败，请重试。',
        isError: true,
        errorDetail: {
          model: 'glm-5.1',
          rawErrorMessage: "⚠️ Agent couldn't generate a response. Please try again.",
        },
      },
    }),
  ]);

  expect(result).not.toBeNull();
  expect(result?.modelNoVisibleReply).toBe(true);
});

test('「没有生成回复」：模型自己的可见回复复述这句话不算（content 不扫）', () => {
  // 与 isContextOverflowMessage 的教训同源（2026-10-14 现场）：模型正文里出现引擎
  // 模板句不许触发判定 —— canScanMessageContent 只放引擎兜底 assistant 消息进来。
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '你刚才说什么？' }),
    message({
      id: 'a1',
      type: 'assistant',
      content: "引擎的报错是 Agent couldn't generate a response，你可以直接回复「继续」。",
    }),
  ]);

  expect(result).toBeNull();
});

// ── 定时任务轮次：跟定时任务详情页说同一句话（2026-10-10 用户拍板） ──────────
//
// 用户反馈：定时任务跑挂了，对话里那条报错跟定时任务详情页写的失败原因对不上。
// 差在详情页有一张**定时任务专属**报错表（投递渠道缺失、legacy workspace、
// 被操作者停用/删除、本地 provider 预检跳过、cron allowlist 拒绝模型、限流…），
// 对话侧一条都不认。方向：以详情页为准，对话侧照抄。

/** 引擎「一个可用投递渠道都没有」的原文（与 scheduledTasks/utils 那条正则同形）。 */
const CHANNEL_REQUIRED_RAW =
  'Channel is required (no configured channels detected). Run 企业AI工作台 channels add to configure one, or pass --channel <channel> after enabling a channel.';

/** 引擎/上游的限流原文。 */
const RATE_LIMIT_RAW = 'FailoverError: API rate limit reached. Please try again later.';

const rawError = (id: string, raw: string): CoworkMessage => message({
  id,
  type: 'system',
  content: raw,
  metadata: { error: raw, isError: true },
});

/** 定时任务的 user 消息 —— app 在 run 一开始写进会话的那条裸提示词。 */
const cronTurnUser = (id: string, content: string): CoworkMessage => message({
  id,
  type: 'user',
  content,
  metadata: { pendingScheduledTaskRun: true },
});

test('引擎原文落在 errorDetail 里也能对齐（metadata.error 是中文 displayMessage）', () => {
  // 落库时 metadata.error / content 常常是我们自己写的中文 displayMessage，引擎原文
  // 被挤到 errorDetail 的 rawError* 里 —— 专属表认的是引擎英文原文，只扫前两位会
  // 一条都命不中（同一类形态见上面那条 TPM 限流用例）。
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '每天发一条英语口语对话'),
    message({
      id: 'e1',
      type: 'system',
      content: '任务执行出错，请重试。',
      metadata: {
        error: '任务执行出错，请重试。',
        isError: true,
        errorDetail: { model: 'qwen3.6-plus', rawErrorMessage: CHANNEL_REQUIRED_RAW },
      },
    }),
  ]);

  expect(result).not.toBeNull();
  expect(result?.title).toBe(i18nService.t('scheduledTasksDeliveryChannelRequired'));
});

test('定时任务轮次的专属报错用详情页那句判词（且错误条照弹）', () => {
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '每天发一条英语口语对话'),
    rawError('e1', CHANNEL_REQUIRED_RAW),
  ]);

  expect(result).not.toBeNull();
  expect(result?.title).toBe(i18nService.t('scheduledTasksDeliveryChannelRequired'));
});

test('引擎回灌的 cron 轮次（openclawCronRunSessionKey）同样认', () => {
  const result = resolveActiveCoworkError([
    message({
      id: 'u1',
      type: 'user',
      content: '[cron:每日发送英语口语对话] 每天发一条英语口语对话',
      metadata: { openclawCronRunSessionKey: 'cron:e063ea24' },
    }),
    rawError('e1', CHANNEL_REQUIRED_RAW),
  ]);

  expect(result?.title).toBe(i18nService.t('scheduledTasksDeliveryChannelRequired'));
});

test('同样的报错落在普通对话里不套用定时任务文案', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '帮我看下这个' }),
    rawError('e1', CHANNEL_REQUIRED_RAW),
  ]);

  expect(result?.title ?? '').not.toBe(i18nService.t('scheduledTasksDeliveryChannelRequired'));
});

test('定时任务轮次的限流走「下个周期会自己再跑」，不是通用的稍后重试', () => {
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '每天发一条英语口语对话'),
    rawError('e1', RATE_LIMIT_RAW),
  ]);

  expect(result).not.toBeNull();
  expect(result?.title).toBe(i18nService.t('scheduledTasksModelTemporarilyUnavailable'));
  expect(result?.title).not.toBe(i18nService.t(CoworkErrorI18nKey.RateLimit));
});

test('普通对话的限流仍是通用文案，没被定时任务那套揽走', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '帮我看下这个' }),
    rawError('e1', RATE_LIMIT_RAW),
  ]);

  expect(result?.title).toBe(i18nService.t(CoworkErrorI18nKey.RateLimit));
});

// 2026-11-04（学习总结 71b61898）：引擎 tool-loop recovery 终止的 run，cron 落库链
// 按转录判词改写文案后落的是这条形态 —— content/errorKey 都是 coworkErrorToolLoopBlocked。
// 错误条必须照弹（errorKey 不在 UNNAMED_CAUSE 名单）、title 说「模型重复调用了同一
// 工具」而不是误导的「模型请求失败」（真实判词在被洗掉的 error 字段里）。
test('tool-loop 终止的定时任务轮次错误条照弹且说真话', () => {
  const copy = i18nService.t('coworkErrorToolLoopBlocked');
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '请读取我obsidian知识库中本周的学习笔记，整理成一份学习总结'),
    message({
      id: 'e1',
      type: 'system',
      content: copy,
      metadata: { error: copy, isError: true, errorKey: CoworkErrorI18nKey.ToolLoopBlocked },
    }),
  ]);

  expect(result).not.toBeNull();
  expect(result?.title).toBe(copy);
  expect(result?.title).not.toBe(i18nService.t(CoworkErrorI18nKey.ModelRequestFailed));
});

test('历史轮次的报错卡片与当时的 warning 条同源（定时任务专属文案）', () => {
  // 真实调用形态：AssistantTurnBlock 传进来的是**筛过的错误消息**（不含 user 消息），
  // 轮次起点只能由 context.turnStart 显式给出 —— 早期那版靠数组内倒找 user 消息，
  // 这条路径实际一次都没生效过。
  const display = resolveCoworkErrorGroupDisplay(
    [rawError('e1', CHANNEL_REQUIRED_RAW)],
    { turnStart: cronTurnUser('u1', '每天发一条英语口语对话') },
  );

  expect(display?.title).toBe(i18nService.t('scheduledTasksDeliveryChannelRequired'));
  expect(display?.messageIds).toEqual(['e1']);
});

test('历史卡片：普通对话轮次不套用定时任务文案', () => {
  const display = resolveCoworkErrorGroupDisplay(
    [rawError('e1', CHANNEL_REQUIRED_RAW)],
    { turnStart: message({ id: 'u1', type: 'user', content: '帮我看下这个' }) },
  );

  expect(display?.title ?? '').not.toBe(i18nService.t('scheduledTasksDeliveryChannelRequired'));
});

test('历史卡片：拿不到轮次起点时不误判成定时任务轮次', () => {
  const display = resolveCoworkErrorGroupDisplay([rawError('e1', CHANNEL_REQUIRED_RAW)]);

  expect(display?.title ?? '').not.toBe(i18nService.t('scheduledTasksDeliveryChannelRequired'));
});

// ── 用户亲手暂停任务中止的那一轮：**上抬 warning**（2026-11-12 用户拍板）──
//
// 决策史（前三次定案均已被这次拍板推翻，别再翻回去）：
//   - 2026-10-10 静默结算（不落错误消息）；
//   - 2026-10-12 收回静默 —— 与其它 cron 失败同路：置 error + 落错误消息、错误条
//     照弹，文案与详情页同句（当时钉的就是这个断言）；
//   - 2026-11-07（诊断包 d97cd0b7「任务暂停报错」实证定案）：用户主动暂停是正常
//     收尾，不是故障 —— 主进程落**不带 metadata.error** 的中性通知，并收进
//     CONVERSATION_ONLY_ERROR_KEYS（错误条不亮）；
//   - **2026-11-12 用户拍板**（原话「我要求这块的报错走 warning」）：暂停那一轮
//     也走输入框上方的 warning 组件。主进程落库改带 metadata.error
//     （见 settleCronRunDisabledByOperator），CronRunDisabledByOperator 从
//     CONVERSATION_ONLY_ERROR_KEYS 移出。
//
// 这个用例钉的就是新口径：旧形态（带 error + 暂停 errorKey）与新落库形态都必须
// 点亮 warning，且标题就是详情页那句「任务已暂停，正在执行的本次运行已取消。」。
test('暂停任务中止的一轮：上抬 warning，标题与详情页同句', () => {
  const PAUSED_COPY = i18nService.t('coworkErrorCronRunDisabledByOperator');
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '每天发一条英语口语对话'),
    message({
      id: 'e1',
      type: 'system',
      content: PAUSED_COPY,
      metadata: { error: PAUSED_COPY, errorKey: CoworkErrorI18nKey.CronRunDisabledByOperator },
    }),
  ]);

  expect(result).not.toBeNull();
  expect(result?.messageId).toBe('e1');
  expect(result?.title).toBe(PAUSED_COPY);
});

// 2026-11-13 报障（会话 61c660ba「测试8」seq 118 现场）：1107 第三态落库的**存量**
// 暂停通知只有 errorKey、没有 metadata.error —— 用户口径下它同样是「当前/最后的
// 任务失败」，必须照样点亮 warning（isLegacyCronDisabledNotice 兜底，判据见其注释：
// 精确只认暂停这一个 key，刻意中性的 CronSilentCompletion / TurnRetriesExhausted
// 一族不许卷进来）。
test('存量暂停通知（只有 errorKey、不带 error）：同样上抬 warning', () => {
  const PAUSED_COPY = i18nService.t('coworkErrorCronRunDisabledByOperator');
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '每天发一条英语口语对话'),
    message({
      id: 'e1',
      type: 'system',
      content: PAUSED_COPY,
      metadata: { errorKey: CoworkErrorI18nKey.CronRunDisabledByOperator },
    }),
  ]);

  expect(result).not.toBeNull();
  expect(result?.messageId).toBe('e1');
  expect(result?.title).toBe(PAUSED_COPY);
});

// 存量形态的另一半（「只看报错是不是最新的」）：暂停通知之后对话已推进（成功回复），
// 它属于历史 → warning 收掉、回到消息流的卡片（红图标样式）。
test('存量暂停通知后有成功回复：warning 收掉，回消息流卡片', () => {
  const PAUSED_COPY = i18nService.t('coworkErrorCronRunDisabledByOperator');
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '每天发一条英语口语对话'),
    message({
      id: 'e1',
      type: 'system',
      content: PAUSED_COPY,
      metadata: { errorKey: CoworkErrorI18nKey.CronRunDisabledByOperator },
    }),
    message({
      id: 'a1',
      type: 'assistant',
      content: '📅 发送时间：2026年11月13日 09:48 **【厚积薄发】** …',
      metadata: { isFinal: true },
    }),
  ]);

  expect(result).toBeNull();
});

// [2026-11-27 用户拍板] 模型不可用族的静默完成豁免：恢复链换回原模型后，钉模型的
// 「模型不可用」报错与 Auto 过渡轮的静默完成条交替出现——静默完成原先算「推进」把
// warning 收掉，「当前任务模型已不可用」永远挂不到输入框上方；而模型不可用不是
// 会被对话推进消化掉的问题，warning 必须一直挂到用户换模型。现场：14:45
// 「查询北京天气」手动执行只看到「已完成 · 无需回复」，模型不可用的 warning 被吞。
test('模型不可用报错后面的静默完成条不再压掉它的 warning', () => {
  const SILENT_COPY = i18nService.t('coworkErrorCronSilentCompletion');
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '查询北京天气'),
    message({
      id: 'e1',
      type: 'system',
      content: '当前任务模型已不可用，请重新选择',
      metadata: { error: 'model not allowed: lobsterai-server/qwen3.5-flash', isError: true },
    }),
    message({
      id: 's1',
      type: 'system',
      content: SILENT_COPY,
      metadata: { errorKey: CoworkErrorI18nKey.CronSilentCompletion },
    }),
  ]);

  // warning 由前面那条模型不可用报错出面（不再是 null 被静默完成口吞掉）。
  expect(result).not.toBeNull();
  expect(result?.messageId).toBe('e1');
  expect(result?.title).toBe(i18nService.t('coworkErrorModelUnavailable'));
});

// 反向钉子：其它报错（非模型不可用族）后面的静默完成照旧历史化 —— 豁免只给
// 模型不可用族，不许把「报错后静默完成 ⇒ 历史化」的通用规则改掉。
test('其它报错后面的静默完成条照旧历史化（warning 收掉）', () => {
  const SILENT_COPY = i18nService.t('coworkErrorCronSilentCompletion');
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '查询北京天气'),
    message({
      id: 'e1',
      type: 'system',
      content: 'LLM idle timeout',
      metadata: { error: 'LLM idle timeout', isError: true },
    }),
    message({
      id: 's1',
      type: 'system',
      content: SILENT_COPY,
      metadata: { errorKey: CoworkErrorI18nKey.CronSilentCompletion },
    }),
  ]);

  expect(result).toBeNull();
});

// 防扩大闸：别的 key 的 errorKey-only 中性告知**不许**因为这次兼容变成 error-bearing
//（CronSilentCompletion 是成功的一种形态，弹 warning 会把成功轮渲染成红色待办）。
test('CronSilentCompletion 的 errorKey-only 形态仍不算错误', () => {
  const SILENT_COPY = i18nService.t('coworkErrorCronSilentCompletion');
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '每天发一条英语口语对话'),
    message({
      id: 'e1',
      type: 'system',
      content: SILENT_COPY,
      metadata: { errorKey: CoworkErrorI18nKey.CronSilentCompletion },
    }),
  ]);

  expect(result).toBeNull();
});

// 让位规则（2026-11-13，统一适用新旧两种落库形态）：暂停通知是本轮**收尾判词**，
// 本轮它之前已有别的错误时把 warning 让给那条 —— 1111 用户原话钉过这个现场
//（余额报错后跟暂停通知，挂的是余额）。新形态（带 error）在这里一并钉住。
test('余额报错后跟新形态暂停通知：warning 让位给余额错误', () => {
  const PAUSED_COPY = i18nService.t('coworkErrorCronRunDisabledByOperator');
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '每次发送2段简短的英语对话给我'),
    message({
      id: 'e-balance',
      type: 'system',
      content: '当前余额不足，请企业管理员充值后继续使用',
      metadata: {
        isError: true,
        error: '当前余额不足，请企业管理员充值后继续使用',
        errorKey: CoworkErrorI18nKey.InsufficientBalance,
      },
    }),
    message({
      id: 's-paused',
      type: 'system',
      content: PAUSED_COPY,
      metadata: { error: PAUSED_COPY, errorKey: CoworkErrorI18nKey.CronRunDisabledByOperator },
    }),
  ]);

  expect(result?.messageId).toBe('e-balance');
  expect(result?.title).toBe('当前余额不足，请企业管理员充值后继续使用');
});

// 同一支的另一半：用户**删除任务 / 取消某次运行**时，引擎中止在跑的那一轮
// （`Cron job removed by operator.` / `Cancelled by operator.`）。它与暂停是两句不同的话
//（详情页亦然：scheduledTasksRunCancelled vs ...JobPaused），所以这里连「不能显示成
// 暂停那句」一起钉住。⚠️ 删除/取消**维持错误条行为不动**（2026-11-07 只翻暂停这一
// 条：取消某次运行后，错误条上那颗重试按钮还有「重跑那个任务」的实际出路，与暂停
// 不同 —— 任务都停用过的暂停场景里它才是死按钮）。
test('删除任务/取消运行中止的一轮：文案与详情页的「本次运行已取消。」同句', () => {
  const CANCELLED_COPY = i18nService.t('coworkErrorCronRunCancelledByOperator');
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '每天发一条英语口语对话'),
    message({
      id: 'e1',
      type: 'system',
      content: CANCELLED_COPY,
      metadata: { error: CANCELLED_COPY },
    }),
  ]);

  expect(result).not.toBeNull();
  expect(result?.title).toBe(i18nService.t('scheduledTasksRunCancelled'));
  expect(result?.title).not.toBe(i18nService.t('scheduledTasksRunCancelledJobPaused'));
});

// ── 定时任务会话里的按钮分派（2026-10-13 现场）───────────────────────────────
// 定时任务那一轮失败时，错误条按钮的**动作**不是「重试」（= 重发上一条用户消息，
// 没有 job 上下文，引擎不会投递钉钉）而是重跑那个任务。判据就是这里的 cronJobId：
// 有它 → 调用方走 ScheduledTaskIpc.RunManually；没有 → 照旧重试。
// 文案 2026-10-19 起两边都是「重试」，所以这里断言的是 cronJobId 有没有被带出来，
// 别去断言按钮文案。

test('cron 出口写下的 cronJobId 会被带出来', () => {
  const jobId = '91716a7e-d766-495f-aca0-8edeb0e85e20';
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '每天发一条英语口语对话'),
    message({
      id: 'e1',
      type: 'system',
      content: '定时任务触发时应用未启动。现在已就绪，点「重试」即可。',
      metadata: {
        error: '定时任务触发时应用未启动。现在已就绪，点「重试」即可。',
        isError: true,
        cronJobId: jobId,
      },
    }),
  ]);

  expect(result?.cronJobId).toBe(jobId);
});

test('错误消息没带 cronJobId 时，回落到这一轮入口的 cron sessionKey', () => {
  const jobId = '91716a7e-d766-495f-aca0-8edeb0e85e20';
  const result = resolveActiveCoworkError([
    message({
      id: 'u1',
      type: 'user',
      content: '每天发一条英语口语对话',
      metadata: { openclawCronRunSessionKey: `agent:main:cron:${jobId}:run:run-1` },
    }),
    idleTimeoutError('e1'),
  ]);

  expect(result?.cronJobId).toBe(jobId);
});

test('普通对话失败没有 cronJobId，按钮照旧是「重试」', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '帮我看下这个' }),
    idleTimeoutError('e1'),
  ]);

  expect(result?.cronJobId).toBeNull();
});

/**
 * 2026-10-14 现场：定时任务读了 `daily-trending/SKILL.md`，文档正文里就有
 * "To avoid context overflow, fetch in batches with character limits!"。
 *
 * 原先 isContextOverflowMessage 扫六个文本位、**含 message.content**，于是模型
 * 复述一句（或这条消息本身就是带 isError 的 assistant 正文）就把整组判成上下文
 * 溢出，卡片弹「这次对话已经装不下了」；而引擎那一侧对同一会话 `sessions.compact`
 * 回的是 Noop（「当前上下文无需压缩」，日志 `route=fits estimatedPromptTokens=39340
 * overflowTokens=0`）。全库 7482 条消息命中该正则的只有 5 条，其中 4 条就是这份
 * 技能文档的正文。
 *
 * 这条钉住修法：**模型自己的可见正文永远不算引擎判词**。
 */
test('assistant 正文里出现 context overflow 字样不算上下文溢出', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '发一条今天的娱乐新闻' }),
    message({
      id: 'a1',
      type: 'assistant',
      content: 'To avoid context overflow, fetch in batches with character limits!',
      metadata: { isError: true },
    }),
  ]);

  expect(result?.contextOverflow).toBe(false);
});

test('引擎兜底 assistant 消息（正文就是引擎原文）仍判为上下文溢出', () => {
  // 兜底模板②：这条的 content **就是**引擎原话，所以 content 位对它仍然有效
  //（见 coworkActiveError 的 canScanMessageContent）。
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '继续' }),
    message({
      id: 'a1',
      type: 'assistant',
      content: 'Context overflow: this conversation is too large for the model.',
    }),
  ]);

  expect(result?.contextOverflow).toBe(true);
});

test('metadata.errorKey 是权威判据：真溢出现场仍判为上下文溢出', () => {
  // 诊断包 698a3a45 的形状：主进程算出来的 key + 引擎原文一起落库。
  const rawErrorMessage = '⚠️ Auto-compaction could not recover this turn.';
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '继续' }),
    message({
      id: 'e1',
      type: 'system',
      content: '这次对话已经装不下了',
      metadata: {
        error: '这次对话已经装不下了',
        isError: true,
        errorKey: CoworkErrorI18nKey.ContextOverflow,
        errorDetail: { rawErrorMessage },
      },
    }),
  ]);

  expect(result?.contextOverflow).toBe(true);
});

// ── 投递失败不再占住错误条（2026-10-20 用户报障）────────────────────────────
//
// 现场形状取自会话 6c80b56a（job 27822e75「科技早报」）：这一轮正文完整产出，
// 引擎随后在投递阶段抛 `Unsupported channel: dingtalk-connector`（目标渠道被禁用，
// 见 im_config 里那个 enabled:false 的钉钉实例），run 被整体标成 error。
//
// 原先这条与其它 cron 失败同路，点亮输入框上方的红条 + 「重试」，用户读成
//「本地定时任务执行报错了？但是产出了一部分了」—— 而任务其实成功，只是结果没送出去。
// 现在它进 CONVERSATION_ONLY_ERROR_KEYS：不再上升为错误条，留在对话流里。
//
// 落库形态按真实的写：type='system'、中文文案、metadata 带 errorKey + cronJobId。
test('投递失败（渠道未启用）不上升为错误条', () => {
  const DELIVERY_COPY = i18nService.t('coworkErrorCronDeliveryTargetUnavailable');
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '请收集并总结过去 24 小时的科技、AI 与产品动态'),
    message({
      id: 'a1',
      type: 'assistant',
      content: '# 📰 科技早报 | 2026年10月20日（周二）\n\n过去一天，科技与 AI 动态集中在两条线…',
    }),
    message({
      id: 'e1',
      type: 'system',
      content: DELIVERY_COPY,
      metadata: {
        error: DELIVERY_COPY,
        errorKey: CoworkErrorI18nKey.CronDeliveryTargetUnavailable,
        cronJobId: '27822e75-e49c-4c15-b06b-1361af2d2045',
      },
    }),
  ]);

  expect(result).toBeNull();
});

// ── Auto 兜底介入提示让位（2026-11-24 用户现场）──────────────────────────────
//
// 现场形状：job「每日推荐一个减肥食谱给我」第 3 次失败（ServerError，16s）落了
// 失败判词，CronJobService 观察到三连败紧随其后落下介入提示「这个任务已连续失败
// 3 次…」。86f91449a 把介入提示收进 CONVERSATION_ONLY_ERROR_KEYS 后，尾扫在它
// 身上无差别 return null —— 真实失败既不上抬 warning（用户拍板「warning 组件
// 显示第一个的 error 内容」）、卡片照留流内与介入提示并排两条（「不应该出现两个
// 报错的error信息」）。修法两件：① 介入提示让位 —— 倒扫越过它，命中前面的真实
// 失败上抬 warning；② 介入提示整卡不进对话流（AssistantTurnBlock renderSystemMessage
// 按 key 隐藏，它的展示位在任务详情面板的黄色横幅）。介入提示也不进 errorGroup，
// suppressedMessageIds 收不走它（收它的活由渲染闸干）。
test('Auto 兜底介入提示不挡真实失败上抬 warning：倒扫越过它命中失败判词', () => {
  const NOTICE_COPY = '这个任务已连续失败 3 次，接下来会自动换其他模型运行。运行成功后会自动换回原来的模型。';
  const SERVER_COPY = '服务端出现错误，请稍后重试。';
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '每日推荐一个减肥食谱给我'),
    message({
      id: 'e1',
      type: 'system',
      content: SERVER_COPY,
      metadata: {
        error: SERVER_COPY,
        errorKey: CoworkErrorI18nKey.ServerError,
        cronJobId: '533ca878-0000-0000-0000-000000000000',
      },
    }),
    message({
      id: 'n1',
      type: 'system',
      content: NOTICE_COPY,
      metadata: {
        error: NOTICE_COPY,
        errorKey: CoworkErrorI18nKey.CronAutoFallbackEngaged,
        cronJobId: '533ca878-0000-0000-0000-000000000000',
      },
    }),
  ]);

  // 真实失败上抬 warning（按 key 说得出原因，不走「说不出原因」吞条）。
  expect(result).not.toBeNull();
  expect(result?.messageId).toBe('e1');
  // 失败判词卡片被 warning 接管收走；介入提示不在接管集合里，留在对话流。
  expect(result?.suppressedMessageIds).toContain('e1');
  expect(result?.suppressedMessageIds).not.toContain('n1');
});

// 对照：同族另外两条。
// 【2026-12-07】「六连败自动关闭」改为**让位**（与上面的介入提示同口径）：它是纯状态
// 播报、连对话流都不进（2026-11-26 拍板），尾部是它时倒扫越过它，由真实的失败判词
// 上抬 warning。此前它不让位 → warning 不弹、真实失败只留在对话流卡片里，与介入
// 提示移出前的现场同构。
test('Auto 兜底「六连败关闭」让位给真实失败；「恢复受阻」仍交回对话流', () => {
  const UNAVAILABLE_COPY = '当前模型已不可用，请重新选择。';
  const EXHAUSTED_COPY = '这个任务已连续失败 6 次，已自动停用。';
  const SERVER_COPY = '服务端出现错误，请稍后重试。';
  const failure = () => message({
    id: 'e1',
    type: 'system',
    content: SERVER_COPY,
    metadata: {
      error: SERVER_COPY,
      errorKey: CoworkErrorI18nKey.ServerError,
      cronJobId: 'job-x',
    },
  });

  // 恢复受阻：带着「去改配置」的待办，不让位（2026-11-24 拍板不变）。
  expect(resolveActiveCoworkError([
    cronTurnUser('u1', '每日推荐一个减肥食谱给我'),
    failure(),
    message({
      id: 'n1',
      type: 'system',
      content: UNAVAILABLE_COPY,
      metadata: {
        error: UNAVAILABLE_COPY,
        errorKey: CoworkErrorI18nKey.CronAutoFallbackModelUnavailable,
        cronJobId: 'job-x',
      },
    }),
  ])).toBeNull();

  // 六连败关闭：状态播报，让位 → 真实失败上抬 warning。
  const active = resolveActiveCoworkError([
    cronTurnUser('u1', '每日推荐一个减肥食谱给我'),
    failure(),
    message({
      id: 'n2',
      type: 'system',
      content: EXHAUSTED_COPY,
      metadata: {
        error: EXHAUSTED_COPY,
        errorKey: CoworkErrorI18nKey.CronAutoFallbackExhausted,
        cronJobId: 'job-x',
      },
    }),
  ]);
  expect(active).not.toBeNull();
  expect(active?.messageId).toBe('e1');
});
//
// 2026-11-05 现场取自钉钉私聊与 job fa5805df「每日英语学习」共用的一条会话：会话
// 中部躺着 11:01 与 11:09 两条 coworkErrorCronRunNoResult（几十小时前某一轮丢了
// 终态，由 surfaceDroppedCronRunNotice 补判落下的），尾部是同一天 18:13 的
// coworkErrorCronSilentCompletion「已正常完成」。当时据此把 key 收进
// CONVERSATION_ONLY_ERROR_KEYS（一律不上抬）。
//
// 2026-11-11 用户拍板「只看报错是不是最新的」后移出：11-05 那个形状由尾扫兜住
// （尾部 silent completion 是 historicizing 消息，倒扫先命中它 → 不弹）；而豁免
// 留在集合里的剩余作用只剩把**尾部就是这条**的现场拦掉 —— 13:37 实证（job
// 955dccb3「娱乐新闻推荐」）：13:37 唤醒 → 13:40:39 落 NoResult，是会话最后一条，
// 用户原话「我当前的这条定时任务，是最后一条啊？应该展示warning组件啊？」。
test('「定时任务没跑完也没结果」：尾部是它就上抬，尾部已被正常完成盖住就不抬', () => {
  const NO_RESULT_COPY = i18nService.t('coworkErrorCronRunNoResult');
  const SILENT_COPY = i18nService.t('coworkErrorCronSilentCompletion');
  const turn = () => [
    cronTurnUser('u1', '每天发一条英语口语对话'),
    message({
      id: 'e1',
      type: 'system',
      content: NO_RESULT_COPY,
      metadata: {
        error: NO_RESULT_COPY,
        errorKey: CoworkErrorI18nKey.CronRunNoResult,
        cronJobId: 'fa5805df-3c8b-4c7e-9a1a-000000000000',
      },
    }),
    message({
      id: 's1',
      type: 'system',
      content: SILENT_COPY,
      metadata: { errorKey: CoworkErrorI18nKey.CronSilentCompletion },
    }),
  ];

  // 11-05 现场形状：尾部是 silent completion（历史化消息），倒扫先命中它 → 不弹。
  expect(resolveActiveCoworkError(turn())).toBeNull();

  // 13:37 现场形状：丢终态那条就是最后一条 → 必须上抬 warning（归「当前执行
  // 报错」，与 CronRunInterruptedByRestart 同口径）。
  const [user, noResult, silent] = turn();
  const latest = resolveActiveCoworkError([user, silent, noResult]);
  expect(latest).not.toBeNull();
  expect(latest?.messageId).toBe('e1');
});

test('收窄这一个 key 之后，其它 cron 失败仍照弹错误条', () => {
  // 对照：同一条会话形状换成「一个投递渠道都没配」的引擎原文（CHANNEL_REQUIRED_RAW）
  // 照样弹 —— 它说的是「这个任务没法跑」，是待办，不是告知。
  const result = resolveActiveCoworkError([
    cronTurnUser('u1', '每天发一条英语口语对话'),
    rawError('e1', CHANNEL_REQUIRED_RAW),
  ]);

  expect(result).not.toBeNull();
  expect(result?.title).toBe(i18nService.t('scheduledTasksDeliveryChannelRequired'));
});

// [附录C#29 回归锁] 2026-10-20 ST-T015：余额用完不该挂「任务执行失败」字样。
// 4b02b9c4 修复后，错误条的判定应区分「余额证据」与「通用失败」。
describe('balance error does not carry task failure label (bug #29 regression lock)', () => {
  test('coworkActivityFailed key is distinct from quota exhaustion key', async () => {
    const { CoworkErrorI18nKey, isLobsterAIQuotaExhaustedError } = await import(
      '../../../common/coworkErrorClassify'
    );
    // 两个 key 不同——余额不足错误不应命中 coworkActivityFailed 文案。
    // coworkActivityFailed 是 i18n 原生键（messageDisplayUtils/AgentTaskRow
    // 直用字符串，不在 CoworkErrorI18nKey 枚举里），故用字面量对照。
    expect(CoworkErrorI18nKey.InsufficientBalance).not.toBe('coworkActivityFailed');
    // isLobsterAIQuotaExhaustedError 只认 403 证据文案，不认通用失败文案。
    expect(isLobsterAIQuotaExhaustedError('当前余额不足，请充值后重试')).toBe(true);
    expect(isLobsterAIQuotaExhaustedError('任务执行失败')).toBe(false);
  });
});

// 2026-11-07 拍板「展示最新的报错」的回归锁（1106 报障「17:30 报了 2 次提示」）：
// run 丢终态的 conversation-only 告知被背靠背的后续错误取代时不再渲染。
// 现场（会话 0c3b20f5）：17:20 CronRunNoResult「运行失败没有结果」之后紧跟着
// 17:30 CronModelPreflightSkipped「模型服务暂时无响应」—— 两条都在对话流里成卡，
// 用户读到「报了两遍」；拍板收掉旧的、只留最新的。
//
// 2026-11-11 CronRunNoResult 移出 CONVERSATION_ONLY_ERROR_KEYS 后，这里的
// 「旧告知」换用仍在集合内的 CronDeliveryTargetUnavailable 重铸——机制不变，
// 服务对象换成剩下的告知族；NoResult 背靠背的去重由错误组并卡接手（见
// resolveStaleConversationOnlyErrorIds 的注释）。
describe('resolveStaleConversationOnlyErrorIds', () => {
  const notice = (id: string, ts = 1): CoworkMessage => message({
    id,
    type: 'system',
    content: '本次任务已执行完成，结果未能发送到目标渠道',
    timestamp: ts,
    metadata: {
      error: '本次任务已执行完成，结果未能发送到目标渠道',
      errorKey: 'coworkErrorCronDeliveryTargetUnavailable',
    },
  });
  const preflightSkipped = (id: string, ts = 2): CoworkMessage => message({
    id,
    type: 'system',
    content: '本轮定时任务未执行：模型服务暂时无响应',
    timestamp: ts,
    metadata: {
      error: '本轮定时任务未执行：模型服务暂时无响应',
      errorKey: 'coworkErrorCronModelPreflightSkipped',
      cronJobId: 'job-1',
    },
  });

  test('delivery notice followed back-to-back by a later error is superseded (the 1106 shape)', () => {
    const stale = resolveStaleConversationOnlyErrorIds([notice('old'), preflightSkipped('new')]);
    expect([...stale]).toEqual(['old']);
  });

  test('two conversation-only notices back-to-back keep only the newest', () => {
    const stale = resolveStaleConversationOnlyErrorIds([
      notice('old-1', 1),
      notice('old-2', 2),
    ]);
    expect([...stale]).toEqual(['old-1']);
  });

  test('429 error first + rate-limit-exhausted notice second: BOTH stay (2026-10-19 decision)', () => {
    const rateLimited = message({
      id: 'rl',
      type: 'system',
      content: 'LLM rate limited',
      timestamp: 1,
      metadata: { error: 'LLM rate limited', isError: true },
    });
    const exhausted = message({
      id: 'exhausted',
      type: 'system',
      content: '限流重试额度用尽',
      timestamp: 2,
      metadata: { error: '限流重试额度用尽', errorKey: 'coworkErrorCronRateLimitExhausted' },
    });
    const stale = resolveStaleConversationOnlyErrorIds([rateLimited, exhausted]);
    expect([...stale]).toEqual([]);
  });

  test('a normal message in between breaks the supersession — history stays visible', () => {
    const reply = message({ id: 'reply', type: 'assistant', content: '已送达', timestamp: 2 });
    const stale = resolveStaleConversationOnlyErrorIds([notice('old'), reply, preflightSkipped('new')]);
    expect([...stale]).toEqual([]);
  });

  test('a user message (next turn) in between breaks the supersession', () => {
    const wake = message({ id: 'wake', type: 'user', content: '下一轮唤醒', timestamp: 2 });
    const stale = resolveStaleConversationOnlyErrorIds([notice('old'), wake, preflightSkipped('new')]);
    expect([...stale]).toEqual([]);
  });

  test('empty list and no errors yield an empty set', () => {
    expect([...resolveStaleConversationOnlyErrorIds([])]).toEqual([]);
    const normal = message({ id: 'n', type: 'assistant', content: 'ok' });
    expect([...resolveStaleConversationOnlyErrorIds([normal])]).toEqual([]);
  });
});

// 2026-11-17 用户报障（诊断包 定时 减肥食谱推荐-533ca878，会话 533ca878）：定时任务
// 暂停报错「任务已暂停，正在执行的本次运行已取消。」后点「重试」重跑成功，对话记录里
// 那条报错**彻底消失**（用户原话「应该显示：任务已暂停，正在执行的本次运行已取消」）。
// 根因：dismissedErrorGroupIds 是「重试中先收起来」的记账，只增不减，重试跑成了也没人
// 把卡片放回来。hasSuccessfulReplyAfter 就是「重试已经跑成、卡片该放回来」的判据。
describe('hasSuccessfulReplyAfter —— 重试跑成后放回报错卡片', () => {
  const pausedNotice = (id: string): CoworkMessage => message({
    id,
    type: 'system',
    content: '任务已暂停，正在执行的本次运行已取消。',
    metadata: {
      error: '任务已暂停，正在执行的本次运行已取消。',
      errorKey: CoworkErrorI18nKey.CronRunDisabledByOperator,
    },
  });

  test('重试跑成（后面落了成功回复）→ 放回', () => {
    const items = [
      message({ id: 'wake-1', type: 'user', content: '每次推荐一个减肥食谱给我' }),
      pausedNotice('paused'),
      message({ id: 'wake-2', type: 'user', content: '每次推荐一个减肥食谱给我' }),
      message({ id: 'think', type: 'assistant', content: '思考', metadata: { isThinking: true } }),
      message({ id: 'reply', type: 'assistant', content: '今天的减肥食谱推荐来啦' }),
    ];
    expect(hasSuccessfulReplyAfter(items, 'paused')).toBe(true);
  });

  test('重试刚点下去、新一轮 user 刚唤醒 → 卡片继续收着', () => {
    const items = [
      message({ id: 'wake-1', type: 'user', content: '每次推荐一个减肥食谱给我' }),
      pausedNotice('paused'),
      message({ id: 'wake-2', type: 'user', content: '每次推荐一个减肥食谱给我' }),
    ];
    expect(hasSuccessfulReplyAfter(items, 'paused')).toBe(false);
  });

  test('重试又失败（尾部是新的报错）→ 旧卡片让位给新报错，不算跑成', () => {
    const items = [
      message({ id: 'wake-1', type: 'user', content: '每次推荐一个减肥食谱给我' }),
      pausedNotice('paused'),
      message({ id: 'wake-2', type: 'user', content: '每次推荐一个减肥食谱给我' }),
      message({
        id: 'new-error',
        type: 'system',
        content: 'LLM idle timeout',
        metadata: { error: 'LLM idle timeout', isError: true },
      }),
    ];
    expect(hasSuccessfulReplyAfter(items, 'paused')).toBe(false);
  });

  test('引擎兜底文案不算成功回复', () => {
    const items = [
      pausedNotice('paused'),
      message({ id: 'fallback', type: 'assistant', content: 'The agent run failed before producing a reply.' }),
    ];
    expect(hasSuccessfulReplyAfter(items, 'paused')).toBe(false);
  });

  test('消息 id 不在窗口里 / 空列表 → false（保守收起）', () => {
    expect(hasSuccessfulReplyAfter([], 'paused')).toBe(false);
    expect(hasSuccessfulReplyAfter(null, 'paused')).toBe(false);
    const items = [message({ id: 'reply', type: 'assistant', content: '好的' })];
    expect(hasSuccessfulReplyAfter(items, 'paused')).toBe(false);
  });
});

// 2026-11-18 用户拍板（会话 f24ab248 余额现场）：报错条上点「重试」，重试轮执行
// 1m19s 期间对话流里上一轮报错零显示（warning 被 dismiss 收掉、卡片压着等成功
// 回复），跑完才冒出来 —— 「第二个任务都开始执行了，执行过程中第一个后面异常
// 没有任何返回」。hasUserMessageAfter 认「新一轮 user 已落库（重试已发出去）」，
// 比成功回复判据更早触发：重试一开跑，报错就回到对话流。
describe('hasUserMessageAfter —— 重试开跑即放回报错卡片', () => {
  const balanceError = (id: string): CoworkMessage => message({
    id,
    type: 'system',
    content: '当前余额不足，请企业管理员充值后继续使用',
    metadata: {
      error: '当前余额不足，请企业管理员充值后继续使用',
      errorKey: CoworkErrorI18nKey.InsufficientBalance,
    },
  });

  test('重试的 user 消息已落库、尚无任何回复 → true（执行期间立即放回）', () => {
    const items = [
      message({ id: 'ask', type: 'user', content: '你直接根据手机号查好了' }),
      balanceError('quota'),
      message({ id: 'resent', type: 'user', content: '你直接根据手机号查好了' }),
      message({ id: 'think', type: 'assistant', content: '思考中', metadata: { isThinking: true } }),
    ];
    expect(hasUserMessageAfter(items, 'quota')).toBe(true);
  });

  test('重试刚点下去、重发还没落库（错误后只有 thinking/tool）→ false（继续收着）', () => {
    const items = [
      message({ id: 'ask', type: 'user', content: '你直接根据手机号查好了' }),
      balanceError('quota'),
      message({ id: 'think', type: 'assistant', content: '思考中', metadata: { isThinking: true } }),
      message({ id: 'tool', type: 'tool_result', content: '(no output)' }),
    ];
    expect(hasUserMessageAfter(items, 'quota')).toBe(false);
  });

  test('错误后跟的是空 user 消息（无正文）→ false', () => {
    const items = [
      balanceError('quota'),
      message({ id: 'empty', type: 'user', content: '' }),
    ];
    expect(hasUserMessageAfter(items, 'quota')).toBe(false);
  });

  test('消息 id 不在窗口里 / 空列表 → false（保守收起）', () => {
    expect(hasUserMessageAfter([], 'quota')).toBe(false);
    expect(hasUserMessageAfter(null, 'quota')).toBe(false);
    const items = [message({ id: 'ask', type: 'user', content: '好的' })];
    expect(hasUserMessageAfter(items, 'quota')).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// resolveCoworkErrorGroupDisplaysByRun —— 按 run 边界切错误组（2026-11-18）。
// 现场：微信镜像 931e5b01 一次 user「你好」起的 turn 塞了 14 条跨调度日的报错，
// 旧「整组并卡」只渲染第一张，其余全部零渲染（用户原话「有的失败了，结果没
// 显示报错信息」）。修法：错误之间隔着成功回复（= 上一轮已交付）就切段。
// ─────────────────────────────────────────────────────────────────────────────
describe('resolveCoworkErrorGroupDisplaysByRun', () => {
  const balanceError = (id: string): CoworkMessage => message({
    id,
    type: 'system',
    content: '当前余额不足',
    metadata: { error: '当前余额不足', errorKey: 'coworkErrorInsufficientBalance' },
  });
  const reply = (id: string): CoworkMessage => message({
    id,
    type: 'assistant',
    content: '今日成语分享：画蛇添足',
  });
  const thinking = (id: string): CoworkMessage => message({
    id,
    type: 'assistant',
    content: '让我核对一下典源',
    metadata: { isThinking: true },
  });

  test('同 run 的两条错误仍并成一组（并卡语义不变）', () => {
    const groups = resolveCoworkErrorGroupDisplaysByRun(
      [balanceError('e1'), balanceError('e2')],
      { turnStart: message({ id: 'u', type: 'user', content: '每日成语' }) },
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.messageIds).toEqual(['e1', 'e2']);
  });

  test('错误隔着成功回复 → 切成两组、各归各的卡（2026-11-18 现场）', () => {
    const groups = resolveCoworkErrorGroupDisplaysByRun(
      [balanceError('e1'), reply('r1'), balanceError('e2'), reply('r2'), balanceError('e3')],
      { turnStart: message({ id: 'u', type: 'user', content: '你好' }) },
    );
    expect(groups).toHaveLength(3);
    expect(groups.map(group => group.messageIds)).toEqual([['e1'], ['e2'], ['e3']]);
  });

  test('思考流不是 run 边界（中间的思考不切组）', () => {
    const groups = resolveCoworkErrorGroupDisplaysByRun(
      [balanceError('e1'), thinking('t1'), balanceError('e2')],
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.messageIds).toEqual(['e1', 'e2']);
  });

  test('conversation-only 告知照旧不进组', () => {
    const notice = message({
      id: 'conv-only',
      type: 'system',
      content: '结果未能发送',
      metadata: { error: '结果未能发送', errorKey: 'coworkErrorCronDeliveryTargetUnavailable' },
    });
    const groups = resolveCoworkErrorGroupDisplaysByRun([notice, balanceError('e1')]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.messageIds).toEqual(['e1']);
  });
});

// ---------------------------------------------------------------------------
// 对话轮被应用退出打断（2026-12-01 诊断包 4eab20b0「任务没产出就完成了？」）
//
// 三条消息取自诊断包 messages.jsonl 的原值（时间戳、metadata 一字未改）：模型
// 18:26:37 刚发出第一个工具调用，18:26:40 用户退出应用。末尾那条系统消息是
// 主进程启动对账（coworkStore.markInterruptedTurns）补的。
// ---------------------------------------------------------------------------
describe('对话轮被应用退出打断 → 可重试的错误', () => {
  const interruptedCopy = i18nService.t('coworkErrorTurnInterruptedByAppRestart');
  const transcript = (): CoworkMessage[] => [
    message({
      id: 'ab517378', type: 'user', timestamp: 1796120530637,
      content: '结合视频，写个适合发朋友圈的文案\n\n输入文件: E:\\TWT\\zhuomianxiazai\\待删\\puppy_4s.mp4',
    }),
    message({
      id: 'ba59db6c', type: 'assistant', timestamp: 1796120797478,
      content: '用户要结合视频写朋友圈文案。需要先看视频内容。',
      metadata: { isThinking: true, isStreaming: false, isFinal: true },
    }),
    message({
      id: '7e63ef72', type: 'tool_use', timestamp: 1796120797681,
      content: 'Using tool: exec',
      metadata: { toolName: 'exec', toolInput: { command: 'Get-ChildItem' }, toolUseId: 'call_8bce' },
    }),
  ];
  const interruptedNotice = (): CoworkMessage => message({
    id: 'interrupted-notice',
    type: 'system',
    timestamp: 1796130000000,
    content: interruptedCopy,
    metadata: {
      kind: 'interrupted_turn',
      isError: true,
      error: interruptedCopy,
      errorKey: CoworkErrorI18nKey.TurnInterruptedByAppRestart,
    },
  });

  test('补标之后：输入框上方弹错误条，重试载荷是原来那条用户消息', () => {
    // 这就是「这类情况重试行不行」的答案：错误条 + 重试按钮本来就有，只差这一条报错。
    const active = resolveActiveCoworkError([...transcript(), interruptedNotice()]);
    expect(active).not.toBeNull();
    expect(active?.title).toBe(interruptedCopy);
    expect(active?.retryPrompt).toContain('结合视频，写个适合发朋友圈的文案');
    expect(active?.suppressedMessageIds).toEqual(['interrupted-notice']);
    // 普通对话轮，不是定时任务：按钮动作是「重发上一条用户消息」，不是重跑任务。
    expect(active?.cronJobId).toBeNull();
  });

  test('补标之前（修复前的库形态）：确实没有任何报错 —— 这就是「已完成却没产出」', () => {
    // 钉住修复前的事实，防止以后有人误以为是渲染层判错了。
    expect(resolveActiveCoworkError(transcript())).toBeNull();
  });

  // 2026-12-03 诊断包 26081fbc：零产出被打断的轮。模型请求发出后一个字没回，用户就退出了
  // 应用 —— 库里本轮只有那条 user 消息。主进程按 user 消息上的 cutOffByAppQuit 补同一条报错。
  test('零产出被打断（库里只有 user）：补标之后同样弹错误条，重试载荷就是那条用户消息', () => {
    const zeroOutput = [
      message({ id: 'b39b86f4', type: 'user', timestamp: 1796277998109, content: '你好' }),
    ];
    // 补标之前：没有任何报错 —— 这正是用户看到的「退出再打开，什么提示都没有」。
    expect(resolveActiveCoworkError(zeroOutput)).toBeNull();

    const active = resolveActiveCoworkError([...zeroOutput, interruptedNotice()]);
    expect(active).not.toBeNull();
    expect(active?.title).toBe(interruptedCopy);
    expect(active?.retryPrompt).toBe('你好');
    expect(active?.cronJobId).toBeNull();
  });

  test('文案与主进程落库的那句是同一句（两份文案表不许漂移）', () => {
    // hasNamedCause 靠 errorKey 判定，但历史卡 / warning 的标题仍走译文 —— 漂移会让
    // 两处对同一件事说两种话。这里断言 key 能译出来、且不是 key 字面量。
    expect(interruptedCopy).not.toBe('coworkErrorTurnInterruptedByAppRestart');
    expect(interruptedCopy).toContain('没有返回结果');
    expect(interruptedCopy).toContain('重试');
  });

  test('用户后来又发了消息：报错属于历史，不再拦在输入框上方', () => {
    const later = [
      ...transcript(),
      interruptedNotice(),
      message({ id: 'u2', type: 'user', timestamp: 1796130001000, content: '算了，不用了' }),
    ];
    expect(resolveActiveCoworkError(later)).toBeNull();
  });

  test('重试跑成之后：中断报错被同轮成功回复覆盖，不再渲染成失败卡', () => {
    // superseded 语义对这一类成立吗？—— 不成立也成立的两面都在这里钉住：
    // 中断报错是**上一轮**的终局，重试是**新的一轮**（错误条重试 = 重发 user 消息）。
    // 所以重试后它前面隔着一条新的 user 消息，天然归上一轮，不会被当成本轮的错误。
    const retried = [
      ...transcript(),
      interruptedNotice(),
      message({ id: 'u2', type: 'user', timestamp: 1796130001000, content: '结合视频，写个适合发朋友圈的文案' }),
      message({
        id: 'a2', type: 'assistant', timestamp: 1796130002000,
        content: '文案：今天也是被小狗治愈的一天 🐶', metadata: { isFinal: true },
      }),
    ];
    expect(resolveActiveCoworkError(retried)).toBeNull();
    // 历史卡仍如实留在上一轮（那是当时发生的事实），与 warning 是同一句话。
    const groups = resolveCoworkErrorGroupDisplaysByRun(
      retried,
      { turnStart: retried[0] },
    );
    expect(groups.some(group => group.messageIds.includes('interrupted-notice'))).toBe(true);
    const group = groups.find(entry => entry.messageIds.includes('interrupted-notice'));
    expect(group?.title).toBe(interruptedCopy);
  });

  test('这一类不在「系统级 / 仅对话流 / 说不清原因」三个集合里 —— 否则重试按钮出不来', () => {
    // 进任何一个集合的错误条都不弹。直接用结果说话：能解析出可重试的错误，
    // 且标题不是兜底那两句。
    const active = resolveActiveCoworkError([...transcript(), interruptedNotice()]);
    expect(active?.title).not.toBe(i18nService.t('coworkErrorModelRequestFailed'));
    expect(active?.title).not.toBe(i18nService.t('coworkErrorUnknown'));
  });

  // 2026-12-02 诊断包 b4a96931 同机现场「[任务被中断] 上一轮任务执行到一半时应用退出了…」
  // 只显示成一行灰字。原因是旧版 resetRunningSessions 落的那条**只带 kind、不带 error**。
  test('旧版中性灰字（只带 kind）不是报错条：修复前的库形态确实没有任何 warning', () => {
    // 钉住修复前的事实：渲染层没有任何分支认这条灰字，所以它永远不会变成 warning。
    // 治理点在主进程（灰字不再落库，统一落带 errorKey 的报错），不在渲染层。
    const legacyGray = message({
      id: 'legacy-gray', type: 'system', timestamp: 1796130000000,
      content: i18nService.t('taskInterruptedByAppRestart'),
      metadata: { kind: 'interrupted_turn' },
    });
    expect(resolveActiveCoworkError([...transcript(), legacyGray])).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 2026-12-03 普通对话轮跑满硬上限被停掉 → 走 warning 的可重试报错
// 诊断包「docx 简述周五北京天气-超时无模型名」（Win 测试机 1.2.1）：模型读了 docx
// 技能、读了教程、找到天气技能目录，然后一次模型请求发出后上游不回、两段都没有
// 超时保护，白挂 58 分钟被 1 小时硬上限掐掉，一个字都没产出。
// 用户原话三连：「报错不是应该走 warning 组件么」「报错信息过长是啥玩野」「人家用户
// 以为内容超长实际上一个也没输出」。
// ---------------------------------------------------------------------------
describe('对话轮跑满硬上限被停掉 → 走 warning 的可重试报错', () => {
  // 主进程落库时已把 {{minutes}} 替换成实际时长（取自 agentTimeoutSeconds，默认 3600s）。
  const timeoutCopy = '这一轮没有跑完，也没有产出任何结果：任务运行超过 60 分钟仍未结束，已自动停止，通常是其中某一步卡住一直没返回。可以继续对话，让它从中断处接着做；或点「重试」重新执行。';
  /** 诊断包里的真实形状：用户提问 → 模型思考 → 读技能/读教程/查目录（4 次工具调用全部成功）。 */
  const transcript = (): CoworkMessage[] => [
    message({
      id: 'a5370d80', type: 'user', timestamp: 1796210691845,
      content: '帮我生成一个 docx 文件，简述周五北京天气',
    }),
    message({
      id: 'c73941f9', type: 'assistant', timestamp: 1796211201249,
      content: '用户要求生成一个 docx 文件，简述周五北京天气。让我先读取 docx 技能，同时查询天气。',
      metadata: { isThinking: true, isStreaming: false, isFinal: true },
    }),
    message({
      id: 'call_cc2844ef', type: 'tool_use', timestamp: 1796211201314,
      content: 'Using tool: read',
      metadata: { toolName: 'read', toolInput: { path: 'C:\Users\TWT\AppData\Roaming\NextWorkTest\SKILLs\docx\SKILL.md' }, toolUseId: 'call_cc2844ef' },
    }),
    message({
      id: 'call_c63a7aca', type: 'tool_use', timestamp: 1796212738128,
      content: 'Using tool: exec',
      metadata: { toolName: 'exec', toolInput: { command: 'Get-ChildItem' }, toolUseId: 'call_c63a7aca' },
    }),
    message({
      id: 'exec-result', type: 'tool_result', timestamp: 1796212739158,
      content: 'weather C:\Users\TWT\AppData\Roaming\NextWorkTest\SKILLs\weather',
    }),
  ];
  const timeoutNotice = (): CoworkMessage => message({
    id: 'timeout-notice',
    type: 'system',
    // 诊断包里这一条的时间戳：距最后一次工具结果 3471 秒。
    timestamp: 1796214330568,
    content: timeoutCopy,
    metadata: {
      kind: 'interrupted_turn',
      isError: true,
      error: timeoutCopy,
      errorKey: CoworkErrorI18nKey.TurnTimedOut,
    },
  });

  test('修复前（诊断包里的库形态）：确实弹不出 warning —— 这就是用户看到的问题', () => {
    // 旧写法把它落成一条 type: 'assistant' + metadata.isTimeout 的普通回复，
    // 渲染层没有任何分支认 isTimeout → resolveActiveCoworkError 为 null，
    // 它成了正文里一段文字，外面套着「已完成 · 1h 0m」。钉住这个事实。
    const legacy = message({
      id: 'legacy-timeout', type: 'assistant', timestamp: 1796214330568,
      content: '[任务超时] 任务因超过最大允许时长而被自动停止。你可以继续对话以从中断处继续。',
      metadata: { isTimeout: true },
    });
    expect(resolveActiveCoworkError([...transcript(), legacy])).toBeNull();
  });

  test('修复后：输入框上方弹 warning，带重试', () => {
    const active = resolveActiveCoworkError([...transcript(), timeoutNotice()]);
    expect(active).not.toBeNull();
    expect(active?.title).toBe(timeoutCopy);
    // 普通对话轮：重试 = 重发原来那条用户消息，不是重跑定时任务。
    expect(active?.retryPrompt).toContain('帮我生成一个 docx 文件，简述周五北京天气');
    expect(active?.cronJobId).toBeNull();
    // 消息流里那条不再重复渲染成第二张卡（上抬 warning 后两处收敛成一处）。
    expect(active?.suppressedMessageIds).toEqual(['timeout-notice']);
  });

  test('文案先说「没有产出」，不说「超过最大允许时长」', () => {
    // 用户原话「人家用户以为内容超长实际上一个也没输出」：旧文案让人以为输出太长被截断。
    const copy = i18nService.t(CoworkErrorI18nKey.TurnTimedOut);
    expect(copy).not.toBe(CoworkErrorI18nKey.TurnTimedOut);
    expect(copy).toContain('没有产出任何结果');
    expect(copy).not.toContain('最大允许时长');
    expect(copy).not.toContain('[任务超时]');
    // 两条出路都要给：继续对话（可能已做了一部分）与重试。
    expect(copy).toContain('继续对话');
    expect(copy).toContain('重试');
  });

  test('新 key 不在任何一个「不弹 warning」的集合里', () => {
    // 进任何一个集合 warning 都不弹（判据见 hasNamedCause 首行与 resolveActiveCoworkError）。
    // 这条是防回归：以后有人把它归进「系统级」就等于白修。
    const stored = timeoutNotice();
    const classified = classifyErrorKey((stored.metadata?.error as string) ?? '');
    expect(classified === null || classified === CoworkErrorI18nKey.TurnTimedOut).toBe(true);
    // 直接验证结果：带这个 errorKey 的报错就是当前执行报错。
    expect(resolveActiveCoworkError([...transcript(), stored])).not.toBeNull();
  });

  test('用户继续对话后：超时报错属于历史，不再拦在输入框上方', () => {
    const later = [
      ...transcript(),
      timeoutNotice(),
      message({ id: 'u2', type: 'user', timestamp: 1796214400000, content: '继续' }),
    ];
    expect(resolveActiveCoworkError(later)).toBeNull();
  });
});
