export const agentsFactRepairPolicy = 'section-local-agents-fact-repair-v2';

function sectionRange(text: string, heading: string): { start: number; end: number } | undefined {
  const depth = heading.match(/^#+/)![0].length;
  let start: number | undefined;
  let offset = 0;
  let fence = '';
  for (const line of text.split('\n')) {
    const delimiter = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length) fence = '';
    } else if (!fence) {
      const currentDepth = /^(#{1,6}) /.exec(line)?.[1].length;
      if (line.trimEnd() === heading && start === undefined) start = offset;
      else if (start !== undefined && currentDepth !== undefined && currentDepth <= depth) return { start, end: offset };
    }
    offset += line.length + 1;
  }
  return start === undefined ? undefined : { start, end: text.length };
}

function replaceSection(profile: string, safe: string, heading: string): string {
  const source = sectionRange(safe, heading);
  const target = sectionRange(profile, heading);
  if (!source) throw new Error(`Missing canonical factual section: ${heading}`);
  if (!target) {
    if (heading.startsWith('### ')) return replaceSection(profile, safe, '## 规则');
    if (heading === '## 待补充经验（未启用为执行技能）') return `${profile.trimEnd()}\n\n${safe.slice(source.start, source.end).trimEnd()}`;
    throw new Error(`Missing rendered factual section: ${heading}`);
  }
  return profile.slice(0, target.start) + safe.slice(source.start, source.end).trimEnd() + '\n\n' + profile.slice(target.end);
}

function restoreMissionField(profile: string, safe: string, label: string): string {
  const heading = '## 使命与职责范围';
  const source = sectionRange(safe, heading);
  const target = sectionRange(profile, heading);
  if (!source || !target) throw new Error('Missing mission section during factual repair');
  const canonical = safe.slice(source.start, source.end).split('\n').find(line => line.startsWith(`- ${label}：`));
  if (!canonical) throw new Error(`Missing canonical mission field: ${label}`);
  const body = profile.slice(target.start, target.end);
  const matcher = new RegExp(`^- (?:\\*\\*)?${label}[：:](?:\\*\\*)?.*$`, 'm');
  if (!matcher.test(body)) return replaceSection(profile, safe, heading);
  return profile.slice(0, target.start) + body.replace(matcher, () => canonical) + profile.slice(target.end);
}

export function restoreAgentsFactSections(profile: string, safe: string, paths: string[]): string {
  let result = profile;
  for (const field of new Set(paths)) {
    const mission = /^agents\.mission\.(responsible|excluded|tasks)/.exec(field)?.[1];
    if (mission) {
      result = restoreMissionField(result, safe, mission === 'responsible' ? '负责' : mission === 'excluded' ? '不负责' : '主要任务');
      continue;
    }
    const sections: Array<[RegExp, string]> = [
      [/^agents\.(routing|fallback)/, '## 任务路由'],
      [/^agents\.rules\.must_not/, '### 禁止(MUST NOT)'],
      [/^agents\.rules\.must/, '### 必须(MUST)'],
      [/^agents\.rules\.should/, '### 应该(SHOULD)'],
      [/^agents\.tools/, '## Tools'],
      [/^agents\.memory/, '## 记忆使用'],
      [/^agents\.output/, '## 输出规范'],
      [/^agents\.escalate/, '## 升级与求助'],
      [/^skills\[/, '## 待补充经验（未启用为执行技能）'],
    ];
    const section = sections.find(([pattern]) => pattern.test(field))?.[1];
    if (typeof section !== 'string') throw new Error(`No safe local AGENTS repair for field: ${field}`);
    result = replaceSection(result, safe, section);
  }
  if (result.length > 8000) throw new Error('Locally repaired AGENTS exceeds the profile character limit');
  return result.trimEnd();
}
