import React, { useRef, useState } from 'react';

import { copyTextToClipboard } from '../../services/clipboard';
import CopyIcon from '../icons/CopyIcon';

interface CopyButtonProps {
  /** The text to copy to the clipboard. */
  value: string;
  /** Tooltip text shown after a successful copy. */
  tooltipText?: string;
  /** Extra classes on the outer wrapper (e.g. spacing). */
  className?: string;
  /** Classes for the copy icon (sizing / color). Defaults to `.copy-button-icon`. */
  iconClassName?: string;
  /** Accessible label for the button. Falls back to tooltipText. */
  ariaLabel?: string;
  disabled?: boolean;
}

const CopyButton: React.FC<CopyButtonProps> = ({
  value,
  tooltipText = '复制成功',
  className = '',
  iconClassName = 'copy-button-icon',
  ariaLabel,
  disabled = false,
}) => {
  const [isCopied, setIsCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const handleClick = () => {
    if (disabled) return;
    void copyTextToClipboard(value).then((ok) => {
      if (!ok) return;
      setIsCopied(true);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setIsCopied(false), 1200);
    });
  };

  return (
    <div className={`relative inline-flex ${className}`}>
      <button
        type="button"
        onClick={handleClick}
        disabled={disabled}
        aria-label={ariaLabel ?? tooltipText}
        className="inline-flex items-center border-0 bg-transparent p-0"
      >
        <CopyIcon className={iconClassName} />
      </button>
      {isCopied && (
        <span className="copy-tooltip absolute bottom-full left-1/2 mb-1 -translate-x-1/2 z-[100] pointer-events-none whitespace-nowrap shadow-sm">
          {tooltipText}
        </span>
      )}
    </div>
  );
};

export default CopyButton;
