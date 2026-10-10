import { readFileSync } from 'node:fs';
import path from 'node:path';

import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import { i18nService } from '../../services/i18n';
import type { CoworkMessage } from '../../types/cowork';
import { resolveActiveCoworkError } from './coworkActiveError';
import CoworkModelErrorNotice from './CoworkModelErrorNotice';

test('aligns technical detail text with the title and model summary', () => {
  const html = renderToStaticMarkup(
    <CoworkModelErrorNotice title="请求超时" detailLine="test-model" detailText="服务商: test-provider" />,
  );

  expect(html).toContain('flex items-start gap-2');
  expect(html).toContain('flex h-6 w-4 shrink-0 items-center');
  expect(html).toContain('margin-left:14px');
  expect(html).toContain('padding:8px 24px 8px 10px');
  expect(html).toContain('background:#FCEDED');
  expect(html).toContain('服务商: test-provider');
});

test('extends the error background underneath the composer rounded corners', () => {
  const html = renderToStaticMarkup(<CoworkModelErrorNotice title="请求超时" />);
  expect(html).toContain('class="-mb-4"');
  expect(html).toContain('border-radius:16px 16px 0px 0px');
  expect(html).toContain('background:#FFF6F6');
  expect(html).toContain('padding:16px 24px 28px');
  expect(html).not.toContain('mb-[3px]');
});

test('leaves 3px below expanded details after the 16px composer overlap', () => {
  const source = readFileSync(path.resolve('src/renderer/components/cowork/CoworkModelErrorNotice.tsx'), 'utf8');
  expect(source).toContain("padding: detailExpanded ? '16px 24px 19px' : '16px 24px 28px'");
});

// 输出上限（stopReason=length）是「按钮恒为重试」的唯一例外（2026-10-08 拍板那条
// 决定，2026-10-10 开的定点口子）：重试会把上一条用户消息原样重发（整轮工具调用
// 全重跑），而用户想要的只是接着做。这两条把「传了就换按钮 / 不传照旧」钉住 ——
// 调用方 CoworkSessionDetail 正是按 activeError.outputLimitStopped 决定传哪个的。

test('输出上限：传了 onContinue 就换成「新建对话 + 继续」，不再有「重试」', () => {
  const html = renderToStaticMarkup(
    <CoworkModelErrorNotice title="已超出输出长度上限" onContinue={() => {}} onNewChat={() => {}} />,
  );

  expect(html).toContain(i18nService.t('coworkOutputLimitContinue'));
  expect(html).toContain(i18nService.t('coworkOutputLimitNewChat'));
  expect(html).not.toContain(i18nService.t('retry'));
  // 次按钮是同色描边、透明底 —— 与主按钮的红底区分开（两个都是红底就看不出主次）
  expect(html).toContain('#E3C9C9');
});

test('没传 onContinue 时照旧只有「重试」，两个新按钮都不出现', () => {
  const html = renderToStaticMarkup(
    <CoworkModelErrorNotice title="请求超时" onRetry={() => {}} />,
  );

  expect(html).toContain(i18nService.t('retry'));
  expect(html).not.toContain(i18nService.t('coworkOutputLimitContinue'));
  expect(html).not.toContain(i18nService.t('coworkOutputLimitNewChat'));
});

/**
 * 上面两条各自只测了半条链路（判据层 / 组件层），这条把两半接起来 —— 而且刻意
 * **照抄 CoworkSessionDetail 渲染错误条的那段 JSX**（含 outputLimitStopped /
 * outputLimitNoSpace 的三元分支），所以它红就意味着真机上那条错误条也出了问题，
 * 不是测试自己的构造有别。
 *
 * 覆盖的是 2026-10-10 那次改动的完整意图：stopReason=length 的一轮，用户看到的
 * 应该是「模型单次回复达到了输出长度上限…」+「继续 / 新建对话」，而**不是**「重试」。
 * 顺带钉住一个当天才修掉的坑：这条错误消息此前会被 hasNamedCause 判成「引擎说不出
 * 原因」整组吞掉，错误条根本不弹（详见 coworkActiveError 的 hasNamedCause）。
 *
 * 同一天晚些时候补的上下文写满那条形态见下一组用例。
 */
test('输出上限：从转录消息一路到错误条，文案与「继续 / 新建对话」一次到位', () => {
  const outputLimitCopy = '模型单次回复达到了输出长度上限，任务没有完成。点「继续」让它接着写。';
  const messages: CoworkMessage[] = [
    { id: 'u1', type: 'user', content: '把离职的人从这个表里删除', timestamp: 1 },
    {
      id: 'e1',
      type: 'system',
      content: outputLimitCopy,
      timestamp: 2,
      // 截图那个现场：技术详情只有 服务商 / 模型 / 停止原因，没有「原始错误」——
      // 引擎没吐出任何可分类的原文，弹条全靠 stopReason 这条机器判据。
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

  const html = renderToStaticMarkup(
    <CoworkModelErrorNotice
      title={activeError?.title ?? ''}
      detailLine={activeError?.detailLine}
      detailText={activeError?.detailText}
      {...(activeError?.outputLimitNoSpace
        ? { onNewChat: () => {} }
        : activeError?.outputLimitStopped
          ? { onContinue: () => {}, onNewChat: () => {} }
          : { onRetry: () => {}, retryDisabled: !activeError?.retryPrompt })}
    />,
  );

  // 标题：主进程落库的那句判词原样透出（首句与旧文案相同，动作部分已精简）
  expect(html).toContain('模型单次回复达到了输出长度上限，任务没有完成');
  // 两个按钮：继续（主）+ 新建对话（次）
  expect(html).toContain(i18nService.t('coworkOutputLimitContinue'));
  expect(html).toContain(i18nService.t('coworkOutputLimitNewChat'));
  // 重试不该出现 —— 这一轮的重点就是它
  expect(html).not.toContain(i18nService.t('retry'));
});

// ── 上下文窗口写满：只给「新建对话」，不给「继续」 ────────────────────────────
//
// 同样是 stopReason=length，但引擎这一轮**一个字都没吐出来**（原文
// "Agent couldn't generate a response."）。真身是上下文把窗口撑满、输出额度被夹到
// 1 个 token（诊断包 b8c1ad37：estimatedInput=200670 / effectiveContext=200000 →
// clamp_max_tokens output=1），点「继续」发出去的还是那份上下文，必然原地再撞一次。
// 所以这一形态**故意不给「继续」**：给了就是一个点了没用的按钮。

test('上下文写满：只传 onNewChat 时「新建对话」升为主按钮，没有「继续」', () => {
  const html = renderToStaticMarkup(
    <CoworkModelErrorNotice title="这次对话的内容已经超出模型能处理的长度" onNewChat={() => {}} />,
  );

  expect(html).toContain(i18nService.t('coworkOutputLimitNewChat'));
  expect(html).not.toContain(`>${i18nService.t('coworkOutputLimitContinue')}<`);
  expect(html).not.toContain(`>${i18nService.t('retry')}<`);
  // 主按钮样式：红底白字。次按钮那套描边（#E3C9C9）不能出现 —— 它是唯一出路，
  // 不该被降级成次要动作。
  expect(html).toContain('#8F5858');
  expect(html).not.toContain('#E3C9C9');
});

test('上下文写满：从转录消息一路到错误条，只有一个「新建对话」', () => {
  const noSpaceCopy =
    '这次对话的内容已经超出模型能处理的长度，模型没有空间生成回复。请新建对话继续。';
  const messages: CoworkMessage[] = [
    { id: 'u1', type: 'user', content: '需要', timestamp: 1 },
    {
      id: 'e1',
      type: 'system',
      content: noSpaceCopy,
      timestamp: 2,
      // 诊断包 b8c1ad37 第 126 条的原始 metadata：stopReason=length 加一句
      // 引擎原文，一个字都没提到上下文 —— 判据全靠这两项。
      metadata: {
        error: noSpaceCopy,
        errorDetail: {
          model: 'deepseek-v4-pro-0813',
          stopReason: 'length',
          rawErrorMessage: "⚠️ Agent couldn't generate a response. Please try again.",
        },
      },
    },
  ];

  const activeError = resolveActiveCoworkError(messages);
  expect(activeError).not.toBeNull();
  expect(activeError?.outputLimitNoSpace).toBe(true);

  const html = renderToStaticMarkup(
    <CoworkModelErrorNotice
      title={activeError?.title ?? ''}
      detailLine={activeError?.detailLine}
      detailText={activeError?.detailText}
      {...(activeError?.outputLimitNoSpace
        ? { onNewChat: () => {} }
        : activeError?.outputLimitStopped
          ? { onContinue: () => {}, onNewChat: () => {} }
          : { onRetry: () => {}, retryDisabled: !activeError?.retryPrompt })}
    />,
  );

  expect(html).toContain('这次对话的内容已经超出模型能处理的长度');
  expect(html).toContain(i18nService.t('coworkOutputLimitNewChat'));
  // 「继续」按钮不能出现。判据要卡在标签之间（`>继续<`），不能拿裸词比 ——
  // 标题正文「…请新建对话继续。」本身就带「继续」两个字。
  expect(html).not.toContain(`>${i18nService.t('coworkOutputLimitContinue')}<`);
  expect(html).not.toContain(`>${i18nService.t('retry')}<`);
});
