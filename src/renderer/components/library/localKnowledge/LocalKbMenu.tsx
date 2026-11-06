/**
 * "⋯" overflow menu for the 本地知识库 tab. Looks like CardOverflowMenu (same surface and item
 * classes) but moves focus into the menu when it opens, so the items are reachable with Tab and
 * the arrow keys, and returns focus to the trigger when it closes.
 */

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  CARD_OVERFLOW_MENU_ITEM_CLASSNAME,
  CARD_OVERFLOW_MENU_SURFACE_CLASSNAME,
} from '../../common/CardOverflowMenu';
import EllipsisHorizontalIcon from '../../icons/EllipsisHorizontalIcon';
import { t } from './localKbUi';

const EDGE_GAP_PX = 8;
const TRIGGER_GAP_PX = 4;
const ITEM_HEIGHT_PX = 36;
const SEPARATOR_HEIGHT_PX = 9;

export interface LocalKbMenuItem {
  key: string;
  label: string;
  icon?: React.ReactNode;
  destructive?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

interface LocalKbMenuProps {
  items: LocalKbMenuItem[];
  widthPx?: number;
  /** Extra classes for the trigger button. */
  className?: string;
}

const LocalKbMenu: React.FC<LocalKbMenuProps> = ({ items, widthPx = 176, className = '' }) => {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const menuHeight = items.length * ITEM_HEIGHT_PX
    + items.filter((item) => item.separatorBefore).length * SEPARATOR_HEIGHT_PX
    + 8;

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const left = Math.max(EDGE_GAP_PX, Math.min(rect.right - widthPx, window.innerWidth - widthPx - EDGE_GAP_PX));
    const spaceBelow = window.innerHeight - rect.bottom;
    const openAbove = spaceBelow < menuHeight + TRIGGER_GAP_PX && rect.top > spaceBelow;
    const preferred = openAbove ? rect.top - menuHeight - TRIGGER_GAP_PX : rect.bottom + TRIGGER_GAP_PX;
    const top = Math.max(EDGE_GAP_PX, Math.min(preferred, window.innerHeight - menuHeight - EDGE_GAP_PX));
    setPosition({ top, left });
  }, [menuHeight, open, widthPx]);

  // Focus the first enabled item once the menu is on screen.
  useEffect(() => {
    if (!open || !position) return;
    menuRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
  }, [open, position]);

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      close(false);
    };
    const handleReflow = (): void => close(false);
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('resize', handleReflow);
    window.addEventListener('scroll', handleReflow, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('resize', handleReflow);
      window.removeEventListener('scroll', handleReflow, true);
    };
  }, [close, open]);

  const moveFocus = (step: number | 'first' | 'last'): void => {
    const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? []);
    if (buttons.length === 0) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    if (step === 'first') next = 0;
    else if (step === 'last') next = buttons.length - 1;
    else next = (current + step + buttons.length) % buttons.length;
    buttons[next].focus();
  };

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    switch (event.key) {
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        close(true);
        break;
      case 'ArrowDown':
        event.preventDefault();
        moveFocus(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        moveFocus(-1);
        break;
      case 'Home':
        event.preventDefault();
        moveFocus('first');
        break;
      case 'End':
        event.preventDefault();
        moveFocus('last');
        break;
      case 'Tab':
        event.preventDefault();
        moveFocus(event.shiftKey ? -1 : 1);
        break;
      default:
        break;
    }
  };

  if (items.length === 0) return null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('moreActions')}
        title={t('moreActions')}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
          open ? 'bg-surface-raised text-foreground' : ''
        } ${className}`}
      >
        <EllipsisHorizontalIcon className="h-4 w-4" />
      </button>
      {open && position && createPortal(
        <div
          ref={menuRef}
          role="menu"
          onKeyDown={handleMenuKeyDown}
          onClick={(event) => event.stopPropagation()}
          style={{ top: position.top, left: position.left, width: widthPx }}
          className={`fixed z-[9999] ${CARD_OVERFLOW_MENU_SURFACE_CLASSNAME}`}
        >
          {items.map((item) => (
            <div key={item.key} role="none" className={item.separatorBefore ? 'mt-1 border-t border-border pt-1' : ''}>
              <button
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={() => {
                  if (item.disabled) return;
                  close(true);
                  item.onSelect();
                }}
                className={`${CARD_OVERFLOW_MENU_ITEM_CLASSNAME} focus:bg-surface-raised focus:outline-none ${
                  item.destructive ? 'text-red-500 dark:text-red-400' : 'text-foreground'
                }`}
              >
                {item.icon}
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
};

export default LocalKbMenu;
