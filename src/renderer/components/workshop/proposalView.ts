/**
 * 进化工坊的展示层辅助（纯函数，无副作用）。
 *
 * 数据本体来自引擎 skills.proposals.*（类型见 shared/skills/workshop.ts），本文件只把
 * 引擎给的时间戳/状态换算成界面用的标签与配色，不做任何业务判断——尤其不要再琢磨
 * 「这个提案该不该变成已过时」，那是引擎侧的判定（见 apply-transition.ts）。
 */
import {
  SKILL_PROPOSAL_STATUS_LABEL,
  type SkillProposalScanState,
  type SkillProposalStatus,
} from '../../../shared/skills/workshop';

export { SKILL_PROPOSAL_STATUS_LABEL };
export type { SkillProposalStatus };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * 引擎给的是 ISO 字符串。解析失败一律回落到 0（当作很久以前），不要在这里抛异常——
 * 一个坏时间戳不该让整个列表白屏。
 */
const toTimestamp = (iso: string | undefined | null): number => {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
};

/** 列表右侧的短标签：「刚刚 / 31m / 8d」。 */
export const formatAgeLabel = (iso: string | undefined | null, now: number = Date.now()): string => {
  const ts = toTimestamp(iso);
  if (!ts) return '';
  const diff = Math.max(0, now - ts);
  if (diff < MINUTE) return '刚刚';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h`;
  return `${Math.floor(diff / DAY)}d`;
};

/** 详情里的完整说法：「编辑于 32 分钟前」。 */
export const formatEditedAt = (iso: string | undefined | null, now: number = Date.now()): string => {
  const ts = toTimestamp(iso);
  if (!ts) return '';
  const diff = Math.max(0, now - ts);
  if (diff < MINUTE) return '编辑于刚刚';
  if (diff < HOUR) return `编辑于 ${Math.floor(diff / MINUTE)} 分钟前`;
  if (diff < DAY) return `编辑于 ${Math.floor(diff / HOUR)} 小时前`;
  return `编辑于 ${Math.floor(diff / DAY)} 天前`;
};

export type RecencyGroupName = '今天' | '本周较早时候';

/**
 * 原型把列表分成「今天 / 更早」两段。这里按自然日切：同一日历日算今天，
 * 其余一律归到第二段（原型也只有两段，不再细分）。
 */
export const recencyGroupOf = (iso: string | undefined | null, now: number = Date.now()): RecencyGroupName => {
  const ts = toTimestamp(iso);
  if (!ts) return '本周较早时候';
  const then = new Date(ts);
  const today = new Date(now);
  const sameDay =
    then.getFullYear() === today.getFullYear() &&
    then.getMonth() === today.getMonth() &&
    then.getDate() === today.getDate();
  return sameDay ? '今天' : '本周较早时候';
};

export const RECENCY_GROUP_ORDER: RecencyGroupName[] = ['今天', '本周较早时候'];

/**
 * 状态配色。已隔离与已过时共用灰色——两者都是「不用你管了」的终态，
 * 区分它们的是 statusReason 文案而不是颜色。
 */
const STATUS_STYLE: Record<SkillProposalStatus, { color: string; background: string }> = {
  pending: { color: '#FF9719', background: 'rgba(255,151,25,0.12)' },
  applied: { color: '#12B76A', background: 'rgba(18,183,106,0.12)' },
  rejected: { color: '#6B6B6B', background: 'rgba(107,107,107,0.12)' },
  quarantined: { color: '#8B8FA4', background: 'rgba(139,143,164,0.12)' },
  stale: { color: '#8B8FA4', background: 'rgba(139,143,164,0.12)' },
};

export const proposalStatusStyle = (status: SkillProposalStatus) => STATUS_STYLE[status];

/**
 * 扫描状态文案。只用于详情里的补充信息；提案状态才是主状态。
 * 注意 scan.state 与提案 status 是两个枚举，quarantined 在两边同名但含义层次不同。
 */
export const SCAN_STATE_LABEL: Record<SkillProposalScanState, string> = {
  pending: '待扫描',
  clean: '扫描通过',
  failed: '扫描失败',
  quarantined: '已隔离',
};

/** 列表 tab 的顺序与文案，跟状态枚举一一对应。 */
export type ProposalTabKey = 'all' | SkillProposalStatus;

export const PROPOSAL_TABS: { key: ProposalTabKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待处理' },
  { key: 'applied', label: '已应用' },
  { key: 'rejected', label: '已拒绝' },
  { key: 'quarantined', label: '已隔离' },
  { key: 'stale', label: '已过时' },
];

/** 提案来源会话，仅展示不可跳转。 */
export const sourceSessionLabel = (sessionKey: string | undefined | null): string => {
  const raw = (sessionKey ?? '').trim();
  if (!raw) return '';
  // managed key 形态是 agent:<agentId>:lobsterai:<sessionId>，展示只要尾段。
  const parts = raw.split(':');
  return parts[parts.length - 1] || raw;
};