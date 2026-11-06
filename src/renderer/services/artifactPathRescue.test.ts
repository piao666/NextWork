import { describe, expect, test } from 'vitest';

import {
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
