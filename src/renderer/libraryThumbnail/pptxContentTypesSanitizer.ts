import JSZip from 'jszip';

const CONTENT_TYPES_ENTRY = '[Content_Types].xml';

/**
 * pptxgenjs（≤4.0.1）的 makeXmlContTypes 为每张 slide 都声明一个
 * slideMaster{N}.xml Override，但实际只写入 slideMaster1.xml——多 slide 的
 * pptx 因此在 [Content_Types].xml 里带着指向 zip 内不存在 part 的幽灵声明。
 *
 * pptx-preview 按 Content_Types 声明逐个读取 part：读到幽灵 slideMaster2.xml
 * 时 `files[name].async(...)` 抛 TypeError，且整个 _loadContentTypes 被一个
 * try-catch 吞错，slides 数组永远为空 → slideCount=0 → pptx_no_slides。
 * （实测：PowerPoint/WPS 打开此类文件正常，仅 pptx-preview 严格遍历会炸。）
 *
 * 这里在把内容交给 pptx-preview 之前剔除指向 zip 内不存在 part 的 Override
 * 声明，让声明与实际条目重新一致；一致时原样返回同一 ArrayBuffer（零重打包）。
 */
export const sanitizePptxForPreview = async (
  content: ArrayBuffer,
): Promise<ArrayBuffer> => {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(content);
  } catch {
    // 解不开的容器交给 pptx-preview 报它自己的解析错误
    return content;
  }
  const entry = zip.file(CONTENT_TYPES_ENTRY);
  if (!entry) return content;

  let contentTypesXml: string;
  try {
    contentTypesXml = await entry.async('text');
  } catch {
    return content;
  }

  const ghostPartNames = collectGhostOverridePartNames(contentTypesXml, zip);
  if (ghostPartNames.length === 0) return content;

  zip.file(
    CONTENT_TYPES_ENTRY,
    removeOverridesForPartNames(contentTypesXml, ghostPartNames),
  );
  return zip.generateAsync({ type: 'arraybuffer' });
};

const OVERRIDE_TAG_PATTERN = /<Override\b[^>]*\bPartName="([^"]+)"[^>]*>/g;

// 与 pptx-preview 相同的访问路径：PartName 去掉前导 "/" 后直接查 zip.files
const collectGhostOverridePartNames = (
  contentTypesXml: string,
  zip: JSZip,
): string[] => {
  const ghostPartNames: string[] = [];
  for (const match of contentTypesXml.matchAll(OVERRIDE_TAG_PATTERN)) {
    const partName = match[1];
    if (!partName.startsWith('/')) continue;
    const zipEntry = zip.files[partName.slice(1)] as JSZip.JSZipObject | undefined;
    // Override 声明的 part 一定是文件；目录条目（dir=true）同样算幽灵
    if (!zipEntry || zipEntry.dir) ghostPartNames.push(partName);
  }
  return ghostPartNames;
};

const removeOverridesForPartNames = (
  contentTypesXml: string,
  partNames: string[],
): string => {
  let sanitized = contentTypesXml;
  for (const partName of partNames) {
    const escaped = escapeRegExp(partName);
    sanitized = sanitized.replace(
      new RegExp(
        `<Override\\b[^>]*\\bPartName="${escaped}"[^>]*(?:/>|>\\s*</Override>)\\s*`,
        'g',
      ),
      '',
    );
  }
  return sanitized;
};

const escapeRegExp = (value: string): string => (
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
);
