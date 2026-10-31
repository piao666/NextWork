import { type InitialProfile, ProfileFile } from '../../../shared/agentDistillation/contracts';

export function settingsVariables(profile?: InitialProfile): Record<string, string> {
  return {
    '设定-岗位职责': profile?.[ProfileFile.Agents] ?? '',
    '设定-身份': profile?.[ProfileFile.Identity] ?? '',
    '设定-性格': profile?.[ProfileFile.Soul] ?? '',
    '设定-关于你': profile?.[ProfileFile.User] ?? '',
  };
}

export const extractionCompatibility = `# 当前平台接入约定（优先于模板中的同类约定）
设定变量只包含用户实际提交的内容，空字符串不是事实；证据使用证据来源清单的真实来源ID，不自造“设定”来源。岗位业务条款按已注入的手动设定优先级处理；名称仍以数字分身名称为准，账号事实以真实账号信息为准，设定不能授予平台权限。
单任务规则优先归入有依据的 Skill；只有已在可执行 Skill 中完整保留的规则才可从 AGENTS 移除。没有独立 Skill 时仍须在岗位规则中保留有据条件、禁止项与例外，不能因分类调整丢失用户信息。
保留部分经验策略：有名称、描述或适用范围、有效动作的技能可发布，outputs 为空不阻止发布，也不补造交付物。是否生成独立 Skill 由模型依据资料判断，不强制凑齐，不把动作缺失的规则包装成已经可执行的流程。`;

export const renderingCompatibility = `# 当前平台渲染适配约定（优先于上文冲突要求）
本轮只排版已裁决切片，不重新提取原材料，不改变有效数字、条件、例外、动作和禁止事项；不得恢复被手动设定覆盖的旧条款。
普通业务审批条件必须保留，不能因“禁用权限声明、审批要求”删除已有审批流程；只禁止凭文本推断获得了执行权限。单任务规则仅在真实已发布 Skill 完整承接时从 AGENTS 省略；否则保留岗位规则，不丢弃有效信息。
outputs 为空是平台允许的部分经验，省略对应输出章节即可，不返回缺少必填字段，不自造交付物。其他有效步骤、边界必须保留。
本次是无工具的单轮文本请求；在当前响应内部自检，不启动独立子代理或工具，不输出自检说明。
平台分配的技能标识表是唯一目录和路由依据；上游 skill-XX、展示名称与最终 slug 含义不同。YAML name 与目录使用分配的 slug，正文名称使用展示名称。只引用已提供的真实附件映射，不添加脚本、references 或其他虚构文件。
IDENTITY 的 Name 保持用户提交的数字员工名称；保留实际非空字段，不补造空字段。全文不超过600字符。其余产物继续遵守平台大小限制，不因简短而扩写无据事实。`;
