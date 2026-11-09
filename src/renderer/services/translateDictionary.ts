/**
 * 思维链固定套话的本地翻译词典 —— 「译成中文」的零网络兜底。
 *
 * 为什么需要它（2026-11-09 报障）：cron 定时轮的 thinking 里翻来覆去就是那几句
 * 模型套话（"This seems fresh"、"The previous runs covered:"、"Let me search for
 * more…"）——任务相同，句式高度复用。而翻译链路只有一条在线模型通道
 * （requestChatTranslation → 套餐网关），网关抖动/限流/未登录时这些**固定句**
 * 也跟着漏，用户看到的就是「部分翻译不彻底」。固定语句译文是确定的，没必要
 * 每次烧一次模型调用，更不该把命押在网关上。
 *
 * 词典在 requestChatTranslation 入口处**优先**查询（见 translate.ts）：命中直接
 * 返回、不发网络——这同时满足两个诉求：常态省请求（同一短语一轮里出现 N 次，
 * 老路径要靠 pendingRequests 合并、并发闸门排队），模型失效时有兜底。
 *
 * 收录口径：
 * - 只收**完整固定短语**（精确匹配，trim + 大小写不敏感），≤10 个词；
 * - 模板长句（"Let me search for more specific entertainment news to find fresh
 *   topics that haven't been covered…"——骨架固定、变量在尾部）**不收**：整句
 *   精确匹配命中率低，做模式匹配又容易误伤自由文本，这类继续走模型；
 * - 单词（人名 Blue、Lisa、品牌名）不收——判据层就不送翻，见
 *   textLanguage 的 ENGLISH_PHRASE_PATTERN。
 *
 * 新增条目直接加进 FIXED_PHRASE_DICTIONARY；键一律小写、无首尾空白。
 * 译文必须含中文（调用方以 containsChinese 判成功，不含会被当没翻出来）。
 */

/** 固定短语 → 中文译文。键为小写原文；查询侧做同样归一化。 */
const FIXED_PHRASE_DICTIONARY: Readonly<Record<string, string>> = {
  // ── 选题评估套话（娱乐新闻 cron 轮高频，2026-11-09 报障原文）──
  'this seems fresh': '这个看起来是新消息',
  'this is fresh': '这是新消息',
  'this is a fresh topic': '这是个新话题',
  'this could be interesting': '这个可能有点意思',
  'this is new and hasn\'t been covered': '这是新消息，之前没覆盖过',
  // ── 已发清单引导句 ──
  'the previous runs covered': '之前的轮次已覆盖：',
  'the previous ones covered': '之前的内容已覆盖：',
  'the previous run covered': '之前那轮已覆盖：',
  // ── 推进/收尾套话 ──
  'now i have enough information': '现在信息已经够了',
  'let me check what\'s been covered': '让我核对一下哪些已经发过',
  'let me search for more fresh angles': '让我再找些新角度',
};

/** 查询键尾部的句读符号不算短语本身，剥掉再匹配（整行送翻路径会带冒号等标点）。 */
const TRAILING_PUNCTUATION = /[.,;:!?。，；：！？、]+$/;

/**
 * 查词典：命中返回固定译文，未命中返回 null（调用方继续走在线模型）。
 * trim + 小写 + 剥尾部标点后精确匹配；空串/纯空白不查。
 */
export function lookupFixedTranslation(text: string): string | null {
  const key = text?.trim().toLowerCase().replace(TRAILING_PUNCTUATION, '');
  if (!key) return null;
  const hit = FIXED_PHRASE_DICTIONARY[key];
  return hit ?? null;
}

/** 词典只读视图，仅供测试遍历校验（键规范 / 译文含中文），别在生产路径使用。 */
export const fixedPhraseDictionaryView: Readonly<Record<string, string>> = FIXED_PHRASE_DICTIONARY;
