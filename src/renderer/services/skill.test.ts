import { afterEach, describe, expect, test, vi } from 'vitest';

import { MarketplaceSkill, Skill } from '../types/skill';
import { authService } from './auth';
import {
  containsChinese,
  containsLatinLetter,
  isClassNameLike,
  isHiddenCSkill,
  isUsableSourceUrl,
  isYoudaoImportSource,
  isYoudaoMarketplaceSkill,
  normalizeMarketplaceSkillLocalization,
  resolveInstalledSkillNameParts,
  resolveInstalledSkillNameSync,
  resolveMarketplaceSkillDescriptionSync,
  resolveMarketplaceSkillNameSync,
  skillService,
} from './skill';

// LLM 兜底链路只消费 authService.getAccessToken（须登录），其余 auth 导出不参与 skill 翻译。
vi.mock('./auth', () => ({
  authService: {
    getAccessToken: vi.fn(() => 'test-token'),
  },
}));

function makeSkill(overrides: Partial<Skill> & { nameZh?: string } = {}): Skill {
  return {
    id: 'custom-foo',
    skillKey: overrides.skillKey ?? overrides.id ?? 'custom-foo',
    name: 'Custom Foo Bar',
    description: '',
    enabled: true,
    isOfficial: false,
    isBuiltIn: false,
    updatedAt: Date.now(),
    prompt: '',
    skillPath: '',
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  // skillService 是模块单例：清掉跨测试泄漏的服务端字典/市场缓存/技能列表
  const svc = skillService as unknown as {
    dictZhByKey: Map<string, string>;
    dictZhByWord: Map<string, string>;
    marketplaceCache: unknown;
    marketplaceSkillDescriptions: Map<string, unknown>;
    installedKitSkillDescriptions: Map<string, unknown>;
    llmNameZhByKey: Map<string, string>;
    llmDescZhBySkillId: Map<string, string>;
    goalZhByProposalId: Map<string, string>;
    goalSourceByProposalId: Map<string, string>;
    goalTranslateInFlightIds: Set<string>;
    llmRawByKey: Map<string, string>;
    llmFallbackInFlight: unknown;
    skills: unknown[];
  };
  svc.dictZhByKey.clear();
  svc.dictZhByWord.clear();
  svc.marketplaceCache = null;
  svc.marketplaceSkillDescriptions.clear();
  svc.installedKitSkillDescriptions.clear();
  svc.llmNameZhByKey.clear();
  svc.llmDescZhBySkillId.clear();
  svc.goalZhByProposalId.clear();
  svc.goalSourceByProposalId.clear();
  svc.goalTranslateInFlightIds.clear();
  svc.llmRawByKey.clear();
  svc.llmFallbackInFlight = null;
  svc.skills = [];
});

describe('containsChinese / containsLatinLetter', () => {
  test('detects CJK characters', () => {
    expect(containsChinese('画布设计')).toBe(true);
    expect(containsChinese('Canvas Design 画布')).toBe(true);
    expect(containsChinese('Canvas Design')).toBe(false);
    expect(containsChinese('123')).toBe(false);
  });

  test('detects Latin letters (product rule: any Latin title needs translation)', () => {
    expect(containsLatinLetter('Canvas Design')).toBe(true);
    expect(containsLatinLetter('ámbito')).toBe(true);
    expect(containsLatinLetter('画布设计')).toBe(false);
    expect(containsLatinLetter('123 !@#')).toBe(false);
  });
});

describe('normalizeMarketplaceSkillLocalization', () => {
  test('maps displayName.en/zh into name / nameZh', () => {
    const item = normalizeMarketplaceSkillLocalization({
      id: 'canvas-design',
      name: 'canvas-design',
      description: { en: 'desc', zh: 'desc' },
      url: '',
      version: '1.0',
      source: { from: 'Github', url: '' },
      displayName: { en: 'Canvas Design', zh: '画布设计' },
    });
    expect(item.name).toBe('Canvas Design');
    expect(item.nameZh).toBe('画布设计');
  });

  test('falls back to original fields when displayName is missing or partial', () => {
    const item = {
      id: 'x',
      name: 'x-slug',
      nameZh: '既有中文',
      description: '',
      url: '',
      version: '1.0',
      source: { from: 'Github', url: '' },
    };
    expect(normalizeMarketplaceSkillLocalization(item)).toEqual(item);

    const enOnly = normalizeMarketplaceSkillLocalization({
      ...item,
      displayName: { en: 'X Slug' },
    });
    expect(enOnly.name).toBe('X Slug');
    expect(enOnly.nameZh).toBe('既有中文');
  });
});

describe('resolveInstalledSkillNameParts (server-translate only, no local dict fallback)', () => {
  test('zh mode: uses nameZh when present (SKILL.md frontmatter 自带)', () => {
    const parts = resolveInstalledSkillNameParts(makeSkill({ nameZh: '快递助手' }));
    expect(parts.zh).toBe('快递助手');
    expect(parts.origin).toBe('backend');
  });

  test('zh mode: English nameZh slug is rejected, miss → prettify English (no local dict)', () => {
    // 服务端市场对 docx 下发的 nameZh 是英文 slug：不能当副标题，也不再本地词典兜底
    const parts = resolveInstalledSkillNameParts(makeSkill({ id: 'docx', name: 'docx', nameZh: 'docx' }));
    expect(parts.zh).toBeUndefined();
    expect(parts.en).toBe('Docx');
  });

  test('zh mode: no nameZh / no server dict → prettify English (xlsx 不再本地译成 Excel表格)', () => {
    const parts = resolveInstalledSkillNameParts(makeSkill({ id: 'xlsx', name: 'xlsx' }));
    expect(parts.zh).toBeUndefined();
    expect(parts.en).toBe('Xlsx');
  });

  test('zh mode: skill already in Chinese shows same text as subtitle', () => {
    const parts = resolveInstalledSkillNameParts(makeSkill({ id: '88char-search', name: '88企业调研' }));
    expect(parts.zh).toBe('88企业调研');
  });

  test('zh mode: brand names no longer resolve locally, prettify instead (figma → Figma)', () => {
    // 服务端离线词典 miss（单测无接口数据）→ 同样 prettify，不落回本地离线表
    expect(resolveInstalledSkillNameParts(makeSkill({ id: 'figma', name: 'Figma' })).zh).toBeUndefined();
    expect(resolveInstalledSkillNameParts(makeSkill({ id: 'figma', name: 'Figma' })).en).toBe('Figma');
    expect(resolveInstalledSkillNameParts(makeSkill({ id: 'edge-tts', name: 'Edge TTS' })).zh).toBeUndefined();
    expect(resolveInstalledSkillNameParts(makeSkill({ id: 'obsidian', name: 'Obsidian' })).zh).toBeUndefined();
  });

  test('zh mode: acronyms and dashes prettify predictably (companion-bot → Companion Bot)', () => {
    expect(skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'companion-bot', name: 'companion-bot' })).en).toBe('Companion Bot');
    expect(skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'companion-bot', name: 'companion-bot' })).zh).toBeUndefined();
  });

  test('Tailwind class-name junk resolves as name only, no subtitle', () => {
    const junk = 'text-sm font-medium text-foreground truncate';
    const parts = resolveInstalledSkillNameParts(makeSkill({ id: 'junk', name: junk }));
    expect(parts.en).toBe(junk);
    expect(parts.zh).toBeUndefined();
  });
});

describe('resolveInstalledSkillNameParts (market cache nameZh, same-origin backend data)', () => {
  function seedMarket(skills: Array<{ id: string; name?: string; nameZh?: string }>) {
    (skillService as unknown as { marketplaceCache: unknown }).marketplaceCache = {
      skills,
      tags: [],
    };
  }

  test('zh mode: market cache nameZh used when frontmatter nameZh absent', () => {
    seedMarket([{ id: 'xlsx', name: 'xlsx', nameZh: 'Excel表格' }]);
    const parts = skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'xlsx', name: 'xlsx' }));
    expect(parts.zh).toBe('Excel表格');
    expect(parts.origin).toBe('backend');
  });

  test('zh mode: market cache nameZh 不被任何本地词典兜底影响', () => {
    seedMarket([{ id: 'nano-pdf', name: 'nano-pdf', nameZh: '纳米文档' }]);
    const parts = skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'nano-pdf', name: 'nano-pdf' }));
    expect(parts.zh).toBe('纳米文档');
  });
});

describe('ensureDictTranslations (服务端离线词典查表)', () => {
  test('批量请求并把命中写入缓存，通知重渲染，miss 保持 prettify', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      data: {
        code: 0,
        msg: 'OK',
        data: { 'time-management': '时间管理', 'unknown-skill': '' },
      },
    }));
    vi.stubGlobal('window', {
      electron: { api: { fetch: fetchMock } },
    } as unknown as Window);
    // 预置已安装技能（部分带 nameZh → 不发请求；无 nameZh → 进待查批次）
    (skillService as unknown as { skills: unknown[] }).skills = [
      makeSkill({ id: 'time-management', name: 'time-management' }),
      makeSkill({ id: 'custom-zh', name: 'Custom Zh', nameZh: '定制中文' }),
      makeSkill({ id: 'unknown-skill', name: 'unknown-skill' }),
    ];
    await skillService.ensureDictTranslations();

    // 请求只覆盖无 nameZh 的技能（time-management + unknown-skill）
    const sentBody = JSON.parse(String((fetchMock.mock.calls[0] as any[])[0].body));
    expect(sentBody.texts).toContain('time-management');
    expect(sentBody.texts).toContain('unknown-skill');
    expect(sentBody.texts).not.toContain('Custom Zh');
    // 复合名同批会携带拆词单词（time-management → time/management）
    expect(sentBody.texts).toContain('time');
    expect(sentBody.texts).toContain('management');

    // 接口命中 → 副标题用接口译文；未命中保留 prettify 英文
    expect(skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'time-management', name: 'time-management' })).zh).toBe('时间管理');
    expect(skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'unknown-skill', name: 'unknown-skill' })).zh).toBeUndefined();
    expect(skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'unknown-skill', name: 'unknown-skill' })).en).toBe('Unknown Skill');
  });

  test('接口失败静默：不抛错，名字保持 prettify 英文', async () => {
    vi.stubGlobal('window', {
      electron: { api: { fetch: vi.fn(async () => ({ ok: false, status: 500, data: null })) } },
    } as unknown as Window);
    (skillService as unknown as { skills: unknown[] }).skills = [
      makeSkill({ id: 'zzq-skill', name: 'zzq-skill' }),
    ];
    await expect(skillService.ensureDictTranslations()).resolves.toBeUndefined();
    expect(skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'zzq-skill', name: 'zzq-skill' })).zh).toBeUndefined();
    expect(skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'zzq-skill', name: 'zzq-skill' })).en).toBe('Zzq Skill');
  });

  test('整串 miss：全部单词命中 → 拼接中文（web + search → 网页搜索）', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      data: {
        code: 0,
        msg: 'OK',
        data: { 'web-search': '', web: '网页', search: '搜索', 'unknown-skill': '', unknown: '' },
      },
    }));
    vi.stubGlobal('window', {
      electron: { api: { fetch: fetchMock } },
    } as unknown as Window);
    (skillService as unknown as { skills: unknown[] }).skills = [
      makeSkill({ id: 'web-search', name: 'web-search' }),
      makeSkill({ id: 'unknown-skill', name: 'unknown-skill' }),
    ];
    await skillService.ensureDictTranslations();

    // web + search 全命中 → 拼成整名中文；unknown 单词 miss → 不拼，保持 prettify
    expect(skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'web-search', name: 'web-search' })).zh).toBe('网页搜索');
    expect(skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'unknown-skill', name: 'unknown-skill' })).zh).toBeUndefined();
    expect(skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'unknown-skill', name: 'unknown-skill' })).en).toBe('Unknown Skill');
  });

  test('整串 miss 且仅部分词命中 → 拼回并保留分隔符（openai-whisper → Openai-耳语）', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      data: {
        code: 0,
        msg: 'OK',
        data: { 'openai-whisper': '', 'openai': '', 'whisper': '耳语' },
      },
    }));
    vi.stubGlobal('window', {
      electron: { api: { fetch: fetchMock } },
    } as unknown as Window);
    (skillService as unknown as { skills: unknown[] }).skills = [
      makeSkill({ id: 'openai-whisper', name: 'openai-whisper' }),
    ];
    await skillService.ensureDictTranslations();

    // openai 词典 miss prettify 成 Openai，whisper 命中耳语，- 原样保留
    expect(skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'openai-whisper', name: 'openai-whisper' })).zh).toBe('Openai-耳语');
  });

  test('整串直接 miss 且单词全命中也在同批请求中（不单独发第二轮）', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      data: { code: 0, msg: 'OK', data: { 'canvas-design': '', canvas: '画布', design: '设计' } },
    }));
    vi.stubGlobal('window', {
      electron: { api: { fetch: fetchMock } },
    } as unknown as Window);
    (skillService as unknown as { skills: unknown[] }).skills = [
      makeSkill({ id: 'canvas-design', name: 'canvas-design' }),
    ];
    await skillService.ensureDictTranslations();

    expect(fetchMock).toHaveBeenCalledTimes(1); // 一轮请求同时覆盖整串+单词
    expect(skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'canvas-design', name: 'canvas-design' })).zh).toBe('画布设计');
  });

  test('市场下发非中文 nameZh（如 "Nano PDF"）不挡离线词典 → pdf → PDF文档', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      data: { code: 0, msg: 'OK', data: { pdf: 'PDF文档' } },
    }));
    vi.stubGlobal('window', {
      electron: { api: { fetch: fetchMock } },
    } as unknown as Window);
    (skillService as unknown as { marketplaceCache: unknown }).marketplaceCache = {
      skills: [{ id: 'pdf', name: 'pdf', nameZh: 'Nano PDF' }],
      tags: [],
    };
    (skillService as unknown as { skills: unknown[] }).skills = [
      makeSkill({ id: 'pdf', name: 'pdf' }),
    ];
    await skillService.ensureDictTranslations();

    // 词典仍被查询（nameZh 非中文不视为已翻译）
    expect(fetchMock.mock.calls.length).toBeGreaterThan(0);
    expect(skillService.resolveInstalledSkillNameParts(makeSkill({ id: 'pdf', name: 'pdf' })).zh).toBe('PDF文档');
  });
});

describe('ensureLlmFallbackTranslations (通用大模型翻译兜底 /api/translate)', () => {
  const svc = skillService as unknown as {
    llmNameZhByKey: Map<string, string>;
    llmDescZhBySkillId: Map<string, string>;
    marketplaceCache: unknown;
    skills: unknown[];
  };

  /** 只 stub window.electron.api.fetch（市场 fetch 失败不影响兜底链路，由 loadMarketplaceSkills 内部吞掉）。 */
  function stubApiFetch(fetchMock: ReturnType<typeof vi.fn>) {
    vi.stubGlobal('window', { electron: { api: { fetch: fetchMock } } } as unknown as Window);
  }

  function translateCalls(fetchMock: ReturnType<typeof vi.fn>) {
    return fetchMock.mock.calls
      .map(call => (call[0] as { url?: string; body?: string }))
      .filter(call => String(call.url).includes('/api/translate'));
  }

  test('dict miss 的旧已装技能名 + 英文描述经 LLM 补齐，落到 resolve 链并通知重渲染', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue('test-token');
    // 按请求文本悟空返回，模拟真实接口（只回被请求的键）
    const fetchMock = vi.fn(async ({ url, body }: { url?: string; body?: string }) => {
      if (String(url).includes('/api/skills')) return { ok: true, status: 200, data: { code: 0, data: {} } };
      const texts = JSON.parse(String(body)).texts as string[];
      const data: Record<string, string> = {};
      for (const t of texts) {
        if (t === 'glacier') data.glacier = '冰川';
        else if (t === 'note') data.note = '笔记';
        else if (t === 'Take quick notes in meetings') data[t] = '在会议中快速记笔记';
      }
      return { ok: true, status: 200, data: { code: 200, message: '操作成功', data } };
    });
    stubApiFetch(fetchMock);
    svc.skills = [
      makeSkill({ id: 'glacier-note', name: 'glacier-note', description: 'Take quick notes in meetings' }),
    ];
    const rerender = vi.fn();
    skillService.onNameTranslationsUpdated(rerender);
    await skillService.ensureLlmFallbackTranslations();

    // 描述走整串批；带 - 的名字拆词、每个 token 各占一次独立请求；全程 targetLang zh + Bearer token
    const calls = translateCalls(fetchMock);
    expect(calls).toHaveLength(3);
    const requestedTimes = calls.map(call => JSON.parse(call.body!).texts);
    expect(requestedTimes).toEqual(expect.arrayContaining([['glacier'], ['note'], ['Take quick notes in meetings']]));
    expect(requestedTimes.flat()).not.toContain('glacier-note');
    for (const call of calls) {
      const sentBody = JSON.parse(call.body!);
      expect(sentBody.targetLang).toBe('zh');
      expect(sentBody.texts.length).toBeLessThanOrEqual(20);
    }
    const headers = (fetchMock.mock.calls[0] as any[])[0].headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-token');

    // 名字 zh 落地 resolve 链（拆词拼回 冰川+笔记）；详情走 LLM 译文；订阅者收到重渲染通知
    expect(svc.llmNameZhByKey.get('glaciernote')).toBe('冰川笔记');
    expect(resolveInstalledSkillNameParts(makeSkill({ id: 'glacier-note', name: 'glacier-note' })).zh).toBe('冰川笔记');
    expect(skillService.getLocalizedSkillDescription('glacier-note', 'glacier-note', 'Take quick notes in meetings', undefined)).toBe('在会议中快速记笔记');
    expect(rerender).toHaveBeenCalled();
  });

  test('未登录（无 token）静默跳过，不调 /api/translate', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue(null);
    const fetchMock = vi.fn();
    stubApiFetch(fetchMock);
    svc.skills = [makeSkill({ id: 'legacy-x', name: 'legacy-x' })];
    await skillService.ensureLlmFallbackTranslations();
    expect(translateCalls(fetchMock)).toHaveLength(0);
  });

  test('后端失败 code（LLM 全挂）不写缓存：名保持 prettify、描述保持原文', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue('test-token');
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      data: { code: 400, message: '翻译服务暂时不可用，请稍后重试', data: null },
    }));
    stubApiFetch(fetchMock);
    svc.skills = [makeSkill({ id: 'legacy-x', name: 'legacy-x', description: 'An english description that misses the offline dict' })];
    await skillService.ensureLlmFallbackTranslations();
    expect(svc.llmNameZhByKey.size).toBe(0);
    expect(svc.llmDescZhBySkillId.size).toBe(0);
    const parts = resolveInstalledSkillNameParts(makeSkill({ id: 'legacy-x', name: 'legacy-x' }));
    expect(parts.zh).toBeUndefined();
    expect(parts.en).toBe('Legacy X');
  });

  test('已有 nameZh / 已有 LLM 缓存的名字和详情不再重复提交', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue('test-token');
    svc.llmNameZhByKey.set('alreadyhandled', '已处理');
    svc.llmDescZhBySkillId.set('has-desc-zh', '已有中文描述');
    const fetchMock = vi.fn();
    stubApiFetch(fetchMock);
    svc.skills = [
      makeSkill({ id: 'already-handled', name: 'already-handled' }),
      makeSkill({ id: 'legacy-zh', name: 'Legacy Zh', nameZh: '存量中文' }),
      makeSkill({ id: 'has-desc-zh', name: 'Has Desc', nameZh: '有名翻译', description: 'english desc' }),
    ];
    await skillService.ensureLlmFallbackTranslations();
    expect(translateCalls(fetchMock)).toHaveLength(0);
  });

  // 2026-12-07（测试机 1.2.2：待处理卡片的描述变成整段英文）：改动前写出的存量提案 `goal`
  // 是英文，卡片原样显示。这里把它们送 /api/translate 补译，按提案 id 缓存。
  test('ensureGoalTranslations：英文 goal 补译并按提案 id 缓存；中文 / 已译的不重复提交', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue('test-token');
    const englishGoal = 'Add the table-border recovery observed when the user rejected a document.';
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      data: {
        code: 200,
        data: { [englishGoal]: '补上表格边框恢复步骤：用户因文档没有表格边框退回成稿之后。' },
      },
    }));
    stubApiFetch(fetchMock);
    const rerender = vi.fn();
    skillService.onNameTranslationsUpdated(rerender);

    await skillService.ensureGoalTranslations([
      { id: 'p-english', goal: englishGoal },
      { id: 'p-chinese', goal: '交付前强制跑几何校验。' },
      { id: 'p-blank', goal: '   ' },
    ]);

    expect(translateCalls(fetchMock)).toHaveLength(1);
    expect(JSON.parse(translateCalls(fetchMock)[0].body!)).toEqual({
      texts: [englishGoal],
      targetLang: 'zh',
    });
    expect(skillService.getGoalZh('p-english')).toBe(
      '补上表格边框恢复步骤：用户因文档没有表格边框退回成稿之后。',
    );
    expect(skillService.getGoalZh('p-chinese')).toBeUndefined();
    expect(rerender).toHaveBeenCalledTimes(1);

    // 已有译文：不再提交。
    await skillService.ensureGoalTranslations([{ id: 'p-english', goal: englishGoal }]);
    expect(translateCalls(fetchMock)).toHaveLength(1);
  });

  // 2026-12-08（测试机 1.2.3：同一条待处理提案的描述几次进出工坊后文案不一样）：
  // `ensureGoalTranslations` 只在请求**成功返回后**才登记译文，而工坊页每次读到提案详情
  // （挂载 / 弹窗预读 / 8 秒补读 / 切标签重挂）都会调它一次 ⇒ 同一句英文在上一发还没回来
  // 时又被提交，机器翻译每次措辞不同，卡片跟着最后一次译文变。
  // 现场：09:21:41~09:22:32 同一句 goal 提交 6 次、返回 3 次、三版中文各不相同。
  // 口径（算法，霍佳彤转述）：版本号不变的提案，描述不建议每次不同。
  test('ensureGoalTranslations：上一发还在途时不重复提交，后到的调用复用同一份译文', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue('test-token');
    const englishGoal = 'Add the table-border recovery observed when the user rejected a document.';
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fetchMock = vi.fn(async () => {
      await gate;
      return {
        ok: true,
        status: 200,
        data: { code: 200, data: { [englishGoal]: '补上表格边框恢复步骤。' } },
      };
    });
    stubApiFetch(fetchMock);

    const first = skillService.ensureGoalTranslations([{ id: 'p-in-flight', goal: englishGoal }]);
    // 第一发还挂在接口上，此时又读到一次详情。
    const second = skillService.ensureGoalTranslations([{ id: 'p-in-flight', goal: englishGoal }]);
    release();
    await Promise.all([first, second]);

    expect(translateCalls(fetchMock)).toHaveLength(1);
    expect(skillService.getGoalZh('p-in-flight')).toBe('补上表格边框恢复步骤。');
  });

  // 口径的另一半：版本号变了，描述才跟着变。「修改」提案后版本号 +1 但提案 id 不变、`goal`
  // 原文变了 —— 此时必须重译，不能把旧版本的译文挂到新版本上。
  test('ensureGoalTranslations：同一提案的 goal 原文变了（修改后版本号 +1）会重新翻译', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue('test-token');
    const goalV1 = 'Add the table-border recovery observed when the user rejected a document.';
    const goalV2 = 'Add the table-border recovery and keep header rows on every page.';
    const fetchMock = vi.fn(async (init: { body: string }) => {
      const text = (JSON.parse(init.body) as { texts: string[] }).texts[0];
      return { ok: true, status: 200, data: { code: 200, data: { [text]: `译文：${text.length}` } } };
    });
    stubApiFetch(fetchMock);

    await skillService.ensureGoalTranslations([{ id: 'p-same-id', goal: goalV1 }]);
    const v1Zh = skillService.getGoalZh('p-same-id');
    expect(v1Zh).toBeTruthy();

    // 版本号没变：原文相同，不再提交、译文不变。
    await skillService.ensureGoalTranslations([{ id: 'p-same-id', goal: goalV1 }]);
    expect(translateCalls(fetchMock)).toHaveLength(1);
    expect(skillService.getGoalZh('p-same-id')).toBe(v1Zh);

    // 版本号变了：原文不同，重新翻译并换成新译文。
    await skillService.ensureGoalTranslations([{ id: 'p-same-id', goal: goalV2 }]);
    expect(translateCalls(fetchMock)).toHaveLength(2);
    expect(JSON.parse(translateCalls(fetchMock)[1].body!).texts).toEqual([goalV2]);
    expect(skillService.getGoalZh('p-same-id')).not.toBe(v1Zh);
    expect(skillService.getGoalZh('p-same-id')).toBe(`译文：${goalV2.length}`);
  });

  // 「每次翻译前先判断，翻过的不要重复翻译」（2026-12-08 用户）：译文落地后，之后每一次
  // 调用都必须直接命中缓存 —— 不发请求，也不改文案。这里连续模拟 5 次进出工坊。
  test('ensureGoalTranslations：已有译文后重复调用不再发请求，文案保持不变', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue('test-token');
    const englishGoal = 'Add the table-border recovery observed when the user rejected a document.';
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      return { ok: true, status: 200, data: { code: 200, data: { [englishGoal]: `第 ${calls} 版译文` } } };
    });
    stubApiFetch(fetchMock);

    await skillService.ensureGoalTranslations([{ id: 'p-stable', goal: englishGoal }]);
    const first = skillService.getGoalZh('p-stable');
    expect(first).toBe('第 1 版译文');

    for (let round = 0; round < 5; round += 1) {
      await skillService.ensureGoalTranslations([{ id: 'p-stable', goal: englishGoal }]);
    }
    expect(translateCalls(fetchMock)).toHaveLength(1);
    expect(skillService.getGoalZh('p-stable')).toBe(first);
  });

  test('ensureGoalTranslations：同一批里同一个提案出现两次只提交一次', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue('test-token');
    const englishGoal = 'Add the table-border recovery observed when the user rejected a document.';
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      data: { code: 200, data: { [englishGoal]: '补上表格边框恢复步骤。' } },
    }));
    stubApiFetch(fetchMock);

    await skillService.ensureGoalTranslations([
      { id: 'p-dup', goal: englishGoal },
      { id: 'p-dup', goal: englishGoal },
    ]);

    expect(translateCalls(fetchMock)).toHaveLength(1);
    expect(JSON.parse(translateCalls(fetchMock)[0].body!).texts).toEqual([englishGoal]);
  });

  // 在途去重不能把失败「粘住」：这一发没翻出中文（或接口失败）后，下次读到详情还要能重试。
  test('ensureGoalTranslations：在途的一发没翻出中文时，后续调用仍可重试', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue('test-token');
    const englishGoal = 'Add the table-border recovery observed when the user rejected a document.';
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, data: { code: 200, data: { [englishGoal]: englishGoal } } })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { code: 200, data: { [englishGoal]: '补上表格边框恢复步骤。' } },
      });
    stubApiFetch(fetchMock);

    await skillService.ensureGoalTranslations([{ id: 'p-retry', goal: englishGoal }]);
    expect(skillService.getGoalZh('p-retry')).toBeUndefined();

    await skillService.ensureGoalTranslations([{ id: 'p-retry', goal: englishGoal }]);
    expect(translateCalls(fetchMock)).toHaveLength(2);
    expect(skillService.getGoalZh('p-retry')).toBe('补上表格边框恢复步骤。');
  });

  test('ensureGoalTranslations：未登录不调接口；接口未翻出中文不冒充译文', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue(null);
    const fetchMock = vi.fn();
    stubApiFetch(fetchMock);
    await skillService.ensureGoalTranslations([{ id: 'p-x', goal: 'English only.' }]);
    expect(translateCalls(fetchMock)).toHaveLength(0);

    vi.mocked(authService.getAccessToken).mockReturnValue('test-token');
    stubApiFetch(vi.fn(async () => ({
      ok: true,
      status: 200,
      data: { code: 200, data: { 'English only.': 'English only.' } },
    })));
    await skillService.ensureGoalTranslations([{ id: 'p-x', goal: 'English only.' }]);
    expect(skillService.getGoalZh('p-x')).toBeUndefined();
  });

  test('超过 20 条按每批 20 条分批提交（无标点名字走整串批次）', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue('test-token');
    const results: Record<string, string> = {};
    for (let i = 0; i < 30; i++) results[`skill${i}`] = `技能${i}`;
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      data: { code: 200, message: '操作成功', data: results },
    }));
    stubApiFetch(fetchMock);
    // skill-0 这类带 - 的名字会走「拆词独立请求」，这里用无标点名专门验证整串分批
    svc.skills = Array.from({ length: 30 }, (_, i) => makeSkill({ id: `skill${i}`, name: `skill${i}` }));
    await skillService.ensureLlmFallbackTranslations();
    const calls = translateCalls(fetchMock);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      const body = JSON.parse(call.body!);
      expect(body.texts.length).toBeLessThanOrEqual(20);
    }
    expect(svc.llmNameZhByKey.size).toBe(30);
  });

  test('整串是品牌（无中文）→ 拆词各自独立请求翻译再拼回，原分隔符保留（openai-whisper → OpenAI-语音转写）', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue('test-token');
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      data: {
        code: 200,
        message: '操作成功',
        data: {
          'openai-whisper': 'OpenAI Whisper', // 整串品牌保留，无中文
          'openai': 'OpenAI',
          'whisper': '语音转写',
        },
      },
    }));
    stubApiFetch(fetchMock);
    svc.skills = [makeSkill({ id: 'openai-whisper', name: 'openai-whisper', description: '' })];
    await skillService.ensureLlmFallbackTranslations();

    // 带标点复合名整串不送，拆词 token 各占一次独立请求（不混批）
    const calls = translateCalls(fetchMock);
    expect(calls).toHaveLength(2);
    const requestedTexts = calls.map(call => JSON.parse(call.body!).texts);
    expect(requestedTexts).toEqual(expect.arrayContaining([['openai'], ['whisper']]));
    expect(requestedTexts.flat()).not.toContain('openai-whisper');

    // 整串没翻，拆词拼回成含中文的整名，分隔符 - 原样恢复
    expect(svc.llmNameZhByKey.get('openaiwhisper')).toBe('OpenAI-语音转写');
    expect(resolveInstalledSkillNameParts(makeSkill({ id: 'openai-whisper', name: 'openai-whisper' })).zh).toBe('OpenAI-语音转写');
  });

  test('拆词也都没中文 → 不拼，保持 prettify 英文', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue('test-token');
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      data: { code: 200, message: '操作成功', data: { 'brand-one': 'Brand One', 'brand': 'Brand', 'one': 'One' } },
    }));
    stubApiFetch(fetchMock);
    svc.skills = [makeSkill({ id: 'brand-one', name: 'brand-one' })];
    await skillService.ensureLlmFallbackTranslations();
    expect(svc.llmNameZhByKey.size).toBe(0);
    const parts = resolveInstalledSkillNameParts(makeSkill({ id: 'brand-one', name: 'brand-one' }));
    expect(parts.zh).toBeUndefined();
    expect(parts.en).toBe('Brand One');
  });

  test('LLM 整串与拆词都保品牌 → 词典词级译文拼回、分隔符保留（openai-whisper → Openai-耳语）', async () => {
    vi.mocked(authService.getAccessToken).mockReturnValue('test-token');
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      data: {
        code: 200,
        message: '操作成功',
        data: {
          'openai-whisper': 'openai-whisper', // 整串品牌保留
          'openai': 'openai', // 小写品牌保留
          'whisper': 'whisper', // 同批紧邻 openai，被模型一起保品牌
        },
      },
    }));
    stubApiFetch(fetchMock);
    // 离线词典词级已有 whisper → 耳语：抵消 LLM 的过度品牌保留
    (svc as unknown as { dictZhByWord: Map<string, string> }).dictZhByWord.set('whisper', '耳语');
    svc.skills = [makeSkill({ id: 'openai-whisper', name: 'openai-whisper', description: '' })];
    await skillService.ensureLlmFallbackTranslations();

    expect(svc.llmNameZhByKey.get('openaiwhisper')).toBe('Openai-耳语');
    expect(resolveInstalledSkillNameParts(makeSkill({ id: 'openai-whisper', name: 'openai-whisper' })).zh).toBe('Openai-耳语');
  });
});

describe('isClassNameLike', () => {
  test('detects multi-token tailwind class strings', () => {
    expect(isClassNameLike('text-sm font-medium text-foreground truncate')).toBe(true);
    expect(isClassNameLike('flex items-center justify-between gap-2')).toBe(true);
    expect(isClassNameLike('bg-black rounded-lg')).toBe(true);
    expect(isClassNameLike('w-4 h-4 rounded-full')).toBe(true);
  });

  test('rejects natural language and single tokens', () => {
    expect(isClassNameLike('Edge TTS')).toBe(false);
    expect(isClassNameLike('Figma')).toBe(false);
    expect(isClassNameLike('Canvas Design 画布')).toBe(false);
    expect(isClassNameLike('text-sm')).toBe(false);
    expect(isClassNameLike('OpenAI Whisper Transcription')).toBe(false);
  });
});

// 注意：skillService 是模块单例，runtimeTranslationListeners 订阅在服务调用时生成。
describe('SKILL.md 自带的 nameZh / descriptionZh 直达（跳过全部翻译链路）', () => {
  test('nameZh / descriptionZh 直达，跳过全部翻译链路', () => {
    const named = makeSkill({ id: 'crm-hub', name: 'CRM Hub', nameZh: '客户管理' });
    expect(skillService.resolveInstalledSkillNameParts(named).zh).toBe('客户管理');
    expect(skillService.getLocalizedSkillDescription(
      'crm-hub', 'CRM Hub', 'en-fallback', '客户关系管理助手',
    )).toBe('客户关系管理助手');
    // 空/纯英文的 descriptionZh 不拦截，走市场缓存 / 原文兜底（本地不再翻译）
    expect(skillService.getLocalizedSkillDescription(
      'crm-hub', 'CRM Hub', 'zyxwvutsrqpon', 'still english',
    )).toBe('zyxwvutsrqpon');
  });
});

// 放最后：会走到 service parts（触发缓存首次加载），必须在「预置缓存种子」用例之后。
describe('name sync helpers (server-translate only)', () => {
  function makeMarket(id: string, name: string, nameZh?: string) {
    return {
      id,
      name,
      nameZh,
      description: { en: '', zh: '' },
      url: '',
      version: '1.0',
      source: { from: 'Github', url: '' },
    };
  }

  test('market sync: chinese nameZh wins directly', () => {
    expect(resolveMarketplaceSkillNameSync(makeMarket('x', 'nano-pdf', '纳米文档') as never)).toBe('纳米文档');
  });

  test('market sync: no nameZh → raw name (后端已兜底，前端不再 prettify)', () => {
    expect(resolveMarketplaceSkillNameSync(makeMarket('nano-pdf', 'nano-pdf') as never)).toBe('nano-pdf');
  });

  test('market sync: english-slug nameZh is treated as miss → raw name (后端已兜底)', () => {
    expect(resolveMarketplaceSkillNameSync(makeMarket('nano-pdf', 'nano-pdf', 'nano-pdf') as never)).toBe('nano-pdf');
  });

  test('installed sync: same fallback as installed parts', () => {
    expect(resolveInstalledSkillNameSync({ id: 'xlsx', name: 'xlsx' })).toBe('Xlsx');
    expect(resolveInstalledSkillNameSync({ id: 'y', name: 'Email Sender' })).toBe('Email Sender');
  });
});

describe('descriptions (server-translate only, offline whole-sentence fallback)', () => {
  function seedMarketDesc(map: Map<string, { en: string; zh: string }>) {
    (skillService as unknown as { marketplaceSkillDescriptions: Map<string, unknown> })
      .marketplaceSkillDescriptions = map;
  }

  test('display layer keeps CSS-class junk descriptions as-is', () => {
    const junk = 'text-xs text-secondary line-clamp-2 mb-3';
    expect(skillService.getLocalizedSkillDescription('junk-id', 'junk', junk)).toBe(junk);
    expect(skillService.getMarketplaceSkillLocalizedDescription({
      id: 'junk-mkt', name: 'junk', description: { en: 'd', zh: junk },
    } as never)).toBe(junk);
  });

  test('market description zh used directly (后端已翻译)', () => {
    seedMarketDesc(new Map([['zephyr-quill', { en: 'desc', zh: '模拟技能中文描述' }]]));
    const zh = skillService.getLocalizedSkillDescription('zephyr-quill', 'Zephyr Quill', 'skipped');
    expect(zh).toContain('模拟技能中文描述');
    expect(skillService.getMarketplaceSkillLocalizedDescription({
      id: 'zephyr-quill', name: 'Zephyr Quill', description: { en: 'd', zh: '模拟技能中文描述' },
    } as never)).toBe('模拟技能中文描述');
  });

  test('no market/kit description → 展示原文，不再词级拆译', () => {
    const fallback = 'Check text readability and provide optimization suggestions for your content';
    const zh = skillService.getLocalizedSkillDescription('readability-check', 'Readability Check', fallback);
    expect(zh).toBe(fallback);
  });

  test('word-level sync helper passes original through', () => {
    const junk = 'text-xs text-secondary line-clamp-2 mb-3';
    expect(resolveMarketplaceSkillDescriptionSync(junk)).toBe(junk);
    expect(resolveMarketplaceSkillDescriptionSync('Plain English Desc')).toBe('Plain English Desc');
  });
});
describe('isUsableSourceUrl', () => {
  // 2026-10-28：测试环境 marketplace 对内置技能下发 url="0"，只判非空会把占位值放行，
  // 卡片长出「更新」，点下去主进程把 "0" 当 npm 包名去 npm pack 一个空壳包，
  // 最后报「来源中未找到 SKILL.md」。判空必须与主进程 isPlaceholderSource 保持一致。
  test('服务端占位值一律视为不可用', () => {
    for (const value of ['0', ' 0 ', '-', 'none', 'NONE', 'null', 'undefined', '', '   ']) {
      expect(isUsableSourceUrl(value)).toBe(false);
    }
  });

  test('非字符串一律视为不可用', () => {
    for (const value of [undefined, null, 0, false, {}, []]) {
      expect(isUsableSourceUrl(value)).toBe(false);
    }
  });

  test('真实来源照常放行', () => {
    for (const value of [
      'https://example.com/skill.zip',
      'owner/repo',
      '@scope/pkg',
      'npm-package',
      '10',
    ]) {
      expect(isUsableSourceUrl(value)).toBe(true);
    }
  });
});

describe('isHiddenCSkill', () => {
  // 2026-11-24 用户机现场（macOS / test 渠道）：市场卡片 openpods-personal-api 显示
  // 「安装」，点下去主进程判重命中 already-installed 弹「该技能已安装」，已安装列表
  // 却看不到 —— 落地 key youdaoopenpods 被「youdao」关键词隐藏，市场条目
  // （id=openpods-personal-api / name=openpods）两头都躲过了当时的过滤。拍板：
  // 市场卡片一并隐藏，id + openpods 名字关键词双路匹配，两侧口径对齐。
  test('有道 OpenPods 市场条目与落地技能都隐藏', () => {
    // 市场卡片：id 命中 HIDDEN_C_SKILL_IDS
    expect(isHiddenCSkill('openpods-personal-api', 'openpods', '有道OpenPods')).toBe(true);
    // 市场卡片（缺 nameZh / 英文展示名）：openpods 关键词兜底
    expect(isHiddenCSkill('openpods-personal-api', 'openpods')).toBe(true);
    expect(isHiddenCSkill('some-other-id', 'OpenPods Personal')).toBe(true);
    // 已安装落地条目：frontmatter name YoudaoOpenPods → youdaoopenpods
    expect(isHiddenCSkill('youdaoopenpods', 'YoudaoOpenPods')).toBe(true);
  });

  test('无辜技能不误伤（不含 youdao/openpods 字样）', () => {
    expect(isHiddenCSkill('docx', 'docx')).toBe(false);
    expect(isHiddenCSkill('web-search', 'Web Search')).toBe(false);
    expect(isHiddenCSkill('notepads-pro', 'Notepads Pro')).toBe(false);
    expect(isHiddenCSkill('openai-whisper', 'OpenAI Whisper')).toBe(false);
  });
});

describe('isYoudaoMarketplaceSkill / isYoudaoImportSource（有道来源过滤）', () => {
  // 【2026-12-08 用户口径】「只要是 youdao 安装、搜索，都要做过滤」，范围是「只要包含 youdao」。
  // 参与判定：下载地址 url，以及来源信息 source.from / source.url / source.author，任一命中即算。
  // 技能名与描述不参与（那是技能内容）。
  const base: MarketplaceSkill = { id: 'some-skill', name: 'Some Skill', description: '', url: '', version: '1.0.0', source: { from: '', url: '' } };

  test('来源的 from / url / author 任一字段包含 youdao 即过滤（不分大小写）', () => {
    expect(isYoudaoMarketplaceSkill({ ...base, source: { from: 'youdao', url: '' } })).toBe(true);
    expect(isYoudaoMarketplaceSkill({ ...base, source: { from: 'netease-youdao', url: '' } })).toBe(true);
    expect(isYoudaoMarketplaceSkill({ ...base, source: { from: 'Github', url: 'https://youdao.example.com/a.zip' } })).toBe(true);
    expect(isYoudaoMarketplaceSkill({ ...base, source: { from: 'Github', url: '', author: 'Youdao Team' } })).toBe(true);
    expect(isYoudaoMarketplaceSkill({ ...base, source: { from: 'GITHUB', url: '', author: 'youdaonote' } })).toBe(true);
  });

  test('下载地址包含 youdao 即过滤——这是「是不是 youdao 下载的」最直接的依据', () => {
    expect(isYoudaoMarketplaceSkill({ ...base, url: 'https://youdao.example.com/skill.zip', source: { from: 'Github', url: 'https://github.com/a/b' } })).toBe(true);
    expect(isYoudaoMarketplaceSkill({ ...base, url: 'https://cdn.YOUDAO.com/skill.zip', source: { from: 'Github', url: 'https://github.com/a/b' } })).toBe(true);
    // 来源信息完全缺失、只有下载地址时，也照样能拦住
    expect(isYoudaoMarketplaceSkill({ url: 'https://youdao.example.com/skill.zip' })).toBe(true);
  });

  test('下载地址与来源都不含 youdao 的技能不过滤——名字、描述不参与判定', () => {
    // 名字/描述里提到有道不算：那是技能内容，按内容过滤会误伤无关技能
    const mentionsYoudaoInContent: MarketplaceSkill = { ...base, name: 'Youdao Note Helper', description: '有道云笔记导出', url: 'https://example.com/a.zip', source: { from: 'Github', url: 'https://github.com/a/b' } };
    expect(isYoudaoMarketplaceSkill(mentionsYoudaoInContent)).toBe(false);
    // 下载地址与来源里都没有 youdao 字样：不过滤
    const noYoudaoAnywhere: MarketplaceSkill = { ...base, url: 'https://ydschool-video.nosdn.127.net/skill.zip', source: { from: 'Github', url: 'https://github.com/a/b' } };
    expect(isYoudaoMarketplaceSkill(noYoudaoAnywhere)).toBe(false);
    expect(isYoudaoMarketplaceSkill({ ...base, source: { from: 'Github', url: 'https://github.com/openai/whisper' } })).toBe(false);
  });

  test('下载地址与来源信息都缺失时不误判', () => {
    expect(isYoudaoMarketplaceSkill({ source: undefined })).toBe(false);
    expect(isYoudaoMarketplaceSkill({})).toBe(false);
    expect(isYoudaoMarketplaceSkill({ ...base, source: { from: '', url: '' } })).toBe(false);
  });

  test('手动导入的来源地址包含 youdao 即拦截', () => {
    expect(isYoudaoImportSource('https://github.com/youdao/foo')).toBe(true);
    expect(isYoudaoImportSource('https://YD-YOUDAO.example.com/skill.zip')).toBe(true);
    expect(isYoudaoImportSource('https://github.com/openai/whisper')).toBe(false);
    expect(isYoudaoImportSource('')).toBe(false);
  });

  // 入口过滤：技能市场（列表/搜索/安装）与数字员工的技能列表都读 fetchMarketplaceSkills
  // 这一份缓存。后端提醒「两处来源一致要同步过滤」——在这一处过滤，两边拿到的就是同一份。
  test('fetchMarketplaceSkills 取回的列表不含有道的技能（按来源信息或下载地址）', async () => {
    const market = [
      { id: 'plain-skill', name: 'Plain Skill', description: '', url: 'https://example.com/a.zip', version: '1.0.0', source: { from: 'Github', url: 'https://github.com/a/plain-skill' } },
      { id: 'youdao-openpods', name: 'OpenPods', description: '', url: 'https://example.com/b.zip', version: '1.0.0', source: { from: 'netease-youdao', url: 'https://github.com/youdao/openpods' } },
      { id: 'youdao-author', name: 'Note Sync', description: '', url: 'https://example.com/c.zip', version: '1.0.0', source: { from: 'Github', url: 'https://github.com/a/note-sync', author: 'Youdao' } },
      // 来源信息看起来是普通 GitHub，但安装包从 youdao 的地址下载
      { id: 'youdao-download', name: 'Downloaded From Youdao', description: '', url: 'https://youdao-cdn.example.com/d.zip', version: '1.0.0', source: { from: 'Github', url: 'https://github.com/a/d' } },
    ];
    const fetchMarketplace = vi.fn(async () => ({
      success: true,
      data: JSON.stringify({ data: { marketplace: market, marketTags: [] } }),
    }));
    vi.stubGlobal('window', { electron: { skills: { fetchMarketplace } } } as unknown as Window);

    const result = await skillService.fetchMarketplaceSkills(true);

    expect(result.skills.map(skill => skill.id)).toEqual(['plain-skill']);
  });
});
