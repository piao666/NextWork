import { ArrowUturnLeftIcon } from '@heroicons/react/24/outline';
import React from 'react';

import type { LocalKbState } from '../../../../shared/docClassify/constants';
import { BUTTON, t } from './localKbUi';

interface LocalKbOrganizeReviewProps {
  state: Pick<LocalKbState, 'canUndoOrganize'>;
  busy: boolean;
  onUndo: () => void;
}

/** 整理之后留给用户的入口，放在工具栏下面；没有可做的就不占位置。 */
const LocalKbOrganizeReview: React.FC<LocalKbOrganizeReviewProps> = ({ state, busy, onUndo }) => {
  const { canUndoOrganize } = state;
  if (!canUndoOrganize) return null;

  return (
    <div className="mt-3 flex shrink-0 flex-wrap items-center gap-2">
      {canUndoOrganize && (
        <button type="button" className={BUTTON} disabled={busy} title={t('localKbUndoOrganizeTip')} onClick={onUndo}>
          <ArrowUturnLeftIcon className="h-4 w-4" aria-hidden="true" />
          {t('localKbUndoOrganize')}
        </button>
      )}
    </div>
  );
};

export default LocalKbOrganizeReview;
