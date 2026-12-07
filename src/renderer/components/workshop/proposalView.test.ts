import { afterEach, describe, expect, test, vi } from 'vitest';

import type {
  SkillProposalManifestEntry,
  SkillProposalOptimizedDimensions,
} from '../../../shared/skills/workshop';
import { resolveInstalledSkillNameParts, skillService } from '../../services/skill';
import type { Skill } from '../../types/skill';
import {
  activeSkillVersionLabel,
  canShowRollbackAction,
  capitalizeFirstLetter,
  dedupeProposals,
  displayProposalChangeNote,
  displayProposalDescription,
  displayProposalDetailContent,
  displayProposalHeading,
  displayProposalSkillName,
  displayProposalTitle,
  formatProposalDateTime,
  formatProposalDetailContent,
  listStatusTextClass,
  optimizedDimensionCount,
  shouldShowScanBar,
} from './proposalView';

// skill.ts 的翻译兜底链只消费 authService.getAccessToken（须登录）；
// 本文件的展示函数不会触发异步翻译请求，mock 只是为了 import 期不炸。
vi.mock('../../services/auth', () => ({
  authService: {
    getAccessToken: vi.fn(() => 'test-token'),
  },
}));

const entry = (overrides: Partial<SkillProposalManifestEntry>): SkillProposalManifestEntry => ({
  id: 'p1',
  kind: 'update',
  status: 'pending',
  title: 'PPT演示',
  description: 'PowerPoint presentations.',
  skillName: 'pptx',
  skillKey: 'pptx',
  createdAt: '2026-09-26T05:56:36.862Z',
  updatedAt: '2026-09-26T05:56:36.862Z',
  scanState: 'clean',
  ...overrides,
});

test('processed proposal labels use neutral text while pending remains orange', () => {
  expect(listStatusTextClass('pending')).toBe('text-[#ED871A]');
  for (const status of ['applied', 'rejected', 'quarantined', 'stale'] as const) {
    expect(listStatusTextClass(status)).toBe('font-normal text-[#585858]');
  }
});

describe('dedupeProposals', () => {
  test('同技能同状态只留 updatedAt 最新一条', () => {
    const list = [
      entry({ id: 'old', updatedAt: '2026-09-26T05:56:36.862Z' }),
      entry({ id: 'new', updatedAt: '2026-10-02T05:33:19.341Z' }),
      entry({ id: 'mid', updatedAt: '2026-09-28T12:15:28.828Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id)).toEqual(['new']);
  });

  test('不同技能不去重', () => {
    const list = [
      entry({ id: 'pptx', skillKey: 'pptx', updatedAt: '2026-10-02T00:00:00.000Z' }),
      entry({ id: 'docx', skillKey: 'docx', updatedAt: '2026-09-01T00:00:00.000Z' }),
    ];
    expect(dedupeProposals(list)).toHaveLength(2);
  });

  test('保持输入的相对顺序（隐藏旧条目不重排剩余项）', () => {
    const list = [
      entry({ id: 'b', skillKey: 'docx', updatedAt: '2026-10-02T00:00:00.000Z' }),
      entry({ id: 'a-old', skillKey: 'pptx', updatedAt: '2026-09-26T00:00:00.000Z' }),
      entry({ id: 'a-new', skillKey: 'pptx', updatedAt: '2026-10-01T00:00:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id)).toEqual(['b', 'a-new']);
  });

  test('技能有已决终态（applied/rejected）时，旧 pending 全部隐藏', () => {
    // 真机场景：拒掉 dingtalk v2（10-25）后 9 月的 v1 旧 pending 又顶回待处理。
    const list = [
      entry({ id: 'pending-new', skillKey: 'dingtalk', updatedAt: '2026-09-27T00:44:00.000Z' }),
      entry({ id: 'pending-old', skillKey: 'dingtalk', updatedAt: '2026-09-26T14:55:00.000Z' }),
      entry({ id: 'rejected-latest', status: 'rejected', skillKey: 'dingtalk', updatedAt: '2026-10-25T06:42:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id)).toEqual(['rejected-latest']);
  });

  test('【2026-10-31】applied 之后更新的 pending 要放行（持续进化不断流）', () => {
    // 真机现场：idiom-generator 早上 applied（05:33）、傍晚新 update pending（09:30），
    // 旧规则把后者静音，待处理页只剩 pptx 一张卡。
    const list = [
      entry({ id: 'applied-old', status: 'applied', skillKey: 'idiom', updatedAt: '2026-10-31T05:33:34.000Z' }),
      entry({ id: 'pending-new', status: 'pending', skillKey: 'idiom', updatedAt: '2026-10-31T09:30:39.000Z' }),
      // 比 applied 更旧的 pending 仍是过时旧稿，照旧吞掉。
      entry({ id: 'pending-stale', status: 'pending', skillKey: 'idiom', updatedAt: '2026-10-31T04:00:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id)).toEqual(['applied-old', 'pending-new']);
  });

  test('【2026-10-31】rejected 仍是永久静音，applied 例外只对 applied 生效', () => {
    const list = [
      entry({ id: 'rejected-old', status: 'rejected', skillKey: 'dingtalk', updatedAt: '2026-10-25T06:42:00.000Z' }),
      entry({ id: 'pending-after-reject', status: 'pending', skillKey: 'dingtalk', updatedAt: '2026-10-31T09:30:39.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id)).toEqual(['rejected-old']);
  });

  test('同技能多条终态只留最新终态', () => {
    const list = [
      entry({ id: 'applied-old', status: 'applied', updatedAt: '2026-09-20T00:00:00.000Z' }),
      entry({ id: 'applied-new', status: 'applied', updatedAt: '2026-10-12T00:00:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id)).toEqual(['applied-new']);
  });

  test('stale/quarantined 不参与终态压制——不遮住更新的 pending', () => {
    // 一次 stale 作废不该永久堵死该技能的待处理。
    const list = [
      entry({ id: 'stale-old', status: 'stale', skillKey: 'pdf', updatedAt: '2026-08-01T00:00:00.000Z' }),
      entry({ id: 'pending-new', status: 'pending', skillKey: 'pdf', updatedAt: '2026-10-01T00:00:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id).sort()).toEqual(['pending-new', 'stale-old']);
  });

  test('stale 与 pending 同技能共存时各留各的最新一条', () => {
    const list = [
      entry({ id: 'stale-a', status: 'stale', updatedAt: '2026-09-01T00:00:00.000Z' }),
      entry({ id: 'stale-b', status: 'stale', updatedAt: '2026-09-05T00:00:00.000Z' }),
      entry({ id: 'pending-a', updatedAt: '2026-10-01T00:00:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id).sort()).toEqual(['pending-a', 'stale-b']);
  });

  test('skillKey 缺失时按 skillName 兜底分组', () => {
    const list = [
      entry({ id: 'k1', skillKey: '', updatedAt: '2026-10-01T00:00:00.000Z' }),
      entry({ id: 'k2', skillKey: '', updatedAt: '2026-10-02T00:00:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id)).toEqual(['k2']);
  });

  test('坏时间戳按很旧处理，输给有时间的条目', () => {
    const list = [
      entry({ id: 'bad-time', updatedAt: 'not-a-date' }),
      entry({ id: 'good-time', updatedAt: '2026-09-01T00:00:00.000Z' }),
    ];
    expect(dedupeProposals(list).map((item) => item.id)).toEqual(['good-time']);
  });

  test('空列表与唯一条目原样返回', () => {
    expect(dedupeProposals([])).toEqual([]);
    const solo = [entry({})];
    expect(dedupeProposals(solo)).toEqual(solo);
  });
});

/* ------------------------------------------------------------------------------------
 * 提案 → 已装技能的认亲（2026-10-29「这俩技能一样么？名称/英文/翻译对不上」）
 *
 * 下面所有 fixture 都是真机 8.1 库的原样数据（`skill_workshop_proposals.record_json`
 * 的 title/description 全文 + `SKILLs/<dir>/SKILL.md` 的 frontmatter），别凭想象改措辞：
 * 判据本身就是「正文里有没有点到这个名字」，改一个字就可能从命中变 MISS。
 * ---------------------------------------------------------------------------------- */

const installedSkill = (id: string, overrides: Partial<Skill> = {}): Skill => ({
  id,
  skillKey: id,
  name: id,
  description: '',
  enabled: true,
  isOfficial: false,
  isBuiltIn: false,
  updatedAt: Date.now(),
  prompt: '',
  skillPath: '',
  ...overrides,
});

/** 直写 skillService 的私有技能表（与 `skill.test.ts` 同一手法：单例没有 setter）。 */
const seedInstalled = (skills: Skill[]): void => {
  (skillService as unknown as { skills: Skill[] }).skills = skills;
};

/** 直写服务端离线词典缓存（L3），键是 `normalizeSkillNameKey` 归一化后的名字。 */
const seedDictZh = (pairs: Record<string, string>): void => {
  const cache = (skillService as unknown as { dictZhByKey: Map<string, string> }).dictZhByKey;
  for (const [key, zh] of Object.entries(pairs)) cache.set(key, zh);
};

afterEach(() => {
  // 单例跨测试泄漏：技能表与三张翻译缓存都要清（与 skill.test.ts 同口径）。
  const svc = skillService as unknown as {
    skills: Skill[];
    dictZhByKey: Map<string, string>;
    dictZhByWord: Map<string, string>;
    llmNameZhByKey: Map<string, string>;
    llmDescZhBySkillId: Map<string, string>;
    goalZhByProposalId: Map<string, string>;
    llmRawByKey: Map<string, string>;
  };
  svc.skills = [];
  svc.dictZhByKey.clear();
  svc.dictZhByWord.clear();
  svc.llmNameZhByKey.clear();
  svc.llmDescZhBySkillId.clear();
  svc.goalZhByProposalId.clear();
  svc.llmRawByKey.clear();
});

/** 真机里那条被引擎写成 `create` 的升级提案：slug 是 `technology-search` + 修饰词。 */
const derivedProposal = (): SkillProposalManifestEntry => entry({
  id: 'technology-search-domain-fallback',
  kind: 'create',
  skillName: 'technology-search-domain-fallback',
  skillKey: 'technology-search-domain-fallback',
  title: 'Create technology-search-domain-fallback',
  description:
    'technology-search scope boundary + fallback: when query is outside '
    + 'programming/software/hardware/AI/IT, skip script and use web_search directly.',
});

describe('派生前缀回落：认回已装技能（真机 8.1 数据）', () => {
  test('technology-search-domain-fallback → technology-search（正文点名 + 前缀命中）', () => {
    seedInstalled([installedSkill('technology-search')]);
    // 命中后第一行读 parts.en，即已装技能的英文名（prettify 过），不再是那个 slug。
    expect(displayProposalHeading(derivedProposal())).toBe('Technology Search');
  });

  test('chinese-calendar-unified-exec-20261027 → chinese-calendar', () => {
    seedInstalled([installedSkill('chinese-calendar')]);
    expect(displayProposalHeading(entry({
      kind: 'create',
      skillName: 'chinese-calendar-unified-exec-20261027',
      skillKey: 'chinese-calendar-unified-exec-20261027',
      title: 'Create chinese-calendar-unified-exec-20261027',
      description: 'Unified cross-platform execution for chinese-calendar: single command pattern '
        + 'replaces OS-split bash/powershell branches.',
    }))).toBe('Chinese Calendar');
  });

  test('resume-review flexible input → resume-review（skillKey 连字符 / skillName 带空格两路都试）', () => {
    seedInstalled([installedSkill('resume-review')]);
    expect(displayProposalHeading(entry({
      kind: 'create',
      // 真机这条 skillName 带空格、skillKey 是连字符版，两个都得能前缀命中。
      skillName: 'resume-review flexible input',
      skillKey: 'resume-review-flexible-input',
      title: 'Create resume-review flexible input',
      description: 'Resume review with text input or missing JD: flexible input modes '
        + 'when file/JD unavailable.',
    }))).toBe('Resume Review');
  });

  test('article-writer quick write → article-writer（正文只写 article，靠首段词点名）', () => {
    seedInstalled([installedSkill('article-writer')]);
    expect(displayProposalHeading(entry({
      kind: 'create',
      skillName: 'article-writer quick write',
      skillKey: 'article-writer-quick-write',
      title: 'Create article-writer quick write',
      description: 'Quick article writing without outline/approval: user wants a draft immediately.',
    }))).toBe('Article Writer');
  });

  test('pptx chinese font → pptx（4 字符候选名刚好过门槛）', () => {
    seedInstalled([installedSkill('pptx')]);
    expect(displayProposalHeading(entry({
      kind: 'create',
      skillName: 'pptx chinese font',
      skillKey: 'pptx-chinese-font',
      title: 'Create pptx chinese font',
      description: 'python-pptx Chinese text + layout-aware tool selection over html2pptx.',
    }))).toBe('Pptx');
  });
});

describe('派生前缀回落：不该认的别认（反例同样来自真机）', () => {
  // 用户上一轮定案：「前缀命中**且**正文点名」才折叠。下面四条各自打掉一种误挂路径。

  test('nextclaw-financial-query 不挂到 nextclaw（前缀命中但正文没提 nextclaw）', () => {
    // 企业人员与账单类技能 vs 股票行情提案 —— 认错比认不出更糟。
    seedInstalled([installedSkill('nextclaw')]);
    const proposal = entry({
      kind: 'create',
      skillName: 'nextclaw-financial-query',
      skillKey: 'nextclaw-financial-query',
      title: 'Create nextclaw-financial-query',
      description: 'Financial market data queries: stock quotes, index levels, sector '
        + 'performance, global markets.',
    });
    expect(displayProposalHeading(proposal)).toBe('Nextclaw-financial-query');
  });

  test('nextclaw-financial-query 也不挂到 stock-analyzer（正文点名但前缀不匹配）', () => {
    seedInstalled([
      installedSkill('nextclaw'),
      installedSkill('stock-analyzer'),
      installedSkill('stock-explorer'),
    ]);
    expect(displayProposalHeading(entry({
      kind: 'create',
      skillName: 'nextclaw-financial-query',
      skillKey: 'nextclaw-financial-query',
      title: 'Create nextclaw-financial-query',
      description: 'Financial market data queries: stock quotes, index levels, sector '
        + 'performance, global markets.',
    }))).toBe('Nextclaw-financial-query');
  });

  test('xlsx style inject 不挂到 xlsx（自身 slug 已从正文剔除，剩下的英文没提 xlsx）', () => {
    // 剔除自身 slug 就是为了这条：`Create xlsx-style-inject` 里的 xlsx 是提案自己的名字，
    // 不剔的话每条 `xlsx-*` 立项提案都会「自己点名自己」。
    seedInstalled([installedSkill('xlsx')]);
    expect(displayProposalHeading(entry({
      kind: 'create',
      skillName: 'xlsx style inject',
      skillKey: 'xlsx-style-inject',
      title: 'Create xlsx style inject',
      description: 'Excel styling beyond SheetJS defaults: bold headers, colored backgrounds '
        + 'via JSZip post-processing.',
    }))).toBe('Xlsx style inject');
  });

  test('diagram png export 不挂到 diagram-maker（正文点名了，但前缀对不上）', () => {
    seedInstalled([installedSkill('diagram-maker')]);
    expect(displayProposalHeading(entry({
      kind: 'create',
      skillName: 'diagram png export',
      skillKey: 'diagram-png-export',
      title: 'Create diagram png export',
      description: 'Export diagram-maker SVG/HTML to PNG via headless browser screenshot.',
    }))).toBe('Diagram png export');
  });

  test('node-script-execution 不挂到 node-* （真·新技能，两档全 miss）', () => {
    seedInstalled([
      installedSkill('node-connect'),
      installedSkill('node-inspect-debugger'),
    ]);
    expect(displayProposalHeading(entry({
      kind: 'create',
      skillName: 'node-script-execution',
      skillKey: 'node-script-execution',
      title: 'Create node-script-execution',
      description: 'Node.js script execution in ESM projects: rename .js→.cjs, '
        + 'use PowerShell-native commands',
    }))).toBe('Node-script-execution');
  });
});

describe('派生前缀回落的边界', () => {
  test('候选名短于 4 字符不参与（pdf 不在任何英文正文里乱撞）', () => {
    seedInstalled([installedSkill('pdf')]);
    expect(displayProposalHeading(entry({
      kind: 'create',
      skillName: 'pdf-advanced-layout',
      skillKey: 'pdf-advanced-layout',
      title: 'Create pdf-advanced-layout',
      description: 'Advanced pdf layout tweaks.',
    }))).toBe('Pdf-advanced-layout');
  });

  test('前缀必须断在分隔符上（pdf → pdfx-* 不认）', () => {
    seedInstalled([installedSkill('pdfdoc')]);
    expect(displayProposalHeading(entry({
      kind: 'create',
      skillName: 'pdfdocx-merge',
      skillKey: 'pdfdocx-merge',
      title: 'Create pdfdocx-merge',
      description: 'Merge pdfdocx files.',
    }))).toBe('Pdfdocx-merge');
  });

  test('多个候选都命中时取最长的（docx-pptx 胜过 docx）', () => {
    seedInstalled([
      installedSkill('docx', { nameZh: '文档' }),
      installedSkill('docx-pptx', { nameZh: '文档表格' }),
    ]);
    const proposal = entry({
      kind: 'create',
      skillName: 'docx-pptx-merge-2026',
      skillKey: 'docx-pptx-merge-2026',
      title: 'Create docx-pptx-merge-2026',
      description: 'Merge docx-pptx deliverables into one package.',
    });
    // 中文名取的是更长那条的 nameZh ⇒ 证明选中的是 docx-pptx 而不是 docx。
    expect(displayProposalSkillName(proposal)).toBe('文档表格');
  });

  test('已装技能表为空时（loadSkills 未完成）不崩，退回 title', () => {
    seedInstalled([]);
    // 2026-12-03：标题统一首字母大写 ⇒ 退回 title 时也是大写开头。
    expect(displayProposalHeading(derivedProposal())).toBe('Technology-search-domain-fallback');
  });
});

describe('displayProposalSkillName：与技能界面同源', () => {
  test('命中时与 resolveInstalledSkillNameParts(已装记录) 结果完全一致', () => {
    // 技能页那行渲染是 `resolveInstalledSkillNameParts(skill)` —— 直接拿已装技能对象。
    seedInstalled([installedSkill('technology-search')]);
    seedDictZh({ technologysearch: '技术搜索' });

    const skillPage = resolveInstalledSkillNameParts({ id: 'technology-search', name: 'technology-search' });
    expect(skillPage.zh).toBe('技术搜索'); // 前提：L3 词典确实命中了
    expect(displayProposalSkillName(derivedProposal())).toBe(skillPage.zh);
  });

  test('不命中已装记录时退回提案自己的 slug 翻译（两处本来就无可比）', () => {
    seedInstalled([installedSkill('technology-search')]);
    seedDictZh({ technologysearch: '技术搜索' });
    // 认出的是 technology-search ⇒ 不可能拿到这个 slug 的原文兜底。
    expect(displayProposalSkillName(derivedProposal())).not.toBe('Technology Search Domain Fallback');
  });

  test('命中原技能时中文名取已装记录（不是对 slug 硬翻）', () => {
    // 用户现场那条：技能页「技术搜索」/ 工坊「技术搜索领域可依靠的东西」。
    seedInstalled([installedSkill('technology-search')]);
    seedDictZh({ technologysearch: '技术搜索' });
    expect(displayProposalSkillName(derivedProposal())).toBe('技术搜索');
  });
});

describe('displayProposalHeading 兜底', () => {
  test('命中时返回已装技能的英文名，与技能界面 first-line 同源', () => {
    seedInstalled([installedSkill('technology-search')]);
    const skillPage = resolveInstalledSkillNameParts({ id: 'technology-search', name: 'technology-search' });
    // 2026-12-03：标题首字母大写 ⇒ 与技能页英文名只差「首字母」这一个字符的大小写。
    expect(displayProposalHeading(derivedProposal())).toBe(capitalizeFirstLetter(skillPage.en));
  });

  test('查不到已装记录时退回 displayProposalTitle（剥掉 Create 前缀）', () => {
    seedInstalled([]);
    expect(displayProposalHeading(entry({
      kind: 'create',
      skillName: 'node-script-execution',
      skillKey: 'node-script-execution',
      title: 'Create node-script-execution',
    }))).toBe(capitalizeFirstLetter(displayProposalTitle('Create node-script-execution')));
  });

  test('已装记录 name 为空（parts.en 兜底成空串）时退回 title，别让标题行消失', () => {
    // 构造：skillKey 仍能前缀命中，但 name 为空 ⇒ resolveSkillNameParts 返回 { en: '' }。
    seedInstalled([installedSkill('technology-search', { name: '' })]);
    expect(displayProposalHeading(derivedProposal())).toBe('Technology-search-domain-fallback');
  });
});

describe('capitalizeFirstLetter —— 工坊标题的公共首字母大写', () => {
  // 2026-12-03 用户：「首字母大写」+「建议用一个公共大写的方法」。
  test('只大写第一个字母，其余字母原样保留（不是 Title Case）', () => {
    expect(capitalizeFirstLetter('technology-search')).toBe('Technology-search');
    expect(capitalizeFirstLetter('docx style inject')).toBe('Docx style inject');
  });

  test('开头已是大写或含连续大写时不被改写', () => {
    expect(capitalizeFirstLetter('Technology Search')).toBe('Technology Search');
    expect(capitalizeFirstLetter('PPT builder')).toBe('PPT builder');
  });

  test('开头不是拉丁字母（中文 / 数字 / 符号 / 空串）原样返回', () => {
    expect(capitalizeFirstLetter('办公文档输出验证')).toBe('办公文档输出验证');
    expect(capitalizeFirstLetter('4x4 photo grid')).toBe('4x4 photo grid');
    expect(capitalizeFirstLetter('(draft) proposal')).toBe('(draft) proposal');
    expect(capitalizeFirstLetter('')).toBe('');
  });
});

describe('canShowRollbackAction —— 待处理态不显示「回退上一版」', () => {
  // 2026-11-26 用户点名：「进化工坊/看板，待处理，右下角不要显示回退按钮」。
  // 回退只属于已应用提案的事后反悔；审批中的右下角只有 不采纳/修改/采纳 三个动作。
  test('pending 提案的回退按钮必须隐藏', () => {
    expect(canShowRollbackAction(entry({ status: 'pending' }))).toBe(false);
  });

  test('只有 applied 才允许回退，其余终态一律不显示', () => {
    expect(canShowRollbackAction(entry({ status: 'applied' }))).toBe(true);
    for (const status of ['rejected', 'quarantined', 'stale'] as const) {
      expect(canShowRollbackAction(entry({ status }))).toBe(false);
    }
  });
});

describe('formatProposalDetailContent —— 看板详情正文 date 行换算成年月日时分秒', () => {
  // 2026-12-01 用户：「看板里面详细：日期处理」——引擎把 ISO 串原样渲染在正文块顶部。
  const head = (date: string): string =>
    ['---', 'name: "stock-explorer"', 'description: "Quick market read."', 'status: proposal',
      'version: "v3"', `date: ${date}`, '---', '', '# Stock Information Explorer', ''].join('\n');

  test('date 行换成「年-月-日 时:分:秒」，按本机时区换算', () => {
    const iso = '2026-12-01T09:13:06.261Z';
    const out = formatProposalDetailContent(head(`"${iso}"`));
    const lines = out.split('\n');
    expect(lines[5]).toBe(`date: "${formatProposalDateTime(iso)}"`);
    // 与 new Date(...) 的本机时区分量逐项一致（不写死时区，任何机器上跑都成立）。
    const d = new Date(iso);
    expect(lines[5]).toMatch(/^date: "\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}"$/);
    expect(lines[5]).toContain(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
    // 毫秒与 Z 标记不再出现。
    expect(lines[5]).not.toMatch(/[.Z]/);
  });

  test('frontmatter 其它行与正文逐字不动', () => {
    const before = head('"2026-12-01T09:13:06.261Z"');
    const after = formatProposalDetailContent(before);
    const a = after.split('\n');
    const b = before.split('\n');
    expect(a.length).toBe(b.length);
    a.forEach((line, index) => {
      if (index !== 5) expect(line).toBe(b[index]);
    });
  });

  test('只认行首的 date: —— 正文里的 date: 说明不碰', () => {
    const content = head('"2026-12-01T09:13:06.261Z"')
      + '\nupdated date: "2026-12-01T09:13:06.261Z"\n- date: "2026-12-01T09:13:06.261Z"\n';
    const out = formatProposalDetailContent(content).split('\n');
    expect(out[5]).toMatch(/^date: "\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}"$/);
    expect(out[10]).toBe('updated date: "2026-12-01T09:13:06.261Z"');
    // 列表项的 `- ` 前缀使 date 不在行首，但前导空白被允许 —— 断言其保持原样。
    expect(out[11]).toBe('- date: "2026-12-01T09:13:06.261Z"');
  });

  test('无毫秒 / 带时区偏移的 ISO 串同样换算', () => {
    const out = formatProposalDetailContent('---\ndate: "2026-12-01T17:13:06+08:00"\n---\n');
    expect(out.split('\n')[1]).toBe(`date: "${formatProposalDateTime('2026-12-01T17:13:06+08:00')}"`);
    const out2 = formatProposalDetailContent('---\ndate: "2026-12-01T09:13:06Z"\n---\n');
    expect(out2.split('\n')[1]).toMatch(/^date: "\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}"$/);
  });

  test('值不是合法日期时保留引擎原文，不把这一行弄空', () => {
    // 形状像 ISO 但月份越界 ⇒ Date.parse 为 NaN ⇒ 原样保留。
    const bad = '---\ndate: "2026-13-45T09:13:06Z"\n---\n';
    expect(formatProposalDetailContent(bad)).toBe(bad);
  });

  test('空内容 / 没有日期行时原样返回', () => {
    expect(formatProposalDetailContent('')).toBe('');
    const noDate = '---\nname: "x"\n---\n\nbody\n';
    expect(formatProposalDetailContent(noDate)).toBe(noDate);
  });

  test('formatProposalDateTime 解析失败给空串', () => {
    expect(formatProposalDateTime('not-a-date')).toBe('');
    expect(formatProposalDateTime(undefined)).toBe('');
  });
});

describe('displayProposalDetailContent / activeSkillVersionLabel —— 回退后详情显示技能当前内容（2026-12-07）', () => {
  // 被退那版的提案草稿（引擎给的 detail.content 原样）。
  const proposalContent = [
    '---', 'name: "web-search"', 'description: "实时网页搜索。"', 'status: proposal',
    'version: "v2"', 'date: "2026-12-01T09:13:06.261Z"', '---', '', '# web-search', '', 'v2 的正文', '',
  ].join('\n');
  // 采纳写盘时 status / version / date 三行被剥掉，这是磁盘上 SKILL.md 的实际形态。
  const diskContent = '---\nname: "web-search"\ndescription: "实时网页搜索。"\n---\n\n# web-search\n\nv1 的正文\n';
  const detailWith = (currentSkill?: { rolledBack: boolean; currentContent?: string; activeVersion?: string }) =>
    ({ content: proposalContent, ...(currentSkill ? { currentSkill } : {}) });

  test('已被回退：正文换成磁盘上当前的技能内容', () => {
    const out = displayProposalDetailContent(
      detailWith({ rolledBack: true, currentContent: diskContent, activeVersion: 'v1' }),
    );
    expect(out).toContain('v1 的正文');
    expect(out).not.toContain('v2 的正文');
    // 磁盘内容没有 status / version 行 ⇒ 补进现有 frontmatter。
    const lines = out.split('\n');
    expect(lines).toContain('status: "已回退"');
    expect(lines).toContain('version: "V1.0"');
    // 两行都落在 frontmatter 里面（收尾的 --- 之前）。
    expect(lines.indexOf('version: "V1.0"')).toBeLessThan(lines.lastIndexOf('---'));
  });

  test('退回初始内容：version 写「初始版本」', () => {
    const out = displayProposalDetailContent(
      detailWith({ rolledBack: true, currentContent: diskContent, activeVersion: undefined }),
    );
    expect(out).toContain('version: "初始版本"');
    expect(activeSkillVersionLabel({ activeVersion: undefined })).toBe('初始版本');
  });

  test('磁盘内容没有 frontmatter：在开头补一个只含这两行的 frontmatter', () => {
    const out = displayProposalDetailContent(
      detailWith({ rolledBack: true, currentContent: '# web-search\n\nv1 的正文\n', activeVersion: 'v1' }),
    );
    expect(out.startsWith('---\nstatus: "已回退"\nversion: "V1.0"\n---\n\n# web-search')).toBe(true);
  });

  test('磁盘内容自带 status / version 行时原地替换，不重复追加', () => {
    const own = '---\nname: "x"\nstatus: "active"\nversion: "9.9"\n---\n\n正文\n';
    const out = displayProposalDetailContent(
      detailWith({ rolledBack: true, currentContent: own, activeVersion: 'v3' }),
    );
    expect(out).toBe('---\nname: "x"\nstatus: "已回退"\nversion: "V3.0"\n---\n\n正文\n');
  });

  test('未被回退、或引擎没给当前状态：原样显示提案内容（行为不变）', () => {
    expect(displayProposalDetailContent(detailWith({ rolledBack: false, currentContent: diskContent, activeVersion: 'v2' })))
      .toBe(formatProposalDetailContent(proposalContent));
    expect(displayProposalDetailContent(detailWith())).toBe(formatProposalDetailContent(proposalContent));
    expect(displayProposalDetailContent(null)).toBe('');
    // 标了已回退但没读到磁盘内容：不能显示成空白，退回提案内容。
    expect(displayProposalDetailContent(detailWith({ rolledBack: true }))).toBe(formatProposalDetailContent(proposalContent));
  });

  test('activeSkillVersionLabel：有版本号用版本号', () => {
    expect(activeSkillVersionLabel({ activeVersion: 'v2' })).toBe('V2.0');
    expect(activeSkillVersionLabel({ activeVersion: '1.2.0' })).toBe('V1.2.0');
    expect(activeSkillVersionLabel(undefined)).toBe('初始版本');
  });
});

describe('displayProposalChangeNote —— 有 goal 显示「这次改了什么」，否则回退技能介绍', () => {
  // 2026-12-03 技能进化描述文案优化：看板卡片 / 详情页顶部的描述读这个函数。
  const entryLike = {
    id: 'bid-doc-writer-p1',
    skillName: 'bid-doc-writer',
    skillKey: 'bid-doc-writer',
    description: 'Asset evaluation bid document',
  };

  test('record 带 goal ⇒ 原样返回 goal（两端空白去掉）', () => {
    const goal = '交付前强制跑几何校验，越界/溢出/字号超限报错（原来要等交付后返工才发现）';
    expect(displayProposalChangeNote({ goal: `  ${goal}  ` }, entryLike)).toBe(goal);
  });

  test('goal 为空串 / 纯空白 / 字段缺失 ⇒ 回退技能描述，与 displayProposalDescription 结果一致', () => {
    const fallback = displayProposalDescription(entryLike);
    expect(displayProposalChangeNote({ goal: '' }, entryLike)).toBe(fallback);
    expect(displayProposalChangeNote({ goal: '   ' }, entryLike)).toBe(fallback);
    expect(displayProposalChangeNote({}, entryLike)).toBe(fallback);
  });

  test('record 未到（inspect 未返回，undefined / null）⇒ 回退技能描述，不空白不报错', () => {
    const fallback = displayProposalDescription(entryLike);
    expect(displayProposalChangeNote(undefined, entryLike)).toBe(fallback);
    expect(displayProposalChangeNote(null, entryLike)).toBe(fallback);
    expect(fallback.length).toBeGreaterThan(0);
  });

  // 2026-12-07（测试机 1.2.2：待处理卡片先中文、后变成整段英文）：改动前写出的存量提案
  // `goal` 是英文，卡片原样显示。中文界面不再直接显示英文原文。
  describe('goal 不含中文（存量英文提案）', () => {
    const englishEntry = { ...entryLike, id: 'p-english' };
    const englishGoal = 'Add the table-border recovery observed when the user rejected a document.';
    const zh = '补上表格边框恢复步骤：用户因文档没有表格边框退回成稿之后。';

    test('还没有译文 ⇒ 回退技能介绍，不显示英文原文', () => {
      const fallback = displayProposalDescription(englishEntry);
      expect(fallback.length).toBeGreaterThan(0);
      expect(displayProposalChangeNote({ goal: englishGoal }, englishEntry)).toBe(fallback);
    });

    test('译文落地后 ⇒ 显示译文', () => {
      (skillService as unknown as { goalZhByProposalId: Map<string, string> }).goalZhByProposalId.set(
        'p-english',
        zh,
      );
      expect(displayProposalChangeNote({ goal: englishGoal }, englishEntry)).toBe(zh);
    });
  });
});

describe('optimizedDimensionCount / shouldShowScanBar —— 「本次已优化 N 个维度」', () => {
  // 2026-12-04 算法定案：N = 进化前后分数有变化的维度个数，一个都没变则为 3。
  test('记录上有 optimizedDimensions ⇒ 显示它的 count', () => {
    expect(optimizedDimensionCount({ record: { optimizedDimensions: dims({ count: 1 }) } })).toBe('1');
    expect(optimizedDimensionCount({ record: { optimizedDimensions: dims({ count: 3 }) } })).toBe('3');
    expect(optimizedDimensionCount({ record: { optimizedDimensions: dims({ count: 7 }) } })).toBe('7');
  });

  test('详情还没加载回来（null）⇒ 显示 -- 占位，结果条照常显示（不先藏后现）', () => {
    expect(optimizedDimensionCount(null)).toBe('--');
    expect(shouldShowScanBar(null)).toBe(true);
  });

  test('详情已加载但没有这个字段（新建技能类提案 / 评分出错）⇒ 结果条整条不显示', () => {
    expect(optimizedDimensionCount({ record: {} })).toBeNull();
    expect(shouldShowScanBar({ record: {} })).toBe(false);
    // 字段在但 count 不是数字（脏数据）同样按「算不出」处理，不显示 NaN。
    expect(optimizedDimensionCount({ record: { optimizedDimensions: dims({ count: undefined }) } })).toBeNull();
  });

  test('count 为 0 也照常显示 0 —— 引擎不会给出 0（没变化时给 3），给了就如实显示', () => {
    expect(optimizedDimensionCount({ record: { optimizedDimensions: dims({ count: 0 }) } })).toBe('0');
    expect(shouldShowScanBar({ record: { optimizedDimensions: dims({ count: 0 }) } })).toBe(true);
  });

  test('不再读安全扫描的 info 条数（12-03 的临时取法已作废）', () => {
    const legacy = { record: { scan: { info: 5 } } } as unknown as Parameters<typeof optimizedDimensionCount>[0];
    expect(optimizedDimensionCount(legacy)).toBeNull();
  });
});

/** 构造一条 optimizedDimensions（只关心 count，其余给合法的占位值）。`count` 如实保留传入的值。 */
function dims(overrides: { count?: number }): SkillProposalOptimizedDimensions {
  return {
    changedCount: 0,
    hintedDimensions: ['dim3', 'dim4', 'dim9'],
    changedDimensions: [],
    baselineScores: {},
    candidateScores: {},
    ...overrides,
  } as SkillProposalOptimizedDimensions;
}
