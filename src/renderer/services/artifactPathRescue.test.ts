import { describe, expect, test } from 'vitest';

import {
  buildCandidateFromLinkText,
  buildFallbackCandidatesForLocalLink,
  buildLocalFileRescueIndex,
  collectRescueSourcePaths,
  createLocalFileRescueByLinkTextResolver,
  createLocalFileRescueResolver,
  getArtifactBasenameKey,
  parseWrittenPathReceipts,
  rescueLocalFilePath,
  rescueLocalFilePathByLinkText,
} from './artifactPathRescue';

/**
 * 现场（2026-11-04 会话 0969db78）：模型把
 * `/Volumes/WORK/产品/龙虾/商业化助手/NextWork案例贡献任务榜_2026-11-04.html`
 * 手写 percent-encode 成了 `/Volumes/WORK/产品/%E8%9E%83%E8%9F%B9/…`（解出来是「螃蟹」），
 * 文件真实存在，链接却指向不存在的兄弟目录。这组用例钉住「按 basename 拉回真实路径」。
 */
const REAL_DIR = '/Volumes/WORK/产品/龙虾/商业化助手';
const REAL_FILE = `${REAL_DIR}/NextWork案例贡献任务榜_2026-11-04.html`;
const WRONG_DIR = '/Volumes/WORK/产品/螃蟹/商业化助手';
const WRONG_FILE = `${WRONG_DIR}/NextWork案例贡献任务榜_2026-11-04.html`;

describe('getArtifactBasenameKey', () => {
  test('取 basename 并统一小写，兼容 Windows 反斜杠与尾斜杠', () => {
    expect(getArtifactBasenameKey('/a/b/Report.HTML')).toBe('report.html');
    expect(getArtifactBasenameKey('C:\\a\\b\\Report.HTML')).toBe('report.html');
    expect(getArtifactBasenameKey('/a/b/dir/')).toBe('dir');
  });
});

describe('buildLocalFileRescueIndex / rescueLocalFilePath', () => {
  test('目录被编错时按文件名拉回真实落盘路径', () => {
    const index = buildLocalFileRescueIndex([REAL_FILE]);
    expect(rescueLocalFilePath(index, WRONG_FILE)).toBe(REAL_FILE);
  });

  test('路径本来就对时不做无谓改写', () => {
    const index = buildLocalFileRescueIndex([REAL_FILE]);
    expect(rescueLocalFilePath(index, REAL_FILE)).toBeNull();
  });

  test('文件名对不上时返回 null —— 不猜', () => {
    const index = buildLocalFileRescueIndex([REAL_FILE]);
    expect(rescueLocalFilePath(index, `${WRONG_DIR}/另一个报告.html`)).toBeNull();
  });

  test('同名文件出现在两个不同目录时整条作废，避免把用户带到另一份文件', () => {
    const index = buildLocalFileRescueIndex([
      '/a/report.html',
      '/b/report.html',
    ]);
    expect(index.size).toBe(0);
    expect(rescueLocalFilePath(index, '/c/report.html')).toBeNull();
  });

  test('同一路径重复出现不算歧义', () => {
    const index = buildLocalFileRescueIndex([
      '/a/report.html',
      '/a/report.html',
      '/a/Report.html',
    ]);
    expect(rescueLocalFilePath(index, '/c/report.html')).toBe('/a/report.html');
  });

  test('空索引与空路径都安全返回 null', () => {
    const index = buildLocalFileRescueIndex([]);
    expect(rescueLocalFilePath(index, WRONG_FILE)).toBeNull();
    expect(rescueLocalFilePath(buildLocalFileRescueIndex([REAL_FILE]), '  ')).toBeNull();
  });

  test('createLocalFileRescueResolver 是同一套判据的便捷封装', () => {
    const resolve = createLocalFileRescueResolver([REAL_FILE]);
    expect(resolve(WRONG_FILE)).toBe(REAL_FILE);
    expect(resolve(REAL_FILE)).toBeNull();
  });
});

/**
 * 现场（2026-12-07 会话 2a237ed5，Win 测试机，1.2.2）：edge-tts 技能脚本生成了
 * `E:\TWT\zhuomianxiazai\待删\跑步歌单.mp3`，模型手写链接
 * `[跑步歌单.mp3](E:/TWT/zhuomianxiazai/%E4%BC%8D%E4%B8%89/%E7%AD%89%E8%B7%B9%E5%B9%B4%E7%AD%89)`，
 * href 解出来是 `…/伍三/等跹年等` —— 目录和文件名的编码全错了（连扩展名都丢了）。
 * 用户点了 5 次全是「文件不存在」。这组用例钉住「按链接文字的文件名去可信索引里找」。
 */
const TTS_DIR = 'E:/TWT/zhuomianxiazai/待删';
const TTS_REAL_FILE = `${TTS_DIR}/跑步歌单.mp3`;
const TTS_LINK_TEXT = '跑步歌单.mp3';
const TTS_WRONG_HREF = decodeURIComponent(
  'E:/TWT/zhuomianxiazai/%E4%BC%8D%E4%B8%89/%E7%AD%89%E8%B7%B9%E5%B9%B4%E7%AD%89',
);
const TTS_RECEIPT = [
  'Converting text to speech...',
  '  Text: 跑步歌单推荐。第一段，热身起跑：Shape of You…',
  '  Voice: zh-CN-XiaoxiaoNeural',
  '  Rate: -5%',
  '',
  `✓ Audio saved to: ${TTS_REAL_FILE}`,
  '✓ File size: 205920 bytes',
].join('\n');

describe('rescueLocalFilePathByLinkText', () => {
  test('1207 现场：目录和文件名的编码都写坏时，按链接文字拉回真实文件', () => {
    // 前提：旧的按 href 文件名查的那条路对这个形态确实无能为力（钉住现场判据）。
    expect(TTS_WRONG_HREF).toBe('E:/TWT/zhuomianxiazai/伍三/等跹年等');
    const index = buildLocalFileRescueIndex([TTS_REAL_FILE]);
    expect(rescueLocalFilePath(index, TTS_WRONG_HREF)).toBeNull();

    expect(rescueLocalFilePathByLinkText(index, TTS_WRONG_HREF, TTS_LINK_TEXT)).toBe(TTS_REAL_FILE);
  });

  test('回执里的真实路径能进索引：edge-tts 的「✓ Audio saved to:」', () => {
    expect(parseWrittenPathReceipts(TTS_RECEIPT)).toEqual([TTS_REAL_FILE]);
  });

  test('Windows 反斜杠路径同样能查到（工具回执在 Windows 上就是这种写法）', () => {
    const index = buildLocalFileRescueIndex(['E:\\TWT\\zhuomianxiazai\\待删\\跑步歌单.mp3']);
    expect(rescueLocalFilePathByLinkText(index, TTS_WRONG_HREF, TTS_LINK_TEXT))
      .toBe('E:\\TWT\\zhuomianxiazai\\待删\\跑步歌单.mp3');
  });

  test('链接文字带引号/反引号/空白杂质时照样命中', () => {
    const index = buildLocalFileRescueIndex([TTS_REAL_FILE]);
    expect(rescueLocalFilePathByLinkText(index, TTS_WRONG_HREF, '  `跑步歌单.mp3` ')).toBe(TTS_REAL_FILE);
    expect(rescueLocalFilePathByLinkText(index, TTS_WRONG_HREF, '“跑步歌单.mp3”')).toBe(TTS_REAL_FILE);
  });

  test('链接文字对不上索引里的文件名时返回 null —— 不猜', () => {
    const index = buildLocalFileRescueIndex([TTS_REAL_FILE]);
    expect(rescueLocalFilePathByLinkText(index, TTS_WRONG_HREF, '跑步歌单.wav')).toBeNull();
    expect(rescueLocalFilePathByLinkText(index, TTS_WRONG_HREF, '点击这里')).toBeNull();
    expect(rescueLocalFilePathByLinkText(index, TTS_WRONG_HREF, '')).toBeNull();
  });

  test('链接文字本身是路径或编码残留时不查 —— 那不是文件名', () => {
    const index = buildLocalFileRescueIndex([TTS_REAL_FILE]);
    expect(rescueLocalFilePathByLinkText(index, TTS_WRONG_HREF, TTS_REAL_FILE)).toBeNull();
    expect(rescueLocalFilePathByLinkText(index, TTS_WRONG_HREF, '%E8%B7%91%E6%AD%A5%E6%AD%8C%E5%8D%95.mp3')).toBeNull();
    expect(rescueLocalFilePathByLinkText(index, TTS_WRONG_HREF, '跑步歌单')).toBeNull();
  });

  test('同名文件出现在两个不同目录时整条作废 —— 不把用户带到另一份文件', () => {
    const index = buildLocalFileRescueIndex([
      'E:/TWT/zhuomianxiazai/待删/跑步歌单.mp3',
      'E:/TWT/zhuomianxiazai/存档/跑步歌单.mp3',
    ]);
    expect(rescueLocalFilePathByLinkText(index, TTS_WRONG_HREF, TTS_LINK_TEXT)).toBeNull();
  });

  test('空索引、空路径都安全返回 null', () => {
    expect(rescueLocalFilePathByLinkText(new Map(), TTS_WRONG_HREF, TTS_LINK_TEXT)).toBeNull();
    expect(rescueLocalFilePathByLinkText(buildLocalFileRescueIndex([TTS_REAL_FILE]), '  ', TTS_LINK_TEXT)).toBeNull();
  });

  test('路径本来就对时不做无谓改写', () => {
    const index = buildLocalFileRescueIndex([TTS_REAL_FILE]);
    expect(rescueLocalFilePathByLinkText(index, TTS_REAL_FILE, TTS_LINK_TEXT)).toBeNull();
  });

  test('createLocalFileRescueByLinkTextResolver：索引为空返回 null，非空可解析', () => {
    expect(createLocalFileRescueByLinkTextResolver([])).toBeNull();
    // 全是歧义项的索引等价于空索引。
    expect(createLocalFileRescueByLinkTextResolver(['/a/x.mp3', '/b/x.mp3'])).toBeNull();
    const resolve = createLocalFileRescueByLinkTextResolver([TTS_REAL_FILE]);
    expect(resolve?.(TTS_WRONG_HREF, TTS_LINK_TEXT)).toBe(TTS_REAL_FILE);
  });
});

/**
 * 点击 / 「在文件夹中显示」共用的候选顺序。三个现场各钉一条，再加顺序与去重的边界。
 */
describe('buildFallbackCandidatesForLocalLink', () => {
  const buildResolvers = (paths: string[]) => ({
    rescueByHref: createLocalFileRescueResolver(paths),
    rescueByLinkText: createLocalFileRescueByLinkTextResolver(paths),
  });

  test('1207 现场：目录和文件名都写坏 → 最后一条候选是回执里的真实文件', () => {
    const { rescueByHref, rescueByLinkText } = buildResolvers([TTS_REAL_FILE]);
    const candidates = buildFallbackCandidatesForLocalLink(
      TTS_WRONG_HREF,
      TTS_LINK_TEXT,
      { rescueByHref, rescueByLinkText },
    );
    // 前三条都还在错目录里（或查不到），只有最后一条指向真实文件。
    expect(candidates).toEqual([
      'E:/TWT/zhuomianxiazai/伍三/跑步歌单.mp3',
      TTS_REAL_FILE,
    ]);
  });

  test('1104 现场（龙虾/螃蟹）：目录写坏、文件名没坏 → 按 href 文件名查索引即命中', () => {
    const { rescueByHref, rescueByLinkText } = buildResolvers([REAL_FILE]);
    const candidates = buildFallbackCandidatesForLocalLink(
      WRONG_FILE,
      'NextWork案例贡献任务榜_2026-11-04.html',
      { rescueByHref, rescueByLinkText },
    );
    // 链接文字与 href 的文件名相同，重拼出来的还是那条错路径 —— 按设计不出候选。
    // 两条索引路都指向同一份真实文件，去重后只留一条。
    expect(candidates).toEqual([REAL_FILE]);
  });

  test('1130 现场（href 漏字、文件不在索引里）：靠链接文字重拼', () => {
    const wrong = '/Users/wutata/NextWork/V2/东南亚家居日用电商市进入方案.docx';
    const real = '/Users/wutata/NextWork/V2/东南亚家居日用电商市场进入方案.docx';
    const { rescueByHref, rescueByLinkText } = buildResolvers([]);
    const candidates = buildFallbackCandidatesForLocalLink(
      wrong,
      '东南亚家居日用电商市场进入方案.docx',
      { rescueByHref, rescueByLinkText },
    );
    expect(candidates).toEqual([real]);
  });

  test('同一条消息的上文目录排在第一位', () => {
    const { rescueByHref, rescueByLinkText } = buildResolvers([TTS_REAL_FILE]);
    const candidates = buildFallbackCandidatesForLocalLink(
      TTS_WRONG_HREF,
      TTS_LINK_TEXT,
      { fallbackPath: 'E:/别处/跑步歌单.mp3', rescueByHref, rescueByLinkText },
    );
    expect(candidates[0]).toBe('E:/别处/跑步歌单.mp3');
    expect(candidates).toContain(TTS_REAL_FILE);
  });

  test('未挂 Provider（两条索引路都没有）时只剩链接文字重拼一路，且照旧返回', () => {
    const candidates = buildFallbackCandidatesForLocalLink(TTS_WRONG_HREF, TTS_LINK_TEXT, {});
    expect(candidates).toEqual(['E:/TWT/zhuomianxiazai/伍三/跑步歌单.mp3']);
  });

  test('候选与首选路径相同、或彼此相同时只保留一条', () => {
    // 索引里的真实文件恰好就是首选路径 → 两路索引都应因「与原路径相同」被排除。
    const { rescueByHref, rescueByLinkText } = buildResolvers([TTS_REAL_FILE]);
    const candidates = buildFallbackCandidatesForLocalLink(
      TTS_REAL_FILE,
      TTS_LINK_TEXT,
      { rescueByHref, rescueByLinkText },
    );
    expect(candidates).toEqual([]);
  });

  test('链接文字不像文件名时，依赖链接文字的两路都不出候选', () => {
    const { rescueByHref, rescueByLinkText } = buildResolvers([TTS_REAL_FILE]);
    const candidates = buildFallbackCandidatesForLocalLink(
      TTS_WRONG_HREF,
      '点击这里',
      { rescueByHref, rescueByLinkText },
    );
    expect(candidates).toEqual([]);
  });
});

describe('parseWrittenPathReceipts', () => {
  test('认得引擎 write 工具的落盘回执', () => {
    const text = 'Successfully wrote 16364 bytes to /Volumes/WORK/产品/龙虾/商业化助手/NextWork商业化案例排行榜_2026-11-04.html';
    expect(parseWrittenPathReceipts(text)).toEqual([
      '/Volumes/WORK/产品/龙虾/商业化助手/NextWork商业化案例排行榜_2026-11-04.html',
    ]);
  });

  test('认得 exec 里跑脚本的落盘回执（路径在前、字节数在后）', () => {
    const text = 'written: /Volumes/WORK/产品/龙虾/商业化助手/NextWork案例贡献任务榜_2026-11-04.html 21740 bytes\npeople: 37 | target: 84';
    expect(parseWrittenPathReceipts(text)).toEqual([
      '/Volumes/WORK/产品/龙虾/商业化助手/NextWork案例贡献任务榜_2026-11-04.html',
    ]);
  });

  test('一次结果里多条回执全部抓出，且不把命令串当路径', () => {
    const text = [
      'cd "/Volumes/WORK/产品/龙虾/商业化助手" && node gen.js',
      'written: /Volumes/WORK/产品/龙虾/商业化助手/a.html 100 bytes',
      'written: /Volumes/WORK/产品/龙虾/商业化助手/b.html 200 bytes',
    ].join('\n');
    expect(parseWrittenPathReceipts(text)).toEqual([
      '/Volumes/WORK/产品/龙虾/商业化助手/a.html',
      '/Volumes/WORK/产品/龙虾/商业化助手/b.html',
    ]);
  });

  test('空文本与无回执文本返回空数组', () => {
    expect(parseWrittenPathReceipts('')).toEqual([]);
    expect(parseWrittenPathReceipts('一切正常，没有回执')).toEqual([]);
  });
});

describe('collectRescueSourcePaths', () => {
  test('按产物路径 + 额外回执路径收集并去重', () => {
    const paths = collectRescueSourcePaths(
      [{ filePath: REAL_FILE }, { filePath: undefined }, null],
      [REAL_FILE, '/x/other.pdf'],
    );
    expect(paths).toEqual([REAL_FILE, '/x/other.pdf']);
  });
});

/**
 * 现场（2026-11-30 会话 bbe2c7d4，Mac wutata）：模型手写链接的文字是完整文件名，
 * href 的 percent-encode 漏了一个「场」字。文件真实存在，用户点正文里的引用却报
 * 「文件不存在：/Users/wutata/NextWork/V2/东南亚家居日用电商市进入方案.docx」。
 */
const BBE2_DIR = '/Users/wutata/NextWork/V2';
const BBE2_WRONG = `${BBE2_DIR}/东南亚家居日用电商市进入方案.docx`;
const BBE2_TEXT = '东南亚家居日用电商市场进入方案.docx';
const BBE2_REAL = `${BBE2_DIR}/${BBE2_TEXT}`;

describe('buildCandidateFromLinkText', () => {
  test('href 漏字、链接文字完整时，用 href 的目录 + 链接文字拼出真实路径', () => {
    expect(buildCandidateFromLinkText(BBE2_WRONG, BBE2_TEXT)).toBe(BBE2_REAL);
  });

  test('文字与 href 的文件名一致时不给候选（本来就对，不必再试）', () => {
    expect(buildCandidateFromLinkText(BBE2_REAL, BBE2_TEXT)).toBeNull();
  });

  test('清掉文字外层的反引号、引号与首尾空白', () => {
    expect(buildCandidateFromLinkText(BBE2_WRONG, `  \`${BBE2_TEXT}\` `)).toBe(BBE2_REAL);
    expect(buildCandidateFromLinkText(BBE2_WRONG, `“${BBE2_TEXT}”`)).toBe(BBE2_REAL);
  });

  test('文字自己带路径分隔符时不拼（它本身就是一条路径）', () => {
    expect(buildCandidateFromLinkText(BBE2_WRONG, BBE2_REAL)).toBeNull();
    expect(buildCandidateFromLinkText(BBE2_WRONG, 'output/报告.docx')).toBeNull();
    expect(buildCandidateFromLinkText(BBE2_WRONG, 'C:\\out\\报告.docx')).toBeNull();
  });

  test('文字不是文件名（无扩展名 / 目录 / 普通词）时不拼', () => {
    expect(buildCandidateFromLinkText(BBE2_WRONG, '点击这里')).toBeNull();
    expect(buildCandidateFromLinkText(BBE2_WRONG, 'V2/')).toBeNull();
    expect(buildCandidateFromLinkText(BBE2_WRONG, '')).toBeNull();
    expect(buildCandidateFromLinkText(BBE2_WRONG, '   ')).toBeNull();
  });

  test('文字是百分号编码时不拼（那是 href 的另一种写法，拼了只会得到同一条错路径）', () => {
    expect(buildCandidateFromLinkText(BBE2_WRONG, '%E4%B8%9C%E5%8D%97.docx')).toBeNull();
  });

  test('没有目录部分或路径为空时返回 null', () => {
    expect(buildCandidateFromLinkText('报告.docx', BBE2_TEXT)).toBeNull();
    expect(buildCandidateFromLinkText('', BBE2_TEXT)).toBeNull();
    expect(buildCandidateFromLinkText('   ', BBE2_TEXT)).toBeNull();
  });

  test('兼容 Windows 反斜杠路径', () => {
    expect(buildCandidateFromLinkText('C:\\out\\周报_2026年.docx', '周报_2026-11-27.docx'))
      .toBe('C:\\out\\周报_2026-11-27.docx');
  });

  test('仅大小写不同也算同一路径，不给候选', () => {
    expect(buildCandidateFromLinkText(`${BBE2_DIR}/Report.DOCX`, 'report.docx')).toBeNull();
  });
});
