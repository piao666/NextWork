import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import { KitReferenceKind } from '../../../shared/kit/constants';
import { i18nService } from '../../services/i18n';
import type { CoworkMessage } from '../../types/cowork';
import type { Skill } from '../../types/skill';
import { PROMPT_KIT_BADGE_CLASS, PROMPT_SKILL_BADGE_CLASS } from '../common/promptContextBadgeStyles';
import UserMessageItem from './UserMessageItem';

const inlineSkill: Skill = {
  id: 'review-skill', skillKey: 'review-skill', name: 'Review skill', description: '',
  enabled: true, isOfficial: false, isBuiltIn: false, updatedAt: 0, prompt: '', skillPath: '',
};

test.each([undefined, 0, 7])('keeps kits, skills and prose in one inline flow with placement %s', (offset) => {
  const html = renderToStaticMarkup(React.createElement(UserMessageItem, {
    message: {
      id: 'inline-capabilities', type: 'user', content: 'Before After', timestamp: 1,
      metadata: {
        skillIds: [inlineSkill.skillKey],
        skillPlacements: offset === undefined ? undefined : [{ skillId: inlineSkill.skillKey, offset }],
        kitReferences: [{ kind: KitReferenceKind.Kit, id: 'review-kit', name: 'Review kit', uri: 'kit://review-kit' }],
      },
    },
    skills: [inlineSkill],
  }));
  const body = html.match(/<div class="cowork-user-message-text[^"]*">([\s\S]*?)<\/div>/)?.[1] ?? '';
  expect(body).toContain('Review kit');
  expect(body).toContain('Review skill');
  expect(body).toContain('Before');
  expect(body).toContain('After');
  expect(body).not.toContain('<div');
  expect(body).toContain(PROMPT_KIT_BADGE_CLASS.replace('align-top', 'align-middle'));
  expect(body).toContain(PROMPT_SKILL_BADGE_CLASS.replace('align-top', 'align-middle'));
  expect(body).toContain('icon-NW_icon_zhuanjiataojian');
  if (offset === 7) {
    expect(body.indexOf('Before')).toBeLessThan(body.indexOf('Review skill'));
    expect(body.indexOf('Review skill')).toBeLessThan(body.indexOf('After'));
  }
});

// 必须显式标注：抽成变量后 `type: 'user'` 会被拓宽成 `string`，
// 失去内联字面量拿到的上下文窄化（同名坑见 main-process-typecheck-gotcha）。
const RESEND_MESSAGE: CoworkMessage = { id: 'user-2', type: 'user', content: '查询下明日天气', timestamp: 1 };

test('reveals metadata only from the bubble, visible actions, or keyboard navigation', () => {
  const html = renderToStaticMarkup(React.createElement(UserMessageItem, {
    message: { id: 'user-1', type: 'user', content: '测试消息', timestamp: 1 },
    skills: [],
    onReEdit: () => undefined,
  }));

  expect(html).toContain('peer/user-bubble cowork-user-message-bubble w-fit');
  expect(html).not.toContain('group/user-message');
  expect(html).not.toContain('focus-within');
  expect(html).not.toContain('tabindex="0"');
  const metadata = html.match(/<div class="[^"]*peer-hover\/user-bubble:opacity-100[^"]*">/)?.[0];
  expect(metadata).toContain('w-fit max-w-full');
  expect(metadata).not.toMatch(/\sw-full\s/);
  expect(metadata).toContain('opacity-0 pointer-events-none');
  expect(metadata).toContain('peer-hover/user-bubble:pointer-events-auto');
  expect(metadata).toContain('hover:opacity-100 hover:pointer-events-auto');
  expect(metadata).toContain('has-[:focus-visible]:opacity-100');
  expect(metadata).toContain('pt-0.5');
  expect(html).toContain('cowork-user-message-time');
  const actions = html.match(/<button\b[^>]*>/g) ?? [];
  expect(actions).toHaveLength(2);
  for (const action of actions) {
    expect(action).not.toContain('tabindex="-1"');
  }
});

// 「重新发送」是 2026-10-14 客户现场补的入口：会话尾部是正常回答时界面上
// 本来一个重跑按钮都没有（错误条不出现、铅笔只回填输入框）。它必须只在
// 调用方传了 onResend 时出现 —— 忙时/远端托管会话由调用方置空。
test('renders the resend action only when the caller provides onResend', () => {
  const withoutResend = renderToStaticMarkup(React.createElement(UserMessageItem, {
    message: RESEND_MESSAGE,
    skills: [],
    onReEdit: () => undefined,
  }));
  expect(withoutResend.match(/<button\b[^>]*>/g) ?? []).toHaveLength(2);
  expect(withoutResend).not.toContain(i18nService.t('coworkResend'));

  const withResend = renderToStaticMarkup(React.createElement(UserMessageItem, {
    message: RESEND_MESSAGE,
    skills: [],
    onReEdit: () => undefined,
    onResend: () => undefined,
  }));
  const actions = withResend.match(/<button\b[^>]*>/g) ?? [];
  expect(actions).toHaveLength(3);
  // 按钮靠 title/aria-label 自述，图标本身没有可读文本。
  const resendLabel = i18nService.t('coworkResend');
  expect(resendLabel.length).toBeGreaterThan(0);
  const resendAction = actions.find((action) => action.includes(resendLabel));
  expect(resendAction).toBeDefined();
  expect(resendAction).toContain('aria-label');
  expect(withResend).toContain('cowork-user-message-time');
  expect(withResend.match(/text-\[#6B6B6B\] dark:text-secondary/g)).toHaveLength(3);
});

// 2026-11-26 用户截图：两条用户消息相邻（中间那轮没有可见的助手回复）时，
// 绝对定位的悬停操作行伸进下一条气泡顶部被盖住。本轮无助手块时调用方传
// reserveActionRow，底部留出不小于操作行高度的空间；默认仍是紧凑的 py-2。
test('reserves bottom space for the absolute action row only when asked', () => {
  const rootClass = (html: string) => html.match(/^<div class="([^"]*)"/)?.[1] ?? '';

  const compact = renderToStaticMarkup(React.createElement(UserMessageItem, {
    message: RESEND_MESSAGE,
    skills: [],
  }));
  expect(rootClass(compact)).toMatch(/(^|\s)py-2(\s|$)/);
  expect(rootClass(compact)).not.toContain('pb-8');

  const reserved = renderToStaticMarkup(React.createElement(UserMessageItem, {
    message: RESEND_MESSAGE,
    skills: [],
    reserveActionRow: true,
  }));
  expect(rootClass(reserved)).toContain('pt-2 pb-8');
  expect(rootClass(reserved)).not.toMatch(/(^|\s)py-2(\s|$)/);
  // 操作行仍是绝对定位，不悬停时不额外占位的设计不变。
  expect(reserved).toContain('absolute right-0 top-full');
});
