/**
 * 「用户可见文本」里的品牌词替换规则。
 *
 * 三处清洗器（main 的 userVisibleBranding、renderer 的 brandSanitizer / brandText）原本
 * 各自维护一份 `\bxxx\b` 模式。行为必须一致——同一段文本出现在思考块、正文、快捷指令
 * 里时不能显示成不同的品牌名——所以把边界规则收敛到这里。
 *
 * 为什么不能用 `\b`：
 * JS 的 `\b` 只认 ASCII 词字符（[A-Za-z0-9_]），汉字不算。于是 `\bnextwork\b` 会命中
 * 「nextwork龙虾产研群」里的 `nextwork`，把钉钉里真实存在的群名改写成
 * 「企业AI工作台龙虾产研群」——回执上写的群名和用户在钉钉客户端看到的对不上，被当成
 * 发错了群。同理受影响的还有 `nextwork-BUG解决群`、`项目管理部NextWork` 这类中英混合
 * 标识符。
 *
 * 所以品牌词两侧只要紧邻「标识符字符」（ASCII 字母数字下划线、连字符、CJK 汉字），就整体
 * 跳过替换：这种形态几乎必然是业务实体名（群名、文件名、项目名）的一部分，而不是在指代
 * 产品。产品名的正常提及在中文行文里总带空格、标点或 markdown 标记，不受影响。
 *
 * 与 brandSanitizer 里 LOCAL_ABSOLUTE_PATH_RE（路径里的品牌词不替换）是同一思路的延伸：
 * 业务数据原样保留，只有真正在指代产品时才改写。
 */

/** 标识符字符类：ASCII 字母数字下划线、连字符，以及 CJK 汉字。 */
const IDENTIFIER_CHAR_CLASS = '[A-Za-z0-9_\\-\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff]';

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 生成某个品牌词的替换模式（大小写不敏感）。
 * 两侧紧邻标识符字符时不匹配，见文件头说明。
 */
export const createBrandWordPattern = (word: string): RegExp =>
  new RegExp(`(?<!${IDENTIFIER_CHAR_CLASS})${escapeRegExp(word)}(?!${IDENTIFIER_CHAR_CLASS})`, 'gi');

/** 用户可见文本里品牌词的统一下场名。 */
export const BRAND_WORD_REPLACEMENT = 'KoniKoni';

/** 品牌词 → 统一下场名，供各清洗器的替换表展开。 */
export const createBrandWordReplacement = (word: string): [RegExp, string] => [
  createBrandWordPattern(word),
  BRAND_WORD_REPLACEMENT,
];
