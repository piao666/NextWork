import { readFileSync } from 'node:fs';
import path from 'node:path';

import postcss from 'postcss';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import MarkdownContent, {
  isInternalHref,
  MARKDOWN_FULL_RENDER_LIMIT,
  safeUrlTransform,
  shouldUseLargeMarkdownPreview,
} from './MarkdownContent';

test('file link text inherits its format color instead of overriding it with theme blue', () => {
  const css = postcss.parse(readFileSync(path.resolve('src/renderer/index.css'), 'utf8'));
  const colors: string[] = [];
  css.walkRules('.markdown-file-link', rule => {
    rule.walkDecls('color', declaration => { colors.push(declaration.value); });
  });
  expect(colors).toEqual(['inherit']);
});

test('renders local document links with format-specific colors without changing web links', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: '[report.docx](file:///C:/project/report.docx) [website](https://example.com)',
  }));
  const fileLink = html.match(/<a[^>]*href="file:[^>]*>/)?.[0];
  const webLink = html.match(/<a[^>]*href="https:[^>]*>/)?.[0];

  expect(fileLink).toContain('rounded-[4px]');
  expect(fileLink).toContain('color:#4E8FE0');
  expect(fileLink).toContain('background-color:rgba(78, 143, 224, 0.12)');
  expect(fileLink).not.toContain('text-white');
  expect(html).not.toContain('brightness-0 invert');
  expect(webLink).not.toContain('bg-[#294AFB]');
  expect(webLink).toContain('text-primary');
});

test('keeps the file icon beside a wrapping long path in narrow conversation columns', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: '[C:\\Users\\25512\\NextWork\\project\\今日AI新闻速览_20261009.docx](file:///C:/Users/25512/NextWork/project/report.docx)',
  }));
  const fileLink = html.match(/<a[^>]*href="file:[\s\S]*?<\/a>/)?.[0];

  expect(fileLink).toContain('min-w-0 max-w-full flex-nowrap items-center');
  expect(fileLink).not.toContain('flex-wrap');
  expect(fileLink).toContain('h-3.5 w-3.5 shrink-0');
  expect(fileLink).toContain('markdown-file-link min-w-0 flex-1 break-words [overflow-wrap:anywhere]');
  expect(fileLink).toContain('background-color:rgba(78, 143, 224, 0.12)');
});

// 现场（2026-12-02 会话 cdeedf83，Mac）：模型把 percent-encode 的整条路径同时写进
// 链接文字和 href，正文里那串编码原样显示成乱码。href 是对的，只是文字没法看。
const ENCODED_LINK_DOCX = '/Users/wutata/NextWork/project/%E4%B8%9C%E5%8D%97%E4%BA%9A%E7%94%B5%E5%95%86%E9%A1%B9%E7%9B%AE%E7%AB%8B%E9%A1%B9%E6%96%B9%E6%A1%88.docx';

test('shows the decoded file name when the link text is the percent-encoded path itself', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: `[${ENCODED_LINK_DOCX}](${ENCODED_LINK_DOCX})`,
  }));
  const linkLabel = html.match(/<span class="markdown-file-link[^"]*">([\s\S]*?)<\/span>/)?.[1];

  expect(linkLabel).toBe('东南亚电商项目立项方案.docx');
  // href 保持编码形式是正确行为，这里只断言显示文字不含编码
  expect(linkLabel).not.toContain('%');
  // 打开的目标仍是解码后的真实路径
  expect(html).toContain('title="/Users/wutata/NextWork/project/东南亚电商项目立项方案.docx"');
});

test('keeps a readable link text unchanged (only encoded link text is replaced)', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: '[项目方案（请查收）](/Users/wutata/NextWork/project/东南亚电商项目立项方案.docx)',
  }));
  const linkLabel = html.match(/<span class="markdown-file-link[^"]*">([\s\S]*?)<\/span>/)?.[1];

  expect(linkLabel).toBe('项目方案（请查收）');
});

test('keeps inline markdown formatting in a normal link text', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: '[**方案**.docx](/Users/wutata/NextWork/project/方案.docx)',
  }));

  expect(html).toMatch(/<strong class="font-semibold">方案<\/strong>\.docx/);
});

test('does not treat a literal percent sign in the link text as an encoded path', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: '[进度100%.docx](/Users/wutata/NextWork/project/进度100%.docx)',
  }));
  const linkLabel = html.match(/<span class="markdown-file-link[^"]*">([\s\S]*?)<\/span>/)?.[1];

  expect(linkLabel).toBe('进度100%.docx');
});

test.each([
  ['jpg', 'icon-icon_tupian', '#F06EAC', '240, 110, 172'],
  ['svg', 'icon-icon_svg', '#F06EAC', '240, 110, 172'],
  ['mp4', 'icon-icon_shipin', '#F06EAC', '240, 110, 172'],
  ['mmd', 'icon-icon_mermaidtubiao', '#20AA98', '32, 170, 152'],
  ['md', 'icon-icon_Markdown', '#20AA98', '32, 170, 152'],
  ['txt', 'icon-icon_wenben', '#20AA98', '32, 170, 152'],
  ['xlsx', 'icon-icon_biaoge', '#3FA46A', '63, 164, 106'],
  ['docx', 'icon-icon_word', '#4E8FE0', '78, 143, 224'],
  ['pptx', 'icon-icon_PPT', '#E8703A', '232, 112, 58'],
  ['pdf', 'icon-icon_PDF', '#E05252', '224, 82, 82'],
  ['zip', 'icon-icon_qitaofficegeshi', '#5B9BF5', '91, 155, 245'],
  ['SVG', 'icon-icon_svg', '#F06EAC', '240, 110, 172'],
  ['py', 'icon-icon_daima', '#294AFB', '41, 74, 251'],
  ['rtf', 'icon-icon_qitaofficegeshi', '#5B9BF5', '91, 155, 245'],
])('matches the resolved file extension %s rather than the link label', (extension, icon, color, rgb) => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: `[download](file:///C:/project/report.${extension})`,
  }));
  const fileLink = html.match(/<a[^>]*href="file:[\s\S]*?<\/a>/)?.[0];
  expect(fileLink).toContain(`src="/iconfont/artifacts/${icon}.svg"`);
  expect(fileLink).not.toContain('_da.svg');
  expect(fileLink).toContain(`color:${color}`);
  expect(fileLink).toContain(`background-color:rgba(${rgb}, 0.12)`);
  expect(fileLink).not.toContain('nwIcon.webp');
});

test.each([
  ['css', 'icon-icon_daima'],
  ['html', 'icon-icon_wangye'],
  ['htm', 'icon-icon_wangye'],
  ['CSS', 'icon-icon_daima'],
  ['HTML', 'icon-icon_wangye'],
])('uses the requested inline icon and blue file style for %s', (extension, icon) => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: `[download](file:///C:/project/page.${extension})`,
  }));
  expect(html).toContain('color:#294AFB');
  expect(html).toContain('background-color:rgba(41, 74, 251, 0.12)');
  expect(html).toContain(`src="/iconfont/artifacts/${icon}.svg"`);
  expect(html).not.toContain('iconImg/nwIcon.webp');
  expect(html).not.toContain('icon-icon_qitaofficegeshi');
});

test.each(['http://localhost:3000', 'http://localhost:5175/index.html', 'http://127.0.0.1:3000'])('adds the local service icon without changing link behavior for %s', (url) => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: `[preview](${url})`,
  }));
  const link = html.match(/<a[^>]*>/)?.[0];
  expect(link).toContain(`href="${url}"`);
  expect(link).toContain('text-primary hover:text-primary-hover');
  expect(link).not.toContain('background-color');
  expect(html).toContain('src="/iconfont/artifacts/icon-icon_bendiwebfuwu.svg"');
  expect(link).toContain('target="_blank"');
  expect(link).toContain('rel="noopener noreferrer"');
  expect(html).not.toContain('icon-icon_qitaofficegeshi');
});

test.each(['https://example.com', 'https://localhost.example.com', 'https://example.com/localhost:3000'])('leaves external website links without a local service icon: %s', (url) => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: `[website](${url})`,
  }));
  expect(html).toContain(`href="${url}"`);
  expect(html).not.toContain('iconfont/artifacts/');
});

test('keeps directory link icons and colors unchanged', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: '[project](file:///C:/project/)',
  }));
  expect(html).toContain('bg-[#294AFB]/[0.12] text-[#294AFB]');
  expect(html).toContain('<svg');
  expect(html).not.toContain('icon-icon_qitaofficegeshi');
});

test.each([
  '[report.docx](file:///C:/project/report.docx)',
  '[project](file:///C:/project/)',
])('vertically centers local link icons without a top offset: %s', (content) => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content }));
  const fileLink = html.match(/<a[^>]*href="file:[\s\S]*?<\/a>/)?.[0];

  expect(fileLink).toContain('flex-nowrap items-center');
  expect(fileLink).not.toContain('items-start');
  expect(fileLink).not.toContain('mt-');
  if (fileLink?.includes('<img')) {
    expect(fileLink).toContain('my-0 h-3.5 w-3.5 shrink-0');
  }
});

test('large markdown preview threshold only applies to oversized content', () => {
  expect(shouldUseLargeMarkdownPreview('x'.repeat(8 * 1024))).toBe(false);
  expect(shouldUseLargeMarkdownPreview('x'.repeat(8 * 1024 + 1))).toBe(true);
});

test('markdown above the virtualize threshold renders in bounded chunks without truncation', () => {
  // 2026-11-18 生产事故（会话 5c460627）后续：3.1MB md 靠分块虚拟化渲染，
  // 视口外占位、滚到才渲染。SSR（renderToStaticMarkup，无 IntersectionObserver）
  // 下退化为全渲染——10MB 文档内容完整不截断，这是「10MB 是底线」的产品承诺。
  const content = Array.from({ length: 1200 }, (_, i) => `## 章节 ${i + 1}\n\n${'数据 '.repeat(40)}\n`).join('\n');
  expect(content.length).toBeGreaterThan(96 * 1024);

  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content,
    enableLargePreview: false,
  }));
  expect(html).toContain('章节 1');
  expect(html).toContain('章节 500');
  expect(html).not.toMatch(/预览已截断|preview truncated/i);
});

test('markdown above the pathological hard limit is head-tail truncated', () => {
  // 32MB 硬闸只拦「parse 本身都会死」的病态输入：头 128KB + 尾 32KB + 省略标记。
  // marker 布局：头段（保留）、远处中段 marker（应丢弃）、尾部 marker（保留）。
  const head = `# Head section\n\n${'a '.repeat(72 * 1024)}`;
  const leadFiller = 'f'.repeat(72 * 1024);
  const tail = `${'c '.repeat(8 * 1024)}\n\nTail marker tail-marker-end`;
  const bulk = 'x'.repeat(
    MARKDOWN_FULL_RENDER_LIMIT - head.length - leadFiller.length - tail.length - 'middle-marker-dropped'.length,
  );
  const content = `${head}\n\n${leadFiller}\n\nmiddle-marker-dropped\n\n${bulk}\n\n${tail}`;
  expect(content.length).toBeGreaterThan(MARKDOWN_FULL_RENDER_LIMIT);

  const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content }));
  expect(html).toContain('Head section');
  expect(html).toContain('tail-marker-end');
  expect(html).not.toContain('middle-marker-dropped');
  expect(html).toMatch(/已截断|truncated/);
});

test('oversized markdown defaults to a collapsed block that still renders the whole document', () => {
  // 2026-11-07：推翻 11-06 的「y 轴全部放开」。几十页的文件整篇铺开会把会话拉得很长，
  // 所以超阈值默认收起；但收起态必须**完整渲染 markdown**（表格/标题照常），
  // 只在外面加高度上限 + 块内滚动，不能退回「首 4KB + ... + 尾 8KB」的纯文本预览。
  const content = `# Full file\n\n${'x '.repeat(4 * 1024)}\n\n尾段标记 tail-marker`;
  const collapsedHtml = renderToStaticMarkup(React.createElement(MarkdownContent, { content }));
  const disabledHtml = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content,
    enableLargePreview: false,
  }));

  // 正文整篇都在（含最后一段），说明不是截断预览。
  expect(collapsedHtml).toContain('Full file');
  expect(collapsedHtml).toContain('tail-marker');
  expect(collapsedHtml).not.toContain('...');
  // 收起态：限高 + 块内纵向滚动 + 展开入口。
  expect(collapsedHtml).toContain('max-h-[560px]');
  expect(collapsedHtml).toContain('overflow-y-auto');
  expect(collapsedHtml).toMatch(/展开|Expand/);
  expect(collapsedHtml).not.toMatch(/>收起</);
  expect(collapsedHtml).not.toMatch(/>Collapse</);

  // 显式关掉折叠的入口（右侧产物预览、分身编辑器）保持原样：无限高、无按钮。
  expect(disabledHtml).toContain('Full file');
  expect(disabledHtml).toContain('tail-marker');
  expect(disabledHtml).not.toContain('max-h-[560px]');
  expect(disabledHtml).not.toMatch(/展开|Expand|收起|Collapse/);
});

test('small markdown never shows collapse controls or a height cap', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: '# Small file\n\nshort body',
  }));

  expect(html).toContain('Small file');
  expect(html).not.toContain('max-h-[560px]');
  expect(html).not.toMatch(/展开|Expand|收起|Collapse/);
});

test('compact spacing reduces list margins for user message rendering', () => {
  const content = '内容包含：\n\n1. 项目介绍和解决方案\n2. 核心功能';
  const defaultHtml = renderToStaticMarkup(React.createElement(MarkdownContent, { content }));
  const compactHtml = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content,
    spacing: 'compact',
  }));

  expect(defaultHtml).toContain('my-3');
  expect(compactHtml).toContain('my-1');
  expect(compactHtml).not.toContain('my-3');
});

test('kit links are treated as safe internal links', () => {
  expect(safeUrlTransform('kit://design@lobsterai-kits')).toBe('kit://design@lobsterai-kits');
  expect(isInternalHref('kit://design@lobsterai-kits')).toBe(true);
});

test('dingtalk deep links survive the whitelist as external links', () => {
  // The 日报/日志 receipt links back into the DingTalk client. Stripping the
  // scheme left an empty href, so clicking did nothing.
  const deepLink = 'dingtalk://dingtalkclient/page/link?url=https%3A%2F%2Fexample.com&pc_slide=true';
  expect(safeUrlTransform(deepLink)).toBe(deepLink);
  expect(isInternalHref(deepLink)).toBe(false);
});

test('renders a dingtalk receipt link with a non-empty href', () => {
  const deepLink = 'dingtalk://dingtalkclient/page/link?url=https%3A%2F%2Fexample.com';
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: `快速链接：[在钉钉中查看日志](${deepLink})`,
  }));

  // An empty href is what made the link unclickable.
  expect(html).toContain('href="dingtalk://dingtalkclient/page/link?url=https%3A%2F%2Fexample.com"');
  expect(html).toContain('在钉钉中查看日志');
});

test('resolves an empty markdown target from the displayed file name', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: '下载：[报告.docx]()',
    resolveLocalFilePath: (href: string, text: string) => href || `C:/workspace/${text}`,
  }));

  expect(html).toContain('href="file:///C:/workspace/%E6%8A%A5%E5%91%8A.docx"');
  expect(html).toContain('报告.docx');
});

test('preserves special characters in encoded local file link paths', () => {
  const filePath = 'D:/交付 文件/销量#1%版(最终)?.pdf';
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: `[报告](file:///${filePath})`,
  }));

  expect(html).toContain(`title="${filePath}"`);
  expect(html).toContain(
    'href="file:///D:/%E4%BA%A4%E4%BB%98%20%E6%96%87%E4%BB%B6/%E9%94%80%E9%87%8F%231%25%E7%89%88%28%E6%9C%80%E7%BB%88%29%3F.pdf"',
  );
});

test('normalizes a bare Windows path with backslashes before markdown parsing', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: String.raw`[报告](D:\交付 文件\月饼报告.pdf)`,
  }));

  expect(html).toContain('title="D:/交付 文件/月饼报告.pdf"');
  expect(html).toContain(
    'href="file:///D:/%E4%BA%A4%E4%BB%98%20%E6%96%87%E4%BB%B6/%E6%9C%88%E9%A5%BC%E6%8A%A5%E5%91%8A.pdf"',
  );
});

test('does not treat generic empty-link text as a local file', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: '[点击这里]()',
    resolveLocalFilePath: (_href: string, text: string) => `C:/workspace/${text}`,
  }));

  expect(html).not.toContain('file:///C:/workspace');
});

test('unsafe markdown protocols are still stripped', () => {
  expect(safeUrlTransform('javascript:alert(1)')).toBe('');
  expect(safeUrlTransform('data:text/html;base64,PHNjcmlwdD4=')).toBe('');
});

test('inline image payloads survive the url whitelist', () => {
  // Shared documents and generated markdown embed local pictures as data URLs.
  // Dropping the scheme left the <img> with no src at all.
  const png = `data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='}`;
  expect(safeUrlTransform(png)).toBe(png);
  expect(safeUrlTransform('data:image/svg+xml;base64,PHN2Zy8+')).toBe('data:image/svg+xml;base64,PHN2Zy8+');
  // Non-image data payloads stay blocked.
  expect(safeUrlTransform('data:application/pdf;base64,AAAA')).toBe('');
});

test('renders a data URL image with a non-empty src', () => {
  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: `![图标](${png})`,
  }));

  expect(html).toContain(`src="${png}"`);
});

test('assistant details markup is rendered as static content instead of a fake action', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: '<details><summary>查找技能目录中...</summary>尚未执行工具。</details>',
  }));

  expect(html).toContain('查找技能目录中...');
  expect(html).toContain('尚未执行工具。');
  expect(html).not.toContain('<details');
  expect(html).not.toContain('<summary');
});

test('renders raw HTML elements with inline styles instead of escaping them', () => {
  const content =
    '<div style="background:#e8f4fd;color:#1a3a5c">日期： 2026年9月1日（周二）</div>\n';
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content }));

  expect(html).not.toContain('&lt;div');
  expect(html).toContain('<div style="background:#e8f4fd;color:#1a3a5c">');
  expect(html).toContain('日期： 2026年9月1日（周二）');
});

test('converts tab-separated grids into tables in the local preview', () => {
  const content = '项目\t详情\n☀️ 天气\t晴间轻霾\n🌡️ 气温\t20℃ ~ 30℃\n';
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content }));

  expect(html).toContain('<table');
  expect(html).toContain('☀️ 天气');
});

test('strips <style> blocks, scripts, iframes and event-handler attributes from raw HTML', () => {
  const content =
    '<style>body { background: #fff; }</style>\n<div style="color:red" onclick="alert(1)" onerror="x()">ok</div>\n';
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content }));

  expect(html).not.toContain('<style>body');
  expect(html).not.toContain('onclick');
  expect(html).not.toContain('onerror');
  expect(html).toContain('ok');
});

test('does not blow up with blank lines before tables inside a wrapper div', () => {
  const content =
    '<div style="background:#e8f4fd">\nA\n\n| 项目 | 详情 |\n| --- | --- |\n| 天气 | 晴 ☀️ |\n</div>\n';
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content }));

  expect(html).toContain('<table');
  expect(html).toContain('天气</td>');
  expect(html).not.toMatch(/\n{4,}/);
});

test('a lone tilde used for Chinese ranges is not treated as strikethrough', () => {
  // remark-gfm defaults to singleTilde:true, so the first two `~` of a
  // paragraph paired up and a whole clause ("40~50℃的温水…泡10") got a line
  // through it in the task/妙招 rendering.
  const content = '① 用 40~50℃ 的温水没过柿子，泡 10~24 小时即可。';
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content }));

  expect(html).not.toContain('<del>');
  expect(html).toContain('40~50℃');
  expect(html).toContain('10~24');
});

test('the standard double tilde still renders strikethrough', () => {
  const content = '这条 ~~已作废~~ 请忽略';
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content }));

  expect(html).toContain('<del>已作废</del>');
});
