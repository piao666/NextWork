/**
 * 数据结构。和原型（原型/methods.py 做法一、common.Doc）一一对应，字段名用英文，注释写对应的 Python 名字。
 *
 * 模型给的名称、说明、理由按原样保存（通常是字符串；模型偶尔给数字或 null 时也照存，拼提示词时按 Python 的 str() 转），
 * 所以这几个字段的类型写成 string，读的时候不要假定一定非空。
 */

/** 调用方传进来的一篇文档（原型 common.load_docs 读出来的四项）。 */
export interface DocInput {
  /** 文件名，带扩展名，不带路径。 */
  name: string;
  /** 扩展名，小写、不带点；不传时按 Python Path.suffix 的规则从文件名取。 */
  ext?: string;
  /** 修改时间。按本进程的本地时区格式化（和原型一样，原型用的是本机时区的 naive datetime）。 */
  mtime: Date;
  /** 已清洗的正文开头，原型截到 2000 字（按码点）。超过 2000 字的这里也会再截一次。 */
  text: string;
}

/** 规整后的文档。organize 按（修改时间，文件名）排序，编号就是数组下标。 */
export interface Doc {
  name: string;
  stem: string;
  ext: string;
  mtime: Date;
  text: string;
}

/** 子事（原型 dirs[did]["sub"] 的一项）。 */
export interface SubEvent {
  name: string;
  files: string[];
}

/** 事目录（原型 m1_step2 的 dirs[C1…]，加上 assign 里属于它的文件）。 */
export interface EventDir {
  /** C1、C2…，按模型输出的顺序编号；模型给了空目录也占编号。逐篇归位新建的目录是 N1、N2…。 */
  id: string;
  name: string;
  desc: string;
  /** 模型写的调整说明（保持 / 拆自第几组 / 合并…）。 */
  adjust: string;
  /** 目录里的文件名，顺序同原型 assign 的插入顺序（模型输出顺序）。 */
  files: string[];
  /** 超过 10 篇时模型划的子事；没划是 null。 */
  sub: SubEvent[] | null;
}

/** 两层目录树的一级类目（原型 m1_top_level 返回的 tree 的一项）。类目只有名称，原型没有给类目写说明。 */
export interface Category {
  name: string;
  /** 在模型输出「类目」数组里的序号（原型 top[f] = k，空类目被跳过但序号照算）。 */
  index: number;
  /** 两篇及以上的事，建成类目下的目录；文件按（修改时间，文件名）排序。 */
  events: Array<{ id: string; name: string; desc: string; files: string[] }>;
  /** 只有 1 篇的事不建目录，文件直接放在类目下。 */
  directFiles: string[];
}

/** 每篇文档的整理结果（原型 向量聚类_全量分组.csv 的一行）。 */
export interface DocResult {
  name: string;
  mtime: Date;
  category: string;
  categoryIndex: number;
  eventId: string;
  eventName: string;
  /** 所在子事名，没有是空字符串。 */
  subName: string;
  /** 这篇所在的事只有 1 篇，直接放在类目下。 */
  direct: boolean;
  /** 类型；跳过类型这一步时是空字符串。 */
  type: string;
  typeReason: string;
}

export interface OrganizeResult {
  /** 排序后的文档，下标就是给模型看的编号。 */
  docs: Doc[];
  /** 归一化后的向量，按文件名查。逐篇归位要用。 */
  vectors: Map<string, Float64Array>;
  /** 每篇的聚类标签（scipy fcluster 的编号），按 docs 的下标。 */
  clusterLabels: number[];
  /** 事目录（第 2 步加划子事）。逐篇归位用的就是这一层。 */
  events: EventDir[];
  /** 两层目录树。 */
  categories: Category[];
  /** 每篇的结果，顺序同 docs。 */
  perDoc: DocResult[];
}

/** 逐篇归位时的一个目录（原型 run_incremental_b 里的 dirs[did] 加 members[did]）。 */
export interface PlaceDir {
  id: string;
  name: string;
  desc: string;
  /** 目录里现有的文件名。顺序会影响修改时间相同的文件谁算「最近」，原型是放进来的先后。 */
  files: string[];
}

export const PlaceOutcome = {
  AutoPlace: '自动归入',
  AutoCreate: '自动新建',
  NeedsReview: '待整理',
} as const;
export type PlaceAction = typeof PlaceOutcome[keyof typeof PlaceOutcome];

/** 逐篇归位的一次结果（原型 run_incremental_b 的一条记录，加上 evaluate.gate_b 的判断）。 */
export interface PlaceDecision {
  name: string;
  /** 处理方式：自动归入 / 自动新建 / 待整理。 */
  action: PlaceAction;
  /** 模型的选择：目录编号、「新建」或「拒答」。 */
  modelChoice: string;
  /** 模型选的已有目录编号；新建、拒答时是 null。 */
  targetId: string | null;
  /** 模型选的目录名；新建时是模型给的新目录名（原样，可能是空字符串）。 */
  targetName: string;
  /** 新建时实际用的目录名（模型没给名字时是「新目录（文件名去扩展名）」）；不是新建时是空字符串。 */
  newDirName: string;
  reason: string;
  /** 模型所选目录在向量相似度里的名次（从 1 开始），新建、拒答时是 null。 */
  rank: number | null;
  /** 模型所选目录和新文档的相似度，新建、拒答时是 null。 */
  similarity: number | null;
  /** 和所有目录相似度的最大值（新建门槛看这个）；没有目录时是 -Infinity。 */
  topSimilarity: number;
  secondSimilarity: number;
  topDirId: string | null;
  /** 给模型看的目录（按相似度从高到低）。 */
  candidates: Array<{ id: string; name: string; similarity: number }>;
  dirCount: number;
}

/** 改法 B 的自动处理阈值（原型 结果表.md「第 3 步改法 B」：33 篇上选出 R = 5，相似度 ≥ 0.55，新建要求相似度 < 0.7）。 */
export interface GateB {
  R: number;
  tPlace: number;
  tNew: number;
}
