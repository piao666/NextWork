import { ProfileFile } from '../../../shared/agentDistillation/contracts';
import { scanPromptInjection } from '../../libs/skillSecurity/skillSecurityPromptAudit';
import { emptyUser, userMetadata, validDate } from './rendering';

const hiddenRatioRule = 'prompt_injection.excessive_hidden_content';
const currentUserMetadata = /^<!-- observed: (\d{4}-\d{2}-\d{2}) \| status: active -->$/;

export function scanDistilledProfile(content: string, name: string) {
  const findings = scanPromptInjection(content, name);
  if (name !== ProfileFile.User) return findings;
  const forRatio = content.trim() === emptyUser ? '# USER.md - User Model' : content.replace(/<!--[\s\S]*?-->/g, comment => {
    const match = comment.match(userMetadata) ?? comment.match(currentUserMetadata);
    return match && validDate(match[1]) ? '' : comment;
  });
  const ratioStillUnsafe = scanPromptInjection(forRatio, name).some(finding => finding.ruleId === hiddenRatioRule);
  return findings.filter(finding => finding.ruleId !== hiddenRatioRule || ratioStillUnsafe);
}
