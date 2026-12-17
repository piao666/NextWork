import { PlusIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useRef, useState } from 'react';

import {
  BrowserCredentialSaveMode,
  type BrowserCredentialSaveMode as BrowserCredentialSaveModeValue,
  BrowserCredentialUseMode,
  type BrowserCredentialUseMode as BrowserCredentialUseModeValue,
} from '../../../shared/browserCredentials/constants';
import {
  BrowserDisplayMode,
  BrowserNetworkMode,
  BrowserProfileMode,
  type BrowserWebAccessConfig,
  BrowserWebSearchProvider,
  type BrowserWebSearchProvider as BrowserWebSearchProviderValue,
  normalizeBrowserHostnameList,
} from '../../../shared/browserWebAccess/constants';
import { i18nService } from '../../services/i18n';
import Modal from '../common/Modal';
import ThemedSelect from '../ui/ThemedSelect';
import BrowserCredentialSettings from './BrowserCredentialSettings';

interface BrowserWebAccessSettingsProps {
  value: BrowserWebAccessConfig;
  configuredWebSearchProviders: BrowserWebSearchProviderValue[];
  onChange: (value: BrowserWebAccessConfig) => void;
}

const HostnameListTarget = {
  BlockedHostnames: 'blockedHostnames',
} as const;

type HostnameListTarget = typeof HostnameListTarget[keyof typeof HostnameListTarget];

const SettingRow: React.FC<{
  title: string;
  description?: React.ReactNode;
  control?: React.ReactNode;
  children?: React.ReactNode;
}> = ({ title, description, control, children }) => (
  <div>
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 flex-1">
        <h4 className="text-sm font-medium text-foreground">{title}</h4>
        {description ? <div className="mt-1 text-sm text-secondary">{description}</div> : null}
        {children ? <div className="mt-3">{children}</div> : null}
      </div>
      {control ? <div className="shrink-0">{control}</div> : null}
    </div>
  </div>
);

const HostnameList: React.FC<{
  title: string;
  description: string;
  hostnames: string[];
  onAdd: () => void;
  onRemove: (hostname: string) => void;
}> = ({ title, description, hostnames, onAdd, onRemove }) => (
  <section className="space-y-2">
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <h4 className="text-sm font-medium text-foreground">{title}</h4>
        <p className="mt-1 text-sm text-secondary">{description}</p>
      </div>
      <button
        type="button"
        onClick={onAdd}
        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-surface-raised px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent"
      >
        <PlusIcon className="h-4 w-4" />
        {i18nService.t('add')}
      </button>
    </div>

    <div className="overflow-hidden rounded-lg border border-border bg-background">
      {hostnames.length > 0 ? (
        hostnames.map((hostname, index) => (
          <div
            key={hostname}
            className={`flex min-h-12 items-center justify-between gap-3 px-3 py-2 ${
              index > 0 ? 'border-t border-border' : ''
            }`}
          >
            <span className="truncate text-sm text-foreground">{hostname}</span>
            <button
              type="button"
              onClick={() => onRemove(hostname)}
              className="rounded-md p-1 text-secondary transition-colors hover:bg-surface-raised hover:text-red-500"
              title={i18nService.t('delete')}
            >
              <TrashIcon className="h-4 w-4" />
            </button>
          </div>
        ))
      ) : (
        <div className="px-3 py-3 text-sm text-secondary">
          {i18nService.t('browserHostnameListEmpty')}
        </div>
      )}
    </div>
  </section>
);

const BrowserWebAccessSettings: React.FC<BrowserWebAccessSettingsProps> = ({
  value,
  configuredWebSearchProviders,
  onChange,
}) => {
  const [hostnameDialogTarget, setHostnameDialogTarget] = useState<HostnameListTarget | null>(null);
  const [hostnameDraft, setHostnameDraft] = useState('');
  const hostnameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (hostnameDialogTarget) {
      hostnameInputRef.current?.focus();
    }
  }, [hostnameDialogTarget]);

  const update = (patch: Partial<BrowserWebAccessConfig>) => {
    onChange({
      ...value,
      browserEnabled: true,
      profileMode: BrowserProfileMode.Managed,
      ...patch,
    });
  };

  const updateHostnames = (hostnames: string[]) => {
    update({ blockedHostnames: normalizeBrowserHostnameList(hostnames) });
  };

  const openHostnameDialog = (target: HostnameListTarget) => {
    setHostnameDraft('');
    setHostnameDialogTarget(target);
  };

  const closeHostnameDialog = () => {
    setHostnameDialogTarget(null);
    setHostnameDraft('');
  };

  const normalizedHostnameDraft = normalizeBrowserHostnameList([hostnameDraft])[0] ?? '';
  const headless = value.headless !== false;
  const currentDialogHostnames = hostnameDialogTarget ? value.blockedHostnames : [];
  const canAddHostname = Boolean(
    hostnameDialogTarget
    && normalizedHostnameDraft
    && !currentDialogHostnames.includes(normalizedHostnameDraft),
  );

  const submitHostnameDialog = () => {
    if (!hostnameDialogTarget || !canAddHostname) {
      return;
    }

    updateHostnames([...currentDialogHostnames, normalizedHostnameDraft]);
    closeHostnameDialog();
  };

  const removeHostname = (hostname: string) => {
    updateHostnames(value.blockedHostnames.filter(item => item !== hostname));
  };

  const hostnameDialogTitle = i18nService.t('browserAddBlockedHostnameTitle');
  const hostnameDialogDescription = i18nService.t('browserAddBlockedHostnameDescription');

  const networkModeDescription = value.networkMode === BrowserNetworkMode.Strict
    ? i18nService.t('browserNetworkStrictDescription')
    : i18nService.t('browserNetworkOpenDescription');

  const searchProviderOptions = [
    {
      value: BrowserWebSearchProvider.Auto,
      label: i18nService.t('browserWebSearchProviderAuto'),
    },
    {
      value: BrowserWebSearchProvider.NextWork,
      label: i18nService.t('browserWebSearchProviderNextWork'),
    },
    {
      value: BrowserWebSearchProvider.DuckDuckGo,
      label: `DuckDuckGo (${i18nService.t('browserWebSearchProviderKeyFreeExperimental')})`,
    },
    {
      value: BrowserWebSearchProvider.Gemini,
      label: `Gemini (${i18nService.t(configuredWebSearchProviders.includes(BrowserWebSearchProvider.Gemini)
        ? 'browserWebSearchProviderConfigured'
        : 'browserWebSearchProviderNotConfigured')})`,
    },
    {
      value: BrowserWebSearchProvider.Grok,
      label: `Grok (${i18nService.t(configuredWebSearchProviders.includes(BrowserWebSearchProvider.Grok)
        ? 'browserWebSearchProviderConfigured'
        : 'browserWebSearchProviderNotConfigured')})`,
    },
    {
      value: BrowserWebSearchProvider.Minimax,
      label: `MiniMax (${i18nService.t(configuredWebSearchProviders.includes(BrowserWebSearchProvider.Minimax)
        ? 'browserWebSearchProviderConfigured'
        : 'browserWebSearchProviderNotConfigured')})`,
    },
  ];

  return (
    <>
      <div className="space-y-8">
        <SettingRow
          title={i18nService.t('browserWebSearchSectionTitle')}
          description={i18nService.t('browserWebSearchEnableDescription')}
          control={(
            <button
              type="button"
              role="switch"
              aria-checked={value.webSearch.enabled}
              onClick={() => update({
                webSearch: {
                  ...value.webSearch,
                  enabled: !value.webSearch.enabled,
                },
              })}
              className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors ${
                value.webSearch.enabled ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 translate-y-0.5 rounded-full bg-surface shadow-sm transition-transform ${
                  value.webSearch.enabled ? 'translate-x-[22px]' : 'translate-x-0.5'
                }`}
              />
            </button>
          )}
        />

        {value.webSearch.enabled ? (
          <SettingRow
            title={i18nService.t('browserWebSearchProviderTitle')}
            description={i18nService.t('browserWebSearchProviderDescription')}
            control={(
              <div className="w-[300px]">
                <ThemedSelect
                  id="browser-web-search-provider"
                  value={value.webSearch.provider}
                  onChange={(provider) => update({
                    webSearch: {
                      ...value.webSearch,
                      provider: provider as BrowserWebSearchProviderValue,
                    },
                  })}
                  options={searchProviderOptions}
                />
              </div>
            )}
          />
        ) : null}

        <SettingRow
          title={i18nService.t('browserDisplayModeTitle')}
          description={value.displayMode === BrowserDisplayMode.InApp
            ? i18nService.t('browserDisplayModeInAppDescription')
            : i18nService.t('browserDisplayModeExternalDescription')}
          control={(
            <div className="w-[300px]">
              <ThemedSelect
                id="browser-display-mode"
                value={value.displayMode}
                onChange={(mode) => update({ displayMode: mode as BrowserDisplayMode })}
                options={[
                  {
                    value: BrowserDisplayMode.InApp,
                    label: i18nService.t('browserDisplayModeInApp'),
                  },
                  {
                    value: BrowserDisplayMode.External,
                    label: i18nService.t('browserDisplayModeExternal'),
                  },
                ]}
              />
            </div>
          )}
        />

        {value.displayMode === BrowserDisplayMode.External ? (
          <SettingRow
            title={i18nService.t('browserHeadless')}
            description={i18nService.t('browserHeadlessDescription')}
            control={(
              <button
                type="button"
                role="switch"
                aria-checked={headless}
                aria-label={i18nService.t('browserHeadless')}
                onClick={() => update({ headless: !headless })}
                className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors ${
                  headless ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 translate-y-0.5 rounded-full bg-surface shadow-sm transition-transform ${
                    headless ? 'translate-x-[22px]' : 'translate-x-0.5'
                  }`}
                />
              </button>
            )}
          />
        ) : null}

        <SettingRow
          title={i18nService.t('browserCredentialUseModeTitle')}
          description={value.credentialUseMode === BrowserCredentialUseMode.Disabled
            ? i18nService.t('browserCredentialUseModeDisabledDescription')
            : value.credentialUseMode === BrowserCredentialUseMode.OncePerTask
              ? i18nService.t('browserCredentialUseModeOncePerTaskDescription')
              : i18nService.t('browserCredentialUseModeAlwaysAskDescription')}
          control={(
            <div className="w-[300px]">
              <ThemedSelect
                id="browser-credential-use-mode"
                value={value.credentialUseMode}
                onChange={(mode) => update({
                  credentialUseMode: mode as BrowserCredentialUseModeValue,
                })}
                options={[
                  {
                    value: BrowserCredentialUseMode.AlwaysAsk,
                    label: i18nService.t('browserCredentialUseModeAlwaysAsk'),
                  },
                  {
                    value: BrowserCredentialUseMode.OncePerTask,
                    label: i18nService.t('browserCredentialUseModeOncePerTask'),
                  },
                  {
                    value: BrowserCredentialUseMode.Disabled,
                    label: i18nService.t('browserCredentialUseModeDisabled'),
                  },
                ]}
              />
            </div>
          )}
        />

        <SettingRow
          title={i18nService.t('browserCredentialSaveModeTitle')}
          description={value.credentialSaveMode === BrowserCredentialSaveMode.Never
            ? i18nService.t('browserCredentialSaveModeNeverDescription')
            : i18nService.t('browserCredentialSaveModeAskDescription')}
          control={(
            <div className="w-[300px]">
              <ThemedSelect
                id="browser-credential-save-mode"
                value={value.credentialSaveMode}
                onChange={(mode) => update({
                  credentialSaveMode: mode as BrowserCredentialSaveModeValue,
                })}
                options={[
                  {
                    value: BrowserCredentialSaveMode.Ask,
                    label: i18nService.t('browserCredentialSaveModeAsk'),
                  },
                  {
                    value: BrowserCredentialSaveMode.Never,
                    label: i18nService.t('browserCredentialSaveModeNever'),
                  },
                ]}
              />
            </div>
          )}
        />

        <SettingRow
          title={i18nService.t('browserNetworkSectionTitle')}
          description={networkModeDescription}
          control={(
            <div className="w-[300px]">
              <ThemedSelect
                id="browser-network-mode"
                value={value.networkMode}
                onChange={(mode) => update({ networkMode: mode as BrowserNetworkMode })}
                options={[
                  { value: BrowserNetworkMode.ProxyCompatible, label: i18nService.t('browserNetworkOpen') },
                  { value: BrowserNetworkMode.Strict, label: i18nService.t('browserNetworkStrict') },
                ]}
              />
            </div>
          )}
        />

        <HostnameList
          title={i18nService.t('browserBlockedHostnames')}
          description={i18nService.t('browserBlockedHostnamesDescription')}
          hostnames={value.blockedHostnames}
          onAdd={() => openHostnameDialog(HostnameListTarget.BlockedHostnames)}
          onRemove={removeHostname}
        />

        <BrowserCredentialSettings />

      </div>

      {hostnameDialogTarget ? (
        <Modal
          onClose={closeHostnameDialog}
          onEscape={closeHostnameDialog}
          overlayClassName="fixed inset-0 z-[3100] flex items-center justify-center bg-black/25"
          className="w-full max-w-[420px] rounded-2xl border border-border bg-background p-5 shadow-modal"
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-foreground">{hostnameDialogTitle}</h3>
              <p className="mt-2 text-sm text-secondary">{hostnameDialogDescription}</p>
            </div>
            <button
              type="button"
              onClick={closeHostnameDialog}
              className="rounded-md p-1 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
            >
              <XMarkIcon className="h-4 w-4" />
            </button>
          </div>

          <input
            ref={hostnameInputRef}
            type="text"
            value={hostnameDraft}
            onChange={(event) => setHostnameDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submitHostnameDialog();
              }
            }}
            placeholder={i18nService.t('browserHostnameInputPlaceholder')}
            className="mt-4 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm text-foreground outline-none placeholder:text-secondary focus:border-primary focus:ring-1 focus:ring-primary/40"
          />

          <div className="mt-4 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={closeHostnameDialog}
              className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-raised"
            >
              {i18nService.t('cancel')}
            </button>
            <button
              type="button"
              onClick={submitHostnameDialog}
              disabled={!canAddHostname}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:bg-gray-400 disabled:text-white"
            >
              {i18nService.t('add')}
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
};

export default BrowserWebAccessSettings;
