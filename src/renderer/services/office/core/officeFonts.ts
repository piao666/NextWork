/**
 * Office fonts are often missing on macOS and Linux, and a wider fallback changes where text
 * wraps: numbers overflow into "#####" in a grid, lines break differently on a slide. Where a
 * bundled, metric-compatible twin exists (OFL fonts with identical advance widths), it is
 * registered under the Office family name before the text is laid out.
 */

const fontUrls = import.meta.glob('../../../assets/office-fonts/*.{ttf,otf}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

interface Face {
  readonly suffix: string;
  readonly weight: string;
  readonly style: 'normal' | 'italic';
}

/** Which files were actually bundled, per prefix — a face that is not there is never requested. */
const BUNDLED = new Set(Object.keys(fontUrls).map(file => /([^/]+)\.(?:ttf|otf)$/.exec(file)?.[1]).filter((name): name is string => Boolean(name)));
const hasFace = (prefix: string, suffix: string): boolean => BUNDLED.has(`${prefix}-${suffix}`);

const REGULAR: Face = { suffix: 'Regular', weight: '400', style: 'normal' };
const BOLD: Face = { suffix: 'Bold', weight: '700', style: 'normal' };
const ITALIC: Face = { suffix: 'Italic', weight: '400', style: 'italic' };
const BOLD_ITALIC: Face = { suffix: 'BoldItalic', weight: '700', style: 'italic' };
const LATIN_FACES: readonly Face[] = [REGULAR, BOLD, ITALIC, BOLD_ITALIC];

/**
 * Office family → bundled file prefix with identical advance widths.
 *
 * Metrics of the twin match the Office face, so a grid cell or a slide line breaks where the
 * original would. Only Latin families qualify: no bundled face has a CJK face's advances.
 */
const METRIC_TWINS: Readonly<Record<string, { prefix: string; faces: readonly Face[] }>> = {
  calibri: { prefix: 'Carlito', faces: LATIN_FACES },
  cambria: { prefix: 'Caladea', faces: LATIN_FACES },
  arial: { prefix: 'LiberationSans', faces: LATIN_FACES },
  'times new roman': { prefix: 'LiberationSerif', faces: LATIN_FACES },
  'courier new': { prefix: 'LiberationMono', faces: LATIN_FACES },
};

/**
 * CJK stand-ins, by the name a document writes.
 *
 * These are NOT metric twins. The only bundled CJK face is Noto Sans SC (regular and bold only),
 * which has its own advances and is a sans face; registering it under 宋体 keeps a headless Linux
 * machine from painting CJK in whatever the browser picked, and matches the class of stand-in the
 * Word chain falls back to. 楷体/仿宋 get nothing: no bundled face is close enough, so the system's
 * own CJK face is the better answer there.
 */
const CJK_STAND_INS: Readonly<Record<string, { prefix: string; faces: readonly Face[] }>> = {
  宋体: { prefix: 'NotoSansSC', faces: [REGULAR, BOLD] },
  simsun: { prefix: 'NotoSansSC', faces: [REGULAR, BOLD] },
};
const SAMPLE = 'mmmmmmmmmmlli0123456789WQ';

const registered = new Map<string, Promise<void>>();

function isInstalled(family: string): boolean {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return true;
  return ['monospace', 'serif', 'sans-serif'].some(base => {
    context.font = `72px ${base}`;
    const fallback = context.measureText(SAMPLE).width;
    context.font = `72px "${family}", ${base}`;
    return context.measureText(SAMPLE).width !== fallback;
  });
}

function urlOf(prefix: string, suffix: string): string | undefined {
  return Object.entries(fontUrls).find(([file]) => new RegExp(`/${prefix}-${suffix}\\.(?:ttf|otf)$`).test(file))?.[1];
}

/** Register stand-ins for the document's missing Office fonts and wait until they can paint. */
export async function prepareOfficeFonts(families: Iterable<string>): Promise<void> {
  const pending: Promise<void>[] = [];
  for (const family of new Set([...families].map(name => name.trim()).filter(Boolean))) {
    const key = family.toLowerCase();
    const twin = METRIC_TWINS[key] ?? CJK_STAND_INS[key];
    if (!twin) continue;
    let loading = registered.get(key);
    if (!loading) {
      loading = isInstalled(family) ? Promise.resolve() : Promise.all(twin.faces.filter(face => hasFace(twin.prefix, face.suffix)).map(async face => {
        const url = urlOf(twin.prefix, face.suffix)!;
        const font = new FontFace(family, `url("${url}")`, { weight: face.weight, style: face.style });
        document.fonts.add(font);
        await font.load();
      })).then(() => undefined, error => { console.warn(`[OfficeFonts] Could not load a stand-in for ${family}:`, error); });
      registered.set(key, loading);
    }
    pending.push(loading);
  }
  await Promise.all(pending);
}