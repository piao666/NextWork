/**
 * 【进化工坊】「调整提案」弹窗 —— 原型「自进化-调整他」。
 *
 * 提交后由 WorkshopView 调引擎 skills.proposals.requestRevision：提案保持 pending，
 * 引擎起一个 agent run 去产出修订版本。本组件只管收集这段说明文字。
 */
import { XMarkIcon } from '@heroicons/react/24/outline';
import React, { useState } from 'react';

interface AdjustProposalDialogProps {
  proposalTitle: string;
  submitting: boolean;
  onClose: () => void;
  onSubmit: (note: string) => void;
}

const isDarkMode = (): boolean => document.documentElement.classList.contains('dark');

const AdjustProposalDialog: React.FC<AdjustProposalDialogProps> = ({
  proposalTitle,
  submitting,
  onClose,
  onSubmit,
}) => {
  const [note, setNote] = useState('');

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 non-draggable" onClick={onClose}>
      <div
        className="w-[560px] max-w-[90vw] rounded-xl bg-surface border border-border p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="text-xs font-medium" style={{ color: 'var(--lobster-primary-hover)' }}>
              调整提案
            </div>
            <h3 className="mt-1 truncate text-lg font-semibold text-foreground" title={proposalTitle}>
              {proposalTitle}
            </h3>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded-lg hover:bg-surface-raised" aria-label="关闭">
            <XMarkIcon className="h-5 w-5 text-secondary" />
          </button>
        </div>

        <p className="mt-3 text-[13px] leading-[20px] text-secondary">
          告诉智能体需要更改什么。提案保持待处理状态，工作坊将创建一个修订版本。
        </p>

        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={7}
          autoFocus
          placeholder="示例：让其使用 Gmail 标签而不是未读搜索，并添加一个更安全的试运行步骤。"
          className="mt-3 w-full resize-none rounded-lg border-0 bg-surface-raised px-4 py-3 text-sm text-foreground placeholder-muted focus:outline-none focus:ring-2 focus:ring-primary"
        />

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border px-4 py-2 text-sm font-medium"
            style={{
              backgroundColor: isDarkMode() ? 'transparent' : '#F5F6F7',
              color: isDarkMode() ? '#8B8FA4' : '#6B6B6B',
              borderColor: isDarkMode() ? '#3A3D4F' : '#EAEAEA',
            }}
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => onSubmit(note.trim())}
            disabled={!note.trim() || submitting}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
          >
            {submitting ? '提交中…' : '发送修订'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default AdjustProposalDialog;