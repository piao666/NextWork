// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';

import { makeSlidesFixture, SLIDES_FIXTURE_PARTS } from '../../../../../tests/fixtures/slides';
import { sanitizeInlineChartSvg } from './documentShareSnapshot';
import { renderPptxSlidesSnapshot } from './pptxSlidesSnapshot';

const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const group = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const MODULES = ['用户管理', '订单系统', '支付模块'];

/** A bar chart as pptxgenjs writes it: multi-level category cache, the automatic title turned off. */
const CHART = `${DECL}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}">`
  + '<c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>'
  + '<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>缺陷数量</c:v></c:pt></c:strCache></c:strRef></c:tx>'
  + '<c:cat><c:multiLvlStrRef><c:f>Sheet1!$A$2:$A$4</c:f><c:multiLvlStrCache><c:ptCount val="3"/><c:lvl>'
  + MODULES.map((name, index) => `<c:pt idx="${index}"><c:v>${name}</c:v></c:pt>`).join('')
  + '</c:lvl></c:multiLvlStrCache></c:multiLvlStrRef></c:cat>'
  + '<c:val><c:numRef><c:f>Sheet1!$B$2:$B$4</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>82</c:v></c:pt><c:pt idx="1"><c:v>65</c:v></c:pt><c:pt idx="2"><c:v>58</c:v></c:pt></c:numCache></c:numRef></c:val>'
  + '</c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart>'
  + '<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx>'
  + '<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:crossAx val="1"/></c:valAx>'
  + '</c:plotArea><c:plotVisOnly val="1"/></c:chart></c:chartSpace>';

const CHART_SLIDE = `${DECL}<p:sld ${NS}><p:cSld><p:spTree>${group}`
  + '<p:sp><p:nvSpPr><p:cNvPr id="2" name="标题 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>模块缺陷分布</a:t></a:r></a:p></p:txBody></p:sp>'
  + '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="Chart 2"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'
  + '<p:xfrm><a:off x="914400" y="1828800"/><a:ext cx="6096000" cy="3429000"/></p:xfrm>'
  + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId9"/></a:graphicData></a:graphic></p:graphicFrame>`
  + '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';

const CHART_SLIDE_RELS = `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
  + `<Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`
  + `<Relationship Id="rId9" Type="${REL}/chart" Target="../charts/chart1.xml"/></Relationships>`;

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

function parseBody(body: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = body;
  return host;
}

describe('renderPptxSlidesSnapshot', () => {
  test('draws every slide with the in-app renderer and inlines pictures', async () => {
    const data = toArrayBuffer(await makeSlidesFixture());

    const snapshot = await renderPptxSlidesSnapshot(data);
    const host = parseBody(snapshot.body);

    const frames = host.querySelectorAll('.pptx-slide-frame');
    expect(frames).toHaveLength(2);
    expect(frames[0].getAttribute('data-width')).toBe('1280');
    expect(host.querySelectorAll('.pptx-slide-frame > .lobster-slide')).toHaveLength(2);
    expect(host.textContent).toContain('季度汇报');
    expect(host.textContent).toContain('完成数据迁移');
    // Bullets come from the master's body style, as in the editor.
    expect(host.querySelector('[data-bullet="•"]')).not.toBeNull();
    // The picture is self-contained: no blob: URL that only lives in this process.
    const picture = host.querySelector<HTMLImageElement>('.lobster-slide-picture img');
    expect(picture?.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    expect(snapshot.body).not.toContain('blob:');
    // The editor's slide stylesheet ships with the snapshot.
    expect(snapshot.css).toContain('.lobster-slide-paragraph[data-bullet]::before');
    expect(snapshot.warnings).toEqual([]);
  });

  test('draws pptxgenjs charts like the editor: real categories, no placeholder title', async () => {
    const data = toArrayBuffer(await makeSlidesFixture({
      [SLIDES_FIXTURE_PARTS.slide1]: CHART_SLIDE,
      'ppt/slides/_rels/slide1.xml.rels': CHART_SLIDE_RELS,
      'ppt/charts/chart1.xml': CHART,
    }));

    const snapshot = await renderPptxSlidesSnapshot(data, { sanitizeChartSvg: sanitizeInlineChartSvg });
    const chart = parseBody(snapshot.body).querySelector('.lobster-slide-chart');

    expect(chart?.querySelector('svg')).not.toBeNull();
    for (const name of MODULES) expect(chart?.textContent).toContain(name);
    // pptx-preview printed its hard-coded "图表标题" for an auto-deleted title.
    expect(chart?.textContent).not.toContain('图表标题');
    expect(snapshot.warnings).toEqual([]);
  });

  test('leaves hidden slides out and says so', async () => {
    const fixture = await makeSlidesFixture();
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(fixture);
    const slide = await zip.file(SLIDES_FIXTURE_PARTS.slide2)!.async('string');
    zip.file(SLIDES_FIXTURE_PARTS.slide2, slide.replace('<p:sld ', '<p:sld show="0" '));
    const data = await zip.generateAsync({ type: 'arraybuffer' });

    const snapshot = await renderPptxSlidesSnapshot(data);

    expect(parseBody(snapshot.body).querySelectorAll('.pptx-slide-frame')).toHaveLength(1);
    expect(snapshot.warnings.join('\n')).toContain('1 hidden slide');
  });

  test('keeps pictures within the size budget', async () => {
    const data = toArrayBuffer(await makeSlidesFixture());

    const snapshot = await renderPptxSlidesSnapshot(data, { maxImageBytes: 1 });

    expect(snapshot.body).not.toContain('data:image/png');
    expect(snapshot.warnings.join('\n')).toContain('size limit');
  });

  test('throws on a package that is not a presentation, so the caller can fall back', async () => {
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    zip.file('hello.txt', 'not a deck');
    const data = await zip.generateAsync({ type: 'arraybuffer' });

    await expect(renderPptxSlidesSnapshot(data)).rejects.toThrow();
  });
});
