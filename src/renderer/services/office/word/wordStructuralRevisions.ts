import { XMLParser } from 'fast-xml-parser';
import JSZip from 'jszip';

type XmlNode = Record<string, unknown>;

/** Element name of a preserveOrder node (attributes and text nodes have none). */
function elementName(node: XmlNode): string | undefined {
  return Object.keys(node).find(key => key !== ':@' && key !== '#text' && !key.startsWith('?'));
}

function childrenOf(node: XmlNode, name: string): XmlNode[] {
  const value = node[name];
  return Array.isArray(value) ? value.filter((child): child is XmlNode => !!child && typeof child === 'object') : [];
}

/** Whether `container` directly owns a `mark` child (e.g. w:trPr -> w:del). */
function hasDirectMark(children: XmlNode[], container: string, mark: string): boolean {
  return children.some(child => elementName(child) === container
    && childrenOf(child, container).some(grandchild => elementName(grandchild) === mark));
}

function hasDeletedParagraphMark(children: XmlNode[]): boolean {
  return children.some(pPr => elementName(pPr) === 'w:pPr'
    && childrenOf(pPr, 'w:pPr').some(rPr => elementName(rPr) === 'w:rPr'
      && childrenOf(rPr, 'w:rPr').some(mark => elementName(mark) === 'w:del')));
}

/**
 * Paragraph ids (w14:paraId) that the accepted view no longer contains: paragraphs whose
 * paragraph mark is deleted, and paragraphs inside tracked-deleted table rows or cells.
 * The engine's reviewed-text projection does not remove structural row/cell deletions, so the
 * saved package is the authority for this structural fact. Returns an empty set when the
 * package has no such marks, never guesses from paragraph text.
 */
export async function findStructurallyDeletedParagraphIds(bytes: Uint8Array): Promise<ReadonlySet<string>> {
  const zip = await JSZip.loadAsync(bytes);
  const file = zip.file('word/document.xml');
  if (!file) throw new Error('The saved package has no word/document.xml.');
  const xml = await file.async('string');
  const parsed: unknown = new XMLParser({
    preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', trimValues: false, parseTagValue: false,
  }).parse(xml);
  const ids = new Set<string>();
  const visit = (node: XmlNode, hiddenByContainer: boolean): void => {
    const name = elementName(node);
    if (!name) return;
    const children = childrenOf(node, name);
    const hidden = hiddenByContainer
      || (name === 'w:tr' && hasDirectMark(children, 'w:trPr', 'w:del'))
      || (name === 'w:tc' && hasDirectMark(children, 'w:tcPr', 'w:cellDel'));
    if (name === 'w:p') {
      if (hidden || hasDeletedParagraphMark(children)) {
        const attributes = node[':@'] as Record<string, unknown> | undefined;
        const id = attributes?.['w14:paraId'];
        if (typeof id === 'string' && id) ids.add(id.toUpperCase());
      }
      return;
    }
    for (const child of children) visit(child, hidden);
  };
  if (!Array.isArray(parsed)) throw new Error('The saved document XML is invalid.');
  for (const node of parsed) if (node && typeof node === 'object') visit(node as XmlNode, false);
  return ids;
}
