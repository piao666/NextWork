import type { DistillationJob } from '../../../shared/agentDistillation/contracts';
import { SkillReuseMode, SkillReuseStatus } from '../../../shared/agentDistillation/skillReuse';
import { i18nService } from '../../services/i18n';
import { DistillationDialogFrame } from './DistillationProgressDialog';

export default function SkillReuseResultDialog({ job, onClose }: { job: DistillationJob; onClose: () => void }) {
  const report = job.skillReuse;
  if (!report) return null;
  const reused = report.matches.filter(match => match.mode === SkillReuseMode.Reuse).length;
  const translate = (key: string) => i18nService.t(`distillation.skillReuse.${key}`);
  return <DistillationDialogFrame onClose={onClose} label={translate('title')} className="distillation-skill-reuse-result">
    <h2>{translate('title')}</h2>
    <p>{translate('summary').replace('{reused}', String(reused)).replace('{generated}', String(report.generatedCount))}</p>
    <p>{translate('boundary')}</p>
    {(report.status === SkillReuseStatus.Deferred || report.incompleteCatalog) && <p role="status">{translate('deferred')}</p>}
    {!report.matches.length && <p>{translate('unmatched')}</p>}
    {report.matches.map(match => <section key={match.id}>
      <h3>{match.name} · {translate(match.mode === SkillReuseMode.Reuse ? 'reused' : 'recommend')}</h3>
      <p>{match.reason}</p>
      {match.prerequisites.length > 0 && <><h4>{translate('prerequisites')}</h4><ul>{match.prerequisites.map(item => <li key={item}>{item}</li>)}</ul></>}
    </section>)}
    <p>{translate('settings')}</p>
  </DistillationDialogFrame>;
}
