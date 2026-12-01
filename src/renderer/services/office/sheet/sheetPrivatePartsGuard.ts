import { decodeXml } from './xlsxXml';

/**
 * WPS 私有图片体系的保真守卫。
 *
 * WPS 生成的 .xlsx 把单元格图片放在私有 part 里（`xl/cellimages.xml` + 它的关系文件 +
 * `xl/media/*`），单元格本身只留一个 `DISPIMG("ID_…")` 公式。这套 part 不是 OOXML 标准，
 * 任何「重新序列化」式的写入（openpyxl 之类 load→save）都会把它整段丢掉，于是所有图片退化
 * 成不可恢复的 `#NAME?`。
 *
 * 本编辑器采用增量补丁：以原包全部 part 为基底，只改差异。理论上未知 part 原样保留，但这个
 * 结论从未用真实 WPS 材料验收过。因此落盘前再做一道「基线 vs 产物」的清单比对，把「私有
 * part 只增不减」变成硬红线：任何 media 丢失/改写、`cellimages.xml` 或其关系文件丢失、WPS
 * 私有关系丢失、`DISPIMG` 引用变悬空，都判定为保真失败，直接拒绝写盘 —— 宁可保存失败让
 * 用户重试，也不静默写出一个图片全毁的文件。
 *
 * 纯函数：输入两个 part Map，输出结构化 diff；IPC、UI、错误码映射都不在这里。
 */

/** 图片本体：`xl/media/*`。 */
const MEDIA_PART = /(^|\/)media\/[^/]+$/i;
/** WPS 单元格图片清单。 */
const CELL_IMAGES_PART = /(^|\/)cellimages\.xml$/i;
/** 它的关系文件（指向 media 里的图片）。 */
const CELL_IMAGES_RELS_PART = /(^|\/)_rels\/cellimages\.xml\.rels$/i;
const WORKSHEET_PART = /(^|\/)worksheets\/[^/]+\.xml$/i;
/** WPS 私有关系类型都在这个命名空间下（如 `…/2020/cellImage`）。 */
const WPS_RELATIONSHIP_TYPE = /wps\.cn/i;
/** `DISPIMG("ID_…")`，引号可能已被 XML 转义成 `&quot;`，调用方先解码。 */
const DISPIMG_FORMULA = /DISPIMG\s*\(\s*["']([^"']+)["']/gi;
/** `cellimages.xml` 里每张图片的声明名（`<xdr:cNvPr … name="ID_…"/>`）。 */
const CELL_IMAGE_NAME = /\bname\s*=\s*["']([^"']+)["']/gi;

const DECODER = new TextDecoder();

function textOf(bytes: Uint8Array | undefined): string | undefined {
  if (!bytes) return undefined;
  const text = DECODER.decode(bytes);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
  return true;
}

function matches(text: string, pattern: RegExp, group = 1): string[] {
  const result: string[] = [];
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) if (match[group]) result.push(match[group]);
  return result;
}

/** 一个私有 part 及其字节，供 diff 与诊断使用。 */
export interface PrivatePartEntry {
  name: string;
  bytes: Uint8Array;
}

/** 一条 WPS 私有关系。 */
export interface PrivateRelationshipEntry {
  /** 承载这条关系的 `.rels` part。 */
  part: string;
  type: string;
  target: string;
}

/** 一个包里所有与 WPS 单元格图片有关的事实。 */
export interface PrivatePartsSnapshot {
  media: PrivatePartEntry[];
  cellImages: PrivatePartEntry[];
  cellImagesRelationships: PrivatePartEntry[];
  relationships: PrivateRelationshipEntry[];
  /** 工作表里 `DISPIMG` 公式引用的图片 ID（去重、排序）。 */
  dispimg: string[];
  /** `cellimages.xml` 声明的图片 ID（去重、排序）。 */
  declared: string[];
}

export const PrivatePartProblem = {
  /** 基线里的图片在产物中不见了。 */
  MediaMissing: 'media-missing',
  /** 图片还在但字节被改写 —— 同样等于毁掉原图。 */
  MediaModified: 'media-modified',
  /** `xl/cellimages.xml` 丢失：所有单元格图片一起消失。 */
  CellImagesMissing: 'cell-images-missing',
  /** `cellimages.xml` 的关系文件丢失：清单还在，但指向不到任何图片。 */
  CellImagesRelationshipsMissing: 'cell-images-relationships-missing',
  /** 承载私有关系类型的 `.rels` 条目丢失。 */
  PrivateRelationshipMissing: 'private-relationship-missing',
  /** 产物的 `DISPIMG` 引用了产物清单里不存在的图片。 */
  DispimgDangling: 'dispimg-dangling',
} as const;
export type PrivatePartProblem = typeof PrivatePartProblem[keyof typeof PrivatePartProblem];

export interface PrivatePartsDiff {
  ok: boolean;
  problems: PrivatePartProblem[];
  baseline: PrivatePartsSnapshot;
  output: PrivatePartsSnapshot;
  missingMedia: string[];
  modifiedMedia: string[];
  missingCellImages: string[];
  missingCellImagesRelationships: string[];
  missingRelationships: string[];
  danglingImages: string[];
}

/** 读取一个 part Map 里的 WPS 私有图片事实；与产物无关，可单独用于诊断。 */
export function snapshotPrivateParts(files: ReadonlyMap<string, Uint8Array>): PrivatePartsSnapshot {
  const media: PrivatePartEntry[] = [];
  const cellImages: PrivatePartEntry[] = [];
  const cellImagesRelationships: PrivatePartEntry[] = [];
  const relationships: PrivateRelationshipEntry[] = [];
  const dispimg = new Set<string>();
  const declared = new Set<string>();

  for (const [name, bytes] of files) {
    if (MEDIA_PART.test(name)) {
      media.push({ name, bytes });
      continue;
    }
    if (CELL_IMAGES_PART.test(name)) {
      cellImages.push({ name, bytes });
      for (const picture of matches(decodeXml(textOf(bytes) ?? ''), CELL_IMAGE_NAME)) declared.add(picture);
      continue;
    }
    if (CELL_IMAGES_RELS_PART.test(name)) {
      cellImagesRelationships.push({ name, bytes });
      continue;
    }
    if (WORKSHEET_PART.test(name)) {
      for (const picture of matches(decodeXml(textOf(bytes) ?? ''), DISPIMG_FORMULA)) dispimg.add(picture);
      continue;
    }
    if (!/\.rels$/i.test(name)) continue;
    for (const element of relsEntries(textOf(bytes) ?? '')) {
      if (WPS_RELATIONSHIP_TYPE.test(element.type)) relationships.push({ part: name, ...element });
    }
  }

  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return {
    media: media.sort(byName),
    cellImages: cellImages.sort(byName),
    cellImagesRelationships: cellImagesRelationships.sort(byName),
    relationships,
    dispimg: [...dispimg].sort(),
    declared: [...declared].sort(),
  };
}

/** 最小 `.rels` 解析：只要 Type / Target，外部关系（TargetMode="External"）忽略。 */
function relsEntries(xml: string): { type: string; target: string }[] {
  const entries: { type: string; target: string }[] = [];
  for (const match of xml.matchAll(/<Relationship\b[^>]*>/gi)) {
    const open = match[0];
    if (/TargetMode\s*=\s*["']external["']/i.test(open)) continue;
    const type = attribute(open, 'Type');
    const target = attribute(open, 'Target');
    if (type && target) entries.push({ type, target });
  }
  return entries;
}

function attribute(open: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`).exec(open);
  return match ? decodeXml(match[2]) : undefined;
}

/**
 * 比对基线与产物：私有 part 只增不减。
 *
 * 只在基线里出现过的东西才受保护 —— 新增的图片（编辑器新插的）天然通过。
 */
export function inspectPrivateParts(
  baseline: ReadonlyMap<string, Uint8Array>,
  output: ReadonlyMap<string, Uint8Array>,
): PrivatePartsDiff {
  const before = snapshotPrivateParts(baseline);
  const after = snapshotPrivateParts(output);
  const problems = new Set<PrivatePartProblem>();

  const outputMedia = new Map(after.media.map(entry => [entry.name, entry.bytes]));
  const missingMedia = before.media.filter(entry => !outputMedia.has(entry.name)).map(entry => entry.name);
  const modifiedMedia = before.media
    .filter(entry => outputMedia.has(entry.name) && !sameBytes(entry.bytes, outputMedia.get(entry.name)!))
    .map(entry => entry.name);
  if (missingMedia.length) problems.add(PrivatePartProblem.MediaMissing);
  if (modifiedMedia.length) problems.add(PrivatePartProblem.MediaModified);

  const missingCellImages = before.cellImages.filter(entry => !output.has(entry.name)).map(entry => entry.name);
  if (missingCellImages.length) problems.add(PrivatePartProblem.CellImagesMissing);

  const missingCellImagesRelationships = before.cellImagesRelationships
    .filter(entry => !output.has(entry.name))
    .map(entry => entry.name);
  if (missingCellImagesRelationships.length) problems.add(PrivatePartProblem.CellImagesRelationshipsMissing);

  // 私有关系丢失的两种形态都要拦：
  //   a) `.rels` 还在，但那条私有关系被悄悄抹掉；
  //   b) `.rels` 整个被删，而它的宿主 part 仍然存在 —— WPS 把 cellimages.xml 挂在
  //      `xl/_rels/workbook.xml.rels` 上（B3 实测材料即 rId5），该文件被删后 cellimages.xml
  //      与 media 虽然字节都在，WPS 却再也走不到图片清单，与图片全毁等价。
  // 唯一豁免：宿主 part 自己也被删了（删 sheet 时其 rels 随之合法回收），那是用户意图内的操作。
  const outputRelationships = new Set(after.relationships.map(entry => `${entry.part}\u0000${entry.type}\u0000${entry.target}`));
  const hostSurvives = (relsPart: string): boolean => {
    const host = sourcePartOfRels(relsPart);
    // 根关系文件（`_rels/.rels`）没有宿主，它承载的关系一律受保护。
    return host === undefined ? true : output.has(host);
  };
  const missingRelationships = before.relationships
    .filter(entry => !outputRelationships.has(`${entry.part}\u0000${entry.type}\u0000${entry.target}`) && hostSurvives(entry.part))
    .map(entry => `${entry.part} → ${entry.target}`);
  if (missingRelationships.length) problems.add(PrivatePartProblem.PrivateRelationshipMissing);

  // 基线本来就悬空的 ID（没有 cellimages.xml 的 WPS 文件）不算新问题：只拦产物新出现的悬空。
  const declared = new Set(after.declared);
  const alreadyDangling = new Set(before.dispimg.filter(picture => !new Set(before.declared).has(picture)));
  const danglingImages = after.dispimg.filter(picture => !declared.has(picture) && !alreadyDangling.has(picture));
  if (danglingImages.length) problems.add(PrivatePartProblem.DispimgDangling);

  return {
    ok: problems.size === 0,
    problems: [...problems],
    baseline: before,
    output: after,
    missingMedia,
    modifiedMedia,
    missingCellImages,
    missingCellImagesRelationships,
    missingRelationships,
    danglingImages,
  };
}

/**
 * 必须原样留着的私有 part：`cellimages.xml`、它的关系文件、`xl/media/*`，以及通过 WPS 私有
 * 关系类型从包内任何 part 能走到的全部内容（`cellimages.xml` → 其 rels → 每张图片）。
 *
 * 删 sheet 时的可达性回收用它做白名单：这些 part 即使一时不可达也不回收 —— 冗余的字节可以
 * 重写，用户的图片丢了就找不回来。
 */
export function privatePictureParts(files: ReadonlyMap<string, Uint8Array>): Set<string> {
  const protectedParts = new Set<string>();
  const queue: string[] = [];

  for (const [name, bytes] of files) {
    if (MEDIA_PART.test(name) || CELL_IMAGES_PART.test(name) || CELL_IMAGES_RELS_PART.test(name)) {
      if (!protectedParts.has(name)) {
        protectedParts.add(name);
        queue.push(name);
      }
      continue;
    }
    if (!/\.rels$/i.test(name)) continue;
    // 私有关系自身也可能挂在普通 part 上（workbook.xml.rels → cellimages.xml）。
    const source = sourcePartOfRels(name);
    for (const element of relsEntries(textOf(bytes) ?? '')) {
      if (!WPS_RELATIONSHIP_TYPE.test(element.type)) continue;
      const target = resolveTarget(source === undefined ? '' : source, element.target);
      if (!target || protectedParts.has(target) || !files.has(target)) continue;
      protectedParts.add(target);
      queue.push(target);
    }
  }

  // 私有 part 自己也可能带关系（cellimages.xml.rels → media），沿关系走完。
  while (queue.length) {
    const part = queue.pop()!;
    const rels = files.get(relationshipPathOf(part));
    if (!rels) continue;
    for (const element of relsEntries(textOf(rels) ?? '')) {
      const target = resolveTarget(part, element.target);
      if (!target || protectedParts.has(target) || !files.has(target)) continue;
      protectedParts.add(target);
      queue.push(target);
    }
  }
  return protectedParts;
}

/** `xl/_rels/workbook.xml.rels` → `xl/workbook.xml`；根关系文件没有宿主。 */
function sourcePartOfRels(relsPart: string): string | undefined {
  const match = /^(.*\/)?_rels\/([^/]+)\.rels$/i.exec(relsPart);
  if (!match) return undefined;
  const directory = match[1] ?? '';
  const name = match[2];
  return name === '' ? undefined : `${directory}${name}`;
}

function relationshipPathOf(part: string): string {
  const slash = part.lastIndexOf('/');
  return `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`;
}

function resolveTarget(source: string, target: string): string {
  const segments = target.startsWith('/') ? [] : source.split('/').slice(0, -1);
  for (const segment of target.replace(/^\//, '').split('/')) {
    if (segment === '..') segments.pop();
    else if (segment && segment !== '.') segments.push(segment);
  }
  return segments.join('/');
}

/** 面向日志与错误信息的一句话结论。 */
export function describePrivatePartsFailure(diff: PrivatePartsDiff): string {
  const parts: string[] = [];
  if (diff.missingMedia.length) parts.push(`${diff.missingMedia.length} picture(s) lost (${diff.missingMedia.slice(0, 3).join(', ')})`);
  if (diff.modifiedMedia.length) parts.push(`${diff.modifiedMedia.length} picture(s) rewritten (${diff.modifiedMedia.slice(0, 3).join(', ')})`);
  if (diff.missingCellImages.length) parts.push(`the cell picture list is gone (${diff.missingCellImages.join(', ')})`);
  if (diff.missingCellImagesRelationships.length) parts.push(`the cell picture relationships are gone (${diff.missingCellImagesRelationships.join(', ')})`);
  if (diff.missingRelationships.length) parts.push(`WPS private relationships were dropped (${diff.missingRelationships.slice(0, 3).join(', ')})`);
  if (diff.danglingImages.length) parts.push(`DISPIMG formulas point at missing pictures (${diff.danglingImages.slice(0, 3).join(', ')})`);
  return `Refusing to save: WPS cell pictures would be damaged — ${parts.join('; ')}`;
}

/** 保真失败时抛出的错误；调用方转成编辑器的导出拒绝。 */
export class PrivatePartsGuardError extends Error {
  constructor(readonly diff: PrivatePartsDiff) {
    super(describePrivatePartsFailure(diff));
    this.name = 'PrivatePartsGuardError';
  }
}

/** 落盘前的硬闸：私有 part 有任何减损就抛错，绝不写出损坏的文件。 */
export function assertPrivatePartsPreserved(
  baseline: ReadonlyMap<string, Uint8Array>,
  output: ReadonlyMap<string, Uint8Array>,
): PrivatePartsDiff {
  const diff = inspectPrivateParts(baseline, output);
  if (!diff.ok) throw new PrivatePartsGuardError(diff);
  return diff;
}
