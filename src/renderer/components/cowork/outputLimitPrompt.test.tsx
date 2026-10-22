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
 * 2026-10-12 补第三种形态（`compactionFailed`：引擎的自动整理没能腾出空间）—— 它回答
 * 的是同一个问题「这段对话装不下了怎么办」，所以并到同一个槽位。守的东西一样：①形态与
 * 出路不能写反；②合成出来的东西**真的能被那套组件吃下去**。后半条用
 * `parseQuestionItems` 加真渲染来守，光断言「我拼了个对象」没有意义。
 *
 * ⚠️ 第三种形态 2026-10-15 当天摘过又装回：摘的时候记的是用户那句「按照普通报错显示」，
 * 当天用户澄清那句被读反了 ——「要弹，我之前描述的有问题，这块本身是跟 agent 进行的
 * 交互功能，进行拆分用的。我是说对话过程中的上下文压缩失败的报错**要处理**懂么」。
 * 所以下面那条判定用例照旧断言 `compactionFailed`（一度断言过 null）。
 */

// ── 形态判定 ────────────────────────────────────────────────────────────────
//
// outputLimitNoSpace 是 outputLimitStopped 的**子集**（两者都要求 stopReason=length），
// 所以顺序不能颠倒 —— 先判前者才不会把「窗口写满」当成「没写完」，它俩的出路相反：
// 一个要先整理上下文，一个直接接着写。

test('resolveOutputLimitPromptMode：窗口写满 → contextFull', () => {
  expect(resolveOutputLimitPromptMode({
    outputLimitNoSpace: true,
    outputLimitStopped: true,
    contextOverflow: false,
  })).toBe('contextFull');
});

test('resolveOutputLimitPromptMode：只是没写完 → replyTruncated', () => {
  expect(resolveOutputLimitPromptMode({
    outputLimitNoSpace: false,
    outputLimitStopped: true,
    contextOverflow: false,
  })).toBe('replyTruncated');
});

test('resolveOutputLimitPromptMode：自动整理失败 → compactionFailed（要弹卡片）', () => {
  // 2026-10-15 当天这条一度断言 null（口径「按照普通报错显示」，见本文件头的说明），
  // 同一天恢复 —— 用户澄清那句话被读反了：「要弹，我之前描述的有问题，这块本身是跟
  // agent 进行的交互功能，进行拆分用的。我是说对话过程中的上下文压缩失败的报错**要处理**
  // 懂么」。所谓「处理」= 别把引擎的技术判词直接摆给用户，用这张现成卡片接住它。
  // 判据一个字没动：仍然是 isContextOverflowMessage 认出来的那个字段。
  expect(resolveOutputLimitPromptMode({
    outputLimitNoSpace: false,
    outputLimitStopped: false,
    contextOverflow: true,
  })).toBe('compactionFailed');
});

test('resolveOutputLimitPromptMode：三种都不是（含没有活动错误）→ null，照旧走错误条', () => {
  expect(resolveOutputLimitPromptMode({
    outputLimitNoSpace: false,
    outputLimitStopped: false,
    contextOverflow: false,
  })).toBeNull();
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
  // 必须允许空答案：组件里 `hasAnswer` 对 optional 的题直接放行，这是「点跳过不再被
  // 拦成『还有题目未作答』」的充分条件（2026-10-15 用户报障）。
  expect(items[0]?.optional).toBe(true);
});

test('跳过（空答案）落回默认主出路，不会被当成「答了别的」', () => {
  // 跳过的回执形状：behavior=allow，但一个答案都没带（卡片上没勾任何选项）。
  // 三条出路里 default 必须是 primary —— 用户点「跳过」的意思就是「你按默认来」。
  const empty = { behavior: 'allow' as const, updatedInput: { answers: {} } };
  for (const mode of ['contextFull', 'replyTruncated', 'compactionFailed'] as const) {
    expect(resolveOutputLimitChoice(empty, mode)).toBe('primary');
  }
  // 认不出的答复（答了别的）同样落 primary —— 两条出路里「继续做」永远是安全的那条。
  expect(
    resolveOutputLimitChoice(
      { behavior: 'allow', updatedInput: { answers: { [OUTPUT_LIMIT_QUESTION_ID]: '随便写的' } } },
      'contextFull',
    ),
  ).toBe('primary');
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

test('真渲染：三个形态各自给出对应的主出路，不能写反', () => {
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

  // 第三形态：题面换成「自动整理没成功」那套，主出路与 contextFull 同一条（先整理）——
  // 手动整理与自动整理不是同一个触发时机，再试一次有意义。
  const compactionFailed = renderToStaticMarkup(
    <CoworkQuestionWizard
      permission={buildOutputLimitPermission('s1', 'compactionFailed')}
      onRespond={() => true}
    />,
  );
  expect(compactionFailed).toContain(i18nService.t('coworkCompactionFailedCardTitle'));
  expect(compactionFailed).toContain(i18nService.t('coworkContextOverflowCompactAndContinue'));
  expect(compactionFailed).not.toContain(`>${i18nService.t('coworkOutputLimitContinue')}<`);
  // 题面不能跟 contextFull 撞车 —— 撞了就说明有人只加了一种形态的文案，卡片在自说自话。
  expect(compactionFailed).not.toContain(i18nService.t('coworkContextOverflowCardTitle'));
});

// ── 判卷 ────────────────────────────────────────────────────────────────────
//
// 组件交回来的是**选项文案本身**（answers[问题id] = 用户点的那个 label），所以判卷
// 必须用同一套 i18n 文案比对，不能写死中文。

const answer = (label: string) => ({
  behavior: 'allow' as const,
  updatedInput: { answers: { [OUTPUT_LIMIT_QUESTION_ID]: label } },
});

/** 「关掉卡片」—— CoworkQuestionWizard 的 handleDeny（右上角 ❌）交上来的就是这个分支。 */
const close = { behavior: 'deny' as const };

test('resolveOutputLimitChoice：按文案认得出两条出路', () => {
  expect(resolveOutputLimitChoice(
    answer(i18nService.t('coworkContextOverflowCompactAndContinue')),
    'contextFull',
  )).toBe('primary');
  expect(resolveOutputLimitChoice(answer(i18nService.t('coworkOutputLimitNewChat')), 'contextFull'))
    .toBe('newChat');
});

test('resolveOutputLimitChoice：关掉卡片（❌）→ dismiss，既不压缩也不续写', () => {
  // 2026-10-12 用户拍板：「点击关闭的时候不要压缩」。这条推翻了 2026-10-10 那次
  //「跳过 / 关掉一律按主出路来」—— 那次让 ❌ 变成静默替用户选了第一条（点下去在跑
  // 压缩，用户毫无预期）。三个形态都不例外。
  expect(resolveOutputLimitChoice(close, 'contextFull')).toBe('dismiss');
  expect(resolveOutputLimitChoice(close, 'replyTruncated')).toBe('dismiss');
  expect(resolveOutputLimitChoice(close, 'compactionFailed')).toBe('dismiss');
});

test('resolveOutputLimitChoice：❌ 绝不会被当成「继续」或「新建对话」', () => {
  for (const mode of ['contextFull', 'replyTruncated', 'compactionFailed'] as const) {
    expect(resolveOutputLimitChoice(close, mode)).not.toBe('primary');
    expect(resolveOutputLimitChoice(close, mode)).not.toBe('newChat');
  }
});

test('resolveOutputLimitChoice：提交了但认不出答案 → 走主出路（默认往前推）', () => {
  // 与 ❌ 不同：这是用户**提交**了一份没对上的答复，不是放弃这轮，往前推比停在
  // 原地更符合预期。注意空答复（没勾选项就点提交）也是这个形态 —— 组件侧会先被
  // 本地自查拦下（「还有题目未作答…」），拦不住时这里兜底。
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

/**
 * 诊断包 698a3a45 第 444 条的现场：上下文溢出，引擎的**自动**整理也没能救回来。
 * 引擎原文落在 `errorDetail.rawErrorMessage`；content 与 `metadata.error` 用的是当时
 * 主进程落库的那句兜底文案 —— 这里**照原样保留**，顺便守住「这条现场不靠文案认」：
 * 文案 2026-10-15 改过一版又改回来，判据始终是引擎原文与 `metadata.errorKey`
 *（见 coworkActiveError 的 isContextOverflowMessage）。
 *
 * 撑爆窗口的是前面那 445 条消息（五个大素材），跟模型一点关系都没有，可当时用户看到的
 * 感受就是「模型请求失败」。2026-10-15 这句感受一度被当成正解 —— 文案改成与
 * ModelRequestFailed 一字不差、提问卡片一并摘掉；**当天恢复**：用户澄清那句被读反了，
 *「要弹，我之前描述的有问题……我是说对话过程中的上下文压缩失败的报错要处理懂么」。
 */
const compactionFailedTurn: CoworkMessage[] = [
  { id: 'u1', type: 'user', content: '生成一份 30 页以上的 Word 报告', timestamp: 1 },
  {
    id: 'e1',
    type: 'system',
    content: '模型请求失败。可以点「重试」把这条消息再发一次；如果反复失败，展开「技术详情」看看具体原因。',
    timestamp: 2,
    metadata: {
      error: '模型请求失败。可以点「重试」把这条消息再发一次；如果反复失败，展开「技术详情」看看具体原因。',
      errorDetail: {
        model: 'deepseek-v4-pro-0813',
        rawErrorMessage: '⚠️ Auto-compaction could not recover this turn. I kept this conversation'
          + ' mapped to the current session. Please try again, use /compact, or use /new to start'
          + ' a fresh session.\n\nTry starting a fresh session or using a model with a larger'
          + ' context window.',
      },
    },
  },
];

test('端到端 · 自动整理失败：转录消息 → 提问卡片是「压缩并继续」', () => {
  const activeError = resolveActiveCoworkError(compactionFailedTurn);
  expect(activeError).not.toBeNull();
  // 判据本身一个字没动：仍旧认得出「这是引擎的自动整理没救回来」。
  expect(activeError?.contextOverflow).toBe(true);
  // 它不是输出长度上限那两形态：引擎连 stopReason 都没给，判据全在那句原文上。
  expect(activeError?.outputLimitStopped).toBe(false);
  expect(activeError?.outputLimitNoSpace).toBe(false);

  const mode = resolveOutputLimitPromptMode(activeError);
  expect(mode).toBe('compactionFailed');

  const html = renderToStaticMarkup(
    <CoworkQuestionWizard
      permission={buildOutputLimitPermission('s1', mode as 'compactionFailed')}
      onRespond={() => true}
    />,
  );
  // 题面先承认「自动整理没成」，主出路仍与 contextFull 同一条：自动整理过的再手动整理
  // 一次有意义（触发时机不同、这时用户已经知道发生了什么）。
  expect(html).toContain(i18nService.t('coworkCompactionFailedCardTitle'));
  expect(html).toContain(i18nService.t('coworkContextOverflowCompactAndContinue'));
  expect(html).toContain(i18nService.t('coworkOutputLimitNewChat'));
  // 这一形态同样**不给「重试」**：原样重发 = 那份顶穿窗口的历史再走一遍，必然再撞。
  expect(html).not.toContain(`>${i18nService.t('retry')}<`);
});

test('端到端 · 限流这类普通错误不该被提问卡片接管', () => {
  const messages: CoworkMessage[] = [
    { id: 'u1', type: 'user', content: '帮我查一下', timestamp: 1 },
    {
      id: 'e1',
      type: 'system',
      content: '模型响应超时，请稍后重试，或更换模型。',
      timestamp: 2,
      metadata: { error: 'LLM idle timeout', isError: true },
    },
  ];

  const activeError = resolveActiveCoworkError(messages);
  // 无论错误条弹不弹，都不能被误判成「这段对话装不下」的任何一种形态 ——
  // 那会把它从错误条挪进提问卡片，而它该走的是重试。
  expect(resolveOutputLimitPromptMode(activeError)).toBeNull();
});

// buildOutputLimitQuestions 是合成物的内芯，上面已从渲染侧间接覆盖；这里直接锁住
// 「三个形态的选项条数一致」，免得以后有人给其中一个形态加第三选项却没加另一个。
test('三个形态的选项都是 2 条', () => {
  expect(buildOutputLimitQuestions('contextFull')[0]?.options).toHaveLength(2);
  expect(buildOutputLimitQuestions('replyTruncated')[0]?.options).toHaveLength(2);
  expect(buildOutputLimitQuestions('compactionFailed')[0]?.options).toHaveLength(2);
});