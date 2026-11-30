/**
 * Shell execution helpers.
 *
 * Resolves platform shell commands and sanitizes binary output.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { AnsiSequenceStripper } from "../../packages/terminal-core/src/ansi-sequences.js";
import { stripAnsiForStreamChunk } from "../../packages/terminal-core/src/ansi.js";
import { pruneMapToMaxSize } from "../infra/map-size.js";
import { getBinDir } from "./config.js";

type ShellConfig = {
  shell: string;
  args: string[];
} & ({ commandTransport: "argv" } | { commandTransport: "stdin" });

type ShellCommandInvocation =
  | { argv: [string, ...string[]]; input?: undefined; stdin: "ignore" }
  | { argv: [string, ...string[]]; input: string; stdin: "pipe" };

function createArgvShellConfig(shell: string, args: string[]): ShellConfig {
  return { shell, args, commandTransport: "argv" };
}

function resolvePowerShellPath(): string {
  // Prefer PowerShell 7 when available; PS 5.1 lacks "&&" support.
  const programFiles = process.env.ProgramFiles || process.env.PROGRAMFILES || "C:\\Program Files";
  const pwsh7 = path.join(programFiles, "PowerShell", "7", "pwsh.exe");
  if (fs.existsSync(pwsh7)) {
    return pwsh7;
  }

  const programW6432 = process.env.ProgramW6432;
  if (programW6432 && programW6432 !== programFiles) {
    const pwsh7Alt = path.join(programW6432, "PowerShell", "7", "pwsh.exe");
    if (fs.existsSync(pwsh7Alt)) {
      return pwsh7Alt;
    }
  }

  const pwshInPath = resolveShellFromPath("pwsh");
  if (pwshInPath) {
    return pwshInPath;
  }

  const systemRoot = process.env.SystemRoot || process.env.WINDIR;
  if (systemRoot) {
    const candidate = path.join(
      systemRoot,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return "powershell.exe";
}

// Non-interactive placeholder shells that reject "-c"-style invocations.
// macOS LaunchDaemon service users commonly use /usr/bin/false so login sessions
// cannot be opened; honoring SHELL in that case causes every exec to exit 1.
// See https://github.com/openclaw/openclaw/issues/69077.
const NON_INTERACTIVE_SHELLS = new Set(["false", "nologin"]);

function isNonInteractiveShell(shellPath: string): boolean {
  if (!shellPath) {
    return false;
  }
  return NON_INTERACTIVE_SHELLS.has(path.basename(shellPath));
}

function getPosixShellArgs(shellPath: string): string[] {
  switch (path.basename(shellPath)) {
    case "bash":
      return ["--noprofile", "--norc", "-c"];
    case "zsh":
      return ["-f", "-c"];
    case "fish":
      return ["--no-config", "-c"];
    default:
      return ["-c"];
  }
}

function resolveWindowsBashPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const candidates = [env.ProgramFiles, env["ProgramFiles(x86)"]]
    .filter((dir): dir is string => Boolean(dir?.trim()))
    .map((dir) => path.join(dir, "Git", "bin", "bash.exe"));
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return resolveShellFromPath("bash.exe", env) ?? resolveShellFromPath("bash", env);
}

const WINDOWS_GIT_BASH_CACHE_LIMIT = 16;
const windowsGitBashUsrBinCache = new Map<string, string | undefined>();
let defaultWindowsGitBashUsrBinResolved = false;
let defaultWindowsGitBashUsrBin: string | undefined;

function resolveWindowsGitBashUsrBin(shellPath: string): string | undefined {
  const cacheKey = path.resolve(shellPath).toLowerCase();
  if (windowsGitBashUsrBinCache.has(cacheKey)) {
    return windowsGitBashUsrBinCache.get(cacheKey);
  }

  const normalized = path.normalize(shellPath);
  const shellName = path.basename(normalized).toLowerCase();
  const binDir = path.dirname(normalized);
  let gitRoot: string | undefined;
  if (
    (shellName === "bash.exe" || shellName === "bash") &&
    path.basename(binDir).toLowerCase() === "bin"
  ) {
    const parent = path.dirname(binDir);
    gitRoot = path.basename(parent).toLowerCase() === "usr" ? path.dirname(parent) : parent;
  }

  const usrBin = gitRoot ? path.join(gitRoot, "usr", "bin") : undefined;
  const resolved =
    gitRoot &&
    fs.existsSync(path.join(gitRoot, "cmd", "git.exe")) &&
    usrBin &&
    fs.existsSync(usrBin)
      ? usrBin
      : undefined;
  pruneMapToMaxSize(windowsGitBashUsrBinCache, WINDOWS_GIT_BASH_CACHE_LIMIT - 1);
  windowsGitBashUsrBinCache.set(cacheKey, resolved);
  return resolved;
}

function getWindowsGitBashUsrBin(shellPath?: string): string | undefined {
  if (process.platform !== "win32") {
    return undefined;
  }
  if (shellPath) {
    return resolveWindowsGitBashUsrBin(shellPath);
  }
  if (!defaultWindowsGitBashUsrBinResolved) {
    defaultWindowsGitBashUsrBinResolved = true;
    const resolvedShell = resolveWindowsBashPath();
    defaultWindowsGitBashUsrBin = resolvedShell
      ? resolveWindowsGitBashUsrBin(resolvedShell)
      : undefined;
  }
  return defaultWindowsGitBashUsrBin;
}

function isLegacyWslBashPath(shellPath: string): boolean {
  const normalized = shellPath.replace(/\//g, "\\").toLowerCase();
  return /(?:^|\\)windows\\(?:system32|sysnative)\\bash\.exe$/.test(normalized);
}

function resolveBashCommandConfig(shell: string): ShellConfig {
  if (isLegacyWslBashPath(shell)) {
    return { shell, args: ["-s"], commandTransport: "stdin" };
  }
  return createArgvShellConfig(
    shell,
    process.platform === "win32" ? ["-c"] : getPosixShellArgs(shell),
  );
}

export function buildShellCommandInvocation(
  command: string,
  config: ShellConfig,
): ShellCommandInvocation {
  if (config.commandTransport === "stdin") {
    // The legacy WSL launcher mangles command argv, so its -s mode must read the command from stdin.
    return { argv: [config.shell, ...config.args], input: command, stdin: "pipe" };
  }
  return { argv: [config.shell, ...config.args, command], stdin: "ignore" };
}

export function getShellConfig(customShellPath?: string): ShellConfig {
  if (customShellPath) {
    if (!fs.existsSync(customShellPath)) {
      throw new Error(`Custom shell path not found: ${customShellPath}`);
    }
    return createArgvShellConfig(customShellPath, getPosixShellArgs(customShellPath));
  }

  if (process.platform === "win32") {
    // Use PowerShell instead of cmd.exe on Windows.
    // Problem: Many Windows system utilities (ipconfig, systeminfo, etc.) write
    // directly to the console via WriteConsole API, bypassing stdout pipes.
    // When Node.js spawns cmd.exe with piped stdio, these utilities produce no output.
    // PowerShell properly captures and redirects their output to stdout.
    return createArgvShellConfig(resolvePowerShellPath(), [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
    ]);
  }

  const rawEnvShell = process.env.SHELL?.trim();
  const envShell = rawEnvShell && !isNonInteractiveShell(rawEnvShell) ? rawEnvShell : undefined;
  const shellName = envShell ? path.basename(envShell) : "";
  // Fish rejects common bashisms used by tools, so prefer bash when detected.
  if (shellName === "fish") {
    const bash = resolveShellFromPath("bash");
    if (bash) {
      return createArgvShellConfig(bash, getPosixShellArgs(bash));
    }
    const sh = resolveShellFromPath("sh");
    if (sh) {
      return createArgvShellConfig(sh, getPosixShellArgs(sh));
    }
  }
  if (envShell) {
    return createArgvShellConfig(envShell, getPosixShellArgs(envShell));
  }
  // Placeholder SHELL (or unset): prefer a resolved sh/bash on PATH so we do not
  // re-invoke the placeholder and get a spurious exitCode=1.
  const shell = resolveShellFromPath("sh") ?? resolveShellFromPath("bash") ?? "sh";
  return createArgvShellConfig(shell, getPosixShellArgs(shell));
}

/**
 * Windows PowerShell 的 `>` 重定向会让命令输出**被破坏两次**，agent 落盘后再读回来
 * 必然是乱码。两层都必须修，缺一层中文就是坏的（实测逐个排除过）：
 *
 * 1. **解码层**：`>` 走文本路径，PowerShell 先用 `[Console]::OutputEncoding` 解码
 *    native 命令的 stdout。5.1 的默认值是 OEM 代码页（中文机器上 936/GBK），而
 *    `dws`/`node` 输出 UTF-8 —— 中文在这一步就被按 GBK 误解了。典型产物是
 *    `"弘源·总部广场A座"` → `"寮樻簮路鎬婚儴骞垮満A搴?"`（模型 0927 实测报出的原话）。
 *    **不落盘时 PowerShell 透传字节、不解码**，所以只有落盘路径中招。
 * 2. **写入层**：`>` 是 `Out-File` 的语法糖，5.1 的默认编码是 UTF-16LE —— 落盘文件
 *    头两字节 `FF FE`，正文每个 ASCII 字符后跟一个 `\x00`。按 utf-8 / gbk / latin-1
 *    读都是满屏 NUL 或乱码。
 *
 * 两层叠加后模型的表现（0927 用户实测）：认出 BOM 后用 utf-16 读 → 报「JSON 中有控制
 * 字符」→ 反复换 gbk / latin-1 / binary / utf-8-sig 重读同一个文件十几轮，最后放弃
 * 并向用户报告「文件因 PowerShell 重定向产生了编码问题」。
 *
 * PowerShell 7 的 `Out-File` 默认已是无 BOM UTF-8（解码层仍受 Console 编码影响），但
 * 它不一定装了 —— `resolvePowerShellPath` 找不到 pwsh 7 时会回退到 System32 的 5.1，
 * 实测机器上就没装。所以两层都显式钉死，不依赖版本默认值。
 *
 * 写入层用 `-Encoding utf8` 而不是传 `[System.Text.UTF8Encoding]::new($false)`：后者在
 * `$PSDefaultParameterValues` 上会被参数校验直接拒绝（`Out-File:Encoding` 有 ValidateSet，
 * 只接受 unknown/string/unicode/bigendianunicode/utf8/utf7/utf32/ascii/default/oem），而
 * 这个集合在 5.1 里没有"无 BOM"的取值 —— 这是 PowerShell 5.1 的已知缺陷。所以落盘文件
 * 会带 UTF-8 BOM。相比默认的 UTF-16LE，这是决定性的改善：UTF-16LE 下按任何编码读都是
 * 满屏 `\x00`，报错毫无线索，模型只能瞎猜编码；BOM 下第一次按 utf-8 读就会拿到
 * `Unexpected UTF-8 BOM (decode using utf-8-sig)`，直接给出解法。
 *
 * 只覆盖"写文件"类 cmdlet 的默认参数。显式传了 `-Encoding` 的调用不受影响；PowerShell
 * 自身先写后读的闭环也不会被破坏（读写编码一致，Get-Content 会自动吃掉 BOM）。
 * 回归：设 `[Console]::OutputEncoding` 后，不落盘路径的输出字节与设置前**逐字节相同**
 * （实测对比过），因为那条路走字节透传、不经过解码。
 */
export function getShellEncodingPrelude(shell: string): string | undefined {
  if (process.platform !== "win32") {
    return undefined;
  }
  const shellName = path.basename(shell).toLowerCase();
  if (shellName !== "powershell.exe" && shellName !== "pwsh.exe") {
    return undefined;
  }
  return [
    // 必须排在最前：`>` 重定向走的是**文本**路径，PowerShell 会先用
    // [Console]::OutputEncoding 解码 native 命令的 stdout。5.1 的默认值是 OEM 代码页
    // （中文机器上 936/GBK），而 dws/node 输出的是 UTF-8 —— 中文在**解码那一刻**就毁了，
    // 后面怎么写盘都是乱码（实测 utf-8 字节被按 GBK 解成的「寮樻簮路鎬婚儴骞垮満A搴?」）。
    // 不落盘时 PowerShell 直接透传字节、不解码，所以只有落盘路径中招。
    // 这里必须传 Encoding 对象：Console.OutputEncoding 是 Encoding 属性，没有 ValidateSet
    // （与下面 $PSDefaultParameterValues 只吃字符串取值不同，两者机制不可互换）。
    // $OutputEncoding 同理，管的是 PowerShell 写给 native 命令 stdin 的编码。
    `[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)`,
    `$OutputEncoding=[System.Text.UTF8Encoding]::new($false)`,
    `$PSDefaultParameterValues['Out-File:Encoding']='utf8'`,
    `$PSDefaultParameterValues['Set-Content:Encoding']='utf8'`,
    `$PSDefaultParameterValues['Add-Content:Encoding']='utf8'`,
    `$PSDefaultParameterValues['Export-Csv:Encoding']='utf8'`,
    // Windows PowerShell 把 `curl` 装成了 `Invoke-WebRequest` 的别名，`wget` 同理。
    // 模型按类 Unix 习惯写 `curl -s -w "\n…%{http_code}" -X POST -H … -d …`，别名一个
    // 参数都不认，直接抛 `缺少参数"SessionVariable"` —— 请求根本没发出去，而模型会把
    // 这个解析错误当成「接口不通」（诊断包 ce6ed735 首轮即如此）。删掉别名后 `curl`
    // 落到 PATH 上的 curl.exe（Win10 1803+ 自带 C:\Windows\System32\curl.exe，Git for
    // Windows 也有），GNU 语法原样生效。只在 curl.exe 确实存在时删，否则保留别名，
    // 让报错退化成「找不到命令」而不是更难解释的参数错误。
    `if (Get-Command curl.exe -ErrorAction SilentlyContinue) { Remove-Item Alias:curl -ErrorAction SilentlyContinue }`,
    `if (Get-Command wget.exe -ErrorAction SilentlyContinue) { Remove-Item Alias:wget -ErrorAction SilentlyContinue }`,
  ].join(";");
}

export function getBashShellConfig(customShellPath?: string): ShellConfig {
  if (customShellPath) {
    if (!fs.existsSync(customShellPath)) {
      throw new Error(`Custom shell path not found: ${customShellPath}`);
    }
    return resolveBashCommandConfig(customShellPath);
  }

  if (process.platform === "win32") {
    const bash = resolveWindowsBashPath();
    if (bash) {
      return resolveBashCommandConfig(bash);
    }
    throw new Error("No bash shell found. Install Git for Windows or add bash.exe to PATH.");
  }

  if (fs.existsSync("/bin/bash")) {
    return resolveBashCommandConfig("/bin/bash");
  }

  const shell =
    resolveShellFromPath("bash") ??
    resolveShellFromWhich("bash") ??
    resolveShellFromPath("sh") ??
    "sh";
  return resolveBashCommandConfig(shell);
}

function resolveShellFromPath(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const envPath = env.PATH ?? "";
  if (!envPath) {
    return undefined;
  }
  const entries = envPath.split(path.delimiter).filter(Boolean);
  const executableNames =
    process.platform === "win32" && !path.extname(name) ? [`${name}.exe`, name] : [name];
  for (const executableName of executableNames) {
    for (const entry of entries) {
      const candidate = path.join(entry, executableName);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // Ignore missing or non-executable entries.
      }
    }
  }
  return undefined;
}

function resolveShellFromWhich(name: string): string | undefined {
  if (process.platform === "win32") {
    return undefined;
  }
  try {
    const result = spawnSync("which", [name], {
      encoding: "utf8",
      timeout: 5_000,
      windowsHide: true,
    });
    if (result.status !== 0 || !result.stdout) {
      return undefined;
    }
    const firstMatch = result.stdout.trim().split(/\r?\n/)[0]?.trim();
    return firstMatch || undefined;
  } catch {
    return undefined;
  }
}

function normalizeShellName(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  return path
    .basename(trimmed)
    .replace(/\.(exe|cmd|bat)$/i, "")
    .replace(/[^a-zA-Z0-9_-]/g, "");
}

export function detectRuntimeShell(): string | undefined {
  const overrideShell = process.env.OPENCLAW_SHELL?.trim();
  if (overrideShell) {
    const name = normalizeShellName(overrideShell);
    if (name) {
      return name;
    }
  }

  if (process.platform === "win32") {
    if (process.env.POWERSHELL_DISTRIBUTION_CHANNEL) {
      return "pwsh";
    }
    return "powershell";
  }

  const envShell = process.env.SHELL?.trim();
  if (envShell && !isNonInteractiveShell(envShell)) {
    const name = normalizeShellName(envShell);
    if (name) {
      return name;
    }
  }

  if (process.env.POWERSHELL_DISTRIBUTION_CHANNEL) {
    return "pwsh";
  }
  if (process.env.BASH_VERSION) {
    return "bash";
  }
  if (process.env.ZSH_VERSION) {
    return "zsh";
  }
  if (process.env.FISH_VERSION) {
    return "fish";
  }
  if (process.env.KSH_VERSION) {
    return "ksh";
  }
  if (process.env.NU_VERSION || process.env.NUSHELL_VERSION) {
    return "nu";
  }

  return undefined;
}

export function sanitizeBinaryOutput(
  text: string,
  options?: { ansiMode?: "standard" | "compat" },
): string {
  // Output callbacks are stream chunks, not true EOF. Preserve a pending CSI
  // visibly so a split final byte cannot leak from the following chunk.
  return sanitizeStrippedBinaryOutput(
    stripAnsiForStreamChunk(text, {
      compatibilityGrammar: options?.ansiMode === "compat",
    }),
  );
}

/** Keep one ANSI parser per process stream so control sequences can span callbacks. */
export function createStreamingBinaryOutputSanitizer(): (text: string) => string {
  const ansiStripper = new AnsiSequenceStripper();
  return (text) => sanitizeStrippedBinaryOutput(ansiStripper.write(text));
}

function sanitizeStrippedBinaryOutput(text: string): string {
  const scrubbed = text.replace(/[\p{Format}\p{Surrogate}]/gu, "");
  if (!scrubbed) {
    return scrubbed;
  }
  const chunks: string[] = [];
  for (const char of scrubbed) {
    const code = char.codePointAt(0);
    if (code == null) {
      continue;
    }
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      chunks.push(char);
      continue;
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      chunks.push(`\\x${code.toString(16).padStart(2, "0")}`);
      continue;
    }
    chunks.push(char);
  }
  return chunks.join("");
}

function getShellEnv(sourceEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const binDir = getBinDir();
  const pathKeys = Object.keys(sourceEnv).filter((key) => key.toLowerCase() === "path");
  // Node sorts Windows environment keys and passes only the first case-insensitive match.
  // Collapse duplicates before spawning so callers and child processes see the same PATH.
  const sourcePathKey = process.platform === "win32" ? pathKeys.toSorted()[0] : pathKeys[0];
  const pathKey = process.platform === "win32" ? "PATH" : (sourcePathKey ?? "PATH");
  const currentPath = sourcePathKey ? (sourceEnv[sourcePathKey] ?? "") : "";
  const pathEntries = currentPath.split(path.delimiter).filter(Boolean);
  const updatedPath = pathEntries.includes(binDir)
    ? currentPath
    : [binDir, currentPath].filter(Boolean).join(path.delimiter);
  const env = { ...sourceEnv };
  if (process.platform === "win32") {
    for (const key of pathKeys) {
      delete env[key];
    }
  }
  env[pathKey] = updatedPath;
  return env;
}

export function getBashShellEnv(
  shellPath?: string,
  sourceEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env = getShellEnv(sourceEnv);
  const usrBin = getWindowsGitBashUsrBin(shellPath);
  if (!usrBin) {
    return env;
  }

  const currentPath = env.PATH ?? "";
  const pathEntries = currentPath.split(path.delimiter).filter(Boolean);
  const normalizedUsrBin = usrBin.toLowerCase();
  env.PATH = [
    usrBin,
    ...pathEntries.filter((entry) => entry.toLowerCase() !== normalizedUsrBin),
  ].join(path.delimiter);
  return env;
}
