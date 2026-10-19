import React, { useEffect, useId, useRef, useState } from 'react';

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
  icon?: React.ReactNode;
  hoverTooltipText?: string;
  tooltipClassName?: string;
}

const CopyButton: React.FC<CopyButtonProps> = ({
  value,
  tooltipText = '复制成功',
  className = '',
  iconClassName = 'copy-button-icon',
  ariaLabel,
  disabled = false,
  icon,
  hoverTooltipText,
  tooltipClassName = 'copy-tooltip',
}) => {
  const [isCopied, setIsCopied] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const tooltipId = useId();
  const showTooltip = !disabled && (isCopied || (isHovered && Boolean(hoverTooltipText)));

  useEffect(() => () => {
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
  }, []);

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
        aria-describedby={showTooltip ? tooltipId : undefined}
        onMouseEnter={() => {
          if (hoverTooltipText && !disabled) setIsHovered(true);
        }}
        onMouseLeave={() => setIsHovered(false)}
        onFocus={() => {
          if (hoverTooltipText && !disabled) setIsHovered(true);
        }}
        onBlur={() => setIsHovered(false)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setIsHovered(false);
            setIsCopied(false);
          }
        }}
        className="inline-flex items-center border-0 bg-transparent p-0"
      >
        {icon ?? <CopyIcon className={iconClassName} />}
      </button>
      {showTooltip && (
        <span
          id={tooltipId}
          role="tooltip"
          className={`${tooltipClassName} absolute bottom-full left-1/2 mb-1 -translate-x-1/2 z-[100] pointer-events-none whitespace-nowrap shadow-sm`}
        >
          {isCopied ? tooltipText : hoverTooltipText}
        </span>
      )}
    </div>
  );
};

export default CopyButton;
