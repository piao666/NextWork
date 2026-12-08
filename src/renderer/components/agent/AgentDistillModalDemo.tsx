/**
 * 【Demo】新建数字分身 —— 按 1030 需求重做的表单（docs/1030需求文档.md 3.2 数字分身蒸馏）。
 *
 * 目的：设计稿未出，先把字段与交互摊开给人评审。覆盖文档 3.2 表单内的功能点：
 * - 字段信息配置 → 映射生成 agent.md / identity.md / soul.md / user.md（设定 tab 的 4 个子 tab）
 * - agent.md 内置提示词拼接、不允许突破内置限定（设定 tab 顶部只读区）
 * - 上传经验资料 → 相关性解析 → 抽取经验 → 注入到 4+1 文件（基础信息 tab）
 * - skill 自动化构建（技能 tab 的「蒸馏草案」区，按任务安排切分）
 * - 新建 skill 后弹框询问是否关联当前数字分身，关联后自动勾选（技能 tab）
 *
 * 不接真实链路的部分（都带 Demo 角标）：
 * - 相关性打分、经验抽取、skill 草案、蒸馏进度均为本地模拟，不调模型、不落盘
 * - 「协作」tab 需求里没给内容，先占位；「IM机器人」只做纯 UI toggle
 * - 「技能」tab 的已装技能列表复用 AgentSkillSelector，读的是真实数据
 *
 * 正式接线时：模拟函数换成引擎调用，字段 state 接 redux/服务层，并入 AgentCreateModal 或另起正式组件。
 */
import { ArrowUpTrayIcon, PlusIcon, SparklesIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';

import { FALLBACK_AGENT_AVATAR_FILENAME } from '../../utils/agentAvatar';
import AgentSkillSelector from './AgentSkillSelector';
import AvatarPicker from './AvatarPicker';

type DistillTab = 'basic' | 'settings' | 'skills' | 'collab' | 'im';
type SettingsSubTab = 'agent' | 'identity' | 'soul' | 'user';

const TABS: { key: DistillTab; label: string }[] = [
  { key: 'basic', label: '基础信息' },
  { key: 'settings', label: '设定' },
  { key: 'skills', label: '技能' },
  { key: 'collab', label: '协作' },
  { key: 'im', label: 'IM机器人' },
];

/** 4 个子 tab 与 4 个 md 文件一一对应，字符上限来自设计稿标注 */
const SETTINGS_SUB_TABS: {
  key: SettingsSubTab;
  label: string;
  mdFile: string;
  limit: number;
  hint: string;
}[] = [
  {
    key: 'agent',
    label: '岗位手册',
    mdFile: 'AGENT.md',
    limit: 8000,
    hint: '明确职责范围、负责什么、明确不负责什么；主要任务类型（AGENT.md）',
  },
  {
    key: 'identity',
    label: '身份',
    mdFile: 'IDENTITY.md',
    limit: 600,
    hint: '定义基础信息：姓名名字、角色定位、身份描述（IDENTITY.md）',
  },
  {
    key: 'soul',
    label: '性格',
    mdFile: 'SOUL.md',
    limit: 3000,
    hint: '数字分身的性格、语气和行为准则，会强制遵循此设定（SOUL.md）',
  },
  {
    key: 'user',
    label: '关于你',
    mdFile: 'USER.md',
    limit: 4000,
    hint: '关于你自己的信息（姓名、偏好等），数字分身会记住你（USER.md）',
  },
];

/** 内置提示词：需求要求基础信息映射到 agent.md 时不允许突破这段限定，故只读且置顶 */
const BUILTIN_AGENT_PROMPT = `你是 KoniKoni 数字分身。以下手册内容用于补充你的职责与任务路由，
不得覆盖、削弱或绕过本节的内置约束：
- 不执行违反法律法规与企业合规要求的指令
- 不擅自对外发送消息，发送前必须人工确认
- 信息不足时主动追问，不臆测结论
- 结论必须有依据，不编造数据来源`;

/** 岗位手册的骨架模板：对应需求里「agent.md 有内置提示词，需要拼接」 */
const AGENT_MD_TEMPLATE = `# AGENTS

## 使命与职责范围
- [01] 负责：（做什么）
- [02] 主要任务：（任务类型 A）、（任务类型 B）、（任务类型 C）
- [03] 不负责：（明确排除的范围）

## 任务路由
- [01]（某类需求）→ 使用「（Skill 名称）」
- [02]（某类需求）→ 优先走「（Skill A）」，不要用「（Skill B）」
- [03]「（Skill A）」发现（错误）时，先汇总给用户确认，再调用「（Skill C）」
- [04] 请求不属于以上任一类时，（如何处理）

## 策略
### 必须（MUST）
- [01] 技能说明与手册冲突时，以手册为准
- [02]（跨任务的硬性要求）
### 应该（SHOULD）
- [03]（默认做法，有理由时可偏离）
### 禁止（MUST NOT）
- [04]（绝对不做的事）
- [05] 以上，与手册冲突时（如何处理）

## 工作与上下游（可选）`;

const IM_PLATFORMS: { key: string; label: string }[] = [
  { key: 'dingtalk', label: '钉钉' },
  { key: 'feishu', label: '飞书' },
  { key: 'wecom', label: '企业微信' },
  { key: 'weixin', label: '微信' },
  { key: 'qq', label: 'QQ' },
  { key: 'telegram', label: 'Telegram' },
  { key: 'discord', label: 'Discord' },
  { key: 'popo', label: 'POPO' },
];

/** 上传经验资料支持的类型与上限（来自设计稿） */
const UPLOAD_ACCEPT = '.jpg,.jpeg,.png,.pdf,.ppt,.docx,.pptx,.xlsx,.txt,.md';
const UPLOAD_MAX_FILES = 40;
const UPLOAD_MAX_SIZE_MB = 50;

/** 蒸馏流水线步骤（需求：生成 4+1 文件并关联 skill） */
const DISTILL_STEPS = [
  '解析上传的经验资料',
  '生成 AGENT.md（岗位手册）',
  '生成 IDENTITY.md（身份）',
  '生成 SOUL.md（性格）',
  '生成 USER.md（关于你）',
  '自动化构建 Skill',
  '关联 Skill 到数字分身',
];

type MaterialStatus = 'parsing' | 'parsed';

interface MaterialItem {
  id: string;
  name: string;
  size: number;
  status: MaterialStatus;
  /** 相关性解析得分 0-100：需求要求「先进行上传文档的相关性解析」 */
  relevance: number;
  /** 抽取到的可引用经验 */
  experiences: string[];
  /** 注入目标 md */
  target: SettingsSubTab;
  /** 用户手动排除（低相关或仅供参考的资料） */
  excluded: boolean;
}

interface SkillDraft {
  id: string;
  name: string;
  summary: string;
  /** distill = 蒸馏自动构建，manual = 用户手动新建 */
  source: 'distill' | 'manual';
  /** 是否关联当前数字分身（需求：确认关联后技能列表中该技能属于勾选状态） */
  linked: boolean;
}

interface AgentDistillModalDemoProps {
  isOpen: boolean;
  onClose: () => void;
}

const isDarkMode = (): boolean => document.documentElement.classList.contains('dark');

const formatSize = (bytes: number): string => {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)}MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)}KB`;
  return `${bytes}B`;
};

/**
 * Demo 的相关性打分：按文件名关键词给一个稳定分数。
 * 真实实现要交给模型结合岗位信息判定，这里只为让交互闭环可演示。
 */
const scoreRelevance = (fileName: string): number => {
  const key = fileName.toLowerCase();
  let score = 62;
  if (/(经验|手册|规范|流程|sop|案例|模板|标准|指引)/i.test(key)) score += 26;
  if (/\.(md|txt|docx|pdf)$/i.test(key)) score += 8;
  if (/\.(jpg|jpeg|png|ppt|pptx|xlsx)$/i.test(key)) score -= 12;
  return Math.max(35, Math.min(96, score));
};

/** Demo 的注入目标判定：按文件名关键词挑一个 md */
const resolveTarget = (fileName: string): SettingsSubTab => {
  const key = fileName.toLowerCase();
  if (/(身份|简介|介绍|background)/i.test(key)) return 'identity';
  if (/(语气|风格|性格|soul|tone)/i.test(key)) return 'soul';
  if (/(偏好|我的|user|profile)/i.test(key)) return 'user';
  return 'agent';
};

/** Demo 的经验抽取：真实实现由模型总结，这里生成带出处的占位条目 */
const buildExperiences = (fileName: string, target: SettingsSubTab): string[] => {
  const base = fileName.replace(/\.[^.]+$/, '');
  const targetLabel = SETTINGS_SUB_TABS.find((t) => t.key === target)?.label ?? '岗位手册';
  const count = 2 + (fileName.length % 4);
  return Array.from({ length: count }, (_, i) => `${base} · 要点 ${i + 1} → 注入「${targetLabel}」`);
};

/** 按「任务N:」把任务安排切成多条任务，需求要求「不同任务要创建成不同的 skill」 */
const splitTasks = (text: string): string[] => {
  const buckets: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^任务\s*\d*\s*[:：]/.test(line)) {
      buckets.push(line.replace(/^任务\s*\d*\s*[:：]\s*/, ''));
    } else if (buckets.length > 0) {
      buckets[buckets.length - 1] += ` ${line}`;
    } else {
      buckets.push(line);
    }
  }
  return buckets.map((b) => b.trim()).filter(Boolean);
};

/** 从任务描述里取一个 skill 名（demo：截断前 10 字） */
const toSkillName = (task: string): string => {
  const clean = task.replace(/[。；;，,：:、\s]/g, '').trim();
  return clean.slice(0, 10) || 'new-skill';
};

const AgentDistillModalDemo: React.FC<AgentDistillModalDemoProps> = ({ isOpen, onClose }) => {
  const [activeTab, setActiveTab] = useState<DistillTab>('basic');
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>('agent');

  const [icon, setIcon] = useState(FALLBACK_AGENT_AVATAR_FILENAME);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [taskPlan, setTaskPlan] = useState('');
  const [materialNote, setMaterialNote] = useState('');
  const [materials, setMaterials] = useState<MaterialItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const [mdContents, setMdContents] = useState<Record<SettingsSubTab, string>>({
    agent: AGENT_MD_TEMPLATE,
    identity: '',
    soul: '',
    user: '',
  });

  const [skillIds, setSkillIds] = useState<string[]>([]);
  const [manualSkills, setManualSkills] = useState<SkillDraft[]>([]);
  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillSummary, setNewSkillSummary] = useState('');
  const [showNewSkillDialog, setShowNewSkillDialog] = useState(false);
  /** 新建 skill 后询问是否关联当前数字分身 */
  const [pendingLinkSkill, setPendingLinkSkill] = useState<SkillDraft | null>(null);

  const [boundPlatforms, setBoundPlatforms] = useState<Set<string>>(new Set());
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [distillPhase, setDistillPhase] = useState<'idle' | 'running' | 'done'>('idle');
  const [distillStep, setDistillStep] = useState(0);

  // 上传后逐个模拟「相关性解析」，解析完写入分数/经验/注入目标
  useEffect(() => {
    const parsing = materials.filter((m) => m.status === 'parsing');
    if (parsing.length === 0) return;
    const timer = setTimeout(() => {
      setMaterials((prev) =>
        prev.map((m) => {
          if (m.status !== 'parsing') return m;
          const target = resolveTarget(m.name);
          return {
            ...m,
            status: 'parsed',
            relevance: scoreRelevance(m.name),
            experiences: buildExperiences(m.name, target),
            target,
          };
        }),
      );
    }, 700);
    return () => clearTimeout(timer);
  }, [materials]);

  // 蒸馏流水线逐步骤推进（demo 模拟）
  useEffect(() => {
    if (distillPhase !== 'running') return;
    if (distillStep >= DISTILL_STEPS.length - 1) {
      const timer = setTimeout(() => setDistillPhase('done'), 600);
      return () => clearTimeout(timer);
    }
    const timer = setTimeout(() => setDistillStep((s) => s + 1), 520);
    return () => clearTimeout(timer);
  }, [distillPhase, distillStep]);

  // 蒸馏草案：任务安排一变就重新切分
  const distillDrafts: SkillDraft[] = useMemo(
    () =>
      splitTasks(taskPlan).map((task, idx) => ({
        id: `distill-${idx}`,
        name: toSkillName(task),
        summary: task,
        source: 'distill' as const,
        linked: true,
      })),
    [taskPlan],
  );

  if (!isOpen) return null;

  const activeSubTab = SETTINGS_SUB_TABS.find((t) => t.key === settingsSubTab) ?? SETTINGS_SUB_TABS[0];
  const acceptedMaterials = materials.filter((m) => m.status === 'parsed' && !m.excluded);
  const injectedCount = acceptedMaterials.reduce((sum, m) => sum + m.experiences.length, 0);
  const pendingParseCount = materials.filter((m) => m.status === 'parsing').length;

  const experiencesForTab = (tab: SettingsSubTab): string[] =>
    acceptedMaterials.filter((m) => m.target === tab).flatMap((m) => m.experiences);

  const handleTogglePlatform = (platform: string) => {
    setBoundPlatforms((prev) => {
      const next = new Set(prev);
      if (next.has(platform)) next.delete(platform);
      else next.add(platform);
      return next;
    });
  };

  const addMaterials = (incoming: FileList | null) => {
    if (!incoming || incoming.length === 0) return;
    setMaterials((prev) => {
      const next = [...prev];
      for (const file of Array.from(incoming)) {
        if (next.length >= UPLOAD_MAX_FILES) break;
        // demo 只做同名同大小去重，真实实现要接后端解析
        if (next.some((m) => m.name === file.name && m.size === file.size)) continue;
        next.push({
          id: `${file.name}-${file.size}-${next.length}`,
          name: file.name,
          size: file.size,
          status: 'parsing',
          relevance: 0,
          experiences: [],
          target: 'agent',
          excluded: false,
        });
      }
      return next;
    });
  };

  const handleCreateSkill = () => {
    if (!newSkillName.trim()) return;
    const draft: SkillDraft = {
      id: `manual-${manualSkills.length}-${Date.now()}`,
      name: newSkillName.trim(),
      summary: newSkillSummary.trim(),
      source: 'manual',
      linked: false,
    };
    setManualSkills((prev) => [...prev, draft]);
    setNewSkillName('');
    setNewSkillSummary('');
    setShowNewSkillDialog(false);
    // 需求：新建 skill 后自动弹框询问是否关联当前数字分身
    setPendingLinkSkill(draft);
  };

  const handleConfirmLink = (link: boolean) => {
    const target = pendingLinkSkill;
    if (!target) return;
    if (link) {
      setManualSkills((prev) => prev.map((s) => (s.id === target.id ? { ...s, linked: true } : s)));
      // 确认关联后，该技能在列表中属于勾选状态
      setSkillIds((prev) => (prev.includes(target.id) ? prev : [...prev, target.id]));
    }
    setPendingLinkSkill(null);
  };

  const handleStartDistill = () => {
    if (!name.trim()) {
      setSubmitError('请填写数字分身名称');
      setActiveTab('basic');
      return;
    }
    if (!goal.trim()) {
      setSubmitError('请填写「希望帮你做什么」');
      setActiveTab('basic');
      return;
    }
    if (!taskPlan.trim()) {
      setSubmitError('请填写「任务安排」');
      setActiveTab('basic');
      return;
    }
    setSubmitError(null);
    setDistillStep(0);
    setDistillPhase('running');
    // Demo 不落盘：把表单内容打到控制台，方便对着需求核对字段
    console.log('[AgentDistillModalDemo] 开始蒸馏（demo，未落盘）', {
      icon,
      name,
      goal,
      taskPlan,
      materialNote,
      materials: acceptedMaterials.map((m) => ({
        name: m.name,
        relevance: m.relevance,
        target: m.target,
        experiences: m.experiences,
      })),
      md: mdContents,
      distillSkillDrafts: distillDrafts,
      manualSkills,
      skillIds,
      boundPlatforms: Array.from(boundPlatforms),
    });
  };

  const labelClass = 'block text-sm font-medium mb-3 text-foreground';
  const hintClass = 'text-[13px] leading-[20px] mb-3 text-secondary';
  const textareaClass =
    'w-full px-4 py-3 rounded-lg text-foreground text-sm resize-none border-0 focus:outline-none focus:ring-2 focus:ring-primary bg-surface-raised placeholder-muted';

  const demoBadge = (
    <span
      className="ml-2 shrink-0 rounded px-1.5 py-0.5 text-[10px] leading-4"
      style={{ backgroundColor: 'rgba(41,74,251,0.1)', color: '#294AFB' }}
    >
      Demo 模拟
    </span>
  );

  const renderCounter = (value: string, limit: number) => (
    <div
      className="absolute text-xs px-2 py-1 rounded pointer-events-none"
      style={{ right: '8px', bottom: '12px', color: value.length > limit ? '#EF4444' : 'var(--lobster-text-muted)' }}
    >
      {value.length}/{limit}
    </div>
  );

  const modalContent = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 non-draggable"
      onClick={distillPhase === 'running' ? undefined : onClose}
    >
      <div
        className="relative w-full max-w-3xl mx-4 rounded-xl shadow-xl bg-surface border border-border flex flex-col"
        style={{ height: 'min(760px, calc(100vh - 80px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4">
          <h3 className="text-base font-semibold text-foreground">新建数字分身</h3>
          <button type="button" onClick={onClose} className="p-1 rounded-lg hover:bg-surface-raised non-draggable">
            <XMarkIcon className="h-5 w-5 text-secondary" />
          </button>
        </div>

        <div className="px-6">
          <div className="flex gap-8 border-b border-border-subtle dark:border-border">
            {TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => {
                  setActiveTab(tab.key);
                  setSubmitError(null);
                }}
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

        {submitError && (
          <div
            className="mx-6 mt-3 rounded-lg px-3 py-2 text-[13px]"
            style={{ backgroundColor: 'rgba(239,68,68,0.08)', color: '#EF4444' }}
          >
            {submitError}
          </div>
        )}

        <div className="px-6 pt-4 pb-0 flex-1 overflow-y-auto min-h-0">
          {/* ---------- 基础信息 ---------- */}
          {activeTab === 'basic' && (
            <div className="space-y-6">
              <AvatarPicker currentAvatar={icon} onAvatarChange={setIcon} size="small" />

              <div>
                <label className={labelClass}>
                  数字分身名称<span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => {
                      if (e.target.value.length <= 20) setName(e.target.value);
                    }}
                    placeholder="请输入"
                    className="w-full px-4 py-3 pr-16 rounded-lg text-foreground text-sm border-0 focus:outline-none focus:ring-2 focus:ring-primary bg-surface-raised placeholder-muted"
                    autoFocus
                  />
                  <div
                    className="absolute text-xs px-2 py-1 rounded pointer-events-none"
                    style={{ right: '8px', bottom: '12px', color: 'var(--lobster-text-muted)' }}
                  >
                    {name.length}/20
                  </div>
                </div>
              </div>

              <div>
                <label className={labelClass}>
                  希望帮你做什么<span className="text-red-500">*</span>
                </label>
                <p className={hintClass}>
                  描述岗位目标、主要职责和希望解决的问题，交付什么内容。
                  <br />
                  示例：每天获取各区域的销售经营数据，识别销售额、回款率和商机转化率异常，分析可能原因，通知对应负责人并持续跟进问题解决。
                </p>
                <textarea value={goal} onChange={(e) => setGoal(e.target.value)} rows={5} placeholder="请输入" className={textareaClass} />
              </div>

              <div>
                <label className={labelClass}>
                  任务安排<span className="text-red-500">*</span>
                </label>
                <p className={hintClass}>
                  描述任务具体的处理场景（多个任务可换行整体），处理步骤、和典型案例参考，任务边界（禁止事项、什么时候触发反问）
                  <br />
                  示例：
                  <br />
                  任务1: 收到销售额下降数据后，先检查数据完整性，再分析商品和产品结构，确认原因后生成通知。需要使用销售数据平台、通讯录、钉钉和待办系统。
                  <br />
                  任务工作要求: 先验数据再判断；结论必须有依据；信息不足时主动追问；发送消息必须人工确认；禁止修改销售目标
                </p>
                <textarea value={taskPlan} onChange={(e) => setTaskPlan(e.target.value)} rows={6} placeholder="请输入" className={textareaClass} />
                {distillDrafts.length > 0 && (
                  <p className="mt-2 text-xs" style={{ color: '#294AFB' }}>
                    已按任务切分出 {distillDrafts.length} 个任务，将自动构建 {distillDrafts.length} 个 Skill（详见「技能」tab）
                  </p>
                )}
              </div>

              <div>
                <label className={labelClass}>上传经验资料</label>
                <p className={hintClass}>
                  可以说明资料是什么、希望重点学习什么、适用于哪些场景，以及哪些内容仅供参考或不能直接使用。
                </p>
                <textarea
                  value={materialNote}
                  onChange={(e) => setMaterialNote(e.target.value)}
                  rows={3}
                  placeholder="请输入"
                  className={textareaClass}
                />

                <div
                  className="mt-3 rounded-xl border border-dashed flex flex-col items-center justify-center cursor-pointer transition-colors"
                  style={{
                    borderColor: isDragging ? 'var(--lobster-primary-hover)' : 'var(--lobster-border)',
                    backgroundColor: isDragging ? 'rgba(36,75,255,0.04)' : 'transparent',
                    padding: '28px 16px',
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    addMaterials(e.dataTransfer.files);
                  }}
                >
                  <ArrowUpTrayIcon className="h-5 w-5 text-secondary" />
                  <div className="mt-2 text-sm font-medium text-foreground">将你的经验文档拖拽到此处，或点击上传</div>
                  <div className="mt-1 text-xs text-secondary text-center leading-5">
                    支持上传最多 {UPLOAD_MAX_FILES} 个文件，格式包括：jpg、jpeg、png、pdf、ppt、docx、pptx、xlsx、txt、md，
                    <br />
                    单个文件最大支持 {UPLOAD_MAX_SIZE_MB}MB。
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept={UPLOAD_ACCEPT}
                    className="hidden"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      addMaterials(e.target.files);
                      e.target.value = '';
                    }}
                  />
                </div>

                {materials.length > 0 && (
                  <div className="mt-3 space-y-2">
                    <div className="flex items-center text-[13px] font-medium text-foreground">
                      解析结果
                      {demoBadge}
                    </div>
                    {materials.map((item) => (
                      <div key={item.id} className="rounded-lg border border-border px-3 py-2.5">
                        <div className="flex items-center justify-between">
                          <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">{item.name}</span>
                          <span className="ml-3 shrink-0 text-xs text-secondary">{formatSize(item.size)}</span>
                          <button
                            type="button"
                            onClick={() => setMaterials((prev) => prev.filter((m) => m.id !== item.id))}
                            className="ml-3 shrink-0 p-1 rounded hover:bg-surface-raised"
                            aria-label="移除"
                          >
                            <TrashIcon className="h-4 w-4 text-secondary" />
                          </button>
                        </div>

                        {item.status === 'parsing' ? (
                          <div className="mt-1.5 text-xs" style={{ color: '#294AFB' }}>
                            正在进行相关性解析…
                          </div>
                        ) : (
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                            <span style={{ color: item.relevance >= 70 ? '#12B76A' : '#FF9719' }}>
                              相关性 {item.relevance}%
                            </span>
                            <span className="text-secondary">抽取 {item.experiences.length} 条经验</span>
                            <span className="text-secondary">
                              注入「{SETTINGS_SUB_TABS.find((t) => t.key === item.target)?.label}」
                            </span>
                            {item.relevance < 70 && (
                              <span style={{ color: '#FF9719' }}>相关性偏低，建议排除</span>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setMaterials((prev) =>
                                  prev.map((m) => (m.id === item.id ? { ...m, excluded: !m.excluded } : m)),
                                )
                              }
                              className="ml-auto rounded px-1.5 py-0.5"
                              style={{
                                color: item.excluded ? '#294AFB' : '#6B6B6B',
                                backgroundColor: item.excluded ? 'rgba(41,74,251,0.08)' : 'transparent',
                              }}
                            >
                              {item.excluded ? '已排除，恢复' : '排除'}
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                    <div className="text-xs text-secondary">
                      已选 {materials.length}/{UPLOAD_MAX_FILES} 个文件
                      {pendingParseCount > 0 ? `，${pendingParseCount} 个解析中` : `，将注入 ${injectedCount} 条经验`}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ---------- 设定 ---------- */}
          {activeTab === 'settings' && (
            <div className="space-y-4">
              <div className="flex items-center rounded-lg w-fit bg-surface-raised" style={{ padding: '3px', gap: '4px', height: '38px' }}>
                {SETTINGS_SUB_TABS.map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setSettingsSubTab(tab.key)}
                    className={`flex items-center justify-center px-4 py-[5px] text-[14px] leading-[22px] rounded-md transition-colors ${
                      settingsSubTab === tab.key
                        ? 'bg-surface dark:bg-surface-raised text-foreground dark:text-white font-semibold'
                        : 'bg-transparent text-secondary font-normal'
                    }`}
                    style={{ height: '32px' }}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <p className="text-[13px] leading-[20px]" style={{ color: isDarkMode() ? '#8B8FA4' : '#6B6B6B' }}>
                {activeSubTab.hint}
                <span className="ml-2 text-xs text-muted">{activeSubTab.mdFile}</span>
              </p>

              {/* 岗位手册：内置提示词置顶只读，需求要求不允许突破该限定 */}
              {settingsSubTab === 'agent' && (
                <div className="rounded-lg border border-border bg-surface-raised px-3 py-2.5">
                  <div className="flex items-center text-[13px] font-medium text-foreground">
                    内置提示词（不可修改）
                    <span className="ml-2 text-xs font-normal text-secondary">
                      你的输入会拼接在内置提示词之后，不会覆盖或突破其限定
                    </span>
                  </div>
                  <pre className="mt-2 whitespace-pre-wrap text-xs leading-5 text-secondary">{BUILTIN_AGENT_PROMPT}</pre>
                </div>
              )}

              {experiencesForTab(settingsSubTab).length > 0 && (
                <div className="rounded-lg px-3 py-2.5" style={{ backgroundColor: 'rgba(18,183,106,0.08)' }}>
                  <div className="text-[13px] font-medium" style={{ color: '#12B76A' }}>
                    已从经验资料注入 {experiencesForTab(settingsSubTab).length} 条
                  </div>
                  <ul className="mt-1 space-y-0.5">
                    {experiencesForTab(settingsSubTab).map((exp, idx) => (
                      <li key={idx} className="text-xs text-secondary">
                        · {exp}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="relative">
                <textarea
                  value={mdContents[settingsSubTab]}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (value.length <= activeSubTab.limit) {
                      setMdContents((prev) => ({ ...prev, [settingsSubTab]: value }));
                    }
                  }}
                  placeholder={`请输入${activeSubTab.label}内容`}
                  className={`${textareaClass} pb-10`}
                  style={{ height: '360px' }}
                />
                {renderCounter(mdContents[settingsSubTab], activeSubTab.limit)}
              </div>
            </div>
          )}

          {/* ---------- 技能 ---------- */}
          {activeTab === 'skills' && (
            <div className="flex h-full min-h-0 flex-col">
              {/* 蒸馏自动构建的 skill 草案 */}
              <div className="mb-4 shrink-0 rounded-lg border border-border px-3 py-2.5">
                <div className="flex items-center text-[13px] font-medium text-foreground">
                  蒸馏自动构建
                  {demoBadge}
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('basic');
                      setSubmitError(null);
                    }}
                    className="ml-auto text-xs"
                    style={{ color: '#294AFB' }}
                  >
                    去编辑任务安排
                  </button>
                </div>
                {distillDrafts.length === 0 ? (
                  <p className="mt-1.5 text-xs text-secondary">
                    填写「任务安排」后，会按任务自动构建对应 Skill（不同任务创建成不同 Skill，供整个数字分身调用）
                  </p>
                ) : (
                  <div className="mt-2 space-y-1.5">
                    {distillDrafts.map((draft) => (
                      <div key={draft.id} className="flex items-start gap-2 text-xs">
                        <SparklesIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: '#294AFB' }} />
                        <span className="shrink-0 font-medium text-foreground">{draft.name}</span>
                        <span className="min-w-0 flex-1 truncate text-secondary">{draft.summary}</span>
                        <span className="shrink-0" style={{ color: '#12B76A' }}>
                          将与 AGENT.md 执行流程对齐
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 手动新建的 skill */}
              <div className="mb-4 shrink-0">
                <div className="flex items-center">
                  <span className="text-[13px] font-medium text-foreground">在数字分身下新建 Skill</span>
                  <button
                    type="button"
                    onClick={() => setShowNewSkillDialog(true)}
                    className="ml-auto flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs text-foreground hover:bg-surface-raised"
                  >
                    <PlusIcon className="h-3.5 w-3.5" />
                    新建 Skill
                  </button>
                </div>
                {manualSkills.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {manualSkills.map((skill) => (
                      <div key={skill.id} className="flex items-center gap-2 rounded-lg bg-surface-raised px-3 py-2 text-xs">
                        <span className="shrink-0 font-medium text-foreground">{skill.name}</span>
                        <span className="min-w-0 flex-1 truncate text-secondary">{skill.summary}</span>
                        <span
                          className="shrink-0 rounded px-1.5 py-0.5"
                          style={{
                            color: skill.linked ? '#12B76A' : '#FF9719',
                            backgroundColor: skill.linked ? 'rgba(18,183,106,0.1)' : 'rgba(255,151,25,0.1)',
                          }}
                        >
                          {skill.linked ? '已关联当前分身' : '未关联'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="mb-3 shrink-0 text-[13px] font-medium text-foreground">选择已安装的 Skill</div>
              <div className="min-h-0 flex-1">
                <AgentSkillSelector selectedSkillIds={skillIds} onChange={setSkillIds} />
              </div>
            </div>
          )}

          {/* ---------- 协作 ---------- */}
          {activeTab === 'collab' && (
            <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-border">
              <div className="text-center">
                <div className="text-sm font-medium text-foreground">协作配置</div>
                <div className="mt-1 text-xs text-secondary">需求文档里这一 tab 的内容待补充，先占位</div>
              </div>
            </div>
          )}

          {/* ---------- IM机器人 ---------- */}
          {activeTab === 'im' && (
            <div>
              <p className={hintClass}>选择此数字分身响应的 IM 渠道（demo 为纯 UI，不读真实 IM 配置）</p>
              <div className="space-y-2">
                {IM_PLATFORMS.map(({ key, label }) => {
                  const bound = boundPlatforms.has(key);
                  return (
                    <div
                      key={key}
                      className="flex cursor-pointer items-center justify-between rounded-lg border border-border bg-surface transition-all"
                      style={{ padding: '12px 16px', height: '64px' }}
                      onClick={() => handleTogglePlatform(key)}
                    >
                      <span className="text-sm font-medium text-foreground">{label}</span>
                      <div className={`relative h-5 w-9 rounded-full transition-colors ${bound ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'}`}>
                        <div
                          className={`absolute top-0.5 h-4 w-4 rounded-full bg-surface shadow transition-transform ${
                            bound ? 'translate-x-4' : 'translate-x-0.5'
                          }`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end px-6" style={{ gap: '10px', paddingTop: '16px', paddingBottom: '16px' }}>
          <button
            type="button"
            onClick={onClose}
            className="flex items-center justify-center px-5 py-2 text-sm font-medium rounded-lg transition-colors border"
            style={{
              backgroundColor: isDarkMode() ? 'transparent' : '#F5F6F7',
              color: isDarkMode() ? '#8B8FA4' : '#6B6B6B',
              borderColor: isDarkMode() ? '#3A3D4F' : '#EAEAEA',
            }}
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleStartDistill}
            className="flex items-center justify-center px-5 py-2 text-sm font-medium rounded-lg text-white transition-colors bg-primary hover:bg-primary-hover"
          >
            开始蒸馏数字分身
          </button>
        </div>

        {/* ---------- 新建 Skill 弹框 ---------- */}
        {showNewSkillDialog && (
          <div className="absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-black/40">
            <div className="w-[420px] rounded-xl bg-surface border border-border p-5 shadow-xl">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-foreground">新建 Skill</h4>
                <button type="button" onClick={() => setShowNewSkillDialog(false)} className="p-1 rounded hover:bg-surface-raised">
                  <XMarkIcon className="h-4 w-4 text-secondary" />
                </button>
              </div>
              <p className="mt-1 text-xs text-secondary">正式版本走「对话创建 skill」，这里先用表单替代。</p>
              <input
                type="text"
                value={newSkillName}
                onChange={(e) => setNewSkillName(e.target.value)}
                placeholder="Skill 名称"
                className="mt-3 w-full rounded-lg bg-surface-raised px-3 py-2 text-sm text-foreground border-0 focus:outline-none focus:ring-2 focus:ring-primary placeholder-muted"
              />
              <textarea
                value={newSkillSummary}
                onChange={(e) => setNewSkillSummary(e.target.value)}
                rows={3}
                placeholder="这个 Skill 做什么、什么时候用"
                className="mt-2 w-full resize-none rounded-lg bg-surface-raised px-3 py-2 text-sm text-foreground border-0 focus:outline-none focus:ring-2 focus:ring-primary placeholder-muted"
              />
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowNewSkillDialog(false)}
                  className="rounded-lg border px-4 py-1.5 text-sm"
                  style={{ borderColor: isDarkMode() ? '#3A3D4F' : '#EAEAEA', color: isDarkMode() ? '#8B8FA4' : '#6B6B6B' }}
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleCreateSkill}
                  disabled={!newSkillName.trim()}
                  className="rounded-lg bg-primary px-4 py-1.5 text-sm text-white disabled:opacity-50"
                >
                  创建
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ---------- 是否关联当前数字分身 ---------- */}
        {pendingLinkSkill && (
          <div className="absolute inset-0 z-20 flex items-center justify-center rounded-xl bg-black/40">
            <div className="w-[400px] rounded-xl bg-surface border border-border p-5 shadow-xl">
              <h4 className="text-sm font-semibold text-foreground">是否关联当前数字分身？</h4>
              <p className="mt-1 text-xs text-secondary">
                「{pendingLinkSkill.name}」创建完成。关联后，该技能会在技能列表中处于勾选状态，供当前数字分身调用。
              </p>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => handleConfirmLink(false)}
                  className="rounded-lg border px-4 py-1.5 text-sm"
                  style={{ borderColor: isDarkMode() ? '#3A3D4F' : '#EAEAEA', color: isDarkMode() ? '#8B8FA4' : '#6B6B6B' }}
                >
                  暂不关联
                </button>
                <button
                  type="button"
                  onClick={() => handleConfirmLink(true)}
                  className="rounded-lg bg-primary px-4 py-1.5 text-sm text-white"
                >
                  关联
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ---------- 蒸馏进度 ---------- */}
        {distillPhase !== 'idle' && (
          <div className="absolute inset-0 z-30 flex items-center justify-center rounded-xl bg-black/45">
            <div className="w-[440px] rounded-xl bg-surface border border-border p-6 shadow-xl">
              <h4 className="text-sm font-semibold text-foreground">
                {distillPhase === 'done' ? '蒸馏完成' : '正在蒸馏数字分身'}
              </h4>
              {distillPhase === 'running' ? (
                <div className="mt-3 space-y-2">
                  {DISTILL_STEPS.map((step, idx) => (
                    <div key={step} className="flex items-center gap-2 text-[13px]">
                      <span
                        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] text-white"
                        style={{ backgroundColor: idx <= distillStep ? '#294AFB' : '#D0D5DD' }}
                      >
                        {idx < distillStep ? '✓' : idx === distillStep ? '…' : ''}
                      </span>
                      <span className={idx <= distillStep ? 'text-foreground' : 'text-secondary'}>{step}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="mt-3 space-y-1.5 text-[13px] text-foreground">
                  <div>· 已生成 AGENT.md / IDENTITY.md / SOUL.md / USER.md</div>
                  <div>· 已注入 {injectedCount} 条经验（来自 {acceptedMaterials.length} 份资料）</div>
                  <div>· 已构建 {distillDrafts.length} 个 Skill，并关联 {skillIds.length} 个技能到本分身</div>
                  {materials.some((m) => m.excluded) && (
                    <div className="text-secondary">· {materials.filter((m) => m.excluded).length} 份资料被排除，未注入</div>
                  )}
                  <div className="pt-2 text-xs text-secondary">Demo：以上为本地模拟，未落盘、未调用模型。</div>
                </div>
              )}
              <div className="mt-5 flex justify-end gap-2">
                {distillPhase === 'done' && (
                  <button
                    type="button"
                    onClick={() => {
                      setDistillPhase('idle');
                      setDistillStep(0);
                    }}
                    className="rounded-lg border px-4 py-1.5 text-sm"
                    style={{ borderColor: isDarkMode() ? '#3A3D4F' : '#EAEAEA', color: isDarkMode() ? '#8B8FA4' : '#6B6B6B' }}
                  >
                    返回修改
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setDistillPhase('idle');
                    setDistillStep(0);
                    onClose();
                  }}
                  disabled={distillPhase === 'running'}
                  className="rounded-lg bg-primary px-4 py-1.5 text-sm text-white disabled:opacity-50"
                >
                  {distillPhase === 'done' ? '完成' : '关闭'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};

export default AgentDistillModalDemo;
