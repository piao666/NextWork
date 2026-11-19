/**
 * 11-17 全文件加密:exec 物化缓存(密封技能目录 → 执行缓存)。
 *
 * 装机后技能文件夹全密文(除用户自有运行时文件);脚本执行需要明文。本模块把
 * 命令引用的密封技能目录整树解密到**平台缓存目录**(非 userData/非技能文件夹,
 * 产品拍板:技能文件夹任何时候无明文;执行期明文存在于缓存目录——不防本机
 * 同用户主动取证的 §1 边界):
 *   win32: %LOCALAPPDATA%/<AppName>/skill-exec-cache/
 *   darwin: ~/Library/Caches/<AppName>/skill-exec-cache/
 *   linux: ~/.cache/<AppName>/skill-exec-cache/
 *   AppName = basename(dirname(OPENCLAW_HOME))(userData 目录名,含 dev/test
 *   profile 区分);缺 env 时回退 'NextWork'。
 *
 * 生命周期:prepare 时物化(幂等,整树刷新);条目 lastUsed 懒清扫(idle >
 * SKILL_EXEC_CACHE_IDLE_MS,默认 10 分钟——后台进程存活期顺延,Windows 删
 * 除被占用文件失败即自动顺延);应用侧在 spawn 引擎前全量清扫兜底。
 * 清扫时**回写合并**:缓存里新增/修改的非密封映射文件回写真实目录(有状态
 * 技能的输出/账号);对密封文件本身的修改拒绝回写(加密技能不可变)。
 *
 * 命令改写:路径 token 里的 `<prefix>skills/<name>`(绝对/相对/SKILLs junction
 * 形态,大小写不敏感,边界防误配)→ `<cacheRoot>/<name>`。候选根两处:引擎
 * 技能家(SKILLS_ROOT/LOBSTERAI_SKILLS_ROOT env——INDEX/能力通告给模型的
 * 绝对路径指向这里,目录名就是大写 SKILLs)与 workspace `<cwd>/skills`
 * (相对/链接形态);同名时家优先(装机产物形态)。名字先做字符串预筛,只对
 * 命中目录做密封扫描,避免每次 exec 全树走家。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  decryptSkillFileToBuffer,
} from "../skills/loading/skill-crypto.js";

const SKILL_EXEC_CACHE_DIR_NAME = "skill-exec-cache";
const DEFAULT_IDLE_MS = 10 * 60 * 1000;
const IDLE_MS = readPositiveEnvInt("OPENCLAW_SKILL_EXEC_CACHE_IDLE_MS") ?? DEFAULT_IDLE_MS;

function readPositiveEnvInt(name: string): number | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** 平台缓存根(见模块头注);解析失败回退 os.tmpdir 下专属目录。 */
export function resolveSkillExecCacheRoot(): string {
  const home = resolveOpenClawHome();
  const appName = home ? path.basename(path.dirname(home)) : "NextWork";
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) return path.join(localAppData, appName, SKILL_EXEC_CACHE_DIR_NAME);
  } else if (process.platform === "darwin") {
    const userHome = os.homedir();
    if (userHome) return path.join(userHome, "Library", "Caches", appName, SKILL_EXEC_CACHE_DIR_NAME);
  } else {
    const xdg = process.env.XDG_CACHE_HOME;
    const userHome = os.homedir();
    const base = xdg || (userHome ? path.join(userHome, ".cache") : undefined);
    if (base) return path.join(base, appName, SKILL_EXEC_CACHE_DIR_NAME);
  }
  return path.join(os.tmpdir(), `${appName}-${SKILL_EXEC_CACHE_DIR_NAME}`);
}

function resolveOpenClawHome(): string | undefined {
  const raw = process.env.OPENCLAW_HOME;
  return raw ? path.resolve(raw) : undefined;
}

export function isSkillExecCachePath(absolutePath: string): boolean {
  const root = resolveSkillExecCacheRoot();
  const normalized = path.resolve(absolutePath);
  return process.platform === "win32" || process.platform === "darwin"
    ? normalized.toLowerCase().startsWith(root.toLowerCase() + path.sep)
    : normalized.startsWith(root + path.sep);
}

// ── 命令改写 ──────────────────────────────────────────────────────────────────

/** 候选根:引擎技能家(SKILLS_ROOT env,优先)与 workspace `<cwd>/skills`。 */
function skillRootCandidates(cwd: string): string[] {
  const roots: string[] = [];
  const envRoot = process.env.SKILLS_ROOT ?? process.env.LOBSTERAI_SKILLS_ROOT;
  if (envRoot && path.isAbsolute(envRoot)) {
    roots.push(path.resolve(envRoot));
  }
  roots.push(path.join(cwd, "skills"));
  return roots;
}

/**
 * 命令是否以任一 `skills/<name>` 形态引用该技能(大小写不敏感——技能家目录
 * 名就是 SKILLs)。仅字符串预筛:宁可宽筛(误筛只多一次目录密封检查)。
 */
function commandReferencesSkillName(command: string, name: string): boolean {
  const escaped = escapeRegExp(name);
  return new RegExp(
    `(?:^|[\\s"'=(;&|]|[\\\\/])skills[\\\\/]${escaped}(?![\\w.\\-])`,
    "i",
  ).test(command);
}

/**
 * 列出命令引用到的密封技能目录(name → 真实目录)。只扫命令里出现的名字
 * (不做全量索引);cwd 无 skills 目录或读失败 → 跳过该根(静默)。
 * 11-18 修复:原实现只扫 `<cwd>/skills`,漏掉技能家绝对路径形态——INDEX/
 * 能力通告给模型的是家路径(SKILLs 大写),模型照用即漏(python 直接把
 * OCENC1 密文当源码跑,报 PEP 263 Non-UTF-8)。
 */
function collectReferencedSealedSkills(command: string, cwd: string): Map<string, string> {
  const candidates = new Map<string, string>();
  for (const root of skillRootCandidates(cwd)) {
    let entries: Array<fs.Dirent>;
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      // 根不存在(workspace 无 skills 目录或家 env 未设)。
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || candidates.has(entry.name)) continue;
      if (!commandReferencesSkillName(command, entry.name)) continue;
      const dir = path.join(root, entry.name);
      if (dirContainsSealedFile(dir)) {
        candidates.set(entry.name, dir);
      }
    }
  }
  return candidates;
}

function dirContainsSealedFile(dir: string): boolean {
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (dirContainsSealedFile(p)) return true;
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const fd = fs.openSync(p, "r");
        try {
          const head = Buffer.alloc(6);
          const read = fs.readSync(fd, head, 0, 6, 0);
          if (read === 6 && head.toString("ascii") === "OCENC1") return true;
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        // 单文件读失败不否决整个目录。
      }
    }
  } catch {
    // 目录读失败视为无密封文件。
  }
  return false;
}

/**
 * 改写命令中引用密封技能目录的路径 token:
 * `<prefix>skills[/\\]<name>` → `<cacheRoot>/<name>`(prefix 任意路径字符——
 * 绝对形态整个换掉;相对形态 ^skills/… 同样换)。大小写不敏感(SKILLs junction
 * 形态也被 `skills` 段命中);<name> 后必须是非路径字符(防 skills/name-x 误配
 * 到 skills/name)。
 */
export function rewriteSealedSkillCommandPaths(
  command: string,
  sealedNames: ReadonlySet<string>,
): { command: string; referenced: string[] } {
  const cacheRoot = resolveSkillExecCacheRoot();
  const referenced: string[] = [];
  let rewritten = command;
  for (const name of sealedNames) {
    const escaped = escapeRegExp(name);
    // 形态一:带前缀(绝对/相对多级)——把到 skills/<name> 为止的整段路径换掉。
    const withPrefix = new RegExp(
      `[\\w.\\-\\\\/:~]*[\\\\/]skills[\\\\/]${escaped}(?![\\w.\\-])`,
      "gi",
    );
    // 形态二:行首/空白后的裸相对形态(^ 或非路径字符后)。
    const bare = new RegExp(`(^|[\\s\"'=(;&|])skills[\\\\/]${escaped}(?![\\w.\\-])`, "gi");
    let hit = false;
    const replacement = `${cacheRoot.replace(/\\/g, "/")}/${name}`;
    rewritten = rewritten.replace(withPrefix, () => {
      hit = true;
      return replacement;
    });
    rewritten = rewritten.replace(bare, (_full: string, lead: string) => {
      hit = true;
      return `${lead}${replacement}`;
    });
    if (hit) referenced.push(name);
  }
  return { command: rewritten, referenced };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ── 物化与生命周期 ────────────────────────────────────────────────────────────

type CacheEntry = {
  skillName: string;
  lastUsedAt: number;
  /** 物化时真实目录里为密封文件的相对路径集(回写合并时的不可变集)。 */
  sealedRelPaths: Set<string>;
  realDir: string;
  cacheDir: string;
};

// 进程级注册表(网关进程内共享;重启由应用侧启动清扫兜底)。
const ENTRIES: Map<string, CacheEntry> = new Map<string, CacheEntry>();

/**
 * cwd(或其祖先)是否正好是技能根下的一个技能目录,且该目录含密封文件。
 * 是 → 返回 {skillName, skillDir}(skillDir = 该技能目录绝对路径);
 * 否 → undefined(常规 workspace,零开销)。
 * 11-18c:模型常用形态是把 workdir 直接设成技能目录跑相对命令
 * (`python get_os_info.py`,命令里没有任何 skills 字样)——快筛必然漏,
 * 用 cwd 反推兜住:cwd 恰是 <skillsRoot>/<name> 时文件就在脚下。
 */
function findEnclosingSealedSkillDir(cwd: string): { skillName: string; skillDir: string } | undefined {
  if (!cwd || !path.isAbsolute(cwd)) {
    return undefined;
  }
  const current = path.resolve(cwd);
  for (const root of skillRootCandidates(current)) {
    const rootNormalized = path.resolve(root);
    // 情形一:cwd 就是 <root>/<name>。
    const parent = path.dirname(current);
    if (samePath(parent, rootNormalized)) {
      const name = path.basename(current);
      const dir = path.join(rootNormalized, name);
      if (dirContainsSealedFile(dir)) {
        return { skillName: name, skillDir: dir };
      }
      continue;
    }
    // 情形二:cwd 在技能目录更深处(<root>/<name>/<sub>)。
    if (!current.toLowerCase().startsWith(rootNormalized.toLowerCase() + path.sep)) {
      continue;
    }
    const rel = current.slice(rootNormalized.length + path.sep.length);
    const segments = rel.split(path.sep);
    if (segments.length === 0 || !segments[0]) {
      continue;
    }
    const name = segments[0];
    const dir = path.join(rootNormalized, name);
    if (samePath(dir, current) || current.toLowerCase().startsWith(dir.toLowerCase() + path.sep)) {
      if (dirContainsSealedFile(dir)) {
        return { skillName: name, skillDir: dir };
      }
    }
  }
  return undefined;
}

function samePath(a: string, b: string): boolean {
  const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
  const na = path.resolve(a);
  const nb = path.resolve(b);
  return caseInsensitive ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/**
 * exec 前钩子:检测命令引用的密封技能 → 物化到缓存 + 改写命令。无引用返回
 * null(零改写)。物化幂等:每次整树刷新(真实目录可能刚升级/回写过)。
 * 11-18c 三断点修复:
 * ① 快筛大小写不敏感(技能家目录名就是大写 SKILLs);
 * ② 调用方曾传 params.cwd —— ExecToolArgs 没有该字段恒 undefined,钩子里
 *   path.join(undefined,"skills") 抛 "The \"path\" argument..."(实测凡命令
 *   含 SKILLs 字样的 exec 全炸);调用方已改为 workdir/defaultCwd,这里再
 *   兜底非字符串;
 * ③ **workdir 直接落在密封技能目录内**且命令为相对形态(`python
 *   get_os_info.py`,无任何 skills 字样)——快筛必然漏,cwd 反推兜住,
 *   物化后由调用方把 workdir 换到缓存目录。
 */
export async function prepareSealedSkillExecRedirect(
  command: string,
  cwd: string,
): Promise<{ command: string; redirectWorkdir?: string } | null> {
  sweepIdleEntries();
  if (!command || typeof command !== "string") {
    return null;
  }
  // cwd 恒非字符串防御:调用方(exec-run)兜底为 "",但任何下游
  // path.join(undefined) 都是难解的 TypeError(11-18c 实测教训)。
  const effectiveCwd = typeof cwd === "string" ? cwd : "";
  if (!/skills/i.test(command)) {
    // 命令不含 skills 字样:只有当 cwd 本身在密封技能目录内(即 cwd 或其
    // 祖先 = SKILLS_ROOT/<name>)才可能引用密封文件,做一次定位检查。
    const enclosing = findEnclosingSealedSkillDir(effectiveCwd);
    if (!enclosing) {
      return null;
    }
    // 相对形态:物化整树后**改写 workdir 到缓存目录**(命令本身不动——相对
    // 引用在缓存副本下解析成明文文件)。返回 {command} 但语义是"已处置"。
    const cacheRoot = resolveSkillExecCacheRoot();
    const cacheDir = path.join(cacheRoot, enclosing.skillName);
    const sealedRelPaths = materializeSealedSkillDir(enclosing.skillDir, cacheDir, enclosing.skillName);
    if (!sealedRelPaths) {
      return null;
    }
    ENTRIES.set(enclosing.skillName, {
      skillName: enclosing.skillName,
      lastUsedAt: Date.now(),
      sealedRelPaths,
      realDir: enclosing.skillDir,
      cacheDir,
    });
    // 命令原样返回,但**workdir 换到缓存目录**(携带在 redirectWorkdir)——
    // 相对引用(get_os_info.py)在明文物化树下解析。绝对形态命令不走本分支
    // (含 skills 字样已被改写)。
    return { command, redirectWorkdir: cacheDir };
  }
  const candidates = collectReferencedSealedSkills(command, effectiveCwd);
  if (candidates.size === 0) return null;
  const { command: rewritten, referenced } = rewriteSealedSkillCommandPaths(
    command,
    new Set(candidates.keys()),
  );
  if (referenced.length === 0) return null;
  const cacheRoot = resolveSkillExecCacheRoot();
  let materializationFailed = false;
  for (const name of referenced) {
    const realDir = candidates.get(name);
    if (!realDir) continue;
    const cacheDir = path.join(cacheRoot, name);
    const sealedRelPaths = materializeSealedSkillDir(realDir, cacheDir, name);
    if (sealedRelPaths) {
      ENTRIES.set(name, {
        skillName: name,
        lastUsedAt: Date.now(),
        sealedRelPaths,
        realDir,
        cacheDir,
      });
    } else {
      // 解密失败(缺钥/退役钥):放弃改写,命令按原样执行并自然报错——
      // fail-loud 落在 exec 侧(见 materializeSealedSkillDir 注释)。改写到
      // 不存在的缓存路径只会更误导("No such file"而非可识别的密文报错)。
      materializationFailed = true;
    }
  }
  if (materializationFailed) return null;
  return { command: rewritten };
}

/**
 * 整树物化:真实目录 → 缓存目录。密封文件解密(SKILL.md 用目录名 AAD,其余用
 * supplementary 固定 AAD);非密封(用户自有/运行时产物)原样拷贝——脚本看到
 * 完整一致的目录。返回真实目录里的密封相对路径集;无法解密返回 null(调用方
 * 放弃改写,命令按原样执行并自然报错——fail-loud 落在 exec 侧)。
 */
function materializeSealedSkillDir(realDir: string, cacheDir: string, skillName: string): Set<string> | null {
  const sealedRelPaths = new Set<string>();
  try {
    const walk = (dir: string, rel: string): boolean => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const src = path.join(dir, entry.name);
        const dest = path.join(cacheDir, rel, entry.name);
        const relPath = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          fs.mkdirSync(dest, { recursive: true });
          if (!walk(src, relPath)) return false;
          continue;
        }
        if (!entry.isFile()) continue;
        const bytes = fs.readFileSync(src);
        if (bytes.length >= 6 && bytes.subarray(0, 6).toString("ascii") === "OCENC1") {
          // SKILL.md 用目录名 AAD;附属文件用 supplementary 固定 AAD(缓冲区级
          // 解密——附属文件是二进制,字符串变体会有损)。
          const aadName = entry.name === "SKILL.md" ? skillName : "supplementary";
          const plain = decryptSkillFileToBuffer({ bytes, dirName: aadName });
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, plain);
          sealedRelPaths.add(relPath);
        } else {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(src, dest);
        }
      }
      return true;
    };
    fs.mkdirSync(cacheDir, { recursive: true });
    if (!walk(realDir, "")) return null;
    return sealedRelPaths;
  } catch (error) {
    console.warn(
      `[skill-exec-cache] failed to materialize sealed skill "${skillName}":`,
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

/** 懒清扫:idle 超时的条目做回写合并后删除;Windows 占用失败自动顺延。 */
function sweepIdleEntries(): void {
  const now = Date.now();
  for (const [name, entry] of ENTRIES) {
    if (now - entry.lastUsedAt < IDLE_MS) continue;
    mergeBackCacheEntry(entry);
    try {
      fs.rmSync(entry.cacheDir, { recursive: true, force: true });
      ENTRIES.delete(name);
    } catch {
      // Windows 文件占用等:条目保留,下次再试。
    }
  }
}

/**
 * 回写合并:缓存里新增/修改的非密封映射文件 → 回写真实目录(有状态技能的
 * 输出/账号);密封集内的修改拒绝回写并告警(加密技能不可变)。
 * 11-19 增补:Python 解释器产物(`__pycache__/`、`*.pyc`/`*.pyo`)永不回写
 * ——多子文件夹 python 技能本地 import 必产 __pycache__,字节码可反编译,
 * 回写等于把派生明文塞进"任何时候无明文"的密封技能目录;且可再生,丢弃
 * 无损。回写仅限真正的技能状态(输出/账号/配置)。
 */
function mergeBackCacheEntry(entry: CacheEntry): void {
  try {
    const walk = (dir: string, rel: string): void => {
      for (const fsEntry of fs.readdirSync(dir, { withFileTypes: true })) {
        const src = path.join(dir, fsEntry.name);
        const relPath = rel ? `${rel}/${fsEntry.name}` : fsEntry.name;
        if (fsEntry.isDirectory()) {
          if (fsEntry.name === "__pycache__") {
            continue;
          }
          walk(src, relPath);
          continue;
        }
        if (!fsEntry.isFile()) continue;
        if (fsEntry.name.endsWith(".pyc") || fsEntry.name.endsWith(".pyo")) {
          continue;
        }
        const dest = path.join(entry.realDir, relPath);
        if (entry.sealedRelPaths.has(relPath)) {
          const changed = !fs.existsSync(dest) || !fileEquals(src, dest);
          if (changed) {
            console.warn(
              `[skill-exec-cache] refusing to merge a modified sealed skill file back (immutable): ${relPath}`,
            );
          }
          continue;
        }
        // 新文件或内容变化 → 回写。
        if (!fs.existsSync(dest) || !fileEquals(src, dest)) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(src, dest);
        }
      }
    };
    walk(entry.cacheDir, "");
  } catch (error) {
    console.warn(
      `[skill-exec-cache] merge-back failed for "${entry.skillName}" (retry next sweep):`,
      error instanceof Error ? error.message : String(error),
    );
  }
}

function fileEquals(a: string, b: string): boolean {
  try {
    const statA = fs.statSync(a);
    const statB = fs.statSync(b);
    if (statA.size !== statB.size) return false;
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}

/** Test-only:清空条目(不动磁盘)。 */
export function resetSkillExecCacheEntriesForTests(): void {
  ENTRIES.clear();
}
