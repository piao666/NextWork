import { PlusIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '../../services/i18n';
import { handleAvatarImgError, resolveAgentImageAvatarSrc } from '../../utils/agentAvatar';
import { EMPLOYEE_AVATAR_PATHS } from './employeeAvatars';

interface EmployeeCreateAvatarPickerProps {
  currentAvatar: string;
  onAvatarChange: (avatar: string) => void;
  onError: (message: string) => void;
}

const EmployeeCreateAvatarPicker: React.FC<EmployeeCreateAvatarPickerProps> = ({ currentAvatar, onAvatarChange, onError }) => {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!panelRef.current?.contains(event.target as Node) && !triggerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const reposition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = panelRef.current?.offsetWidth || 376;
      const height = panelRef.current?.offsetHeight || 292;
      setPosition({
        left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
        top: Math.max(12, Math.min(rect.bottom + 12, window.innerHeight - height - 12)),
      });
    };
    reposition();
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape, true);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    panelRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape, true);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open]);

  const chooseAvatar = (avatar: string) => {
    onAvatarChange(avatar);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const upload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) && !/\.(jpe?g|png|webp)$/i.test(file.name)) {
      onError(i18nService.t('employeeAvatarFormatError'));
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      onError(i18nService.t('employeeAvatarSizeError'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => chooseAvatar(String(reader.result));
    reader.onerror = () => onError(i18nService.t('employeeAvatarReadError'));
    reader.readAsDataURL(file);
  };

  return (
    <>
      <button ref={triggerRef} type="button" className="employee-create-avatar" aria-label={i18nService.t('employeeChooseAvatar')} aria-expanded={open} onClick={() => setOpen(!open)}>
        <img src={resolveAgentImageAvatarSrc(currentAvatar)} alt="" onError={(event) => { event.currentTarget.onerror = null; event.currentTarget.src = handleAvatarImgError(event.currentTarget.src); }} />
        <span><i className="iconfont icon-NC_icon_qiehuan1" aria-hidden="true" /></span>
      </button>
      <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={upload} hidden />
      {open && createPortal(
        <div ref={panelRef} className="employee-create-avatar-picker" role="group" aria-label={i18nService.t('employeeChooseAvatar')} style={position}>
          {EMPLOYEE_AVATAR_PATHS.map((avatar, index) => (
            <button key={avatar} type="button" aria-label={`${i18nService.t('employeeChooseAvatar')} ${index + 1}`} aria-pressed={currentAvatar === avatar} onClick={() => chooseAvatar(avatar)}>
              <img src={`${import.meta.env.BASE_URL}${avatar}`} alt="" />
            </button>
          ))}
          <button type="button" aria-label={i18nService.t('employeeUploadAvatar')} onClick={() => inputRef.current?.click()}>
            <PlusIcon aria-hidden="true" />
          </button>
        </div>, document.body,
      )}
    </>
  );
};

export default EmployeeCreateAvatarPicker;
