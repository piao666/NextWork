import { ArrowPathIcon, LinkIcon, TrashIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useState } from 'react';
import { useSelector } from 'react-redux';

import { TIANWEN_DEFAULT_BASE_URL, type TianwenConfig } from '../../../shared/tianwen/constants';
import { i18nService } from '../../services/i18n';
import type { RootState } from '../../store';

interface BindStatus {
  configured: boolean;
  hasKbId: boolean;
  privateDeploy: boolean;
  tenantName?: string;
  boundAt?: string;
}

const TianwenSettings: React.FC = () => {
  const [config, setConfig] = useState<TianwenConfig | null>(null);
  const [bindStatus, setBindStatus] = useState<BindStatus | null>(null);
  const [baseUrlInput, setBaseUrlInput] = useState(TIANWEN_DEFAULT_BASE_URL);
  const [showUnbindConfirm, setShowUnbindConfirm] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isUnbinding, setIsUnbinding] = useState(false);
  const [operationError, setOperationError] = useState('');
  const [operationMessage, setOperationMessage] = useState('');
  const isLoggedIn = useSelector((state: RootState) => state.login.isLoggedIn);
  const electronAPI = window.electron;

  const refreshStatus = useCallback(async () => {
    try {
      const [storedConfig, status] = await Promise.all([
        electronAPI?.tianwen?.getConfig(),
        electronAPI?.tianwen?.getBindStatus(),
      ]);
      setConfig(storedConfig);
      setBindStatus(status);
      setBaseUrlInput(storedConfig?.baseUrl || TIANWEN_DEFAULT_BASE_URL);
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : i18nService.t('tianwenConnectStatusFailed'));
    }
  }, [electronAPI]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const handleConnect = async () => {
    setOperationError('');
    setOperationMessage('');
    if (!isLoggedIn) {
      setOperationError(i18nService.t('tianwenConnectLoginRequired'));
      return;
    }
    setIsConnecting(true);
    try {
      const baseUrl = baseUrlInput.trim().replace(/\/+$/, '') || TIANWEN_DEFAULT_BASE_URL;
      const result = await electronAPI?.tianwen?.connect(baseUrl);
      if (!result?.config?.kbId) {
        throw new Error(i18nService.t('tianwenConnectKbInitFailed'));
      }
      setConfig(result.config);
      setBindStatus({
        configured: true,
        hasKbId: true,
        privateDeploy: false,
        tenantName: result.config.tianwenTenantName,
        boundAt: result.config.boundAt,
      });
      setOperationMessage(
        result.createdUser
          ? i18nService.t('tianwenConnectCreated')
          : i18nService.t('tianwenConnectSuccess'),
      );
      await refreshStatus();
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : i18nService.t('tianwenConnectFailed'));
    } finally {
      setIsConnecting(false);
    }
  };

  const handleUnbind = async () => {
    setIsUnbinding(true);
    setOperationError('');
    setOperationMessage('');
    try {
      const result = await electronAPI?.tianwen?.clearConfig();
      if (!result?.success) throw new Error(i18nService.t('tianwenUnbindFailed'));
      setConfig(null);
      setBindStatus({ configured: false, hasKbId: false, privateDeploy: false });
      setShowUnbindConfirm(false);
      setOperationMessage(i18nService.t('tianwenUnbindSuccess'));
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : i18nService.t('tianwenUnbindFailed'));
    } finally {
      setIsUnbinding(false);
    }
  };

  const handleToggleAutoUpload = async () => {
    if (!config) return;
    const updated = { ...config, autoUpload: config.autoUpload === false };
    await electronAPI?.tianwen?.configure(updated);
    setConfig(updated);
  };

  const isBound = bindStatus?.configured === true;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <LinkIcon className="h-5 w-5 text-neutral-400" />
          <h3 className="text-sm font-medium text-neutral-700">{i18nService.t('tianwenSettingsTitle')}</h3>
        </div>
        <button type="button" onClick={() => void refreshStatus()} className="rounded-md p-1 text-neutral-400 hover:bg-neutral-100">
          <ArrowPathIcon className="h-4 w-4" />
        </button>
      </div>

      <div className="rounded-lg border border-neutral-200 p-3">
        <label className="mb-1 block text-xs text-neutral-400">{i18nService.t('tianwenServiceAddress')}</label>
        <input
          type="text"
          value={baseUrlInput}
          onChange={(event) => setBaseUrlInput(event.target.value)}
          disabled={isBound || isConnecting}
          placeholder={TIANWEN_DEFAULT_BASE_URL}
          className="w-full rounded-md border border-neutral-200 px-3 py-1.5 text-sm font-mono text-neutral-700 disabled:bg-neutral-50 disabled:text-neutral-400"
        />
        <p className="mt-1 text-xs text-neutral-400">{i18nService.t('tianwenServiceAddressHint')}</p>
      </div>

      {operationError && <div className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-600">{operationError}</div>}
      {operationMessage && <div className="rounded-md bg-green-50 px-3 py-2 text-xs text-green-700">{operationMessage}</div>}

      {isBound ? (
        <div className="space-y-3 rounded-lg border border-neutral-200 p-4">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-xs text-neutral-400">{i18nService.t('tianwenStatus')}</span>
              <div className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-green-500" />
                <span className="text-sm text-neutral-700">{i18nService.t('tianwenConnected')}</span>
              </div>
            </div>
            {bindStatus.tenantName && <div className="text-sm text-neutral-700">{bindStatus.tenantName}</div>}
          </div>

          <div className="flex items-center justify-between border-t border-neutral-100 pt-3">
            <div>
              <span className="text-xs text-neutral-400">{i18nService.t('tianwenAutoUpload')}</span>
              <div className="text-sm text-neutral-700">{i18nService.t('tianwenAutoUploadDescription')}</div>
            </div>
            <button
              type="button"
              onClick={() => void handleToggleAutoUpload()}
              className={`relative h-6 w-11 rounded-full transition-colors ${config?.autoUpload !== false ? 'bg-blue-600' : 'bg-neutral-300'}`}
            >
              <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-transform ${config?.autoUpload !== false ? 'left-0.5 translate-x-5' : 'left-0.5'}`} />
            </button>
          </div>

          <div className="flex items-center gap-3">
            <button type="button" disabled={isConnecting} onClick={() => void handleConnect()} className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
              {isConnecting ? i18nService.t('tianwenConnecting') : i18nService.t('tianwenReconnect')}
            </button>
            <button type="button" onClick={() => setShowUnbindConfirm(true)} className="flex items-center gap-1 text-xs text-red-500 hover:text-red-600">
              <TrashIcon className="h-3.5 w-3.5" />
              {i18nService.t('tianwenUnbind')}
            </button>
          </div>

          {showUnbindConfirm && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3">
              <p className="text-xs leading-5 text-red-700">{i18nService.t('tianwenUnbindConfirm')}</p>
              <div className="mt-2 flex justify-end gap-2">
                <button type="button" disabled={isUnbinding} onClick={() => setShowUnbindConfirm(false)} className="rounded-md border border-neutral-200 bg-white px-3 py-1.5 text-xs text-neutral-600 disabled:opacity-50">{i18nService.t('cancel')}</button>
                <button type="button" disabled={isUnbinding} onClick={() => void handleUnbind()} className="rounded-md bg-red-500 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
                  {isUnbinding ? i18nService.t('tianwenUnbinding') : i18nService.t('tianwenUnbind')}
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-neutral-200 p-6 text-center">
          <p className="text-sm text-neutral-500">{i18nService.t('tianwenNotConnected')}</p>
          <p className="mt-1 text-xs text-neutral-400">{i18nService.t('tianwenNotConnectedDescription')}</p>
          <button
            type="button"
            disabled={isConnecting || !isLoggedIn}
            onClick={() => void handleConnect()}
            className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {isConnecting ? i18nService.t('tianwenConnecting') : i18nService.t('tianwenConnect')}
          </button>
          {!isLoggedIn && <p className="mt-2 text-xs text-amber-500">{i18nService.t('tianwenConnectLoginRequired')}</p>}
        </div>
      )}
    </div>
  );
};

export default TianwenSettings;
