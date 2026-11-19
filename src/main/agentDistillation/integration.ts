import path from 'node:path';

import type Database from 'better-sqlite3';
import { app, ipcMain, nativeImage } from 'electron';

import {
  DistillationErrorCode,   type DistillationInput, DistillationIpc, type DistillationResult,
type ProfileSaveInput,
} from '../../shared/agentDistillation/contracts';
import type { MaterialInspectionInput } from '../../shared/agentDistillation/materialPreflight';
import { SkillReuseMode } from '../../shared/agentDistillation/skillReuse';
import type { AgentManager } from '../agentManager';
import type { BindCreatedAgent } from '../im/agentCreationBindings';
import { scanSkillSecurity } from '../libs/skillSecurity/skillSecurityScanner';
import { readSkillMarkdownForApp } from '../skills/skillCrypto';
import type { SkillManager } from '../skills/skillManager';
import { validateArtifacts } from './artifacts';
import { checkCancelled, DistillationError, errorCode } from './errors';
import type { GenerateText } from './generation';
import { validateKnowledgeSources, writeKnowledgeFiles } from './knowledgeReferences';
import { MaterialPreflight } from './materialPreflight';
import { createDistillationModelClient } from './modelClient';
import { resolveDistillationModel } from './modelSelection';
import { parseInWorker } from './parser';
import { AgentProfileService } from './profileService';
import { loadDistillationPrompts } from './prompts';
import { publishDistillation } from './publication';
import { writeProfileText } from './safeFiles';
import { DistillationService } from './service';
import type { ReusableSkill } from './skillReuse/catalog';
import { readReusableLibrary } from './skillReuse/library';
import { prepareSkillReuse, revalidateSkillReuse } from './skillReuse/service';
import { DistillationStore } from './store';
import { copySkillAssets } from './v13/assets';
import { scanDistilledProfile } from './v13/security';
import type { ImageText } from './vision';

interface IntegrationDependencies {
  db: Database.Database;
  agents: AgentManager;
  skills: SkillManager;
  owner: () => string;
  account?: () => Record<string, unknown> | null;
  workspace: (agentId: string) => string;
  defaultModel: () => string;
  sync: () => Promise<{ success: boolean }>;
  transaction: (operation: () => void) => void;
  refreshWorkingDirectory?: (agentId: string) => void;
  bindIM?: BindCreatedAgent;
}

export function registerDistillationHandlers(deps: IntegrationDependencies): void {
  const root = path.join(app.getPath('userData'), 'distillation');
  const store = new DistillationStore(deps.db);
  const loadReusableSkills = async (signal: AbortSignal, ids?: string[]) => {
    const definitions = deps.skills.getSkillCatalogDefinitions().filter(entry => !ids || ids.includes(entry.skillKey));
    return readReusableLibrary({ definitions, installed: deps.skills.listSkills(), read: readSkillMarkdownForApp, signal });
  };
  const assertAgentExists = (agentId: string): void => {
    if (!deps.agents.getAgent(agentId)) throw new DistillationError(DistillationErrorCode.NotFound);
  };
  const profiles = new AgentProfileService({ ...deps, assertOwner: assertAgentExists, skillNames: () => deps.skills.listSkills() }, store);
  for (const agent of deps.agents.listAgents()) {
    try { profiles.recover(agent.id); }
    catch (error) { console.error(`[Distillation] Profile recovery failed for ${agent.id}`, error); }
  }
  let model = '';
  const generate = createDistillationModelClient(value => { model = value; });
  const prompts = () => loadDistillationPrompts(path.join(app.getPath('userData'), 'distillation-prompts.json'));
  const imageText = (client: GenerateText): ImageText => async (filePath, configuration, signal, expectedModel, selectedModel, imageData, locator) => {
    const image = imageData ? nativeImage.createFromBuffer(Buffer.from(imageData)) : nativeImage.createFromPath(filePath);
    const size = image.getSize();
    if (image.isEmpty() || size.width * size.height > 40_000_000) throw new DistillationError(DistillationErrorCode.TooLarge);
    const scaled = Math.max(size.width, size.height) > 2048 ? image.resize(size.width >= size.height ? { width: 2048 } : { height: 2048 }) : image;
    const data = scaled.toJPEG(85);
    if (data.byteLength > 5 * 1024 * 1024) throw new DistillationError(DistillationErrorCode.TooLarge);
    return client({ system: configuration.vision, input: `${path.basename(filePath)}${locator ? ` — ${locator}` : ''}`, image: `data:image/jpeg;base64,${data.toString('base64')}`, signal, expectedModel, selectedModel });
  };
  const preflight = new MaterialPreflight({ owner: deps.owner, model: deps.defaultModel, prompts, parse: parseInWorker,
    imageText: imageText(createDistillationModelClient(() => {})) });
  const service = new DistillationService(store, {
    root, owner: deps.owner, account: deps.account,
    prompts, generate, model: () => model, runtimeModel: deps.defaultModel,
    modelLimits: selected => resolveDistillationModel(selected).providerMetadata,
    parse: (filePath, signal, selectedModel) => preflight.parse(filePath, signal, selectedModel),
    imageText: imageText(generate),
    prepareSkills: (stored, signal, generateText) => prepareSkillReuse({ stored, signal, generate: generateText,
      load: loadReusableSkills, save: () => store.save(stored), assertActive: () => {
        checkCancelled(signal);
        if (stored.owner !== deps.owner()) throw new DistillationError(DistillationErrorCode.AccountChanged);
      } }),
    publish: async (stored, signal) => {
      checkCancelled(signal);
      if (stored.owner !== deps.owner()) throw new DistillationError(DistillationErrorCode.AccountChanged);
      const artifacts = stored.artifacts!;
      validateArtifacts(artifacts);
      for (const [name, content] of Object.entries(artifacts.files)) {
        if (scanDistilledProfile(content, name).length) throw new DistillationError(DistillationErrorCode.Security);
      }
      const available = deps.skills.listSkills();
      if (stored.input.skillIds.some(id => !available.some(skill => (skill.id === id || skill.skillKey === id) && skill.enabled))) throw new DistillationError(DistillationErrorCode.Conflict);
      const verifyReuse = async () => {
        if (!stored.skillReuse) return;
        const ids = stored.skillReuse.report.matches.filter(match => match.mode === SkillReuseMode.Reuse).map(match => match.id);
        const skills: ReusableSkill[] = ids.length ? (await loadReusableSkills(signal, ids)).skills : [];
        checkCancelled(signal);
        if (stored.owner !== deps.owner()) throw new DistillationError(DistillationErrorCode.AccountChanged);
        revalidateSkillReuse(stored, skills);
        store.save(stored);
      };
      await verifyReuse();
      for (const id of stored.input.collaboratorAgentIds) {
        assertAgentExists(id);
        if (!deps.agents.getAgent(id)?.enabled) throw new DistillationError(DistillationErrorCode.Conflict);
      }
      const staging = path.join(root, stored.job.id, 'skills');
      validateKnowledgeSources(stored, path.join(root, stored.job.id));
      for (const skill of artifacts.skills) {
        const directory = path.join(staging, skill.id);
        writeProfileText(path.join(directory, 'SKILL.md'), skill.content);
        copySkillAssets(skill, stored.job.files, path.join(root, stored.job.id), directory);
        writeKnowledgeFiles(stored, skill, directory);
        const report = await scanSkillSecurity(directory);
        if (report.riskLevel !== 'safe') throw new DistillationError(DistillationErrorCode.Security);
      }
      checkCancelled(signal);
      if (stored.owner !== deps.owner()) throw new DistillationError(DistillationErrorCode.AccountChanged);
      await publishDistillation(stored, signal, {
        ...deps, profiles, store, verifyReuse, skillRoot: deps.skills.getSkillsRoot(), sourceRoot: path.join(root, stored.job.id),
      });
    },
  });
  const respond = async <Result>(operation: () => Result | Promise<Result>): Promise<DistillationResult<Result>> => {
    try { return { success: true, value: await operation() }; }
    catch (error) {
      console.error('[Distillation] Request failed', error);
      return { success: false, errorCode: errorCode(error), detail: error instanceof DistillationError && error.code === DistillationErrorCode.InvalidInput ? error.message.slice(0, 1200) : undefined };
    }
  };
  ipcMain.handle(DistillationIpc.InspectFiles, (_event, input: MaterialInspectionInput) => respond(() => preflight.inspect(input)));
  ipcMain.handle(DistillationIpc.CancelInspection, (_event, requestId: string) => respond(() => preflight.cancel(requestId)));
  ipcMain.handle(DistillationIpc.Start, (_event, input: DistillationInput) => respond(async () => service.start(await preflight.validate(input))));
  ipcMain.handle(DistillationIpc.List, () => respond(() => service.list()));
  ipcMain.handle(DistillationIpc.Retry, (_event, id: string) => respond(() => service.retry(id)));
  ipcMain.handle(DistillationIpc.Cancel, (_event, id: string) => respond(() => service.cancel(id)));
  ipcMain.handle(DistillationIpc.ProfileRead, (_event, id: string) => respond(() => profiles.read(id)));
  ipcMain.handle(DistillationIpc.ProfileSave, (_event, input: ProfileSaveInput) => respond(() => profiles.save(input)));
}
