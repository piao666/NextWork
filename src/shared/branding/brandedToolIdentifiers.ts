/**
 * 内部工具标识符的「可见化」替换。
 *
 * 引擎自带的工具名带内部品牌前缀（`lobsterai_skin_manage`、
 * `nextclaw_image_generate`、`mcp__nextclaw_media_tools__generate_image` 等）。
 * 模型写思考过程时会照抄这些名字，而品牌替换（sanitizeUserVisibleBrandText /
 * sanitizeBrandText / sanitizeUserVisibleBrandText 的 main 版）会整体跳过行内代码
 * 与代码块区间，导致 `` `lobsterai_skin_manage` `` 原样透给用户。
 *
 * 所以这一层单独处理工具标识符，且必须跑在品牌替换之前、不受代码区间保护限制：
 * 已知工具翻译成产品显示名，未登记的至少抹掉内部品牌前缀。
 */
import { getBrandedToolDisplayName } from '../toolDisplayName';
import { ProductBrand } from './product';

/** 形如 lobsterai_skin_manage 的标识符；前后都不能紧邻路径/标识符字符，避免误伤路径。 */
const BRANDED_TOOL_IDENTIFIER_RE =
  /(?<![\w.\/\\-])(?:mcp_+)?(?:lobsterai|nextclaw|nextwork)(?:_+[a-z0-9]+)+(?![\w.\/\\-])/gi;

const PUBLIC_BRAND_NAME = ProductBrand.Name;

/** 未登记的工具标识符兜底：抹掉内部品牌前缀（含 mcp 前缀），不可原样透出。 */
const stripBrandPrefix = (identifier: string): string => identifier.replace(
  /^(?:mcp_+)?(?:lobsterai|nextclaw|nextwork)/i,
  PUBLIC_BRAND_NAME,
);

export const replaceBrandedToolIdentifiers = (text?: string | null): string => {
  const input = text ?? '';
  if (!input) return input;

  return input.replace(
    BRANDED_TOOL_IDENTIFIER_RE,
    identifier => getBrandedToolDisplayName(identifier) ?? stripBrandPrefix(identifier),
  );
};
