import './digitalTwinModelSelector.css';

import { ChevronDownIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '../../services/i18n';
import type { Model } from '../../store/slices/modelSlice';
import AutoModeIcon from '../icons/AutoModeIcon';
import ModelSelectionCheckIcon from '../icons/ModelSelectionCheckIcon';
import ModelIcon from '../ModelIcon';
import { getModelSelectorModels } from '../modelSelectorModels';

interface DigitalTwinModelSelectorProps {
  availableModels: Model[];
  value: Model | null;
  onChange: (model: Model | null) => void;
  placeholder: string;
  disabled?: boolean;
  compactMenu?: boolean;
}

const DigitalTwinModelSelector: React.FC<DigitalTwinModelSelectorProps> = ({
  availableModels,
  value,
  onChange,
  placeholder,
  disabled = false,
  compactMenu = false,
}) => {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const lastManualModelRef = useRef<Model | null>(value);
  const models = useMemo(() => getModelSelectorModels(availableModels).orderedModels, [availableModels]);

  useEffect(() => {
    if (value) lastManualModelRef.current = value;
  }, [value]);

  const updateMenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportPadding = 8;
    const menuWidth = compactMenu ? 350 : 400;
    const width = Math.min(menuWidth, window.innerWidth - viewportPadding * 2);
    const left = Math.min(Math.max(viewportPadding, rect.left), window.innerWidth - width - viewportPadding);
    const preferredHeight = Math.min(232, models.length * 36 + 53);
    const spaceBelow = window.innerHeight - rect.bottom - viewportPadding;
    const openBelow = spaceBelow >= preferredHeight || rect.top < preferredHeight;
    setMenuStyle({
      position: 'fixed',
      zIndex: 10020,
      width,
      left,
      top: openBelow ? rect.bottom + 4 : undefined,
      bottom: openBelow ? undefined : window.innerHeight - rect.top + 4,
      maxHeight: Math.max(80, Math.min(232, openBelow ? spaceBelow : rect.top - viewportPadding)),
    });
  }, [compactMenu, models.length]);

  useLayoutEffect(() => {
    if (!open) return;
    updateMenuPosition();
  }, [open, updateMenuPosition]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const handleViewportChange = () => updateMenuPosition();
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [open, updateMenuPosition]);

  return (
    <div ref={rootRef} className="digital-twin-model-selector">
      <button
        ref={triggerRef}
        type="button"
        className="digital-twin-model-trigger"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(current => !current)}
      >
        <span className="digital-twin-model-value">
          {value ? <ModelIcon model={value} /> : <AutoModeIcon />}
          <span>{value?.name || i18nService.t('modelAutoModeLabel') || placeholder}</span>
        </span>
        <ChevronDownIcon aria-hidden="true" />
      </button>

      {open && createPortal(
        <div
          ref={menuRef}
          className="digital-twin-model-menu"
          data-compact-menu={compactMenu}
          style={menuStyle}
        >
          <button
            type="button"
            className="digital-twin-model-auto"
            role="switch"
            aria-checked={!value}
            onClick={() => {
              if (value) {
                lastManualModelRef.current = value;
                onChange(null);
                setOpen(false);
                return;
              }
              const lastManualModel = lastManualModelRef.current;
              const fallbackModel = models.find(model => (
                model.id === lastManualModel?.id
                && model.providerKey === lastManualModel.providerKey
              )) ?? models[0];
              if (fallbackModel) onChange(fallbackModel);
              setOpen(false);
            }}
          >
            <AutoModeIcon />
            <span>{i18nService.t('modelAutoModeLabel')}</span>
            <span className="digital-twin-model-auto-switch" aria-hidden="true">
              <span />
            </span>
          </button>
          <span className="digital-twin-model-divider" aria-hidden="true" />
          {models.map(model => {
            const selected = value?.id === model.id && value?.providerKey === model.providerKey;
            return (
              <button
                key={`${model.providerKey || ''}:${model.id}`}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  onChange(model);
                  setOpen(false);
                }}
              >
                <ModelIcon model={model} />
                <span>{model.name || model.id}</span>
                <span className="digital-twin-model-check" aria-hidden="true">
                  {selected && <ModelSelectionCheckIcon />}
                </span>
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </div>
  );
};

export default DigitalTwinModelSelector;
