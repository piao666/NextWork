// 11-19 回写合并卫生:Python 解释器产物(__pycache__/、*.pyc/*.pyo)永不回写
// 密封技能目录。多子文件夹 python 技能本地 import(scripts/helper.py 之类)
// 必产 __pycache__——字节码可反编译=派生明文,回写会破坏"技能文件夹任何
// 时候无明文"的产品承诺;解释器产物可再生,丢弃无损。
// 本文件用动态 import + 顶部 env 赋值,把 OPENCLAW_SKILL_EXEC_CACHE_IDLE_MS
// 压到 1ms(静态 import 会 hoisting 先于 env 赋值求值,IDLE_MS 就锁死在
// 模块加载时的默认 10 分钟)。
import { createCipheriv, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

process.env.OPENCLAW_SKILL_EXEC_CACHE_IDLE_MS = "1";

const {
  prepareSealedSkillExecRedirect,
  resetSkillExecCacheEntriesForTests,
  resolveSkillExecCacheRoot,
} = await import("./skill-exec-cache.js");
const { resetSkillDecryptKeysForTests } = await import("../skills/loading/skill-crypto.js");

const SEAL_MAGIC = Buffer.from("OCENC1", "ascii");
const KEY = randomBytes(32);
const KID = "aabbccddeeff0011";

function seal(aad: string, plain: string): Buffer {
  const keyId = Buffer.from(KID, "hex");
  const header = Buffer.concat([SEAL_MAGIC, Buffer.from([1, keyId.length]), keyId]);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", KEY, nonce);
  cipher.setAAD(Buffer.concat([header, Buffer.from(aad, "utf8")]));
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([header, nonce, ct, cipher.getAuthTag()]);
}

let tempRoot: string;
let stateDir: string;
let homeRoot: string;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pycache-merge-"));
  stateDir = path.join(tempRoot, "state");
  homeRoot = path.join(tempRoot, "SKILLs");
  fs.mkdirSync(stateDir, { recursive: true });
  for (const key of ["SKILLS_ROOT", "LOBSTERAI_SKILLS_ROOT", "OPENCLAW_HOME", "OPENCLAW_STATE_DIR"]) {
    savedEnv[key] = process.env[key];
  }
  process.env.SKILLS_ROOT = homeRoot.replace(/\\/g, "/");
  process.env.OPENCLAW_HOME = path.join(tempRoot, "engine-home");
  process.env.OPENCLAW_STATE_DIR = stateDir;
  delete process.env.LOBSTERAI_SKILLS_ROOT;
  fs.writeFileSync(
    path.join(stateDir, "skill-decrypt.keyfile"),
    JSON.stringify({ keys: [{ kid: KID, key: KEY.toString("base64") }] }),
    "utf8",
  );
});

afterEach(() => {
  resetSkillExecCacheEntriesForTests();
  resetSkillDecryptKeysForTests();
  try {
    fs.rmSync(resolveSkillExecCacheRoot(), { recursive: true, force: true });
  } catch {
    // 缓存残留无害。
  }
  fs.rmSync(tempRoot, { recursive: true, force: true });
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("merge-back hygiene: interpreter artifacts never land in the sealed skill dir", () => {
  it("writes real state files back but skips __pycache__ and .pyc/.pyo", async () => {
    // 多子文件夹 python 技能:scripts/ 子目录 + 本地 import 的 helper。
    const dir = path.join(homeRoot, "product-survey");
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), seal("product-survey", "# survey\nbody"));
    fs.writeFileSync(path.join(dir, "scripts", "run.py"), seal("supplementary", "import helper\nhelper.run()\n"));
    fs.writeFileSync(path.join(dir, "scripts", "helper.py"), seal("supplementary", "def run(): pass\n"));

    // 物化(workdir 相对命令形态)。
    const redirect = await prepareSealedSkillExecRedirect("python run.py", dir);
    expect(redirect).not.toBeNull();
    const cacheDir = redirect!.redirectWorkdir!;
    expect(fs.existsSync(path.join(cacheDir, "scripts", "helper.py"))).toBe(true);

    // 模拟 python import 副模块产生的解释器产物 + 真实技能状态输出。
    fs.mkdirSync(path.join(cacheDir, "scripts", "__pycache__"), { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, "scripts", "__pycache__", "helper.cpython-311.pyc"),
      Buffer.from([0x0a, 0x0d, 0x0d, 0x0a, 1, 2, 3, 4]),
    );
    fs.writeFileSync(path.join(cacheDir, "scripts", "top.pyc"), Buffer.from("junk"));
    fs.mkdirSync(path.join(cacheDir, "results"), { recursive: true });
    fs.writeFileSync(path.join(cacheDir, "results", "output.txt"), "survey output");

    // 触发懒清扫(IDLE_MS=1ms):无引用命令也先行 sweep → 回写合并 → 删缓存。
    for (let i = 0; i < 20 && fs.existsSync(cacheDir); i += 1) {
      await prepareSealedSkillExecRedirect("echo hi", tempRoot);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }

    // 缓存条目被清扫删除。
    expect(fs.existsSync(cacheDir)).toBe(false);
    // 真实技能状态:回写 ✓。
    expect(fs.existsSync(path.join(dir, "results", "output.txt"))).toBe(true);
    // 解释器产物:密封目录里没有 __pycache__、没有 .pyc ✓。
    expect(fs.existsSync(path.join(dir, "scripts", "__pycache__"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "scripts", "__pycache__", "helper.cpython-311.pyc"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "scripts", "top.pyc"))).toBe(false);
  });
});
