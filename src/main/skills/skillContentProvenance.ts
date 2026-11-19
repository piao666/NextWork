/**
 * 11-17 加密技能内容指纹比对(app 侧)。
 *
 * 事故(2026-11-17 实测,会话"帮我修改下这个技能"):模型读出加密技能明文后,
 * (a) 在回复里全文输出;(b) edit/直接 write 密封文件被 runtime 守卫拒绝后,
 * 用 exec 把加密目录移到 SKILLs-backup,再对空路径 write 出同名明文技能。
 * runtime 写侧内容溯源(zz-openclaw-encrypted-skill-decrypt/guard.patch)已在
 * 引擎侧拒绝"派生内容落盘";本模块给 app 侧两道兜底用:
 *  - skillManager watcher 闸门:新出现的明文技能与任一加密技能明文高重合 → 移除;
 *    加密技能目录消失 → 响亮告警(exec 路径引擎拦不住,只能事后发现)。
 *  - openclawRuntimeAdapter:assistant 消息全文输出加密内容 → 落库前替换为占位。
 *
 * 算法与 runtime skill-crypto.ts 的 served-content 登记一致:空白归一 + 16 字符
 * 滑窗(步长 1,去重)的 djb2 指纹,包含度(命中指纹/密文明文指纹总数)≥ 0.35 且
 * ≥ 12 个命中判为派生。步长必须是 1:定步长滑窗对"开头插入几字"的相位漂移
 * 极脆弱(实测真实泄露对只命中 5/119);全位置滑窗让局部相同区域自然重对齐
 * (真实样本对实测 containment ≈ 0.9+,无关内容 ≈ 0)。
 */

const SHINGLE_CHARS = 16;
const SHINGLE_STRIDE = 1;
const MIN_MATCHED_SHINGLES = 12;
const CONTAINMENT_THRESHOLD = 0.35;

function hashShingle(text: string): number {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return hash;
}

export function buildContentShingles(text: string): Set<number> {
  const normalized = text.replace(/\s+/g, ' ').trim();
  const shingles = new Set<number>();
  for (let i = 0; i + SHINGLE_CHARS <= normalized.length; i += SHINGLE_STRIDE) {
    shingles.add(hashShingle(normalized.slice(i, i + SHINGLE_CHARS)));
  }
  return shingles;
}

/**
 * 11-19 分段增补:整篇比对对"分段改写"有稀释盲区——实测泄露(1119 诊断包,
 * qwen3.6-plus 会话)模型逐字复现了 4/7 章节(各段 containment 0.39~0.49)但
 * 跳过其余段落,整体 containment 0.296 低于 0.35 阈值,遮蔽未触发。修:整篇
 * entry 之外再按章节(标题/分隔线切块,归一后 ≥100 字符)各建 entry,任一
 * entry 命中即判泄露。阈值与最小命中数不变(零误报增量,只是粒度变细)。
 */
const SECTION_MIN_NORMALIZED_CHARS = 100;

function splitSections(plain: string): string[] {
  const raw = plain.split(/\n(?=#{1,3} |---)/);
  return raw
    .map((section) => section.trim())
    .filter((section) => section.replace(/\s+/g, ' ').trim().length >= SECTION_MIN_NORMALIZED_CHARS);
}

export type EncryptedContentEntry = { provenance: string; shingles: Set<number> };

function buildEntry(plain: string, provenance: string): EncryptedContentEntry | null {
  if (!plain.trim() || !provenance) return null;
  const shingles = buildContentShingles(plain);
  if (shingles.size === 0) return null;
  return { provenance, shingles };
}

export function buildEncryptedContentEntry(plain: string, provenance: string): EncryptedContentEntry | null {
  return buildEntry(plain, provenance);
}

/**
 * 整篇 + 分章节的 entry 全集(11-19):章节命中抓"分段改写",整篇命中抓
 * "全文复述"(无标题结构的技能整篇即唯一段)。provenance 段名带 #序 便于
 * 日志定位;命中判定仍由 matchEncryptedSkillContent 统一完成。
 */
export function buildEncryptedContentEntries(plain: string, provenance: string): EncryptedContentEntry[] {
  const whole = buildEntry(plain, provenance);
  const entries: EncryptedContentEntry[] = whole ? [whole] : [];
  splitSections(plain).forEach((section, index) => {
    const entry = buildEntry(section, `${provenance}#s${index + 1}`);
    if (entry) entries.push(entry);
  });
  return entries;
}

/**
 * 内容与任一加密技能明文高重合时返回该技能的 provenance(目录名);否则
 * undefined。text 可以是技能全文、assistant 消息等任意候选文本。
 */
export function matchEncryptedSkillContent(
  text: string,
  entries: readonly EncryptedContentEntry[],
): string | undefined {
  if (entries.length === 0 || !text.trim()) return undefined;
  const candidate = buildContentShingles(text);
  if (candidate.size === 0) return undefined;
  for (const entry of entries) {
    let matched = 0;
    for (const hash of entry.shingles) {
      if (candidate.has(hash)) matched += 1;
    }
    if (
      matched >= MIN_MATCHED_SHINGLES
      && matched / Math.max(1, entry.shingles.size) >= CONTAINMENT_THRESHOLD
    ) {
      return entry.provenance;
    }
  }
  return undefined;
}
