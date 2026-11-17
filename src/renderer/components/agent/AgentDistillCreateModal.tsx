import './employeeCreateAppearance.css';
import './employeeDistillAppearance.css';

import { XMarkIcon } from '@heroicons/react/24/outline';
import { PlatformRegistry } from '@shared/platform';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSelector } from 'react-redux';

import { DISTILLATION_EXTENSIONS, type DistillationJob, DistillationLimits, DistillationStatus, type InitialProfile, isDistillationActive, ProfileFile } from '../../../shared/agentDistillation/contracts';
import { MaterialIssue } from '../../../shared/agentDistillation/materialPreflight';
import { unwrapDistillation, useDistillationJobs } from '../../services/agentDistillation';
import { i18nService } from '../../services/i18n';
import { imService } from '../../services/im';
import type { RootState } from '../../store';
import type { Model } from '../../store/slices/modelSlice';
import type { IMGatewayConfig, IMPlatform } from '../../types/im';
import { getAgentDisplayName } from '../../utils/agentDisplay';
import { toOpenClawModelRef } from '../../utils/openclawModelRef';
import { getVisibleIMPlatforms } from '../../utils/regionFilter';
import GeneratedFileTypeIcon from '../artifacts/GeneratedFileTypeIcon';
import Toast from '../common/Toast';
import EmployeeIcon from '../icons/EmployeeIcon';
import { EmployeeIconName } from '../icons/employeeIconData';
import AgentAvatarIcon from './AgentAvatarIcon';
import AgentProfileMarkdownEditor from './AgentProfileMarkdownEditor';
import AgentSkillSelector from './AgentSkillSelector';
import DigitalTwinModelSelector from './DigitalTwinModelSelector';
import DistillationProgressDialog from './DistillationProgressDialog';
import { EMPLOYEE_AVATAR_PATHS } from './employeeAvatars';
import EmployeeCreateAvatarPicker from './EmployeeCreateAvatarPicker';
import EmployeeHintIcon from './EmployeeHintIcon';
import { useMaterialInspection } from './useMaterialInspection';

const DistillTab = {
  Basic: 'basic',
  Settings: 'settings',
  Skills: 'skills',
  Collaboration: 'collaboration',
  IM: 'im',
} as const;

type DistillTab = typeof DistillTab[keyof typeof DistillTab];

const SettingsSection = {
  Role: 'role',
  Identity: 'identity',
  Soul: 'soul',
  User: 'user',
} as const;

type SettingsSection = typeof SettingsSection[keyof typeof SettingsSection];

const settingsProfileFiles: Record<SettingsSection, ProfileFile> = {
  [SettingsSection.Role]: ProfileFile.Agents,
  [SettingsSection.Identity]: ProfileFile.Identity,
  [SettingsSection.Soul]: ProfileFile.Soul,
  [SettingsSection.User]: ProfileFile.User,
};

const FileUploadStatus = {
  Uploading: 'uploading',
  Success: 'success',
  Error: 'error',
} as const;

interface AgentDistillCreateModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated?: (agentId: string, job?: DistillationJob) => void;
  onStarted?: (job: DistillationJob) => void;
  inline?: boolean;
}

interface ExperienceFile {
  id: string;
  file: File;
}

interface TooltipPosition {
  left: number;
  top: number;
  arrowLeft: number;
  below: boolean;
}

const MAX_NAME_LENGTH = DistillationLimits.Name;
const MAX_MATERIAL_NOTE_LENGTH = 100;
const MAX_FILE_COUNT = DistillationLimits.FileCount;
const MAX_FILE_SIZE = DistillationLimits.FileBytes;
const ACCEPTED_FILE_EXTENSIONS = new Set(DISTILLATION_EXTENSIONS);

const MULTI_INSTANCE_PLATFORMS: ReadonlySet<string> = new Set(['dingtalk', 'feishu', 'qq', 'wecom', 'nim', 'telegram', 'discord', 'popo', 'email']);

const getFileExtension = (fileName: string): string => fileName.split('.').pop()?.toLowerCase() || '';

const formatFileSize = (bytes: number): string => {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

const createSettingsValues = (): Record<SettingsSection, string> => ({
  [SettingsSection.Role]: i18nService.t('employeeDistillRoleDefault'),
  [SettingsSection.Identity]: i18nService.t('employeeDistillIdentityDefault'),
  [SettingsSection.Soul]: i18nService.t('employeeDistillSoulDefault'),
  [SettingsSection.User]: i18nService.t('employeeDistillUserDefault'),
});

const AgentDistillCreateModal: React.FC<AgentDistillCreateModalProps> = ({ isOpen, onClose, onCreated, onStarted, inline }) => {
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const requestId = useRef(crypto.randomUUID());
  const openedJob = useRef('');
  const submitting = useRef(false);
  const [jobId, setJobId] = useState('');
  const [starting, setStarting] = useState(false);
  const { jobs, refresh } = useDistillationJobs();
  const job = jobs.find(item => item.id === jobId);
  const agents = useSelector((state: RootState) => state.agent.agents);
  const { availableModels } = useSelector((state: RootState) => state.model);
  const [selectedModel, setModelOverride] = useState<Model | null>(null);
  const [activeTab, setActiveTab] = useState<DistillTab>(DistillTab.Basic);
  const [activeSettingsSection, setActiveSettingsSection] = useState<SettingsSection>(SettingsSection.Role);
  const [icon, setIcon] = useState(EMPLOYEE_AVATAR_PATHS[2]);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [taskPlan, setTaskPlan] = useState('');
  const [materialNote, setMaterialNote] = useState('');
  const [experienceFiles, setExperienceFiles] = useState<ExperienceFile[]>([]);
  const [settingsValues, setSettingsValues] = useState<Record<SettingsSection, string>>(createSettingsValues);
  const [initialProfile, setInitialProfile] = useState<InitialProfile>({});
  const [isDragging, setIsDragging] = useState(false);
  const [errorToast, setErrorToast] = useState<string | null>(null);
  const [fileRequirementsTooltip, setFileRequirementsTooltip] = useState<TooltipPosition | null>(null);
  const [skillIds, setSkillIds] = useState<string[]>([]);
  const [collaboratorAgentIds, setCollaboratorAgentIds] = useState<string[]>([]);
  const [imConfig, setImConfig] = useState<IMGatewayConfig | null>(null);
  const [boundPlatforms, setBoundPlatforms] = useState<Set<string>>(new Set());
  const modelRef = selectedModel ? toOpenClawModelRef(selectedModel) : '';
  const inspection = useMaterialInspection(experienceFiles, modelRef, isOpen && !starting && !jobId);

  const resetForm = useCallback(() => {
    requestId.current = crypto.randomUUID();
    setJobId('');
    setStarting(false);
    setActiveTab(DistillTab.Basic);
    setActiveSettingsSection(SettingsSection.Role);
    setIcon(EMPLOYEE_AVATAR_PATHS[2]);
    setName('');
    setModelOverride(null);
    setGoal('');
    setTaskPlan('');
    setMaterialNote('');
    setExperienceFiles([]);
    setIsDragging(false);
    setErrorToast(null);
    setFileRequirementsTooltip(null);
    setSkillIds([]);
    setCollaboratorAgentIds([]);
    setSettingsValues(createSettingsValues());
    setInitialProfile({});
    setBoundPlatforms(new Set());
    setImConfig(null);
  }, []);

  useEffect(() => {
    if (!isOpen) resetForm();
  }, [isOpen, resetForm]);

  useEffect(() => {
    if (!isOpen || !job || job.status !== DistillationStatus.Succeeded || openedJob.current === job.id) return;
    openedJob.current = job.id;
    onCreated?.(job.agentId, job);
    onClose();
  }, [isOpen, job, onClose, onCreated]);

  useEffect(() => {
    if (isOpen && job && !isDistillationActive(job.status) && job.status !== DistillationStatus.Succeeded) onClose();
  }, [isOpen, job, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    void imService.loadConfig().then((config) => {
      if (active && config) setImConfig(config);
    });
    return () => { active = false; };
  }, [isOpen]);

  if (!isOpen) return null;

  if (starting || jobId) {
    if (!job || isDistillationActive(job.status) || job.status === DistillationStatus.Succeeded) {
      return <DistillationProgressDialog job={job} onBackground={onClose} inline={inline} />;
    }
    return null;
  }

  const tabs: { key: DistillTab; label: string }[] = [
    { key: DistillTab.Basic, label: i18nService.t('agentTabBasic') },
    { key: DistillTab.Settings, label: i18nService.t('employeeSettings') },
    { key: DistillTab.Skills, label: i18nService.t('agentTabSkills') },
    { key: DistillTab.Collaboration, label: i18nService.t('employeeDistillCollaboration') },
    { key: DistillTab.IM, label: i18nService.t('employeeIMBots') },
  ];

  const settingsSections: { key: SettingsSection; label: string; limit: number }[] = [
    { key: SettingsSection.Role, label: i18nService.t('employeeDistillRole'), limit: 8000 },
    { key: SettingsSection.Identity, label: i18nService.t('employeeDistillIdentity'), limit: 600 },
    { key: SettingsSection.Soul, label: i18nService.t('employeeDistillSoul'), limit: DistillationLimits.InitialSoulCharacters },
    { key: SettingsSection.User, label: i18nService.t('employeeDistillUser'), limit: 4000 },
  ];

  const removeExperienceFile = (id: string) => {
    setExperienceFiles(current => current.filter(item => item.id !== id));
  };

  const addFiles = (files: File[]) => {
    const availableSlots = Math.max(0, MAX_FILE_COUNT - experienceFiles.length);
    if (availableSlots === 0) {
      setErrorToast(i18nService.t('employeeDistillFileCountError'));
      return;
    }
    const queuedFiles: ExperienceFile[] = [];
    for (const file of files) {
      if (queuedFiles.length >= availableSlots) break;
      const id = `${file.name}-${file.size}-${file.lastModified}-${crypto.randomUUID()}`;
      if (!ACCEPTED_FILE_EXTENSIONS.has(getFileExtension(file.name))) {
        const errorMessage = i18nService.t('employeeDistillFileFormatError').replace('{name}', file.name);
        setErrorToast(errorMessage);
        continue;
      }
      if (file.size > MAX_FILE_SIZE) {
        const errorMessage = i18nService.t('employeeDistillFileSizeError').replace('{name}', file.name);
        setErrorToast(errorMessage);
        continue;
      }
      queuedFiles.push({ id, file });
    }
    if (files.length > availableSlots) setErrorToast(i18nService.t('employeeDistillFileCountError'));
    if (queuedFiles.length > 0) {
      setExperienceFiles(current => [...current, ...queuedFiles].slice(0, MAX_FILE_COUNT));
    }
  };

  const handleSubmit = async () => {
    if (submitting.current || starting || jobId) return;
    const submittedRequestId = requestId.current;
    if (!inspection.ready) {
      setActiveTab(DistillTab.Basic);
      setErrorToast(inspection.error || i18nService.t('employeeDistillFilesChecking'));
      return;
    }
    if (!name.trim()) {
      setActiveTab(DistillTab.Basic);
      setErrorToast(i18nService.t('employeeDistillNameRequired'));
      return;
    }
    if (!goal.trim()) {
      setActiveTab(DistillTab.Basic);
      setErrorToast(i18nService.t('employeeDistillGoalRequired'));
      return;
    }
    submitting.current = true;
    setStarting(true);
    try {
      const model = selectedModel ? toOpenClawModelRef(selectedModel) : '';
      if (selectedModel && !model) throw new Error(i18nService.t('distillation.error.model_unavailable'));
      const created = await unwrapDistillation(window.electron.agents.distillation.start({
        requestId: submittedRequestId, name: name.trim(), goal: goal.trim(), taskPlan,
        model,
        icon, skillIds, collaboratorAgentIds,
        initialProfile, imBindings: [...boundPlatforms],
        files: experienceFiles.map(item => ({
          path: window.electron.dialog.getPathForFile?.(item.file) ?? '', name: item.file.name,
          note: materialNote.slice(0, DistillationLimits.Note),
        })),
      }));
      onStarted?.(created);
      if (requestId.current !== submittedRequestId) return;
      setJobId(created.id);
      await refresh();
    } catch (reason) {
      if (requestId.current === submittedRequestId) setErrorToast(reason instanceof Error ? reason.message : i18nService.t('distillation.error.model_failed'));
    } finally { submitting.current = false; if (requestId.current === submittedRequestId) setStarting(false); }
  };

  const isSubmitDisabled = starting || Boolean(jobId) || !name.trim() || !goal.trim() || !inspection.ready;
  const currentSettings = settingsSections.find((section) => section.key === activeSettingsSection) || settingsSections[0];
  const currentSettingsValue = settingsValues[activeSettingsSection];
  const uploadTitle = experienceFiles.length > 0
    ? i18nService.t('employeeDistillUploadRemaining').replace('{count}', String(MAX_FILE_COUNT - experienceFiles.length))
    : i18nService.t('employeeDistillUploadTitle');

  const showFileRequirementsTooltip = (element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    const anchorCenter = rect.left + rect.width / 2;
    const left = Math.max(8, Math.min(anchorCenter - 265 / 2, window.innerWidth - 273));
    const below = rect.top < 160;
    setFileRequirementsTooltip({
      left,
      top: below ? rect.bottom + 10 : rect.top - 10,
      arrowLeft: Math.max(10, Math.min(anchorCenter - left, 255)),
      below,
    });
  };

  const toggleIMBinding = (bindingKey: string) => setBoundPlatforms(current => {
    const next = new Set(current);
    if (next.has(bindingKey)) next.delete(bindingKey);
    else next.add(bindingKey);
    return next;
  });

  const toggleCollaborator = (agentId: string) => {
    setCollaboratorAgentIds((current) => (
      current.includes(agentId)
        ? current.filter((id) => id !== agentId)
        : [...current, agentId]
    ));
  };

  const isPlatformConfigured = (platform: IMPlatform): boolean => {
    if (!imConfig) return false;
    const config = (imConfig as unknown as Record<string, { enabled?: boolean; instances?: Array<{ enabled: boolean }> }>)[platform];
    if (!config) return false;
    return Array.isArray(config.instances) ? config.instances.some((instance) => instance.enabled) : config.enabled === true;
  };

  const getEnabledInstances = (platform: string): Array<{ instanceId: string; instanceName: string }> => {
    if (!imConfig) return [];
    const config = (imConfig as unknown as Record<string, { instances?: Array<{ instanceId: string; instanceName: string; enabled: boolean }> }>)[platform];
    return config?.instances?.filter((instance) => instance.enabled) || [];
  };

  const availableCollaborators = agents.filter((agent) => agent.enabled && agent.id !== 'main');

  const modalContent = (
    <div className={`${inline ? 'absolute' : 'fixed'} employee-distill-backdrop inset-0 z-[999]`} onClick={(event) => event.stopPropagation()}>
      <section className="employee-distill-modal" data-active-tab={activeTab} role="dialog" aria-modal="true" aria-labelledby="employee-distill-title">
        <header className="employee-distill-header">
          <div className="employee-distill-title-row">
            <div className="employee-distill-title-copy">
              <h2 id="employee-distill-title">{i18nService.t('employeeDistillCreateTitle')}</h2>
              <span aria-hidden="true" />
              <p>{i18nService.t('employeeDistillIntroTitle')}</p>
            </div>
            <button type="button" className="employee-distill-close" aria-label={i18nService.t('close')} onClick={onClose}>
              <EmployeeIcon name={EmployeeIconName.Close} />
            </button>
          </div>
          <nav className="employee-distill-tabs" aria-label={i18nService.t('employeeDistillCreateTitle')}>
            {tabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                aria-pressed={activeTab === tab.key}
                onClick={() => setActiveTab(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </nav>
        </header>

        {!jobId && <>
        {activeTab === DistillTab.Basic && (
          <div className="employee-distill-basic-scroll">
            <div className="employee-distill-basic-form">
              <div className="employee-distill-name-row">
                <EmployeeCreateAvatarPicker currentAvatar={icon} onAvatarChange={setIcon} onError={setErrorToast} />
                <div className="employee-distill-form-section employee-distill-name-section">
                  <label htmlFor="employee-distill-name">{i18nService.t('employeeDistillName')}<span>*</span></label>
                  <div className="employee-distill-input-wrap">
                    <input id="employee-distill-name" value={name} maxLength={MAX_NAME_LENGTH} placeholder={i18nService.t('employeeDistillNamePlaceholder')} onChange={(event) => setName(event.target.value)} />
                    <span>{name.length}/{MAX_NAME_LENGTH}</span>
                  </div>
                </div>
              </div>

              <div className="employee-distill-form-section">
                <label htmlFor="employee-distill-goal">{i18nService.t('employeeDistillGoal')}<span>*</span></label>
                <textarea id="employee-distill-goal" maxLength={DistillationLimits.Goal} value={goal} placeholder={i18nService.t('employeeDistillGoalPlaceholder')} onChange={(event) => setGoal(event.target.value)} />
              </div>

              <div className="employee-distill-form-section">
                <label htmlFor="employee-distill-task-plan">{i18nService.t('employeeDistillTaskPlan')}</label>
                <textarea id="employee-distill-task-plan" maxLength={DistillationLimits.TaskPlan} value={taskPlan} placeholder={i18nService.t('employeeDistillTaskPlanPlaceholder')} onChange={(event) => setTaskPlan(event.target.value)} />
              </div>

              <div className="employee-distill-upload-section">
                <div className="employee-distill-upload-heading">
                  <label>{i18nService.t('employeeDistillExperience')}</label>
                  <div
                    className="employee-distill-file-requirements"
                    tabIndex={0}
                    onMouseEnter={(event) => showFileRequirementsTooltip(event.currentTarget)}
                    onMouseLeave={() => setFileRequirementsTooltip(null)}
                    onFocus={(event) => showFileRequirementsTooltip(event.currentTarget)}
                    onBlur={() => setFileRequirementsTooltip(null)}
                  >
                    <EmployeeHintIcon />
                    <span>{i18nService.t('employeeDistillFileRequirements')}</span>
                  </div>
                </div>

                <button
                  type="button"
                  className="employee-distill-dropzone"
                  data-dragging={isDragging}
                  onClick={() => uploadInputRef.current?.click()}
                  onDragEnter={(event) => { event.preventDefault(); setIsDragging(true); }}
                  onDragOver={(event) => event.preventDefault()}
                  onDragLeave={(event) => { event.preventDefault(); setIsDragging(false); }}
                  onDrop={(event) => { event.preventDefault(); setIsDragging(false); addFiles(Array.from(event.dataTransfer.files)); }}
                >
                  <EmployeeIcon name={EmployeeIconName.Upload} />
                  <span>{uploadTitle}</span>
                </button>
                <input ref={uploadInputRef} type="file" multiple hidden accept=".jpg,.jpeg,.png,.pdf,.ppt,.pptx,.doc,.docx,.xls,.xlsx,.csv,.txt,.md" onChange={(event) => { addFiles(Array.from(event.target.files || [])); event.target.value = ''; }} />

                {experienceFiles.length > 0 && (
                  <div className="employee-distill-file-list">
                    {experienceFiles.map((item, index) => {
                      const checked = inspection.report?.files[index];
                      const isUploading = inspection.pending;
                      const isError = Boolean(checked?.errorCode) || Boolean(!inspection.report && inspection.error);
                      const fileError = checked?.errorCode ? i18nService.t(`distillation.error.${checked.errorCode}`) : inspection.error;
                      const status = isUploading ? FileUploadStatus.Uploading : isError ? FileUploadStatus.Error : FileUploadStatus.Success;
                      return (
                        <div key={item.id} className="employee-distill-file-row" data-status={status}>
                          <span className="employee-distill-file-type" aria-hidden="true">
                            <GeneratedFileTypeIcon fileName={item.file.name} className="employee-distill-file-icon" />
                          </span>
                          <span className="employee-distill-file-name" title={item.file.name}>{item.file.name}</span>
                          {isUploading && (
                            <span className="employee-distill-file-progress" aria-hidden="true">
                              <span />
                            </span>
                          )}
                          <small title={isError ? fileError : undefined}>
                            {isUploading
                              ? i18nService.t('employeeDistillFileChecking')
                              : isError
                                ? i18nService.t('employeeDistillFileCheckFailed')
                                : `${formatFileSize(item.file.size)} · ${i18nService.t('employeeDistillFileCharacters').replace('{count}', (checked?.characters ?? 0).toLocaleString())}`}
                          </small>
                          <button
                            type="button"
                            aria-label={`${i18nService.t(isUploading ? 'cancel' : 'delete')} ${item.file.name}`}
                            onClick={() => removeExperienceFile(item.id)}
                          >
                            {isUploading ? <XMarkIcon /> : <EmployeeIcon name={EmployeeIconName.DistillationDelete} />}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {experienceFiles.length > 0 && inspection.error && (
                  <div className="employee-distill-material-validation" data-error={true} role="status" aria-live="polite">
                    <span>{inspection.error}</span>
                    {inspection.report?.issue !== MaterialIssue.Characters && <button type="button" onClick={inspection.retry}>{i18nService.t('employeeDistillCheckAgain')}</button>}
                  </div>
                )}

                <div className="employee-distill-material-note">
                  <textarea value={materialNote} maxLength={MAX_MATERIAL_NOTE_LENGTH} placeholder={i18nService.t('employeeDistillMaterialNotePlaceholder')} onChange={(event) => setMaterialNote(event.target.value)} />
                  <span>{materialNote.length}/{MAX_MATERIAL_NOTE_LENGTH}</span>
                </div>
              </div>
              <div className="employee-distill-model-section">
                <label>{i18nService.t('distillation.model')}</label>
                <DigitalTwinModelSelector availableModels={availableModels} value={selectedModel} onChange={setModelOverride}
                  placeholder={i18nService.t('distillation.model')} disabled={starting || Boolean(jobId)} compactMenu />
              </div>
            </div>
          </div>
        )}

        {activeTab === DistillTab.Settings && (
          <div className="employee-distill-settings-page">
            <div className="employee-distill-settings-switch" role="tablist">
              {settingsSections.map((section) => (
                <button key={section.key} type="button" role="tab" aria-selected={activeSettingsSection === section.key} onClick={() => setActiveSettingsSection(section.key)}>
                  {section.label}
                </button>
              ))}
            </div>
            <div className="employee-distill-settings-editor">
              <AgentProfileMarkdownEditor key={activeSettingsSection} value={currentSettingsValue}
                maxLength={currentSettings.limit} label={currentSettings.label}
                disabled={starting || Boolean(jobId)} onChange={value => {
                  setSettingsValues(current => ({ ...current, [activeSettingsSection]: value }));
                  setInitialProfile(current => ({ ...current, [settingsProfileFiles[activeSettingsSection]]: value }));
                }} />
              <span>{currentSettingsValue.length}/{currentSettings.limit}</span>
            </div>
          </div>
        )}

        {activeTab === DistillTab.Skills && (
          <div className="employee-distill-selection-page employee-distill-real-skills">
            <AgentSkillSelector selectedSkillIds={skillIds} onChange={setSkillIds} />
          </div>
        )}

        {activeTab === DistillTab.Collaboration && (
          <div className="employee-distill-selection-page employee-distill-collaboration-page">
            <div className="employee-distill-selection-hint">
              <EmployeeHintIcon className="employee-task-error-icon" />
              <span>{i18nService.t('employeeDistillCollaborationHint')}</span>
            </div>
            {availableCollaborators.length === 0 ? (
              <div className="employee-distill-empty-state">{i18nService.t('agentSubagentsEmpty')}</div>
            ) : (
              <div className="employee-distill-collaboration-list">
                {availableCollaborators.map((agent) => {
                  const selected = collaboratorAgentIds.includes(agent.id);
                  const displayName = getAgentDisplayName(agent);
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      className="employee-distill-collaboration-card"
                      aria-pressed={selected}
                      onClick={() => toggleCollaborator(agent.id)}
                    >
                      <AgentAvatarIcon
                        value={agent.icon}
                        className="employee-distill-collaboration-avatar"
                        iconClassName="h-5 w-5"
                        fallbackText={displayName.slice(0, 1)}
                      />
                      <span className="employee-distill-collaboration-copy">
                        <strong>{displayName}</strong>
                        <small>{agent.description || agent.dialogSubTitle}</small>
                      </span>
                      <span className="employee-distill-checkbox" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === DistillTab.IM && (
          <div className="employee-distill-selection-page employee-distill-im-page">
            <p className="employee-distill-im-hint">{i18nService.t('agentIMBindHint')}</p>
            <div className="employee-distill-im-list">
              {getVisibleIMPlatforms(i18nService.getLanguage()).flatMap((platform) => {
                const logo = PlatformRegistry.get(platform).logo;
                const configured = isPlatformConfigured(platform);
                if (MULTI_INSTANCE_PLATFORMS.has(platform)) {
                  const instances = getEnabledInstances(platform);
                  if (instances.length > 0) return instances.map((instance) => {
                    const bindingKey = `${platform}:${instance.instanceId}`;
                    const bound = boundPlatforms.has(bindingKey);
                    return (
                      <button key={bindingKey} type="button" className="employee-distill-im-row" role="switch" aria-checked={bound} disabled={starting || Boolean(jobId)} onClick={() => toggleIMBinding(bindingKey)}>
                        <img src={logo} alt="" />
                        <span><strong>{i18nService.t(platform)}</strong><small>{instance.instanceName}</small></span>
                        <span className="employee-distill-switch" aria-checked={bound}><span /></span>
                      </button>
                    );
                  });
                }
                const bound = boundPlatforms.has(platform);
                return [(
                  <button key={platform} type="button" className="employee-distill-im-row" role="switch" aria-checked={bound} aria-disabled={!configured} disabled={!configured || starting || Boolean(jobId)} onClick={() => toggleIMBinding(platform)}>
                    <img src={logo} alt="" />
                    <span><strong>{i18nService.t(platform)}</strong>{!configured && <small>{i18nService.t('agentIMNotConfiguredHint')}</small>}</span>
                    {configured ? <span className="employee-distill-switch" aria-checked={bound}><span /></span> : <em>{i18nService.t('agentIMNotConfigured')}</em>}
                  </button>
                )];
              })}
            </div>
          </div>
        )}

        </>}
        <footer className="employee-distill-actions">
          <button type="button" onClick={onClose}>{i18nService.t(jobId || starting ? 'close' : 'cancelSpaced')}</button>
          <button type="button" data-primary="true" disabled={isSubmitDisabled} onClick={handleSubmit}>{i18nService.t('employeeDistillStart')}</button>
        </footer>
      </section>
      {fileRequirementsTooltip && (
        <div
          className="employee-distill-requirements-tooltip"
          data-below={fileRequirementsTooltip.below}
          role="tooltip"
          style={{
            left: fileRequirementsTooltip.left,
            top: fileRequirementsTooltip.top,
            '--requirements-arrow-left': `${fileRequirementsTooltip.arrowLeft}px`,
          } as React.CSSProperties}
        >
          {i18nService.t('employeeDistillFileRequirementsDetail')}
        </div>
      )}
      {errorToast && <Toast message={errorToast} type="error" onClose={() => setErrorToast(null)} position="top-center" />}
    </div>
  );

  return inline ? modalContent : createPortal(modalContent, document.body);
};

export default AgentDistillCreateModal;
