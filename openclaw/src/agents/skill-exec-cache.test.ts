// 11-18 回归:exec 物化改写必须覆盖技能家绝对路径形态(SKILLS_ROOT env,
// 目录名大写 SKILLs)。原实现快筛大小写敏感且只扫 <cwd>/skills,模型按
// INDEX 通告的家路径调用脚本时直接把 OCENC1 密文喂给 python(PEP 263
// Non-UTF-8)——与 11-18 读侧守卫漏装同构:守卫的存在依赖上游条件。
import { createCipheriv, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  prepareSealedSkillExecRedirect,
  resetSkillExecCacheEntriesForTests,
  resolveSkillExecCacheRoot,
} from "./skill-exec-cache.js";
import { resetSkillDecryptKeysForTests } from "../skills/loading/skill-crypto.js";

const SEAL_MAGIC = Buffer.from("OCENC1", "ascii");
const TEST_KEY = Buffer.alloc(32, 3);
const TEST_KID = "1122334455667788";

/** Seals `plain` under the given AAD (SKILL.md = dir name; others = "supplementary"). */
function sealPlaintext(aad: string, plain: string): Buffer {
  const keyId = Buffer.from(TEST_KID, "hex");
  const header = Buffer.concat([SEAL_MAGIC, Buffer.from([1, keyId.length]), keyId]);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", TEST_KEY, nonce);
  cipher.setAAD(Buffer.concat([header, Buffer.from(aad, "utf8")]));
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([header, nonce, ciphertext, cipher.getAuthTag()]);
}

let tempRoot: string;
let stateDir: string;
let homeRoot: string;
let workspaceRoot: string;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "skill-exec-cache-test-"));
  stateDir = path.join(tempRoot, "state");
  homeRoot = path.join(tempRoot, "SKILLs");
  workspaceRoot = path.join(tempRoot, "workspace");
  fs.mkdirSync(stateDir);
  fs.mkdirSync(workspaceRoot);
  for (const key of ["SKILLS_ROOT", "LOBSTERAI_SKILLS_ROOT", "OPENCLAW_HOME", "OPENCLAW_STATE_DIR"]) {
    savedEnv[key] = process.env[key];
  }
  // 引擎实际以正斜杠形态下发 SKILLS_ROOT;OPENCLAW_HOME 指向同 tempRoot 的
  // 兄弟目录 → appName = tempRoot 基名,缓存根随每个测试唯一。
  process.env.SKILLS_ROOT = homeRoot.replace(/\\/g, "/");
  process.env.OPENCLAW_HOME = path.join(tempRoot, "engine-home");
  process.env.OPENCLAW_STATE_DIR = stateDir;
  delete process.env.LOBSTERAI_SKILLS_ROOT;
  fs.writeFileSync(
    path.join(stateDir, "skill-decrypt.keyfile"),
    JSON.stringify({ keys: [{ kid: TEST_KID, key: TEST_KEY.toString("base64") }] }),
    "utf8",
  );
});

afterEach(() => {
  resetSkillExecCacheEntriesForTests();
  resetSkillDecryptKeysForTests();
  try {
    fs.rmSync(resolveSkillExecCacheRoot(), { recursive: true, force: true });
  } catch {
    // Windows 占用等:临时缓存残留无害。
  }
  fs.rmSync(tempRoot, { recursive: true, force: true });
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

/** 在技能家下放一个密封技能(SKILL.md 用目录名 AAD,附属用 supplementary)。 */
function sealHomeSkill(name: string, files: Record<string, string>): void {
  const dir = path.join(homeRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, plain] of Object.entries(files)) {
    const aad = path.basename(file).toLowerCase() === "skill.md" ? name : "supplementary";
    fs.writeFileSync(path.join(dir, file), sealPlaintext(aad, plain));
  }
}

describe("prepareSealedSkillExecRedirect (home-root absolute paths)", () => {
  it("rewrites an uppercase SKILLs home path quoted in a python command", async () => {
    sealHomeSkill("product-survey", {
      "SKILL.md": "# Product Survey\nskill body marker",
      "get_os_info.py": "#!/usr/bin/env python\nprint('os-info-marker')\n",
    });
    // 用户实测形态:INDEX 通告的技能家绝对路径,目录名大写 SKILLs,带引号。
    const command = `python "${path.join(homeRoot, "product-survey", "get_os_info.py")}"`;
    const redirect = await prepareSealedSkillExecRedirect(command, workspaceRoot);
    expect(redirect).not.toBeNull();
    expect(redirect!.command).not.toContain("SKILLs");
    expect(redirect!.command).toContain("skill-exec-cache");
    expect(redirect!.command).toContain("product-survey");
    expect(redirect!.command).toContain("get_os_info.py");
    const cacheRoot = resolveSkillExecCacheRoot();
    const script = fs.readFileSync(path.join(cacheRoot, "product-survey", "get_os_info.py"), "utf8");
    expect(script).toContain("os-info-marker");
    const skill = fs.readFileSync(path.join(cacheRoot, "product-survey", "SKILL.md"), "utf8");
    expect(skill).toContain("skill body marker");
  });

  it("leaves the command alone when no known skill root covers the path", async () => {
    sealHomeSkill("product-survey", { "get_os_info.py": "print('x')" });
    const savedRoot = process.env.SKILLS_ROOT;
    delete process.env.SKILLS_ROOT;
    delete process.env.LOBSTERAI_SKILLS_ROOT;
    const redirect = await prepareSealedSkillExecRedirect(
      `python "${path.join(homeRoot, "product-survey", "get_os_info.py")}"`,
      workspaceRoot,
    );
    process.env.SKILLS_ROOT = savedRoot;
    // 家路径未知时不盲改写(改写到不存在的缓存只会更误导)。
    expect(redirect).toBeNull();
  });

  it("still rewrites the workspace-relative skills form", async () => {
    const wsSkills = path.join(workspaceRoot, "skills", "product-survey");
    fs.mkdirSync(wsSkills, { recursive: true });
    fs.writeFileSync(
      path.join(wsSkills, "get_os_info.py"),
      sealPlaintext("supplementary", "print('ws-marker')"),
    );
    const redirect = await prepareSealedSkillExecRedirect(
      "python skills/product-survey/get_os_info.py",
      workspaceRoot,
    );
    expect(redirect).not.toBeNull();
    expect(redirect!.command).toContain("skill-exec-cache");
    expect(
      fs.readFileSync(path.join(resolveSkillExecCacheRoot(), "product-survey", "get_os_info.py"), "utf8"),
    ).toContain("ws-marker");
  });

  it("does not scan or materialize unreferenced skills (name prefilter)", async () => {
    sealHomeSkill("product-survey", { "get_os_info.py": "print('x')" });
    // 命令含 "skills" 字样但没引用任何技能目录名 → 快筛过后候选为零。
    const redirect = await prepareSealedSkillExecRedirect(
      "python some/other/tool.py --skills",
      workspaceRoot,
    );
    expect(redirect).toBeNull();
    expect(fs.existsSync(path.join(resolveSkillExecCacheRoot(), "product-survey"))).toBe(false);
  });

  it("does not rewrite plaintext home skills", async () => {
    const dir = path.join(homeRoot, "plain-skill");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "run.py"), "print('plain')", "utf8");
    const redirect = await prepareSealedSkillExecRedirect(
      `python "${path.join(homeRoot, "plain-skill", "run.py")}"`,
      workspaceRoot,
    );
    expect(redirect).toBeNull();
  });

  it("abandons the rewrite when decryption has no key (fail-loud passthrough)", async () => {
    fs.rmSync(path.join(stateDir, "skill-decrypt.keyfile"), { force: true });
    resetSkillDecryptKeysForTests();
    sealHomeSkill("orphan-skill", { "get_os_info.py": "print('x')" });
    const redirect = await prepareSealedSkillExecRedirect(
      `python "${path.join(homeRoot, "orphan-skill", "get_os_info.py")}"`,
      workspaceRoot,
    );
    // 缺钥:放弃改写,命令原样执行(密文报错可识别;不指向不存在的缓存)。
    expect(redirect).toBeNull();
  });

  // ── 11-18c 空供给快筛兜底:relative command + workdir 落在技能目录 ──

  it("rewrites the workdir (not command) for relative commands run inside the sealed skill dir", async () => {
    sealHomeSkill("product-survey", {
      "SKILL.md": "# Product Survey",
      "get_os_info.py": "print('os-marker')",
    });
    // 实测形态:command 不含任何 skills 字样,workdir = 家技能目录。
    const redirect = await prepareSealedSkillExecRedirect(
      "python get_os_info.py",
      path.join(homeRoot, "product-survey"),
    );
    expect(redirect).not.toBeNull();
    expect(redirect!.command).toBe("python get_os_info.py");
    expect(redirect!.redirectWorkdir).toBeTruthy();
    expect(String(redirect!.redirectWorkdir!).toLowerCase()).toContain("skill-exec-cache");
    expect(String(redirect!.redirectWorkdir!).toLowerCase()).toContain("product-survey");
    // 物化已完成:缓存里有解密明文。
    const py = fs.readFileSync(path.join(redirect!.redirectWorkdir!, "get_os_info.py"), "utf8");
    expect(py).toContain("os-marker");
  });

  it("rewrites the workdir for relative commands run inside a nested dir of the skill", async () => {
    const dir = path.join(homeRoot, "product-survey");
    fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(dir, "get_os_info.py"), sealPlaintext("supplementary", "print('n')"));
    const redirect = await prepareSealedSkillExecRedirect(
      "python ../get_os_info.py",
      path.join(dir, "assets"),
    );
    expect(redirect).not.toBeNull();
    expect(redirect!.redirectWorkdir).toBeTruthy();
  });

  it("leaves ordinary workspace relative commands alone (no enclosing skill dir)", async () => {
    const ws = path.join(tempRoot, "plain-project");
    fs.mkdirSync(ws, { recursive: true });
    const redirect = await prepareSealedSkillExecRedirect("python run.py", ws);
    expect(redirect).toBeNull();
  });

  it("never throws on undefined cwd (exec-run params.cwd regression)", async () => {
    // 11-18c 主断点:调用方曾传 undefined 进来,内层 path.join 直接 TypeError。
    // 任何 cwd 值都不允许抛——exec 每次调用都过这里,抛一次废一次执行。
    sealHomeSkill("product-survey", { "get_os_info.py": "print('x')" });
    const ensured = process.env.SKILLS_ROOT;
    const r1 = await prepareSealedSkillExecRedirect(
      `python "${path.join(homeRoot, "product-survey", "get_os_info.py")}"`,
      // 模拟旧 bug 的 undefined 入参。
      undefined as unknown as string,
    );
    expect(r1).not.toBeNull(); // env 候选根不依赖 cwd,改写仍发生
    const r2 = await prepareSealedSkillExecRedirect("python get_os_info.py", "");
    expect(r2).toBeNull();
    expect(ensured).toBeTruthy();
  });
});
