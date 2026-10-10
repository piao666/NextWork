import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import { i18nService } from '../../services/i18n';
import type { CoworkMessage } from '../../types/cowork';
import { resolveActiveCoworkError } from './coworkActiveError';
import CoworkQuestionWizard, { parseQuestionItems } from './CoworkQuestionWizard';
import {
  buildOutputLimitPermission,
  buildOutputLimitQuestions,
  OUTPUT_LIMIT_QUESTION_ID,
  resolveOutputLimitChoice,
  resolveOutputLimitPromptMode,
} from './outputLimitPrompt';

/**
 * 这几组用例守的是 2026-10-10 那次改动：输出长度上限（`stopReason=length`）的两种形态
 * **不再另造卡片**，改为复用早就做好的那张提问卡片（CoworkQuestionWizard），在输入框
 * 槽位问用户一句。
 *
 * 用户的原话抄在这里，别再改回去：
 *   「都交互选择了，不要展示这个……因为我们不属于报错，是上下文交互提醒。」
 *   「这不是我想要的？我们这块有设计稿啊？我记得我们组件都开发好了怎么就说了好几次
 *    都找不到呢？agent 交互，替换 data-skin-prompt-input 这个部分的。」
 *
 * 所以判据有两条：①形态与出路照旧（两个形态的处置不能写反）；②合成出来的东西
 * **真的能被那套组件吃下去** —— 后半条用 `parseQuestionItems` 加真渲染来守，
 * 光断言「我拼了个对象」没有意义。
 */

// ── 形态判定 ────────────────────────────────────────────────────────────────
//
// outputLimitNoSpace 是 outputLimitStopped 的**子集**（两者都要求 stopReason=length），
// 所以顺序不能颠倒 —— 先判前者才不会把「窗口写满」当成「没写完」，它俩的出路相反：
// 一个要先整理上下文，一个直接接着写。

test('resolveOutputLimitPromptMode：窗口写满 → contextFull', () => {
  expect(resolveOutputLimitPromptMode({ outputLimitNoSpace: true, outputLimitStopped: true }))
    .toBe('contextFull');
});

test('resolveOutputLimitPromptMode：只是没写完 → replyTruncated', () => {
  expect(resolveOutputLimitPromptMode({ outputLimitNoSpace: false, outputLimitStopped: true }))
    .toBe('replyTruncated');
});

test('resolveOutputLimitPromptMode：两种都不是（含没有活动错误）→ null，照旧走错误条', () => {
  expect(resolveOutputLimitPromptMode({ outputLimitNoSpace: false, outputLimitStopped: false }))
    .toBeNull();
  expect(resolveOutputLimitPromptMode(null)).toBeNull();
  expect(resolveOutputLimitPromptMode(undefined)).toBeNull();
});

// ── 合成物与提问卡片的契约 ──────────────────────────────────────────────────
//
// 这一条是整次改动的命门：合成出来的 permission 必须长得跟引擎那条真 ask_user 一模
// 一样，否则组件会把问题静默丢掉（parseQuestionItems 解析为空 → 槽位空着一片）。

test('合成出来的 permission 能被 parseQuestionItems 解开，且解析结果是 1 条完整提问', () => {
  const permission = buildOutputLimitPermission('session-1', 'contextFull');

  // toolName 必须是那条约定 —— 组件第一句就是 `if (toolName !== ASK_USER_QUESTION_TOOL_NAME) return []`。
  expect(permission.toolName).toBe(ASK_USER_QUESTION_TOOL_NAME);

  const items = parseQuestionItems(permission.toolName, permission.toolInput);
  expect(items).toHaveLength(1);
  expect(items[0]?.id).toBe(OUTPUT_LIMIT_QUESTION_ID);
  expect(items[0]?.question).toBe(i18nService.t('coworkContextOverflowCardTitle'));
  expect(items[0]?.subtitle).toBe(i18nService.t('coworkContextOverflowCardDescription'));
  expect(items[0]?.options).toHaveLength(2);
  // 岔路口只有两条出路，不该给「其他 请输入自定义答案」—— 自由文本在这里没有意义。
  expect(items[0]?.isOther).toBe(false);
});

test('requestId 由 (会话, 形态) 决定 —— 重渲染不会让卡片重挂载、勾选被打回', () => {
  expect(buildOutputLimitPermission('s1', 'contextFull').requestId)
    .toBe(buildOutputLimitPermission('s1', 'contextFull').requestId);
  expect(buildOutputLimitPermission('s1', 'contextFull').requestId)
    .not.toBe(buildOutputLimitPermission('s1', 'replyTruncated').requestId);
  expect(buildOutputLimitPermission('s1', 'contextFull').requestId)
    .not.toBe(buildOutputLimitPermission('s2', 'contextFull').requestId);
});

test('真渲染：题面 + 副题 + 两条出路 + 跳过/提交都在，一个「重试」都没有', () => {
  const permission = buildOutputLimitPermission('s1', 'contextFull');
  const html = renderToStaticMarkup(
    <CoworkQuestionWizard permission={permission} onRespond={() => true} />,
  );

  expect(html).toContain(i18nService.t('coworkContextOverflowCardTitle'));
  expect(html).toContain(i18nService.t('coworkContextOverflowCardDescription'));
  expect(html).toContain(i18nService.t('coworkContextOverflowCompactAndContinue'));
  expect(html).toContain(i18nService.t('coworkOutputLimitNewChat'));
  expect(html).toContain(i18nService.t('coworkQuestionWizardSkip'));
  expect(html).toContain(i18nService.t('coworkQuestionWizardSubmit'));
  // 「重试」是把上一条用户消息原样重发 = 整轮工具调用全重跑，不该出现在这个岔路口。
  expect(html).not.toContain(`>${i18nService.t('retry')}<`);
});

test('真渲染：两个形态各自给出对应的主出路，不能写反', () => {
  const contextFull = renderToStaticMarkup(
    <CoworkQuestionWizard
      permission={buildOutputLimitPermission('s1', 'contextFull')}
      onRespond={() => true}
    />,
  );
  expect(contextFull).toContain(i18nService.t('coworkContextOverflowCompactAndContinue'));
  expect(contextFull).not.toContain(`>${i18nService.t('coworkOutputLimitContinue')}<`);

  const truncated = renderToStaticMarkup(
    <CoworkQuestionWizard
      permission={buildOutputLimitPermission('s1', 'replyTruncated')}
      onRespond={() => true}
    />,
  );
  expect(truncated).toContain(i18nService.t('coworkReplyTruncatedCardTitle'));
  // 这一形态不需要整理上下文，所以主出路是「继续」而不是「压缩并继续」。
  expect(truncated).toContain(i18nService.t('coworkOutputLimitContinue'));
  expect(truncated).not.toContain(i18nService.t('coworkContextOverflowCompactAndContinue'));
});

// ── 判卷 ────────────────────────────────────────────────────────────────────
//
// 组件交回来的是**选项文案本身**（answers[问题id] = 用户点的那个 label），所以判卷
// 必须用同一套 i18n 文案比对，不能写死中文。
//
// 认不出来的一律归到主出路 —— 最常走的那条就是「跳过 / 关掉卡片」，见下面第二条。

const answer = (label: string) => ({
  behavior: 'allow' as const,
  updatedInput: { answers: { [OUTPUT_LIMIT_QUESTION_ID]: label } },
});

/** 「跳过 / 关掉卡片」—— CoworkQuestionWizard 的 handleDeny 交上来的就是这个分支。 */
const skip = { behavior: 'deny' as const };

test('resolveOutputLimitChoice：按文案认得出两条出路', () => {
  expect(resolveOutputLimitChoice(
    answer(i18nService.t('coworkContextOverflowCompactAndContinue')),
    'contextFull',
  )).toBe('primary');
  expect(resolveOutputLimitChoice(answer(i18nService.t('coworkOutputLimitNewChat')), 'contextFull'))
    .toBe('newChat');
});

test('resolveOutputLimitChoice：跳过 / 关掉 / 答了别的 → 一律走主出路（默认往前推）', () => {
  // 用户拍板：「他这块回头要是跳过就按照默认继续的来」。这一轮已经终态，用户不表态
  // 就不该把它那么凉在输入框里。
  expect(resolveOutputLimitChoice(skip, 'contextFull'))
    .toBe('primary');
  expect(resolveOutputLimitChoice({ behavior: 'allow' }, 'contextFull')).toBe('primary');
  expect(resolveOutputLimitChoice({ behavior: 'allow', updatedInput: {} }, 'contextFull'))
    .toBe('primary');
  expect(resolveOutputLimitChoice({ behavior: 'allow', updatedInput: { answers: {} } }, 'contextFull'))
    .toBe('primary');
  expect(resolveOutputLimitChoice(
    { behavior: 'allow', updatedInput: { answers: { [OUTPUT_LIMIT_QUESTION_ID]: '随便写的' } } },
    'contextFull',
  )).toBe('primary');
  // 形态与文案必须配对：拿 replyTruncated 的卷子去判 contextFull，认不出主出路 → 也归默认。
  expect(resolveOutputLimitChoice(answer(i18nService.t('coworkOutputLimitContinue')), 'contextFull'))
    .toBe('primary');
});

test('resolveOutputLimitChoice：默认那条永远是「继续做」，不会是「新建对话」', () => {
  // 两个形态都不例外。默认往前推是安全的那条 ——「新建对话」虽然也不销毁任何东西，
  // 但它不会替用户把活接着做完，所以不能当默认。
  expect(resolveOutputLimitChoice(skip, 'contextFull'))
    .not.toBe('newChat');
  expect(resolveOutputLimitChoice(skip, 'replyTruncated'))
    .not.toBe('newChat');
});

// ── 端到端：从转录消息一路到卡片 ─────────────────────────────────────────────
//
// 上面每条各测半截链路（判定层 / 拼装层 / 组件层），这两条把整条接起来
//（resolveActiveCoworkError → resolveOutputLimitPromptMode → 合成 → 渲染），所以它红了
// 就意味着真机上那个槽位也出了问题，不是测试自己的构造有别。

/** 诊断包 b8c1ad37 第 126 条的现场：stopReason=length，引擎原文一个字都没提上下文。 */
const contextFullTurn: CoworkMessage[] = [
  { id: 'u1', type: 'user', content: '需要', timestamp: 1 },
  {
    id: 'e1',
    type: 'system',
    content: '这次对话的内容已经超出模型能处理的长度，模型没有空间生成回复。请新建对话继续。',
    timestamp: 2,
    metadata: {
      error: '这次对话的内容已经超出模型能处理的长度，模型没有空间生成回复。请新建对话继续。',
      errorDetail: {
        model: 'deepseek-v4-pro-0813',
        stopReason: 'length',
        rawErrorMessage: "⚠️ Agent couldn't generate a response. Please try again.",
      },
    },
  },
];

test('端到端 · 窗口写满：转录消息 → 提问卡片是「压缩并继续」', () => {
  const activeError = resolveActiveCoworkError(contextFullTurn);
  expect(activeError).not.toBeNull();
  // 判定层没变（错误条该不该弹、标题怎么起，仍旧归它）—— 变的只是呈现方式。
  expect(activeError?.outputLimitNoSpace).toBe(true);

  const mode = resolveOutputLimitPromptMode(activeError);
  expect(mode).toBe('contextFull');

  const html = renderToStaticMarkup(
    <CoworkQuestionWizard
      permission={buildOutputLimitPermission('s1', mode as 'contextFull')}
      onRespond={() => true}
    />,
  );
  expect(html).toContain(i18nService.t('coworkContextOverflowCompactAndContinue'));
  expect(html).not.toContain(`>${i18nService.t('retry')}<`);
});

test('端到端 · 只是没写完：有可见输出的那一轮 → 提问卡片是「继续」', () => {
  const outputLimitCopy = '模型单次回复达到了输出长度上限，任务没有完成。点「继续」让它接着写。';
  const messages: CoworkMessage[] = [
    { id: 'u1', type: 'user', content: '把离职的人从这个表里删除', timestamp: 1 },
    {
      id: 'e1',
      type: 'system',
      content: outputLimitCopy,
      timestamp: 2,
      // 截图那个现场：技术详情只有 服务商 / 模型 / 停止原因，没有「原始错误」——
      // 引擎没吐出任何可分类的原文，判据全靠 stopReason 这条机器判据。
      metadata: {
        error: outputLimitCopy,
        isError: true,
        errorDetail: {
          provider: 'nextwork-server',
          model: 'qwen3.6-flash',
          stopReason: 'length',
        },
      },
    },
  ];

  const activeError = resolveActiveCoworkError(messages);
  expect(activeError).not.toBeNull();

  const mode = resolveOutputLimitPromptMode(activeError);
  expect(mode).toBe('replyTruncated');

  const html = renderToStaticMarkup(
    <CoworkQuestionWizard
      permission={buildOutputLimitPermission('s1', mode as 'replyTruncated')}
      onRespond={() => true}
    />,
  );
  expect(html).toContain(i18nService.t('coworkReplyTruncatedCardTitle'));
  expect(html).toContain(i18nService.t('coworkOutputLimitContinue'));
});

test('端到端 · 限流这类普通错误不该被提问卡片接管', () => {
  const messages: CoworkMessage[] = [
    { id: 'u1', type: 'user', content: '帮我查一下', timestamp: 1 },
    {
      id: 'e1',
      type: 'system',
      content: '模型响应超时，请稍后重试。',
      timestamp: 2,
      metadata: { error: 'LLM idle timeout', isError: true },
    },
  ];

  const activeError = resolveActiveCoworkError(messages);
  // 无论错误条弹不弹，都不能被误判成输出长度上限 —— 那会把它从错误条挪进提问卡片。
  expect(resolveOutputLimitPromptMode(activeError)).toBeNull();
});

// buildOutputLimitQuestions 是合成物的内芯，上面已从渲染侧间接覆盖；这里直接锁住
// 「两个形态的选项条数一致」，免得以后有人给其中一个形态加第三选项却没加另一个。
test('两个形态的选项都是 2 条', () => {
  expect(buildOutputLimitQuestions('contextFull')[0]?.options).toHaveLength(2);
  expect(buildOutputLimitQuestions('replyTruncated')[0]?.options).toHaveLength(2);
});