import { SkinWorkflowKind } from '../../../shared/skin/constants';
import { MediaSelectionMode } from '../../mediaGenerationPolicy';
import { resolveTurnCapabilities, TurnCapability } from './turnCapabilityPrompt';
import type { CoworkMediaSelection } from './types';

export const OpenClawToolName = {
  ApplyPatch: 'apply_patch',
  AskUser: 'ask_user',
  Automations: 'automations',
  Browser: 'browser',
  CreateGoal: 'create_goal',
  Edit: 'edit',
  Exec: 'exec',
  GetGoal: 'get_goal',
  MemoryGet: 'memory_get',
  MemorySearch: 'memory_search',
  NextClawImageGenerate: 'nextclaw_image_generate',
  NextClawVideoGenerate: 'nextclaw_video_generate',
  PreserveSelectedSkillsPrompt: 'lobsterai_preserve_selected_skills_prompt',
  Process: 'process',
  Read: 'read',
  SkillWorkshop: 'skill_workshop',
  SkinManage: 'lobsterai_skin_manage',
  Terminal: 'terminal',
  UpdateGoal: 'update_goal',
  WebFetch: 'web_fetch',
  WebSearch: 'web_search',
  Write: 'write',
} as const;

const FILE_TOOLS = [
  OpenClawToolName.Read,
  OpenClawToolName.Edit,
  OpenClawToolName.Write,
  OpenClawToolName.ApplyPatch,
] as const;

const COMMAND_TOOLS = [
  OpenClawToolName.Exec,
  OpenClawToolName.Process,
  OpenClawToolName.Terminal,
] as const;

const KNOWN_FILE_SKILL_IDS = new Set([
  'docx',
  'pdf',
  'pptx',
  'xlsx',
]);
const KNOWN_WEB_SKILL_IDS = new Set([
  'technology-search',
  'web-search',
]);
const KNOWN_WEATHER_SKILL_IDS = new Set(['weather']);
const KNOWN_BROWSER_SKILL_IDS = new Set([
  'browser-automation',
  'playwright',
]);
const KNOWN_SKILL_CREATION_IDS = new Set([
  'skill-creator',
  'skill-workshop',
]);
const KNOWN_MEDIA_SKILL_IDS = new Set([
  'qwen-image',
  'seedance',
  'seedream',
]);

type TurnToolPolicyInput = {
  prompt: string;
  skillIds?: string[];
  mediaSelection?: CoworkMediaSelection;
  mediaInstructionActive?: boolean;
  workflowKind?: string;
  hasExternalKitCapabilities?: boolean;
  planMode?: boolean;
  planModeExecutionApproved?: boolean;
};

const normalizeSkillIds = (skillIds?: string[]): string[] => (
  [...new Set((skillIds ?? []).map(skillId => skillId.trim().toLowerCase()).filter(Boolean))]
);

const isKnownSkill = (skillId: string): boolean => (
  KNOWN_FILE_SKILL_IDS.has(skillId)
  || KNOWN_WEB_SKILL_IDS.has(skillId)
  || KNOWN_WEATHER_SKILL_IDS.has(skillId)
  || KNOWN_BROWSER_SKILL_IDS.has(skillId)
  || KNOWN_SKILL_CREATION_IDS.has(skillId)
  || KNOWN_MEDIA_SKILL_IDS.has(skillId)
);

/**
 * The vendored OpenClaw v2026.8.1 gateway validates chat.send params with a
 * closed schema and rejects an unknown `toolsAllow` property with
 * INVALID_REQUEST, killing the whole turn at send time. Keep resolving the
 * allowlist (it feeds the prompt-side policy) but only forward it to
 * chat.send once an engine build that accepts the field is deployed.
 * Default off; set OPENCLAW_CHAT_SEND_TOOLS_ALLOW=1 to re-enable.
 */
export function isChatSendToolsAllowForwardingEnabled(): boolean {
  return process.env.OPENCLAW_CHAT_SEND_TOOLS_ALLOW === '1';
}

/**
 * Returns undefined only when filtering would be unsafe because the selected
 * third-party capability cannot be mapped to concrete OpenClaw tool names.
 */
export function resolveTurnToolsAllow(input: TurnToolPolicyInput): string[] | undefined {
  if (input.skillIds === undefined) {
    return undefined;
  }
  const skillIds = normalizeSkillIds(input.skillIds);
  if (input.hasExternalKitCapabilities || skillIds.some(skillId => !isKnownSkill(skillId))) {
    return undefined;
  }

  // Structured user input must remain reachable even when a turn-specific
  // allowlist narrows the rest of the runtime tool surface.
  const capabilities = resolveTurnCapabilities({
    prompt: input.prompt,
    skillIds,
  });
  const weatherSkillSelected = skillIds.some(skillId => KNOWN_WEATHER_SKILL_IDS.has(skillId));
  const baselineWebSearchAllowed = !weatherSkillSelected
    && !input.workflowKind
    && !input.mediaInstructionActive;
  // Managed web search is a low-risk read-only primitive. Keep it visible so
  // the model can recognize research intent semantically even when a different
  // output Skill (for example PDF) owns the turn. Regex capabilities still add
  // routing guidance and fallbacks, but no longer decide whether search exists.
  const tools = new Set<string>([
    OpenClawToolName.AskUser,
    ...(baselineWebSearchAllowed ? [OpenClawToolName.WebSearch] : []),
  ]);

  const add = (...names: readonly string[]): void => {
    names.forEach(name => tools.add(name));
  };

  for (const capability of capabilities) {
    switch (capability) {
      case TurnCapability.Office:
      case TurnCapability.FileDelivery:
        add(...FILE_TOOLS, ...COMMAND_TOOLS);
        break;
      case TurnCapability.WebSearch:
        add(OpenClawToolName.WebSearch, OpenClawToolName.WebFetch, OpenClawToolName.Browser);
        break;
      case TurnCapability.Browser:
        add(OpenClawToolName.Browser, OpenClawToolName.WebFetch);
        break;
      case TurnCapability.ScheduledTask:
        add(OpenClawToolName.Automations);
        break;
      case TurnCapability.Memory:
        add(...FILE_TOOLS, OpenClawToolName.MemorySearch, OpenClawToolName.MemoryGet);
        break;
      case TurnCapability.SkillCreation:
        add(...FILE_TOOLS, ...COMMAND_TOOLS, OpenClawToolName.SkillWorkshop);
        break;
      case TurnCapability.CommandExecution:
        add(OpenClawToolName.Read, ...COMMAND_TOOLS);
        break;
      case TurnCapability.FormulaFormatting:
        break;
    }
  }

  if (skillIds.some(skillId => KNOWN_FILE_SKILL_IDS.has(skillId))) {
    add(...FILE_TOOLS, ...COMMAND_TOOLS);
  }
  if (skillIds.some(skillId => KNOWN_WEB_SKILL_IDS.has(skillId))) {
    add(OpenClawToolName.WebSearch, OpenClawToolName.WebFetch, OpenClawToolName.Browser);
  }
  if (skillIds.some(skillId => KNOWN_WEATHER_SKILL_IDS.has(skillId))) {
    add(OpenClawToolName.Read, ...COMMAND_TOOLS);
  }
  if (skillIds.some(skillId => KNOWN_BROWSER_SKILL_IDS.has(skillId))) {
    add(OpenClawToolName.Browser, OpenClawToolName.WebFetch, ...COMMAND_TOOLS);
  }
  if (skillIds.some(skillId => KNOWN_SKILL_CREATION_IDS.has(skillId))) {
    add(...FILE_TOOLS, ...COMMAND_TOOLS, OpenClawToolName.SkillWorkshop);
  }
  if (skillIds.some(skillId => KNOWN_MEDIA_SKILL_IDS.has(skillId))) {
    add(OpenClawToolName.Read, OpenClawToolName.Write, ...COMMAND_TOOLS);
  }
  if (skillIds.length > 0) {
    add(OpenClawToolName.PreserveSelectedSkillsPrompt);
  }

  if (input.mediaInstructionActive && input.mediaSelection?.mode !== MediaSelectionMode.None) {
    if (input.mediaSelection?.mode === MediaSelectionMode.Image) {
      add(OpenClawToolName.NextClawImageGenerate);
    } else if (input.mediaSelection?.mode === MediaSelectionMode.Video) {
      add(OpenClawToolName.NextClawVideoGenerate);
    } else {
      add(OpenClawToolName.NextClawImageGenerate, OpenClawToolName.NextClawVideoGenerate);
    }
  }

  if (input.workflowKind === SkinWorkflowKind.SkinPack) {
    add(OpenClawToolName.NextClawImageGenerate, OpenClawToolName.SkinManage);
  }

  if (input.planMode) {
    add(
      OpenClawToolName.Read,
      OpenClawToolName.Exec,
      OpenClawToolName.Process,
      OpenClawToolName.GetGoal,
      OpenClawToolName.CreateGoal,
      OpenClawToolName.UpdateGoal,
    );
  }
  if (input.planModeExecutionApproved) {
    add(...FILE_TOOLS, ...COMMAND_TOOLS);
  }

  return [...tools];
}
