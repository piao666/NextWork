import type { MouseEventHandler, Ref } from 'react';

import { i18nService } from '../../services/i18n';

/** Stateless trigger shared with the locked home while migration is running. */
export function MediaModelTrigger({ image = false, expanded = false, compact = false, disabled = false, buttonRef, onClick }: {
  image?: boolean;
  expanded?: boolean;
  compact?: boolean;
  disabled?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
  onClick?: MouseEventHandler<HTMLButtonElement>;
}) {
  return (
    <button ref={buttonRef} type="button" disabled={disabled} onClick={onClick}
      aria-label={i18nService.t(image ? 'mediaImageModels' : 'mediaVideoModels')}
      aria-haspopup="menu" aria-expanded={expanded}
      className={`flex h-8 shrink-0 items-center gap-1.5 rounded-2xl px-2 text-[13px] text-[#000000] transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50 dark:text-foreground ${expanded ? 'bg-surface-raised' : ''}`}>
      <i aria-hidden="true" className={`iconfont ${image ? 'icon-Nw_icon_tupianshengcheng' : 'icon-Nw_icon_shipinshengcheng'}`} style={{ fontSize: 16, lineHeight: 1 }} />
      <span className={compact ? 'hidden' : 'whitespace-nowrap'}>{i18nService.t(image ? 'mediaImageModels' : 'mediaVideoModels')}</span>
      {!compact && <i aria-hidden="true" className={`iconfont icon-icon_xiala ml-auto inline-flex h-3 w-3 items-center justify-center transition-transform duration-200 ${expanded ? 'rotate-180' : ''} [&::before]:w-full [&::before]:shrink-0 [&::before]:text-left`} style={{ fontSize: 12, lineHeight: 1 }} />}
    </button>
  );
}
