import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import { CoworkErrorI18nKey } from '../../../common/coworkErrorClassify';
import {
  CoworkActivityStage,
  type CoworkActivityTimelineEntry,
} from '../../../shared/cowork/constants';
import { i18nService } from '../../services/i18n';
import type { CoworkMessage } from '../../types/cowork';
import AssistantTurnBlock, { ActivityIndicator } from './AssistantTurnBlock';
import type { AssistantTurnItem, ConversationTurn } from './messageDisplayUtils';

// renderToStaticMarkup 没有 redux Provider；单条目活动组直渲染步骤行后，
// ToolCallGroup 的 useSelector 会被真正执行到（旧代码组折叠时行不渲染，
// 侥幸绕过了这一层）。ArtifactPreviewCard 同理用到 useDispatch。测试场景
// 一律按「非流式」读。
vi.mock('react-redux', () => ({ useSelector: () => false, useDispatch: () => vi.fn() }));

// 2026-11-11 用户拍板（二次收敛，只看报错是不是最新的）：余额族报错是**历史**时
//（本用例：不传 suppressedMessageIds = 没被 warning 接管 = 对话已推进）在消息流里
// 照常渲染横幅，postpaid 只换文案不改结构；被 warning 接管（报错是最新一条、
// suppressedMessageIds 覆盖它）时才整条不渲染 —— 见下面那组对拍用例。
test.each([
  CoworkErrorI18nKey.InsufficientBalance,
  CoworkErrorI18nKey.EnterpriseInsufficientBalance,
  CoworkErrorI18nKey.EnterpriseInsufficientCredit,
  CoworkErrorI18nKey.QuotaExhausted,
  CoworkErrorI18nKey.FreeQuotaExhausted,
])('postpaid %s preserves the ordinary error markup and only changes the copy', content => {
  const systemMessage: CoworkMessage = {
    id: 'payment-error',
    type: 'system',
    content,
    timestamp: 1,
    metadata: { isError: true },
  };
  const turn: ConversationTurn = {
    id: 'payment-turn',
    userMessage: null,
    assistantItems: [{ type: 'system', message: systemMessage }],
  };
  const prepaid = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));
  const postpaid = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn, isPostpaid: true }));

  expect(prepaid).toContain(i18nService.t('coworkErrorEnterpriseInsufficientBalance'));
  expect(postpaid).toContain('您的企业使用授信额度不足，请联系商务人员');
  expect(postpaid).not.toContain('充值');
  expect(postpaid).toBe(prepaid
    .replace(i18nService.t('coworkErrorEnterpriseInsufficientBalance'), i18nService.t('coworkErrorEnterpriseInsufficientCredit'))
    .replace(i18nService.t('coworkCreditQuotaBannerDescription'), i18nService.t('coworkEnterpriseCreditBannerDescription')));
});

// 2026-11-11 拍板的对拍面：报错是**最新**一条（被输入框上方的 warning 接管，
// suppressedMessageIds 覆盖它）→ 消息流里整条不渲染，余额文案只出现在 warning 上。
test.each([
  CoworkErrorI18nKey.InsufficientBalance,
  CoworkErrorI18nKey.QuotaExhausted,
  CoworkErrorI18nKey.FreeQuotaExhausted,
])('suppressed %s renders nothing in the conversation flow when taken over by the warning bar', content => {
  const systemMessage: CoworkMessage = {
    id: 'payment-error',
    type: 'system',
    content,
    timestamp: 1,
    metadata: { isError: true },
  };
  const turn: ConversationTurn = {
    id: 'payment-turn',
    userMessage: null,
    assistantItems: [{ type: 'system', message: systemMessage }],
  };
  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    suppressedMessageIds: new Set(['payment-error']),
  }));

  expect(html).not.toContain('充值');
  expect(html).not.toContain(i18nService.t('coworkCreditQuotaBannerTitle'));
  expect(html).not.toContain(i18nService.t('coworkErrorEnterpriseInsufficientBalance'));
});

// 2026-12-09（本机会话 0e435a77）：「已自动停止：连续 12 次工具调用失败…」在对话里与
// 输入框上方 warning **各出现一次**。这条提示是 assistant 类型的消息（与上面 system 类型的
// 报错不同）：它被 warning 接管后，正常渲染路径会把它藏掉，可「本轮最终正文」的挑选
// （deferredFinalAssistantItem）只排除思考 / 旁白 / 已被取代的消息，不知道它已被接管 ——
// 于是把它当成最终正文捞出来、绕过隐藏检查在文件卡片前又渲染了一遍。
// 用户口径：最新的报错由 warning 讲，对话里不再重复。
const HARD_STOP_COPY = '已自动停止：连续 12 次工具调用失败，为避免无限重试已中止本轮。请稍后重试，或换一种问法。';

function buildHardStopTurn(): ConversationTurn {
  const stopMessage: CoworkMessage = {
    id: 'hard-stop',
    type: 'assistant',
    content: HARD_STOP_COPY,
    timestamp: 4,
    // 与 openclawRuntimeAdapter.stopTurnWithSystemNotice 落库形态逐字段一致。
    metadata: { error: HARD_STOP_COPY, errorKey: CoworkErrorI18nKey.TurnStoppedBySystem, stoppedByUser: true },
  };
  return {
    id: 'hard-stop-turn',
    userMessage: {
      id: 'u1',
      type: 'user',
      content: '调研一下今年春节旅游聚集地',
      timestamp: 1,
      metadata: {},
    },
    assistantItems: [
      {
        type: 'assistant' as const,
        message: {
          id: 'think-1',
          type: 'assistant',
          content: '正在整理数据',
          timestamp: 2,
          metadata: { isThinking: true, isFinal: true },
        },
      },
      {
        // 工具调用必须包成 tool_group（见 AssistantTurnItem 的定义）。
        type: 'tool_group' as const,
        group: {
          type: 'tool_group' as const,
          toolUse: {
            id: 'exec-1-use',
            type: 'tool_use' as const,
            content: '',
            timestamp: 3,
            metadata: { toolName: 'exec', toolUseId: 'call-1' },
          },
          toolResult: {
            id: 'exec-1-result',
            type: 'tool_result' as const,
            content: 'ok',
            timestamp: 3,
            metadata: { toolUseId: 'call-1' },
          },
        },
      },
      { type: 'assistant' as const, message: stopMessage },
    ],
  };
}

test('a system hard-stop notice taken over by the warning bar renders nothing in the conversation flow', () => {
  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn: buildHardStopTurn(),
    suppressedMessageIds: new Set(['hard-stop']),
  }));

  // 对话里一个字都不该出现 —— 这句话只由输入框上方的 warning 讲。
  expect(html).not.toContain('已自动停止');
  expect(html).not.toContain('工具调用失败');
});

test('a system hard-stop notice that is history (not taken over) still renders once in the conversation flow', () => {
  // 不传 suppressedMessageIds = 没被 warning 接管（用户又发了新消息，它已是历史报错）。
  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn: buildHardStopTurn(),
  }));

  const occurrences = html.split(HARD_STOP_COPY).length - 1;
  expect(occurrences).toBe(1);
});

// 上面那条排除条件的边界：只排除**报错消息**，普通的最终回复照旧被挑成最终正文
// （在文件卡片前渲染一次）。这条钉住「没有误伤正常回复」。
test('an ordinary final reply is still picked as the final answer and rendered exactly once', () => {
  const finalReply = '今年春节国内出游 5.96 亿人次，下面用图表展示。';
  const turn: ConversationTurn = {
    id: 'ordinary-turn',
    userMessage: { id: 'u1', type: 'user', content: '调研一下今年春节旅游聚集地', timestamp: 1, metadata: {} },
    assistantItems: [
      {
        type: 'tool_group',
        group: {
          type: 'tool_group',
          toolUse: { id: 'use-1', type: 'tool_use', content: '', timestamp: 2, metadata: { toolName: 'exec', toolUseId: 'call-1' } },
          toolResult: { id: 'res-1', type: 'tool_result', content: 'ok', timestamp: 2, metadata: { toolUseId: 'call-1' } },
        },
      },
      {
        type: 'assistant',
        message: { id: 'final-reply', type: 'assistant', content: finalReply, timestamp: 3, metadata: { isFinal: true } },
      },
    ],
  };
  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  // 正文渲染了，且只渲染一次（没有因为摘出重排而丢掉，也没有重复）。
  expect(html.split(finalReply).length - 1).toBe(1);
});

// 2026-11-20 三次拍板收口（用户原话「根据这块的文案给我找这个组件调用不要新造」）：
// 定时任务落库的余额报错（主进程 cron 失败出口带 metadata.cronJobId）在历史轮
// **直接用既有的 CreditQuotaExhaustedBanner**——与普通对话完全一致，不做特殊
// 分支。当天首版闸（cron 落库不渲染）、二版灰字行均已撤掉；最新轮由输入框上方
// 的 warning 接管（标题同为原文）。此用例钉住「cron 与普通对话一视同仁」，
// 防止特殊分支再被加回来。
test.each([
  CoworkErrorI18nKey.QuotaExhausted,
  CoworkErrorI18nKey.FreeQuotaExhausted,
  CoworkErrorI18nKey.InsufficientBalance,
])('cron-origin %s renders the existing balance banner, same as ordinary conversations', errorKey => {
  const systemMessage: CoworkMessage = {
    id: 'cron-payment-error',
    type: 'system',
    content: errorKey,
    timestamp: 1,
    metadata: {
      isError: true,
      errorKey,
      error: '当前余额不足，请企业管理员充值后继续使用',
      cronJobId: 'job-1120',
    },
  };
  const turn: ConversationTurn = {
    id: 'cron-payment-turn',
    userMessage: null,
    assistantItems: [{ type: 'system', message: systemMessage }],
  };
  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  // 横幅卡的标题 + 副标题都在（组件原样，无 cron 特殊形态）。
  expect(html).toContain(i18nService.t('coworkCreditQuotaBannerTitle'));
  expect(html).toContain(i18nService.t('coworkCreditQuotaBannerDescription'));
});

// [2026-11-26 方案 A]「已被成功回复超越」的余额族历史错误卡降级：不再渲染
// CreditQuotaExhaustedBanner（大横幅 + 「如需继续使用，请联系企业管理员充值。」
// 副标题的语义是「现在的余额状态」），落回普通灰色历史错误卡 —— 错误文案原样
// 保留（留痕，不违反 1117「重试后报错卡永久消失是 bug」定案）。
// 现场根因：报错账号余额 ¥0.02 撞预扣 403 落卡，换登录到 ¥95,643 的账号后同会话
// 重试当场成功，但旧错误卡随会话重载复活、与成功回复并排，被读成「重试还是
// 失败」。集合由 CoworkSessionDetail 按 hasSuccessfulReplyAfter 预计算传入。
test.each([
  CoworkErrorI18nKey.InsufficientBalance,
  CoworkErrorI18nKey.QuotaExhausted,
  CoworkErrorI18nKey.FreeQuotaExhausted,
])('superseded %s renders the plain historical error card, not the balance banner', errorKey => {
  const systemMessage: CoworkMessage = {
    id: 'superseded-balance-error',
    type: 'system',
    content: errorKey,
    timestamp: 1,
    metadata: {
      isError: true,
      errorKey,
      error: '当前余额不足，请企业管理员充值后继续使用',
    },
  };
  const turn: ConversationTurn = {
    id: 'superseded-balance-turn',
    userMessage: null,
    assistantItems: [{ type: 'system', message: systemMessage }],
  };
  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    supersededBalanceErrorIds: new Set(['superseded-balance-error']),
  }));

  // 横幅副标题（banner 组件独有）不再渲染。
  expect(html).not.toContain(i18nService.t('coworkCreditQuotaBannerDescription'));
  // 落回普通灰色历史错误卡：错误文案原文保留（留痕可翻），错误图标是系统卡那颗。
  expect(html).toContain('当前余额不足');
  expect(html).toContain('icon-ico_error');
});

// 对照组：同样形态的错误卡，**不在**降级集合里（之后没有成功回复 = 尾部最新
// 失败，真没钱）→ 横幅照常渲染，充值指引不丢。
test('balance banner stays when the error is NOT superseded by a later successful reply', () => {
  const systemMessage: CoworkMessage = {
    id: 'latest-balance-error',
    type: 'system',
    content: CoworkErrorI18nKey.InsufficientBalance,
    timestamp: 1,
    metadata: {
      isError: true,
      errorKey: CoworkErrorI18nKey.InsufficientBalance,
      error: '当前余额不足，请企业管理员充值后继续使用',
    },
  };
  const turn: ConversationTurn = {
    id: 'latest-balance-turn',
    userMessage: null,
    assistantItems: [{ type: 'system', message: systemMessage }],
  };
  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    supersededBalanceErrorIds: new Set(['some-other-error']),
  }));

  expect(html).toContain(i18nService.t('coworkCreditQuotaBannerTitle'));
  expect(html).toContain(i18nService.t('coworkCreditQuotaBannerDescription'));
});

// 2026-10-26：流式轮次里的思考块也默认收起（原先恒展开，用户反馈「对话过程中
// 思考内容直接输出出来了」），箭头常驻可见 —— 所以这里断言正文不外露、箭头在。
test.each(['', '正在分析问题'])('keeps a single collapsed deep thinking header when streaming content exists (%j)', (content) => {
  const turn: ConversationTurn = {
    id: 'turn-thinking',
    userMessage: null,
    assistantItems: [{
      type: 'assistant',
      message: {
        id: 'thinking-1',
        type: 'assistant',
        content,
        timestamp: 1,
        metadata: { isThinking: true, isStreaming: true },
      },
    }],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    isStreamingTurn: true,
  }));

  expect(html).not.toContain(i18nService.t('reasoning'));
  expect(html.split(i18nService.t('coworkActivityThoughtProcess'))).toHaveLength(content ? 2 : 1);
  if (content) {
    expect(html).toContain('icon-NW_icon_duihua_shendusikao');
    expect(html).toContain('h-3 w-3 flex-shrink-0 transition-transform duration-200');
    expect(html).not.toContain('group-hover/thinking');
    expect(html).not.toContain(content);
  }
});

test('renders translation once for the turn now that thinking rows no longer carry it', () => {
  const turn: ConversationTurn = {
    id: 'turn-thinking-completed',
    userMessage: null,
    assistantItems: [{
      type: 'assistant',
      message: {
        id: 'thinking-completed',
        type: 'assistant',
        content: 'Let me analyze this question.',
        timestamp: 1,
        metadata: { isThinking: true, isStreaming: false },
      },
    }],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  expect(html).toContain(`${i18nService.t('coworkActivityThoughtProcess')}</span><svg`);
  // 思考块不再各自带一颗「译成中文」（一轮一颗）：没有头像行时它落在内容顶部的右端。
  expect(html).toContain('class="flex items-center justify-end"');
  expect(html).not.toContain('ml-auto flex shrink-0 items-center');
  expect(html.split(i18nService.t('thinkingTranslate'))).toHaveLength(2);
});

test('keeps every thinking segment in place instead of merging them into one top block', () => {
  const thinkingItem = (id: string, content: string, timestamp: number) => ({
    type: 'assistant' as const,
    message: {
      id,
      type: 'assistant' as const,
      content,
      timestamp,
      metadata: { isThinking: true, isStreaming: true },
    },
  });
  const toolItem = (id: string) => ({
    type: 'tool_group' as const,
    group: {
      type: 'tool_group' as const,
      toolUse: {
        id: `${id}-use`,
        type: 'tool_use' as const,
        content: '',
        timestamp: 2,
        metadata: { toolName: 'run_command', toolUseId: id },
      },
      toolResult: {
        id: `${id}-result`,
        type: 'tool_result' as const,
        content: 'ok',
        timestamp: 3,
        metadata: { toolUseId: id },
      },
    },
  });

  const turn: ConversationTurn = {
    id: 'turn-thinking-segments',
    userMessage: null,
    assistantItems: [
      thinkingItem('thinking-a', 'First thought.', 1),
      toolItem('run-1'),
      thinkingItem('thinking-b', 'Second thought.', 4),
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    isStreamingTurn: true,
  }));

  // 两段思考 = 两行「深度思考」，中间夹着那一步工具调用，不再并成顶部一整块。
  // 思考正文 2026-10-26 起默认收起，所以这里按下标比较的是**两行标题 + 那步工具调用**
  // 的先后，顺序判据不变。
  expect(html.split(i18nService.t('coworkActivityThoughtProcess'))).toHaveLength(3);
  const firstRow = html.indexOf(i18nService.t('coworkActivityThoughtProcess'));
  const toolRow = html.indexOf('run_command');
  const secondRow = html.lastIndexOf(i18nService.t('coworkActivityThoughtProcess'));
  expect(firstRow).toBeGreaterThan(-1);
  expect(toolRow).toBeGreaterThan(firstRow);
  expect(secondRow).toBeGreaterThan(toolRow);
});

test('single-step activity group renders the step row directly without a header', () => {
  // 2026-11-26 测试机报障「思考过程显示顺序不对」：单步骤组也套组头，折叠态组头
  // 文案抄唯一一条的行文案，点开组头变脸成「调用了 1 个工具」、下面再摆一行同
  // 文案——同一句上下两层。单条目时组头没有聚合价值，直接渲染步骤行本身。
  const singleToolItem = () => ({
    type: 'tool_group' as const,
    group: {
      type: 'tool_group' as const,
      toolUse: {
        id: 'describe-1-use',
        type: 'tool_use' as const,
        content: '',
        timestamp: 2,
        metadata: { toolName: 'tool_describe', toolUseId: 'call_describe_1', toolInput: { id: 'nextclaw_video_generate' } },
      },
      toolResult: {
        id: 'describe-1-result',
        type: 'tool_result' as const,
        content: 'ok',
        timestamp: 3,
        metadata: { toolUseId: 'call_describe_1' },
      },
    },
  });

  const turn: ConversationTurn = {
    id: 'turn-single-step-group',
    userMessage: null,
    assistantItems: [
      singleToolItem(),
      {
        type: 'assistant' as const,
        message: {
          id: 'final-after-describe',
          type: 'assistant' as const,
          content: '视频已生成完成。',
          timestamp: 4,
        },
      },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  // 步骤行直接在场，文案是语义化的「已完成 加载工具参数」。
  expect(html).toContain('已完成 加载工具参数');
  // 不再出「调用了 1 个工具」组头，也不再裸吐内部工具名。
  expect(html).not.toContain('调用了 1 个工具');
  expect(html).not.toContain('tool_describe');
});

test('multi-step activity group still folds behind the group header', () => {
  // read 和 write 属不同活动阶段（analysis / creation），会被拆成两个单条目组；
  // 要验证「多步组仍有组头」，用同阶段的两条 read（renderToStaticMarkup 不跑
  // effect，组保持折叠态，页面只见组头语义文案、不见组内步骤行）。
  const toolItem = (id: string, toolName: string) => ({
    type: 'tool_group' as const,
    group: {
      type: 'tool_group' as const,
      toolUse: {
        id: `${id}-use`,
        type: 'tool_use' as const,
        content: '',
        timestamp: 2,
        metadata: { toolName, toolUseId: id },
      },
      toolResult: {
        id: `${id}-result`,
        type: 'tool_result' as const,
        content: 'ok',
        timestamp: 3,
        metadata: { toolUseId: id },
      },
    },
  });

  const turn: ConversationTurn = {
    id: 'turn-multi-step-group',
    userMessage: null,
    assistantItems: [
      toolItem('read-1', 'read'),
      toolItem('read-2', 'read'),
      {
        type: 'assistant' as const,
        message: {
          id: 'final-after-steps',
          type: 'assistant' as const,
          content: '完成。',
          timestamp: 4,
        },
      },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  // 组头在场（折叠态语义文案「查看 …」）；组内步骤行未渲染（折叠），
  // 与单条目组的直渲染形成对照。
  expect(html).toContain('查看 相关内容');
});

test('system message file links resolve against the session working directory', () => {
  const systemMessage: CoworkMessage = {
    id: 'system-1',
    type: 'system',
    content: '[report.pdf](report.pdf)',
    timestamp: 1,
  };
  const turn: ConversationTurn = {
    id: 'turn-1',
    userMessage: null,
    assistantItems: [{ type: 'system', message: systemMessage }],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    resolveLocalFilePath: (href: string) => `C:/workspace/${href}`,
  }));

  expect(html).toContain('href="file:///C:/workspace/report.pdf"');
  expect(html).toContain('title="C:/workspace/report.pdf"');
});

test('system error message shows upstream 429 copy instead of balance copy', () => {
  const systemMessage: CoworkMessage = {
    id: 'system-429',
    type: 'system',
    content: 'coworkErrorInsufficientBalance',
    timestamp: 1,
    metadata: {
      error: '当前余额不足，请企业管理员充值后继续使用',
      errorDetail: {
        httpCode: '429',
        providerErrorType: 'rate_limit_error',
        rawErrorPreview: '429 Too Many Requests',
      },
    },
  };
  const turn: ConversationTurn = {
    id: 'turn-429',
    userMessage: null,
    assistantItems: [{ type: 'system', message: systemMessage }],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  expect(html).toContain('访问流量太密集啦，短暂等待后重试，或者切换其他模型');
  expect(html).not.toContain('当前余额不足，请企业管理员充值后继续使用');
});

test('shows a descriptive request status instead of typing dots before activity arrives', () => {
  const turn: ConversationTurn = {
    id: 'turn-pending',
    userMessage: null,
    assistantItems: [],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    showTypingIndicator: true,
  }));

  expect(html).toContain(i18nService.t('coworkActivityPreparingRequest'));
  expect(html).toContain('data-pending-activity-status');
  expect(html).not.toContain('animate-bounce');
});

test('shows the model response status instead of typing dots for a pending btw request', () => {
  const html = renderToStaticMarkup(React.createElement(ActivityIndicator, {
    fingerprint: 'btw-pending',
    hasContent: false,
  }));

  expect(html).toContain(i18nService.t('coworkActivityWaitingForModel'));
  expect(html).toContain('data-pending-activity-status');
  expect(html).not.toContain('animate-bounce');
});

test.each(['最终答案。', '- 第一条结果\n- 最后一条结果。'])(
  'combines the 10px turn gap with 6px metadata spacing (%j)',
  (content) => {
    const turn: ConversationTurn = {
      id: 'turn-completed',
      userMessage: null,
      assistantItems: [{
        type: 'assistant',
        message: { id: 'answer-completed', type: 'assistant', content, timestamp: 1 },
      }],
    };
    const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));
    const metaClasses = Array.from(
      html.matchAll(/class="([^"]* cowork-assistant-message-meta)"/g),
      (match) => match[1].split(' '),
    );

    expect(html).toContain('class="flex flex-col gap-[10px] [&amp;&gt;.cowork-assistant-message-meta]:mt-1.5"');
    expect(metaClasses).toHaveLength(1);
    expect(metaClasses[0]).not.toContain('mt-4');
  },
);

// 2026-11-06：定时任务「静默完成」（模型回 NO_REPLY，run 正常结束）是一条**成功**告知，
// 用户报障它顶着警示形状的提示图标（icon-NC_icon_tishiL）「执行正常为啥展示 warning 的
// 状态」。这条只带 errorKey 的 system 消息必须落绿勾（icon-NC_icon_tianjiawancheng +
// #06BC64，同 Toast 那颗用户钦定绿）；其余非错误 system 消息保持提示图标不动。
test('silent cron completion renders as a success notice instead of a warning-shaped hint', () => {
  const silentMessage: CoworkMessage = {
    id: 'silent-completion',
    type: 'system',
    content: i18nService.t('coworkErrorCronSilentCompletion'),
    timestamp: 1,
    metadata: { errorKey: CoworkErrorI18nKey.CronSilentCompletion },
  };
  const turn: ConversationTurn = {
    id: 'turn-silent-completion',
    userMessage: null,
    assistantItems: [{ type: 'system', message: silentMessage }],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  expect(html).toContain('icon-NC_icon_tianjiawancheng');
  expect(html).toContain('text-[#06BC64]');
  expect(html).not.toContain('icon-NC_icon_tishiL');
  expect(html).toContain(i18nService.t('coworkErrorCronSilentCompletion'));
});

test('ordinary non-error system notices keep the hint icon', () => {
  const turn: ConversationTurn = {
    id: 'turn-plain-notice',
    userMessage: null,
    assistantItems: [{
      type: 'system',
      message: { id: 'plain-notice', type: 'system', content: '会话已重命名。', timestamp: 1 },
    }],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  expect(html).toContain('icon-NC_icon_tishiL');
  expect(html).not.toContain('icon-NC_icon_tianjiawancheng');
});

// 2026-11-06（状态样式审计）：错误卡的红图标/红字此前跟着 isError（=「content 碰巧
// 为空」）走，而主进程多数错误出口（cron 失败、限流/超时预算用尽、投递未送达、丢终态）
// 落库带友好文案 → 真实失败渲染成灰提示卡，与中性通知无差别。判据改与错误条同源：
// isCoworkErrorBearingMessage（metadata.isError 或 metadata.error）。
// 2026-11-11 二次收敛后语义不变：**历史**报错（未被 warning 接管）在对话流里照
// 错误样式渲染；被接管（suppressedMessageIds 覆盖）才整条不渲染（见下面的对拍）。
test('error-bearing system messages render the error style even when they carry content', () => {
  const copy = i18nService.t('coworkErrorModelRequestFailed');
  const mk = (id: string, content: string): CoworkMessage => ({
    id,
    type: 'system',
    content,
    timestamp: 1,
    metadata: { error: copy, errorKey: 'coworkErrorModelRequestFailed', cronJobId: 'job-1' },
  });
  const render = (msg: CoworkMessage) => renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn: { id: `turn-${msg.id}`, userMessage: null, assistantItems: [{ type: 'system', message: msg }] },
  }));

  for (const msg of [mk('err-with-copy', copy), mk('err-empty', '')]) {
    const html = render(msg);
    expect(html).toContain('icon-ico_error');
    // 2026-11-12 用户拍板「这块从红色，改成默认的灰色」：图标与文字统一
    // text-secondary（浅色 #6B7280），不再走红。
    expect(html).toContain('text-secondary');
    expect(html).not.toContain('text-red-500');
    expect(html).not.toContain('icon-NC_icon_tishiL');
    expect(html).not.toContain('icon-NC_icon_tianjiawancheng');
  }
});

// 2026-11-24 文字点名技能仲裁（用户拍板「提示信息在产出文件下方 + B 版通俗文案」）：
// 路由赢过点名时，最终 assistant 消息带 metadata.skillRouteNotice，在产物卡片
// 容器（space-y-2 pt-1）内部最末渲染一行小灰字（text-xs text-muted）；无 notice
// 的轮次不渲染。提示行不依赖复制按钮开关（showCopyButtons）。
test('skill route notice renders as a small muted line under the artifacts', () => {
  const notice = {
    namedSkillId: 'pptx',
    routedSkillId: 'article-writer',
    namedDisplayName: 'pptx',
    routedDisplayName: 'article-writer',
  };
  const finalAssistant: CoworkMessage = {
    id: 'assistant-final',
    type: 'assistant',
    content: '已生成 Markdown 模板。',
    timestamp: 1,
    metadata: { isFinal: true, skillRouteNotice: notice },
  };
  const mkTurn = (metadata: Record<string, unknown>): ConversationTurn => ({
    id: `turn-${JSON.stringify(metadata).slice(0, 24)}`,
    userMessage: null,
    assistantItems: [{
      type: 'assistant',
      // 无 notice 的对照轮必须整体重建 metadata（不能 spread finalAssistant.metadata，
      // 否则 skillRouteNotice 跟着带过去，对照组假阳性）。
      message: {
        ...finalAssistant,
        metadata: {
          isFinal: true,
          ...metadata,
        } as never,
      },
    }],
  });

  const expectedHint = i18nService.t('skillRouteNoticeHint')
    .replace('{routed}', 'article-writer')
    .replace('{named}', 'pptx');

  // 不传 showCopyButtons：提示行必须照常出现（不跟复制按钮走）。
  const withNotice = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn: mkTurn({ skillRouteNotice: notice }),
  }));
  expect(withNotice).toContain(expectedHint);
  expect(withNotice).toContain('text-xs');
  expect(withNotice).toContain('text-muted');

  const withoutNotice = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn: mkTurn({}),
  }));
  expect(withoutNotice).not.toContain(expectedHint);
});

// 2026-11-26 翻案（用户看图拍板「生成的文件放到文本的下面」）：11-24 那版是
// 「文件卡片在上、正文在下」，现在对调为 正文 → 文件卡片 → meta 行。摘出判据不动，
// 只换渲染位置。对照：不传 artifacts 时没有卡片，顺序断言退化成只验正文在 meta 前。
test.each([
  ['有产物卡片', [
    {
      id: 'artifact-1',
      messageId: 'assistant-final',
      sessionId: 'session-1',
      type: 'document',
      title: '企业AI工作台_产品介绍.pptx',
      content: '',
      filePath: 'D:\\out\\企业AI工作台_产品介绍.pptx',
      createdAt: 1,
    },
  ] as never],
  ['无产物卡片', undefined],
])('final answer body renders above the artifact cards (%s)', (_label, artifacts) => {
  const finalAssistant: CoworkMessage = {
    id: 'assistant-final',
    type: 'assistant',
    content: '老大，已经帮你生成好了：企业AI工作台产品介绍，共 8 页，16:9。',
    timestamp: 1,
    metadata: { isFinal: true },
  };
  const turn: ConversationTurn = {
    id: 'turn-body-above-cards',
    userMessage: null,
    assistantItems: [{ type: 'assistant', message: finalAssistant }],
  };
  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn, artifacts, showCopyButtons: true }));

  const bodyAt = html.indexOf('老大，已经帮你生成好了');
  expect(bodyAt).toBeGreaterThanOrEqual(0);
  // meta 行的 class 以 cowork-assistant-message-meta 结尾（父容器那个选择器串后面
  // 跟的是引号，不是同款）。
  const metaAt = html.indexOf('cowork-assistant-message-meta"');
  const cardsAt = html.indexOf('artifact-preview-card-row');
  if (artifacts) {
    expect(cardsAt).toBeGreaterThan(bodyAt);
    expect(metaAt).toBeGreaterThan(cardsAt);
    // 正文只渲染一次（摘出后原位不得再留一份）。
    expect(html.split('老大，已经帮你生成好了').length - 1).toBe(1);
  } else {
    expect(cardsAt).toBe(-1);
    expect(metaAt).toBeGreaterThan(bodyAt);
  }
});

// 2026-11-11 拍板的对拍：同样的两形态，报错是**最新**一条（被输入框上方的 warning
// 接管、suppressedMessageIds 覆盖它）→ 对话流里一个字符都不落。
test('suppressed error messages render nothing in the flow when taken over by the warning bar', () => {
  const copy = i18nService.t('coworkErrorModelRequestFailed');
  const mk = (id: string, content: string): CoworkMessage => ({
    id,
    type: 'system',
    content,
    timestamp: 1,
    metadata: { error: copy, errorKey: CoworkErrorI18nKey.ModelRequestFailed, cronJobId: 'job-1' },
  });
  const render = (msg: CoworkMessage) => renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn: { id: `turn-${msg.id}`, userMessage: null, assistantItems: [{ type: 'system', message: msg }] },
    suppressedMessageIds: new Set([msg.id]),
  }));

  for (const msg of [mk('err-sup-with-copy', copy), mk('err-sup-empty', '')]) {
    const html = render(msg);
    expect(html).not.toContain('icon-ico_error');
    expect(html).not.toContain('icon-NC_icon_tishiL');
    expect(html).not.toContain(copy);
  }
});

// 限流重试预算用尽那条（CONVERSATION_ONLY_ERROR_KEYS）：被挡在错误条之外，但在
// 对话流里照错误样式渲染 —— 留在对话流≠不是失败。
test('rate-limit exhausted notice renders the error style in the conversation flow', () => {
  const copy = i18nService.t('coworkErrorCronRateLimitExhausted');
  const notice: CoworkMessage = {
    id: 'rate-limit-notice',
    type: 'system',
    content: copy,
    timestamp: 1,
    metadata: { error: copy, errorKey: 'coworkErrorCronRateLimitExhausted', cronJobId: 'job-1' },
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn: { id: 'turn-rate-limit', userMessage: null, assistantItems: [{ type: 'system', message: notice }] },
  }));

  expect(html).toContain('icon-ico_error');
  expect(html).toContain('text-secondary');
  expect(html).not.toContain('text-red-500');
  expect(html).not.toContain('icon-NC_icon_tishiL');
});

// 2026-11-12 用户拍板翻案（原话「我要求这块的报错走 warning」）：「操作者停用
// 任务」那一轮不再退灰 —— 主进程落的暂停通知改带 metadata.error（走输入框上方的
// warning 组件），对话流里的卡片与其它失败判词一样按错误样式渲染。
// 对照上面那条限流用例：conversation-only 的失败判词与暂停现在同一种样式
//（颜色同档 text-secondary，只靠图标形状区分）。
test('paused-run notices render the error style, same as other failure verdicts', () => {
  const copy = i18nService.t('coworkErrorCronRunDisabledByOperator');
  const pausedNotice: CoworkMessage = {
    id: 'paused-notice',
    type: 'system',
    content: copy,
    timestamp: 1,
    metadata: { error: copy, errorKey: CoworkErrorI18nKey.CronRunDisabledByOperator, cronJobId: 'job-1' },
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn: { id: 'turn-paused-notice', userMessage: null, assistantItems: [{ type: 'system', message: pausedNotice }] },
  }));

  expect(html).toContain('icon-ico_error');
  expect(html).toContain('text-secondary');
  expect(html).not.toContain('text-red-500');
  expect(html).not.toContain('icon-NC_icon_tishiL');
  expect(html).toContain(copy);
});

// 2026-11-10（诊断包 定时 娱乐新闻 e3f78708：运行中把任务开关关掉）：暂停收尾的
// 轮次，turn 头的完成态文案不再写「已完成 · Xs」，改写「已暂停 · Xs」—— 同一屏
// 里 turn 头说「已完成」、卡片说「任务已暂停」、详情页说「已暂停」，三头打架
//（用户报障原话「提示信息不正确，且与定时任务详情里的提示信息不统一」）。
// 时长照旧保留：那是如实测量（含引擎空转），有信息量。判据只看 errorKey。
test('a turn settled by the operator pausing the job reports 已暂停, not 已完成, in its header', () => {
  const copy = i18nService.t('coworkErrorCronRunDisabledByOperator');
  const pauseNotice: CoworkMessage = {
    id: 'paused-neutral',
    type: 'system',
    content: copy,
    timestamp: 663_003,
    metadata: {
      error: copy,
      errorKey: CoworkErrorI18nKey.CronRunDisabledByOperator,
      cronJobId: 'job-1',
    },
  };
  const turn: ConversationTurn = {
    id: 'turn-paused-header',
    userMessage: { id: 'user-1', type: 'user', content: '收集今日的娱乐新闻', timestamp: 600_000 },
    assistantItems: [
      {
        type: 'assistant',
        message: {
          id: 'think-1',
          type: 'assistant',
          content: '我需要搜索素材……',
          timestamp: 662_000,
          metadata: { isThinking: true },
        },
      },
      { type: 'system', message: pauseNotice },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    headerAgent: { id: 'main', name: '', icon: '', enabled: true },
  }));

  expect(html).toContain(i18nService.t('coworkTurnPausedFor').replace('{duration}', '1m 3s'));
  expect(html).not.toContain(i18nService.t('coworkTurnCompletedFor').replace('{duration}', '1m 3s'));
});
// 过程区的折叠开关 canToggleProcess = Boolean(headerAgent) && !isStreamingTurn
// && hasProcessContent —— headerAgent 是必要条件。RunSessionModal 此前渲染
// AssistantTurnBlock 时漏传它（全库其余传参点都传了），弹窗里任何轮次都既没有
// 「已完成 · Xs」头部行、也没有展开过程区的入口。这里锁的是判据机制本身：
// 传了 → 开关在；不传 → 开关不在（漏传时的症状）。
test('process toggle requires headerAgent — the entry vanishes without it', () => {
  const turn: ConversationTurn = {
    id: 'turn-toggle-regression',
    userMessage: { id: 'user-1', type: 'user', content: '跑一轮', timestamp: 1000 },
    assistantItems: [{
      type: 'assistant',
      message: {
        id: 'think-1',
        type: 'assistant',
        content: '内部思考内容',
        timestamp: 2000,
        metadata: { isThinking: true },
      },
    }],
  };
  const toggleLabel = `aria-label="${i18nService.t('coworkTurnToggleProcess')}"`;

  const withHeader = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    headerAgent: { id: 'main', name: '', icon: '', enabled: true },
  }));
  expect(withHeader).toContain(toggleLabel);

  const withoutHeader = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));
  expect(withoutHeader).not.toContain(toggleLabel);
});

// 2026-11-07（诊断包 定时 小妙招分享 0c3b20f5 / 分享一首古诗 2e712cff / 英语口语，
// 用户操作：任务正在跑时退出并重启 NextWork）：本轮落的是 CronRunNoResult
// 「这一轮没有跑完，也没有任何结果」。这条 key 当时在 CONVERSATION_ONLY_ERROR_KEYS
// 里，不进错误条 → suppressFailureActivity（= Boolean(activeError)）为假；这一轮
// 又没吐正文 → hasAssistantOutput 为假。两条收掉失败行的来路都不成立，界面上就是
// 「系统消息说没跑完」+ 紧跟一行红叉「任务执行失败」，用户读成「报错里多了一句
// 失败」（诉求一）。turnHasCronFailureNotice 作为第三条来路把它收掉。
//
// 2026-11-11 更新：CronRunNoResult 已移出 CONVERSATION_ONLY_ERROR_KEYS（用户拍板
// 「只看报错是不是最新的」）—— 它最新的那条上抬 warning，失败行由
// suppressFailureActivity 收掉；下面的用例换用仍在集合内的
// CronDeliveryTargetUnavailable 钉住 turnHasCronFailureNotice 这条来路。
const cronDroppedEntries: CoworkActivityTimelineEntry[] = [{
  sessionId: 'session-1',
  runId: 'run-1',
  stage: CoworkActivityStage.Failed,
  timestamp: 1500,
}];

const renderWithEntry = (
  messages: CoworkMessage[],
  entries: CoworkActivityTimelineEntry[] = cronDroppedEntries,
) => renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
  turn: {
    id: 'turn-cron-dropped',
    userMessage: { id: 'user-1', type: 'user', content: '跑一轮', timestamp: 1000 },
    assistantItems: messages.map(message => ({ type: 'system' as const, message })),
  },
  activityTimeline: entries,
}));

test('a conversation-only cron failure notice suppresses the 任务执行失败 row', () => {
  const copy = i18nService.t('coworkErrorCronDeliveryTargetUnavailable');
  const html = renderWithEntry([{
    id: 'cron-delivery-unavailable',
    type: 'system',
    content: copy,
    timestamp: 2000,
    metadata: { error: copy, errorKey: CoworkErrorI18nKey.CronDeliveryTargetUnavailable, cronJobId: 'job-1' },
  }]);

  // 告知本身照常显示（用户要看到「没送达」这句），只是底部那行重复的失败不再占位。
  expect(html).toContain(copy);
  expect(html).not.toContain('任务执行失败');
});

// 【2026-12-07 用户拍板】「同一轮不要显示多个报错内容」—— 底部那行「任务执行失败」
// 与本轮已显示的报错卡互斥（turnHasVisibleFailure）。此前普通失败的这行只靠
// 「warning 已接管」来收；一旦 warning 没弹（原因各异），红卡与失败行就并排两条。
// 现在不管 warning 弹没弹：对话流里已有报错卡，就不再多这一行。
test('a plain error in the stream suppresses the 任务执行失败 row (one failure, one place)', () => {
  const copy = i18nService.t('coworkErrorModelRequestFailed');
  const html = renderWithEntry([{
    id: 'plain-error',
    type: 'system',
    content: copy,
    timestamp: 2000,
    metadata: { error: copy, errorKey: CoworkErrorI18nKey.ModelRequestFailed, cronJobId: 'job-1' },
  }]);

  // 报错卡本身照常显示，底部不再重复一行「任务执行失败」。
  expect(html).toContain(copy);
  expect(html).not.toContain('任务执行失败');
});

test('a stale conversation-only notice no longer suppresses the 任务执行失败 row', () => {
  // 被背靠背的后续错误取代（staleConversationOnlyErrorIds）：那条告知本身不再渲染，
  // 由后面的新报错负责讲清现状 —— 新报错在对话流里显示，失败行同样不再重复。
  const oldCopy = i18nService.t('coworkErrorCronDeliveryTargetUnavailable');
  const newCopy = i18nService.t('coworkErrorCronModelPreflightSkipped');
  const html = renderWithEntry([
    {
      id: 'cron-delivery-stale',
      type: 'system',
      content: oldCopy,
      timestamp: 2000,
      metadata: { error: oldCopy, errorKey: CoworkErrorI18nKey.CronDeliveryTargetUnavailable, cronJobId: 'job-1' },
    },
    {
      id: 'cron-preflight-skipped',
      type: 'system',
      content: newCopy,
      timestamp: 3000,
      metadata: { error: newCopy, errorKey: CoworkErrorI18nKey.CronModelPreflightSkipped, cronJobId: 'job-1' },
    },
  ]);

  // 旧告知不渲染、新报错渲染 —— 「报了两遍」既不会换成「一句都不说」，也不会多出一行。
  expect(html).not.toContain(oldCopy);
  expect(html).toContain(newCopy);
  expect(html).not.toContain('任务执行失败');
});

// 2026-12-01 测试反馈（诊断包 生成一个 xlsx 记录本周开支 3b418c3a）：引擎被杀
// 重启，在飞轮落 `OpenClaw gateway client disconnected (tolerant window expired)`
// （GatewayDisconnected）。界面上两处报错并排、说法还互相冲突：消息流红卡「AI
// 引擎连接中断，请重试…」+ turn 底部红叉「任务执行失败」。根因在
// resolveActiveCoworkError（GatewayDisconnected 误归系统级 → warning 不弹 →
// 两个收起来路都不成立），那边已修；这里对拍钉住**最终效果**：warning 接管后
// 红卡与失败行必须一起消失，而不是只收掉其中一个。
const gatewayDisconnectedCopy = i18nService.t('coworkErrorGatewayDisconnected');
const gatewayDisconnectedMessage: CoworkMessage = {
  id: 'gw-disconnected',
  type: 'system',
  // 现场落库形态：content 是引擎原文，译文由渲染层按 errorKey 给出。
  content: 'OpenClaw gateway client disconnected (tolerant window expired)',
  timestamp: 2000,
  metadata: { error: 'OpenClaw gateway client disconnected (tolerant window expired)' },
};
const renderGatewayDisconnectedTurn = (takenOver: boolean) => renderToStaticMarkup(
  React.createElement(AssistantTurnBlock, {
    turn: {
      id: 'turn-gw-disconnected',
      userMessage: { id: 'user-1', type: 'user', content: '生成一个 xlsx 记录本周开支', timestamp: 1000 },
      assistantItems: [{ type: 'system' as const, message: gatewayDisconnectedMessage }],
    },
    activityTimeline: cronDroppedEntries,
    // CoworkSessionDetail 的接线：两个属性都由 activeError 是否存在决定。
    suppressFailureActivity: takenOver,
    suppressedMessageIds: takenOver ? new Set([gatewayDisconnectedMessage.id]) : undefined,
  }),
);

// 【2026-12-07 用户拍板】同一场景、新口径：即使 warning 没接管（activeError 为空的
// 任何原因），对话流里有报错卡时底部也**不再**多出「任务执行失败」这一行 ——
// 「同一轮不要显示多个报错内容」。修复前这里断言的正是并排两条的那个现场形态。
test('GatewayDisconnected: warning 未接管时只显示红卡，不再并排「任务执行失败」行', () => {
  const html = renderGatewayDisconnectedTurn(false);
  expect(html).toContain(gatewayDisconnectedCopy);
  expect(html).not.toContain('任务执行失败');
});

test('GatewayDisconnected: warning 接管后红卡与「任务执行失败」行一起收掉', () => {
  const html = renderGatewayDisconnectedTurn(true);
  expect(html).not.toContain(gatewayDisconnectedCopy);
  expect(html).not.toContain(gatewayDisconnectedMessage.content);
  expect(html).not.toContain('任务执行失败');
});

// 【2026-12-07 现场】「查询张尊桥上周的考勤」→ 模型响应超时。主进程落的是一条**不带
// metadata.error 的中性提示**，此前它不算报错：对话流里一条提示卡 + 底部一行红叉
//「任务执行失败」，并排两条（截图红框的那一行）。现在这条提示算报错（isFailureNoticeMessage），
// 底部那行随之收掉；它是最新的报错时由输入框上方的 warning 承接（见 coworkActiveError.test.ts）。
describe('模型响应超时的中性提示：一轮只显示一处报错', () => {
  const timeoutNotice: CoworkMessage = {
    id: 'timeout-notice',
    type: 'system',
    content: i18nService.t(CoworkErrorI18nKey.ModelResponseTimeoutNotice),
    timestamp: 2000,
    metadata: { errorKey: CoworkErrorI18nKey.ModelResponseTimeoutNotice },
  };
  const renderTimeoutTurn = (takenOver: boolean) => renderToStaticMarkup(
    React.createElement(AssistantTurnBlock, {
      turn: {
        id: 'turn-timeout-notice',
        userMessage: { id: 'user-1', type: 'user', content: '查询张尊桥上周的考勤', timestamp: 1000 },
        assistantItems: [{ type: 'system' as const, message: timeoutNotice }],
      },
      activityTimeline: cronDroppedEntries,
      suppressFailureActivity: takenOver,
      suppressedMessageIds: takenOver ? new Set([timeoutNotice.id]) : undefined,
    }),
  );

  test('warning 未接管时：对话流里只有提示卡，没有「任务执行失败」行', () => {
    const html = renderTimeoutTurn(false);
    expect(html).toContain(i18nService.t(CoworkErrorI18nKey.ModelResponseTimeoutNotice));
    expect(html).not.toContain('任务执行失败');
  });

  test('warning 接管后：对话流里两样都不渲染（报错只在 warning 上）', () => {
    const html = renderTimeoutTurn(true);
    expect(html).not.toContain(i18nService.t(CoworkErrorI18nKey.ModelResponseTimeoutNotice));
    expect(html).not.toContain('任务执行失败');
  });
});

// [2026-11-24] Auto 兜底介入提示不进对话流（用户拍板「对话里面不要显示这个」）：
// 「这个任务已连续失败 3 次，接下来会自动换其他模型运行…」文案由主进程落库
//（content / metadata.error 同句），渲染侧按 errorKey 整卡隐藏 —— 它的展示位在
// 定时任务详情面板的黄色横幅（只在详情里，不是对话的报错信息）。对话里的当前
// 失败由输入框上方的 warning 承接（resolveActiveCoworkError 对该 key 让位倒扫，
// 见 coworkActiveError.test.ts 那组用例）。恢复受阻仍是「去改配置」的待办，
// 保留在对话流。
test('Auto 兜底介入提示在对话流整卡不渲染，真实失败照常', () => {
  const NOTICE_COPY = '这个任务已连续失败 3 次，接下来会自动换其他模型运行。运行成功后会自动换回原来的模型。';
  const FAILURE_COPY = '服务端出现错误，请稍后重试。';
  const html = renderWithEntry([
    {
      id: 'cron-server-error',
      type: 'system',
      content: FAILURE_COPY,
      timestamp: 2000,
      metadata: { error: FAILURE_COPY, errorKey: CoworkErrorI18nKey.ServerError, cronJobId: 'job-1' },
    },
    {
      id: 'cron-auto-fallback-engaged',
      type: 'system',
      content: NOTICE_COPY,
      timestamp: 3000,
      metadata: { error: NOTICE_COPY, errorKey: CoworkErrorI18nKey.CronAutoFallbackEngaged, cronJobId: 'job-1' },
    },
  ]);

  // 介入提示一个字都不落；真实失败照常（warning 未接管的形态 = 流内卡片）。
  expect(html).not.toContain('已连续失败 3 次');
  expect(html).toContain(FAILURE_COPY);
});

// [2026-11-26 用户反馈，诊断包 定时 AI行业新闻 e5049c7e] 六连败自动关闭的结论
// 「这个任务自动换模型后仍连续失败，已达 6 次，任务已自动关闭。可以重新开启任务，
// 或检查任务配置和模型。」被用户读成「消息提示不是报错信息」——它不该出现在对话流，
// 对话里只该展示当轮真实的失败原文（现场是余额不足）。主进程 2026-11-26 起不再
// 落这条，这里钉渲染侧的存量过滤：旧会话里已落库的那张卡也不再显示。
test('六连败自动关闭的结论播报在对话流整卡不渲染，真实失败照常', () => {
  const EXHAUSTED_COPY = '这个任务自动换模型后仍连续失败，已达 6 次，任务已自动关闭。可以重新开启任务，或检查任务配置和模型。';
  const FAILURE_COPY = i18nService.t('coworkErrorEnterpriseInsufficientBalance');
  const html = renderWithEntry([
    {
      id: 'cron-balance-failure',
      type: 'system',
      content: FAILURE_COPY,
      timestamp: 2000,
      metadata: {
        error: FAILURE_COPY,
        errorKey: CoworkErrorI18nKey.InsufficientBalance,
        cronJobId: 'job-1',
      },
    },
    {
      id: 'cron-auto-fallback-exhausted',
      type: 'system',
      content: EXHAUSTED_COPY,
      timestamp: 3000,
      metadata: {
        error: EXHAUSTED_COPY,
        errorKey: CoworkErrorI18nKey.CronAutoFallbackExhausted,
        cronJobId: 'job-1',
      },
    },
  ]);

  expect(html).not.toContain('已达 6 次');
  expect(html).toContain(FAILURE_COPY);
});

// 2026-11-30 用户要求去掉图上方「这张图的排版可能还有问题…可以让我重新画一版」：
// 主进程不再落库，旧会话里已落库的那条也不渲染。
test('图排版提示（CanvasGeometryUnresolvedNotice）存量消息不渲染', () => {
  const NOTICE_COPY = i18nService.t('coworkErrorCanvasGeometryUnresolvedNotice');
  const html = renderWithEntry([
    {
      id: 'canvas-geometry-notice',
      type: 'system',
      content: NOTICE_COPY,
      timestamp: 2000,
      metadata: { errorKey: CoworkErrorI18nKey.CanvasGeometryUnresolvedNotice },
    },
  ]);

  expect(html).not.toContain(NOTICE_COPY);
});

// ---------------------------------------------------------------------------
// 2026-11-12 测试反馈「历史详情显示余额不足，点击进入里面显示已完成」：失败轮同样
// 是「跑完了」，旧的完成态文案照写「已完成 · Xs」，和同屏的余额不足红卡打架。
// 耗时保留（如实测量），只把谓词换成「执行失败」。
test('a turn settled by a real failure reports 执行失败, not 已完成, in its header', () => {
  const balanceCopy = i18nService.t('coworkErrorInsufficientBalance');
  const turn: ConversationTurn = {
    id: 'turn-failed-header',
    userMessage: { id: 'user-1', type: 'user', content: '分享一首古诗给我', timestamp: 600_000 },
    assistantItems: [
      {
        type: 'system',
        message: {
          id: 'system-balance',
          type: 'system',
          content: balanceCopy,
          timestamp: 663_003,
          metadata: {
            error: balanceCopy,
            errorKey: CoworkErrorI18nKey.InsufficientBalance,
            cronJobId: 'job-gushi',
          },
        },
      },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    headerAgent: { id: 'main', name: '', icon: '', enabled: true },
  }));

  expect(html).toContain(i18nService.t('coworkTurnFailedFor').replace('{duration}', '1m 3s'));
  expect(html).not.toContain(i18nService.t('coworkTurnCompletedFor').replace('{duration}', '1m 3s'));
  // 真因照常展示，与 turn 头说的是同一件事。
  expect(html).toContain(balanceCopy);
});

// 2026-12-01 诊断包 4eab20b0「任务没产出就完成了？」：三条消息取自诊断包
// messages.jsonl 的原值（时间戳、metadata 一字未改）。模型刚发出第一个工具调用，
// 用户就退出了应用 —— 耗时 = user 消息 → 最后一条消息 = 4m 27s，与现场截图一致。
describe('对话轮被应用退出打断的 turn 头（4eab20b0）', () => {
  const renderHeader = (extraItem?: AssistantTurnItem) => {
    const turn: ConversationTurn = {
      id: 'turn-4eab20b0',
      userMessage: {
        id: 'ab517378',
        type: 'user',
        content: '结合视频，写个适合发朋友圈的文案\n\n输入文件: E:\\TWT\\zhuomianxiazai\\待删\\puppy_4s.mp4',
        timestamp: 1796120530637,
      },
      assistantItems: [
        {
          type: 'assistant',
          message: {
            id: 'ba59db6c',
            type: 'assistant',
            content: '用户要结合视频写朋友圈文案。需要先看视频内容。',
            timestamp: 1796120797478,
            metadata: { isThinking: true, isStreaming: false, isFinal: true },
          },
        },
        {
          type: 'tool_group',
          // 没有结果 —— 工具调用刚发出，应用就退出了。
          group: {
            type: 'tool_group',
            toolUse: {
              id: '7e63ef72',
              type: 'tool_use',
              content: 'Using tool: exec',
              timestamp: 1796120797681,
              metadata: { toolName: 'exec', toolInput: { command: 'Get-ChildItem' }, toolUseId: 'call_8bce' },
            },
            toolResult: null,
          },
        },
        ...(extraItem ? [extraItem] : []),
      ],
    };
    return renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
      turn,
      headerAgent: { id: 'main', name: '', icon: '', enabled: true },
    }));
  };

  test('修复前的库形态（没有任何报错）：确实渲染成「已完成 · 4m 27s」', () => {
    // 钉住 bug 现场：模型全程只调了一次、一个字正文都没出，turn 头却说已完成。
    const html = renderHeader();
    expect(html).toContain(i18nService.t('coworkTurnCompletedFor').replace('{duration}', '4m 27s'));
  });

  test('启动对账补标之后：turn 头改写成「执行失败 · 4m 27s」，耗时如实保留', () => {
    const interruptedCopy = i18nService.t('coworkErrorTurnInterruptedByAppRestart');
    const html = renderHeader({
      type: 'system',
      message: {
        id: 'interrupted-notice',
        type: 'system',
        content: interruptedCopy,
        // 补标的时间戳回填为被打断那一刻（主进程 markInterruptedTurns），所以耗时
        // 仍是 4m 27s —— 不把停机时间算进去。
        timestamp: 1796120797681,
        metadata: {
          kind: 'interrupted_turn',
          isError: true,
          error: interruptedCopy,
          errorKey: CoworkErrorI18nKey.TurnInterruptedByAppRestart,
        },
      },
    });
    expect(html).toContain(i18nService.t('coworkTurnFailedFor').replace('{duration}', '4m 27s'));
    expect(html).not.toContain(i18nService.t('coworkTurnCompletedFor'));
    // 不再说「任务执行失败」那种无出处的兜底话，原因与出路都在卡上。
    expect(html).toContain(interruptedCopy);
  });

  // 2026-12-03 诊断包 26081fbc：模型请求发出后一个字没回，用户就退出了应用。本轮在库里
  // 只有那条 user 消息 —— 连 thinking / tool_use 都没有。数值取自诊断包：14:06:38 发送，
  // 14:09:40 确认退出，耗时 3m 2s。
  test('零产出被打断（本轮只有 user 消息）：补标后 turn 头是「执行失败」，不是「已完成」', () => {
    const interruptedCopy = i18nService.t('coworkErrorTurnInterruptedByAppRestart');
    const turn: ConversationTurn = {
      id: 'turn-26081fbc',
      userMessage: { id: 'b39b86f4', type: 'user', content: '你好', timestamp: 1796277998109 },
      assistantItems: [
        {
          type: 'system',
          message: {
            id: 'interrupted-notice',
            type: 'system',
            content: interruptedCopy,
            // 主进程把时间戳回填为被打断那一刻（cutOffAt）。
            timestamp: 1796278180771,
            metadata: {
              kind: 'interrupted_turn',
              isError: true,
              error: interruptedCopy,
              errorKey: CoworkErrorI18nKey.TurnInterruptedByAppRestart,
            },
          },
        },
      ],
    };
    const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
      turn,
      headerAgent: { id: 'main', name: '', icon: '', enabled: true },
    }));

    expect(html).toContain(i18nService.t('coworkTurnFailedFor').replace('{duration}', '3m 2s'));
    expect(html).not.toContain(i18nService.t('coworkTurnCompletedFor'));
    expect(html).toContain(interruptedCopy);
  });
});

test('a failure superseded by a later success in the same turn keeps the completed header', () => {
  const balanceCopy = i18nService.t('coworkErrorInsufficientBalance');
  const turn: ConversationTurn = {
    id: 'turn-failed-then-succeeded',
    userMessage: { id: 'user-1', type: 'user', content: '分享一首古诗给我', timestamp: 600_000 },
    assistantItems: [
      {
        type: 'system',
        message: {
          id: 'system-balance',
          type: 'system',
          content: balanceCopy,
          timestamp: 610_000,
          metadata: {
            error: balanceCopy,
            errorKey: CoworkErrorI18nKey.InsufficientBalance,
            cronJobId: 'job-gushi',
          },
        },
      },
      {
        type: 'assistant',
        message: {
          id: 'assistant-final',
          type: 'assistant',
          content: '竹外桃花三两枝，春江水暖鸭先知。',
          timestamp: 663_003,
          metadata: { isStreaming: false, isFinal: true },
        },
      },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    headerAgent: { id: 'main', name: '', icon: '', enabled: true },
  }));

  expect(html).toContain(i18nService.t('coworkTurnCompletedFor').replace('{duration}', '1m 3s'));
  expect(html).not.toContain(i18nService.t('coworkTurnFailedFor').replace('{duration}', '1m 3s'));
});

// 2026-11-11 诗词分享现场（诊断包 不一致-20261111-164633，job 658b40da）：同一轮
// 失败落了两条消息 —— settle 落库的 system 错误卡（真因：coworkErrorInsufficientBalance
// 「当前余额不足」）+ 引擎写进转录的兜底 assistant 条（"The agent run failed before
// producing a reply."，普通 assistant 消息）。对话窗口的 warning 按 errorGroup 取
// 最具体的真因说「余额不足」；运行历史弹窗直接渲染消息，把兜底条经
// localizeEngineFallbackAssistantText 归一成「模型这一轮没有生成回复」—— 同一个
// 失败两句话。修法：本轮已有真因 system 错误卡时，兜底 assistant 条不再渲染
//（错误一轮只说一次，以真因为准）；没有真因卡的轮照旧渲染兜底条 —— 那种轮里
// 它是唯一的错误信息。
// ---------------------------------------------------------------------------

test('an engine fallback assistant row yields to the settled system error card in the same turn', () => {
  const balanceCopy = i18nService.t('coworkErrorInsufficientBalance');
  const turn: ConversationTurn = {
    id: 'turn-dual-error',
    userMessage: { id: 'user-1', type: 'user', content: '[cron:job-gushi] 每次分享一首古诗', timestamp: 1000 },
    assistantItems: [
      {
        type: 'system',
        message: {
          id: 'system-balance',
          type: 'system',
          content: balanceCopy,
          timestamp: 2000,
          metadata: {
            error: balanceCopy,
            errorKey: CoworkErrorI18nKey.InsufficientBalance,
            cronJobId: 'job-gushi',
          },
        },
      },
      {
        type: 'assistant',
        message: {
          id: 'assistant-fallback',
          type: 'assistant',
          content: 'The agent run failed before producing a reply.',
          timestamp: 3000,
          metadata: { isStreaming: false, isFinal: true },
        },
      },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  // 真因照常说。
  expect(html).toContain(balanceCopy);
  // 兜底条不再以「模型这一轮没有生成回复」的说法出现 —— 同一失败不两说。
  expect(html).not.toContain(i18nService.t('coworkErrorModelNoVisibleReply'));
  expect(html).not.toContain('The agent run failed before producing a reply');
});

test('the engine fallback assistant row still renders when no settled error card exists', () => {  const turn: ConversationTurn = {
    id: 'turn-fallback-only',
    userMessage: { id: 'user-1', type: 'user', content: '跑一轮', timestamp: 1000 },
    assistantItems: [
      {
        type: 'assistant',
        message: {
          id: 'assistant-fallback-only',
          type: 'assistant',
          content: 'The agent run failed before producing a reply.',
          timestamp: 2000,
          metadata: { isStreaming: false, isFinal: true },
        },
      },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  // 兜底条是这一轮唯一的错误信息，照旧归一成 noVisibleReply 文案。
  expect(html).toContain(i18nService.t('coworkErrorModelNoVisibleReply'));
});

// 2026-11-27 诊断包 a65cb2a6（「执行过程中偶现已处理 0s，一会又正常显示秒数」）。
// 会话超过首屏窗口后切走再切回：首屏只带最近 30 条、不含这一轮的 user 消息，
// buildConversationTurns 把它们归成 userMessage=null 的 orphan turn；父会话
// sessions_yield 后靠在跑的子任务撑住 isSessionBusy，流式分支把「起点不在窗口里」
// 当成「刚发出」写出「已处理 0s」，补齐后才跳回真实秒数。orphan 流式轮不写假 0。
test('a streaming orphan turn whose user message is outside the loaded window shows no 已处理 0s', () => {
  const turn: ConversationTurn = {
    id: 'orphan-cf80b438-00e2-4317-a26c-d3bf52ea6577',
    userMessage: null,
    assistantItems: [{
      type: 'assistant',
      message: {
        id: '94a43b3b-706b-4d2c-9b9e-2be3e4d0a111',
        type: 'assistant',
        content: '复算底稿已通过回读检查。',
        timestamp: 1_795_763_817_615,
        metadata: { isFinal: true },
      },
    }],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    isStreamingTurn: true,
    headerAgent: { id: 'main', name: '', icon: '', enabled: true },
  }));

  // 假 0 不出现；头部行本身还在（头像 + 名字照常，耗时那一格留空）。
  expect(html).not.toContain('已处理');
  expect(html).not.toContain('0s');
  expect(html).toContain('left-zhuoxiaoxing.png');
  expect(html).toMatch(/text-secondary"><button[^>]*><span class="truncate"><\/span><\/button>/);
});

// 对照组：起点 user 消息**在**窗口里的流式轮 —— 引擎还没回第一句（assistantItems
// 为空，终点取当前时刻）仍写出「已处理 …s」，这是原意，不能被 orphan 闸误伤。
// renderToStaticMarkup 不跑 effect，终点 = 组件挂载那刻的 Date.now()，秒数取决于
// 真实时钟，所以只断言「已处理 + 数字s」这个形态，不断言具体数值。
test('a streaming turn with a loaded user message still shows the running elapsed time', () => {
  const turn: ConversationTurn = {
    id: 'user-msg-in-window',
    userMessage: { id: 'b611a6ce', type: 'user', content: '跑一轮', timestamp: 1 },
    assistantItems: [],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    isStreamingTurn: true,
    headerAgent: { id: 'main', name: '', icon: '', enabled: true },
  }));

  expect(html).toMatch(/已处理 \d+(h \d+m|m \d+s|s)/);
});

// ── Canvas 卡片 title 去重（2026-11-17 会话 9d8bbe22 泳道图现场）──────────────
//
// 现场：模型同轮连画三张同 title 泳道图（viewId 各异），最新一张被正文 embed 引用。
// 旧逻辑收集 title 表时把被 embed 的最新版 continue 跳过，表里只剩前两张，
// 「放行最后一张」放行的是第二版 —— 第二版走 tool_result 路径、第三版走 embed 路径，
// 两张同屏。修法：被 embed 引用的卡片也进表占位；放行时若最后一张已被 embed 引用，
// 整组一张都不放行（embed 路径已负责渲染最新版）。
//
// CanvasWidgetCard 在测试环境没有 electron API，文档拉取走 error 分支，但卡片
// 容器与头部标签（headerLabel = title）照常渲染 —— 用「退货流程泳道图」在输出里
// 出现的次数计数放行了几张卡片（headerLabel 每张卡恰好出现一次；正文里的
// [embed ...] 标记已被剥掉不进 DOM，不干扰计数）。

const canvasToolResult = (viewId: string, title: string): CoworkMessage => ({
  id: `result-${viewId}`,
  type: 'tool_result',
  content: JSON.stringify({
    kind: 'canvas',
    presentation: { target: 'assistant_message', title },
    view: { id: viewId, url: `/__openclaw__/canvas/documents/${viewId}/index.html` },
    text: `Widget hosted at /__openclaw__/canvas/documents/${viewId}/index.html`,
  }),
  timestamp: 1,
});

const canvasToolUse = (viewId: string): CoworkMessage => ({
  id: `use-${viewId}`,
  type: 'tool_use',
  content: 'Using tool: show_widget',
  timestamp: 1,
  metadata: { toolName: 'show_widget', toolUseId: `call_${viewId}` },
});

const countCardHeaders = (html: string, label: string): number =>
  (html.match(new RegExp(`>${label}<`, 'g')) ?? []).length;

test('same-title canvas widgets: the embedded latest version suppresses the whole tool_result group', () => {
  // 三张同 title：v1、v2 不被 embed；v3 被正文 embed 引用（最新版）。
  const turn: ConversationTurn = {
    id: 'turn-canvas-dedup',
    userMessage: { id: 'user-1', type: 'user', content: '画泳道图', timestamp: 1000 },
    assistantItems: [
      { type: 'tool_group', group: { type: 'tool_group', toolUse: canvasToolUse('cv_v1'), toolResult: canvasToolResult('cv_v1', '退货流程泳道图') } },
      { type: 'tool_group', group: { type: 'tool_group', toolUse: canvasToolUse('cv_v2'), toolResult: canvasToolResult('cv_v2', '退货流程泳道图') } },
      { type: 'tool_group', group: { type: 'tool_group', toolUse: canvasToolUse('cv_v3'), toolResult: canvasToolResult('cv_v3', '退货流程泳道图') } },
      {
        type: 'assistant',
        message: {
          id: 'answer-1',
          type: 'assistant',
          content: '[embed ref="cv_v3" title="退货流程泳道图" height="400" /]\n\n**流程说明**：客户发起退货。',
          timestamp: 2000,
          metadata: { isFinal: true },
        },
      },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  // embed 路径渲染最新版（cv_v3）一张；tool_result 路径整组不放行
  // （旧逻辑会放行 v2，出现第二张卡）。
  expect(countCardHeaders(html, '退货流程泳道图')).toBe(1);
});

test('same-title canvas widgets without an embed still render only the latest one', () => {
  // 对照：没有任何 embed 时，同 title 三张只放行最后一张（v3）—— 旧行为保持。
  const turn: ConversationTurn = {
    id: 'turn-canvas-dedup-no-embed',
    userMessage: { id: 'user-1', type: 'user', content: '画泳道图', timestamp: 1000 },
    assistantItems: [
      { type: 'tool_group', group: { type: 'tool_group', toolUse: canvasToolUse('cv_v1'), toolResult: canvasToolResult('cv_v1', '退货流程泳道图') } },
      { type: 'tool_group', group: { type: 'tool_group', toolUse: canvasToolUse('cv_v2'), toolResult: canvasToolResult('cv_v2', '退货流程泳道图') } },
      { type: 'tool_group', group: { type: 'tool_group', toolUse: canvasToolUse('cv_v3'), toolResult: canvasToolResult('cv_v3', '退货流程泳道图') } },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));
  expect(countCardHeaders(html, '退货流程泳道图')).toBe(1);
});

// 2026-12-09（会话 3349ddf2，本机 dev）：执行中「获取 www.ce.cn」与下面的「深度思考」
// 之间空出约 40px。模型在那一步连调 4 次 show_widget 生成图表；流式中卡片按设计不出
//（要等整轮结束、正文写好 [embed] 位置），步骤行被 renderEntry 吞成 null，可包着它的
// 单条目活动组容器（ActivityGroupBlock 的 `flex flex-col gap-4`）照常渲染 —— 父级
// `gap-[10px]` 把这 4 个空节点当成 4 个子项，凭空多出 4 段 10px 间距。
const countEmptyActivityContainers = (html: string): number =>
  (html.match(/<div class="flex flex-col gap-4"><\/div>/g) ?? []).length;

test('streaming turn: canvas tool calls leave no empty activity container in the conversation flow', () => {
  const turn: ConversationTurn = {
    id: 'turn-canvas-streaming-gap',
    userMessage: { id: 'user-1', type: 'user', content: '画四张图', timestamp: 1000 },
    assistantItems: [
      { type: 'tool_group', group: { type: 'tool_group', toolUse: canvasToolUse('cv_1'), toolResult: canvasToolResult('cv_1', '图一') } },
      { type: 'tool_group', group: { type: 'tool_group', toolUse: canvasToolUse('cv_2'), toolResult: canvasToolResult('cv_2', '图二') } },
      { type: 'tool_group', group: { type: 'tool_group', toolUse: canvasToolUse('cv_3'), toolResult: canvasToolResult('cv_3', '图三') } },
      { type: 'tool_group', group: { type: 'tool_group', toolUse: canvasToolUse('cv_4'), toolResult: canvasToolResult('cv_4', '图四') } },
      {
        type: 'assistant',
        message: { id: 'thinking-1', type: 'assistant', content: '整理图表', timestamp: 2000, metadata: { isThinking: true } },
      },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    showActivityIndicator: true,
    isStreamingTurn: true,
  }));

  expect(countEmptyActivityContainers(html)).toBe(0);
});

test('finished turn: canvas tool calls that the answer embedded also leave no empty activity container', () => {
  // 跑完后的形态：正文把 4 张图都 embed 了，tool_result 路径整条跳过（不出第二张卡）。
  const turn: ConversationTurn = {
    id: 'turn-canvas-finished-gap',
    userMessage: { id: 'user-1', type: 'user', content: '画四张图', timestamp: 1000 },
    assistantItems: [
      { type: 'tool_group', group: { type: 'tool_group', toolUse: canvasToolUse('cv_1'), toolResult: canvasToolResult('cv_1', '图一') } },
      { type: 'tool_group', group: { type: 'tool_group', toolUse: canvasToolUse('cv_2'), toolResult: canvasToolResult('cv_2', '图二') } },
      { type: 'assistant', message: { id: 'answer-1', type: 'assistant', content: '[embed ref="cv_1" /]\n\n[embed ref="cv_2" /]', timestamp: 2000, metadata: { isFinal: true } } },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  expect(countCardHeaders(html, '图一')).toBe(1);
  expect(countCardHeaders(html, '图二')).toBe(1);
  expect(countEmptyActivityContainers(html)).toBe(0);
});

test('finished turn without embeds: canvas tool calls still render their cards', () => {
  // 对照：正文没有 embed（模型不写 embed 的老形态），卡片照旧按工具时序出现 —— 那条路
  // 走 CanvasWidgetCard，本来就不经过活动组容器。
  const turn: ConversationTurn = {
    id: 'turn-canvas-no-embed-gap',
    userMessage: { id: 'user-1', type: 'user', content: '画两张图', timestamp: 1000 },
    assistantItems: [
      { type: 'tool_group', group: { type: 'tool_group', toolUse: canvasToolUse('cv_1'), toolResult: canvasToolResult('cv_1', '图一') } },
      { type: 'tool_group', group: { type: 'tool_group', toolUse: canvasToolUse('cv_2'), toolResult: canvasToolResult('cv_2', '图二') } },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  expect(countCardHeaders(html, '图一')).toBe(1);
  expect(countEmptyActivityContainers(html)).toBe(0);
});

// 2026-11-25 诊断包 a956a423（断网现场）：正文只写到登录图的 embed，退款图的 embed 还没
// 写出来就断了。旧逻辑里登录图跟着正文、退款图按工具时序排在正文上方 —— 顺序反了。
// 曾改为挪到正文末尾，用户要求去掉：正文已锚定其他卡片时，没被引用的卡片先不展示。
describe('canvas cards the answer did not embed stay hidden', () => {
  const answer = (content: string): ConversationTurn['assistantItems'][number] => ({
    type: 'assistant',
    message: {
      id: 'answer-1',
      type: 'assistant',
      content,
      timestamp: 3000,
      metadata: { isFinal: true },
    },
  });
  const widget = (viewId: string, title: string): ConversationTurn['assistantItems'][number] => ({
    type: 'tool_group',
    group: { type: 'tool_group', toolUse: canvasToolUse(viewId), toolResult: canvasToolResult(viewId, title) },
  });

  test('an un-embedded card is not shown when the answer embeds its sibling', () => {
    const turn: ConversationTurn = {
      id: 'turn-partial-embed',
      userMessage: { id: 'user-1', type: 'user', content: '分别画登录流程图和退款流程图', timestamp: 1000 },
      assistantItems: [
        widget('cv_login', '登录流程图'),
        widget('cv_refund', '退款流程图'),
        answer('## 一、登录流程图\n\n[embed ref="cv_login" title="登录流程图" height="560" /]\n\n关键设计说明：三层校验'),
      ],
    };

    const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));
    expect(countCardHeaders(html, '登录流程图')).toBe(1);
    expect(countCardHeaders(html, '退款流程图')).toBe(0);
    expect(html.indexOf('>登录流程图<')).toBeLessThan(html.indexOf('关键设计说明'));
  });

  test('when the answer embeds nothing, cards keep their tool-call order (unchanged)', () => {
    const turn: ConversationTurn = {
      id: 'turn-no-embed',
      userMessage: { id: 'user-1', type: 'user', content: '画两张图', timestamp: 1000 },
      assistantItems: [
        widget('cv_login', '登录流程图'),
        widget('cv_refund', '退款流程图'),
        answer('两张图都画好了。'),
      ],
    };

    const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));
    const login = html.indexOf('>登录流程图<');
    const refund = html.indexOf('>退款流程图<');
    const answerText = html.indexOf('两张图都画好了');
    expect(login).toBeGreaterThan(-1);
    expect(login).toBeLessThan(refund);
    expect(refund).toBeLessThan(answerText);
  });

  // 2026-11-25（会话 d9e0a3d6）：引用的卡片流式中也显示（跟着正文出现），
  // 没被引用的卡片流式中仍不出。
  test('while streaming: the cited card shows, the uncited card does not', () => {
    const turn: ConversationTurn = {
      id: 'turn-streaming',
      userMessage: { id: 'user-1', type: 'user', content: '画两张图', timestamp: 1000 },
      assistantItems: [
        widget('cv_login', '登录流程图'),
        widget('cv_refund', '退款流程图'),
        answer('[embed ref="cv_login" title="登录流程图" /]\n\n说明'),
      ],
    };

    const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn, isStreamingTurn: true }));
    expect(countCardHeaders(html, '登录流程图')).toBe(1);
    expect(countCardHeaders(html, '退款流程图')).toBe(0);
  });

  test('while streaming: a half-written trailing embed marker is not shown as raw text', () => {
    const turn: ConversationTurn = {
      id: 'turn-streaming-partial',
      userMessage: { id: 'user-1', type: 'user', content: '画两张图', timestamp: 1000 },
      assistantItems: [
        widget('cv_login', '登录流程图'),
        widget('cv_refund', '退款流程图'),
        {
          type: 'assistant',
          message: {
            id: 'answer-streaming',
            type: 'assistant',
            content: '[embed ref="cv_login" title="登录流程图" /]\n\n登录说明\n\n[embed ref="cv_ref',
            timestamp: 3000,
            metadata: { isStreaming: true },
          },
        },
      ],
    };

    const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn, isStreamingTurn: true }));
    expect(countCardHeaders(html, '登录流程图')).toBe(1);
    expect(html).toContain('登录说明');
    expect(html).not.toContain('[embed');
  });
});

// 2026-11-26 诊断包 98cb1889（登录 / 支付 / 退款三张流程图）：收尾补回的前段正文
//（restoreLostPreToolAssistantSegment，带 embed → 插在最终正文之前）与最终正文之间
// 没有工具组，两条都满足「后面没有工具组」，旧逻辑各出一行 meta —— 同一轮两行模型栏。
test('a restored pre-tool segment right before the final answer does not get its own meta row', () => {
  const widget = (viewId: string, title: string): ConversationTurn['assistantItems'][number] => ({
    type: 'tool_group',
    group: { type: 'tool_group', toolUse: canvasToolUse(viewId), toolResult: canvasToolResult(viewId, title) },
  });
  const turn: ConversationTurn = {
    id: 'turn-restored-segment',
    userMessage: { id: 'user-1', type: 'user', content: '依次讲解三个流程并画图', timestamp: 1000 },
    assistantItems: [
      widget('cv_login', '用户登录流程'),
      widget('cv_pay', '订单支付流程'),
      widget('cv_refund', '售后退款流程'),
      {
        type: 'assistant',
        message: {
          id: 'restored-segment',
          type: 'assistant',
          content: '## 一、登录\n\n[embed ref="cv_login" title="用户登录流程" /]\n\n登录说明\n\n## 二、支付\n\n[embed ref="cv_pay" title="订单支付流程" /]\n\n支付说明',
          timestamp: 3001,
          metadata: { isFinal: true },
        },
      },
      {
        type: 'assistant',
        message: {
          id: 'final-answer',
          type: 'assistant',
          content: '## 三、退款\n\n[embed ref="cv_refund" title="售后退款流程" /]\n\n退款说明',
          timestamp: 3000,
          metadata: { isFinal: true },
        },
      },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));
  const metaRows = html.match(/cowork-assistant-message-meta"/g) ?? [];
  expect(metaRows).toHaveLength(1);
  expect(html).toContain('登录说明');
  expect(html).toContain('支付说明');
  expect(html).toContain('退款说明');
  // 唯一那行 meta 排在整轮最后（退款正文之后）。
  expect(html.indexOf('cowork-assistant-message-meta"')).toBeGreaterThan(html.indexOf('退款说明'));
});

// 2026-11-19 微信镜像 2bd592a8 现场（用户原话「这块有时候报错，有时候没报错」）：
// 同一失败落了两条 —— 引擎兜底 assistant 条 + settle 真因 system 条，但**这次兜底条
// 排在前面**（诊断包 seq 102/103、105/106、112/113…；而 seq 72/87 那两轮是 system
// 在前）。旧判据「组内只在 messageIds[0] 位置出卡」把锚点钉在兜底条上，而兜底条在
// 本轮已有真因卡时被整条剔掉 → 整组零渲染：turn 头写「执行失败 · 1s」，报错原因
// 一个字都看不到。锚点改成「组内第一条真的会渲染的消息」后两种落库顺序都能出卡。
test.each([
  ['fallback first (engine row landed before the settled error)', true],
  ['system first (settled error landed before the engine row)', false],
])('%s — the settled balance card renders whichever order the two rows were stored in', (_label, fallbackFirst) => {
  const balanceCopy = i18nService.t('coworkErrorInsufficientBalance');
  const fallbackItem = {
    type: 'assistant' as const,
    message: {
      id: 'assistant-fallback',
      type: 'assistant' as const,
      content: 'The agent run failed before producing a reply.',
      timestamp: fallbackFirst ? 1100 : 3000,
      metadata: { isStreaming: false, isFinal: true },
    },
  };
  const systemItem = {
    type: 'system' as const,
    message: {
      id: 'system-balance',
      type: 'system' as const,
      content: balanceCopy,
      timestamp: fallbackFirst ? 3000 : 2000,
      metadata: {
        error: balanceCopy,
        errorKey: CoworkErrorI18nKey.InsufficientBalance,
        cronJobId: 'job-1',
      },
    },
  };
  const turn: ConversationTurn = {
    id: 'turn-dual-error-order',
    userMessage: { id: 'user-1', type: 'user', content: '每次分享一首流行歌曲给我', timestamp: 1000 },
    assistantItems: fallbackFirst ? [fallbackItem, systemItem] : [systemItem, fallbackItem],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    headerAgent: { id: 'main', name: '', icon: '', enabled: true },
  }));

  // 真因卡必须在：余额横幅 + 充值指引。
  expect(html).toContain(balanceCopy);
  expect(html).toContain(i18nService.t('coworkCreditQuotaBannerDescription'));
  // 兜底条不抢话（同一失败不两说）。
  expect(html).not.toContain(i18nService.t('coworkErrorModelNoVisibleReply'));
  expect(html).not.toContain('The agent run failed before producing a reply');
});

// 2026-11-19 用户拍板：工具调用前的过渡正文（preamble）并入紧邻的「深度思考」折叠块。
// 诊断包 cedc98da 实例：引擎一条 assistant 消息里是 thinking + text + toolCall，拆开后
// preamble 落成普通正文，原先按「中间汇报」常显 —— 用户折叠「深度思考」后这两句还在，
// 读起来就像思考内容漏出来了。
test('merges a pre-tool preamble into the neighbouring deep-thinking block', () => {
  const turn: ConversationTurn = {
    id: 'turn-preamble-merge',
    userMessage: { id: 'user-1', type: 'user', content: '画项目时间线', timestamp: 1 },
    assistantItems: [
      {
        type: 'assistant',
        message: {
          id: 'thinking-1',
          type: 'assistant',
          content: '用户要时间线。垂直阶梯加左侧竖线。',
          timestamp: 2,
          metadata: { isThinking: true },
        },
      },
      {
        type: 'assistant',
        message: {
          id: 'preamble-1',
          type: 'assistant',
          content: '## 项目时间线\n\n下面按月把五个关键节点依次排开。',
          timestamp: 3,
          metadata: { isStreaming: false, isFinal: true },
        },
      },
      {
        type: 'tool_group',
        group: {
          type: 'tool_group',
          toolUse: {
            id: 'tool-use-1',
            type: 'tool_use',
            content: 'Using tool: show_widget',
            timestamp: 4,
            metadata: { toolName: 'show_widget', toolUseId: 'call-1' },
          },
          toolResult: {
            id: 'tool-result-1',
            type: 'tool_result',
            content: 'ok',
            timestamp: 5,
            metadata: { toolUseId: 'call-1' },
          },
        },
      },
      {
        type: 'assistant',
        message: {
          id: 'final-1',
          type: 'assistant',
          content: '## 项目时间线\n\n按月份排列的五个里程碑如下。',
          timestamp: 6,
          metadata: { isStreaming: false, isFinal: true },
        },
      },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  // 过渡正文默认收起后不再外露（原先作为「中间汇报」常显在页面上）。
  expect(html).not.toContain('下面按月把五个关键节点依次排开');
  // 并入后只有 thinking-1 这一行「深度思考」，不再为 preamble 单开一行。
  expect(html.split(i18nService.t('coworkActivityThoughtProcess'))).toHaveLength(2);
  // 正式答复照常常显。
  expect(html).toContain('按月份排列的五个里程碑如下');
});

test('renders a pre-tool preamble without preceding thinking as its own collapsed thinking block', () => {
  const turn: ConversationTurn = {
    id: 'turn-preamble-standalone',
    userMessage: { id: 'user-1', type: 'user', content: '画图', timestamp: 1 },
    assistantItems: [
      {
        type: 'assistant',
        message: {
          id: 'preamble-1',
          type: 'assistant',
          content: '## 预算分配结构\n\n下面按四类支出展示全年预算分配。',
          timestamp: 2,
          metadata: { isStreaming: false, isFinal: true },
        },
      },
      {
        type: 'tool_group',
        group: {
          type: 'tool_group',
          toolUse: {
            id: 'tool-use-1',
            type: 'tool_use',
            content: 'Using tool: show_widget',
            timestamp: 3,
            metadata: { toolName: 'show_widget', toolUseId: 'call-1' },
          },
          toolResult: {
            id: 'tool-result-1',
            type: 'tool_result',
            content: 'ok',
            timestamp: 4,
            metadata: { toolUseId: 'call-1' },
          },
        },
      },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  // 没有前置思考时，自己收成一个可折叠的「深度思考」块，默认收起、内容不外露。
  expect(html.split(i18nService.t('coworkActivityThoughtProcess'))).toHaveLength(2);
  expect(html).not.toContain('下面按四类支出展示全年预算分配');
});

// 2026-11-25 dev 会话 d9e0a3d6 的消息形态（tool_search 目录模式）：每张图一对 tool_call 外壳 +
// show_widget 调用，两条 tool_result 都带 canvas 载荷；几何重驱后旧正文作废、新正文引用全部 4 张。
describe('real tool_search shape: cited cards render, uncited cards do not', () => {
  const use = (id: string, toolName: string): CoworkMessage => ({
    id: `use-${id}`, type: 'tool_use', content: `Using tool: ${toolName}`, timestamp: 1,
    metadata: { toolName, toolUseId: id },
  });
  const result = (id: string, viewId: string, title: string): CoworkMessage => ({
    ...canvasToolResult(viewId, title), id: `result-${id}`, metadata: { toolUseId: id },
  });
  const answerMsg = (id: string, content: string, superseded = false): CoworkMessage => ({
    id, type: 'assistant', content, timestamp: 3000,
    metadata: { isFinal: true, ...(superseded ? { supersededByRecovery: true } : {}) },
  });
  const embed = (viewId: string, title: string) => `[embed ref="${viewId}" title="${title}" height="400" /]`;

  test('all four cited cards show once; the superseded old trend chart does not', async () => {
    const { buildConversationTurns, buildDisplayItems } = await import('./messageDisplayUtils');
    const charts: Array<[string, string]> = [
      ['cv_02e6cb33390c4063baa86b4006f4dd02', '端到端流程'],
      ['cv_77ff81c97d1e458b8bd5433b8e072e7d', '整体架构'],
      ['cv_086753ea40494457ae16ee03ef17dd1d', '订单主状态机'],
      ['cv_ecec3a256b4642d489911abe952c14c4', '订单量趋势'],
    ];
    const messages: CoworkMessage[] = [
      { id: 'u1', type: 'user', content: '系统讲解电商下单到支付', timestamp: 0 },
      ...charts.map((_, i) => use(`tool_call_${i}`, 'tool_call')),
      ...charts.map((_, i) => use(`ts:tool_call_${i}:show_widget`, 'show_widget')),
      ...charts.flatMap(([v, t], i) => [result(`ts:tool_call_${i}:show_widget`, v, t), result(`tool_call_${i}`, v, t)]),
      answerMsg('a-old', charts.map(([v, t]) => `## ${t}\n\n${embed(v, t)}\n\n说明`).join('\n\n'), true),
      use('tool_call_5', 'tool_call'),
      use('ts:tool_call_5:show_widget', 'show_widget'),
      result('ts:tool_call_5:show_widget', 'cv_fc4debf359ee4a2ea252b99081db81a9', '订单量趋势'),
      result('tool_call_5', 'cv_fc4debf359ee4a2ea252b99081db81a9', '订单量趋势'),
      answerMsg('a-final', [...charts.slice(0, 3), ['cv_fc4debf359ee4a2ea252b99081db81a9', '订单量趋势'] as [string, string]]
        .map(([v, t]) => `## 小节 ${t}\n\n${embed(v, t)}\n\n说明`).join('\n\n')),
    ];
    const [turn] = buildConversationTurns(buildDisplayItems(messages));
    const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));
    // 引用的 4 张（含重画后的新趋势图）各出一张卡；作废正文引用的旧趋势图不额外出卡。
    for (const [, t] of charts) expect(countCardHeaders(html, t)).toBe(1);
    expect(html).not.toContain('[embed');
  });
});

// 2026-11-26 诊断包 27f550c7（「依次讲解登录 / 支付 / 退款并分别画流程图」）的落库形态：
// 收尾补回的前两节正文（含登录图、支付图的 embed）被插在第三次 show_widget 之前，
// 后面还挂着工具组。旧逻辑把它当「工具调用前的过渡正文」收进「深度思考」折叠块，
// embed 不解析；两张图又因「已被正文引用」不走工具结果路径 —— 三张图只剩退款一张。
test('a pre-tool body that embeds canvases still renders its cards (3 flowcharts, not 1)', async () => {
  const { buildConversationTurns, buildDisplayItems } = await import('./messageDisplayUtils');
  const use = (id: string, toolName: string): CoworkMessage => ({
    id: `use-${id}`, type: 'tool_use', content: `Using tool: ${toolName}`, timestamp: 1,
    metadata: { toolName, toolUseId: id },
  });
  const result = (id: string, viewId: string, title: string): CoworkMessage => ({
    ...canvasToolResult(viewId, title), id: `result-${id}`, metadata: { toolUseId: id },
  });
  const thinking = (id: string): CoworkMessage => ({
    id, type: 'assistant', content: `思考 ${id}`, timestamp: 2, metadata: { isThinking: true, isFinal: true },
  });
  const embed = (viewId: string, title: string) => `[embed ref="${viewId}" title="${title}" height="320" /]`;
  const login = 'cv_590ae3ab932f4a5a85be4fa295cdf8c9';
  const pay = 'cv_54d4b590f11f4ade8c660793225f8915';
  const refund = 'cv_decb4a2ddd6f4e8e94bbdddab4e81a26';
  const messages: CoworkMessage[] = [
    { id: 'u1', type: 'user', content: '依次讲解三个流程并分别画流程图', timestamp: 0 },
    thinking('t1'),
    use('call_1', 'tool_call'),
    use('ts:call_1:show_widget:1', 'show_widget'),
    result('ts:call_1:show_widget:1', login, '用户登录流程'),
    result('call_1', login, '用户登录流程'),
    thinking('t2'),
    use('call_2', 'tool_call'),
    use('ts:call_2:show_widget:2', 'show_widget'),
    result('ts:call_2:show_widget:2', pay, '订单支付流程'),
    result('call_2', pay, '订单支付流程'),
    thinking('t3'),
    use('call_3', 'tool_call'),
    {
      id: 'restored', type: 'assistant', timestamp: 3, metadata: { isFinal: true },
      content: `## 一、登录\n\n登录讲解。\n\n${embed(login, '用户登录流程')}\n\n---\n\n## 二、支付\n\n支付讲解。\n\n${embed(pay, '订单支付流程')}\n\n---\n\n## 三、退款\n\n退款导语。`,
    },
    use('ts:call_3:show_widget:3', 'show_widget'),
    result('ts:call_3:show_widget:3', refund, '售后退款流程'),
    result('call_3', refund, '售后退款流程'),
    thinking('t4'),
    {
      id: 'final', type: 'assistant', timestamp: 4, metadata: { isFinal: true },
      content: `${embed(refund, '售后退款流程')}\n\n退款说明。`,
    },
  ];
  const [turn] = buildConversationTurns(buildDisplayItems(messages));
  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  for (const title of ['用户登录流程', '订单支付流程', '售后退款流程']) {
    expect(countCardHeaders(html, title)).toBe(1);
  }
  // 讲解正文常显（不被收进「深度思考」），并且每张图紧跟它的讲解。
  expect(html).toContain('登录讲解');
  expect(html.indexOf('登录讲解')).toBeLessThan(html.indexOf('>用户登录流程<'));
  expect(html.indexOf('>用户登录流程<')).toBeLessThan(html.indexOf('支付讲解'));
  expect(html.indexOf('支付讲解')).toBeLessThan(html.indexOf('>订单支付流程<'));
  expect(html.indexOf('>订单支付流程<')).toBeLessThan(html.indexOf('>售后退款流程<'));
  expect(html).not.toContain('[embed');
});
