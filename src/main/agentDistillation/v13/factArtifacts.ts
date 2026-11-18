import { ProfileFile } from '../../../shared/agentDistillation/contracts';
import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import type { DistillationArtifacts } from '../artifacts';
import { resolvedSkillContent } from '../skillInstructions';
import { isExecutableSkill } from '../v131/partialSkills';
import { restoreAgentsFactSections } from './agentsFactRepair';
import { assertFactLedger, type FactLedger } from './factLedger';

const punctuation: Record<string, string> = { '，': ',', '：': ':', '；': ';', '（': '(', '）': ')', '！': '!', '？': '?' };
const normalize = (value: string) => value.replace(/\\([\\`*_{}\[\]<>#])/g, '$1').replace(/\*\*|__|`/g, '')
  .replace(/[，：；（）！？]/g, character => punctuation[character]).replace(/\s+/g, '');
const profiles: Record<string, ProfileFile> = { identity: ProfileFile.Identity, soul: ProfileFile.Soul,
  user: ProfileFile.User, agents: ProfileFile.Agents };

export function factArtifactIssues(ledger: FactLedger, candidate: ExtractionV13, artifacts: DistillationArtifacts) {
  assertFactLedger(ledger, candidate);
  const published = candidate.skills.filter(isExecutableSkill);
  const issues: Array<{ factId: string; path: string; profile?: ProfileFile; skillIndex?: number }> = [];
  for (const fact of Object.values(ledger.facts)) {
    if (fact.reference) continue;
    for (const field of fact.binding!.fields) {
      const skillMatch = /^skills\[(\d+)\]/.exec(field.path);
      const skill = skillMatch ? candidate.skills[Number(skillMatch[1])] : undefined;
      const skillIndex = skill && isExecutableSkill(skill) ? published.findIndex(item => item.id === skill.id) : undefined;
      const profile = skillIndex === undefined ? (skill ? ProfileFile.Agents : profiles[field.path.split('.')[0]]) : undefined;
      const artifact = skillIndex === undefined ? undefined : artifacts.skills[skillIndex];
      const content = profile ? artifacts.files[profile] : artifact && resolvedSkillContent(artifact);
      const value = field.value.value ?? field.value.action ?? field.value.text ?? field.value.name ?? field.value.file;
      if (typeof value !== 'string' || !content || !normalize(content).includes(normalize(value))) {
        issues.push({ factId: fact.id, path: field.path, profile, skillIndex });
      }
    }
  }
  return issues;
}

export function assertFactArtifacts(ledger: FactLedger, candidate: ExtractionV13, artifacts: DistillationArtifacts): void {
  const issues = factArtifactIssues(ledger, candidate, artifacts);
  if (issues.length) throw new Error(`Resolved source facts are missing from rendered artifacts: ${issues.map(issue => `[${issue.factId}] ${issue.path}`).join(', ')}. Keep the full factual clause in the relevant executable Skill body or profile, not only truncated metadata.`);
}

export function preserveFactArtifacts(ledger: FactLedger, candidate: ExtractionV13, artifacts: DistillationArtifacts,
  fallback: DistillationArtifacts): string[] {
  const issues = factArtifactIssues(ledger, candidate, artifacts);
  if (!issues.length) return [];
  assertFactArtifacts(ledger, candidate, fallback);
  const repaired = structuredClone(artifacts);
  const restored = new Set<string>();
  for (const issue of issues) {
    if (issue.profile === ProfileFile.Agents) {
      if (restored.has(ProfileFile.Agents)) continue;
      repaired.files[ProfileFile.Agents] = restoreAgentsFactSections(artifacts.files[ProfileFile.Agents], fallback.files[ProfileFile.Agents],
        issues.filter(item => item.profile === ProfileFile.Agents).map(item => item.path));
      restored.add(ProfileFile.Agents);
    } else if (issue.profile) {
      repaired.files[issue.profile] = fallback.files[issue.profile];
      restored.add(issue.profile);
    } else if (issue.skillIndex !== undefined) {
      repaired.skills[issue.skillIndex] = fallback.skills[issue.skillIndex];
      restored.add(candidate.skills.filter(isExecutableSkill)[issue.skillIndex].id);
    }
  }
  assertFactArtifacts(ledger, candidate, repaired);
  artifacts.files = repaired.files;
  artifacts.skills = repaired.skills;
  return [...restored];
}
