import { describe, expect, test } from 'vitest';

import {
  buildCandidateFromLinkText,
  buildLocalFileRescueIndex,
  collectRescueSourcePaths,
  createLocalFileRescueResolver,
  getArtifactBasenameKey,
  parseWrittenPathReceipts,
  rescueLocalFilePath,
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
