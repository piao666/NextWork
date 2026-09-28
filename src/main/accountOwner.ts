/**
 * 账号归属键（owner account key）。
 *
 * 本机持久化的用户数据（会话、消息、数字员工、长期记忆、产物索引）按这个键
 * 分桶，避免"退出登录 → 换账号登录"之后新账号看到上一个账号的资产。
 *
 * 设计约束：
 * 1. 未登录 / 从没登录过的老数据一律落 LOCAL_ACCOUNT_OWNER_KEY —— 保证升级上来的
 *    存量数据仍然可见可写，不会因为加了隔离而"凭空消失"。
 * 2. 键的形态只做字符串比较，不做解析 —— 企业维度（`enterprise:<userId>:<enterpriseId>`）
 *    将来若要合入，只需换 buildAccountOwnerKey 的实现，存储层无需改动。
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

/**
 * 旧口径（2026-09-27 之前）：yid → userId → id，全部要求字符串。
 *
 * 只给迁移用：登录时用它算出"这个账号在旧代码下写进了哪个分区"，再把那个分区的
 * 数据改挂到新口径的分区上（见 SqliteStore.reassignAccountDataOwner）。没有它，
 * 修复会让已登录过的账号认不出自己旧代码期间写下的数据（定时任务、会话全部消失）。
 */
export const pickLegacyAccountOwnerId = (user: Record<string, unknown> | null | undefined): string => {
  const yid = typeof user?.yid === 'string' ? user.yid.trim() : '';
  if (yid) return yid;
  const userId = typeof user?.userId === 'string' ? user.userId.trim() : '';
  if (userId) return userId;
  return typeof user?.id === 'string' ? user.id.trim() : '';
};

/** 归一成落库用的归属键；没有有效账号时统一落 LOCAL。 */
export const buildAccountOwnerKey = (user: Record<string, unknown> | null | undefined): string => {
  const id = pickAccountOwnerId(user);
  return id ? `${ACCOUNT_OWNER_KEY_PREFIX}${id}` : LOCAL_ACCOUNT_OWNER_KEY;
};

/** 旧口径的归属键，只给迁移用（见 pickLegacyAccountOwnerId）。 */
export const buildLegacyAccountOwnerKey = (user: Record<string, unknown> | null | undefined): string => {
  const id = pickLegacyAccountOwnerId(user);
  return id ? `${ACCOUNT_OWNER_KEY_PREFIX}${id}` : LOCAL_ACCOUNT_OWNER_KEY;
};