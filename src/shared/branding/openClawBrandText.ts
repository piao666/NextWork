/**
 * 内部引擎名 openclaw / OpenClaw 在「用户可见文本」里统一改写为产品对外名 NextWork。
 *
 * 与 brandSanitizer / userVisibleBranding 的「企业AI工作台」策略分工不同：那两个清洗器
 * 作用于模型产出的对话内容，本函数用于 UI 自有文案与后端数据直渲（插件名、技能名、
 * 渠道提示、错误消息等）。两层互不覆盖，也不互相依赖。
 *
 * 大小写不敏感，且按子串匹配而非词边界——真实的插件 ID / 渠道键形如
 * `openclaw-netease-bee`、`wecom-openclaw-plugin`、`openclaw-weixin`，词边界匹配会漏掉
 * 带连字符/下划线的形态，而它们恰恰是最常被原样渲染到界面上的。
 *
 * 注意：真实文件系统路径不要走这里。把 `<userData>/openclaw/state/...` 里的目录段换掉
 * 会让用户复制出来的路径指向不存在的目录。
 */
const OPENCLAW_BRAND_PATTERN = /openclaw/gi;
/** 同一模式的免 /g 探测版：用于在绝大多数不含引擎名的文本上短路。 */
const OPENCLAW_BRAND_PROBE = /openclaw/i;

export const replaceOpenClawBrandText = (text?: string | null): string => {
  if (typeof text !== 'string' || !text) return text ?? '';
  // 这个函数挂在 i18nService.t 这类高频出口上，先探测再替换，
  // 免得每个无关字符串都跑一遍带 /g 的 replace。
  if (!OPENCLAW_BRAND_PROBE.test(text)) return text;
  return text.replace(OPENCLAW_BRAND_PATTERN, 'KoniKoni');
};

/**
 * 文案出口的扩展闸：除 openclaw 外，把 lobster 系内部名也一并处理掉。
 *
 * 供「用户可见文案」使用（全局 toast、i18n 文案）。起因 2026-09-27 测试反馈：
 * 定时任务「模型不可用已自动切换」的 toast 里显示了 provider 前缀
 * `lobsterai-server/qwen3.6-flash` —— 那条 toast 只经过 replaceOpenClawBrandText，
 * 而它只认 openclaw。
 *
 * 为什么不直接把 replaceOpenClawBrandText 扩成这个：那一个还挂在若干可能携带
 * 真实文件系统路径的出口上（安装目录里就有一个叫 LobsterAI 的段），一律改写会让
 * 用户复制出来的路径失效。所以文案出口单独用这一个。
 *
 * 两条保护：
 * - `lobster\s*ai` 后面紧跟 `.` 时不替换 —— 挡住 https://lobsterai.youdao.com
 *   这类域名（i18n 里真有几条带它的 URL，改坏就没法点了）；
 * - 模型 ref 的 provider 前缀只抹前缀、保留模型 id：toast 里显示 `qwen3.6-flash`
 *   而不是 `lobsterai-server/qwen3.6-flash`。
 */
const MODEL_REF_PROVIDER_PREFIX = /\blobsterai-server\//gi;
const LOOSE_BRAND_PATTERN = /openclaw|lobster\s*ai(?!\.)|\blobster\b(?!\.)/gi;
const LOOSE_BRAND_PROBE = /openclaw|lobster/i;

export const replaceUserVisibleEngineBrandText = (text?: string | null): string => {
  if (typeof text !== 'string' || !text) return text ?? '';
  if (!LOOSE_BRAND_PROBE.test(text)) return text;
  return text
    .replace(MODEL_REF_PROVIDER_PREFIX, '')
    .replace(LOOSE_BRAND_PATTERN, 'KoniKoni');
};
