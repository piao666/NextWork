import {
  ChevronLeftIcon,
  ChevronRightIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import { i18nService } from '../../services/i18n';
import type { CoworkPermissionRequest, CoworkPermissionResult } from '../../types/cowork';

/**
 * 「需要用户确认」的提问卡片。
 *
 * 渲染在输入框槽位（CoworkSessionDetail 的 Input Area 里）—— 引擎正等这个
 * 回答才继续，卡片出现在视线焦点所在处，既不盖上下文，也不会被误当成系统级
 * 报错；待答期间输入框本体让位（保持挂载、视觉隐藏）。系统级报错（引擎断连
 * 那类）仍走浮层。
 *
 * 卡片自带高度上限与内部滚动：槽位是 shrink-0 不可滚。问题解析为空时返回
 * null，槽位用同一个 parseQuestionItems 判据决定是否让位。
 */
interface CoworkQuestionWizardProps {
  permission: CoworkPermissionRequest;
  onRespond: (result: CoworkPermissionResult) => Promise<boolean> | boolean | void;
  /** 产物面板展开时槽位会变矮（Input Area 让位给面板），卡片跟着收一档限高。 */
  compact?: boolean;
}

type QuestionOption = {
  label: string;
  description?: string;
};

type QuestionItem = {
  id?: string;
  question: string;
  header?: string;
  /**
   * 主进程内部提问（如 main.ts 的视频生成确认）会带 title / subtitle：
   * title 是卡片级标题，subtitle 是副信息（「当前模型：xxx」）。
   */
  title?: string;
  subtitle?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
  isOther?: boolean;
  /**
   * 允许空答案：本题不参与「每题必答」的本地自查，跳过即视为交卷。
   *
   * 只有**调用方自己合成**的提问才该用它（如超限卡片那张单题二选一），
   * 引擎下达的提问一律必答 —— 引擎侧 validateAnswers 也是每题必查。
   */
  optional?: boolean;
  isSecret?: boolean;
  secretStore?: {
    name: string;
    allowedHosts?: string[];
    reason?: string;
  };
};

const AUTO_ADVANCE_DELAY_MS = 220;

/**
 * 问题正文里的 `~~删除线~~`：卡片不呈现删除线（确认类卡面不该有「已作废」的
 * 视觉），只把两对波浪线标记剥掉当普通文字，免得标记原样露在界面上。
 * 换行交给 whitespace-pre-line。
 */
const renderQuestionText = (text: string): React.ReactNode[] => {
  const pattern = /~~([^~]+)~~/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    parts.push(match[1]);
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
};

/**
 * 从 permission 载荷里解析出问题列表。
 *
 * 导出给 CoworkSessionDetail 用：卡片在没有可渲染问题时返回 null，
 * 输入框槽位必须按同一判据决定「让不让位」—— 只按 permission 非空判断的话，
 * 解析失败的请求会留下一块空槽位，用户既看不到卡片也没了输入框。
 */
export const parseQuestionItems = (
  toolName: string,
  toolInput: unknown,
): QuestionItem[] => {
  if (toolName !== ASK_USER_QUESTION_TOOL_NAME) return [];
  if (!toolInput || typeof toolInput !== 'object') return [];
  const rawQuestions = (toolInput as Record<string, unknown>).questions;
  if (!Array.isArray(rawQuestions)) return [];

  return rawQuestions
    .map((question) => {
      if (!question || typeof question !== 'object') return null;
      const record = question as Record<string, unknown>;
      const options = Array.isArray(record.options)
        ? record.options
            .map((option) => {
              if (!option || typeof option !== 'object') return null;
              const optionRecord = option as Record<string, unknown>;
              if (typeof optionRecord.label !== 'string') return null;
              return {
                label: optionRecord.label,
                description: typeof optionRecord.description === 'string'
                  ? optionRecord.description
                  : undefined,
              } as QuestionOption;
            })
            .filter(Boolean) as QuestionOption[]
        : [];

      if (typeof record.question !== 'string') {
        return null;
      }

      return {
        id: typeof record.id === 'string' ? record.id : undefined,
        question: record.question,
        header: typeof record.header === 'string' ? record.header : undefined,
        title: typeof record.title === 'string' ? record.title : undefined,
        subtitle: typeof record.subtitle === 'string' ? record.subtitle : undefined,
        options,
        multiSelect: Boolean(record.multiSelect),
        isOther: typeof record.isOther === 'boolean' ? record.isOther : undefined,
        optional: record.optional === true,
        isSecret: record.isSecret === true,
        secretStore: record.secretStore && typeof record.secretStore === 'object'
          && typeof (record.secretStore as Record<string, unknown>).name === 'string'
          ? {
              name: (record.secretStore as Record<string, unknown>).name as string,
              allowedHosts: Array.isArray((record.secretStore as Record<string, unknown>).allowedHosts)
                ? ((record.secretStore as Record<string, unknown>).allowedHosts as unknown[])
                    .filter((host): host is string => typeof host === 'string')
                : undefined,
              reason: typeof (record.secretStore as Record<string, unknown>).reason === 'string'
                ? (record.secretStore as Record<string, unknown>).reason as string
                : undefined,
            }
          : undefined,
      } as QuestionItem;
    })
    .filter(Boolean) as QuestionItem[];
};

const CoworkQuestionWizard: React.FC<CoworkQuestionWizardProps> = ({
  permission,
  onRespond,
  compact = false,
}) => {
  const toolInput = useMemo(() => permission.toolInput ?? {}, [permission.toolInput]);

  const questions = useMemo<QuestionItem[]>(
    () => parseQuestionItems(permission.toolName, toolInput),
    [permission.toolName, toolInput],
  );

  const [currentStep, setCurrentStep] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [otherInputs, setOtherInputs] = useState<Record<number, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const advanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const rawAnswers = (toolInput as Record<string, unknown>).answers;
    if (rawAnswers && typeof rawAnswers === 'object') {
      const initial: Record<string, string> = {};
      Object.entries(rawAnswers as Record<string, unknown>).forEach(([key, value]) => {
        if (typeof value === 'string') {
          initial[key] = value;
        }
      });
      setAnswers(initial);
    } else {
      setAnswers({});
    }
    setOtherInputs({});
    setIsSubmitting(false);
    setSubmitError(null);
    setCurrentStep(0);
  }, [permission.requestId, toolInput]);

  useEffect(() => () => {
    if (advanceTimerRef.current) {
      clearTimeout(advanceTimerRef.current);
    }
  }, []);

  if (questions.length === 0) {
    return null;
  }

  const totalSteps = questions.length;
  const stepIndex = Math.min(currentStep, totalSteps - 1);
  const currentQuestion = questions[stepIndex];
  // 卡片标题位优先用问题正文：没有卡片级 title 的提问（如敏感信息档）不再顶一句
  // 固定的「需要您的确认」，正文也不必在下面重复一遍。
  const cardTitle = currentQuestion.title
    ?? currentQuestion.question
    ?? i18nService.t('coworkQuestionWizardTitle');
  const showQuestionHeading = Boolean(currentQuestion.question)
    && currentQuestion.question !== cardTitle;
  const isFirstStep = stepIndex === 0;
  const isLastStep = stepIndex === totalSteps - 1;

  const clearPendingAdvance = () => {
    if (advanceTimerRef.current) {
      clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
  };

  const getAnswerKey = (question: QuestionItem): string => question.id ?? question.question;

  const getSelectedValues = (question: QuestionItem): string[] => {
    const rawValue = answers[getAnswerKey(question)] ?? '';
    if (!rawValue) return [];
    if (!question.multiSelect) return [rawValue];
    return rawValue
      .split('|||')
      .map((value) => value.trim())
      .filter(Boolean);
  };

  /**
   * 这一题算不算答过。
   *
   * `optional` 的题恒算答过：它没有「必答」约束，空答案本身就是一次有效选择，
   * 由调用方按默认出路处置（超限卡片就是如此，见 outputLimitPrompt 的
   * resolveOutputLimitChoice）。不放行的话，「跳过」在最后一题会掉进下面的本地
   * 自查，换来一句「还有题目未作答，请作答后再提交」—— 而用户点「跳过」的意思
   * 恰恰是「你按默认来」（2026-10-15 用户报障：点跳过只回了句报错，任务没发出去）。
   */
  const hasAnswer = (index: number): boolean => {
    const question = questions[index];
    if (question?.optional) return true;
    return Boolean(answers[getAnswerKey(question)]?.trim()) || Boolean(otherInputs[index]?.trim());
  };

  const allResolved = questions.every((_, index) => hasAnswer(index));

  const goToStep = (index: number) => {
    clearPendingAdvance();
    setCurrentStep(Math.max(0, Math.min(index, totalSteps - 1)));
  };

  const handleSelectOption = (question: QuestionItem, optionLabel: string) => {
    setSubmitError(null);
    const answerKey = getAnswerKey(question);

    if (!question.multiSelect) {
      setAnswers((prev) => ({
        ...prev,
        [answerKey]: optionLabel,
      }));
      // 单选与「其他」互斥：选中选项时清空自定义输入
      setOtherInputs((prev) => {
        if (!prev[stepIndex]) return prev;
        const next = { ...prev };
        delete next[stepIndex];
        return next;
      });

      // 单选题选择后自动跳转到下一题（短暂停留以展示选中反馈）
      clearPendingAdvance();
      advanceTimerRef.current = setTimeout(() => {
        advanceTimerRef.current = null;
        setCurrentStep((prevStep) => {
          const nextStep = prevStep + 1;
          return nextStep < questions.length ? nextStep : prevStep;
        });
      }, AUTO_ADVANCE_DELAY_MS);
    } else {
      setAnswers((prev) => {
        const rawValue = prev[answerKey] ?? '';

        if (!rawValue.trim()) {
          return {
            ...prev,
            [answerKey]: optionLabel,
          };
        }

        const current = new Set(
          rawValue
            .split('|||')
            .map((value) => value.trim())
            .filter(Boolean)
        );

        if (current.has(optionLabel)) {
          current.delete(optionLabel);
        } else {
          current.add(optionLabel);
        }

        if (current.size === 0) {
          const newAnswers = { ...prev };
          delete newAnswers[answerKey];
          return newAnswers;
        }

        return {
          ...prev,
          [answerKey]: Array.from(current).join('|||'),
        };
      });
    }
  };

  const handleOtherInputChange = (value: string) => {
    setSubmitError(null);
    setOtherInputs((prev) => ({
      ...prev,
      [stepIndex]: value,
    }));
    if (value.trim()) {
      // 单选与「其他」互斥：输入自定义答案时取消已选选项
      if (!currentQuestion.multiSelect) {
        const answerKey = getAnswerKey(currentQuestion);
        setAnswers((prev) => {
          if (!(answerKey in prev)) return prev;
          const next = { ...prev };
          delete next[answerKey];
          return next;
        });
      }
    }
  };

  const handlePrevious = () => {
    if (!isFirstStep) {
      goToStep(stepIndex - 1);
    }
  };

  const handleNext = () => {
    if (!isLastStep) {
      goToStep(stepIndex + 1);
    }
  };

  const handleSubmit = async () => {
    // 每题必答是主进程（resolveNativeQuestion）与引擎（question-manager 的
    // validateAnswers）共同的硬约束：只要有一题没答案，整单就会被拒，用户那边只
    // 看到一句「提交失败，请重试」，不知道差在哪。所以先在本地自查一次，把漏答的
    // 题当成用户可见的提示，并把用户带到那一题上。
    const firstUnanswered = questions.findIndex((_, index) => !hasAnswer(index));
    if (firstUnanswered >= 0) {
      setSubmitError(i18nService.t('coworkQuestionWizardUnansweredHint'));
      goToStep(firstUnanswered);
      return;
    }

    const finalAnswers = { ...answers };
    Object.entries(otherInputs).forEach(([index, otherValue]) => {
      const question = questions[Number(index)];
      if (question && otherValue.trim()) {
        const answerKey = getAnswerKey(question);
        const normalizedOtherValue = question.isSecret ? otherValue : otherValue.trim();
        if (question.multiSelect) {
          const existingAnswers = finalAnswers[answerKey]?.split('|||').map(a => a.trim()).filter(Boolean) || [];
          finalAnswers[answerKey] = [...existingAnswers, normalizedOtherValue].join('|||');
        } else {
          finalAnswers[answerKey] = normalizedOtherValue;
        }
      }
    });

    const secretStoreAllowedHosts = questions.flatMap(
      (question) => question.secretStore?.allowedHosts ?? [],
    );
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const succeeded = await onRespond({
        behavior: 'allow',
        updatedInput: {
          ...(toolInput && typeof toolInput === 'object' ? toolInput : {}),
          answers: finalAnswers,
          ...(secretStoreAllowedHosts.length > 0 ? { secretStoreAllowedHosts } : {}),
        },
      });
      if (succeeded === false) {
        setSubmitError(i18nService.t('coworkQuestionWizardSubmitFailed'));
      }
    } catch {
      setSubmitError(i18nService.t('coworkQuestionWizardSubmitFailed'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeny = async () => {
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const succeeded = await onRespond({
        behavior: 'deny',
        message: 'Permission denied',
      });
      if (succeeded === false) {
        setSubmitError(i18nService.t('coworkQuestionWizardSubmitFailed'));
      }
    } catch {
      setSubmitError(i18nService.t('coworkQuestionWizardSubmitFailed'));
    } finally {
      setIsSubmitting(false);
    }
  };

  /**
   * 跳过当前问题：还有下一题就去下一题，最后一题按已有答案交卷。
   *
   * 「按已有答案交卷」只在每题都有答案时才成立 —— 主进程和引擎都要求每题有非空
   * 答案（缺一题就是 invalidAnswer），缺答案的提交必然被拒。以前这里直接走提交，
   * 于是「跳过最后一题」永远换来一句「提交失败，请重试」，卡片还留在原地，用户
   * 既不知道差在哪，也以为卡片坏了。现在如实提示并把用户带回第一个没答的题；
   * 真想结束本轮的出口是右上角的关闭（等同放弃这次提问）。
   */
  const handleSkip = () => {
    setSubmitError(null);
    if (isLastStep) {
      void handleSubmit();
      return;
    }
    goToStep(stepIndex + 1);
  };

  const selectedValues = getSelectedValues(currentQuestion);
  const otherValue = otherInputs[stepIndex] ?? '';
  const isOtherActive = Boolean(otherValue.trim());
  const showTextInput = currentQuestion.options.length === 0 || currentQuestion.isOther !== false;

  /**
   * 多选选中态的勾：heroicons 的 CheckIcon 笔画偏细、端点方，缩到 12px 后发糊。
   * 这里用设计稿给的 12×12 路径（圆头圆角端点），描边宽度 2。
   */
  const CheckMarkIcon = () => (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.6 6.3 4.9 8.6 9.4 3.9" />
    </svg>
  );

  /**
   * 选项左侧的徽章；选中时翻成主色。
   *
   * 未选中一律是同一个无边框方块，框里装什么按提问形态分：
   * 单选装序号（1 / 2 / 3），复选留空 —— 多选没有「第几个」的语义，
   * 空框比数字更能说明「这几项可以一起勾」，勾在选中时出现。
   */
  const renderStepBadge = (
    index: number,
    selected: boolean,
    options?: { icon?: React.ReactNode; checkbox?: boolean },
  ) => (
    <span
      className={`flex h-6 w-6 shrink-0 items-center justify-center tabular-nums transition-colors ${
        selected
          ? 'rounded-[6px] bg-primary text-[11px] font-[400] text-primary-foreground dark:bg-primary'
          : options?.checkbox
            ? 'rounded-lg bg-[#E1E3E8]/50 group-hover:bg-white dark:bg-surface-raised dark:group-hover:bg-surface text-[11px] font-[400] text-secondary'
            : 'rounded-lg bg-[#E1E3E8]/50 group-hover:bg-white dark:bg-surface-raised dark:group-hover:bg-surface text-[14px] font-[400] leading-6 text-foreground'
      }`}
    >
      {options?.icon ?? (options?.checkbox ? null : index + 1)}
    </span>
  );

  return (
    <div
      className="animate-message-in py-2"
      data-cowork-search-exclude="true"
    >
      {/* 卡片现在渲染在输入框槽位里（CoworkSessionDetail 的 Input Area），
          横向列宽由槽位提供（Input Area 带 gutter、promptContentAnchorRef 带
          760 居中列宽），这里只保留垂直留白与卡片本体。
          高度上限必须自带：Input Area 是 shrink-0 不可滚，分步问答 + 多选项
          不加限制会直接顶穿视口。 */}
      <div className={`flex ${compact ? 'max-h-[min(40vh,260px)]' : 'max-h-[min(60vh,420px)]'} flex-col overflow-hidden rounded-2xl border border-border bg-surface pl-3.5 pr-6 py-6`}>
          {/* 顶部：标题 + 步进 / 关闭 */}
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1 pl-2.5">
              <div className="flex items-start gap-1.5">
                <div className="text-[15px] font-semibold leading-6 text-black whitespace-pre-line dark:text-foreground">
                  {renderQuestionText(cardTitle)}
                </div>
              </div>
              {/* 主进程内部提问会带副信息（目前只有「当前模型：xxx」）。 */}
              {currentQuestion.subtitle && (
                <div className="mt-1 text-xs text-secondary">{currentQuestion.subtitle}</div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-3">
              {totalSteps > 1 && (
                <>
                  <button
                    type="button"
                    onClick={handlePrevious}
                    disabled={isFirstStep}
                    className="rounded-md p-0.5 text-foreground transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-secondary"
                    aria-label={i18nService.t('coworkQuestionWizardPrevious')}
                    title={i18nService.t('coworkQuestionWizardPrevious')}
                  >
                    <ChevronLeftIcon className="h-4 w-4" />
                  </button>
                  <span className="px-0.5 text-[14px] font-semibold leading-5 tabular-nums text-foreground">
                    {stepIndex + 1}
                    <span className="mx-1">/</span>
                    {totalSteps}
                  </span>
                  <button
                    type="button"
                    onClick={handleNext}
                    disabled={isLastStep}
                    className="rounded-md p-0.5 text-foreground transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-secondary"
                    aria-label={i18nService.t('coworkQuestionWizardNext')}
                    title={i18nService.t('coworkQuestionWizardNext')}
                  >
                    <ChevronRightIcon className="h-4 w-4" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={handleDeny}
                disabled={isSubmitting}
                className="ml-3 rounded-md p-0.5 text-foreground transition-colors hover:bg-surface-raised hover:text-foreground dark:text-secondary"
                aria-label={i18nService.t('coworkPermissionCancel')}
                title={i18nService.t('coworkPermissionCancel')}
              >
                <XMarkIcon className="h-[18px] w-[18px]" />
              </button>
            </div>
          </div>

          {/* 题干 */}
          {/* 题干区：唯一可滚动的部分（卡片有高度上限，标题与底栏固定）。 */}
          <div key={stepIndex} className="animate-fade-in-up min-h-0 flex-1 overflow-y-auto">
            {showQuestionHeading ? (
              <h3 className="mt-2 pl-2.5 text-[15px] font-semibold leading-snug text-foreground whitespace-pre-line">
                {renderQuestionText(currentQuestion.question)}
              </h3>
            ) : null}

            {currentQuestion.secretStore && (
              <div className="mt-1 space-y-0.5 text-[13px] font-normal leading-6 text-secondary">
                <div>
                  {i18nService.t('coworkQuestionWizardSecretStore')}: {currentQuestion.secretStore.name}
                </div>
                {currentQuestion.secretStore.reason && <div>{currentQuestion.secretStore.reason}</div>}
                {currentQuestion.secretStore.allowedHosts?.length ? (
                  <div>
                    {i18nService.t('coworkQuestionWizardAllowedHosts')}: {currentQuestion.secretStore.allowedHosts.join(', ')}
                  </div>
                ) : null}
              </div>
            )}

            {/* 选项：徽章 + 文案（说明跟在标签同一行）+ 右侧箭头
                分栏线做成独立的盒子（每个行盒子上下各一条，mx-1.5 左右各收 6px）：
                border 属性做不到缩短，而行本体的 hover 底色也铺不到线上。 */}
            <div className="mt-3">
              {currentQuestion.options.map((option, optionIndex) => {
                const isSelected = selectedValues.includes(option.label);
                return (
                  <React.Fragment key={option.label}>
                    <div className="mx-1.5 border-t border-border" />
                    <button
                      type="button"
                      onClick={() => handleSelectOption(currentQuestion, option.label)}
                      className={`group flex min-h-11 w-full items-center gap-3 p-2.5 text-left transition-colors hover:rounded-lg hover:bg-[#F3F4F6] dark:hover:bg-surface-raised focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                        isSelected
                          ? 'rounded-lg bg-primary/10'
                          : ''
                      }`}
                    >
                      {renderStepBadge(optionIndex, isSelected, {
                        checkbox: Boolean(currentQuestion.multiSelect),
                        icon: isSelected && currentQuestion.multiSelect
                          ? <CheckMarkIcon />
                          : undefined,
                      })}
                      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5">
                        <span className="text-[14px] font-[400] leading-6 text-foreground">{option.label}</span>
                        {option.description && (
                          <span className="text-[14px] font-[400] leading-6 text-[#868686]">{option.description}</span>
                        )}
                      </span>
                      {/* 箭头是「选了就往下走」的提示，多选没有这一层语义（勾选即答案）。
                          hover 才浮出来，静息时不和文案抢注意力。 */}
                      {!currentQuestion.multiSelect && (
                        <i
                          className="iconfont icon-NW_icon_xuanze shrink-0 text-foreground opacity-0 transition-opacity group-hover:opacity-100 dark:text-foreground"
                          style={{ fontSize: 24, lineHeight: 1 }}
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  </React.Fragment>
                );
              })}

              {showTextInput && (
                <>
                  <div className="mx-1.5 border-t border-border" />
                  <label
                  className={`group flex h-11 cursor-text items-center gap-3 p-2.5 transition-colors hover:rounded-lg hover:bg-[#F3F4F6] dark:hover:bg-surface-raised ${
                    isOtherActive
                      ? 'rounded-lg bg-primary/10'
                      : ''
                  }`}
                >
                  {renderStepBadge(0, isOtherActive, {
                    checkbox: Boolean(currentQuestion.multiSelect),
                    icon: (
                      <i
                        className="iconfont icon-NW_icon_bianji1"
                        style={{ fontSize: 16, lineHeight: 1 }}
                        aria-hidden="true"
                      />
                    ),
                  })}
                  <span className="flex min-w-0 flex-1 items-center gap-3">
                    <span className="shrink-0 text-sm font-[400] leading-6 text-foreground">
                      {currentQuestion.isSecret
                        ? i18nService.t('coworkQuestionWizardSecret')
                        : currentQuestion.options.length === 0
                          ? i18nService.t('coworkQuestionWizardAnswer')
                          : i18nService.t('coworkQuestionWizardOther')}
                    </span>
                    <input
                      type={currentQuestion.isSecret ? 'password' : 'text'}
                      value={otherValue}
                      onChange={(e) => handleOtherInputChange(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                        if (!isLastStep) {
                          handleNext();
                        } else if (allResolved) {
                          handleSubmit();
                        }
                      }}
                      placeholder={i18nService.t(currentQuestion.isSecret
                        ? 'coworkQuestionWizardSecretPlaceholder'
                        : 'coworkQuestionWizardOtherPlaceholder')}
                      className="min-w-0 flex-1 bg-transparent text-sm font-[400] text-foreground placeholder:font-[400] placeholder:text-[#B5B5B5] focus:outline-none"
                    />
                  </span>
                  </label>
                </>
              )}
              <div className="mx-1.5 border-t border-border" />
            </div>
          </div>

          {/* 收尾：跳过 / 提交 —— 固定在卡片底栏，不跟着选项区滚，
              免得答案多的时候用户要滚到底才看得见提交。
              跳过始终在位（最后一题等同「按已有答案交卷」），
              免得用户走到最后一题才发现退无可退。 */}
          <div className="mt-3 flex shrink-0 items-center justify-end gap-4">
            {submitError && (
              <span className="mr-auto min-w-0 flex-1 text-xs text-danger" role="alert">{submitError}</span>
            )}
            <button
              type="button"
              onClick={handleSkip}
              disabled={isSubmitting}
              className="inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-surface-raised px-[19px] py-1.5 text-sm font-medium leading-5 text-foreground transition-colors hover:text-foreground disabled:opacity-40 dark:bg-surface-raised dark:text-secondary"
            >
              {i18nService.t('coworkQuestionWizardSkip')}
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!allResolved || isSubmitting}
              className="inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-primary px-5 py-1.5 text-sm font-medium leading-5 text-white transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-primary dark:text-primary-foreground dark:disabled:hover:bg-primary"
              title={!allResolved ? i18nService.t('coworkQuestionWizardAnswerRequired') : undefined}
            >
              {isSubmitting
                ? i18nService.t('coworkQuestionWizardSubmitting')
                : i18nService.t('coworkQuestionWizardSubmit')}
            </button>
          </div>
        </div>
    </div>
  );
};

export default CoworkQuestionWizard;
