import { XCircleIcon as XCircleIconSolid } from '@heroicons/react/20/solid';
import { ChevronRightIcon,XMarkIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';

import type { SkillSecurityReport as SkillSecurityReportData } from '../../../main/libs/skillSecurity/skillSecurityTypes';
import { i18nService } from '../../services/i18n';
import {
  buildMarketEncryptedMeta,
  compareVersions,
  containsChinese,
  hasYoudaoSkillText,
  isHiddenCSkill,
  isUsableSourceUrl,
  isYoudaoImportSource,
  resolveInstalledSkillDescriptionSync,
  resolveInstalledSkillNameSync,
  resolveLocalizedText,
  resolveMarketplaceSkillDescriptionSync,
  resolveMarketplaceSkillNameSync,
  resolveSkillSourceFromSync,
  sanitizeUserFacingSkillText,
  skillService,
} from '../../services/skill';
import { RootState } from '../../store';
import { normalizePersistedSkillKey, setSkills } from '../../store/slices/skillSlice';
import { MarketplaceSkill, MarketTag, Skill } from '../../types/skill';
import { EncryptedSkillIndicator } from '../common/EncryptedSkillIcon';
import Modal from '../common/Modal';
import EditIcon from '../icons/EditIcon';
import FolderOpenIcon from '../icons/FolderOpenIcon';
import LinkIcon from '../icons/LinkIcon';
import PlusCircleIcon from '../icons/PlusCircleIcon';
import SearchIcon from '../icons/SearchIcon';
import TrashIcon from '../icons/TrashIcon';
import UploadIcon from '../icons/UploadIcon';
import { SkillActionButton } from './SkillActionButton';
import { isConfidentMarketplaceMatch, matchesInstalledMarketplaceSkill } from './skillIdentity';
import SkillSecurityReport from './SkillSecurityReport';

type SkillTab = 'installed' | 'marketplace';
type ImportSourceType = 'github' | 'clawhub';
type DirectImportSource = 'zip' | 'folder' | 'remote';

const importSourceTypes: ImportSourceType[] = ['github', 'clawhub'];

/**
 * Skill writes land directly in the skill directory, so a Windows EPERM /
 * EACCES / EBUSY from the main process is always a "the files are held or not
 * writable" story. Showing the raw errno to the user (as in the 2026-10-21
 * report) is unactionable, so route those to a message that says what to do.
 */
const isFileAccessErrorMessage = (message: string): boolean =>
  /\b(EPERM|EACCES|EBUSY|ENOTEMPTY)\b/.test(message);

const describeSkillActionError = (raw: string | undefined | null, fallback: string): string => {
  if (raw && isFileAccessErrorMessage(raw)) {
    return i18nService.t('skillFilesLocked');
  }
  // 主进程 deleteSkill 抛的是英文常量。按钮现在已经按 isBuiltIn 隐藏了，
  // 但内置判定有多个来源（repository / plugin / OpenClaw runtime），未来任一路
  // 判漏都还会走到这里 —— 中文界面不许出现英文原文（2026-10-31 现场那个弹窗）。
  if (raw && /Built-in skills cannot be deleted/i.test(raw)) {
    return i18nService.t('skillBuiltInCannotDelete');
  }
  return raw || fallback;
};

/**
 * "Already installed" is a no-op, not a failure — the user asked for a skill
 * that is already on disk. It gets the neutral toast instead of the failure
 * wording, so a no-op never reads like something broke.
 */
const isAlreadyInstalledMessage = (message: string | undefined | null): boolean =>
  !!message && /already installed/i.test(message);

const importTabConfig: Record<ImportSourceType, {
  tabLabelKey: string;
  descriptionKey: string;
  urlLabelKey: string;
  placeholderKey: string;
  examplesKey: string;
}> = {
  github: {
    tabLabelKey: 'githubTabLabel',
    descriptionKey: 'githubImportDescription',
    urlLabelKey: 'githubImportUrlLabel',
    placeholderKey: 'githubSkillPlaceholder',
    examplesKey: 'githubImportExamples',
  },
  clawhub: {
    tabLabelKey: 'clawhubTabLabel',
    descriptionKey: 'clawhubImportDescription',
    urlLabelKey: 'clawhubImportUrlLabel',
    placeholderKey: 'clawhubSkillPlaceholder',
    examplesKey: 'clawhubImportExamples',
  },
};

const normalizeMarketplaceTagValue = (value: string | number): string => (
  String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
);

const normalizeMarketplaceSkillId = (id: string): string => (
  normalizePersistedSkillKey(id.trim().toLowerCase())
);

// 只判「非空字符串」会把服务端给内置技能下发的占位 url（"0" 等）放行：
// 卡片据此渲染出「更新」，点下去主进程还会把 "0" 当 npm 包名去 npm pack 一个空壳包，
// 最后报「来源中未找到 SKILL.md」（2026-10-28 content-planner 现场）。
// 占位值统一走 isUsableSourceUrl 判空，和市场弹窗的「来源链接」用同一套判据。
const hasSkillDownloadUrl = (skill: MarketplaceSkill): boolean => isUsableSourceUrl(skill.url);

interface SkillsManagerProps {
  readOnly?: boolean;
  onCreateByChat?: () => void;
  /** Optional hook plumbed by host views (SkillsAndConnectorsView); fires when a skill is enabled. */
  onUseSkill?: (skillId: string) => void;
}

const SkillsManager: React.FC<SkillsManagerProps> = ({ readOnly, onCreateByChat, onUseSkill }) => {
  const dispatch = useDispatch();
  const skills = useSelector((state: RootState) => state.skill.skills);

  const [skillSearchQuery, setSkillSearchQuery] = useState('');
  const [skillDownloadSource, setSkillDownloadSource] = useState('');
  const [isDownloadingSkill, setIsDownloadingSkill] = useState(false);
  const [isAddSkillMenuOpen, setIsAddSkillMenuOpen] = useState(false);
  const [isRemoteImportOpen, setIsRemoteImportOpen] = useState(false);
  const [importTab, setImportTab] = useState<ImportSourceType>('github');
const [activeTab, setActiveTab] = useState<SkillTab>('marketplace');
  const [marketplaceSkills, setMarketplaceSkills] = useState<MarketplaceSkill[]>([]);
  const [marketTags, setMarketTags] = useState<MarketTag[]>([]);
  const [activeMarketTag, setActiveMarketTag] = useState('all');
  const [isLoadingMarketplace, setIsLoadingMarketplace] = useState(false);
  const [installingSkillId, setInstallingSkillId] = useState<string | null>(null);
  const [selectedMarketplaceSkill, setSelectedMarketplaceSkill] = useState<MarketplaceSkill | null>(null);
  const [selectedSkillKey, setSelectedSkillKey] = useState<string | null>(null);
  const [skillPendingDelete, setSkillPendingDelete] = useState<Skill | null>(null);
  const [isDeletingSkill, setIsDeletingSkill] = useState(false);
  const [securityReport, setSecurityReport] = useState<SkillSecurityReportData | null>(null);
  const [pendingInstallId, setPendingInstallId] = useState<string | null>(null);
  const [pendingOperation, setPendingOperation] = useState<'install' | 'upgrade' | null>(null);
  const [, setPendingImportSource] = useState<DirectImportSource | null>(null);
  /**
   * 【1118 自进化 S5】市场更新融合确认弹窗。用户口述流程：点「更新」→ 弹窗说明
   * 「更新的内容会和现有磁盘的进行融合」→ 确认后才走升级（升级内部经引擎网关
   * 跑模型融合，本地自进化改进不丢）。取消 = 不升级，磁盘不动。
   */
  const [mergeUpgradeTarget, setMergeUpgradeTarget] = useState<MarketplaceSkill | null>(null);
  const [isConfirmingInstall, setIsConfirmingInstall] = useState(false);
  const [upgradeState, setUpgradeState] = useState<{
    isActive: boolean;
    total: number;
    current: number;
    currentSkillName: string;
    currentSkillVersion: string;
  } | null>(null);
  const upgradeCancelledRef = useRef(false);
  const [, setSkillNameTranslationTick] = useState(0);
  const selectedSkill = useMemo(
    () => skills.find(skill => skill.skillKey === selectedSkillKey) ?? null,
    [selectedSkillKey, skills],
  );


  const addSkillMenuRef = useRef<HTMLDivElement>(null);
  const findInstalledMarketplaceSkill = useCallback((marketplaceSkill: MarketplaceSkill): Skill | undefined => (
    skills.find(skill => matchesInstalledMarketplaceSkill(marketplaceSkill, skill))
  ), [skills]);
  const findMarketplaceForInstalledSkill = useCallback((installedSkill: Skill): MarketplaceSkill | undefined => (
    marketplaceSkills.find(skill => matchesInstalledMarketplaceSkill(skill, installedSkill))
  ), [marketplaceSkills]);

  /**
   * An install/upgrade can report success while the copy on disk is still the
   * previous build — the 2026-10-22 report, where a green "技能更新完成" toast
   * left the card on v2.0.0 and still offering 更新. Two ways in: the zip
   * download used to be served out of Chromium's HTTP cache (see
   * skillManager.downloadZipUrl), and cpRecursiveSync skips files that already
   * exist on disk. Either one leaves the marketplace version (fetched over node
   * https, never cached) ahead of the installed one, which is exactly the state
   * the user sees as "更新完成但没变". Treat that as a failure instead of a
   * success. Skills that declare no version are skipped — there is nothing to
   * compare against, so they can never be flagged by mistake.
   */
  const landedVersionIsStale = useCallback((marketplaceSkill: MarketplaceSkill, skills: Skill[]): boolean => {
    if (!marketplaceSkill.version) return false;
    const landed = skills.find(skill => matchesInstalledMarketplaceSkill(marketplaceSkill, skill))?.version;
    if (!landed) return false;
    return compareVersions(landed, marketplaceSkill.version) < 0;
  }, []);
  const addSkillButtonRef = useRef<HTMLButtonElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  const showToast = (message: string) => {
    window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
  };


  // 市场描述缓存落地后强制重渲染，让中文副标题出现
  useEffect(() => {
    const unsubscribe = skillService.onNameTranslationsUpdated(() => {
      setSkillNameTranslationTick(tick => tick + 1);
    });
    return unsubscribe;
  }, []);

  // 技能市场不做跨 tab 缓存：每次切到市场 tab 都强制重新调接口拉最新列表
  useEffect(() => {
    if (activeTab !== 'marketplace') return;
    let isActive = true;
    setIsLoadingMarketplace(true);
    skillService.fetchMarketplaceSkills(true).then((data) => {
      if (!isActive) return;
      setMarketplaceSkills(data.skills);
      setMarketTags(data.tags);
      setIsLoadingMarketplace(false);
    });
    return () => { isActive = false; };
  }, [activeTab]);

  // 已安装技能 tab：切换进来时重新拉取，保证列表最新（不跨 tab 缓存）
  useEffect(() => {
    if (activeTab !== 'installed') return;
    let isActive = true;
    skillService.loadSkills().then((loadedSkills) => {
      if (!isActive) return;
      dispatch(setSkills(loadedSkills));
    });
    return () => { isActive = false; };
  }, [activeTab, dispatch]);


  useEffect(() => {
    if (!isAddSkillMenuOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      const isInsideMenu = addSkillMenuRef.current?.contains(target);
      const isInsideButton = addSkillButtonRef.current?.contains(target);
      if (!isInsideMenu && !isInsideButton) {
        setIsAddSkillMenuOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsAddSkillMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isAddSkillMenuOpen]);

  useEffect(() => {
    if (!isRemoteImportOpen) return;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsRemoteImportOpen(false);
      }
    };

    document.addEventListener('keydown', handleEscape);
    setTimeout(() => importInputRef.current?.focus(), 0);
    return () => {
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isRemoteImportOpen, importTab]);

  useEffect(() => {
    const hasOpenDialog = selectedSkill || selectedMarketplaceSkill;
    if (!hasOpenDialog) return;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (selectedSkill) setSelectedSkillKey(null);
        if (selectedMarketplaceSkill) setSelectedMarketplaceSkill(null);
      }
    };

    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('keydown', handleEscape);
    };
  }, [selectedSkill, selectedMarketplaceSkill]);

  const filteredSkills = useMemo(() => {
    const query = skillSearchQuery.trim().replace(/\s+/g, ' ').toLowerCase();
    return skills.filter(skill => {
      // C 端相关技能（有道/淘宝/美团等）不展示、不参与搜索
      if (isHiddenCSkill(skill.id, skill.name)) return false;
      const displayName = resolveInstalledSkillNameSync(skill);
      const searchable = skillService.getInstalledSkillSearchableText(skill);
      const description = resolveInstalledSkillDescriptionSync(
        skillService.getLocalizedSkillDescription(skill.skillKey, skill.name, skill.description, skill.descriptionZh)
      );
      const matchesSearch = displayName.toLowerCase().includes(query)
        || searchable.includes(query)
        || description.toLowerCase().includes(query);
      return matchesSearch;
    });
  }, [skills, skillSearchQuery]);

  /**
   * 「已安装」徽标上的数字：与下面那排卡片同一口径（同一份 redux skills、同一套
   * C 端隐藏过滤），只是不吃搜索词 —— 搜索时卡片会变少，但徽标报告的是总数。
   *
   * 2026-10-26 报告「增删技能后数字更新有延迟」。这里曾经读
   * skillService.getAvailableSkillCount()，那是主进程技能目录（catalog）的条目
   * 数：只在启动、网关 ready、或技能变更后走完一轮 syncOpenClawConfig + 网关
   * skills.status 才重建（本机日志实测 18~28s），而且装/删成功的分支只
   * dispatch(setSkills) 更新列表、从不碰这个字段。三个后果叠在一起 —— 卡片当场
   * 增删、数字挂在旧值上，必须切走再切回「已安装」tab（那个 effect 会重新
   * loadSkills）才跳，用户看到的就是「数字更新有延迟」。改回由 skills 派生：
   * dispatch 一发生就跟着变，不再依赖主进程那一轮往返。
   */
  const installedVisibleCount = useMemo(
    () => skills.filter(skill => !isHiddenCSkill(skill.id, skill.name)).length,
    [skills],
  );

  const marketplaceTagOptions = useMemo(() => {
    const groupedTags = new Map<string, { id: string; label: string; aliasIds: string[] }>();

    for (const tag of marketTags) {
      const label = resolveLocalizedText(tag).trim();
      const normalizedLabel = normalizeMarketplaceTagValue(label);
      const normalizedId = normalizeMarketplaceTagValue(tag.id);
      const groupKey = normalizedLabel || normalizedId;
      if (!groupKey) continue;

      const existing = groupedTags.get(groupKey);
      if (existing) {
        if (!existing.aliasIds.includes(tag.id)) {
          existing.aliasIds.push(tag.id);
        }
        continue;
      }

      groupedTags.set(groupKey, {
        id: tag.id,
        label: label || tag.id,
        aliasIds: [tag.id],
      });
    }

    return Array.from(groupedTags.values());
  }, [marketTags]);

  const filteredMarketplaceSkills = useMemo(() => {
    const query = skillSearchQuery.trim().replace(/\s+/g, ' ').toLowerCase();
    let results = marketplaceSkills;
    if (query) {
      results = results.filter(skill => {
        const displayName = resolveMarketplaceSkillNameSync(skill);
        const description = resolveMarketplaceSkillDescriptionSync(skill.description);
        // 中英文名 + id 都参与搜索：市场技能名可能是纯中文（合同审核），
        // 用户按英文关键词（contract）时命中 id（contract-review）或英文名也能搜到。
        const rawName = sanitizeUserFacingSkillText(skill.name || '').toLowerCase();
        const rawId = sanitizeUserFacingSkillText(skill.id || '').toLowerCase();
        const rawNameZh = skill.nameZh ? sanitizeUserFacingSkillText(skill.nameZh).toLowerCase() : '';
        return displayName.toLowerCase().includes(query)
          || rawId.includes(query)
          || rawName.includes(query)
          || rawNameZh.includes(query)
          || description.toLowerCase().includes(query);
      });
    }
    if (activeMarketTag !== 'all') {
      const activeTagOption = marketplaceTagOptions.find(tag => tag.id === activeMarketTag);
      const activeTagIds = activeTagOption?.aliasIds ?? [activeMarketTag];
      const normalizedActiveTagIds = new Set(activeTagIds.map(normalizeMarketplaceTagValue));
      results = results.filter(skill =>
        skill.tags?.some(tag => normalizedActiveTagIds.has(normalizeMarketplaceTagValue(tag)))
      );
    }
    // C 端相关技能（有道/淘宝/美团等）永不展示：服务端已滤，这里对
    // 查询/标签分支再兜底一次，保证入口一致（列表页同样不出现）。
    results = results.filter(skill => !isHiddenCSkill(skill.id, skill.name, skill.nameZh));
    return results;
  }, [marketplaceSkills, skillSearchQuery, activeMarketTag, marketplaceTagOptions]);

  useEffect(() => {
    if (activeMarketTag === 'all') return;
    if (marketplaceTagOptions.some(tag => tag.id === activeMarketTag)) return;
    setActiveMarketTag('all');
  }, [activeMarketTag, marketplaceTagOptions]);

  const formatSkillDate = (timestamp: number) => {
    const date = new Date(timestamp);
    const locale = i18nService.getLanguage() === 'zh' ? 'zh-CN' : 'en-US';
    return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(date);
  };

  const handleToggleSkill = async (skillKey: string) => {
    const targetSkill = skills.find(skill => skill.skillKey === skillKey);
    if (!targetSkill) return;
    const targetEnabled = !targetSkill.enabled;
    try {
      const updatedSkills = await skillService.setSkillEnabled(skillKey, targetEnabled);
      dispatch(setSkills(updatedSkills));
      if (targetEnabled) {
        onUseSkill?.(skillKey);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : i18nService.t('skillUpdateFailed'));
    }
  };

  const handleRequestDeleteSkill = (skill: Skill) => {
    if (skill.isBuiltIn) {
      showToast(i18nService.t('skillBuiltInCannotDelete'));
      return;
    }
    setSkillPendingDelete(skill);
  };

  const handleCancelDeleteSkill = () => {
    if (isDeletingSkill) return;
    setSkillPendingDelete(null);
  };

  const handleConfirmDeleteSkill = async () => {
    if (!skillPendingDelete || isDeletingSkill) return;
    setIsDeletingSkill(true);
    const result = await skillService.deleteSkill(skillPendingDelete.skillKey);
    if (!result.success) {
      showToast(describeSkillActionError(result.error, i18nService.t('skillDeleteFailed')));
      setIsDeletingSkill(false);
      return;
    }
    if (result.skills) {
      dispatch(setSkills(result.skills));
    }
    setIsDeletingSkill(false);
    setSkillPendingDelete(null);
  };

  const handleAddSkillFromSource = async (source: string, sourceType: DirectImportSource) => {
    const trimmedSource = source.trim();
    if (!trimmedSource) return;
    // 【1208 用户口径】有道来源的技能不支持安装。市场列表已在取数入口过滤，
    // 手动导入不经过那里，所以在这一步单独拦住并提示（静默忽略会被当成「点了没反应」）。
    if (isYoudaoImportSource(trimmedSource)) {
      window.electron?.log?.fromRenderer?.(
        'warn',
        'SkillsManager',
        `import blocked: youdao source (source=${JSON.stringify(trimmedSource)})`,
      );
      showToast(i18nService.t('skillYoudaoSourceBlocked'));
      return;
    }
    setIsDownloadingSkill(true);
    const result = await skillService.downloadSkill(trimmedSource);
    setIsDownloadingSkill(false);
    console.log('[SkillsManager] downloadSkill result:', JSON.stringify({
      success: result.success,
      error: result.error,
      hasAuditReport: !!result.auditReport,
      pendingInstallId: result.pendingInstallId,
      riskLevel: result.auditReport?.riskLevel,
      findingsCount: result.auditReport?.findings?.length,
    }));
    if (!result.success) {
      if (isAlreadyInstalledMessage(result.error)) {
        showToast(i18nService.t('skillAlreadyInstalledHint'));
      } else {
        showToast(describeSkillActionError(result.error, i18nService.t('skillDownloadFailed')));
      }
      return;
    }
    // Security audit returned — show report modal
    if (result.auditReport && result.pendingInstallId) {
      setIsRemoteImportOpen(false);
      setSecurityReport(result.auditReport);
      setPendingInstallId(result.pendingInstallId);
      setPendingImportSource(sourceType);
      setPendingOperation('install');
      return;
    }
    if (result.skills) {
      dispatch(setSkills(result.skills));
    }
    showToast(i18nService.t('skillImportSuccess'));
    setSkillDownloadSource('');
    setIsAddSkillMenuOpen(false);
    setIsRemoteImportOpen(false);
  };

  const handleUploadSkillZip = async () => {
    if (isDownloadingSkill) return;
    const result = await window.electron.dialog.selectFile({
      title: i18nService.t('uploadSkillZip'),
      filters: [{ name: 'Zip', extensions: ['zip'] }],
    });
    if (result.success && result.path) {
      await handleAddSkillFromSource(result.path, 'zip');
    }
  };

  const handleUploadSkillFolder = async () => {
    if (isDownloadingSkill) return;
    const result = await window.electron.dialog.selectDirectory();
    if (result.success && result.path) {
      await handleAddSkillFromSource(result.path, 'folder');
    }
  };

  const handleOpenRemoteImport = () => {
    setIsAddSkillMenuOpen(false);
    setSkillDownloadSource('');
    setIsRemoteImportOpen(true);
  };

  const handleCreateByChat = () => {
    setIsAddSkillMenuOpen(false);
    const skillCreator = skills.find(skill => skill.skillKey === 'skill-creator');

    if (!skillCreator) {
      // Not installed → switch to marketplace tab and search
      setActiveTab('marketplace');
      setSkillSearchQuery('skill-creator');
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: i18nService.t('skillCreatorNotInstalled') }));
      return;
    }

    if (!skillCreator.enabled) {
      // Installed but disabled → switch to installed tab and search
      setActiveTab('installed');
      setSkillSearchQuery('skill-creator');
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: i18nService.t('skillCreatorNotEnabled') }));
      return;
    }

    onCreateByChat?.();
  };


  const handleImportFromDialog = async () => {
    if (isDownloadingSkill) return;
    const trimmed = skillDownloadSource.trim();
    if (!trimmed) return;

    // Validate URL matches the selected tab
    try {
      const url = new URL(trimmed);
      const host = url.hostname.toLowerCase();
      if (importTab === 'clawhub' && host !== 'clawhub.ai' && host !== 'www.clawhub.ai') {
        showToast(i18nService.t('importSourceMismatchClawhub'));
        return;
      }
      if (importTab === 'github' && !host.includes('github.com') && !host.includes('github.io')) {
        showToast(i18nService.t('importSourceMismatchGithub'));
        return;
      }
    } catch {
      // Not a URL (e.g. "owner/repo" shorthand for GitHub) — only allow on GitHub tab
      if (importTab === 'clawhub') {
        showToast(i18nService.t('importSourceMismatchClawhub'));
        return;
      }
    }

    await handleAddSkillFromSource(trimmed, 'remote');
  };

  /**
   * 市场卡片 / 已装卡片共用的安装状态判定。
   *
   * **这里刻意从严：判断不了，就当「已安装」，绝不提示更新。**
   * 2026-10-28 用户明确要求「如果某个字段判定不对，但版本号又有更新，那就不要提醒更新，
   * 收紧这块的更新判定」。三个收紧点：
   *
   * 1. `installed.isBuiltIn` —— 内置技能靠应用升级，市场包不该覆盖它。
   * 2. `!isConfidentMarketplaceMatch` —— 只靠中文展示名撞上的匹配不算数
   *    （两个技能可以共用展示名，认错了会把别人的版本号套过来）。
   * 3. `!installed.version` —— 本地没有版本号就无从比较。旧代码用 `'0.0.0'` 兜底，
   *    等于「没有版本号 = 永远落后 = 永远显示更新」，而更新完版本号还是空，
   *    于是点一次提示一次、点多少次都不消失。宁可这次不提示。
   */
  const getSkillInstallStatus = useCallback((marketplaceSkill: MarketplaceSkill): 'not_installed' | 'installed' | 'update_available' => {
    const installed = findInstalledMarketplaceSkill(marketplaceSkill);
    if (!installed) return 'not_installed';
    if (installed.isBuiltIn) return 'installed';
    if (!marketplaceSkill.version) return 'installed';
    if (!isConfidentMarketplaceMatch(marketplaceSkill, installed)) return 'installed';
    if (!installed.version) return 'installed';
    if (compareVersions(marketplaceSkill.version, installed.version) > 0) return 'update_available';
    return 'installed';
  }, [findInstalledMarketplaceSkill]);

  // 「全部更新」也必须和单张卡片同一套判定，否则会出现「卡片没按钮、批量更新却带上它」。
  const updatableSkills = useMemo(() => {
    return marketplaceSkills.filter(ms => (
      hasSkillDownloadUrl(ms) && getSkillInstallStatus(ms) === 'update_available'
    ));
  }, [getSkillInstallStatus, marketplaceSkills]);

  const getInstalledVersion = (marketplaceSkill: MarketplaceSkill): string | undefined => {
    return findInstalledMarketplaceSkill(marketplaceSkill)?.version;
  };

  /**
   * 【1118 自进化 S5】点「更新」只开确认弹窗（用户口述流程），真正执行在
   * confirmMergeUpgrade。三处调用点（市场卡/列表/详情按钮）语义一致，都走这里。
   */
  const handleUpgradeSkill = (skill: MarketplaceSkill) => {
    if (upgradeState?.isActive) return;
    if (!hasSkillDownloadUrl(skill)) {
      showToast(i18nService.t('skillUpgradeDownloadUrlMissing'));
      return;
    }
    setMergeUpgradeTarget(skill);
  };

  /** 弹窗确认后执行原升级流程（融合在主进程 SkillManager 内完成）。 */
  const confirmMergeUpgrade = async () => {
    const skill = mergeUpgradeTarget;
    if (!skill) return;
    setMergeUpgradeTarget(null);
    await executeUpgrade(skill);
  };

  const executeUpgrade = async (skill: MarketplaceSkill) => {
    if (upgradeState?.isActive) return;
    if (!hasSkillDownloadUrl(skill)) {
      showToast(i18nService.t('skillUpgradeDownloadUrlMissing'));
      return;
    }
    const installedSkill = findInstalledMarketplaceSkill(skill);
    setUpgradeState({
      isActive: true,
      total: 1,
      current: 1,
      currentSkillName: resolveMarketplaceSkillNameSync(skill),
      currentSkillVersion: skill.version,
    });
    try {
      // 用**已装技能的 skillKey** 定位目标，而不是市场 id：落地 key 来自包内 SKILL.md 的
      // name，和 市场 id 可能完全不同（openpods：youdaoopenpods vs openpods-personal-api），
      // 拿市场 id 去找会直接报 "not installed"。市场 id 单独作为来源绑定传下去。
      const result = await skillService.upgradeSkill(
        installedSkill?.skillKey ?? normalizeMarketplaceSkillId(skill.id),
        skill.url,
        skill.id,
      );
      if (!result.success) {
        showToast(describeSkillActionError(result.error, i18nService.t('skillUpgradeFailed')));
        setUpgradeState(null);
        return;
      }
      if (result.auditReport && result.pendingInstallId) {
        setUpgradeState(null);
        setSecurityReport(result.auditReport);
        setPendingInstallId(result.pendingInstallId);
        setPendingOperation('upgrade');
        setPendingImportSource(null);
        return;
      }
      if (result.skills) {
        dispatch(setSkills(result.skills));
        if (landedVersionIsStale(skill, result.skills)) {
          showToast(
            i18nService.t('skillVersionNotAdvanced').replace('{version}', installedSkill?.version ?? ''),
          );
          return;
        }
      }
      showToast(i18nService.t('skillUpgradeComplete'));
    } catch {
      showToast(i18nService.t('skillUpgradeFailed'));
    } finally {
      setUpgradeState(null);
    }
  };

  const handleUpgradeAll = async () => {
    if (upgradeState?.isActive || updatableSkills.length === 0) return;
    upgradeCancelledRef.current = false;

    const toUpdate = [...updatableSkills];
    const failedUpdates: Array<{ name: string; error: string }> = [];
    let successCount = 0;
    setUpgradeState({
      isActive: true,
      total: toUpdate.length,
      current: 0,
      currentSkillName: '',
      currentSkillVersion: '',
    });

    for (let i = 0; i < toUpdate.length; i++) {
      if (upgradeCancelledRef.current) break;
      const skill = toUpdate[i];
      setUpgradeState({
        isActive: true,
        total: toUpdate.length,
        current: i + 1,
        currentSkillName: resolveMarketplaceSkillNameSync(skill),
        currentSkillVersion: skill.version,
      });

      try {
        // 同 handleUpgradeSkill：定位用已装技能的 skillKey，市场 id 只作来源绑定传下去。
        const installed = findInstalledMarketplaceSkill(skill);
        const result = await skillService.upgradeSkill(
          installed?.skillKey ?? normalizeMarketplaceSkillId(skill.id),
          skill.url,
          skill.id,
        );
        if (!result.success) {
          console.warn('[SkillsManager] upgrade failed for', skill.id, result.error);
          failedUpdates.push({
            name: resolveMarketplaceSkillNameSync(skill),
            error: describeSkillActionError(result.error, i18nService.t('skillUpgradeFailed')),
          });
          continue;
        }
        if (result.auditReport && result.pendingInstallId) {
          setUpgradeState(null);
          setSecurityReport(result.auditReport);
          setPendingInstallId(result.pendingInstallId);
          setPendingOperation('upgrade');
          return;
        }
        if (result.skills) {
          dispatch(setSkills(result.skills));
        }
        successCount += 1;
      } catch (error) {
        console.warn('[SkillsManager] upgrade threw for', skill.id, error);
        failedUpdates.push({
          name: resolveMarketplaceSkillNameSync(skill),
          error: describeSkillActionError(error instanceof Error ? error.message : '', i18nService.t('skillUpgradeFailed')),
        });
      }
    }

    setUpgradeState(null);
    if (failedUpdates.length > 0) {
      const firstFailure = failedUpdates[0];
      const message = i18nService.t('skillUpgradeAllFailedSummary')
        .replace('{failed}', String(failedUpdates.length))
        .replace('{total}', String(toUpdate.length))
        .replace('{name}', firstFailure.name)
        .replace('{error}', firstFailure.error);
      showToast(message);
    } else if (!upgradeCancelledRef.current && successCount > 0) {
      showToast(i18nService.t('skillUpgradeComplete'));
    }
  };

  const handleInstallMarketplaceSkill = async (skill: MarketplaceSkill) => {
    if (!hasSkillDownloadUrl(skill)) {
      // 【1208 Mac 测试机 1.2.3】市场下发的下载地址不可用（空或占位值）时，这里过去直接
      // 静默返回：按钮照常显示「安装」，点下去没有任何反应，主进程日志里也没有安装请求，
      // 现场无从判断是点击没传到还是下载失败。现在给出提示并留痕（与「更新」同口径）。
      window.electron?.log?.fromRenderer?.(
        'warn',
        'SkillsManager',
        `install ignored: no usable download url (marketplaceId=${skill.id}, url=${JSON.stringify(skill.url ?? null)})`,
      );
      showToast(i18nService.t('skillInstallDownloadUrlMissing'));
      return;
    }
    if (installingSkillId) return;
    const installedSkill = findInstalledMarketplaceSkill(skill);
    setInstallingSkillId(skill.id);
    try {
      // 第二个参数是市场条目 id：主进程据此把「市场 id → 落地 key」写进 skills_state。
      // 缺了它，包内 name 与市场 id 不一致的技能装完仍会显示「安装」（openpods 现场）。
      // 11-12：加密技能带市场元数据（installDir 是 AAD 契约输入），明文技能为 undefined。
      const result = await skillService.downloadSkill(skill.url, skill.id, buildMarketEncryptedMeta(skill));
      if (!result.success) {
        if (isAlreadyInstalledMessage(result.error)) {
          showToast(i18nService.t('skillAlreadyInstalledHint'));
        } else {
          showToast(describeSkillActionError(result.error, i18nService.t('skillInstallFailed')));
        }
        return;
      }
      // Security audit returned — show report modal
      if (result.auditReport && result.pendingInstallId) {
        setSecurityReport(result.auditReport);
        setPendingInstallId(result.pendingInstallId);
        setPendingImportSource(null);
        setPendingOperation('install');
        return;
      }
      if (result.skills) {
        dispatch(setSkills(result.skills));
        if (landedVersionIsStale(skill, result.skills)) {
          showToast(
            i18nService.t('skillVersionNotAdvanced').replace('{version}', installedSkill?.version ?? ''),
          );
          return;
        }
      }
    } catch {
      showToast(i18nService.t('skillInstallFailed'));
    } finally {
      setInstallingSkillId(null);
    }
  };

  const handleSecurityReportAction = async (action: 'install' | 'installDisabled' | 'cancel') => {
    if (!pendingInstallId) return;
    setIsConfirmingInstall(true);
    try {
      const result = await skillService.confirmInstall(pendingInstallId, action);
      if (result.success && result.skills) {
        dispatch(setSkills(result.skills));
        if (action !== 'cancel') {
          showToast(pendingOperation === 'upgrade' ? i18nService.t('skillUpgradeComplete') : i18nService.t('skillImportSuccess'));
        }
      }
      if (!result.success && result.error) {
        if (isAlreadyInstalledMessage(result.error)) {
          showToast(i18nService.t('skillAlreadyInstalledHint'));
        } else {
          showToast(describeSkillActionError(result.error, i18nService.t('skillInstallFailed')));
        }
      }
    } catch {
      showToast(i18nService.t('skillInstallFailed'));
    } finally {
      setSecurityReport(null);
      setPendingInstallId(null);
      setPendingImportSource(null);
      setPendingOperation(null);
      setIsConfirmingInstall(false);
      setInstallingSkillId(null);
      setSkillDownloadSource('');
      setIsAddSkillMenuOpen(false);
      setIsRemoteImportOpen(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm text-secondary">
          {i18nService.t('skillsDescription')}
        </p>
      </div>

      {/* Sticky toolbar: Description + Search + Tabs + Tag pills */}
      <div
        data-skin-management-toolbar="true"
        className="sticky top-0 z-10 space-y-4 bg-background pb-5"
      >
        {/* Search + Add button */}
        <div className="flex items-center gap-3">
        <div className="relative flex-1">
          <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-secondary" />
          <input
            type="text"
            placeholder={i18nService.t('searchSkills')}
            value={skillSearchQuery}
            onChange={(e) => setSkillSearchQuery(e.target.value)}
            className="w-full pl-9 pr-8 py-2 text-sm rounded-xl bg-surface dark:bg-[#1B1D27] text-foreground placeholder-secondary border border-border focus:outline-none focus:ring-2 focus:ring-primary"
          />
          {skillSearchQuery && (
            <button
              type="button"
              onClick={() => {
                setSkillSearchQuery('');
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-secondary hover:text-primary transition-colors"
            >
              <XCircleIconSolid className="h-4 w-4" />
            </button>
          )}
        </div>
        <div className="relative">
          <button
            ref={addSkillButtonRef}
            type="button"
            onClick={() => {
              setIsAddSkillMenuOpen(prev => !prev);
            }}
            className="px-3 py-2 text-sm rounded-xl border transition-colors bg-surface border-border text-foreground hover:bg-surface-raised flex items-center gap-2"
          >
            <PlusCircleIcon className="h-4 w-4" />
            <span>{i18nService.t('addSkill')}</span>
          </button>

          {isAddSkillMenuOpen && (
            <div
              ref={addSkillMenuRef}
              className="absolute right-0 mt-2 w-72 rounded-xl border border-border bg-surface shadow-lg z-50 overflow-hidden"
            >
              <p className="px-3 py-2 text-[11px] text-orange-600 dark:text-orange-400 border-b border-border">
                {i18nService.t('addSkillSecurityTip')}
              </p>
              <button
                type="button"
                onClick={handleUploadSkillZip}
                disabled={isDownloadingSkill}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-sm text-foreground hover:bg-surface-raised transition-colors disabled:opacity-50"
              >
                <UploadIcon className="h-4 w-4 text-secondary" />
                <span>{i18nService.t('uploadSkillZip')}</span>
              </button>
              <button
                type="button"
                onClick={handleUploadSkillFolder}
                disabled={isDownloadingSkill}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-sm text-foreground hover:bg-surface-raised transition-colors disabled:opacity-50"
              >
                <FolderOpenIcon className="h-4 w-4 text-secondary" />
                <span>{i18nService.t('uploadSkillFolder')}</span>
              </button>
              <button
                type="button"
                onClick={handleOpenRemoteImport}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-sm text-foreground hover:bg-surface-raised transition-colors"
              >
                <LinkIcon className="h-4 w-4 text-secondary" />
                <span>{i18nService.t('remoteImport')}</span>
              </button>
              <button
                type="button"
                onClick={handleCreateByChat}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-sm text-foreground hover:bg-surface-raised transition-colors"
              >
                <EditIcon className="h-4 w-4 text-secondary" />
                <span>{i18nService.t('createSkillByChat')}</span>
              </button>
            </div>
          )}
        </div>
        </div>

        {/* Tabs */}
        <div className="flex items-center border-b border-border">
          <button
            type="button"
            onClick={() => {
              setActiveTab('installed');
            }}
            className={`relative px-2.5 pb-2.5 pt-0.5 text-[13px] font-semibold transition-colors ${
              activeTab === 'installed'
                ? 'text-[#191A1A] dark:text-white'
                : 'text-secondary hover:text-foreground'
            }`}
          >
            {i18nService.t('skillInstalled')}
            {installedVisibleCount > 0 && (
              <span className="ml-1.5 rounded-full bg-surface-raised px-1.5 py-0.5 text-[10px] font-medium text-secondary">
                {installedVisibleCount}
              </span>
            )}
            <div className={`absolute bottom-[-1px] left-0 right-0 h-0.5 rounded-full transition-colors ${
              activeTab === 'installed' ? 'bg-[var(--lobster-tab-indicator)]' : 'bg-transparent'
            }`} />
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('marketplace');
            }}
            className={`relative px-2.5 pb-2.5 pt-0.5 text-[13px] font-semibold transition-colors ${
              activeTab === 'marketplace'
                ? 'text-[#191A1A] dark:text-white'
                : 'text-secondary hover:text-foreground'
            }`}
          >
            {i18nService.t('skillMarketplace')}
            <div className={`absolute bottom-[-1px] left-0 right-0 h-0.5 rounded-full transition-colors ${
              activeTab === 'marketplace' ? 'bg-[var(--lobster-tab-indicator)]' : 'bg-transparent'
            }`} />
          </button>
          {updatableSkills.length > 0 && (
            <div className="ml-auto pr-1 pb-1">
              <button
                type="button"
                onClick={handleUpgradeAll}
                disabled={upgradeState?.isActive === true}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 dark:text-emerald-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {i18nService.t('skillUpgradeAll').replace('{count}', String(updatableSkills.length))}
              </button>
            </div>
          )}
        </div>

        {/* Tag filter pills (Marketplace only) */}
        {activeTab === 'marketplace' && !isLoadingMarketplace && marketplaceTagOptions.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => {
                setActiveMarketTag('all');
              }}
              className={`rounded-lg px-3 py-1 text-xs font-medium transition-colors border dark:rounded-[6px] dark:text-[13px] ${
                activeMarketTag === 'all'
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'dark:bg-[#1B1D27] border-[#E5E7EB] dark:border-[#242731] text-[#6B6B6B] dark:text-[#8B8FA4] hover:text-foreground'
              }`}
            >
              {i18nService.t('skillCategoryAll')}
            </button>
            {marketplaceTagOptions.map((tag) => (
              <button
                key={tag.id}
                type="button"
                onClick={() => {
                  setActiveMarketTag(tag.id);
                }}
                className={`rounded-lg px-3 py-1 text-xs font-medium transition-colors border dark:rounded-[6px] dark:text-[13px] ${
                  activeMarketTag === tag.id
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'dark:bg-[#1B1D27] border-[#E5E7EB] dark:border-[#242731] text-[#6B6B6B] dark:text-[#8B8FA4] hover:text-foreground'
                }`}
              >
                {tag.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="!mt-0">
      {activeTab === 'installed' && (
      <>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
        {filteredSkills.length === 0 ? (
          <div className="col-span-full text-center py-8 text-sm text-secondary">
            {i18nService.t('noSkillsAvailable')}
          </div>
        ) : (
          filteredSkills.map((skill) => {
            const openInstalledDetail = () => {
              setSelectedSkillKey(skill.skillKey);
            };
            return (
            <div
              key={skill.skillKey}
              role="button"
              tabIndex={0}
              className="flex flex-col cursor-pointer rounded-xl border border-border bg-surface p-4 shadow-subtle transition-all hover:border-primary/50 hover:shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              onClick={openInstalledDetail}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openInstalledDetail();
                }
              }}
            >
              <div className="flex items-start justify-between mb-3">
                <div className="flex items-start gap-2 min-w-0">
                  <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(0, 135, 255, 0.1)' }}>
                    <i className="iconfont icon-ico_jineng" style={{ fontSize: 20, color: '#0087FF' }} />
                  </div>
                  {(() => {
                    const parts = skillService.resolveInstalledSkillNameParts(skill);
                    // 副标题：主标题是中文时直接显示原文（不翻译），否则用 parts.zh（翻译/nameZh）
                    const subtitleZh = containsChinese(parts.en) ? parts.en : (parts.zh || '');
                    return (
                      <div className="flex flex-col gap-[2px] min-w-0">
                        <span className="text-sm font-medium text-foreground truncate">
                          {parts.en}
                        </span>
                        <div className="flex items-center gap-1.5 min-w-0">
                          {subtitleZh && (
                            <span className="text-xs text-secondary dark:text-[#878B9F] truncate">
                              {subtitleZh}
                            </span>
                          )}
                          <span className="px-1.5 h-[18px] inline-flex items-center justify-center leading-[18px] rounded border border-[#E5E7EB] dark:border-[#242731] font-medium text-[11px] text-[#6B6B6B] dark:text-[#8B8FA4] flex-shrink-0">
                            v{skill.version || '1.0.0'}
                          </span>
                        </div>
                      </div>
                    );
                  })()}
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  {skill.encrypted && <EncryptedSkillIndicator />}
                  {!readOnly && !skill.isBuiltIn && (
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); handleRequestDeleteSkill(skill); }}
                      className="p-1 rounded-lg text-secondary hover:text-red-500 dark:hover:text-red-400 transition-colors"
                      title={i18nService.t('deleteSkill')}
                    >
                      <TrashIcon className="h-4 w-4" />
                    </button>
                  )}
                  <div
                    className={`w-9 h-5 rounded-full flex items-center transition-colors flex-shrink-0 ${
                      readOnly ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                    } ${
                      skill.enabled ? 'bg-primary' : 'bg-gray-400 dark:bg-gray-600'
                    }`}
                    onClick={(e) => { e.stopPropagation(); if (!readOnly) handleToggleSkill(skill.skillKey); }}
                  >
                    <div
                      className={`w-3.5 h-3.5 rounded-full bg-white shadow-md transform transition-transform ${
                        skill.enabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                      }`}
                    />
                  </div>
                </div>
              </div>

              <p className="text-[12px] leading-[22px] text-secondary line-clamp-2 mb-3">
                {resolveInstalledSkillDescriptionSync(skillService.getLocalizedSkillDescription(skill.skillKey, skill.name, skill.description, skill.descriptionZh))}
              </p>

              <div className="flex items-center justify-between text-[11px] text-secondary">
                <div className="flex items-center gap-2">
                {skill.isOfficial && (
                  <span className="px-1.5 py-0.5 rounded bg-primary-muted text-primary font-medium">
                    {i18nService.t('official')}
                  </span>
                )}
                <span>{formatSkillDate(skill.updatedAt)}</span>
                </div>
                {(() => {
                  // 和市场卡片共用 getSkillInstallStatus，别再手写一份条件：
                  // 之前这份漏了 isBuiltIn（内置技能靠应用升级，市场给的是占位 url，
                  // 不该出现「更新」），也漏了 hasSkillDownloadUrl 之外的一致性，
                  // 于是在 2026-10-28 给内置的 content-planner 渲染出了「更新」按钮。
                  const mp = findMarketplaceForInstalledSkill(skill);
                  if (!mp || getSkillInstallStatus(mp) !== 'update_available') return null;
                  return (
                    <SkillActionButton
                      variant="upgrade"
                      label={i18nService.t('skillUpgrade')}
                      onClick={(e) => { e.stopPropagation(); handleUpgradeSkill(mp); }}
                      disabled={upgradeState?.isActive === true}
                    />
                  );
                })()}
              </div>
            </div>
            );
          })
        )}
      </div>
      </>
      )}

      {activeTab === 'marketplace' && (
        isLoadingMarketplace ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3" aria-hidden="true">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="animate-pulse rounded-xl border border-border bg-surface p-3">
                <div className="mb-3 flex items-center gap-2">
                  <div className="h-7 w-7 rounded-lg bg-surface-raised" />
                  <div className="h-3.5 w-1/3 rounded bg-surface-raised" />
                </div>
                <div className="space-y-2">
                  <div className="h-3 w-full rounded bg-surface-raised" />
                  <div className="h-3 w-2/3 rounded bg-surface-raised" />
                </div>
                <div className="mt-3 flex items-center gap-1.5">
                  <div className="h-4 w-12 rounded bg-surface-raised" />
                  <div className="h-4 w-10 rounded bg-surface-raised" />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <>
            {filteredMarketplaceSkills.length === 0 ? (
              <div className="text-center py-12 text-sm text-secondary">
                {i18nService.t('skillMarketplaceEmpty')}
              </div>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
                {filteredMarketplaceSkills.map((skill) => {
                  const openMarketplaceDetail = () => {
                    setSelectedMarketplaceSkill(skill);
                    // 定位：技能市场弹窗 URL 为空 —— 打印弹窗实际拿到的那条数据
                    console.warn(
                      '[SkillMarketplace] open detail id=', skill.id,
                      '| source=', JSON.stringify(skill.source),
                      '| download url=', skill.url,
                    );
                  };
                  return (
              <div
                key={skill.id}
                role="button"
                tabIndex={0}
                className="flex flex-col cursor-pointer rounded-xl border border-border bg-surface p-4 shadow-subtle transition-all hover:border-primary/50 hover:shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                onClick={openMarketplaceDetail}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openMarketplaceDetail();
                  }
                }}
              >
                <div className="flex items-start justify-between mb-3">
                  <div className="flex items-start gap-2 min-w-0">
                    <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(0, 135, 255, 0.1)' }}>
                      <i className="iconfont icon-ico_jineng" style={{ fontSize: 20, color: '#0087FF' }} />
                    </div>
                    {(() => {
                      const parts = skillService.resolveMarketplaceSkillNameParts(skill);
                        // 副标题：主标题是中文时直接显示原文（不翻译），否则用 parts.zh（翻译/nameZh）
                        const subtitleZh = containsChinese(parts.en) ? parts.en : (parts.zh || '');
                      return (
                        <div className="flex flex-col gap-[2px] min-w-0">
                          <span className="text-sm font-medium text-foreground truncate">
                            {parts.en}
                          </span>
                          <div className="flex items-center gap-1.5 min-w-0">
                            {subtitleZh && (
                              <span className="text-xs text-secondary dark:text-[#878B9F] truncate">
                                {subtitleZh}
                              </span>
                            )}
                            <span className="px-1.5 h-[18px] inline-flex items-center justify-center leading-[18px] rounded border border-[#E5E7EB] dark:border-[#242731] font-medium text-[11px] text-[#6B6B6B] dark:text-[#8B8FA4] flex-shrink-0">
                              v{skill.version || '1.0.0'}
                            </span>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                  <div className="flex flex-shrink-0 items-center gap-2">
                    {skill.encrypted && <EncryptedSkillIndicator />}
                    {(() => {
                      const status = getSkillInstallStatus(skill);
                      if (status === 'update_available') {
                        return (
                          <SkillActionButton
                            variant="upgrade"
                            label={i18nService.t('skillUpgrade')}
                            onClick={(e) => { e.stopPropagation(); handleUpgradeSkill(skill); }}
                            disabled={upgradeState?.isActive === true}
                          />
                        );
                      }
                      if (status === 'installed') {
                        return (
                          <SkillActionButton variant="installed" label={i18nService.t('skillAlreadyInstalled')} />
                        );
                      }
                      return !readOnly ? (
                        <SkillActionButton
                          variant="install"
                          label={installingSkillId === skill.id ? i18nService.t('skillInstalling') : i18nService.t('skillInstall')}
                          onClick={(e) => { e.stopPropagation(); handleInstallMarketplaceSkill(skill); }}
                          disabled={installingSkillId !== null}
                        />
                      ) : null;
                    })()}
                  </div>
                </div>

                <p className="text-[12px] leading-[22px] text-secondary line-clamp-2 mb-3">
                  {skillService.getMarketplaceSkillLocalizedDescription(skill)}
                </p>

                <div className="mt-auto flex items-center gap-2 text-[11px] text-secondary">
                  {skill.source?.from && (
                    <>
                      <span className="px-2 py-1 rounded bg-surface-raised font-medium text-xs text-[#6B6B6B] dark:text-[#8B8FA4]">
                        {resolveSkillSourceFromSync(skill.source.from)}
                      </span>
                    </>
                  )}
                  </div>
              </div>
                  );
                })}
          </div>
            )}
          </>
        )
      )}
      </div>

      {selectedMarketplaceSkill && createPortal(
        <Modal
          onClose={() => {
            setSelectedMarketplaceSkill(null);
          }}
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          className="flex max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-border bg-surface p-6 shadow-2xl"
        >
            <div className="mb-4 flex flex-shrink-0 items-start justify-between">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(0, 135, 255, 0.1)' }}>
                  <i className="iconfont icon-ico_jineng" style={{ fontSize: 20, color: '#0087FF' }} />
                </div>
                <div className="min-w-0">
                  <div className="text-base font-semibold text-foreground truncate">
                    {resolveMarketplaceSkillNameSync(selectedMarketplaceSkill)}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedMarketplaceSkill(null);
                }}
                className="p-1.5 rounded-lg text-secondary hover:text-foreground hover:bg-surface-raised transition-colors flex-shrink-0"
              >
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1">
              <p className="mb-4 break-words text-sm text-secondary">
                {skillService.getMarketplaceSkillLocalizedDescription(selectedMarketplaceSkill)}
              </p>

              <div className="mb-5 space-y-2">
                {selectedMarketplaceSkill.version && (
                  <div className="flex items-center text-xs">
                    <span className="w-16 flex-shrink-0 text-secondary">{i18nService.t('skillDetailVersion')}</span>
                    <span className="px-1.5 py-0.5 rounded bg-surface-raised text-foreground font-medium">
                      v{selectedMarketplaceSkill.version}
                    </span>
                  </div>
                )}
                {selectedMarketplaceSkill.source?.from && (
                  <div className="flex items-center text-xs">
                    <span className="w-16 flex-shrink-0 text-secondary">{i18nService.t('skillDetailSource')}</span>
                    <span className="px-1.5 py-0.5 rounded bg-surface-raised text-foreground font-medium">
                      {resolveSkillSourceFromSync(selectedMarketplaceSkill.source.from)}
                    </span>
                    {selectedMarketplaceSkill.source.author && !hasYoudaoSkillText(selectedMarketplaceSkill.source.author) && (
                      <span className="ml-1.5 px-1.5 py-0.5 rounded bg-surface-raised text-foreground font-medium">
                        {sanitizeUserFacingSkillText(selectedMarketplaceSkill.source.author)}
                      </span>
                    )}
                  </div>
                )}
                {isUsableSourceUrl(selectedMarketplaceSkill.source?.url) && (
                  <div className="flex items-start text-xs">
                    <span className="w-16 flex-shrink-0 text-secondary pt-0.5">URL</span>
                    <button
                      type="button"
                      className="min-w-0 break-all text-left text-primary hover:underline"
                      onClick={(e) => { e.stopPropagation(); window.electron.shell.openExternal(selectedMarketplaceSkill.source.url); }}
                    >
                      {sanitizeUserFacingSkillText(selectedMarketplaceSkill.source.url)}
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="flex-shrink-0">
              {(() => {
                const status = getSkillInstallStatus(selectedMarketplaceSkill);
                if (status === 'update_available' && hasSkillDownloadUrl(selectedMarketplaceSkill)) {
                  const installedVer = getInstalledVersion(selectedMarketplaceSkill);
                  return (
                    <button
                      type="button"
                      onClick={() => handleUpgradeSkill(selectedMarketplaceSkill)}
                      disabled={upgradeState?.isActive === true}
                      className="w-full py-2.5 rounded-xl bg-amber-500 text-white text-sm font-medium hover:bg-amber-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
                    >
                      {i18nService.t('skillUpgrade')} v{installedVer} → v{selectedMarketplaceSkill.version}
                    </button>
                  );
                }
                if (status === 'installed') {
                  return (
                    <div className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-green-500/10 text-green-600 dark:text-green-400 text-sm font-medium">
                      {i18nService.t('skillAlreadyInstalled')}
                    </div>
                  );
                }
                return !readOnly ? (
                  <button
                    type="button"
                    onClick={() => handleInstallMarketplaceSkill(selectedMarketplaceSkill)}
                    disabled={installingSkillId !== null}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-primary py-2.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {installingSkillId === selectedMarketplaceSkill.id ? i18nService.t('skillInstalling') : i18nService.t('skillInstall')}
                  </button>
                ) : null;
              })()}
            </div>
        </Modal>
      , document.body)}

      {selectedSkill && createPortal(
        <Modal
          onClose={() => {
            setSelectedSkillKey(null);
          }}
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          className="flex max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-border bg-surface p-6 shadow-2xl"
        >
            <div className="mb-4 flex flex-shrink-0 items-start justify-between">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(0, 135, 255, 0.1)' }}>
                  <i className="iconfont icon-ico_jineng" style={{ fontSize: 20, color: '#0087FF' }} />
                </div>
                <div className="min-w-0">
                  <div className="text-base font-semibold text-foreground truncate">
                    {resolveInstalledSkillNameSync(selectedSkill)}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedSkillKey(null);
                }}
                className="p-1.5 rounded-lg text-secondary hover:text-foreground hover:bg-surface-raised transition-colors flex-shrink-0"
              >
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1">
              <p className="mb-4 break-words text-sm text-secondary">
                {resolveInstalledSkillDescriptionSync(skillService.getLocalizedSkillDescription(selectedSkill.skillKey, selectedSkill.name, selectedSkill.description, selectedSkill.descriptionZh))}
              </p>

              <div className="mb-5 space-y-2">
                {(() => {
                  const mp = findMarketplaceForInstalledSkill(selectedSkill);
                  return (
                    <>
                      {selectedSkill.isOfficial && (
                        <div className="flex items-center text-xs">
                          <span className="w-16 flex-shrink-0 text-secondary">{i18nService.t('skillDetailSource')}</span>
                          <span className="px-1.5 py-0.5 rounded bg-primary-muted text-primary font-medium">
                            {i18nService.t('official')}
                          </span>
                          {mp?.source?.author && !hasYoudaoSkillText(mp.source.author) && (
                            <span className="ml-1.5 px-1.5 py-0.5 rounded bg-surface-raised text-foreground font-medium">
                              {sanitizeUserFacingSkillText(mp.source.author)}
                            </span>
                          )}
                        </div>
                      )}
                      {!selectedSkill.isOfficial && mp?.source?.from && (
                        <div className="flex items-center text-xs">
                          <span className="w-16 flex-shrink-0 text-secondary">{i18nService.t('skillDetailSource')}</span>
                          <span className="px-1.5 py-0.5 rounded bg-surface-raised text-foreground font-medium">
                            {resolveSkillSourceFromSync(mp.source.from)}
                          </span>
                          {mp.source.author && !hasYoudaoSkillText(mp.source.author) && (
                            <span className="ml-1.5 px-1.5 py-0.5 rounded bg-surface-raised text-foreground font-medium">
                              {sanitizeUserFacingSkillText(mp.source.author)}
                            </span>
                          )}
                        </div>
                      )}
                      {isUsableSourceUrl(mp?.source?.url) && (
                        <div className="flex items-start text-xs">
                          <span className="w-16 flex-shrink-0 text-secondary pt-0.5">URL</span>
                          <button
                            type="button"
                            className="min-w-0 break-all text-left text-primary hover:underline"
                            onClick={(e) => { e.stopPropagation(); window.electron.shell.openExternal(mp.source.url); }}
                          >
                            {sanitizeUserFacingSkillText(mp.source.url)}
                          </button>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>

              {/* 技能内容（2026-10-28）：进化工坊「采纳」改的是 SKILL.md **正文**，
                  而 `## 修订依据` 同样是正文段、不进 frontmatter ⇒ 上面那句 description
                  不会跟着变（它只读 frontmatter.description）。现场「工坊改了 test1、
                  技能页看不到」就是这里没有正文出口。
                  ⇒ 把 `selectedSkill.prompt` 摊出来。这个字段是主进程 `parseSkillDir` 里的
                  `content.trim()`（已剥掉 frontmatter），正好就是正文。
                  ⚠️ 默认收起：有的技能正文很长，展开会把弹窗撑满、把下面的删除/开关挤没。
                  ⚠️ 样式跟这个弹窗自己的主题走（`text-secondary` / `border-border`），
                  别把工坊那套固定经典浅色（`#3D3D3D` / `#F3F4F6`）带进来。
                  ⚠️ **用 `div` 不用 `pre`**：`index.css` 里有一条全局
                  `pre { padding: 1em !important; margin: 1em 0 !important; }`，
                  在别处能用 `!` 前缀压过去，但这里没必要为了语义多打三四颗 `!`；
                  `whitespace-pre-wrap` 已经把换行和连续空格保住了。 */}
              {selectedSkill.prompt?.trim() && (
                <details className="group mb-5">
                  <summary className="flex cursor-pointer select-none items-center gap-1.5 text-xs text-secondary">
                    <ChevronRightIcon className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
                    {i18nService.t('skillDetailContent')}
                  </summary>
                  <div className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-surface-raised px-3 py-2 font-sans text-xs leading-relaxed text-foreground">
                    {selectedSkill.prompt.trim()}
                  </div>
                </details>
              )}
            </div>

            <div className="flex flex-shrink-0 items-center justify-between">
              {!readOnly && !selectedSkill.isBuiltIn ? (
                <button
                  type="button"
                  onClick={() => { setSelectedSkillKey(null); handleRequestDeleteSkill(selectedSkill); }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-sm rounded-xl text-red-500 dark:text-red-400 hover:bg-red-500/10 transition-colors"
                >
                  <TrashIcon className="h-4 w-4" />
                  {i18nService.t('deleteSkill')}
                </button>
              ) : (
                <div />
              )}
              <div
                className={`w-9 h-5 rounded-full flex items-center transition-colors flex-shrink-0 ${
                  readOnly ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                } ${
                  selectedSkill.enabled ? 'bg-primary' : 'bg-gray-400 dark:bg-gray-600'
                }`}
                onClick={() => {
                  if (readOnly) return;
                  handleToggleSkill(selectedSkill.skillKey);
                }}
              >
                <div
                  className={`w-3.5 h-3.5 rounded-full bg-white shadow-md transform transition-transform ${
                    selectedSkill.enabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                  }`}
                />
              </div>
            </div>
        </Modal>
      , document.body)}

      {skillPendingDelete && createPortal(
        <Modal onClose={handleCancelDeleteSkill} overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/60" className="w-full max-w-sm mx-4 rounded-2xl bg-surface border border-border shadow-2xl p-5">
            <div className="text-lg font-semibold text-foreground">
              {i18nService.t('deleteSkill')}
            </div>
            <p className="mt-2 text-sm text-secondary">
              {i18nService.t('skillDeleteConfirm').replace('{name}', sanitizeUserFacingSkillText(skillPendingDelete.name))}
            </p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={handleCancelDeleteSkill}
                disabled={isDeletingSkill}
                className="px-3 py-1.5 text-xs rounded-lg border border-border text-secondary hover:bg-surface-raised transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {i18nService.t('cancel')}
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteSkill}
                disabled={isDeletingSkill}
                className="px-3 py-1.5 text-xs rounded-lg bg-red-500 text-white hover:bg-red-600 dark:bg-red-500 dark:hover:bg-red-400 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {i18nService.t('confirmDelete')}
              </button>
            </div>
        </Modal>
      , document.body)}

      {isRemoteImportOpen && createPortal(
        <Modal
          onClose={() => {
            setIsRemoteImportOpen(false);
          }}
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
          className="w-full max-w-md mx-4 rounded-2xl bg-surface border border-border shadow-2xl p-6"
        >
            <div className="flex items-start justify-between">
              <div className="text-lg font-semibold text-foreground">
                {i18nService.t('remoteImportTitle')}
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsRemoteImportOpen(false);
                }}
                className="p-1.5 rounded-lg text-secondary hover:text-foreground hover:bg-surface-raised transition-colors"
              >
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 flex items-center gap-1 border-b border-border">
              {importSourceTypes.map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => {
                    setImportTab(type);
                    setSkillDownloadSource('');
                  }}
                  className={`px-3 py-1.5 text-sm font-medium transition-colors relative ${
                    importTab === type
                      ? 'text-[#191A1A] dark:text-white'
                      : 'text-secondary hover:text-foreground'
                  }`}
                >
                  {i18nService.t(importTabConfig[type].tabLabelKey)}
                  {importTab === type && (
                    <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary rounded-full" />
                  )}
                </button>
              ))}
            </div>

            <div className="mt-4 space-y-3">
              <p className="text-sm text-secondary">
                {i18nService.t(importTabConfig[importTab].descriptionKey)}
              </p>
              <div className="text-xs font-semibold tracking-wide text-secondary">
                {i18nService.t(importTabConfig[importTab].urlLabelKey)}
              </div>
              <input
                ref={importInputRef}
                type="text"
                value={skillDownloadSource}
                onChange={(e) => setSkillDownloadSource(e.target.value)}
                placeholder={i18nService.t(importTabConfig[importTab].placeholderKey)}
                className="w-full px-3 py-2.5 text-sm rounded-xl bg-background text-foreground placeholder-secondary border border-border focus:outline-none focus:ring-2 focus:ring-primary"
              />
              <p className="text-xs text-secondary">
                {i18nService.t(importTabConfig[importTab].examplesKey)}
              </p>
              <button
                type="button"
                onClick={handleImportFromDialog}
                disabled={isDownloadingSkill || !skillDownloadSource.trim()}
                className="w-full py-2.5 rounded-xl bg-primary text-white text-sm font-medium hover:bg-primary-hover transition-colors disabled:opacity-50"
              >
                {isDownloadingSkill ? i18nService.t('importingSkill') : i18nService.t('importSkill')}
              </button>
            </div>
        </Modal>
      , document.body)}

      {securityReport && (
        <SkillSecurityReport
          report={securityReport}
          onAction={handleSecurityReportAction}
          isLoading={isConfirmingInstall}
        />
      )}

      {/* 1118（自进化 S5）：市场更新融合确认弹窗。用户口述流程：点更新 → 说明
          「更新的内容会和现有磁盘的进行融合」→ 确认后才走升级；取消则磁盘不动。 */}
      {mergeUpgradeTarget && (
        <Modal
          onClose={() => setMergeUpgradeTarget(null)}
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          className="flex max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-border bg-surface p-6 shadow-2xl"
        >
          <div className="mb-4 flex items-start justify-between">
            <div className="flex min-w-0 items-center gap-3">
              <div
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
                style={{ background: 'rgba(0, 135, 255, 0.1)' }}
              >
                <i className="iconfont icon-ico_jineng" style={{ fontSize: 20, color: '#0087FF' }} />
              </div>
              <div className="text-base font-semibold text-foreground truncate">
                {i18nService.t('skillMarketMergeTitle')}
                <span className="ml-2 text-sm font-normal text-secondary">
                  {resolveMarketplaceSkillNameSync(mergeUpgradeTarget)}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setMergeUpgradeTarget(null)}
              className="shrink-0 rounded-lg p-1.5 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
              aria-label={i18nService.t('skillMarketMergeCancel')}
            >
              <XMarkIcon className="h-5 w-5" />
            </button>
          </div>
          <p className="mb-6 text-sm leading-relaxed text-secondary">
            {i18nService.t('skillMarketMergeBody')}
          </p>
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setMergeUpgradeTarget(null)}
              className="rounded-xl border border-border px-4 py-2 text-sm text-foreground transition-colors hover:bg-surface-raised"
            >
              {i18nService.t('skillMarketMergeCancel')}
            </button>
            <button
              type="button"
              onClick={() => void confirmMergeUpgrade()}
              className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90"
            >
              {i18nService.t('skillMarketMergeConfirm')}
            </button>
          </div>
        </Modal>
      )}

      {upgradeState?.isActive && createPortal(
        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/60">
          <div className="w-full max-w-sm mx-4 rounded-2xl dark:bg-claude-darkSurface bg-claude-surface border dark:border-claude-darkBorder border-claude-border shadow-2xl p-6">
            <div className="text-center">
              <div className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-4">
                {i18nService.t('skillUpgrading')
                  .replace('{current}', String(upgradeState.current))
                  .replace('{total}', String(upgradeState.total))}
              </div>

              <div className="w-full h-2 rounded-full dark:bg-claude-darkBorder bg-claude-border mb-3">
                <div
                  className="h-full rounded-full bg-amber-500 transition-all duration-300"
                  style={{ width: `${(upgradeState.current / upgradeState.total) * 100}%` }}
                />
              </div>

              <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mb-4">
                {i18nService.t('skillUpgradingCurrent')
                  .replace('{name}', upgradeState.currentSkillName)
                  .replace('{version}', upgradeState.currentSkillVersion)}
              </div>

              {upgradeState.total > 1 && (
                <button
                  type="button"
                  onClick={() => { upgradeCancelledRef.current = true; }}
                  className="px-4 py-1.5 text-xs rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
                >
                  {i18nService.t('skillUpgradeCancel')}
                </button>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}

    </div>
  );
};

export default SkillsManager;
