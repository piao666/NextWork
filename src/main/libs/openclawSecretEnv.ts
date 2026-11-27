const ENV_PLACEHOLDER_PATTERN = /\$\{([A-Z0-9_]+)\}/g;

/**
 * 不进 openclaw.json `${VAR}` 占位符、但**必须**参与「是否硬重启」比较的键。
 *
 * 云平台 Agent-CLI(nextclaw)的 4 个变量按设计只被引擎内的 CLI 现读、不写占位符
 * （见 nextclawAgentCli.ts 的说明）——于是 `collectReferencedEnvVarNames` 扫描
 * openclaw.json 时看不见它们，token 从「空(登出态 fork)」翻转到「有值(重登)」
 * 会被 referenced 过滤抹掉，`secretEnvVarsChanged=false` → 引擎不换进程 →
 * CLI 在引擎里读到的还是空 token，报 exit 3「未登录或 CLI 凭证未就绪」
 * （2026-11-16 客户现场：短信登录 16:34:21 该 sync 判 unchanged，16:34:39
 * 建账号即失败）。这里把它们并入强制比较集合治本：所有走 syncOpenClawConfig
 * 的登录路径自动正确，无需逐个调用点打补丁。
 *
 * 只在「值真的变了」时才触发重启：AES 密钥/ BASE_URL 是常量，唯一会变的
 * ACCESS_TOKEN 只在登录/换账号时落库（被动 token 刷新走主进程内部的
 * saveAuthTokens，不触发 sync），不会演成重启风暴。
 *
 * ⚠️ 键名与 nextclawAgentCli.ts 的 buildNextclawAgentCliEnvVars 一一对应，
 * 对应关系由 nextclawAgentCli.test.ts 的防漂移断言锁死（本文件刻意不 import
 * 它，避免把 electron 依赖带进这个纯工具模块及其测试）。
 */
export const ALWAYS_COMPARE_SECRET_ENV_VAR_KEYS = [
  'LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN',
  'LOBSTER_APIKEY_NEXTCLAW_BASE_URL',
  'LOBSTER_APIKEY_NEXTCLAW_AES_REQUEST_KEY',
  'LOBSTER_APIKEY_NEXTCLAW_AES_RESPONSE_KEY',
] as const;

export const collectReferencedEnvVarNames = (value: unknown): Set<string> => {
  const source = typeof value === 'string' ? value : JSON.stringify(value);
  const names = new Set<string>();
  if (!source) return names;

  for (const match of source.matchAll(ENV_PLACEHOLDER_PATTERN)) {
    names.add(match[1]);
  }

  return names;
};

/**
 * 把「不进占位符但必须比较」的键并入 referenced 集合，供
 * pickReferencedSecretEnvVars 消费。空→有值、换账号都会因此被
 * secretEnvVarsChanged 感知到。
 */
export const expandReferencedSecretEnvVarNames = (referenced: Set<string>): Set<string> =>
  new Set([...referenced, ...ALWAYS_COMPARE_SECRET_ENV_VAR_KEYS]);

export const pickReferencedSecretEnvVars = (
  env: Record<string, string>,
  referencedNames: Set<string>,
): Record<string, string> => {
  const picked: Record<string, string> = {};
  for (const key of Object.keys(env).sort()) {
    if (referencedNames.has(key)) {
      picked[key] = env[key];
    }
  }
  return picked;
};
