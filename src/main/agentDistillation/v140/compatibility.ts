import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';

export const v140ExtractionCompatibility = `# v1.4.0 平台接入约定
四份档案在提取阶段只保留真实填写、明确设定与资料事实，缺失字段为 null/[]；岗位方法、性格示例、默认协作建议在最终渲染中生成，不混入证据 Leaf。只有 Skill 的已有明确规则允许规则推导，保留真实来源与 medium 置信度，是否独立生成由模型判断，不要求完整 SOP 或文件交付物，不新增业务条件。
设定仅含实际提交值；同事项同范围业务冲突以手动设定为准，保留其他场景及非冲突信息。名称保持提交值，账号事实保持真实来源，不能赋予权限。业务审批前提不等于审批完成，不能因归属调整丢失条件。单任务规则只有被可用 Skill 完整承接才从岗位规则省略，否则仍保留。`;

export const v140DerivationInstructions = `# v1.4.0 引用协议
直接事实使用来源清单中的真实 ref_N；Skill 的规则推导保留“规则推导｜依据：ref_N”前缀，多个来源用｜连接，confidence 为 medium，Leaf 的 src 沿用规则来源。不得伪造来源或新增字段，不能把推导结论冒充原文。四份档案的知识补全仅在渲染阶段执行，不使用岗位通用补全来源。已有 Skill 的有据推导与无独立 Skill 时保留原规则的机制继续适用。`;

export const v140RenderingCompatibility = `# v1.4.0 平台渲染适配约定
本轮使用新版主动专业创作规则：依据岗位和目标充分补全四份档案，不能退化为只排版切片或空值占位。具体行为、判断方法、情境示例与成果标准可以由模型专业知识提供，不要求伪造证据；窄职责不扩岗，明确要求简短或不要补充时遵从。不凭空新增业务参数、公司制度、审批前置、用户事实、工具权限、资源地址或完成记录。
inputs.岗位与协作语境来自已裁决切片，提供各文件共有的范围、设定及协作偏好，用于保持角色一致；个人事实仍只在 USER 中按其切片呈现。原始表单仅用于理解目标与表达要求，不能恢复已被手动设定覆盖的数字或条款。补全服从生效设定、真实用户偏好和全部有效条件与例外，不把模型默认建议回灌为提取事实。
AGENTS 可以充分展开使命、专业支持方向与成果质量，不等于已经配置对应 Skill。任务路由只使用实际技能标识表；没有真实路由或明确兜底就写 - (暂无)，不添加能力缺失标签或通用拒答段落。Tools、记忆机制、文件命名与署名没有依据时不得补造；业务审批条件必须保留，不表示已获得授权。
USER 默认协作建议使用独立的 ## 默认协作建议，说明可按用户要求调整，不附 observed/status 元数据；真实用户事实使用原切片日期，不伪造观察。没有真实用户事实时不要求日期。
本次是无工具的单轮请求，在当前响应内部自检；不启动独立子代理，不声称完成跨文件检查。平台分配的 slug 是唯一技能目录和路由依据，不发明脚本、附件与引用路径。IDENTITY Name 保持提交名称，Creature/Vibe/Emoji 可按岗位补全，Avatar 只使用真实输入。
平台保存预算仍为 IDENTITY 600、SOUL 3000、USER 4000、AGENTS 8000 字符，预留格式字符；在预算内写出具体有用的内容，不为凑长重复。Skill 仍只保留已裁决内容，不套用档案创作授权，outputs 为空时省略该章，不编造交付物。`;

export function resolvedRoleContext(extraction: ExtractionV13): Record<string, unknown> {
  return {
    name: extraction.identity.name?.value,
    identity: extraction.identity.creature?.value,
    identityVibe: extraction.identity.vibe?.value,
    responsibilities: extraction.agents.mission.responsible?.value,
    excluded: extraction.agents.mission.excluded?.value,
    tasks: extraction.agents.mission.tasks.map(task => task.name),
    tone: extraction.soul.vibe.tone?.value,
    principles: extraction.soul.core_truths.map(leaf => leaf.value),
    boundaries: extraction.soul.boundaries.map(leaf => leaf.value),
    rules: Object.fromEntries(Object.entries(extraction.agents.rules).map(([key, leaves]) => [key, leaves.map(leaf => leaf.value)])),
    communication: extraction.user.comm.map(leaf => leaf.value),
    avoid: extraction.user.avoid.map(leaf => leaf.value),
  };
}
