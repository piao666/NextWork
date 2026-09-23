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
 * 从用户对象里取归属 id。优先级与主进程既有的 getAuthUserId 对齐（yid → userId），
 * 末尾回落到 `id`：旧登录通道（短信登录）只写 kv 的 user_config.userInfo，那条记录
 * 用的是 `id` 字段，不认它的话旧通道用户会全部挤进 'local' 分区。
 */
export const pickAccountOwnerId = (user: Record<string, unknown> | null | undefined): string => {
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