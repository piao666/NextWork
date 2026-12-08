import type { ReactNode, Ref } from 'react';

import { i18nService } from '../../services/i18n';
import InlineSkillEditor from './InlineSkillEditor';
import { MediaModelTrigger } from './MediaModelTrigger';
import VoiceInputButton from './voiceInput/VoiceInputButton';

export const LARGE_PROMPT_SURFACE_CLASS = 'relative z-10 flex min-h-[140px] max-h-[320px] flex-col overflow-hidden rounded-2xl border border-[#EBEBEB] bg-surface shadow-[0px_4px_10px_0px_rgba(0,0,0,0.02)] dark:border-border';
const LARGE_PROMPT_CONTEXT_FOOTER_CLASS = 'h-[42px] rounded-b-2xl pl-[13px] pr-4';

const noop = () => {};
const EMPTY_SKILLS: [] = [];
const EMPTY_EDITOR_CLASS = 'w-full resize-none bg-transparent px-4 pb-2 text-foreground placeholder:dark:text-foregroundSecondary/60 placeholder:text-secondary/60 focus:outline-none min-h-[52px] max-h-[200px] pt-3 overflow-y-auto text-sm leading-[var(--lobster-leading-prompt)]';

/** Presentational home composer. Defaults are locked pending data initialization. */
export function CoworkHomePromptView({ surfaceClassName = LARGE_PROMPT_SURFACE_CLASS, editor, toolbar, contextControls }: {
  surfaceClassName?: string;
  editor?: ReactNode;
  toolbar?: ReactNode;
  contextControls?: ReactNode;
}) {
  return (
    <div data-onboarding-target="home-prompt" className="relative">
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-[58px] rounded-b-2xl bg-[#F3F4F6] dark:bg-white/[0.05]" />
      <div className={surfaceClassName}>
        {editor ?? <InlineSkillEditor value="" skills={EMPTY_SKILLS} disabled
          placeholder={i18nService.t('coworkPlaceholder')} className={`${EMPTY_EDITOR_CLASS} relative z-10`}
          placeholderClassName={EMPTY_EDITOR_CLASS} wrapperClassName="relative min-h-0 w-full flex-1 overflow-hidden"
          style={{ minHeight: 52, maxHeight: 200 }} onChange={noop} onRemoveSkill={noop} />}
        {toolbar ?? <div className="relative flex items-center justify-between pl-3 pr-4 pb-2 pt-1">
          <div className="flex min-w-0 flex-1 items-center">
            <button type="button" disabled className="prompt-toolbar-btn h-8 w-8 rounded-full" aria-label={i18nService.t('add')}>
              <i className="iconfont icon-NC_icon_tianjia text-[#181818] dark:text-foreground" style={{ fontSize: 16, lineHeight: 1 }} />
            </button>
            <div className="flex items-center gap-1.5"><MediaModelTrigger image disabled /><MediaModelTrigger disabled /></div>
          </div>
          <div className="flex min-w-0 items-center gap-1.5">
            <VoiceInputButton buttonClassName="flex h-8 w-8 shrink-0 items-center justify-center rounded-full" iconClassName="h-[18px] w-[18px]"
              isLoggedIn={false} disabled isQuotaExhausted={false} isRecording={false} isRecognizing={false} onClick={noop} />
            <CoworkHomeSubmitButton />
          </div>
        </div>}
      </div>
      <div data-skin-prompt-context-footer="true" className={`${LARGE_PROMPT_CONTEXT_FOOTER_CLASS} relative z-10 flex flex-wrap items-center gap-1 bg-[#F3F4F6] dark:bg-white/[0.05]`}>
        {contextControls ?? <>
          <div className="relative min-w-0 shrink"><CoworkHomeContextButton folder disabled label={i18nService.t('noFolderSelected')} /></div>
          <div className="relative min-w-0 shrink ml-2"><CoworkHomeContextButton disabled label={i18nService.t('defaultAgentDisplayName')} /></div>
        </>}
        <span className="ml-auto flex h-full shrink-0 items-center text-[12px] leading-[22px] text-[#B5B5B5]">{i18nService.t('aiGeneratedDisclaimer')}</span>
      </div>
    </div>
  );
}

export function CoworkHomeSubmitButton({ home = true, onClick, canUseSubmitButton = false, useCompactSendButton = false, sendButtonTitle = i18nService.t('sendMessage') }: {
  home?: boolean;
  onClick?: () => void;
  canUseSubmitButton?: boolean;
  useCompactSendButton?: boolean;
  sendButtonTitle?: string;
}) {
  return (
    <button
      type="button"
      data-onboarding-target={home ? 'home-prompt-send' : undefined}
      onClick={onClick}
      disabled={!canUseSubmitButton}
      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-all ${
        canUseSubmitButton
          ? 'bg-neutral-950 text-white shadow-subtle hover:bg-neutral-800 active:scale-95 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200'
          : 'cursor-not-allowed bg-neutral-300 text-white dark:bg-neutral-700 dark:text-neutral-500'
      }`}
      aria-label={i18nService.t('sendMessage')}
      title={sendButtonTitle}
    >
      <i
        aria-hidden="true"
        className={`iconfont icon-NC_icon_fasong inline-flex items-center justify-center ${useCompactSendButton ? 'h-4 w-4' : 'h-[18px] w-[18px]'}`}
        style={{ fontSize: useCompactSendButton ? 16 : 18, lineHeight: 1 }}
      />
    </button>
  );
}

/** Shared folder/agent trigger; startup supplies no persisted selection. */
export function CoworkHomeContextButton({ folder = false, label, icon, expanded = false, warning = false, disabled = false, onClick, buttonRef, title }: {
  folder?: boolean;
  label: string;
  icon?: ReactNode;
  expanded?: boolean;
  warning?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
  title?: string;
}) {
  return (
    <button ref={buttonRef} type="button" onClick={onClick} disabled={disabled}
      aria-expanded={expanded} aria-label={folder ? undefined : i18nService.t('coworkSelectAgent')} title={title}
      className={`flex h-7 ${folder ? 'max-w-[260px] gap-1.5' : 'gap-1'} items-center rounded-lg px-2 text-[13px] text-[#585858] transition-colors hover:text-foreground ${warning ? 'ring-1 ring-warning text-warning animate-shake' : expanded ? 'text-foreground' : ''}`}>
      {folder ? <i aria-hidden="true" className="iconfont icon-Nw_icon_wenjianjia1 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center" style={{ fontSize: 14, lineHeight: 1 }} />
        : icon ?? <img src={`${import.meta.env.BASE_URL}new/left-zhuoxiaoxing.png`} alt="" aria-hidden="true" className="h-4 w-4 shrink-0 object-contain" draggable={false} />}
      <span className="min-w-0 truncate">{label}</span>
      <i aria-hidden="true" className={`iconfont icon-icon_xiala inline-flex h-3 w-3 shrink-0 items-center justify-center transition-transform duration-200 ${expanded ? 'rotate-180' : ''} [&::before]:w-full [&::before]:shrink-0 [&::before]:text-left`} style={{ fontSize: 12, lineHeight: 1 }} />
    </button>
  );
}
