import './employeeCreateAppearance.css';

import { XMarkIcon } from '@heroicons/react/24/outline';
import { PlatformRegistry } from '@shared/platform';
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSelector } from 'react-redux';

import { agentService } from '../../services/agent';
import { i18nService } from '../../services/i18n';
import { imService } from '../../services/im';
import { RootState } from '../../store';
import { selectCoworkConfig } from '../../store/selectors/coworkSelectors';
import type { IMGatewayConfig, IMPlatform } from '../../types/im';
import { FALLBACK_AGENT_AVATAR_FILENAME } from '../../utils/agentAvatar';
import { matchesOpenClawModelRef, resolveOpenClawModelRef, toOpenClawModelRef } from '../../utils/openclawModelRef';
import { getVisibleIMPlatforms } from '../../utils/regionFilter';
import Toast from '../common/Toast';
import { getModelSelectorModels } from '../modelSelectorModels';
import AgentSkillSelector from './AgentSkillSelector';
import { EMPLOYEE_AVATAR_PATHS } from './employeeAvatars';
import EmployeeCreateAvatarPicker from './EmployeeCreateAvatarPicker';
import EmployeeTaskErrorIcon from './EmployeeTaskErrorIcon';

const CreateTab = { Basic: 'basic', Skills: 'skills', Settings: 'settings', IM: 'im' } as const;
type CreateTab = typeof CreateTab[keyof typeof CreateTab];
const SettingsTab = { SystemPrompt: 'systemPrompt', Identity: 'identity' } as const;
type SettingsTab = typeof SettingsTab[keyof typeof SettingsTab];

interface AgentCreateModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreateSuccess?: () => void;
  source?: 'home_agent_sidebar' | 'home_agent_sidebar_empty' | 'agents_view' | 'agent_create_modal';
  /** inline 渲染：不 portal 到 body，遮罩 absolute 只盖父级内容区（配合 relative 父容器）。数字员工主页用。 */
  inline?: boolean;
}

const AgentCreateModal: React.FC<AgentCreateModalProps> = ({ isOpen, onClose, onCreateSuccess, inline }) => {
  const availableModels = useSelector((state: RootState) => state.model.availableModels);
  const selectedModel = useSelector((state: RootState) => state.model.selectedModel);
  // 新建数字员工默认工作目录 = 全局默认 projects 目录（设置面板生效值），创建时直接预填，
  // 保证「编辑弹窗默认带出 projects」「使用时也默认落在 projects」。
  const coworkConfig = useSelector(selectCoworkConfig);
  const defaultWorkingDirectory = (coworkConfig.workingDirectory || '').trim();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [identity, setIdentity] = useState('');
  const [icon, setIcon] = useState(EMPLOYEE_AVATAR_PATHS[2]);
  const [agentModel, setAgentModel] = useState('');
  const [skillIds, setSkillIds] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [activeTab, setActiveTab] = useState<CreateTab>(CreateTab.Basic);
  const [isModelDropdownOpen, setIsModelDropdownOpen] = useState(false);
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsTab>(SettingsTab.SystemPrompt);
  const [errorToast, setErrorToast] = useState<string | null>(null);
  const modelDropdownRef = React.useRef<HTMLDivElement>(null);
  const modelOptions = React.useMemo(() => getModelSelectorModels(availableModels).orderedModels, [availableModels]);

  const [imConfig, setImConfig] = useState<IMGatewayConfig | null>(null);
  // 存「完整绑定 key」：多实例渠道为 `platform:instanceId`，单实例渠道为裸 `platform`
  const [boundPlatforms, setBoundPlatforms] = useState<Set<string>>(new Set());

  // 多实例渠道：绑定 key 是 `platform:instanceId`（与 AgentSettingsPanel / openclawConfigSync 对齐）
  // 注：远端 8700a20a 曾删过此 helper（认为 unused），但我们这儿的 per-instance 绑定逻辑仍在使用，故恢复。
  const MULTI_INSTANCE_PLATFORMS: ReadonlySet<string> = new Set(['dingtalk','feishu','qq','wecom','nim','telegram','discord','popo']);
  const isMultiInstancePlatform = (platform: string): boolean => MULTI_INSTANCE_PLATFORMS.has(platform);

  const resetForm = () => {
    setName('');
    setDescription('');
    setSystemPrompt('');
    setIdentity('');
    setIcon(EMPLOYEE_AVATAR_PATHS[2]);
    setAgentModel('');
    setSkillIds([]);
    setActiveTab(CreateTab.Basic);
    setSettingsSubTab(SettingsTab.SystemPrompt);
    setIsModelDropdownOpen(false);
    setBoundPlatforms(new Set());
    setErrorToast(null);
  };

  // 关闭（取消/关闭按钮/创建成功）时清空表单，
  // 避免组件常驻挂载导致下次打开残留上次输入的内容。
  useEffect(() => {
    if (!isOpen) {
      resetForm();
    }
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && selectedModel) {
      setAgentModel(toOpenClawModelRef(selectedModel));
    }
  }, [isOpen, selectedModel]);

  useEffect(() => {
    if (!isOpen) return;
    imService.loadConfig().then((cfg) => {
      if (cfg) setImConfig(cfg);
    });
  }, [isOpen]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(event.target as Node)) {
        setIsModelDropdownOpen(false);
      }
    };

    if (isModelDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isModelDropdownOpen]);

  if (!isOpen) return null;

  const selectedAgentModel = resolveOpenClawModelRef(agentModel, availableModels);

  const showRequiredFieldToast = (fieldLabel: string) => {
    setErrorToast(i18nService.t('employeeRequiredField').replace('{field}', fieldLabel));
    setActiveTab(CreateTab.Basic);
  };

  const handleCreate = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      showRequiredFieldToast(i18nService.t('agentName') || '名称');
      return;
    }
    if (trimmedName.length > 20) {
      return;
    }

    const trimmedDescription = description.trim();
    if (!trimmedDescription) {
      showRequiredFieldToast(i18nService.t('agentDescription') || '描述');
      return;
    }
    if (trimmedDescription.length > 100) {
      return;
    }

    setCreating(true);
    try {
      const agent = await agentService.createAgent({
        name: trimmedName,
        description: trimmedDescription,
        systemPrompt: systemPrompt.trim(),
        identity: identity.trim(),
        icon: icon || FALLBACK_AGENT_AVATAR_FILENAME,
        model: agentModel || '',
        workingDirectory: defaultWorkingDirectory,
        skillIds,
        dialogMainTitle: trimmedName,
        dialogSubTitle: trimmedDescription,
      });
      if (agent) {
        if (boundPlatforms.size > 0 && imConfig) {
          const currentBindings = { ...(imConfig.settings?.platformAgentBindings || {}) };
          // 完整 bindingKey 直达，不裸写 `platform`
          for (const key of boundPlatforms) {
            currentBindings[key] = agent.id;
          }
          await imService.persistConfig({
            settings: {
              ...imConfig.settings,
              platformAgentBindings: currentBindings,
            },
          });
          await imService.saveAndSyncConfig();
        }
        agentService.switchAgent(agent.id);
        onClose();
        resetForm();

        if (onCreateSuccess) {
          onCreateSuccess();
        }
      }
    } finally {
      setCreating(false);
    }
  };

  const handleSaveClick = () => {
    if (creating) return;
    void handleCreate();
  };

  const handleToggleIMBinding = (key: string) => {
    const next = new Set(boundPlatforms);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    setBoundPlatforms(next);
  };

  const isPlatformConfigured = (platform: IMPlatform): boolean => {
    if (!imConfig) return false;
    const cfg = (imConfig as unknown as Record<string, { enabled?: boolean; instances?: Array<{ enabled: boolean }> }>)[platform];
    if (!cfg) return false;
    if (Array.isArray(cfg.instances)) {
      return cfg.instances.some((inst) => inst.enabled === true);
    }
    return cfg.enabled === true;
  };

  const getEnabledInstances = (platform: string): Array<{ instanceId: string; instanceName: string }> => {
    if (!imConfig) return [];
    const cfg = (imConfig as unknown as Record<string, { instances?: Array<{ instanceId: string; instanceName: string; enabled: boolean }> }>)[platform];
    if (!cfg || !Array.isArray(cfg.instances)) return [];
    return cfg.instances.filter((inst) => inst.enabled);
  };

  const tabs: { key: CreateTab; label: string }[] = [
    { key: CreateTab.Basic, label: i18nService.t('agentTabBasic') || 'Basic Info' },
    { key: CreateTab.Skills, label: i18nService.t('agentTabSkills') || 'Skills' },
    { key: CreateTab.Settings, label: i18nService.t('employeeSettings') },
    { key: CreateTab.IM, label: i18nService.t('employeeIMBots') },
  ];

  const isSaveInvalid = !name.trim() || !description.trim() || name.trim().length > 20 || description.trim().length > 100;

  const modalContent = (
    <div
      className={`${inline ? 'absolute' : 'fixed'} employee-create-backdrop inset-0 z-[999] flex items-center justify-center`}
      onClick={(event) => event.stopPropagation()}
    >
      <div
        className="employee-create-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="employee-create-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="employee-create-header">
          <h3 id="employee-create-title">
            {i18nService.t('employeeCreateWelcome')}
          </h3>
          <button type="button" onClick={onClose} aria-label={i18nService.t('close')} className="employee-create-close non-draggable">
            <XMarkIcon className="h-5 w-5 text-secondary" />
          </button>
        </div>

        <div className="employee-create-tabs">
          <div role="tablist">
            {tabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => { setActiveTab(tab.key); setIsModelDropdownOpen(false); }}
                role="tab"
                aria-selected={activeTab === tab.key}
                aria-controls="employee-create-panel"
                id={`employee-create-tab-${tab.key}`}
                className={`px-4 py-2.5 text-sm transition-colors relative ${
                  activeTab === tab.key
                    ? 'text-foreground dark:text-white font-medium'
                    : 'text-secondary hover:text-foreground font-normal'
                }`}
              >
                {tab.label}
                <div
                  className={`absolute left-0 right-0 h-0.5 bg-primary-hover transition-opacity ${
                    activeTab === tab.key ? 'opacity-100' : 'opacity-0'
                  }`}
                  style={{ bottom: '-1px' }}
                />
              </button>
            ))}
          </div>
        </div>

        <div className="employee-create-content"
          data-active-tab={activeTab}
          role="tabpanel"
          id="employee-create-panel"
          aria-labelledby={`employee-create-tab-${activeTab}`}>
          {activeTab === CreateTab.Basic && (
            <div className="employee-create-basic">
              <div className="employee-create-name-row">
                <EmployeeCreateAvatarPicker currentAvatar={icon} onAvatarChange={setIcon} onError={setErrorToast} />
                <div className="employee-create-name">
                  <label htmlFor="employee-create-name" className="block text-sm font-medium mb-3 text-foreground">
                    {i18nService.t('agentName') || 'Name'}<span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      id="employee-create-name"
                      maxLength={20}
                      value={name}
                      onChange={(e) => {
                        const value = e.target.value;
                        if (value.length <= 20) {
                          setName(value);
                        }
                      }}
                      placeholder={i18nService.t('agentNamePlaceholder') || 'Agent name'}
                      className="w-full px-4 py-3 pr-16 rounded-lg text-foreground text-sm border-0 focus:outline-none bg-surface-raised placeholder-muted"
                    />
                    <span className="absolute text-xs pointer-events-none" style={{ right: '16px', bottom: '10px', color: 'var(--lobster-text-muted)' }}>
                      {name.length}/20
                    </span>
                  </div>
                  {name.length > 0 && name.trim().length === 0 && (
                    <p className="text-xs text-red-500 mt-1">{i18nService.t('employeeNameRequired')}</p>
                  )}
                  {name.length > 20 && (
                    <p className="text-xs text-red-500 mt-1">{i18nService.t('employeeNameTooLong')}</p>
                  )}
                </div>
              </div>
              <div className="employee-create-description">
                <label htmlFor="employee-create-description" className="block text-sm font-medium mb-3 text-foreground">
                  {i18nService.t('agentDescription') || 'Description'}<span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <textarea
                    id="employee-create-description"
                    value={description}
                    onChange={(e) => {
                      const value = e.target.value;
                      if (value.length <= 100) {
                        setDescription(value);
                      }
                    }}
                    placeholder={i18nService.t('agentDescriptionPlaceholder') || 'Brief description'}
                    rows={5}
                    maxLength={100}
                    className="w-full px-4 py-3 pb-8 pr-16 rounded-lg text-foreground text-sm resize-none border-0 focus:outline-none bg-surface-raised placeholder-muted"
                  />
                  <div className="absolute text-xs bg-surface-raised px-2 py-1 rounded" style={{ right: '8px', bottom: '12px', color: 'var(--lobster-text-muted)', zIndex: 10 }}>
                    {description.length}/100
                  </div>
                </div>
                {description.length > 100 && (
                  <p className="text-xs text-red-500 mt-1">{i18nService.t('employeeDescriptionTooLong')}</p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium mb-3 text-foreground">
                  {i18nService.t('employeeDefaultModel')}
                </label>
                <div ref={modelDropdownRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setIsModelDropdownOpen(!isModelDropdownOpen)}
                    aria-expanded={isModelDropdownOpen}
                    aria-label={i18nService.t('employeeDefaultModel')}
                    className="employee-create-model-trigger"
                  >
                    <span className="text-foreground">
                      {agentModel
                        ? (selectedAgentModel?.name || agentModel)
                        : (selectedModel?.name || i18nService.t('selectModel'))
                      }
                    </span>
                    <svg className="w-4 h-4 text-secondary" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                    </svg>
                  </button>

                  {isModelDropdownOpen && (
                    <div className="absolute bottom-full mb-1 w-full bg-surface rounded-xl shadow-lg z-50 border border-border overflow-hidden">
                      <div className="max-h-64 overflow-y-auto">
                        {modelOptions.map((m) => (
                          <button
                            key={toOpenClawModelRef(m)}
                            type="button"
                            onClick={() => {
                              setAgentModel(toOpenClawModelRef(m));
                              setIsModelDropdownOpen(false);
                            }}
                            className={`w-full px-4 py-2.5 text-left text-foreground hover:bg-surface-raised flex items-center justify-between transition-colors ${
                              matchesOpenClawModelRef(agentModel, m) ? 'bg-surface-raised/50' : ''
                            }`}
                          >
                            <span className="text-sm">{m.name || m.id}</span>
                            {matchesOpenClawModelRef(agentModel, m) && (
                              <svg className="h-4 w-4 text-primary" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                              </svg>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab === CreateTab.Skills && (
            <AgentSkillSelector
              selectedSkillIds={skillIds}
              onChange={setSkillIds}
            />
          )}

          {activeTab === CreateTab.Settings && (
            <div className="employee-create-settings">
              <div className="employee-create-settings-switch">
                <button type="button" aria-pressed={settingsSubTab === SettingsTab.SystemPrompt} onClick={() => setSettingsSubTab(SettingsTab.SystemPrompt)}>
                  {i18nService.t('employeeSystemPrompt')}
                </button>
                <button type="button" aria-pressed={settingsSubTab === SettingsTab.Identity} onClick={() => setSettingsSubTab(SettingsTab.Identity)}>
                  {i18nService.t('employeeIdentity')}
                </button>
              </div>
              <p className="employee-create-hint">
                <EmployeeTaskErrorIcon className="employee-task-error-icon" aria-hidden="true" />
                {i18nService.t(settingsSubTab === SettingsTab.SystemPrompt ? 'employeeSystemPromptHint' : 'employeeIdentityHint')}
              </p>
              <div className="employee-create-editor">
                <textarea
                  aria-label={i18nService.t(settingsSubTab === SettingsTab.SystemPrompt ? 'employeeSystemPrompt' : 'employeeIdentity')}
                  value={settingsSubTab === SettingsTab.SystemPrompt ? systemPrompt : identity}
                  onChange={(event) => settingsSubTab === SettingsTab.SystemPrompt ? setSystemPrompt(event.target.value) : setIdentity(event.target.value)}
                  maxLength={10000}
                  placeholder={i18nService.t(settingsSubTab === SettingsTab.SystemPrompt ? 'employeeSystemPromptPlaceholder' : 'employeeIdentityPlaceholder')}
                />
                <span className="employee-create-counter">
                  {(settingsSubTab === SettingsTab.SystemPrompt ? systemPrompt : identity).length}/10000
                </span>
              </div>
            </div>
          )}

          {activeTab === CreateTab.IM && (
            <div className="employee-create-im">
              <p className="employee-create-im-hint">
                {i18nService.t('agentIMBindHint') || '选择此员工响应的 IM 渠道'}
              </p>
              <div className="employee-create-im-list">
                {getVisibleIMPlatforms(i18nService.getLanguage())
                  .map((platform) => {
                    const logo = PlatformRegistry.get(platform).logo;
                    const configured = isPlatformConfigured(platform);

                    // 多实例渠道：每题一个 binding key，渲染成「平台头 + 每题 toggle 子行」
                    if (isMultiInstancePlatform(platform)) {
                      const enabledInstances = getEnabledInstances(platform);
                      if (enabledInstances.length === 0) {
                        return (
                          <div key={platform} className="flex items-center justify-between rounded-lg bg-surface border border-border opacity-50" style={{ padding: '12px 16px', height: '64px' }}>
                            <div className="flex items-center gap-3">
                              <div className="flex h-8 w-8 items-center justify-center">
                                <img src={logo} alt={i18nService.t(platform)} className="w-full h-full object-contain rounded" />
                              </div>
                              <div>
                                <div className="text-sm font-medium text-foreground">{i18nService.t(platform)}</div>
                                <div className="text-xs text-secondary/50">
                                  {i18nService.t('agentIMNotConfiguredHint') || '请先在设置 > IM 机器人中配置'}
                                </div>
                              </div>
                            </div>
                            <span className="text-xs text-secondary/50">
                              {i18nService.t('agentIMNotConfigured') || '未配置'}
                            </span>
                          </div>
                        );
                      }
                      return (
                        <div key={platform} className="employee-create-im-instances">
                          {enabledInstances.map((instance) => {
                            const bindingKey = platform + ':' + instance.instanceId;
                            const bound = boundPlatforms.has(bindingKey);
                            return (
                              <button
                                key={instance.instanceId}
                                type="button"
                                className="employee-create-im-instance"
                                role="switch"
                                aria-checked={bound}
                                aria-label={i18nService.t(platform) + ' ' + instance.instanceName}
                                onClick={() => handleToggleIMBinding(bindingKey)}
                              >
                                <img src={logo} alt="" />
                                <span className="employee-create-im-instance-name">
                                  <span>{i18nService.t(platform)}</span>
                                  <span>{instance.instanceName}</span>
                                </span>
                                <span data-employee-create-toggle={bound}><span /></span>
                              </button>
                            );
                          })}
                        </div>
                      );
                    }

                    // 单实例渠道：裸 platform key，单行 toggle
                    const bound = boundPlatforms.has(platform);
                    return (
                      <div
                        key={platform}
                        className={`flex items-center justify-between rounded-lg transition-all bg-surface border border-border ${
                          configured
                            ? 'cursor-pointer'
                            : 'opacity-50'
                        }`}
                        style={{
                          padding: '12px 16px',
                          height: '64px'
                        }}
                        role="switch"
                        aria-checked={bound}
                        aria-disabled={!configured}
                        aria-label={i18nService.t(platform)}
                        tabIndex={configured ? 0 : -1}
                        onKeyDown={(event) => {
                          if (configured && (event.key === 'Enter' || event.key === ' ')) {
                            event.preventDefault();
                            handleToggleIMBinding(platform);
                          }
                        }}
                        onClick={() => configured && handleToggleIMBinding(platform)}
                        onMouseEnter={(e) => {
                          if (configured) {
                            e.currentTarget.style.borderColor = 'var(--lobster-primary-hover)';
                            e.currentTarget.style.boxShadow = '0px 0px 10px 0px rgba(36, 75, 255, 0.2)';
                          }
                        }}
                        onMouseLeave={(e) => {
                          if (configured) {
                            e.currentTarget.style.borderColor = '';
                            e.currentTarget.style.boxShadow = 'none';
                          }
                        }}
                      >
                        <div className="flex items-center gap-3">
                          <div className="flex h-8 w-8 items-center justify-center">
                            <img src={logo} alt={i18nService.t(platform)} className="w-full h-full object-contain rounded" />
                          </div>
                          <div>
                            <div className="text-sm font-medium text-foreground">
                              {i18nService.t(platform)}
                            </div>
                            {!configured && (
                              <div className="text-xs text-secondary/50">
                                {i18nService.t('agentIMNotConfiguredHint') || '请先在设置 > IM 机器人中配置'}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {configured ? (
                            <div
                              data-employee-create-toggle={bound}
                              className={`relative w-9 h-5 rounded-full transition-colors ${
                                bound ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'
                              }`}
                            >
                              <div
                                className={`absolute top-0.5 w-4 h-4 rounded-full bg-surface shadow transition-transform ${
                                  bound ? 'translate-x-4' : 'translate-x-0.5'
                                }`}
                              />
                            </div>
                          ) : (
                            <span className="text-xs text-secondary/50">
                              {i18nService.t('agentIMNotConfigured') || '未配置'}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}
        </div>

        <div className="employee-create-actions">
          <button type="button" onClick={onClose}>
            {i18nService.t('cancel')}
          </button>
          <button
            type="button"
            onClick={handleSaveClick}
            aria-disabled={creating || isSaveInvalid}
            disabled={creating}
            data-primary="true"
          >
            {i18nService.t(creating ? 'creating' : 'save')}
          </button>
        </div>
      </div>

      {errorToast && (
        <Toast
          message={errorToast}
          type="error"
          onClose={() => setErrorToast(null)}
          position="top-center"
        />
      )}
    </div>
  );

  return inline ? modalContent : createPortal(modalContent, document.body);
};

export default AgentCreateModal;
