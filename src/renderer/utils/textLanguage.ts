/**
 * 语种判定 —— 「这段文字要不要翻译」的唯一判据。
 *
 * 为什么单独成模块：同一个判定在两头各用一次 —— UI 侧决定要不要出那颗「译成中文」
 * （AssistantTurnBlock），服务侧决定要不要真的发请求（translateService）。这两处
 * 曾经各写一份，口径一旦分叉，就会出现「按钮出现了、服务层却直接跳过」这种必报
 * 「翻译失败」的死局。判据只此一份，两边都从这里取。
 *
 * 口径（2026-10-19 修正）：分母只数**自然语言字符**（汉字 + 拉丁字母），
 * 数字、标点、空白、运算符一概不计入。
 *
 * 旧口径的分母写成 value.length（含数字/标点/空白），于是「中文 + 算式」的思考内容
 * 被判成「不是中文」：实测一段
 * `简单计算题，直接算。1. 年收入：5000万 2. 毛利率：45% …` 汉字只占 27%，
 * 恰好压在 30% 阈值下方 → 明明是中文却挂着「译成中文」按钮 → 点下去送模型 →
 * 模型看是中文，照原样退回 → 客户端按「译文 ≠ 原文」判成「没翻出来」→ 挨个换候选
 * 模型重试，一路试遍套餐清单 → 报「翻译失败」。用户看到的表象是「带数字的思考内容
 * 一点翻译就巨慢然后失败」，根子在这里的除数。
 */

/** 汉字。 */
const HAN_CHAR = /[一-龥]/g;
/** 拉丁字母。 */
const LATIN_LETTER = /[A-Za-z]/g;

/**
 * 这段文字是否「以中文为主」——是的话不需要翻译。
 *
 * 注意它的完整语义是「**不需要翻译**」：没有可翻的自然语言时（纯数字、纯算式、
 * 纯符号、纯 emoji）也返回 true —— 把 `5000 × 45% = 2250万` 这种内容送去翻译，
 * 只会拿到一份毫无意义的译文，或者干脆被模型原样退回当作失败。
 */
export const isMostlyChinese = (value: string): boolean => {
  if (!value) return false;
  const han = value.match(HAN_CHAR)?.length ?? 0;
  const latin = value.match(LATIN_LETTER)?.length ?? 0;
  if (han + latin === 0) return true;
  if (han === 0) return false;
  return han / (han + latin) > 0.3;
};

/**
 * 这段文字里有没有「值得翻成中文」的内容 —— 消息级「要不要翻」的判据。
 *
 * 为什么不直接用 `!isMostlyChinese`：isMostlyChinese 是**整段**口径。中英混排的
 * 消息（2026-11-05 实证：娱乐新闻推荐轮的 thinking，英文句子 "Let me search for
 * more fresh entertainment news…" 后面跟着誊抄的中文已发清单，清单还誊了多遍）
 * 汉字占比轻松过 30%，整条被判「不需要翻译」—— UI 侧不出判定、服务层直接跳过，
 * 点「译成中文」后英文句子纹丝不动。
 *
 * 所以整段以中文为主时**按行**再判一次：拉丁为主的行算需要翻；2026-11-09 又把
 * 口径再下沉一层 —— 拉丁占比不到但行内含英文短语（中文标题-英文短评的混排行，
 * 见 ENGLISH_PHRASE_PATTERN）也算，否则这类行整行被跳过、行尾从句漏翻，且
 * 混排行是整段唯一形态时连按钮都不出现。翻译服务的对应处理见 translate.ts 的
 * translateMixedByLine / translateEnglishPhrasesInLine。空行、纯数字行照旧不算
 * （isMostlyChinese 对无自然语言的行返回 true）。
 *
 * 与 isMostlyChinese 一样两头共用（AssistantTurnBlock 的按钮显隐 / 翻译服务的
 * 跳过判据），别在任何一头另写一份。
 */
/**
 * 行内「值得送翻的英文短语」：≥2 个空格相连的拉丁词（如 "This seems fresh"）。
 *
 * 为什么需要它（2026-11-09 实证，娱乐新闻 cron 轮的 thinking）：中英混排的行
 * 「中文标题-英文短评」（如 `3.于适方发布新增维权说明-This seems fresh`）汉字占比
 * 0.44，整行口径 isMostlyChinese 判 true → 按行闸跳过、行尾英文从句原样漏出；
 * 更隐蔽的是整段没有纯英文行时 needsChineseTranslation 的行级判据也判 false，
 * 连「译成中文」按钮都不出现。修法 = 行级判据下沉到「行内有没有值得翻的英文
 * 短语」，翻译侧对这类行做行内片段级翻译（见 translate.ts 的
 * translateEnglishPhrasesInLine），中文部分依旧不经模型。
 *
 * 单个拉丁词（人名 Blue、Lisa、品牌名）不匹配 —— 送翻只会被原样退回，
 * 白烧请求；连字符词（time-management）留在词内不算分隔。
 */
export const ENGLISH_PHRASE_PATTERN = /[A-Za-z][A-Za-z'’\-]*(?:\s+[A-Za-z][A-Za-z'’\-]*)+/g;

/** 文本里所有「值得送翻的英文短语」；同一短语多处出现会重复返回，调用方自行去重。 */
export const findTranslatableEnglishPhrases = (value: string): string[] => (
  value.match(ENGLISH_PHRASE_PATTERN) ?? []
);

export const needsChineseTranslation = (value: string): boolean => {
  if (!value) return false;
  if (!isMostlyChinese(value)) return true;
  return value.split('\n').some((line) => line.trim() !== '' && (
    !isMostlyChinese(line) || findTranslatableEnglishPhrases(line).length > 0
  ));
};