import { ChevronLeftIcon, ChevronRightIcon, MinusIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import { i18nService } from '../../services/i18n';
import type { CoworkPermissionRequest, CoworkPermissionResult } from '../../types/cowork';

interface CoworkQuestionWizardProps {
  permission: CoworkPermissionRequest;
  onRespond: (result: CoworkPermissionResult) => Promise<boolean> | boolean | void;
  onMinimize?: () => void;
  /** Keep the wizard mounted (so in-progress answers survive) but visually hidden while minimized. */
  hidden?: boolean;
}

type QuestionOption = {
  label: string;
  description?: string;
};

type QuestionItem = {
  id?: string;
  question: string;
  header?: string;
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

const CoworkQuestionWizard: React.FC<CoworkQuestionWizardProps> = ({
  permission,
  onRespond,
  onMinimize,
  hidden = false,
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

  const selectedValues = getSelectedValues(currentQuestion);
  const otherValue = otherInputs[stepIndex] ?? '';
  const isOtherActive = Boolean(otherValue.trim());
  const showTextInput = currentQuestion.options.length === 0 || currentQuestion.isOther !== false;

  const renderIndicator = (multiSelect: boolean, selected: boolean) => (
    multiSelect ? (
      <span
        className={`mt-0.5 flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center rounded-[5px] border-2 transition-colors ${
          selected ? 'border-primary bg-primary' : 'border-border'
        }`}
      >
        {selected && (
          <svg className="h-3 w-3 text-primary-foreground" viewBox="0 0 16 16" fill="none">
            <path d="M13 4L6 11L3 8" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </span>
    ) : (
      <span
        className={`mt-0.5 flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center rounded-full border-2 transition-colors ${
          selected ? 'border-primary' : 'border-border'
        }`}
      >
        {selected && <span className="h-2 w-2 rounded-full bg-primary" />}
      </span>
    )
  );

  return (
    <div className={`fixed inset-0 z-50 items-center justify-center modal-backdrop ${hidden ? 'hidden' : 'flex'}`}>
      <div className="modal-content w-full max-w-xl mx-4 bg-surface rounded-2xl shadow-modal overflow-hidden">
        {/* Header */}
        <div className="flex items-center gap-1 px-6 pt-4">
          <h2 className="flex-1 text-sm font-medium text-secondary">
            {i18nService.t('coworkQuestionWizardTitle')}
          </h2>
          {totalSteps > 1 && (
            <span className="mr-2 text-xs font-medium text-secondary tabular-nums">
              {stepIndex + 1} / {totalSteps}
            </span>
          )}
          {onMinimize && (
            <button
              type="button"
              onClick={onMinimize}
              className="p-1.5 rounded-lg hover:bg-surface-raised text-secondary transition-colors"
              aria-label={i18nService.t('coworkPermissionMinimize')}
              title={i18nService.t('coworkPermissionMinimize')}
            >
              <MinusIcon className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={handleDeny}
            disabled={isSubmitting}
            className="p-1.5 rounded-lg hover:bg-surface-raised text-secondary transition-colors"
            aria-label={i18nService.t('coworkPermissionCancel')}
            title={i18nService.t('coworkPermissionCancel')}
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>

        {/* Segmented progress (one segment per question, clickable) */}
        {totalSteps > 1 && (
          <div className="flex items-center gap-1.5 px-6 pt-3">
            {questions.map((question, index) => {
              const isActive = index === stepIndex;
              const answered = hasAnswer(index);
              const segmentColor = isActive
                ? 'bg-primary'
                : answered
                ? 'bg-primary/40 group-hover:bg-primary/60'
                : 'bg-border/70 group-hover:bg-border';

              return (
                <button
                  key={index}
                  type="button"
                  onClick={() => goToStep(index)}
                  className="group flex-1 py-1.5 focus:outline-none"
                  title={question.question}
                  aria-label={question.question}
                >
                  <span className={`block h-1 rounded-full transition-colors duration-300 ${segmentColor}`} />
                </button>
              );
            })}
          </div>
        )}

        {/* Content */}
        <div key={stepIndex} className="px-6 pt-5 pb-6 min-h-[300px] animate-fade-in-up">
          {(currentQuestion.header || currentQuestion.multiSelect) && (
            <div className="flex items-center gap-2 mb-2.5">
              {currentQuestion.header && (
                <span className="inline-block text-[11px] font-medium px-2 py-0.5 rounded-full bg-primary/10 text-primary">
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

          <h3 className="text-lg font-semibold text-foreground leading-snug mb-4">
            {currentQuestion.question}
          </h3>

          {currentQuestion.secretStore && (
            <div className="mb-4 space-y-1 text-xs text-secondary">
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

          <div className="space-y-2">
            {currentQuestion.options.map((option) => {
              const isSelected = selectedValues.includes(option.label);
              return (
                <button
                  key={option.label}
                  type="button"
                  onClick={() => handleSelectOption(currentQuestion, option.label)}
                  className={`w-full text-left rounded-xl border px-4 py-3 transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                    isSelected
                      ? 'border-primary bg-primary/10'
                      : 'border-border hover:border-primary/40 hover:bg-surface-raised'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {renderIndicator(Boolean(currentQuestion.multiSelect), isSelected)}
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-foreground">{option.label}</div>
                      {option.description && (
                        <div className="text-xs mt-1 text-secondary">{option.description}</div>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}

            {showTextInput && <label
              className={`block cursor-text rounded-xl border px-4 py-3 transition-all duration-150 ${
                isOtherActive
                  ? 'border-primary bg-primary/10'
                  : 'border-border hover:border-primary/40 hover:bg-surface-raised'
              }`}
            >
              <div className="flex items-start gap-3">
                {renderIndicator(Boolean(currentQuestion.multiSelect), isOtherActive)}
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    {currentQuestion.isSecret
                      ? i18nService.t('coworkQuestionWizardSecret')
                      : currentQuestion.options.length === 0
                        ? i18nService.t('coworkQuestionWizardAnswer')
                        : i18nService.t('coworkQuestionWizardOther')}
                  </div>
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
                    className="mt-1 w-full bg-transparent text-sm text-foreground placeholder:text-secondary/70 focus:outline-none"
                  />
                </div>
              </div>
            </label>}
          </div>
          {submitError && (
            <p className="mt-3 text-sm text-danger" role="alert">{submitError}</p>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-border-subtle">
          <div />

          <div className="flex items-center gap-2">
            {!isFirstStep && (
              <button
                type="button"
                onClick={handlePrevious}
                disabled={isSubmitting}
                className="inline-flex items-center gap-1 pl-3 pr-4 py-2 text-sm font-medium rounded-lg border border-border text-foreground hover:bg-surface-raised transition-colors"
              >
                <ChevronLeftIcon className="h-4 w-4" />
                {i18nService.t('coworkQuestionWizardPrevious')}
              </button>
            )}
            {isLastStep ? (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!allResolved || isSubmitting}
                className="px-5 py-2 text-sm font-medium rounded-lg bg-primary text-primary-foreground transition-colors hover:bg-primary-hover disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-primary"
                title={!allResolved ? i18nService.t('coworkQuestionWizardAnswerRequired') : undefined}
              >
                {isSubmitting
                  ? i18nService.t('coworkQuestionWizardSubmitting')
                  : i18nService.t('coworkQuestionWizardSubmit')}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleNext}
                disabled={isSubmitting}
                className="inline-flex items-center gap-1 pl-4 pr-3 py-2 text-sm font-medium rounded-lg border border-border text-foreground hover:bg-surface-raised transition-colors"
              >
                {i18nService.t('coworkQuestionWizardNext')}
                <ChevronRightIcon className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default CoworkQuestionWizard;
