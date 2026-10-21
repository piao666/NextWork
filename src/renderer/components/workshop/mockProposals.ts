/**
 * 【Demo】进化工坊的模拟数据与类型（docs/1030需求文档.md 3.3.1 技能自进化）。
 *
 * 设计稿未出，提案数据全本地模拟，不调引擎、不落盘。
 * 真实接入时替换成引擎 /skills/workshop 的提案接口（见 openclawConfigSync.ts 里的 workshop 路径）。
 */

export type ProposalStatus = 'pending' | 'applied' | 'rejected' | 'isolated' | 'outdated';

export interface ProposalRevision {
  version: number;
  note: string;
  at: string;
}

export interface Proposal {
  id: string;
  title: string;
  summary: string;
  /** 提案正文，列表页右侧预览用 */
  content: string;
  status: ProposalStatus;
  /** 相对时间标签，如 31m / 8d */
  age: string;
  /** 起草者（需求：提案由扫描自动生成，起草者固定为 NextWork） */
  author: string;
  version: number;
  supportFileCount: number;
  editedAt: string;
  /** 来源会话，仅展示不可跳转 */
  sourceSession: string;
  /** 每次「发送修订」追加一条 */
  revisions: ProposalRevision[];
  /**
   * 需求 3.3.1「已过时」场景一：扫描出的提案还没审，用户已经自己把 skill 改掉了。
   * 这类提案点「使用它/应用」时要先做一致性检测，一致则提示并归档到「已过时」。
   */
  skillChangedByUser?: boolean;
  /** 已应用/已拒绝的处置理由 */
  decisionNote?: string;
}

export const PROPOSAL_STATUS_LABEL: Record<ProposalStatus, string> = {
  pending: '待处理',
  applied: '已应用',
  rejected: '已拒绝',
  isolated: '已隔离',
  outdated: '已过时',
};

export const INITIAL_PROPOSALS: Proposal[] = [
  {
    id: 'create-office-output-verification',
    title: 'create-office-output-verification',
    summary:
      'Verify generated DOCX/PPTX files, especially when soffice/LibreOffice is missing or before delivery: check XML parts, slide/table/media structure',
    content: `---
name: office-output-verification
description: 校验生成的 DOCX/PPTX 交付物结构是否完整
---

# 什么时候用
- 生成 DOCX / PPTX 之后、交付之前
- 环境里 soffice / LibreOffice 缺失、无法用转换做校验时

# 怎么做
1. 解压 docx/pptx，检查 \`word/document.xml\` / \`ppt/presentation.xml\` 是否存在且可解析
2. 校验 slide / table / media 三类节点的数量与引用关系
3. 抽查 media 目录，确认被引用的图片都存在
4. 输出一份校验结论，列出缺失项与风险等级`,
    status: 'pending',
    age: '31m',
    author: 'NextWork',
    version: 1,
    supportFileCount: 0,
    editedAt: '编辑于 32 分钟前',
    sourceSession: '帮我整理下我今天的会议纪要',
    revisions: [],
  },
  {
    id: 'frontend-design',
    title: 'frontend-design',
    summary: 'Web UI: websites, pages, dashboards, HTML/CSS/and component libraries',
    content: `---
name: frontend-design
description: Web UI 页面与组件库的实现约定
---

# 什么时候用
- 做网站、页面、Dashboard
- 手写 HTML/CSS 或改组件库时

# 怎么做
1. 先确认设计令牌（颜色、间距、圆角）来源，不要硬编码新色板
2. 组件优先复用现有实现，避免同语义双份组件
3. 交付前跑一遍响应式断点检查`,
    status: 'pending',
    age: '8d',
    author: 'NextWork',
    version: 1,
    supportFileCount: 0,
    editedAt: '编辑于 8 天前',
    sourceSession: '帮我把这个页面改成响应式',
    revisions: [],
    // 场景一：用户在扫描出提案之后、审核之前，自己已经把 frontend-design 这个 skill 改掉了
    skillChangedByUser: true,
  },
  {
    id: 'summarize-meeting-notes',
    title: 'summarize-meeting-notes',
    summary: '会议纪要结构化：议题、结论、待办与责任人，按参会人分组',
    content: `# 会议纪要结构化
1. 提取议题清单
2. 每个议题下归纳结论与未决项
3. 抽出待办，标明责任人与时间
4. 按参会人分组回写`,
    status: 'applied',
    age: '2d',
    author: 'NextWork',
    version: 2,
    supportFileCount: 1,
    editedAt: '编辑于 2 天前',
    sourceSession: '帮我整理下我今天的会议纪要',
    revisions: [{ version: 2, note: '补充按参会人分组', at: '2 天前' }],
    decisionNote: '已应用到 summarize-meeting-notes',
  },
  {
    id: 'dingtalk-calendar-booking',
    title: 'dingtalk-calendar-booking',
    summary: '预约会议前先查参会人空闲，再回写日程并发出邀请',
    content: `# 会议预约
1. 先拉参会人空闲时段
2. 冲突时给出 2-3 个备选
3. 确认后再写日程、发邀请`,
    status: 'applied',
    age: '3d',
    author: 'NextWork',
    version: 1,
    supportFileCount: 0,
    editedAt: '编辑于 3 天前',
    sourceSession: '帮我约个李亦旋钉钉会议',
    revisions: [],
    decisionNote: '已应用到 dingtalk-calendar-booking',
  },
  {
    id: 'sales-drop-root-cause',
    title: 'sales-drop-root-cause',
    summary: '销售额下滑时先验数据完整性，再拆商品结构与渠道结构定位原因',
    content: `# 销售额下滑归因
1. 校验数据完整性（缺数、口径变更）
2. 拆商品结构：哪些品类贡献了跌幅
3. 拆渠道结构：哪个渠道异常
4. 结论必须有数据依据，信息不足时先追问`,
    status: 'applied',
    age: '4d',
    author: 'NextWork',
    version: 1,
    supportFileCount: 2,
    editedAt: '编辑于 4 天前',
    sourceSession: '看看这周销售额为什么降了',
    revisions: [],
    decisionNote: '已应用到 sales-drop-root-cause',
  },
  {
    id: 'weekly-report-rollup',
    title: 'weekly-report-rollup',
    summary: '周报汇总：按项目聚合进展、阻塞与下周计划',
    content: `# 周报汇总
1. 按项目聚合本周进展
2. 标出阻塞项与依赖方
3. 生成下周计划草案`,
    status: 'applied',
    age: '6d',
    author: 'NextWork',
    version: 1,
    supportFileCount: 0,
    editedAt: '编辑于 6 天前',
    sourceSession: '帮我把这周的周报整理一下',
    revisions: [],
    decisionNote: '已应用到 weekly-report-rollup',
  },
  {
    id: 'image-alt-text-batch',
    title: 'image-alt-text-batch',
    summary: '批量给图片生成 alt 文本并回填到文档',
    content: '# 批量 alt 文本\n1. 扫描文档内图片\n2. 生成描述\n3. 回填',
    status: 'rejected',
    age: '5d',
    author: 'NextWork',
    version: 1,
    supportFileCount: 0,
    editedAt: '编辑于 5 天前',
    sourceSession: '把这份文档里的图片都补上说明',
    revisions: [],
    decisionNote: '拒绝：批量改动范围过大，先手工确认',
  },
  {
    id: 'legacy-ppt-template-swap',
    title: 'legacy-ppt-template-swap',
    summary: '按旧版模板替换 PPT 母版并保留动画',
    content: '# PPT 母版替换\n1. 读取旧模板\n2. 替换母版\n3. 保留动画',
    status: 'rejected',
    age: '7d',
    author: 'NextWork',
    version: 1,
    supportFileCount: 0,
    editedAt: '编辑于 7 天前',
    sourceSession: '帮我按老模板改一版 PPT',
    revisions: [],
    decisionNote: '拒绝：旧模板已停用',
  },
  {
    id: 'auto-reply-unauthorized',
    title: 'auto-reply-unauthorized',
    summary: '对未授权的外部消息自动回复',
    content: '# 自动回复\n1. 识别外部消息\n2. 自动回复',
    status: 'rejected',
    age: '9d',
    author: 'NextWork',
    version: 1,
    supportFileCount: 0,
    editedAt: '编辑于 9 天前',
    sourceSession: '有人给我发消息你直接回一下',
    revisions: [],
    decisionNote: '拒绝：对外发送必须人工确认，与内置约束冲突',
  },
  {
    id: 'crawl-third-party-dashboard',
    title: 'crawl-third-party-dashboard',
    summary: '抓取第三方看板数据并落库',
    content: '# 第三方看板抓取\n1. 登录\n2. 抓取\n3. 落库',
    status: 'rejected',
    age: '12d',
    author: 'NextWork',
    version: 1,
    supportFileCount: 0,
    editedAt: '编辑于 12 天前',
    sourceSession: '把竞品看板数据抓下来',
    revisions: [],
    decisionNote: '拒绝：未获授权的数据抓取',
  },
];

/** 顶部扫描卡片的统计口径（需求：已审阅会话 = 历史扫描过的所有对话；已找到创意 = 历史所有提案数） */
export const SCANNED_SESSION_COUNT = 21;

export const EVOLUTION_CYCLE_OPTIONS = [
  { key: '1d', label: '1天' },
  { key: '3d', label: '3天' },
  { key: '7d', label: '7天' },
] as const;

export type EvolutionCycleKey = typeof EVOLUTION_CYCLE_OPTIONS[number]['key'];