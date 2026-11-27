import { afterEach, describe, expect, test, vi } from 'vitest';

import type { SkillProposalManifestEntry } from '../../../shared/skills/workshop';
import { resolveInstalledSkillNameParts, skillService } from '../../services/skill';
import type { Skill } from '../../types/skill';
import {
  canShowRollbackAction,
  dedupeProposals,
  displayProposalHeading,
  displayProposalSkillName,
  displayProposalTitle,
  listStatusTextClass,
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
    llmRawByKey: Map<string, string>;
  };
  svc.skills = [];
  svc.dictZhByKey.clear();
  svc.dictZhByWord.clear();
  svc.llmNameZhByKey.clear();
  svc.llmDescZhBySkillId.clear();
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
    expect(displayProposalHeading(proposal)).toBe('nextclaw-financial-query');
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
    }))).toBe('nextclaw-financial-query');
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
    }))).toBe('xlsx style inject');
  });

  test('diagram png export 不挂到 diagram-maker（正文点名了，但前缀对不上）', () => {
    seedInstalled([installedSkill('diagram-maker')]);
    expect(displayProposalHeading(entry({
      kind: 'create',
      skillName: 'diagram png export',
      skillKey: 'diagram-png-export',
      title: 'Create diagram png export',
      description: 'Export diagram-maker SVG/HTML to PNG via headless browser screenshot.',
    }))).toBe('diagram png export');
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
    }))).toBe('node-script-execution');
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
    }))).toBe('pdf-advanced-layout');
  });

  test('前缀必须断在分隔符上（pdf → pdfx-* 不认）', () => {
    seedInstalled([installedSkill('pdfdoc')]);
    expect(displayProposalHeading(entry({
      kind: 'create',
      skillName: 'pdfdocx-merge',
      skillKey: 'pdfdocx-merge',
      title: 'Create pdfdocx-merge',
      description: 'Merge pdfdocx files.',
    }))).toBe('pdfdocx-merge');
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
    expect(displayProposalHeading(derivedProposal())).toBe('technology-search-domain-fallback');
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
    expect(displayProposalHeading(derivedProposal())).toBe(skillPage.en);
  });

  test('查不到已装记录时退回 displayProposalTitle（剥掉 Create 前缀）', () => {
    seedInstalled([]);
    expect(displayProposalHeading(entry({
      kind: 'create',
      skillName: 'node-script-execution',
      skillKey: 'node-script-execution',
      title: 'Create node-script-execution',
    }))).toBe(displayProposalTitle('Create node-script-execution'));
  });

  test('已装记录 name 为空（parts.en 兜底成空串）时退回 title，别让标题行消失', () => {
    // 构造：skillKey 仍能前缀命中，但 name 为空 ⇒ resolveSkillNameParts 返回 { en: '' }。
    seedInstalled([installedSkill('technology-search', { name: '' })]);
    expect(displayProposalHeading(derivedProposal())).toBe('technology-search-domain-fallback');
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
