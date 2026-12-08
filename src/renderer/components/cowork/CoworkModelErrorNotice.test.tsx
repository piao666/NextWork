import { readFileSync } from 'node:fs';
import path from 'node:path';

import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import { CoworkErrorI18nKey } from '../../../common/coworkErrorClassify';
import { i18nService } from '../../services/i18n';
import CoworkModelErrorNotice from './CoworkModelErrorNotice';

test('aligns technical detail text with the title and model summary', () => {
  const html = renderToStaticMarkup(
    <CoworkModelErrorNotice title="请求超时" detailLine="test-model" detailText="服务商: test-provider" onRetry={() => {}} />,
  );

  expect(html).toContain('flex items-start gap-2');
  expect(html).toContain('flex h-6 w-4 shrink-0 items-center');
  expect(html).toContain('margin-left:14px');
  expect(html).toContain('padding:8px 24px 4px 10px');
  expect(html).toContain('max-height:88px');
  expect(html).not.toMatch(/(?:style="|;)height:88px/);
  expect(html).toContain('background:#FCEDED');
  expect(html).toContain('服务商: test-provider');
});

test('uses the requested hover background only for the technical detail copy button', () => {
  const html = renderToStaticMarkup(
    <CoworkModelErrorNotice title="Error" detailText="Technical details" onRetry={() => {}} />,
  );
  expect(html).toContain('class="absolute [&amp;&gt;button:hover]:bg-[#F7CFCF]"');
  expect(html).toContain('text-[#8F5858]');
});

test('extends the error background underneath the composer rounded corners', () => {
  const html = renderToStaticMarkup(<CoworkModelErrorNotice title="请求超时" onRetry={() => {}} />);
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

/**
 * 错误条上**只有「重试」**。
 *
 * 2026-10-08 用户拍板「永远都是重试」；2026-10-10 白天对 stopReason=length 开过一个
 * 定点例外（换成「继续 / 新建对话」），当天就被用户收回 —— 输出长度上限的两种形态
 * 都改走输入框槽位的提问卡片（见 outputLimitPrompt 与它的测试），错误条这边一行没留。
 * 理由是用户那句「我们不属于报错，是上下文交互提醒」。
 *
 * 这条把「加不回来」钉住：标题喂的就是那句输出上限判词，按钮区仍必须只有「重试」。
 * 判据卡在标签之间（`>继续<`），不能拿裸词比 —— 标题正文里本来就有「继续」两字。
 */
test('输出长度上限的按钮已下线：错误条只剩「重试」', () => {
  const outputLimitCopy = '模型单次回复达到了输出长度上限，任务没有完成。点「继续」让它接着写。';
  const html = renderToStaticMarkup(
    <CoworkModelErrorNotice title={outputLimitCopy} onRetry={() => {}} />,
  );

  expect(html).toContain(i18nService.t('retry'));
  expect(html).not.toContain(`>${i18nService.t('coworkOutputLimitContinue')}<`);
  expect(html).not.toContain(`>${i18nService.t('coworkOutputLimitNewChat')}<`);
});

/**
 * 「warning 组件必须要有重试按钮」（2026-12-08 用户拍板）。
 *
 * 此前组件有两种形态：带重试 / 不带重试（纯告知，如模型切换失败）。而「不带」正是按钮
 * 反复消失的口子 —— 2026-12-08 09:10 的提交 e673f024d 借它把模型响应超时 / 网络中断的
 * 按钮摘掉，线上 1.2.3 里超时后输入框上方只剩一句「稍后再试，或更换其他模型」和一块
 * 空白，用户问「我的 warning 组件原来自带的重试按钮没了？」。
 *
 * 这条把「按钮恒在」钉住，用的正是线上那个标题：哪怕这条报错没有可重发的上一条消息，
 * 按钮也必须在。哪种报错点下去做什么由调用方决定，不再靠摘掉按钮来表达。
 */
test('模型响应超时这类纯告知的 warning 上也有「重试」按钮', () => {
  const html = renderToStaticMarkup(
    <CoworkModelErrorNotice
      title={i18nService.t(CoworkErrorI18nKey.ModelResponseTimeoutNotice)}
      detailText="raw error"
      onRetry={() => {}}
    />,
  );

  expect(html).toContain('模型响应超时，稍后再试，或更换其他模型。');
  expect(html).toContain(`>${i18nService.t('retry')}<`);
  expect(html).not.toContain(`>${i18nService.t('coworkOutputLimitNewChat')}<`);
});

/**
 * 错误条上的「重试」**没有禁用态**。
 *
 * 2026-10-27 用户现场：限流（429，「访问流量太密集啦」）之后按钮被置灰，用户稍后想
 * 自己重试也点不动 —— 这是这一轮唯一的人工出口，置灰等于把它藏掉。原 `retryDisabled`
 * prop（判据是「尾部错误前面没有可重发的 user 消息」）已整条删除，别再装回来。
 */
test('错误条按钮没有禁用态（不再有 retryDisabled）', () => {
  const html = renderToStaticMarkup(
    <CoworkModelErrorNotice title="访问流量太密集啦" onRetry={() => {}} />,
  );

  expect(html).toContain(`>${i18nService.t('retry')}<`);
  expect(html).not.toContain('disabled');
  expect(html).not.toContain('cursor-not-allowed');

  const source = readFileSync(path.resolve('src/renderer/components/cowork/CoworkModelErrorNotice.tsx'), 'utf8');
  expect(source).not.toContain('retryDisabled');
});

/**
 * 内容审核拦下的那一轮**也照常给重试**。
 *
 * 2026-10-21 曾按 `activeError.contentFiltered` 传 undefined 把按钮整条摘掉；
 * 2026-10-27 用户推翻：提示文案自己就写着「请调整相关内容后重新发送」，点不点由用户
 * 判断，界面不再替他把出口拿掉。扫的是 JSX 里的判据形态，注释里正当提到 contentFiltered
 * 不算。
 */
test('内容审核错误不再按 contentFiltered 摘掉重试按钮', () => {
  const source = readFileSync(path.resolve('src/renderer/components/cowork/CoworkSessionDetail.tsx'), 'utf8');
  expect(source).not.toMatch(/activeError\.contentFiltered\s*\?/);
});

/**
 * 余额不足的错误条上，按钮文案也**就是「重试」**。
 *
 * 2026-10-21 用户拍板（原话：「不是稍后重试，就是重试」）：这类错误不给「稍后重试」
 * 之类的变体说法，按钮与别的错误一字不差 —— 具体做什么由调用方决定（定时任务轮是
 * 重跑那个任务，见 errorBarCronJobId），组件这边只有一个词。
 */
test('余额不足的错误条上按钮文案就是「重试」', () => {
  const html = renderToStaticMarkup(
    <CoworkModelErrorNotice
      title={i18nService.t('coworkErrorEnterpriseInsufficientBalance')}
      detailText="原始错误: HTTP 403: 用户额度不足, 剩余额度: ¥0.000000"
      onRetry={() => {}}
    />,
  );

  expect(html).toContain(`>${i18nService.t('retry')}<`);
  expect(html).not.toContain('稍后重试');
});

/**
 * 「按会话/按错误换按钮文案」的口子已删除，钉住别再装回来。
 *
 * 定时任务会话曾经传 `retryLabel` 把按钮写成「重新运行该任务」（1.0.4 包里的样子），
 * 2026-10-19 先把值统一成「重试」，2026-10-21 用户拍板连这个**槽位**一起删掉 ——
 * 文案不许按场景分叉，动作差异（重跑 job）留在 CoworkSessionDetail 的 errorBarCronJobId。
 *
 * 扫的是 JSX 传参形态（`retryLabel={`）而不是裸词：那两处的注释里正当地提到了这个
 * 已删的 prop，拿裸词比会误报。
 */
test('按场景换按钮文案的口子已删除（retryLabel / 定时任务专用文案）', () => {
  const jsxPropUsage = /retryLabel\s*=\s*\{/;
  for (const relative of [
    'src/renderer/components/cowork/CoworkSessionDetail.tsx',
    'src/renderer/components/cowork/CoworkModelErrorNotice.tsx',
  ]) {
    const source = readFileSync(path.resolve(relative), 'utf8');
    expect(source, `${relative} 又在按场景给按钮换文案了`).not.toMatch(jsxPropUsage);
  }

  // 文案表里的定时任务专用条目也一并删了：留着一个没人用的 key，下次就会被顺手接回去。
  const rendererI18n = readFileSync(path.resolve('src/renderer/services/i18n.ts'), 'utf8');
  expect(rendererI18n).not.toMatch(/coworkErrorRerunScheduledTask\s*:/);
});
