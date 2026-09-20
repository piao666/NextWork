import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PencilSquareIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import { i18nService } from '../../services/i18n';
import type { CoworkPermissionRequest, CoworkPermissionResult } from '../../types/cowork';
import { COWORK_DETAIL_CONTENT_CLASS, COWORK_DETAIL_GUTTER_CLASS } from './messageDisplayUtils';

/**
 * 「需要用户确认」的提问卡片。
 *
 * 刻意不做浮层弹窗：提问是对话的一部分（引擎正等这个回答才继续），
 * 内联在对话流末尾既不会盖住上下文，也不会被误当成系统级报错。
 * 系统级报错（引擎断连那类）才走弹窗。渲染点见 CoworkSessionDetail
 * 的 renderConversationTurns 之后。
 */
interface CoworkQuestionWizardProps {
  permission: CoworkPermissionRequest;
  onRespond: (result: CoworkPermissionResult) => Promise<boolean> | boolean | void;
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
  isSecret?: boolean;
  secretStore?: {
    name: string;
    allowedHosts?: string[];
    reason?: string;
  };
};

const AUTO_ADVANCE_DELAY_MS = 220;

/**
 * 问题正文里的 `~~删除线~~`：主进程的视频生成确认用它写小字提示，
 * 原样输出会把两对波浪线一起露在界面上。换行交给 whitespace-pre-line。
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
    parts.push(
      <span key={match.index} className="text-secondary line-through">{match[1]}</span>,
    );
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
};

const CoworkQuestionWizard: React.FC<CoworkQuestionWizardProps> = ({
  permission,
  onRespond,
}) => {
  const toolInput = useMemo(() => permission.toolInput ?? {}, [permission.toolInput]);

  const questions = useMemo<QuestionItem[]>(() => {
    if (permission.toolName !== ASK_USER_QUESTION_TOOL_NAME) return [];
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
  }, [permission.toolName, toolInput]);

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

  const hasAnswer = (index: number): boolean => {
    const question = questions[index];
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

  /** 跳过当前问题：还有下一题就去下一题，最后一题直接交已有答案。 */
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

  /** 选项左侧的序号方块；选中时翻成主色。 */
  const renderStepBadge = (index: number, selected: boolean, icon?: React.ReactNode) => (
    <span
      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[11px] font-medium tabular-nums transition-colors ${
        selected
          ? 'bg-primary text-primary-foreground'
          : 'bg-surface-raised text-secondary'
      }`}
    >
      {icon ?? index + 1}
    </span>
  );

  return (
    <div
      className={`py-2 ${COWORK_DETAIL_GUTTER_CLASS} animate-message-in`}
      data-cowork-search-exclude="true"
    >
      <div className={COWORK_DETAIL_CONTENT_CLASS}>
        <div className="rounded-2xl border border-border bg-surface px-4 py-3">
          {/* 顶部：标题 + 步进 / 关闭 */}
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium leading-snug text-foreground whitespace-pre-line">
                {currentQuestion.title ?? i18nService.t('coworkQuestionWizardTitle')}
              </div>
              {/* 主进程内部提问会带副信息（目前只有「当前模型：xxx」）。 */}
              {currentQuestion.subtitle && (
                <div className="mt-0.5 text-xs text-secondary">{currentQuestion.subtitle}</div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              {totalSteps > 1 && (
                <>
                  <button
                    type="button"
                    onClick={handlePrevious}
                    disabled={isFirstStep}
                    className="rounded-md p-0.5 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-secondary"
                    aria-label={i18nService.t('coworkQuestionWizardPrevious')}
                    title={i18nService.t('coworkQuestionWizardPrevious')}
                  >
                    <ChevronLeftIcon className="h-3.5 w-3.5" />
                  </button>
                  <span className="px-0.5 text-[11px] font-medium tabular-nums text-secondary">
                    {stepIndex + 1} / {totalSteps}
                  </span>
                  <button
                    type="button"
                    onClick={handleNext}
                    disabled={isLastStep}
                    className="rounded-md p-0.5 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-secondary"
                    aria-label={i18nService.t('coworkQuestionWizardNext')}
                    title={i18nService.t('coworkQuestionWizardNext')}
                  >
                    <ChevronRightIcon className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={handleDeny}
                disabled={isSubmitting}
                className="rounded-md p-1 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
                aria-label={i18nService.t('coworkPermissionCancel')}
                title={i18nService.t('coworkPermissionCancel')}
              >
                <XMarkIcon className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* 题干 */}
          <div key={stepIndex} className="animate-fade-in-up">
            {(currentQuestion.header || currentQuestion.multiSelect) && (
              <div className="mt-2.5 flex items-center gap-2">
                {currentQuestion.header && (
                  <span className="inline-block rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                    {currentQuestion.header}
                  </span>
                )}
                {currentQuestion.multiSelect && (
                  <span className="text-xs text-secondary">
                    {i18nService.t('coworkQuestionWizardMultiSelectHint')}
                  </span>
                )}
              </div>
            )}

            <h3 className="mt-2 text-[15px] font-semibold leading-snug text-foreground whitespace-pre-line">
              {renderQuestionText(currentQuestion.question)}
            </h3>

            {currentQuestion.secretStore && (
              <div className="mt-2 space-y-0.5 text-xs text-secondary">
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

            {/* 选项：序号 + 文案 + 右箭头 */}
            <div className="mt-3 space-y-0.5">
              {currentQuestion.options.map((option, optionIndex) => {
                const isSelected = selectedValues.includes(option.label);
                return (
                  <button
                    key={option.label}
                    type="button"
                    onClick={() => handleSelectOption(currentQuestion, option.label)}
                    className={`group flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                      isSelected ? 'bg-primary/10' : 'hover:bg-surface-raised'
                    }`}
                  >
                    {renderStepBadge(
                      optionIndex,
                      isSelected,
                      isSelected && currentQuestion.multiSelect
                        ? <CheckIcon className="h-3 w-3" strokeWidth={2.5} />
                        : undefined,
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm text-foreground">{option.label}</span>
                      {option.description && (
                        <span className="mt-0.5 block text-xs text-secondary">{option.description}</span>
                      )}
                    </span>
                    <ChevronRightIcon className="h-4 w-4 shrink-0 text-secondary/50 transition-colors group-hover:text-secondary" />
                  </button>
                );
              })}

              {showTextInput && (
                <label
                  className={`group flex cursor-text items-center gap-3 rounded-xl px-2.5 py-2 transition-colors ${
                    isOtherActive ? 'bg-primary/10' : 'hover:bg-surface-raised'
                  }`}
                >
                  {renderStepBadge(
                    0,
                    isOtherActive,
                    <PencilSquareIcon className="h-3 w-3" />,
                  )}
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="shrink-0 text-sm text-foreground">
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
                      className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-secondary/70 focus:outline-none"
                    />
                  </span>
                </label>
              )}
            </div>

            {/* 收尾：跳过 / 提交 */}
            <div className="mt-2.5 flex items-center justify-end gap-2">
              {submitError && (
                <span className="mr-auto text-xs text-danger" role="alert">{submitError}</span>
              )}
              {!isLastStep ? (
                <button
                  type="button"
                  onClick={handleSkip}
                  disabled={isSubmitting}
                  className="rounded-lg px-3 py-1.5 text-sm text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:opacity-40"
                >
                  {i18nService.t('coworkQuestionWizardSkip')}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSubmit}
                  disabled={!allResolved || isSubmitting}
                  className="rounded-lg bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-primary"
                  title={!allResolved ? i18nService.t('coworkQuestionWizardAnswerRequired') : undefined}
                >
                  {isSubmitting
                    ? i18nService.t('coworkQuestionWizardSubmitting')
                    : i18nService.t('coworkQuestionWizardSubmit')}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default CoworkQuestionWizard;