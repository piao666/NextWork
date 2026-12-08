/**
 * 出图规范装配器（2026-12-03，对标 dsh-inline-visualizer 的 `guidelines/index.js`）。
 *
 * 规范正文放 `resources/widget-guidelines/*.md`，按模块拼装后注入出图模型的 system prompt：
 *
 *   `_core.md`（必载）+ 各请求模块，用 `\n\n---\n\n` 拼接，顺序 diagram → chart →
 *   mockup → interactive → art。
 *
 * **为什么不返回「当前主题」首行**：dsh 的做法是把主题写进首行，让模型自己决定要不要写
 * `[data-viz-theme="dark"]` 分支。本项目在基线层让色阶随 `data-viz-theme` 镜像翻转
 * （见 canvasWidgetBaseline 的 VIZ_PALETTE），模型只写一份颜色即可，主题信号不再必要；
 * 而且出图模型的 system prompt 在主进程构建、主题在渲染进程，拿不到也不该为此加一条链路。
 *
 * 本文件只做纯文本读取与拼装（不碰 electron），目录由调用方注入，方便单测。
 */

import fs from 'fs';
import path from 'path';

import type { WidgetModule } from './widgetRenderRouting';

/** 核心模块：任何模块都要先附上它。 */
export const CORE_GUIDELINE_MODULE = '_core';

/** 合法模块（与 WidgetModule 的取值一一对应，文件同名）。 */
export const GUIDELINE_MODULES: readonly WidgetModule[] = ['diagram', 'chart', 'mockup', 'interactive', 'art'];

/** 拼装顺序固定：页面排版与配色先在 _core，其后按信息密度递增。 */
const MODULE_ORDER: readonly WidgetModule[] = GUIDELINE_MODULES;

/**
 * 单次返回的软上限（字符）。超过时追加一行提示而**不静默截断** ——
 * 截断会让规范在半句处断掉，模型会把它当成完整规则执行。
 */
export const GUIDELINE_SOFT_LIMIT_CHARS = 18_000;

/** 模块分隔符，与 dsh 的 `'\n\n---\n\n'` 一致。 */
const MODULE_SEPARATOR = '\n\n---\n\n';

export type ModuleCache = Map<string, string | null>;

/**
 * 读单个模块（带缓存）。文件缺失或为空返回 null，由调用方决定是跳过还是报错。
 *
 * 读不到 `_core.md` 属于部署错误（资源没打进包），此时上层会**显式报错**而不是
 * 静默回退 —— 静默回退等于让模型在没有令牌契约的情况下自由发挥，颜色会整体失效。
 */
export const readGuidelineModule = (
  dir: string,
  name: string,
  cache?: ModuleCache,
): string | null => {
  const cached = cache?.get(name);
  if (cached !== undefined) return cached;
  let text: string | null = null;
  try {
    const raw = fs.readFileSync(path.join(dir, `${name}.md`), 'utf8');
    text = raw.trim() || null;
  } catch {
    text = null;
  }
  cache?.set(name, text);
  return text;
};

export type BuildWidgetGuidelinesOptions = {
  /** 规范目录（`resources/widget-guidelines`）。 */
  dir: string;
  /** 说明书里点名的模块；null = 只给 `_core.md`（主模型直接写代码 / 认不出图型）。 */
  module: WidgetModule | null;
  /** 模块文本缓存（同一进程内复用，按目录 + 模块名）。 */
  cache?: ModuleCache;
  /** 覆盖软上限（单测用）。 */
  softLimitChars?: number;
};

export type BuildWidgetGuidelinesResult = {
  text: string;
  /** 实际装入的模块名（按拼装顺序）。 */
  modules: string[];
  /** 读不到的模块（文件缺失）。调用方据此决定日志 / 报错。 */
  missing: string[];
};

/**
 * 装配规范正文。
 *
 * `_core.md` 缺失时抛错：这是部署问题（打包漏了资源），继续往下走只会产出无色 / 变透明的图，
 * 比直接失败更难排查。
 */
export const buildWidgetGuidelines = (options: BuildWidgetGuidelinesOptions): BuildWidgetGuidelinesResult => {
  const core = readGuidelineModule(options.dir, CORE_GUIDELINE_MODULE, options.cache);
  if (!core) {
    throw new Error(
      `widget guidelines: ${CORE_GUIDELINE_MODULE}.md not found in ${options.dir} `
      + '(resource missing from the installation package)',
    );
  }

  const wanted = options.module ? [options.module] : [];
  const blocks: string[] = [core];
  const modules: string[] = [CORE_GUIDELINE_MODULE];
  const missing: string[] = [];
  for (const name of MODULE_ORDER) {
    if (!wanted.includes(name)) continue;
    const body = readGuidelineModule(options.dir, name, options.cache);
    if (!body) {
      missing.push(name);
      continue;
    }
    blocks.push(body);
    modules.push(name);
  }

  let text = blocks.join(MODULE_SEPARATOR);
  const limit = options.softLimitChars ?? GUIDELINE_SOFT_LIMIT_CHARS;
  if (text.length > limit) {
    text += `${MODULE_SEPARATOR}（规范较长：共 ${text.length} 字符，超过建议上限 ${limit}。按上面的条款执行，不要跳读。）`;
  }
  return { text, modules, missing };
};
