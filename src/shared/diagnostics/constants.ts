/**
 * 钉钉 dws 一键诊断 IPC 通道 + 结果结构。
 *
 * 背景：B 轨 dws 技能（calendar/minutes/todo/chat/…）同一个账号会在旧对话里报
 * 「缺少认证数据文件（~/.dws/.data 不存在）」，新对话却正常——根因是会话解析到了
 * 不同的 dws 可执行文件（PATH 上的旧版 1.0.30 读 ~/.dws/.data 文件式令牌，
 * 内置版 1.0.61 走 keychain）。这组通道把「二进制解析 / 存储 / 授权 / 日志 / 环境」
 * 一次性采集回来，不用靠猜。
 */

export const DingtalkDiagnosticsIpcChannel = {
  /** 采集并返回全套钉钉 dws 诊断数据（主进程同步采集，秒回）。 */
  Run: 'dingtalk:diagnostics:run',
} as const;
export type DingtalkDiagnosticsIpcChannel =
  typeof DingtalkDiagnosticsIpcChannel[keyof typeof DingtalkDiagnosticsIpcChannel];

/** 单个 spawn 探测项的结果（which/where、auth status、版本等）。 */
export interface DingtalkDiagnosticsProbe<T> {
  ok: boolean;
  value: T | null;
  /** 探测命令的原始 stdout/stderr（截断）。 */
  raw?: string;
  /** 失败原因。 */
  error?: string;
}

export interface DingtalkDiagnosticsPathState {
  /** userData 内置版 bin 目录（getDwsBinDir）。 */
  bundledBinDir: string;
  bundledBinDirExists: boolean;
  /** 内置版可执行文件路径（win32 为 .cmd）。 */
  bundledBinaryPath: string;
  bundledBinaryExists: boolean;
  /** 从 dws-tools/node_modules/dingtalk-workspace-cli/package.json 读到的真实版本。 */
  bundledInstalledVersion: string | null;
  /** PATH 上 dws 的版本（getPathDwsVersion，60s 缓存）。 */
  pathDwsVersion: string | null;
  /** which/where dws 的解析路径（取第一条）。 */
  pathResolvedBin: string | null;
  /** PATH 上解析出的 dws 是否旧于 keychain 迁移线（<1.0.53 → 会读 ~/.dws/.data）。 */
  pathIsOldPreKeychain: boolean | null;
  /** 产品锁定的内置版版本号。 */
  lockedBundledVersion: string;
  keychainMinVersion: string;
  npmRegistry: string;
  /** MCP 市场内置的 dingtalk-connector 插件及其钉死的 dws npm 包版本（污染源）。 */
  connector: {
    /** 运行时根目录（vendor/openclaw-runtime/current 解析后）。 */
    runtimeRoot: string | null;
    /** connector 脚本路径（存在才可能往里全局装旧 dws）。 */
    connectorPath: string | null;
    /** 钉死的 dws npm 包，如 dingtalk-workspace-cli@1.0.30。 */
    pinnedDwsPackage: string | null;
  };
}

export interface DingtalkDiagnosticsStorage {
  /** A 轨 token 文件（dingtalk-token.enc）是否存在。 */
  appTokenFileExists: boolean;
  /** A 轨 token 摘要（不含任何令牌明文）。 */
  appToken: {
    hasToken: boolean;
    corpId?: string;
    corpName?: string;
    userId?: string;
    userName?: string;
    /** 绝对毫秒。 */
    accessExpiresAt?: number;
    refreshExpiresAt?: number;
    /** 距 refresh 过期剩余毫秒（负=已过期）。 */
    refreshRemainingMs?: number | null;
    /** PAT 组织数据权限；undefined=旧 token 未记录。 */
    patGranted?: boolean;
  };
  /** B 轨 dws 存储探测。 */
  dwsStorage: {
    /** ~/.dws 目录是否存在。 */
    dotDwsDirExists: boolean;
    /** ~/.dws/.data 是否可读（Mac 旧版文件式令牌；新版走 keychain 这里正常不存在）。 */
    dotDataFileExists: boolean;
    dotDataFileReadable: boolean;
    /** DWS_CONFIG_DIR 是否被设置（未设置时 dws 落在默认 ~/.dws）。 */
    configDirOverride: string | null;
    /** DWS_DISABLE_KEYCHAIN 是否被设置（强制回退文件式存储）。 */
    disableKeychain: boolean;
  };
}

export interface DingtalkDiagnosticsAuth {
  /** A 轨：应用内扫码令牌状态（getDingtalkAuthStatus）。 */
  appAuth: {
    authenticated: boolean;
    corpId?: string;
    corpName?: string;
    userId?: string;
    userName?: string;
    expiresAt?: number;
    refreshExpiresAt?: number;
    patGranted?: boolean;
  };
  /** B 轨：dws CLI 认证状态（getDingtalkDwsAuth，30s 缓存）。 */
  dwsAuth: {
    authenticated: boolean;
    corpId?: string;
    corpName?: string;
    userId?: string;
    userName?: string;
    expiresAt?: string;
  };
  /** `dws auth status` 原样 JSON 输出探测（绕过缓存，看真实返回）。 */
  dwsAuthStatusRaw: DingtalkDiagnosticsProbe<unknown>;
  /** `dws --version` 绕过缓存探测。 */
  dwsVersionRaw: DingtalkDiagnosticsProbe<string>;
}

export interface DingtalkDiagnosticsLogs {
  /** cowork.log 里与 dingtalk/dws/环境构造相关的最近条目。 */
  filteredEntries: Array<{
    line: string;
    tag: string;
    level: string;
    message: string;
  }>;
  /** cowork.log 完整路径（供手动打开）。 */
  logPath: string;
  logFileExists: boolean;
}

export interface DingtalkDiagnosticsEnvironment {
  platform: NodeJS.Platform;
  arch: string;
  appVersion: string;
  packaged: boolean;
  userDataDir: string;
  appPath: string;
  /** process.env 里与 dws 相关变量的键（只看键名，不泄露值）。 */
  dwsEnvKeys: string[];
  /** 当前进程 PATH 里 dws-tools bin 是否已在最前（内置版占位）。 */
  bundledBinFirstInPath: boolean;
  /** PATH 上解析出的 node 版本（npm 安装用的它）。 */
  nodeVersion: string | null;
}

export interface DingtalkDiagnosticsResult {
  ok: boolean;
  /** 采集过程中的错误信息（不阻断，尽量多拿）。 */
  error?: string;
  collectedAt: number;
  environment: DingtalkDiagnosticsEnvironment;
  pathState: DingtalkDiagnosticsPathState;
  storage: DingtalkDiagnosticsStorage;
  auth: DingtalkDiagnosticsAuth;
  logs: DingtalkDiagnosticsLogs;
}