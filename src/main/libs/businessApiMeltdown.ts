/**
 * 业务接口 404 熔断。
 *
 * 自研 nextclaw-server 处于迁移过渡期,部分业务路由(/api/user/quota、/api/user/profile、
 * /api/client-banners/*、/api/user/profile-summary、/api/models/available 等)尚未实现,
 * 任何请求都会被 Spring 当成静态资源抛 NoResourceFoundException,每条刷一坨 ERROR 堆栈。
 *
 * 客户端高频调用(窗口聚焦刷新、onQuotaChanged、启动预热、多实例叠加)会把日志刷爆卡死。
 * 熔断器只针对这些"未实现路由"的 404 做冷却:命中 404 后,cool down 期内不再发请求;
 * 服务端实现该路由后,自动回到正常请求(下一个请求恢复)。
 *
 * 注意:这是过渡期缓解,根治仍需后端把业务路由补全。
 */

const BUSINESS_API_COOLDOWN_MS = 120_000;

const cooldowns = new Map<string, number>();

/** 某业务端点当前是否处于 404 冷却期 */
export function isBusinessApiOnCooldown(key: string): boolean {
  const until = cooldowns.get(key);
  return Boolean(until && until > Date.now());
}

/** 记录一次 404,进入冷却期 */
export function noteBusinessApiMeltdown(key: string): void {
  cooldowns.set(key, Date.now() + BUSINESS_API_COOLDOWN_MS);
}

/** 有更新成功响应时可提前清冷却 */
export function clearBusinessApiCooldown(key: string): void {
  cooldowns.delete(key);
}