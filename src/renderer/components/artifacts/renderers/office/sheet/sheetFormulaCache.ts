import JSZip from 'jszip';
import type { WorkBook } from 'xlsx';

const decodeXml = (value: string): string => value.replace(
  /&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
  (entity, name: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (name in named) return named[name];
    const code = name.startsWith('#x') ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  },
);

function attributes(tag: string): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  for (const match of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    result[match[1]] = decodeXml(match[2] ?? match[3]);
  }
  return result;
}

function resolvePart(base: string, target: string): string {
  const url = new URL(target, `https://workbook.invalid/${base}`);
  if (url.origin !== 'https://workbook.invalid') throw new Error('External workbook part');
  return decodeURIComponent(url.pathname.slice(1));
}

async function readXml(zip: JSZip, path: string): Promise<string> {
  const entry = zip.file(path);
  if (!entry) throw new Error('Missing workbook part');
  const xml = await entry.async('string');
  if (/<!DOCTYPE|<!\[CDATA\[/i.test(xml)) throw new Error('Unsupported workbook XML');
  return xml.replace(/<!--[\s\S]*?-->/g, '');
}

function relationships(xml: string): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = Object.create(null);
  for (const match of xml.matchAll(/<(?:[\w.-]+:)?Relationship\b[^>]*>/g)) {
    const entry = attributes(match[0]);
    if (entry.Id && entry.Target && entry.TargetMode !== 'External') result[entry.Id] = entry;
  }
  return result;
}

export async function readFormulaCachePresence(
  data: ArrayBuffer,
  workbook: WorkBook,
  preloadedZip?: JSZip,
): Promise<Map<string, Set<string>> | null> {
  const header = new Uint8Array(data, 0, Math.min(2, data.byteLength));
  if (header[0] !== 0x50 || header[1] !== 0x4b) return null;
  const result = new Map<string, Set<string>>();
  try {
    const zip = preloadedZip ?? await JSZip.loadAsync(data);
    const root = relationships(await readXml(zip, '_rels/.rels'));
    const office = Object.values(root).find(entry => entry.Type?.endsWith('/officeDocument'));
    if (!office) return result;
    const workbookPath = resolvePart('', office.Target);
    const slash = workbookPath.lastIndexOf('/');
    const relsPath = `${workbookPath.slice(0, slash + 1)}_rels/${workbookPath.slice(slash + 1)}.rels`;
    const rels = relationships(await readXml(zip, relsPath));
    const workbookXml = await readXml(zip, workbookPath);
    for (const match of workbookXml.matchAll(/<(?:[\w.-]+:)?sheet\b[^>]*\/?\s*>/g)) {
      const sheet = attributes(match[0]);
      const relation = rels[sheet['r:id']];
      if (!workbook.Sheets[sheet.name] || !relation?.Type?.endsWith('/worksheet')) continue;
      const xml = await readXml(zip, resolvePart(workbookPath, relation.Target));
      const cached = new Set<string>();
      for (const cell of xml.matchAll(/<(?:[\w.-]+:)?c\b([^>]*?)(?<!\/)>([\s\S]*?)<\/(?:[\w.-]+:)?c\s*>/g)) {
        const info = attributes(cell[1]);
        const value = cell[2].match(/<(?:[\w.-]+:)?v\b[^>]*>([^<]*)<\/(?:[\w.-]+:)?v\s*>/);
        const hasEmptyString = info.t === 'str' && /<(?:[\w.-]+:)?v\b/.test(cell[2]);
        if (info.r && ((value && value[1].trim() !== '') || hasEmptyString)) cached.add(info.r);
      }
      result.set(sheet.name, cached);
    }
  } catch {
    return new Map();
  }
  return result;
}
