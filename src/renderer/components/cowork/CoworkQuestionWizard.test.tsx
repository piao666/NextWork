import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import type { CoworkPermissionRequest } from '../../types/cowork';
import CoworkQuestionWizard from './CoworkQuestionWizard';

// i18n 返回 key 本身，断言就能直接盯住用了哪几个文案槽位。
vi.mock('../../services/i18n', () => ({ i18nService: { t: (key: string) => key } }));

const buildPermission = (questions: unknown[]): CoworkPermissionRequest => ({
  sessionId: 'session-1',
  toolName: ASK_USER_QUESTION_TOOL_NAME,
  requestId: 'req-1',
  toolInput: { questions },
});

const MULTI_STEP_QUESTIONS = [
  {
    question: '选哪种认证方式？',
    title: '确认登录方式',
    options: [
      { label: '手机号验证码', description: '最快，适合个人用户' },
      { label: '邮箱密码' },
    ],
  },
  {
    question: '要不要记住登录状态？',
    options: [{ label: '记住 7 天' }, { label: '每次重新登录' }],
  },
];

const SINGLE_QUESTION = [
  {
    question: '确认用 banana-2 生成这张图？',
    subtitle: '当前模型：banana-2',
    options: [{ label: '确认生成', description: '高清一档，出图约 20 秒' }],
  },
];

describe('CoworkQuestionWizard（输入框槽位的提问卡片）', () => {
  test('内联渲染，不带浮层遮罩 —— 它占的是输入框的位置', () => {
    const html = renderToStaticMarkup(
      <CoworkQuestionWizard permission={buildPermission(SINGLE_QUESTION)} onRespond={() => {}} />,
    );
    // 关键约束：一旦谁把它改回弹窗，这两条会立刻失败。
    expect(html).not.toContain('modal-backdrop');
    expect(html).not.toContain('fixed inset-0');
  });

  test('挂在会话搜索的排除名单里，且自带高度上限（横向列宽由槽位提供）', () => {
    const html = renderToStaticMarkup(
      <CoworkQuestionWizard permission={buildPermission(SINGLE_QUESTION)} onRespond={() => {}} />,
    );
    expect(html).toContain('data-cowork-search-exclude="true"');
    // 列宽（max-w-[760px]）改由输入框槽位的容器提供，组件不再自带；
    // 但高度上限必须自带 —— 输入框槽位是 shrink-0，不可滚，内容会顶穿视口。
    expect(html).not.toContain('max-w-[760px]');
    expect(html).toContain('max-h-[min(60vh,420px)]');
  });

  test('选项带序号与右侧箭头，题干与说明都在', () => {
    const html = renderToStaticMarkup(
      <CoworkQuestionWizard permission={buildPermission(SINGLE_QUESTION)} onRespond={() => {}} />,
    );
    expect(html).toContain('确认用 banana-2 生成这张图？');
    expect(html).toContain('当前模型：banana-2');
    expect(html).toContain('确认生成');
    expect(html).toContain('高清一档，出图约 20 秒');
  });

  test('多步提问显示 n/N，跳过与提交都在（末步的跳过等同按已有答案交卷）', () => {
    const html = renderToStaticMarkup(
      <CoworkQuestionWizard permission={buildPermission(MULTI_STEP_QUESTIONS)} onRespond={() => {}} />,
    );
    // 斜杠字形自带左右留白，进度单独包一层收掉，静态标记因此是
    // 1<span class="-mx-0.5">/</span>2 而不是 '1 / 2'。
    expect(html).toMatch(/1<span class="-mx-0\.5">\/<\/span>2/);
    expect(html).toContain('coworkQuestionWizardPrevious');
    expect(html).toContain('coworkQuestionWizardNext');
    expect(html).toContain('coworkQuestionWizardSkip');
    expect(html).toContain('coworkQuestionWizardSubmit');
  });

  test('单步提问不显示步进，跳过与提交同时在位', () => {
    const html = renderToStaticMarkup(
      <CoworkQuestionWizard permission={buildPermission(SINGLE_QUESTION)} onRespond={() => {}} />,
    );
    expect(html).not.toContain('coworkQuestionWizardPrevious');
    expect(html).not.toContain('coworkQuestionWizardNext');
    expect(html).toContain('coworkQuestionWizardSkip');
    expect(html).toContain('coworkQuestionWizardSubmit');
  });

  test('无 title 时标题位用问题正文，不再顶一句通用标题', () => {
    const html = renderToStaticMarkup(
      <CoworkQuestionWizard permission={buildPermission(SINGLE_QUESTION)} onRespond={() => {}} />,
    );
    expect(html).toContain('确认用 banana-2 生成这张图？');
    // 通用标题位只剩「title 与 question 都缺席」这一种触发，而 parseQuestionItems
    // 要求 question 必须是字符串，所以这条文案在正常载荷下不可达。留着断言防回归。
    expect(html).not.toContain('coworkQuestionWizardTitle');
  });

  test('title 存在时用 title 顶替通用标题', () => {
    const html = renderToStaticMarkup(
      <CoworkQuestionWizard permission={buildPermission(MULTI_STEP_QUESTIONS)} onRespond={() => {}} />,
    );
    expect(html).toContain('确认登录方式');
    expect(html).not.toContain('coworkQuestionWizardTitle');
  });

  test('不是 ask_user_question 的请求不渲染任何东西', () => {
    const html = renderToStaticMarkup(
      <CoworkQuestionWizard
        permission={{
          sessionId: 'session-1',
          toolName: 'Bash',
          requestId: 'req-2',
          toolInput: { command: 'rm -rf /' },
        }}
        onRespond={() => {}}
      />,
    );
    expect(html).toBe('');
  });
});