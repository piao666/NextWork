import { PlusIcon, SparklesIcon } from '@heroicons/react/24/outline';
import React from 'react';

import { BUTTON, PRIMARY_BUTTON, t } from './localKbUi';

export interface LocalKbToolbarProps {
  busy: boolean;
  modelReady: boolean;
  documentCount: number;
  /** Whether folders exist yet. Placement is automatic after that, so 「一键整理」 only shows before the first run. */
  organized: boolean;
  onAdd: () => void;
  onOrganize: () => void;
}

const LocalKbToolbar: React.FC<LocalKbToolbarProps> = ({
  busy,
  modelReady,
  documentCount,
  organized,
  onAdd,
  onOrganize,
}) => (
  <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border pb-3">
    <button type="button" onClick={onAdd} className={BUTTON}>
      <PlusIcon className="h-4 w-4" aria-hidden="true" />
      {t('localKbAddFiles')}
    </button>
    {!organized && (
      <button
        type="button"
        onClick={onOrganize}
        disabled={busy || documentCount === 0 || !modelReady}
        title={modelReady ? t('localKbOrganizeTip') : t('localKbModelMissing')}
        className={PRIMARY_BUTTON}
      >
        <SparklesIcon className="h-4 w-4" aria-hidden="true" />
        {t('localKbOrganize')}
      </button>
    )}
  </div>
);

export default React.memo(LocalKbToolbar);
