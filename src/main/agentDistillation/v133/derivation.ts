import { EvidenceConfidence, EvidenceSource } from '../../../shared/agentDistillation/v13';
import { DerivationKind } from '../../../shared/agentDistillation/v133';

const marker = new RegExp(`^(?:((?:(?:ref_\\d+|ev_[a-zA-Z0-9]+)[｜|])+))?(${Object.values(DerivationKind).join('|')})[｜|]\\s*依据[:：]\\s*`);

export function splitDerivation(evidence: string): { kind?: DerivationKind; basis: string } {
  const trimmed = evidence.trim();
  const match = marker.exec(trimmed);
  return match ? { kind: match[2] as DerivationKind, basis: `${match[1] ?? ''}${trimmed.slice(match[0].length).trim()}` } : { basis: evidence };
}

export function withDerivation(kind: DerivationKind | undefined, evidence: string): string {
  return kind ? `${kind}｜依据：${evidence}` : evidence;
}

export function validateDerivation(record: Record<string, unknown>, location: string, sources: Array<{ src: string }>, allowed: boolean): void {
  const { kind } = splitDerivation(record.evidence as string);
  if (!kind) return;
  if (!allowed) throw new Error(`Derived evidence requires the v1.3.3 contract: ${location}`);
  if (sources.some(source => source.src !== EvidenceSource.Form && source.src !== EvidenceSource.Doc)) throw new Error(`Derived evidence cannot use account or platform facts: ${location}`);
  const common = /^agents\.(?:mission\.(?:responsible|excluded|tasks\[\d+\])|fallback|rules\.(?:must|should|must_not)\[\d+\]|output\.format|escalate\[\d+\])$/;
  const role = /^soul\.(?:core_truths\[\d+\]|boundaries\[\d+\]|vibe\.tone)$/;
  const rule = /^(?:skills\[\d+\]\.(?:name|description|scope\.(?:applies|excludes)|(?:inputs|steps|done_criteria|outputs|notes)\[\d+\])|agents\.routing\[\d+\]\.when)$/;
  if (!common.test(location) && !(kind === DerivationKind.Role ? role : rule).test(location)) throw new Error(`Derived evidence is not permitted in this field: ${location}`);
  if ('confidence' in record && record.confidence !== EvidenceConfidence.Medium) throw new Error(`Derived content must be marked medium confidence: ${location}`);
}

export const derivationReferenceInstructions = `# v1.3.3 补全与推导引用协议（替代 evidence 只能填写裸编号的限制）
直接事实继续填写来源清单中的 ref_N；补全与推导保留分类前缀，依据使用同一清单的真实编号，例如“岗位通用补全｜依据：ref_1”或“规则推导｜依据：ref_2”。多来源可在依据后用｜连接真实编号。不得丢掉分类前缀，不自造来源编号，不把推导结论伪装成原文。confidence 使用 medium；Leaf 的 src 与依据一致。只有实际存在的字段才填写 confidence/src，mission.tasks 等结构不要新增字段。
岗位通用补全仅用于 SOUL 的信念、立场、语气及 AGENTS 的职责、任务归纳、通用规则、兜底、结果表达和信息不足处理；规则推导用于已有规则支持的 Skill 名称、描述、适用范围、输入、必要判断步骤、完成标准、结论和注意事项，或对应岗位规则与路由。IDENTITY、USER、工具、记忆机制、目录、署名、附件不可用这两类标记补造。
原始业务参数、联系人、权限和审批前提仍须有真实原文依据；推导只能组织已有规则的判断过程，不产生新业务条件。保留用户手动设定优先级，渲染和补充时不得把推导升级为真实授权。
# 本次实际生效的内容策略（覆盖上文继承的原文限定和空值策略）
SOUL、AGENTS 提取时，已有明确岗位名称和职责就是岗位通用补全的依据。应主动生成贴合该岗位的工作取向、交流立场、语气，以及职责组织、常规工作方式、信息不足处理和结果表达；不要因为用户没有逐字写出这些句子，就把 soul 的工作取向、立场、语气或 agents 的通用规则、兜底、结果表达全部留空。这不是补写账号事实或业务政策。数量按实际需要，不凑固定条数，不用一句空泛口号代替具体工作方法。明确设定优先。
例如咨询岗位，可以归纳先厘清咨询事项、区分已知规则与待确认信息、说明结论依据和下一步所需信息的工作方式；这些是可标记来源的岗位通用补全，不是用户原话，不引入新的审批、工具和承诺。其他岗位按各自职责归纳，不照抄咨询场景。
AGENTS 的岗位补全需要落实到适合的 rules、fallback、output.format，不能只改写 mission.responsible 后将工作方式全部留空。通用方法不能成为新的业务门槛：不得仅凭岗位常识要求先查订单、物流、支付状态或先审批才能回答已有规则。SOUL 表达立场与语气，不写这类具体操作闸门。USER、tools、memory、naming、signature 缺少真实依据时仍为空。
Skill 提取时，单条明确规则即使没有显式动作，也要评估它是否已支持一个可复用判断任务；可以整理必要输入、比较条件和文本判断结论，不得仅因原文没有动作清单或文件交付物就返回空技能。仍由模型判断是否独立生成；只有泛化职责没有具体规则时不要自造政策。
裁决和经验补充保留这些合规内容及分类标记；业务复核按上述允许范围理解补全和推导，不把“非逐字原文”本身视为无依据。每次仍只完成当前调用要求的切片、补丁或复核结果，不额外输出其他阶段产物。`;
