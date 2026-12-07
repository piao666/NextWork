import { normalizeFilePathForDedup } from './artifactParser';

/**
 * 「文件打不开」的兜底索引：按文件名（basename）把一条打不开的路径拉回真实落盘路径。
 *
 * 2026-11-04 客户机现场（会话 0969db78，诊断包 `o14dA-0969db78-20261104-184726`）：
 * 模型在最终回复里手写整条 Markdown 链接，把中文目录名「龙虾」percent-encode 成了
 * 「螃蟹」——`%E8%9E%83%E8%9F%B9` 解出来是「螃蟹」，而「龙虾」应是 `%E9%BE%99%E8%99%BE`。
 * 文件本身写得好好的（`written: /Volumes/WORK/产品/龙虾/…21740 bytes`，事后还 read 抽查过），
 * 只是链接指向了不存在的兄弟目录，客户点下去只得到「文件不存在：/Volumes/WORK/产品/螃蟹/…」。
 *
 * 模型手写 percent-encoding 是**不可靠**的：只要路径里有非 ASCII 字符，它就有机会编错，
 * 而且编错的结果看起来完全合法（是另一个能解码的汉字），没有任何语法信号可查。所以不指望
 * 提示词能根治，这里按「同名文件」兜底：文件名（含扩展名）是模型没机会编错的部分，目录
 * 才是它编错的部分。
 *
 * ⚠️ 只在**打开失败之后**才用这个索引（MarkdownContent 的点击/定位失败分支），绝不提前
 * 拿它改写链接：同名的两份文件（`a/report.html` 与 `b/report.html`）都真实存在时，提前
 * 改写会把好路径改坏。索引本身也把「basename 命中多份」判为不可用（见 build 里的歧义处理）。
 */

/** basename（小写、去尾斜杠），用于跨目录比对同名文件。 */
export function getArtifactBasenameKey(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const index = normalized.lastIndexOf('/');
  return (index === -1 ? normalized : normalized.slice(index + 1)).toLowerCase();
}

/**
 * 由一批已知落盘路径建「basename → 真实路径」索引。
 *
 * 同一个 basename 出现两份及以上时**整条丢弃**：那时无法判断链接想指哪一份，猜错会把
 * 用户带到另一份文件上，比明确说「文件不存在」更糟。
 */
export function buildLocalFileRescueIndex(
  paths: Iterable<string | undefined | null>,
): Map<string, string> {
  const uniqueByBasename = new Map<string, string | null>();
  for (const rawPath of paths) {
    const filePath = typeof rawPath === 'string' ? rawPath.trim() : '';
    if (!filePath) continue;
    const basename = getArtifactBasenameKey(filePath);
    if (!basename) continue;
    const existing = uniqueByBasename.get(basename);
    if (existing === undefined) {
      uniqueByBasename.set(basename, filePath);
      continue;
    }
    // 同一路径重复出现不算歧义；不同目录的同名文件才算。
    if (existing !== null && normalizeFilePathForDedup(existing) !== normalizeFilePathForDedup(filePath)) {
      uniqueByBasename.set(basename, null);
    }
  }

  const index = new Map<string, string>();
  for (const [basename, filePath] of uniqueByBasename) {
    if (filePath) index.set(basename, filePath);
  }
  return index;
}

/**
 * 把一条打不开的路径换成同名的真实路径；换不到（没命中 / 歧义 / 本来就一样）返回 null。
 */
export function rescueLocalFilePath(
  index: Map<string, string>,
  filePath: string,
): string | null {
  const trimmed = typeof filePath === 'string' ? filePath.trim() : '';
  if (!trimmed || index.size === 0) return null;
  const candidate = index.get(getArtifactBasenameKey(trimmed));
  if (!candidate) return null;
  if (normalizeFilePathForDedup(candidate) === normalizeFilePathForDedup(trimmed)) return null;
  return candidate;
}

/** 给组件树用的形状：`(filePath) => 真实路径 | null`。 */
export type LocalFileRescueResolver = (filePath: string) => string | null;

/**
 * 「链接的目录和文件名都写坏了」时的兜底：按**链接文字**的文件名去可信索引里找同名文件。
 *
 * 2026-12-07 会话 2a237ed5（Win 测试机，诊断包 `推荐几首适合跑步听的歌-2a237ed5-20261207-105534`）：
 * 模型手写 `[跑步歌单.mp3](E:/TWT/zhuomianxiazai/%E4%BC%8D%E4%B8%89/%E7%AD%89%E8%B7%B9%E5%B9%B4%E7%AD%89)`，
 * href 解出来是 `…/伍三/等跹年等` —— 目录（「待删」）和文件名（「跑步歌单」，连扩展名
 * 都丢了）的 percent-encode 全写错了。文件本身由 edge-tts 技能脚本生成得好好的。
 *
 * 这时此前两层兜底都够不着：
 * - 同名索引（rescueLocalFilePath）按 **href 的文件名**查，而 href 的文件名是坏的；
 * - 链接文字重拼（buildCandidateFromLinkText）沿用 **href 的目录**，而 href 的目录是坏的。
 *
 * 唯独**链接文字**是模型没参与拼写的那部分（不用 percent-encode），所以拿它当文件名去
 * 可信索引里找。索引只含工具回执 / 产物卡这类模型没参与拼写的路径，且同名的多份已被
 * 整条丢弃（见 buildLocalFileRescueIndex），不会把用户带到另一份文件上。
 *
 * 与 rescueLocalFilePath 的区别只在「用哪个文件名查」：那个用 href 的，这个用链接文字的。
 *
 * @param index 可信路径索引（buildLocalFileRescueIndex 的产物）
 * @param filePath href 解码后的路径（打不开的那条）
 * @param linkText 链接的显示文字
 * @returns 真实路径；文字不像文件名 / 未命中 / 歧义 / 与原路径相同 / 索引为空时返回 null
 */
export function rescueLocalFilePathByLinkText(
  index: Map<string, string>,
  filePath: string,
  linkText: string,
): string | null {
  const trimmedPath = typeof filePath === 'string' ? filePath.trim() : '';
  if (!trimmedPath || index.size === 0) return null;

  const cleanedText = typeof linkText === 'string'
    ? linkText.trim().replace(/\s+/g, ' ').replace(/^[`'"“”‘’]+|[`'"“”‘’]+$/g, '').trim()
    : '';
  if (!cleanedText) return null;
  // 与 buildCandidateFromLinkText 同一组排除：文字本身是路径 / 不是文件名 / 是编码残留。
  if (cleanedText.includes('/') || cleanedText.includes('\\')) return null;
  if (!hasFileExtension(cleanedText)) return null;
  if (/%[0-9A-Fa-f]{2}/.test(cleanedText)) return null;

  const candidate = index.get(getArtifactBasenameKey(cleanedText));
  if (!candidate) return null;
  if (normalizeFilePathForDedup(candidate) === normalizeFilePathForDedup(trimmedPath)) return null;
  return candidate;
}

/**
 * 「链接文字是对的、href 是错的」时的候选路径：用 href 的目录 + 链接文字重新拼一次。
 *
 * 2026-11-30 会话 bbe2c7d4（Mac wutata，诊断现场）：模型手写
 * `[东南亚家居日用电商市场进入方案.docx](/Users/wutata/NextWork/V2/%E4%B8%9C…%E5%B8%82%E8%BF%9B%E5%85%A5…docx)`，
 * 显示文字是完整文件名，href 的 percent-encode 却漏了一个「场」字 —— 解出来是
 * 「…电商市进入方案.docx」。文件真实存在（exec 跑脚本生成的），用户点正文里的引用
 * 只得到「文件不存在」。docx 是 exec 产物，不在 write/edit 入参索引里，同名兜底也
 * 够不着（见 collectRescueSourcePaths）。
 *
 * 这种形态下**链接文字是模型没编错的那部分**（它不用对文字做 percent-encoding），
 * 所以拿文字当文件名、沿用 href 的目录再试一次。只在目录相同、仅文件名不同时给候选：
 * 目录不同是「龙虾/螃蟹」那类，归同名兜底管，这里不越界去猜目录。
 *
 * 不做存在性判断 —— 由调用方 openPath/showItemInFolder 的结果说话；候选也打不开
 * 时照旧报「文件不存在」，并带上**原路径**（见 MarkdownContent 的失败提示）。
 *
 * @param filePath href 解码后的路径（打不开的那条）
 * @param linkText 链接的显示文字
 * @returns 候选绝对路径；文字不像文件名 / 与原路径相同 / 目录为空时返回 null
 */
export function buildCandidateFromLinkText(filePath: string, linkText: string): string | null {
  const trimmedPath = typeof filePath === 'string' ? filePath.trim() : '';
  if (!trimmedPath) return null;

  // 文字常见杂质：首尾空白、包裹的反引号/引号（`[ \`报告.docx\` ](…)` 会被解析成
  // 行内代码，文字两侧各带一个反引号）。先去空白再剥引号 —— 顺序反了的话开头的空格
  // 会挡住引号，剥不掉。
  const cleanedText = typeof linkText === 'string'
    ? linkText.trim().replace(/\s+/g, ' ').replace(/^[`'"“”‘’]+|[`'"“”‘’]+$/g, '').trim()
    : '';
  if (!cleanedText) return null;

  // 文字本身带路径分隔符时它自己就是一条路径，不该再拼到 href 的目录下
  // （`[output/a.md](/x/output/a.md)` 这类文字与 href 一致的链接不必处理）。
  if (cleanedText.includes('/') || cleanedText.includes('\\')) return null;
  // 目录链接（文字以 / 结尾、没有扩展名）不是文件，不拼。
  if (!hasFileExtension(cleanedText)) return null;
  // 百分号编码残留的文字：那是 href 的另一种写法，拼上去只会得到同一条错路径。
  if (/%[0-9A-Fa-f]{2}/.test(cleanedText)) return null;

  const lastSlash = Math.max(trimmedPath.lastIndexOf('/'), trimmedPath.lastIndexOf('\\'));
  if (lastSlash <= 0) return null;
  const directory = trimmedPath.slice(0, lastSlash + 1);
  const candidate = `${directory}${cleanedText}`;

  if (normalizeFilePathForDedup(candidate) === normalizeFilePathForDedup(trimmedPath)) {
    return null;
  }
  return candidate;
}

const hasFileExtension = (value: string): boolean => /\.[A-Za-z0-9]{1,6}$/.test(value);

export function createLocalFileRescueResolver(
  paths: Iterable<string | undefined | null>,
): LocalFileRescueResolver {
  const index = buildLocalFileRescueIndex(paths);
  return (filePath: string) => rescueLocalFilePath(index, filePath);
}

/**
 * 链接文字兜底（rescueLocalFilePathByLinkText）的组件树形状。索引为空时返回 null，
 * 调用方据此跳过。
 */
export type LocalFileRescueByLinkTextResolver = (
  filePath: string,
  linkText: string,
) => string | null;

export function createLocalFileRescueByLinkTextResolver(
  paths: Iterable<string | undefined | null>,
): LocalFileRescueByLinkTextResolver | null {
  const index = buildLocalFileRescueIndex(paths);
  if (index.size === 0) return null;
  return (filePath: string, linkText: string) => rescueLocalFilePathByLinkText(index, filePath, linkText);
}

/**
 * 首选路径打不开之后要依次尝试的候选路径（已去重、保持先后顺序）。
 *
 * 点击与「在文件夹中显示」共用这一份顺序，改顺序只改这里。顺序的含义：
 * 1. `fallbackPath` —— 同一条消息里上文给出的目录（调用方算好传入，可能为 null）；
 * 2. `rescueByHref(fallbackPath ?? filePath)` —— 按 **href 的文件名** 查可信索引
 *    （「龙虾/螃蟹」：目录写坏、文件名没坏）。有 fallbackPath 时查它的文件名，
 *    与点击流程改动前的行为一致；
 * 3. `buildCandidateFromLinkText(filePath)` —— href 的目录 + 链接文字（漏字那类：
 *    目录没坏、文件名坏了一两个字符，且文件不在索引里时靠这条）；
 * 4. `rescueByLinkText(filePath, linkText)` —— 按 **链接文字的文件名** 查可信索引
 *    （2026-12-07 会话 2a237ed5：目录和文件名都写坏）。
 *
 * 候选 4 排在最后：它完全不依赖 href，离用户点的那条链接最远。只在前面更贴近原链接的
 * 候选都打不开时才用。与首选路径或前面的候选相同（归一化后）的条目会被去掉，
 * 调用方拿到的列表可以直接逐个尝试。
 *
 * 不做存在性判断 —— 由调用方 openPath/showItemInFolder 的结果说话。
 */
export function buildFallbackCandidatesForLocalLink(
  filePath: string,
  linkText: string,
  options: {
    fallbackPath?: string | null;
    rescueByHref?: ((targetPath: string) => string | null) | null;
    rescueByLinkText?: LocalFileRescueByLinkTextResolver | null;
  },
): string[] {
  const { fallbackPath = null, rescueByHref = null, rescueByLinkText = null } = options;
  const dedupKey = normalizeFilePathForDedup(filePath);
  const candidates: string[] = [];
  const push = (candidate: string | null | undefined): void => {
    if (!candidate) return;
    const key = normalizeFilePathForDedup(candidate);
    if (key === dedupKey) return;
    if (candidates.some(existing => normalizeFilePathForDedup(existing) === key)) return;
    candidates.push(candidate);
  };

  if (fallbackPath) push(fallbackPath);
  push(rescueByHref ? rescueByHref(fallbackPath ?? filePath) : null);
  push(buildCandidateFromLinkText(filePath, linkText));
  push(rescueByLinkText ? rescueByLinkText(filePath, linkText) : null);
  return candidates;
}

/**
 * 从一批**已知落盘**的产物里收集可用于兜底的路径。
 *
 * 只收「工具写盘回执 + 会话产物卡片」这两个来源，也就是模型自己没参与拼写的那两路：
 * 前者是引擎/工具的原话（`written: <path>`），后者来自渲染端解析到的工具入参。
 * 正文里的 markdown 链接**不在**来源里 —— 它正是被模型手写编码弄坏的那一路，
 * 拿它建索引只会把错路径互相兜住。
 */
export function collectRescueSourcePaths(
  artifacts: Iterable<{ filePath?: string } | undefined | null>,
  extraPaths: Iterable<string | undefined | null> = [],
): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const push = (rawPath: string | undefined | null) => {
    const filePath = typeof rawPath === 'string' ? rawPath.trim() : '';
    if (!filePath) return;
    const key = normalizeFilePathForDedup(filePath);
    if (seen.has(key)) return;
    seen.add(key);
    paths.push(filePath);
  };

  for (const artifact of artifacts) {
    push(artifact?.filePath);
  }
  for (const extraPath of extraPaths) {
    push(extraPath);
  }
  return paths;
}

/**
 * 从工具结果正文里抠出「已写盘」的路径（引擎回执原话）。
 *
 * 现场两条回执形态（2026-11-04 诊断包实测）：
 * - `Successfully wrote 16364 bytes to /Volumes/WORK/…/x.html`（引擎 write 工具）
 * - `written: /Volumes/WORK/…/x.html 21740 bytes`（exec 里跑脚本的落盘回执）
 *
 * 这两条是**模型没参与拼写**的证据，用来救它自己在最终回复里手写坏的链接。
 * 只按行首/行内这两种固定形状抓：宽泛地找「长得像路径的片段」会把 `cd "/Volumes/…"`
 * 这类命令串也收进来，索引里塞满同名歧义项反而让兜底整体失效。
 */
const WRITTEN_RECEIPT_RES = [
  /Successfully wrote \d+ bytes to (.+?)\s*$/gm,
  /^written:\s*(.+?)\s+\d+ bytes\s*$/gm,
  // edge-tts 技能脚本（tts-converter.js）的落盘回执（2026-12-07 会话 2a237ed5）：
  // `✓ Audio saved to: <path>`。字节数在下一行（`✓ File size: N bytes`），不与本行相邻。
  /^✓ Audio saved to:\s*(.+?)\s*$/gm,
];

export function parseWrittenPathReceipts(toolResultText: string): string[] {
  if (!toolResultText) return [];
  const paths: string[] = [];
  for (const receiptRe of WRITTEN_RECEIPT_RES) {
    receiptRe.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = receiptRe.exec(toolResultText)) !== null) {
      const candidate = match[1]?.trim();
      if (candidate) paths.push(candidate);
    }
  }
  return paths;
}
