#!/usr/bin/env node
// Skill marketplace encryption tool — OCENC1 v1 sealer (producer side).
// Spec: docs/1111-技能静态加密与运行时内存解密-设计方案.md §3/§14.
//
//   node scripts/skill-encrypt/encrypt-skill.mjs encrypt \
//     --dir ./my-skill/ --aad-name my-skill --kid 2611a1b2 \
//     --key-file ~/.skill-dist-keys/2611a1b2.key --out ./my-skill-encrypted/
//   node scripts/skill-encrypt/encrypt-skill.mjs verify  --dir ./my-skill-encrypted/
//   node scripts/skill-encrypt/encrypt-skill.mjs selftest
//
// AAD contract (three-way, hard): --aad-name == marketplace DB install dir name
// == app materialized directory name. Any mismatch fails GCM at install time.
// Key file accepts 32 raw bytes, 64 hex chars, or base64 of 32 bytes.
//
// 11-17 全文件加密:附属文件(scripts/references/数据)也逐文件 OCENC1 密封,
// AAD 用固定标记 SUPPLEMENTARY_AAD(四方契约:本工具/GUI 版/装机环/runtime
// 补丁逐字节一致;SKILL.md 维持目录名 AAD 契约不变)。产物 zip 内除用户自有
// 运行时文件外无明文。

const SUPPLEMENTARY_AAD = "supplementary";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MAGIC = Buffer.from("OCENC1", "ascii");
const VERSION = 1;
const KEY_ID_BYTES = 8;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

function fail(message) {
  console.error(`[skill-encrypt] ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      args[key] = "true";
    } else {
      args[key] = value;
      i += 1;
    }
  }
  return args;
}

function isSeal(bytes) {
  return bytes.length >= MAGIC.length + 1 + 1 + KEY_ID_BYTES + NONCE_BYTES + TAG_BYTES &&
    bytes.subarray(0, MAGIC.length).equals(MAGIC);
}

function loadKey(keyFile) {
  let raw;
  try {
    raw = fs.readFileSync(keyFile);
  } catch (error) {
    fail(`cannot read key file ${keyFile}: ${error.message}`);
  }
  if (raw.length === KEY_BYTES) return raw;
  const asText = raw.toString("utf8").trim();
  if (/^[0-9a-fA-F]{64}$/.test(asText)) return Buffer.from(asText, "hex");
  const decoded = Buffer.from(asText, "base64");
  if (decoded.length === KEY_BYTES) return decoded;
  fail(`key file must hold 32 raw bytes, 64 hex chars, or base64 of 32 bytes (got ${raw.length} bytes)`);
}

function validateKid(kid) {
  if (!/^[0-9a-fA-F]{16}$/.test(kid)) {
    fail(`--kid must be 16 hex characters (8 bytes); got "${kid}"`);
  }
  return kid.toLowerCase();
}

function seal(plain, dirName, key, kid) {
  const keyId = Buffer.from(kid, "hex");
  const header = Buffer.concat([MAGIC, Buffer.from([VERSION, keyId.length]), keyId]);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.concat([header, Buffer.from(dirName, "utf8")]));
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([header, nonce, ciphertext, cipher.getAuthTag()]);
}

function openSeal(sealed, dirName, key) {
  const keyId = sealed.subarray(MAGIC.length + 2, MAGIC.length + 2 + KEY_ID_BYTES);
  const header = sealed.subarray(0, MAGIC.length + 2 + KEY_ID_BYTES);
  const nonce = sealed.subarray(header.length, header.length + NONCE_BYTES);
  const authTag = sealed.subarray(sealed.length - TAG_BYTES);
  const ciphertext = sealed.subarray(header.length + NONCE_BYTES, sealed.length - TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(Buffer.concat([header, Buffer.from(dirName, "utf8")]));
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

function sealSupplementary(bytes, dirNameIgnored, key, kid) {
  // dirNameIgnored: 统一走 seal() 的 AAD 拼装,但附属文件用固定标记。
  const keyId = Buffer.from(kid, "hex");
  const header = Buffer.concat([MAGIC, Buffer.from([VERSION, keyId.length]), keyId]);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.concat([header, Buffer.from(SUPPLEMENTARY_AAD, "utf8")]));
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([header, nonce, ciphertext, cipher.getAuthTag()]);
}

// 密封除 SKILL.md 外的所有文件(保持目录结构)。已是密封体的文件报错
//(防双重加密);返回 {files, bytes} 统计。
function sealTreeExceptSkillMd(srcDir, outDir, key, kid) {
  fs.mkdirSync(outDir, { recursive: true });
  let sealedCount = 0;
  let sealedBytes = 0;
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const src = path.join(dir, entry.name);
      const dest = path.join(outDir, rel, entry.name);
      if (entry.isDirectory()) {
        walk(src, path.join(rel, entry.name));
        continue;
      }
      if (entry.isFile() && entry.name === "SKILL.md") continue;
      const bytes = fs.readFileSync(src);
      if (isSeal(bytes)) {
        fail(`${src} is already an OCENC1 seal (double-encrypt guard)`);
      }
      const sealed = sealSupplementary(bytes, null, key, kid);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, sealed);
      sealedCount += 1;
      sealedBytes += bytes.length;
    }
  };
  walk(srcDir, "");
  return { files: sealedCount, bytes: sealedBytes };
}

// Frontmatter gate (source-side, dependency-free): the runtime loads skills with
// a STRICT YAML parser and drops the whole skill on frontmatter errors — while
// some marketplace authors (and the app's lenient installer parser) get away with
// them. Fail here, at the producer, with the exact offending line.
// 2026-11-16 incident: `version:1.0.0` (no space after the colon) installed fine
// and was then dropped by the runtime ("Skipping invalid skill").
function validateFrontmatter(text) {
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) {
    console.warn("[skill-encrypt] NOTE: no frontmatter block found; the runtime will load the skill by directory name only");
    return;
  }
  const freeform = new Set(["description", "read_when", "summary"]);
  const lines = fm[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const noSpace = lines[i].match(/^([A-Za-z_][\w.-]*):(\S.*)$/);
    if (noSpace) {
      fail(
        `frontmatter line ${i + 1} "${lines[i]}" — the colon must be followed by a space: ` +
        `"${noSpace[1]}: ${noSpace[2]}". The runtime YAML parser treats the whole line as a plain ` +
        `scalar and silently drops the skill at load time (2026-11-16 incident: version:1.0.0)`,
      );
    }
    const rich = lines[i].match(/^([A-Za-z_][\w.-]*):\s*(.*)$/);
    const value = rich?.[2]?.trim();
    if (rich && freeform.has(rich[1]) && value && value.includes(": ") && !/^(['"]).*\1$/.test(value)) {
      console.warn(
        `[skill-encrypt] NOTE: line ${i + 1} field "${rich[1]}" has an unquoted ": " — ` +
        `quote the value to be safe (the runtime recovers it, other parsers may not)`,
      );
    }
  }
}

function cmdEncrypt(args) {
  const dir = args.dir;
  const out = args.out;
  if (!dir || !out) fail("encrypt requires --dir and --out");
  const kid = validateKid(args.kid || "");
  const key = loadKey(args.keyfile || args["key-file"] || "");
  const dirName = args["aad-name"] || path.basename(path.resolve(dir));
  const skillFile = path.join(dir, "SKILL.md");
  if (!fs.existsSync(skillFile)) fail(`SKILL.md not found under ${dir}`);
  const plain = fs.readFileSync(skillFile);
  if (plain.length === 0) fail("SKILL.md is empty");
  if (isSeal(plain)) fail(`${skillFile} is already an OCENC1 seal`);
  validateFrontmatter(plain.toString("utf8"));
  const sealed = seal(plain, dirName, key, kid);
  const supplementary = sealTreeExceptSkillMd(dir, out, key, kid);
  fs.writeFileSync(path.join(out, "SKILL.md"), sealed);
  const aadNote = dirName === path.basename(path.resolve(dir))
    ? `derived from --dir basename`
    : `from --aad-name (differs from dir basename — confirm the marketplace record!)`;
  console.log(`[skill-encrypt] sealed SKILL.md`);
  console.log(`  kid:        ${kid}`);
  console.log(`  aad name:   ${dirName} (${aadNote})`);
  console.log(`  plain:      ${plain.length} bytes`);
  console.log(`  sealed:     ${sealed.length} bytes (+${sealed.length - plain.length} overhead)`);
  console.log(`  sealed supplementary files: ${supplementary.files} (${supplementary.bytes} bytes plaintext)`);
  console.log(`  output:     ${out}`);
  console.log(`[skill-encrypt] three-way contract: this aad name == DB install dir name == app materialized dir name`);
  console.log(`[skill-encrypt] supplementary files use the fixed AAD "${SUPPLEMENTARY_AAD}" (four-way contract: CLI/GUI/installer/runtime)`);
}

function cmdVerify(args) {
  const dir = args.dir;
  if (!dir) fail("verify requires --dir");
  const skillFile = path.join(dir, "SKILL.md");
  if (!fs.existsSync(skillFile)) fail(`SKILL.md not found under ${dir}`);
  const sealed = fs.readFileSync(skillFile);
  if (!isSeal(sealed)) fail(`${skillFile} is not an OCENC1 v1 seal (or is truncated)`);
  const version = sealed[6];
  const keyIdLen = sealed[7];
  const kid = sealed.subarray(8, 8 + KEY_ID_BYTES).toString("hex");
  const ciphertextBytes = sealed.length - (28 + TAG_BYTES);
  if (version !== VERSION) fail(`unsupported seal version ${version}`);
  if (keyIdLen !== KEY_ID_BYTES) fail(`unsupported key id length ${keyIdLen}`);
  // 附属文件:全部应为密封体且 kid 一致(明文残留 = 打包失误)。
  let supplementary = 0;
  let plaintextFiles = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) { walk(p); continue; }
      if (entry.isFile() && entry.name === "SKILL.md") continue;
      const bytes = fs.readFileSync(p);
      if (isSeal(bytes)) {
        supplementary += 1;
        const fileKid = bytes.subarray(8, 8 + KEY_ID_BYTES).toString("hex");
        if (fileKid !== kid) fail(`${p} kid ${fileKid} != SKILL.md kid ${kid}`);
      } else {
        plaintextFiles.push(path.relative(dir, p));
      }
    }
  };
  walk(dir);
  console.log(`[skill-encrypt] OK: OCENC1 v1 seal`);
  console.log(`  kid:                    ${kid}`);
  console.log(`  ciphertext:             ${ciphertextBytes} bytes (plain was ${ciphertextBytes})`);
  console.log(`  sealed supplementary:   ${supplementary} file(s)`);
  if (plaintextFiles.length > 0) {
    console.warn(`  ⚠️ PLAINTEXT files remain (not sealed):`);
    for (const f of plaintextFiles) console.warn(`     - ${f}`);
    fail(`${plaintextFiles.length} plaintext file(s) in the package — the whole-tree seal is incomplete`);
  }
  console.log(`  reminder:   DB record needs encrypted=true, key_id=${kid}, install dir name = AAD name`);
}

function cmdSelftest() {
  const key = randomBytes(KEY_BYTES);
  const kid = "2611a1b2c3d4e5f6";
  const dirName = "selftest-skill";
  const plain = "---\nname: selftest\ndescription: Roundtrip.\n---\n# Selftest\nbody";
  const sealed = seal(Buffer.from(plain, "utf8"), dirName, key, kid);
  if (!isSeal(sealed)) fail("selftest: seal not recognized");
  const roundtrip = openSeal(sealed, dirName, key);
  if (roundtrip !== plain) fail("selftest: roundtrip mismatch");
  let wrongAadRejected = false;
  try {
    openSeal(sealed, "renamed", key);
  } catch {
    wrongAadRejected = true;
  }
  if (!wrongAadRejected) fail("selftest: wrong AAD was accepted");
  // 11-17:附属文件密封 roundtrip(二进制 + 固定 AAD)。
  const bin = Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x89, 0x50, 0x4e, 0x47]);
  const binSealed = sealSupplementary(bin, null, key, kid);
  if (!isSeal(binSealed)) fail("selftest: supplementary seal not recognized");
  const binBack = openSealSupplementary(binSealed, key);
  if (!binBack.equals(bin)) fail("selftest: supplementary roundtrip mismatch");
  console.log("[skill-encrypt] selftest OK: seal roundtrip + AAD binding + supplementary binary roundtrip + format recognition");
}

function openSealSupplementary(sealed, key) {
  const header = sealed.subarray(0, 16);
  const nonce = sealed.subarray(16, 16 + NONCE_BYTES);
  const authTag = sealed.subarray(sealed.length - TAG_BYTES);
  const ciphertext = sealed.subarray(16 + NONCE_BYTES, sealed.length - TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(Buffer.concat([header, Buffer.from(SUPPLEMENTARY_AAD, "utf8")]));
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

const [command, ...rest] = process.argv.slice(2);
const args = parseArgs(rest);
switch (command) {
  case "encrypt":
    cmdEncrypt(args);
    break;
  case "verify":
    cmdVerify(args);
    break;
  case "selftest":
    cmdSelftest();
    break;
  default:
    fail(`unknown or missing command "${command ?? ""}" — use encrypt | verify | selftest`);
}
