import type { LocalizedText } from '../../types/skill';

/**
 * Localized display names for the skills bundled with the app
 * (the ones listed in SKILLs/skills.config.json).
 *
 * The skill store currently ships English-only ids as names, so these give
 * Chinese users a readable title today. Once the server sends `displayName`
 * for a skill, that value wins over this map — see
 * `skillService.getLocalizedSkillName()`.
 *
 * When adding a bundled skill, add its display name here too; a missing entry
 * only means the prettified English name is shown.
 */
export const BUNDLED_SKILL_DISPLAY_NAMES: Record<string, LocalizedText> = {
  'article-writer': { zh: '长文写作', en: 'Article Writer' },
  'canvas-design': { zh: '画布设计', en: 'Canvas Design' },
  // 2026-10-10 补登记：6bc452c24 把 chinese-calendar 加进 SKILLs/skills.config.json
  // 时漏了这一行，bundledSkillNames.test.ts 的「covers every skill bundled in
  // skills.config.json」当时是红的（缺显示名只会退化成英文 id，不影响功能）。
  'chinese-calendar': { zh: '中文日历', en: 'Chinese Calendar' },
  'content-planner': { zh: '内容规划', en: 'Content Planner' },
  'create-plan': { zh: '计划生成', en: 'Create Plan' },
  'daily-trending': { zh: '每日热点', en: 'Daily Trending' },
  'develop-web-game': { zh: '网页游戏开发', en: 'Web Game Development' },
  'dingtalk-orchestrator': { zh: '钉钉编排', en: 'DingTalk Orchestrator' },
  'docx': { zh: 'Word 文档处理', en: 'Word Documents' },
  'films-search': { zh: '影视资源搜索', en: 'Films Search' },
  'frontend-design': { zh: '前端页面设计', en: 'Frontend Design' },
  'imap-smtp-email': { zh: '邮件收发', en: 'Email (IMAP/SMTP)' },
  'local-tools': { zh: '本地工具', en: 'Local Tools' },
  'music-search': { zh: '音乐搜索', en: 'Music Search' },
  'nextclaw': { zh: '企业人员与账单', en: 'Enterprise Users & Billing' },
  // 2026-11-26 P4 新增 office-routing 门面；visualization-guide 为既有漏登记，一并补上。
  'office-routing': { zh: 'Office 编排', en: 'Office Routing' },
  // office-base 是 docx/pptx/xlsx/pdf 共用的 OOXML 校验底座，不是面向用户的技能。
  // 必须在 skills.config.json 登记，才会被物化进 userData/SKILLs，上层技能引用
  // $SKILLS_ROOT/office-base/* 才不落空（enabled 取 true 的原因见 skills.config.json
  // 与 skillManager.ts 的 !enabled && !targetExists 跳过规则）。
  'office-base': { zh: 'Office 底座', en: 'Office Base' },
  'pdf': { zh: 'PDF 处理', en: 'PDF Toolkit' },
  'playwright': { zh: 'Playwright 自动化', en: 'Playwright' },
  'pptx': { zh: 'PPT 制作', en: 'PowerPoint Slides' },
  'qwen-image': { zh: '通义图像生成', en: 'Qwen Image' },
  'remotion-best-practices': { zh: '程序化视频', en: 'Programmatic Video' },
  'seedance': { zh: 'Seedance 视频生成', en: 'Seedance' },
  'seedream': { zh: 'Seedream 图像生成', en: 'Seedream' },
  'skill-creator': { zh: '技能创建', en: 'Skill Creator' },
  'skill-vetter': { zh: '技能安全审查', en: 'Skill Vetter' },
  'skin-creator': { zh: '皮肤创建', en: 'Skin Creator' },
  'stock-analyzer': { zh: '股票分析', en: 'Stock Analyzer' },
  'stock-announcements': { zh: '上市公司公告', en: 'Stock Announcements' },
  'stock-explorer': { zh: '行情浏览', en: 'Stock Explorer' },
  'technology-search': { zh: '科技行业搜索', en: 'Technology Search' },
  'tianwen-kb': { zh: '知识库检索', en: 'Knowledge Base Search' },
  'visualization-guide': { zh: '可视化指南', en: 'Visualization Guide' },
  'weather': { zh: '天气查询', en: 'Weather' },
  'web-search': { zh: '联网搜索', en: 'Web Search' },
  'xlsx': { zh: '表格处理', en: 'Excel Spreadsheets' },
  'youdaonote': { zh: '有道云笔记', en: 'Youdao Note' },
};
