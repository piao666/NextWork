import { PlusIcon, SparklesIcon } from '@heroicons/react/24/outline';
import React from 'react';

import { BUTTON, PRIMARY_BUTTON, t } from './localKbUi';

export interface LocalKbToolbarProps {
  busy: boolean;
  modelReady: boolean;
  documentCount: number;
  onAdd: () => void;
  onOrganize: () => void;
}

const LocalKbToolbar: React.FC<LocalKbToolbarProps> = ({
  busy,
  modelReady,
  documentCount,
  onAdd,
  onOrganize,
}) => (
  <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border pb-3">
    <button type="button" onClick={onAdd} className={BUTTON}>
      <PlusIcon className="h-4 w-4" aria-hidden="true" />
      {t('localKbAddFiles')}
    </button>
    {/* 常驻：随时可以对全部文档重新整理（全量重建目录，结果整份应用或不动）。
        之前只在首整前显示，用户会以为按钮"时有时无" */}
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
  </div>
);

export default React.memo(LocalKbToolbar);
