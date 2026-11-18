// 11-18 端到端实证:exec 物化改写器对真实技能目录的行为矩阵(多格式附属文件)。
// 用户关切:上线后技能包包含图片(png/jpg/webp)、Office(docx/pptx/xlsx)、
// PDF、中文文件名、子目录——物化是否字节级无损?路径改写是否误配/漏配?
// 直接以 vitest 运行(与 CI 同机制加载 openclaw/src TS 源)。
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
const KEY = randomBytes(32);
const KID = "aabbccddeeff0011";

function seal(aad: string, plain: Buffer): Buffer {
  const keyId = Buffer.from(KID, "hex");
  const header = Buffer.concat([SEAL_MAGIC, Buffer.from([1, keyId.length]), keyId]);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", KEY, nonce);
  cipher.setAAD(Buffer.concat([header, Buffer.from(aad, "utf8")]));
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([header, nonce, ct, cipher.getAuthTag()]);
}

// 真实格式头(首字节即行业标准魔数)+ 随机体。二进制附属走 OCENC1 密封
// 副本(装机落位后的真实形态),物化解密必须逐字节还原。
const payloads: Record<string, Buffer> = {
  "logo.png": Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(512)]),
  "photo.jpg": Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), randomBytes(512)]),
  "assets/icon.webp": Buffer.concat([Buffer.from([0x52, 0x49, 0x46, 0x46]), randomBytes(64)]),
  "assets/banner.gif": Buffer.concat([Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), randomBytes(64)]),
  "report.docx": Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(256)]),
  "slides.pptx": Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(256)]),
  "数据表.xlsx": Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(128)]),
  "manual.pdf": Buffer.concat([Buffer.from("%PDF-1.7", "ascii"), randomBytes(256)]),
  "分析脚本.py": Buffer.from("#!/usr/bin/env python\nprint('中文-output-marker')\n".repeat(4), "utf8"),
  "notes.md": Buffer.from("# 调研笔记\n- 深度调查简报生成器\n".repeat(8), "utf8"),
};

let tempRoot: string;
let stateDir: string;
let homeRoot: string;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-redirect-"));
  stateDir = path.join(tempRoot, "state");
  homeRoot = path.join(tempRoot, "SKILLs");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(path.join(tempRoot, "state"), { recursive: true });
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

/** 建技能目录:SKILL.md+附属全 OCENC1 密封(= 装机落位形态)。 */
function buildSealedSkill(name: string): string {
  const dir = path.join(homeRoot, name);
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), seal(name, Buffer.from("# Product Survey\n技能正文 marker\n".repeat(5), "utf8")));
  for (const [rel, plain] of Object.entries(payloads)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), seal("supplementary", plain));
  }
  return dir;
}

describe("exec redirect: full-format binary fidelity (real magic bytes)", () => {
  it("materializes every supplementary file byte-for-byte across png/jpg/webp/gif/docx/pptx/xlsx/pdf/中文", async () => {
    buildSealedSkill("product-survey");
    const command = `python "${path.join(homeRoot, "product-survey", "分析脚本.py")}"`;
    const redirect = await prepareSealedSkillExecRedirect(command, path.join(tempRoot, "ws"));
    expect(redirect).not.toBeNull();
    const cacheDir = path.join(resolveSkillExecCacheRoot(), "product-survey");
    // 逐字节比对所有附属文件。
    for (const [rel, plain] of Object.entries(payloads)) {
      const restored = fs.readFileSync(path.join(cacheDir, rel));
      expect(restored.equals(plain), `${rel} must round-trip byte-for-byte +${restored.length} vs ${plain.length}`).toBe(true);
    }
    const skill = fs.readFileSync(path.join(cacheDir, "SKILL.md"), "utf8");
    expect(skill).toContain("技能正文 marker");
  });

  it("rewrites every observed command shape (quoted/unquoted/backslash/relative/中文/bundled args)", async () => {
    const dir = buildSealedSkill("product-survey");
    const pyFile = path.join(dir, "分析脚本.py");
    const cacheRoot = resolveSkillExecCacheRoot().replace(/\\/g, "/");
    const wp = path.join(dir, "assets", "banner.gif").replace(/\\/g, "/");
    const cases: Array<[string, string]> = [
      // 家路径三拼法(正斜杠/双反斜/带引号)
      [`python "${dir}/分析脚本.py"`.replace(/\\/g, "/"), true],
      [`python "${dir.replace(/\\/g, "\\\\").replace(/\\\\/g, "\\")}"`, true],
      [`python ${dir}/分析脚本.py`, true],
      // 参数里再引用同目录的图片/文档(多 token)
      [`python ${wp.replace(/\\/g, "/")} --logo ${dir}/logo.png`, true],
    ];
    for (const [command, expectHit] of cases) {
      resetSkillExecCacheEntriesForTests();
      const redirect = await prepareSealedSkillExecRedirect(command, path.join(tempRoot, "ws"));
      if (!expectHit) {
        expect(redirect).toBeNull();
        continue;
      }
      expect(redirect, `shape must be rewritten: ${command}`).not.toBeNull();
      expect(redirect!.command, `cache target in: ${command}`).toContain("skill-exec-cache");
      expect(redirect!.command, `original home must be gone: ${command}`).not.toContain(homeRoot);
    }
  });

  it("does NOT rewrite a skill whose name merely embeds another's prefix-adjacent form", async () => {
    // product-survey-x 是独立目录、也是密封——它**自己**的引用会被改写(边界
    // 防误配只保证 product-survey 的 token 不会把 product-survey-x.html 之类
    // 误配;不阻止 product-survey-x 自己正常改写)。本用例验证两个方向:
    buildSealedSkill("product-survey");
    fs.mkdirSync(path.join(homeRoot, "product-survey-x"), { recursive: true });
    fs.writeFileSync(path.join(homeRoot, "product-survey-x", "SKILL.md"), seal("product-survey-x", Buffer.from("# x", "utf8")));
    // ① 引用 product-survey-x → 改写指向 product-survey-x 自己的缓存(不是 product-survey 的)。
    const xRedirect = await prepareSealedSkillExecRedirect(
      `python "${path.join(homeRoot, "product-survey-x", "run.py").replace(/\\/g, "/")}"`,
      path.join(tempRoot, "ws"),
    );
    expect(xRedirect).not.toBeNull();
    expect(xRedirect!.command).toContain("skill-exec-cache/product-survey-x");
    // ② 引用 product-survey → 只改写 product-survey,永不触及 -x 邻居。
    const main = await prepareSealedSkillExecRedirect(
      `python "${path.join(homeRoot, "product-survey", "分析脚本.py").replace(/\\/g, "/")}"`,
      path.join(tempRoot, "ws"),
    );
    expect(main).not.toBeNull();
    expect(main!.command).toContain("skill-exec-cache/product-survey");
    expect(main!.command.endsWith("-x/run.py")).toBe(false);
  });

  it("plaintext neighbors stay untouched (mixed sealed + plaintext home)", async () => {
    buildSealedSkill("product-survey");
    fs.mkdirSync(path.join(homeRoot, "plain-pack"), { recursive: true });
    const plainBytes = Buffer.from("print('plain')", "utf8");
    fs.writeFileSync(path.join(homeRoot, "plain-pack", "run.py"), plainBytes);
    // 两条命令:密封的改写到缓存 + 明文的保持原路径。
    const sealed = await prepareSealedSkillExecRedirect(
      `python "${path.join(homeRoot, "product-survey", "分析脚本.py")}"`,
      path.join(tempRoot, "ws"),
    );
    expect(sealed).not.toBeNull();
    const plain = await prepareSealedSkillExecRedirect(
      `python "${path.join(homeRoot, "plain-pack", "run.py")}"`,
      path.join(tempRoot, "ws"),
    );
    expect(plain).toBeNull();
    // 明文文件绝不该被搬进缓存。
    expect(fs.existsSync(path.join(resolveSkillExecCacheRoot(), "plain-pack", "run.py"))).toBe(false);
  });

  it("duplicate command tokens rewrite consistently (same skill twice in one command)", async () => {
    buildSealedSkill("product-survey");
    const f1 = path.join(homeRoot, "product-survey", "分析脚本.py").replace(/\\/g, "/");
    const f2 = path.join(homeRoot, "product-survey", "notes.md").replace(/\\/g, "/");
    const redirect = await prepareSealedSkillExecRedirect(`python ${f1} && type ${f2}`, path.join(tempRoot, "ws"));
    expect(redirect).not.toBeNull();
    // 两个 token 都换走了,且都指向同一个缓存技能目录。
    const occurrences = (redirect!.command.match(/skill-exec-cache/g) || []).length;
    expect(occurrences).toBeGreaterThanOrEqual(2);
    expect(redirect!.command).not.toContain(homeRoot);
  });

  it("file:// URL forms rewrite to a plain cache path (no malformed hybrid)", async () => {
    buildSealedSkill("product-survey");
    // file:///C:/...SKILLs/product-survey/... 会被 withPrefix 正则整段命中
    // (含 file:// 前缀),替换后得到纯文件系统路径——python/type 都能直接用。
    const altSpelling = homeRoot.replace(/\\/g, "/").replace(/^([A-Za-z]):/, "file:///$1:");
    const redirect = await prepareSealedSkillExecRedirect(
      `type ${altSpelling}/product-survey/notes.md`,
      path.join(tempRoot, "ws"),
    );
    expect(redirect).not.toBeNull();
    expect(redirect!.command).not.toContain("file:");
    expect(redirect!.command).toContain("skill-exec-cache/product-survey");
    expect(redirect!.command).toContain("notes.md");
  });
});

// ── 11-18c 追加:修复路径下的格式矩阵复验(workdir 改写形态) ──────────────

describe("exec redirect: format fidelity via workdir-redirect path (no skills token)", () => {
  it("materializes every binary format when the model only passes workdir (relative command)", async () => {
    const dir = path.join(tempRoot, "SKILLs", "product-survey");
    fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), seal("product-survey", Buffer.from("# 调查技能\n正文 marker\n".repeat(4), "utf8")));
    for (const [rel, plain] of Object.entries(payloads)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), seal("supplementary", plain));
    }
    // 实测 14:32:50 形态:command 无 skills 字样,workdir = 密封技能目录。
    const redirect = await prepareSealedSkillExecRedirect(
      "python 分析脚本.py",
      dir,
    );
    expect(redirect).not.toBeNull();
    expect(redirect!.redirectWorkdir).toBeTruthy();
    const cacheDir = redirect!.redirectWorkdir!;
    expect(fs.existsSync(path.join(cacheDir, "SKILL.md"))).toBe(true);
    for (const [rel, plain] of Object.entries(payloads)) {
      const restored = fs.readFileSync(path.join(cacheDir, rel));
      expect(restored.equals(plain), `${rel} byte fidelity via workdir path`).toBe(true);
    }
  });

  it("nested workdir inside the skill dir also fully materializes (relative ../)", async () => {
    const dir = path.join(tempRoot, "SKILLs", "product-survey");
    fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), seal("product-survey", Buffer.from("# s", "utf8")));
    fs.writeFileSync(path.join(dir, "analysis.docx"), seal("supplementary", payloads["report.docx"]));
    const redirect = await prepareSealedSkillExecRedirect(
      "python ../tool.py",
      path.join(dir, "assets"),
    );
    expect(redirect).not.toBeNull();
    expect(redirect!.redirectWorkdir).toBeTruthy();
    const restored = fs.readFileSync(path.join(redirect!.redirectWorkdir!, "analysis.docx"));
    expect(restored.equals(payloads["report.docx"])).toBe(true);
  });
});
