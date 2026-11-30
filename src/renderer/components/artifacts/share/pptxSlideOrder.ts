const PRESENTATION_PATH = 'ppt/presentation.xml';
const PRESENTATION_RELS_PATH = 'ppt/_rels/presentation.xml.rels';
const OFFICE_RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function parseXml(xml: string): Document | null {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  return document.getElementsByTagName('parsererror').length > 0 ? null : document;
}

function elementsByLocalName(document: Document, localName: string): Element[] {
  return Array.from(document.getElementsByTagName('*')).filter(element => element.localName === localName);
}

function childElementsByLocalName(parent: Element, localName: string): Element[] {
  return Array.from(parent.childNodes).filter(
    (node): node is Element => node.nodeType === 1 && (node as Element).localName === localName,
  );
}

function normalizeZipPath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

function resolveRelationshipTarget(sourcePart: string, target: string): string {
  if (target.startsWith('/')) return normalizeZipPath(target.slice(1));
  const sourceDirectory = sourcePart.slice(0, Math.max(0, sourcePart.lastIndexOf('/') + 1));
  return normalizeZipPath(`${sourceDirectory}${target}`);
}

function getSlideRelationshipId(slideId: Element): string {
  return slideId.getAttributeNS(OFFICE_RELATIONSHIPS_NS, 'id')
    || slideId.getAttribute('r:id')
    || '';
}

/**
 * Read the logical slide order used by PowerPoint/WPS from p:sldIdLst.
 *
 * pptx-preview 1.0.7 ignores this list and sorts slide parts by the number in
 * slideN.xml instead. Newly inserted slides therefore move to the end in a
 * generated share snapshot even though the PPTX itself has the right order.
 */
export async function getPptxPresentationSlideOrder(data: ArrayBuffer): Promise<string[]> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(data);
  const presentationFile = zip.file(PRESENTATION_PATH);
  const relationshipsFile = zip.file(PRESENTATION_RELS_PATH);
  if (!presentationFile || !relationshipsFile) return [];

  const [presentationXml, relationshipsXml] = await Promise.all([
    presentationFile.async('string'),
    relationshipsFile.async('string'),
  ]);
  const presentation = parseXml(presentationXml);
  const relationships = parseXml(relationshipsXml);
  if (!presentation || !relationships) return [];

  const targetsById = new Map<string, string>();
  for (const relationship of elementsByLocalName(relationships, 'Relationship')) {
    if (relationship.getAttribute('TargetMode') === 'External') continue;
    const id = relationship.getAttribute('Id');
    const target = relationship.getAttribute('Target');
    if (!id || !target) continue;
    targetsById.set(id, resolveRelationshipTarget(PRESENTATION_PATH, target));
  }

  const slideIdList = childElementsByLocalName(presentation.documentElement, 'sldIdLst')[0];
  if (!slideIdList) return [];

  return childElementsByLocalName(slideIdList, 'sldId').flatMap(slideId => {
    const target = targetsById.get(getSlideRelationshipId(slideId));
    return target ? [target] : [];
  });
}

/** Reorder pptx-preview's rendered slide nodes to match p:sldIdLst. */
export function reorderPptxPreviewSlides(
  root: ParentNode,
  renderedSlidePaths: string[],
  presentationSlidePaths: string[],
): boolean {
  const wrapper = root.querySelector<HTMLElement>('.pptx-preview-wrapper');
  if (!wrapper) return false;

  // The snapshot is rendered inside an iframe, so its elements belong to a
  // different JavaScript realm. Do not use `instanceof HTMLElement` here.
  const slideElements = Array.from(wrapper.children).filter(
    element => element.classList.contains('pptx-preview-slide-wrapper'),
  ) as HTMLElement[];
  if (
    slideElements.length === 0
    || slideElements.length !== renderedSlidePaths.length
    || renderedSlidePaths.length !== presentationSlidePaths.length
  ) {
    return false;
  }

  const slidesByPath = new Map<string, HTMLElement>();
  renderedSlidePaths.forEach((path, index) => {
    slidesByPath.set(normalizeZipPath(path), slideElements[index]);
  });
  if (slidesByPath.size !== renderedSlidePaths.length) return false;

  const orderedSlides: HTMLElement[] = [];
  for (const path of presentationSlidePaths) {
    const slide = slidesByPath.get(normalizeZipPath(path));
    if (!slide) return false;
    orderedSlides.push(slide);
  }
  if (new Set(orderedSlides).size !== slideElements.length) return false;

  orderedSlides.forEach(slide => wrapper.append(slide));
  return true;
}
