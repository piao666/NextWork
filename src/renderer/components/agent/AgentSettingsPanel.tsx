import './employeeAppearance.css';

import { XMarkIcon } from '@heroicons/react/24/outline';
import { AgentLegacyIdentityCleanupStatus } from '@shared/agent';
import type { Platform } from '@shared/platform';
import { PlatformRegistry } from '@shared/platform';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { ProfileFile } from '../../../shared/agentDistillation/contracts';
import { agentService } from '../../services/agent';
import { waitForAgentCollaborationSave } from '../../services/agentCollaboration';
import { unwrapDistillation } from '../../services/agentDistillation';
import { getProfileValidationError } from '../../services/agentProfileValidation';
import { i18nService } from '../../services/i18n';
import { imService } from '../../services/im';
import { RootState } from '../../store';
import type { Model } from '../../store/slices/modelSlice';
import type { Agent } from '../../types/agent';
import type { DingTalkInstanceConfig, DiscordInstanceConfig, FeishuInstanceConfig, IMGatewayConfig, NimInstanceConfig, PopoInstanceConfig, QQInstanceConfig, TelegramInstanceConfig, WecomInstanceConfig } from '../../types/im';
import { getAgentDisplayName, getAgentDisplayNameById, isDefaultAgentId } from '../../utils/agentDisplay';
import { resolveOpenClawModelRef, toOpenClawModelRef } from '../../utils/openclawModelRef';
import { getVisibleIMPlatforms } from '../../utils/regionFilter';
import Modal from '../common/Modal';
import AgentAvatarPicker from './AgentAvatarPicker';
import AgentCollaborationSelector from './AgentCollaborationSelector';
import AgentConfirmDialog from './AgentConfirmDialog';
import AgentProfileMarkdownEditor from './AgentProfileMarkdownEditor';
import AgentSkillSelector from './AgentSkillSelector';
import { AgentConfirmDialogVariant, AgentDetailTab } from './constants';
import DigitalTwinModelSelector from './DigitalTwinModelSelector';
import EmployeeDeleteDialog from './EmployeeDeleteDialog';

type MultiInstancePlatform = 'dingtalk' | 'feishu' | 'qq' | 'wecom' | 'nim' | 'telegram' | 'discord' | 'popo';
type MultiInstanceConfig = DingTalkInstanceConfig | FeishuInstanceConfig | QQInstanceConfig | WecomInstanceConfig | NimInstanceConfig | TelegramInstanceConfig | DiscordInstanceConfig | PopoInstanceConfig;

const MULTI_INSTANCE_PLATFORMS: MultiInstancePlatform[] = ['dingtalk', 'feishu', 'qq', 'wecom', 'nim', 'telegram', 'discord', 'popo'];

const isMultiInstancePlatform = (platform: Platform): platform is MultiInstancePlatform =>
  MULTI_INSTANCE_PLATFORMS.includes(platform as MultiInstancePlatform);

// 与「我的员工」编辑页（AgentsView）和新建数字员工弹窗（AgentCreateModal）保持同一套长度规则
const AGENT_NAME_MAX_LENGTH = 20;
const AGENT_DESCRIPTION_MAX_LENGTH = 100;

interface AgentSettingsPanelProps {
  agentId: string | null;
  onClose: () => void;
  onSwitchAgent?: (agentId: string) => void;
}

const AgentSettingsPanel: React.FC<AgentSettingsPanelProps> = ({ agentId, onClose }) => {
  const agents = useSelector((state: RootState) => state.agent.agents);
  const availableModels = useSelector((state: RootState) => state.model.availableModels);
  const defaultSelectedModel = useSelector((state: RootState) => state.model.defaultSelectedModel);
  const [, setAgent] = useState<Agent | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [role, setRole] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [identity, setIdentity] = useState('');
  const [userInfo, setUserInfo] = useState('');
  const [icon, setIcon] = useState('');
  const [model, setModel] = useState<Model | null>(null);
  const [workingDirectory, setWorkingDirectory] = useState('');
  const [skillIds, setSkillIds] = useState<string[]>([]);
  const [subagentAllowAgentIds, setSubagentAllowAgentIds] = useState<string[]>([]);
  const [nameTouched, setNameTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [profileRevision, setProfileRevision] = useState('');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showUnsavedConfirm, setShowUnsavedConfirm] = useState(false);
  const [activeTab, setActiveTab] = useState<AgentDetailTab>(AgentDetailTab.Basic);
  const [settingsSubTab, setSettingsSubTab] = useState<'role' | 'identity' | 'soul' | 'user'>('role');

  // IM binding state �?keys are platform names or `platform:<instanceId>` for multi-instance platforms.
  const [imConfig, setImConfig] = useState<IMGatewayConfig | null>(null);
  const [boundKeys, setBoundKeys] = useState<Set<string>>(new Set());
  const [initialBoundKeys, setInitialBoundKeys] = useState<Set<string>>(new Set());
  const isMainAgent = isDefaultAgentId(agentId);

  // Snapshot of initial values for dirty detection
  const initialValuesRef = useRef({
    name: '',
    description: '',
    role: '',
    systemPrompt: '',
    identity: '',
    userInfo: '',
    icon: '',
    model: '',
    workingDirectory: '',
    skillIds: [] as string[],
    subagentAllowAgentIds: [] as string[],
  });

  const handleToggleCollaboration = (collaboratorId: string) => {
    if (saving || !profileRevision) return;
    setSubagentAllowAgentIds(current => current.includes(collaboratorId)
      ? current.filter(id => id !== collaboratorId) : [...current, collaboratorId]);
  };

  const getChangedFields = useCallback((): string[] => {
    const init = initialValuesRef.current;
    const changedFields: string[] = [];
    if (name !== init.name) changedFields.push('name');
    if (description !== init.description) changedFields.push('description');
    if (role !== init.role) changedFields.push('role');
    if (systemPrompt !== init.systemPrompt) changedFields.push('systemPrompt');
    if (identity !== init.identity) changedFields.push('identity');
    if (userInfo !== init.userInfo) changedFields.push('userInfo');
    if (icon !== init.icon) changedFields.push('icon');
    if ((model ? toOpenClawModelRef(model) : '') !== init.model) changedFields.push('model');
    if (workingDirectory !== init.workingDirectory) changedFields.push('workingDirectory');
    if (skillIds.length !== init.skillIds.length || skillIds.some((id, i) => id !== init.skillIds[i])) {
      changedFields.push('skillIds');
    }
    if (
      subagentAllowAgentIds.length !== init.subagentAllowAgentIds.length ||
      subagentAllowAgentIds.some((id, i) => id !== init.subagentAllowAgentIds[i])
    ) {
      changedFields.push('subagentAllowAgentIds');
    }
    if (boundKeys.size !== initialBoundKeys.size || [...boundKeys].some((k) => !initialBoundKeys.has(k))) {
      changedFields.push('imBindings');
    }
    return changedFields;
  }, [
    boundKeys,
    description,
    icon,
    identity,
    initialBoundKeys,
    model,
    name,
    role,
    skillIds,
    subagentAllowAgentIds,
    systemPrompt,
    userInfo,
    workingDirectory,
  ]);

  useEffect(() => {
    if (!agentId) return;
    let cancelled = false;
    setAgent(null);
    setProfileRevision('');
    setActiveTab(AgentDetailTab.Basic);
    setSettingsSubTab('role');
    setShowDeleteConfirm(false);
    setShowUnsavedConfirm(false);
    setNameTouched(false);

    void (async () => {
      await waitForAgentCollaborationSave(agentId);
      const a = await window.electron?.agents?.get(agentId);
      if (!a || cancelled) return;

      const profile = await unwrapDistillation(window.electron.agents.distillation.readProfile(agentId));
      const nextRole = profile.files[ProfileFile.Agents];
      const bootstrapIdentity = profile.files[ProfileFile.Identity];
      const bootstrapSoul = profile.files[ProfileFile.Soul];
      const nextUserInfo = profile.files[ProfileFile.User];
      if (cancelled) return;
      const nextSystemPrompt = bootstrapSoul || a.systemPrompt;
      const nextIdentity = bootstrapIdentity || a.identity;

      setProfileRevision(profile.revision);
      setAgent(a);
      setName(a.name);
      setDescription(a.description);
      setRole(nextRole);
      setSystemPrompt(nextSystemPrompt);
      setIdentity(nextIdentity);
      setUserInfo(nextUserInfo);
      setIcon(a.icon);
      // `agents.model` 空 = 这个员工跟随 auto（2026-10-26 之四，见 CoworkPromptInput
      // 的 persistAgentModelChoice）。**非主 agent 不再兜底成全局默认模型** —— 兜底
      // 会让设置页显示一个用户从没选过的模型，与对话里的 Auto 自相矛盾（用户截图里
      // 「设置页写着默认模型、新对话却是 Auto」那类困惑的来源之一）。空就显示 Auto。
      // 主 agent 的 model 就是 auto 的意图分类基线，保留兜底（它空着时显示服务端默认
      // 才是实话）。
      const resolvedModel = resolveOpenClawModelRef(a.model, availableModels)
        ?? (isMainAgent ? defaultSelectedModel : null);
      const resolvedModelRef = resolvedModel ? toOpenClawModelRef(resolvedModel) : '';
      setModel(resolvedModel);
      setWorkingDirectory(a.workingDirectory ?? '');
      setSkillIds(a.skillIds ?? []);
      setSubagentAllowAgentIds(a.subagentAllowAgentIds ?? []);
      initialValuesRef.current = {
        name: a.name,
        description: a.description,
        role: nextRole,
        systemPrompt: nextSystemPrompt,
        identity: nextIdentity,
        userInfo: nextUserInfo,
        icon: a.icon,
        model: resolvedModelRef,
        workingDirectory: a.workingDirectory ?? '',
        skillIds: a.skillIds ?? [],
        subagentAllowAgentIds: a.subagentAllowAgentIds ?? [],
      };
    })().catch(reason => {
      if (!cancelled) window.dispatchEvent(new CustomEvent('app:showToast', { detail: reason instanceof Error ? reason.message : i18nService.t('agentSaveFailed') }));
    });

    // Load IM config and status for bindings
    imService.loadConfig().then((cfg) => {
      if (cfg && !cancelled) {
        setImConfig(cfg);
        const bindings = cfg.settings?.platformAgentBindings || {};
        // 历史遗留可能有裸 `platform` key（通道级绑定该平台全部实例）。裸 key 不会被
        // per-instance 行匹配 → 该 agent 的 IM tab 显示「未选择」→ 用户重新 toggle →
        // 覆盖别的 agent 的 per-instance key → 死循环。加载时把裸 multi-instance key
        // 展开成该 agent 名下全部 enabled 实例，避免误显示未选择。
        const bound = new Set<string>();
        for (const [key, boundAgentId] of Object.entries(bindings)) {
          if (boundAgentId !== agentId) continue;
          const colonIdx = key.indexOf(':');
          if (colonIdx === -1 && isMultiInstancePlatform(key as Platform)) {
            const insts = (cfg[key as keyof typeof cfg] as { instances?: MultiInstanceConfig[] } | undefined)?.instances || [];
            for (const inst of insts) {
              if (inst.enabled) bound.add(`${key}:${inst.instanceId}`);
            }
          } else {
            bound.add(key);
          }
        }
        setBoundKeys(bound);
        setInitialBoundKeys(new Set(bound));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [agentId, availableModels, defaultSelectedModel, isMainAgent]);

  if (!agentId) return null;

  const handleClose = () => {
    const changedFields = getChangedFields();
    if (changedFields.length > 0) {
      setShowUnsavedConfirm(true);
    } else {
      onClose();
    }
  };

  const handleConfirmDiscard = () => {
    setShowUnsavedConfirm(false);
    onClose();
  };

  const handleCancelDiscard = () => {
    setShowUnsavedConfirm(false);
  };

  const handleTabChange = (targetTab: AgentDetailTab) => {
    if (targetTab === activeTab) return;
    setActiveTab(targetTab);
  };

  const handleSave = async () => {
    if (saving || !profileRevision) return;
    // 与「我的员工」编辑页 / 新建数字员工弹窗同一套规则：名称、描述均为必填
    if (!name.trim() || !description.trim()) return;
    const files = { [ProfileFile.Agents]: role, [ProfileFile.Identity]: identity, [ProfileFile.Soul]: systemPrompt, [ProfileFile.User]: userInfo };
    const validationError = getProfileValidationError(files);
    if (validationError) {
      setActiveTab(AgentDetailTab.Settings);
      setSettingsSubTab(validationError.section);
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: validationError.message }));
      return;
    }
    const changedFields = getChangedFields();
    setSaving(true);
    try {
      const saved = await unwrapDistillation(window.electron.agents.distillation.saveProfile({
        agentId, revision: profileRevision,
        files,
        updates: {
          name: name.trim(), description: description.trim(), model: model ? toOpenClawModelRef(model) : '',
          workingDirectory: workingDirectory.trim(), icon: icon.trim(), skillIds, subagentAllowAgentIds,
          ...(isMainAgent ? {} : { dialogMainTitle: name.trim(), dialogSubTitle: description.trim() }),
        },
      }));
      setProfileRevision(saved.revision);
      initialValuesRef.current.subagentAllowAgentIds = [...subagentAllowAgentIds];
      await agentService.refreshAgentConfiguration(agentId);
      if (changedFields.includes('identity')) {
        const cleanupResult = await agentService.cleanupLegacyIdentityBlock(agentId);
        if (cleanupResult.status === AgentLegacyIdentityCleanupStatus.Failed) {
          console.warn('[AgentSettingsPanel] failed to clean legacy AGENTS.md identity block:', cleanupResult.error);
        }
      }
      // Persist IM bindings if changed
      const bindingsChanged =
        boundKeys.size !== initialBoundKeys.size ||
        [...boundKeys].some((k) => !initialBoundKeys.has(k));
      if (bindingsChanged && imConfig) {
        const currentBindings = { ...(imConfig.settings?.platformAgentBindings || {}) };
        // Remove old bindings for this agent
        for (const key of Object.keys(currentBindings)) {
          if (currentBindings[key] === agentId) {
            delete currentBindings[key];
          }
        }
        if (isMainAgent) {
          // The main agent is the implicit default. Claiming an IM channel means
          // removing any explicit binding held by another agent.
          for (const key of boundKeys) {
            delete currentBindings[key];
          }
        } else {
          for (const key of boundKeys) {
            currentBindings[key] = agentId;
          }
        }

        await imService.persistConfig({
          settings: {
            ...imConfig.settings,
            platformAgentBindings: currentBindings,
          },
        });
        await imService.saveAndSyncConfig();
      }
      onClose();
    } catch (reason) {
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: reason instanceof Error ? reason.message : i18nService.t('agentSaveFailed') }));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (): Promise<boolean> => {
    const success = await agentService.deleteAgent(agentId);
    if (success) {
      onClose();
    }
    return success;
  };

  const handleToggleIMBinding = (key: string) => {
    const next = new Set(boundKeys);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    setBoundKeys(next);
  };

  /** Check if a multi-instance platform has any enabled instances. */
  const getEnabledInstances = (platform: MultiInstancePlatform) => {
    if (!imConfig) return [];
    const cfg = imConfig[platform];
    const instances = cfg?.instances;
    if (!Array.isArray(instances)) return [];
    return instances.filter((inst: MultiInstanceConfig) => inst.enabled);
  };

  const isPlatformConfigured = (platform: Platform): boolean => {
    if (!imConfig) return false;
    if (isMultiInstancePlatform(platform)) {
      return getEnabledInstances(platform).length > 0;
    }
    // email is a multi-instance platform
    if (platform === 'email') {
      return imConfig.email.instances.length > 0;
    }
    const cfg = imConfig[platform as keyof typeof imConfig];
    if (!cfg || typeof cfg !== 'object') return false;
    return 'enabled' in cfg && (cfg as { enabled: boolean }).enabled === true;
  };

  /** Resolve agent name by id */
  const getAgentName = (aid: string): string | null => {
    return getAgentDisplayNameById(aid, agents);
  };

  const nameInputValue = isMainAgent && !nameTouched
    ? getAgentDisplayName({ id: agentId, name })
    : name;

  const tabs: { key: AgentDetailTab; label: string }[] = [
    { key: AgentDetailTab.Basic, label: i18nService.t('agentTabBasic') },
    { key: AgentDetailTab.Settings, label: i18nService.t('employeeSettings') },
    { key: AgentDetailTab.Skills, label: i18nService.t('agentTabSkills') },
    { key: AgentDetailTab.Collaboration, label: i18nService.t('employeeDistillCollaboration') },
    { key: AgentDetailTab.Im, label: i18nService.t('employeeIMBots') },
  ];

  const settingsConfig = settingsSubTab === 'role'
    ? { value: role, onChange: setRole, limit: 8000, label: 'employeeDistillRole', placeholder: 'employeeDistillRoleDefault' }
    : settingsSubTab === 'identity'
      ? { value: identity, onChange: setIdentity, limit: 600, label: 'employeeDistillIdentity', placeholder: 'employeeDistillIdentityDefault' }
      : settingsSubTab === 'soul'
        ? { value: systemPrompt, onChange: setSystemPrompt, limit: 3000, label: 'employeeDistillSoul', placeholder: 'employeeDistillSoulDefault' }
        : { value: userInfo, onChange: setUserInfo, limit: 4000, label: 'employeeDistillUser', placeholder: 'employeeDistillUserDefault' };

  const renderBasicSettings = () => (
    <div className="agent-settings-basic">
      <label>
        <span>{i18nService.t('employeeDistillName')}<b>*</b></span>
        <span className="agent-settings-field">
          <input
            type="text"
            value={nameInputValue}
            onChange={(event) => {
              setNameTouched(true);
              setName(event.target.value.slice(0, AGENT_NAME_MAX_LENGTH));
            }}
            maxLength={AGENT_NAME_MAX_LENGTH}
            placeholder={i18nService.t('agentNamePlaceholder')}
          />
          <small>{nameInputValue.length}/{AGENT_NAME_MAX_LENGTH}</small>
        </span>
      </label>
      <label>
        <span>{i18nService.t('agentDescription')}<b>*</b></span>
        <span className="agent-settings-field agent-settings-description-field">
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value.slice(0, AGENT_DESCRIPTION_MAX_LENGTH))}
            maxLength={AGENT_DESCRIPTION_MAX_LENGTH}
            placeholder={i18nService.t('agentDescriptionPlaceholder')}
          />
          <small>{description.length}/{AGENT_DESCRIPTION_MAX_LENGTH}</small>
        </span>
      </label>
      <div className="agent-settings-model-field">
        <span>{i18nService.t('employeeDefaultModel')}</span>
        <DigitalTwinModelSelector
          availableModels={availableModels}
          value={model}
          placeholder={i18nService.t('selectModel')}
          onChange={setModel}
          compactMenu
        />
      </div>
    </div>
  );

  const renderSettingsEditor = () => (
    <div className="agent-settings-editor-page">
      <div className="agent-settings-subtabs" role="tablist">
        {([
          ['role', 'employeeDistillRole'],
          ['identity', 'employeeDistillIdentity'],
          ['soul', 'employeeDistillSoul'],
          ['user', 'employeeDistillUser'],
        ] as const).map(([key, labelKey]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={settingsSubTab === key}
            onClick={() => setSettingsSubTab(key)}
          >
            {i18nService.t(labelKey)}
          </button>
        ))}
      </div>
      <div className="agent-settings-editor-input">
        <AgentProfileMarkdownEditor
          key={`${agentId}:${settingsSubTab}`}
          value={settingsConfig.value}
          onChange={settingsConfig.onChange}
          maxLength={settingsConfig.limit}
          placeholder={i18nService.t(settingsConfig.placeholder)}
          label={i18nService.t(settingsConfig.label)}
          disabled={saving || !profileRevision}
        />
        <small>{settingsConfig.value.length}/{settingsConfig.limit}</small>
      </div>
    </div>
  );

  const renderCollaborationSettings = () => (
    <AgentCollaborationSelector
      agents={agents}
      currentAgentId={agentId}
      selectedAgentIds={subagentAllowAgentIds}
      hint={i18nService.t('employeeDistillCollaborationHint')}
      emptyText={i18nService.t('agentSubagentsEmpty')}
      onToggle={handleToggleCollaboration}
      saving={saving}
      disabled={saving || !profileRevision}
      className="agent-settings-collaboration"
    />
  );

  const renderToggle = (isOn: boolean) => (
    <span className="agent-settings-im-switch" aria-checked={isOn}>
      <span />
    </span>
  );

  const renderMultiInstancePlatform = (platform: MultiInstancePlatform) => {
    const enabledInstances = getEnabledInstances(platform);
    const logo = PlatformRegistry.logo(platform);
    const bindings = imConfig?.settings?.platformAgentBindings || {};

    if (enabledInstances.length === 0) {
      // No enabled instances �?show disabled row like single-instance unconfigured
      return (
        <div key={platform} className="agent-settings-im-row" aria-disabled="true">
          <img src={logo} alt="" />
          <span className="agent-settings-im-copy">
            <strong>{i18nService.t(platform)}</strong>
            <small>{i18nService.t('agentIMNotConfiguredHint')}</small>
          </span>
          <em>{i18nService.t('agentIMNotConfigured')}</em>
        </div>
      );
    }

    return (
      <div key={platform} className="agent-settings-im-multi">
        {/* Platform header */}
        <div className="hidden">
          <div className="flex h-8 w-8 items-center justify-center">
            <img src={logo} alt={i18nService.t(platform)} className="w-6 h-6 object-contain rounded" />
          </div>
          <span className="text-sm font-semibold text-foreground">
            {i18nService.t(platform)}
          </span>
        </div>
        {/* Instance list */}
        {enabledInstances.map((inst: MultiInstanceConfig) => {
          const bindingKey = `${platform}:${inst.instanceId}`;
          const otherAgentId = bindings[bindingKey];
          const claimingForMain = isMainAgent && boundKeys.has(bindingKey);
          const boundToOther = Boolean(otherAgentId && otherAgentId !== agentId && !claimingForMain && !boundKeys.has(bindingKey));
          const canToggle = !isMainAgent || boundToOther || claimingForMain;
          const isBound = isMainAgent ? claimingForMain || !boundToOther : boundKeys.has(bindingKey);
          const otherAgentName = boundToOther ? getAgentName(otherAgentId ?? '') : null;

          return (
            <div
              key={inst.instanceId}
              className="agent-settings-im-instance"
            >
              {/* Instance toggle row */}
              <div
                className="agent-settings-im-row"
                onClick={() => canToggle && handleToggleIMBinding(bindingKey)}
              >
                <img src={logo} alt="" />
                <div className="agent-settings-im-copy">
                  <span className="w-1.5 h-1.5 rounded-full bg-green-500 flex-shrink-0" />
                  <span className="text-sm text-foreground">
                    {i18nService.t(platform)}
                  </span>
                  {enabledInstances.length > 1 && <small>{inst.instanceName}</small>}
                  {boundToOther && otherAgentName && (
                    <span className="text-xs text-amber-600 dark:text-amber-400 bg-amber-500/10 px-1.5 py-0.5 rounded">
                      {(i18nService.t('agentIMBoundToOther') || '绑给 {agent}').replace('{agent}', otherAgentName)}
                    </span>
                  )}
                </div>
                {renderToggle(isBound)}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const renderSingleInstancePlatform = (platform: Platform) => {
    const logo = PlatformRegistry.logo(platform);
    const configured = isPlatformConfigured(platform);
    const bindings = imConfig?.settings?.platformAgentBindings || {};
    const otherAgentId = bindings[platform];
    const claimingForMain = isMainAgent && boundKeys.has(platform);
    const boundToOther = Boolean(configured && otherAgentId && otherAgentId !== agentId && !claimingForMain && !boundKeys.has(platform));
    const canToggle = configured && (!isMainAgent || boundToOther || claimingForMain);
    const isBound = isMainAgent ? configured && (claimingForMain || !boundToOther) : boundKeys.has(platform);
    const otherAgentName = boundToOther ? getAgentName(otherAgentId ?? '') : null;

    return (
      <div
        key={platform}
        className="agent-settings-im-row agent-settings-im-row-single"
        aria-disabled={!configured}
        onClick={() => canToggle && handleToggleIMBinding(platform)}
      >
        <div className="agent-settings-im-content">
          <div className="agent-settings-im-logo">
            <img src={logo} alt={i18nService.t(platform)} className="w-6 h-6 object-contain rounded" />
          </div>
          <div className="agent-settings-im-copy">
            <div className="text-sm font-medium text-foreground">
              {i18nService.t(platform)}
            </div>
            {!configured && (
              <div className="text-xs text-secondary/50">
                {i18nService.t('agentIMNotConfiguredHint')}
              </div>
            )}
          </div>
          {boundToOther && otherAgentName && (
            <span className="text-xs text-amber-600 dark:text-amber-400 bg-amber-500/10 px-1.5 py-0.5 rounded">
              {(i18nService.t('agentIMBoundToOther') || '�?{agent}').replace('{agent}', otherAgentName)}
            </span>
          )}
        </div>
        <div className="agent-settings-im-status">
          {configured ? (
            renderToggle(isBound)
          ) : (
            <span className="text-xs text-secondary/50">
              {i18nService.t('agentIMNotConfigured')}
            </span>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      <Modal
        onClose={handleClose}
        overlayClassName="agent-settings-overlay"
        className="agent-settings-modal"
      >
        <div className="agent-settings-header">
          <div className="agent-settings-summary">
            <AgentAvatarPicker value={icon} onChange={setIcon} size="large" />
            <div className="agent-settings-summary-copy">
              <strong>{nameInputValue}</strong>
              <span>{description}</span>
            </div>
          </div>
          <button type="button" onClick={handleClose} className="agent-settings-close">
            <XMarkIcon className="h-5 w-5 text-secondary" />
          </button>
        </div>
        {/* Tab bar */}
        <div className="agent-settings-tabs">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => handleTabChange(tab.key)}
              className={`relative ${
                activeTab === tab.key
                  ? 'text-foreground'
                  : 'text-secondary hover:text-foreground'
              }`}
            >
              {tab.label}
              {activeTab === tab.key && (
                <div className="agent-settings-tab-indicator" />
              )}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div className="agent-settings-content">
          {activeTab === AgentDetailTab.Basic && renderBasicSettings()}

          {activeTab === AgentDetailTab.Settings && renderSettingsEditor()}

          {activeTab === AgentDetailTab.Skills && (
            <div className="agent-settings-real-skills">
              <AgentSkillSelector selectedSkillIds={skillIds} onChange={setSkillIds} />
            </div>
          )}

          {activeTab === AgentDetailTab.Collaboration && renderCollaborationSettings()}

          {activeTab === AgentDetailTab.Im && (
            <div className="agent-settings-im-page">
              <p className="agent-settings-im-hint">{i18nService.t('agentIMBindHint')}</p>
              <div className="agent-settings-im-list">
                {PlatformRegistry.platforms
                  .filter((platform) => (getVisibleIMPlatforms(i18nService.getLanguage()) as readonly string[]).includes(platform))
                  .map((platform) => {
                    if (isMultiInstancePlatform(platform)) {
                      return renderMultiInstancePlatform(platform);
                    }
                    return renderSingleInstancePlatform(platform);
                  })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="agent-settings-footer">
          <div className="agent-settings-footer-actions">
            {!isMainAgent && (
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(true)}
                className="agent-settings-delete"
              >
                {i18nService.t('employeeDeleteTwin')}
              </button>
            )}
            <button
              type="button"
              onClick={handleSave}
              disabled={!name.trim() || !description.trim() || saving || !profileRevision}
              className="agent-settings-save"
            >
              {saving ? i18nService.t('saving') : i18nService.t('save')}
            </button>
          </div>
        </div>
      </Modal>

      {showDeleteConfirm && (
        <EmployeeDeleteDialog
          name={name}
          onClose={() => setShowDeleteConfirm(false)}
          onConfirm={handleDelete}
        />
      )}

      {showUnsavedConfirm && (
        <AgentConfirmDialog
          variant={AgentConfirmDialogVariant.Unsaved}
          title={i18nService.t('agentUnsavedTitle')}
          message={i18nService.t('agentUnsavedMessage')}
          cancelLabel={i18nService.t('agentUnsavedStay')}
          confirmLabel={i18nService.t('agentUnsavedDiscard')}
          onCancel={handleCancelDiscard}
          onConfirm={handleConfirmDiscard}
        />
      )}
    </>
  );
};

export default AgentSettingsPanel;
