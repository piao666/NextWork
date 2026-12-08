import type { ReactNode } from 'react';

import { i18nService } from '../../services/i18n';
import { CoworkHomePromptView } from './CoworkHomePromptView';
import { useHomePromptLayout } from './useHomePromptLayout';

export function CoworkHomeAvatar() {
  return (
      <div
        className="cowork-home-avatar relative flex-shrink-0 overflow-visible"
      >
        <img
          src={`${import.meta.env.BASE_URL}blue_robot.gif`}
          alt="main agent"
          draggable={false}
          className="block h-full w-full object-contain"
        />
      </div>
  );
}

/** The actual home layout, shared by the session controller and startup gate. */
export function CoworkHomeContent({ avatar = <CoworkHomeAvatar />, title = i18nService.t('coworkHomeQuestion'), prompt = <div data-skin-prompt-input="true"><CoworkHomePromptView /></div>, actions }: {
  avatar?: ReactNode;
  title?: string;
  prompt?: ReactNode;
  actions?: ReactNode;
}) {
  const homePromptLayoutRef = useHomePromptLayout();
  return (
    <div className="cowork-home-scroll-container relative z-10 flex-1 overflow-y-auto min-h-0">
      <div className="cowork-home-content cowork-home-main-layout relative flex min-h-full w-full min-w-[320px] flex-col items-center justify-start px-4">
        <div data-skin-home-copy="true" className="w-full max-w-[800px] text-left">
          <div className="cowork-home-heading flex min-h-[60px] items-center gap-3 animate-fade-in-up">
            {avatar}
            <div className="min-w-0">
              <h2 className="cowork-home-title min-w-0 text-[32px] leading-[48px] text-foreground" style={{ fontWeight: 650 }}>{title}</h2>
            </div>
          </div>
        </div>
        <div ref={homePromptLayoutRef} className="cowork-home-prompt relative z-30 w-full max-w-[800px] animate-fade-in-up" style={{ animationDelay: '180ms', animationFillMode: 'both' }}>
          {prompt}
        </div>
        {actions}
      </div>
    </div>
  );
}

export function CoworkHomeActions({ children }: { children: ReactNode }) {
  return (
    <div className="cowork-home-actions relative z-0 flex w-full max-w-[800px] flex-col items-start animate-fade-in-up"
      style={{ animationDelay: '260ms', animationFillMode: 'both' }}>
      {children}
    </div>
  );
}
