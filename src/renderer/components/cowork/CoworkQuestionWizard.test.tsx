import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import { CUSTOMER_PLAIN_TEXT_ASK_USER } from '../../../../tests/fixtures/askUserPlainText';
import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import { extractAskUserCallFromAssistantText } from '../../../main/libs/openclawAssistantText';
import type { CoworkPermissionRequest } from '../../types/cowork';
import CoworkQuestionWizard, { parseQuestionItems } from './CoworkQuestionWizard';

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
  test.each([false, true])('aligns headings with the option badge left edge (compact=%s)', (compact) => {
    const html = renderToStaticMarkup(
      <CoworkQuestionWizard
        permission={buildPermission(MULTI_STEP_QUESTIONS)}
        onRespond={() => {}}
        compact={compact}
      />,
    );

    expect(html).toContain('class="min-w-0 flex-1 pl-2.5"');
    expect(html).toContain('<h3 class="mt-2 pl-2.5');
    expect(html).toContain('items-center gap-3 p-2.5 text-left');
  });

  test('hides the question robot and category badge while keeping the question', () => {
    const html = renderToStaticMarkup(
      <CoworkQuestionWizard permission={buildPermission([{
        question: '你想做哪种类型的性格测试？',
        header: '测试类型',
        options: [{ label: 'MBTI', description: '测试描述' }],
      }])} onRespond={() => {}} />,
    );
    expect(html).toContain('你想做哪种类型的性格测试？');
    expect(html).not.toContain('icon-NW_icon_duihua_tiwen');
    expect(html).not.toContain('测试类型');
    expect(html).toContain('text-[14px] font-[400] leading-6 text-foreground');
    expect(html).toContain('text-[14px] font-[400] leading-6 text-[#868686]');
    expect(html).toContain('hover:bg-[#F3F4F6]');
  });

  test.each([false, true])('uses borderless option badges and the requested custom-answer icon (multiSelect=%s)', (multiSelect) => {
    const html = renderToStaticMarkup(
      <CoworkQuestionWizard permission={buildPermission([{
        question: '请选择',
        options: [{ label: '选项' }],
        multiSelect,
        isOther: true,
      }])} onRespond={() => {}} />,
    );
    const badges = html.match(/<span class="flex h-6 w-6[^>]*>/g) ?? [];
    expect(badges.length).toBeGreaterThan(0);
    for (const badge of badges) {
      expect(badge).toContain('font-[400]');
      expect(badge).not.toContain('font-medium');
      expect(badge).toContain('bg-[#E1E3E8]/50');
      expect(badge).toContain('group-hover:bg-white');
      expect(badge).toContain('dark:group-hover:bg-surface');
      expect(badge).not.toContain('border');
    }
    expect(html).toContain('placeholder:text-[#B5B5B5]');
    expect(html).toContain('placeholder:font-[400]');
    expect(html).toContain('shrink-0 text-sm font-[400] leading-6 text-foreground');
    expect(html).toContain('icon-NW_icon_bianji1');
    expect(html).not.toContain('icon-Nw_icon_xiezuo');
  });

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
    expect(html).toMatch(/1<span class="mx-1">\/<\/span>2/);
    expect(html).not.toContain('-mx-0.5');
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

/**
 * 2026-10-26 客户机 `存储选型-a67854f1` 那条链的收口：模型把 ask_user 写成正文文本后，
 * 主进程从正文里把 questions 捞回来（openclawAssistantText 的
 * extractAskUserCallFromAssistantText），渲染层得把它认成一张真卡片。
 *
 * 这一条**跨层**测的就是这个接缝 —— 两层各测各的时候，只要中间的字段形状漂一格就都
 * 是绿的，用户看到的却是空槽位。判据（`id`/`header`/`question`/`options[{label,
 * description}]`）任意一动都必须让这条红。
 */
describe('恢复出来的正文提问能渲染成卡片', () => {
  test('逐字现场文本 → 捞回 questions → 卡片上有题面、选项与说明', () => {
    const questions = extractAskUserCallFromAssistantText(CUSTOMER_PLAIN_TEXT_ASK_USER);
    expect(questions).not.toBeNull();

    const permission: CoworkPermissionRequest = {
      sessionId: 'session-1',
      toolName: ASK_USER_QUESTION_TOOL_NAME,
      requestId: 'recovered-ask-user:session-1:msg-1',
      toolInput: { questions },
    };
    expect(parseQuestionItems(permission.toolName, permission.toolInput)).toHaveLength(3);

    const html = renderToStaticMarkup(
      <CoworkQuestionWizard permission={permission} onRespond={() => {}} />,
    );
    expect(html).toContain('你目前的文件存储服务器用的是什么技术方案？');
    expect(html).toContain('本地文件系统/NAS（Linux挂载目录）');
    expect(html).toContain('最常见，应用直接读写本地目录');
    // 三问是一组多步提问：卡片要能一路走到第 3 步，而不是只弹第一问。
    expect(html).toContain('coworkQuestionWizardNext');
    expect(html).toMatch(/1<span class="mx-1">\/<\/span>3/);
    // 绝对不能把 JSON 当正文渲染出来 —— 那正是客户截图里的样子。
    expect(html).not.toContain('tool_name');
  });
});
