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
  return text.replace(OPENCLAW_BRAND_PATTERN, 'NextWork');
};