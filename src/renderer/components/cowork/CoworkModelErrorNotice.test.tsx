import { readFileSync } from 'node:fs';
import path from 'node:path';

import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import { i18nService } from '../../services/i18n';
import CoworkModelErrorNotice from './CoworkModelErrorNotice';

test('aligns technical detail text with the title and model summary', () => {
  const html = renderToStaticMarkup(
    <CoworkModelErrorNotice title="请求超时" detailLine="test-model" detailText="服务商: test-provider" />,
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
    <CoworkModelErrorNotice title="Error" detailText="Technical details" />,
  );
  expect(html).toContain('class="absolute [&amp;&gt;button:hover]:bg-[#F7CFCF]"');
  expect(html).toContain('text-[#8F5858]');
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

test('不传 onRetry 时不渲染任何按钮（纯告知形态，如模型切换失败）', () => {
  const html = renderToStaticMarkup(<CoworkModelErrorNotice title="模型切换失败" />);

  expect(html).not.toContain(`>${i18nService.t('retry')}<`);
  expect(html).not.toContain(`>${i18nService.t('coworkOutputLimitNewChat')}<`);
});
