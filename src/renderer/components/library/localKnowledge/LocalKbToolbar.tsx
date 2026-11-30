import { PlusIcon, SparklesIcon } from '@heroicons/react/24/outline';
import React from 'react';

import { BUTTON, PRIMARY_BUTTON, t } from './localKbUi';

export interface LocalKbToolbarProps {
  busy: boolean;
  modelReady: boolean;
  documentCount: number;
  onAdd: () => void;
  onOrganize: () => void;
  /** 整理过才给：没整理过时「一键整理」就是整个建目录，不再多放一个按钮。 */
  onRebuild?: () => void;
}

const LocalKbToolbar: React.FC<LocalKbToolbarProps> = ({
  busy,
  modelReady,
  documentCount,
  onAdd,
  onOrganize,
  onRebuild,
}) => (
  <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border pb-3">
    <button type="button" onClick={onAdd} className={BUTTON}>
      <PlusIcon className="h-4 w-4" aria-hidden="true" />
      {t('localKbAddFiles')}
    </button>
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
    {onRebuild && (
      <button
        type="button"
        onClick={onRebuild}
        disabled={busy || documentCount === 0 || !modelReady}
        title={modelReady ? t('localKbRebuildTip') : t('localKbModelMissing')}
        className={BUTTON}
      >
        {t('localKbRebuild')}
      </button>
    )}
  </div>
);

export default React.memo(LocalKbToolbar);
