/**
 * 插件路由索引条目（Phase 4 只读期，2026-10-03）。
 *
 * 与 `TurnSkillIndexEntry` 同构，但**刻意没有 name** —— 插件元数据里根本没有
 * 独立的显示名可用：`pluginManager.listPlugins()` 读到的是
 * `manifest.description || manifest.name`，两者已被合并进同一个 `description`
 * 字段（见 pluginManager.ts 的 listPlugins 实现）。与其在这里造一个恒等于
 * description 的 name，不如就让 description 独自承载「这个插件是干什么的」——
 * 分类器判「本轮该用哪个插件」靠的就只有这一句话。
 *
 * ⚠️ description 可能缺省：插件目录里没有 `openclaw.plugin.json`（或其中没写
 * description/name）时拿不到。缺省时索引行只剩一个裸 id，分类器只能靠 id 猜
 * —— 这类插件在只读期会体现为「选不中」，不是分类器的问题，别据此调提示词。
 */
export type TurnPluginIndexEntry = {
  id: string;
  description?: string;
};