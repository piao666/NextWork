/**
 * 账号归属键（owner account key）。
 *
 * 2026-10-08 起账号隔离已下线：本键**只**用于往 owner_account_key 列里写值，
 * 读侧不再按它过滤（见 CoworkStore.getOwnerAccountKey 的说明）。列不能删 ——
 * cowork_config / user_plugins 的唯一约束是 (owner_account_key, <id>) 复合主键。
 *
 * 设计约束：
 * 1. 未登录 / 从没登录过的老数据一律落 LOCAL_ACCOUNT_OWNER_KEY。
 * 2. 键的形态只做字符串比较，不做解析。
 * 3. 与渲染层 authSlice 的 resolveAccountOwnerKey 保持同一优先级：
 *    yid 优先、其次 userId（与主进程 getAuthUserId 一致）。
 */

export const LOCAL_ACCOUNT_OWNER_KEY = 'local';

export const ACCOUNT_OWNER_KEY_PREFIX = 'account:';

/**
 * 从用户对象里取归属 id。
 *
 * 优先级：yid → userId → username/mobile/phone → id。
 *
 * 手机号/用户名**必须排在 id 前面**，这是 2026-09-27 修的一个真实串号：
 * 多企业短信登录通道（`loginChannel: '3'`）组装 user 对象时写的是
 * `id: String(loginData.userId)`（见 renderer/services/auth.ts 的 smsLoginMultiEnterprise），
 * 而这个 `userId` 是**租户内序号**——实测 17800000012 与 17800000063 拿到的都是 `"1"`
 * （两个不同企业、不同手机号）。数字被 String() 之后恰好能过上面的字符串检查，
 * 于是两个账号算出同一个 `account:1`、共用一个分区：63 建的定时任务切到 12 仍看得见。
 * 手机号（或 user/get 的 username）是这条通道里唯一稳定且能区分账号的字段。
 *
 * 末尾保留 `id` 兜底：旧登录通道（短信单企业）只写 kv 的 user_config.userInfo，
 * 那条记录不一定带 phone。拿"可能重号的 id"分区也好过全体挤进 'local'。
 */
const readAccountIdString = (value: unknown): string => (
  typeof value === 'string' ? value.trim() : ''
);

export const pickAccountOwnerId = (user: Record<string, unknown> | null | undefined): string => {
  const yid = readAccountIdString(user?.yid);
  if (yid) return yid;
  const userId = readAccountIdString(user?.userId);
  if (userId) return userId;
  const unique = readAccountIdString(user?.username)
    || readAccountIdString(user?.mobile)
    || readAccountIdString(user?.phone);
  if (unique) return unique;
  return readAccountIdString(user?.id);
};

/** 归一成落库用的归属键；没有有效账号时统一落 LOCAL。 */
export const buildAccountOwnerKey = (user: Record<string, unknown> | null | undefined): string => {
  const id = pickAccountOwnerId(user);
  return id ? `${ACCOUNT_OWNER_KEY_PREFIX}${id}` : LOCAL_ACCOUNT_OWNER_KEY;
};