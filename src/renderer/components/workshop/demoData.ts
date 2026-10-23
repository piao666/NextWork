/**
 * 【设计走查用假数据】—— 界面还原阶段用来把进化工坊铺满，**不接引擎**。
 *
 * ⚠️ **2026-10-23 已停用**（用户：「不要假数据了，整体需求逻辑打通」）：
 * `WorkshopView` 里的 `DEMO_MODE` 常量与七处短路全部删除，本文件**已经没有任何 import**
 * ⇒ 不进包、界面上看不到它。文件先留着（git 里本来也有），要删随时删。
 * **别再往这里加数据，也别再让界面回落到它**。
 *
 * 为什么当初要有这个文件：引擎侧 skills.proposals.* 已经接好了，但真实环境里引擎还没扫出提案，
 * 界面上什么都看不到，没法跟设计稿比对。所以先用这一组假数据把「待处理 / 看板」两个 tab、
 * 缩略卡条、五种状态都撑起来。
 *
 * 别把它变成常态化兜底：一旦引擎真返回空列表，界面应该老老实实显示空态，
 * 而不是拿假提案骗用户（那会让「采纳」变成假动作）。
 *
 * 数字口径对着设计稿来：已审阅 145 个会话 / 已进化 36 个 SKILLS / 6 个 SKILLS 等待中。
 * 「已进化」是前端按 skillKey 去重数 applied 提案，所以 applied 这里必须铺满 36 个不同技能。
 *
 * ⚠️ **中文/英文的分工（2026-10-23 用户：「标题都改成英文」）**：
 * 设计稿的标题是**两行** —— 上面英文 `Office-output-verification`、下面中文 `办公文档输出验证`。
 * 所以这里：**`title` 一律写英文 slug**（大卡标题、缩略卡标题、看板左栏列表项都取它），
 * **`skillName` 保持中文**（就是下面那行中文名）。
 * · 英文是**连字符连接的短 slug，不是人话**（`Office-output-verification` 而不是
 *   `Office output verification`）—— 设计稿就是这种形态，首字母大写、词间 `-`；
 * · `title` 与 `skillName` **不再是同一个值**了，改任意一条别连带改另一条；
 * · **`skillKey` / `skillDir` 仍由 `skillName`（中文）生成**（见 `skillKeyOf`）。
 *   真实引擎那边 key 应该是英文目录名，但改它要连带动 applied 的 36 个去重口径，
 *   这次没动 —— 演示数据的 key 长什么样不影响界面。
 * · 详情正文（`content` 里 `# 办公文档输出验证` 那些 markdown）**没改**，还是中文：
 *   那是正文块里的内容，不在用户点名的两处标题上。
 * · 英文名全是**按中文意译的**，不是从引擎拿的 —— 真实环境里 `title` 由引擎生成
 *   （`Create X` / `Update X` 那种机器串，展示层会剥前缀，见 `displayProposalTitle`）。
 */
import type {
  SkillHistoryScanResult,
  SkillProposalInspectResult,
  SkillProposalKind,
  SkillProposalManifestEntry,
  SkillProposalRecord,
  SkillProposalStatus,
} from '../../../shared/skills/workshop';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// 模块加载时定一次「现在」，这样界面上的「已等待 2小时35分钟」是稳定值，不会自己跳。
const NOW = Date.now();
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
/** 钉在「今天 10:30」，跟设计稿的「上次扫描：今天 10:30」对齐。 */
const todayAt = (hour: number, minute: number): string => {
  const d = new Date(NOW);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
};

interface DemoSeed {
  id: string;
  kind: SkillProposalKind;
  status: SkillProposalStatus;
  title: string;
  description: string;
  skillName: string;
  /** 距现在多久之前创建——「已等待 X」就是按它算的 */
  waitedMs: number;
  proposedVersion: string;
  goal?: string;
  evidence?: string;
  content?: string;
  statusReason?: string;
  critical?: number;
  warn?: number;
  info?: number;
}

const PENDING_SEEDS: DemoSeed[] = [
  {
    id: 'demo-1',
    kind: 'update',
    status: 'pending',
    title: 'Office-output-verification',
    skillName: '办公文档输出验证',
    description:
      '验证生成的 Word、PPT 文件，尤其适用于未安装 Office 或 LibreOffice 的环境，以及交付前的检查；核对 XML 文件、幻灯片、表格和媒体结构。',
    goal: '把交付前的文档自检固化下来，减少因字体、分页导致的返工。',
    evidence:
      '最近 3 次交付里有 2 次因为分页与字体缺字返工；建议把检查项写成可执行清单，而不是每次凭记忆核。',
    content: [
      '# 办公文档输出验证',
      '',
      '## 何时使用',
      '生成 Word / PPT 交付物之后，发送给用户之前。',
      '',
      '## 检查项',
      '1. 解压 docx/pptx，确认 `word/document.xml`、`ppt/slides/slide*.xml` 结构完整',
      '2. 核对幻灯片页数与目录页声明一致',
      '3. 检查表格列宽、合并单元格是否越界',
      '4. 确认媒体文件引用路径存在，无丢失图片',
      '5. 字体回退：确认未安装 Office 的环境下仍能正常显示',
      '',
      '## 输出',
      '一条一条列出结论；有问题的给出文件位置与行号。',
    ].join('\n'),
    waitedMs: 2 * HOUR + 35 * MINUTE,
    proposedVersion: 'v2',
    critical: 0,
    warn: 1,
    info: 3,
  },
  {
    id: 'demo-2',
    kind: 'create',
    status: 'pending',
    title: 'Prototype-interaction-review',
    skillName: '产品原型交互审查',
    description: '梳理页面操作流程，发现入口不清、反馈缺失和状态不明确的地方。',
    goal: '把原型走查变成固定动作，不依赖当时的状态和记性。',
    evidence: '历史评审里反复出现「点了没反应」「不知道在加载还是卡住」这类问题，可以固化成检查项。',
    content: [
      '# 产品原型交互审查',
      '',
      '## 检查顺序',
      '1. 主路径：从入口到完成的每一步是否都有明确反馈',
      '2. 空态：无数据、首次使用时界面说了什么',
      '3. 异常态：失败、超时、无权限时用户能否自己恢复',
      '4. 中断后恢复：关掉再打开，能不能接着做',
      '',
      '## 输出',
      '按「问题 / 影响 / 建议」三列出表，不要只写结论。',
    ].join('\n'),
    waitedMs: 5 * HOUR,
    proposedVersion: 'v1',
    critical: 0,
    warn: 0,
    info: 2,
  },
  {
    id: 'demo-3',
    kind: 'create',
    status: 'pending',
    title: 'Design-spec-distillation',
    skillName: '设计规范自动沉淀',
    description: '从历史设计讨论中提取反复确认的尺寸、样式和交互约定，形成可复用条目。',
    goal: '让每次讨论出来的约定不再散落在聊天记录里。',
    evidence: '同一类间距、圆角问题在多轮讨论里被反复确认过，说明缺一个沉淀动作。',
    content: [
      '# 设计规范自动沉淀',
      '',
      '## 输入',
      '一段设计讨论记录或评审意见。',
      '',
      '## 处理',
      '1. 找出被确认过的尺寸、颜色、间距、圆角、动效时长',
      '2. 合并同类项，冲突的标出来而不是自己选一个',
      '3. 每条给出「结论 + 出处」',
      '',
      '## 输出',
      '可直接抄进规范的条目列表。',
    ].join('\n'),
    waitedMs: 26 * HOUR,
    proposedVersion: 'v1',
    critical: 0,
    warn: 0,
    info: 1,
  },
  {
    id: 'demo-4',
    kind: 'update',
    status: 'pending',
    title: 'Responsive-layout-adaptation',
    skillName: '响应式布局适配优化',
    description: '分析不同窗口宽度下的布局表现，优化卡片排列、内边距与断点切换。',
    goal: '窄窗口下不出现挤压、截断和横向滚动条。',
    evidence: '多次收到「窗口拉小以后卡片挤在一起」的反馈，断点策略需要统一。',
    content: [
      '# 响应式布局适配优化',
      '',
      '## 步骤',
      '1. 找到内容的固定宽度上限，确认放大窗口时是否跟着变宽',
      '2. 确认断点位置（不要用「大概」），核对切换前后的布局',
      '3. 检查横向滚动容器在窄屏下的可操作性',
    ].join('\n'),
    waitedMs: 2 * DAY + 3 * HOUR,
    proposedVersion: 'v3',
    critical: 0,
    warn: 2,
    info: 0,
  },
  {
    id: 'demo-5',
    kind: 'create',
    status: 'pending',
    title: 'Design-review-consolidation',
    skillName: '设计评审意见汇总',
    description: '合并多轮评审中的意见，标出冲突与遗漏，输出可执行的修改清单。',
    goal: '避免同一份稿子被不同的人来回改。',
    content: [
      '# 设计评审意见汇总',
      '',
      '## 要点',
      '1. 按「必须改 / 建议改 / 待确认」分组',
      '2. 同一处的多条意见合并，冲突的单列',
      '3. 每条注明来自哪一轮评审',
    ].join('\n'),
    waitedMs: 4 * DAY,
    proposedVersion: 'v1',
    critical: 0,
    warn: 0,
    info: 0,
  },
  {
    id: 'demo-6',
    kind: 'update',
    status: 'pending',
    title: 'Pre-delivery-checklist',
    skillName: '交付前自检清单',
    description: '在交付前核对命名、导出格式与版本号，避免重复沟通。',
    goal: '让交付物一次到位。',
    content: ['# 交付前自检清单', '', '1. 文件命名是否带版本与日期', '2. 导出格式是否与约定一致', '3. 是否附了说明与变更点'].join('\n'),
    waitedMs: 6 * DAY + 5 * HOUR,
    proposedVersion: 'v2',
    critical: 0,
    warn: 0,
    info: 1,
  },
];

/**
 * 已进化技能：`[中文名, 英文标题]`。36 个不同 skillKey，对上设计稿的「已进化 36 个 SKILLS」。
 *
 * 2026-10-23 用户要求「**标题都改成英文**」（见 `PENDING_SEEDS` 上方那段注），
 * 所以这里用元组把中英绑在一起，而不是两个并列数组 —— 并列数组一旦哪边漏一项，
 * 后面全部**错位**，而错位在界面上只表现为「名字对不上」、很难一眼看出。
 */
const EVOLVED_SKILLS: ReadonlyArray<readonly [name: string, titleEn: string]> = [
  ['会议纪要结构化', 'Meeting-notes-structuring'],
  ['需求文档拆解', 'Requirement-decomposition'],
  ['竞品分析框架', 'Competitor-analysis-framework'],
  ['数据看板搭建', 'Data-dashboard-setup'],
  ['周报自动生成', 'Weekly-report-generation'],
  ['客户反馈归类', 'Customer-feedback-triage'],
  ['测试用例补全', 'Test-case-completion'],
  ['接口文档同步', 'API-doc-sync'],
  ['版本发布清单', 'Release-checklist'],
  ['灰度回滚预案', 'Canary-rollback-plan'],
  ['日志排查手册', 'Log-troubleshooting-guide'],
  ['性能瓶颈定位', 'Performance-bottleneck-locating'],
  ['图片批量压缩', 'Batch-image-compression'],
  ['PPT 版式规范', 'PPT-layout-spec'],
  ['表格公式校验', 'Spreadsheet-formula-check'],
  ['邮件模板管理', 'Email-template-management'],
  ['合同条款比对', 'Contract-clause-comparison'],
  ['发票信息核对', 'Invoice-info-verification'],
  ['行程安排优化', 'Itinerary-optimization'],
  ['报销单据整理', 'Expense-receipt-organizing'],
  ['知识库条目归档', 'Knowledge-base-archiving'],
  ['FAQ 自动应答', 'FAQ-auto-reply'],
  ['培训材料编排', 'Training-material-authoring'],
  ['招聘 JD 生成', 'Job-description-generation'],
  ['简历初筛规则', 'Resume-screening-rules'],
  ['面试题库维护', 'Interview-question-bank'],
  ['员工入职引导', 'Employee-onboarding-guide'],
  ['绩效考核表生成', 'Performance-review-form'],
  ['项目排期估算', 'Project-schedule-estimation'],
  ['任务优先级排序', 'Task-priority-ranking'],
  ['会议邀请模板', 'Meeting-invite-template'],
  ['数据口径对齐', 'Metric-definition-alignment'],
  ['埋点方案设计', 'Tracking-plan-design'],
  ['A/B 实验复盘', 'AB-test-retrospective'],
  ['用户访谈提纲', 'User-interview-outline'],
  ['视觉走查清单', 'Visual-walkthrough-checklist'],
];

/** 另外铺两种终态，让「看板」tab 的各个筛选都不至于空着。 */
const OTHER_SEEDS: DemoSeed[] = [
  {
    id: 'demo-r1',
    kind: 'update',
    status: 'rejected',
    title: 'Calendar-conflict-alert',
    skillName: '日程冲突自动提醒',
    description: '在创建日程时检查与既有安排的重叠，并给出调整建议。',
    waitedMs: 8 * DAY,
    proposedVersion: 'v1',
    statusReason: '用户选择了「不适合我」',
  },
  {
    id: 'demo-r2',
    kind: 'create',
    status: 'rejected',
    title: 'Transcript-auto-segmentation',
    skillName: '语音转写后自动分段',
    description: '把长段转写文本按话题切分，并补上小标题。',
    waitedMs: 11 * DAY,
    proposedVersion: 'v1',
    statusReason: '用户选择了「已拒绝」',
  },
  {
    id: 'demo-q1',
    kind: 'create',
    status: 'quarantined',
    title: 'External-endpoint-probe',
    skillName: '外部接口批量探测',
    description: '批量请求外部地址并汇总可用性结果。',
    waitedMs: 9 * DAY,
    proposedVersion: 'v1',
    statusReason: '应用前安全扫描未通过：包含未声明的网络请求',
    critical: 2,
    warn: 1,
    info: 0,
  },
  {
    id: 'demo-s1',
    kind: 'update',
    status: 'stale',
    title: 'Local-file-batch-rename',
    skillName: '本地文件批量重命名',
    description: '按规则批量调整文件名并生成映射表。',
    waitedMs: 13 * DAY,
    proposedVersion: 'v2',
    statusReason: '目标技能在提案生成后被改动过',
  },
];

const appliedSeeds = (): DemoSeed[] =>
  EVOLVED_SKILLS.map(([name, titleEn], index) => ({
    id: `demo-a${index + 1}`,
    kind: 'update' as const,
    status: 'applied' as const,
    // 标题走英文、skillName 留中文：界面上「英文标题 + 中文名」是两行（见 ProposalBoard）。
    title: titleEn,
    skillName: name,
    description: `从历史会话中归纳出「${name}」的执行步骤与检查项。`,
    // 分散在过去两三周，让列表页的「今天 / 更早」两段都有内容。
    waitedMs: 2 * DAY + index * 9 * HOUR,
    proposedVersion: 'v1',
  }));

const ALL_SEEDS: DemoSeed[] = [...PENDING_SEEDS, ...appliedSeeds(), ...OTHER_SEEDS];

const skillKeyOf = (seed: DemoSeed): string => `lobsterai/${seed.skillName}`;

const toManifest = (seed: DemoSeed): SkillProposalManifestEntry => {
  const createdAt = ago(seed.waitedMs);
  return {
    id: seed.id,
    kind: seed.kind,
    status: seed.status,
    title: seed.title,
    description: seed.description,
    skillName: seed.skillName,
    skillKey: skillKeyOf(seed),
    createdAt,
    // 待处理的提案「刚被改过」比「刚创建」更常见，但这里不编第二套时间，
    // 直接用创建时间——展示层只拿它算「多久之前」。
    updatedAt: createdAt,
    scanState: seed.status === 'quarantined' ? 'quarantined' : 'clean',
  };
};

const toRecord = (seed: DemoSeed): SkillProposalRecord => {
  const createdAt = ago(seed.waitedMs);
  const terminalAt =
    seed.status === 'applied'
      ? ago(Math.max(0, seed.waitedMs - HOUR))
      : seed.status === 'rejected'
        ? ago(Math.max(0, seed.waitedMs - 2 * HOUR))
        : seed.status === 'quarantined'
          ? ago(Math.max(0, seed.waitedMs - 3 * HOUR))
          : seed.status === 'stale'
            ? ago(Math.max(0, seed.waitedMs - 4 * HOUR))
            : undefined;
  return {
    id: seed.id,
    kind: seed.kind,
    status: seed.status,
    title: seed.title,
    description: seed.description,
    createdAt,
    updatedAt: terminalAt ?? createdAt,
    origin: { agentId: 'default', sessionKey: 'agent:default:lobsterai:demo-session' },
    proposedVersion: seed.proposedVersion,
    draftFile: 'PROPOSAL.md',
    draftHash: `demo-draft-${seed.id}`,
    supportFiles: [],
    target: {
      skillName: seed.skillName,
      skillKey: skillKeyOf(seed),
      skillDir: `/demo/skills/${seed.skillName}`,
      skillFile: `/demo/skills/${seed.skillName}/SKILL.md`,
      source: 'workspace',
    },
    scan: {
      state: seed.status === 'quarantined' ? 'quarantined' : 'clean',
      scannedAt: createdAt,
      critical: seed.critical ?? 0,
      warn: seed.warn ?? 0,
      info: seed.info ?? 0,
      findings: [],
    },
    goal: seed.goal,
    evidence: seed.evidence,
    appliedAt: seed.status === 'applied' ? terminalAt : undefined,
    rejectedAt: seed.status === 'rejected' ? terminalAt : undefined,
    quarantinedAt: seed.status === 'quarantined' ? terminalAt : undefined,
    staleAt: seed.status === 'stale' ? terminalAt : undefined,
    statusReason: seed.statusReason,
  };
};

export const DEMO_PROPOSALS: SkillProposalManifestEntry[] = ALL_SEEDS.map(toManifest);

/**
 * 详情按 id 索引。**必须给 revisionHash**：真实逻辑里写动作要带乐观锁哈希，
 * 拿不到就禁用按钮——假数据漏了它，界面上「采纳 / 不采纳」会全是灰的。
 */
export const DEMO_DETAILS: Record<string, SkillProposalInspectResult> = Object.fromEntries(
  ALL_SEEDS.map((seed) => {
    const record = toRecord(seed);
    return [
      seed.id,
      {
        record,
        revisionHash: `demo-rev-${seed.id}-${seed.proposedVersion}`,
        content: seed.content ?? `# ${seed.skillName}\n\n${seed.description}\n`,
        supportFiles: [],
      },
    ];
  }),
);

export const DEMO_HISTORY: SkillHistoryScanResult = {
  schema: 'demo',
  hasScanned: true,
  reviewedSessions: 145,
  ideasFound: 68,
  hasMore: true,
  lastScanReviewed: 12,
  lastScanIdeas: 3,
  lastScanAt: todayAt(10, 30),
  oldestReviewedAt: ago(40 * DAY),
  newestReviewedAt: ago(2 * HOUR),
};

export const DEMO_SETTINGS = { autonomousEnabled: true };