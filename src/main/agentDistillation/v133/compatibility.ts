import { RenderingContract } from '../../../shared/agentDistillation/v132';
import { ExtractionContract } from '../../../shared/agentDistillation/v133';
import { extractionCompatibility } from '../v132/compatibility';
import { v140ExtractionCompatibility } from '../v140/compatibility';

export const v133Compatibility = `# v1.3.3 平台适配约定（优先于继承的旧限制）
新版生效规则覆盖“只能摘录原文动作”“缺少完整SOP不生成技能”“只能输出文件交付物”“岗位信息非原话一律留空”等旧限制。已有明确业务规则时，允许按该规则形成判断类 Skill 的必要输入、判断步骤和文本结论，是否独立生成由模型决定。只有泛化目标、没有明确规则时，不编造业务政策，可保留岗位职责并补充通用工作方式。
在提取阶段完成岗位补全和规则推导；经验补充阶段可基于新资料补充或新增判断技能，优先补充已有技能并保留其ID。对账和裁决保留合法补全及其来源类别，不因非逐字原文或未指定文件交付物拒绝。已有步骤但资料未指定输出形式时仍允许部分经验，不追加反复修复；对新推导的判断技能优先明确文本判断、依据和待补信息。
设定变量只含实际提交内容，空字符串不是事实；数字员工名称保持表单提交值，账号事实保持真实账号来源。补全不能覆盖手动设定或扩大真实执行权限。单任务规则仅在可用 Skill 中完整承接时从岗位规则省略；没有独立 Skill 时保留其有效条件和例外。有据审批前提必须保留，审批条件不等于审批已完成。`;

export function extractionAdapter(prompts: { extractionContract?: string; renderingContract?: string }): string {
  if (prompts.extractionContract === ExtractionContract.V140) return v140ExtractionCompatibility;
  if (prompts.extractionContract === ExtractionContract.V133) return v133Compatibility;
  return prompts.renderingContract === RenderingContract.V132 ? extractionCompatibility : '';
}
