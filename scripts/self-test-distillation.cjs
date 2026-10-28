const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');

const args = process.argv.slice(2);
const TestMode = { Fresh: 'fresh', Resume: 'resume', CheckpointResume: 'checkpoint-resume' };
const argument = name => args[args.indexOf(name) + 1];
if (!args.includes('--live') || !args.includes('--job') || !args.includes('--out')) {
  throw new Error('Explicit --live --job <id> --out <workspace directory> are required');
}
const root = path.resolve(__dirname, '..');
const output = path.resolve(root, argument('--out'));
if (!output.startsWith(`${path.join(root, 'outputs')}${path.sep}`)) throw new Error('Self-test output must be inside workspace outputs');
const port = args.includes('--port') ? Number(argument('--port')) : 47880;
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid loopback proxy port');
fs.mkdirSync(output, { recursive: true });
const resultPath = path.join(output, 'result.json');
const checkpointPath = path.join(output, 'checkpoint.json');
if (args.includes('--resume-test') && !fs.existsSync(checkpointPath)) throw new Error('Requested test checkpoint does not exist');
const historyPath = path.join(output, 'runs.json');
const history = fs.existsSync(historyPath) ? JSON.parse(fs.readFileSync(historyPath, 'utf8'))
  : fs.existsSync(resultPath) ? [JSON.parse(fs.readFileSync(resultPath, 'utf8'))] : [];
const requireSource = name => require(path.join(root, 'src', name));
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, filename);
};
const { DistillationStatus, DistillationStage, DistillationLimits, PROFILE_FILES } = requireSource('shared/agentDistillation/contracts.ts');
const { runV13Pipeline } = requireSource('main/agentDistillation/v13/pipeline.ts');
const { publishDistillation } = requireSource('main/agentDistillation/publication.ts');
const { AgentProfileService } = requireSource('main/agentDistillation/profileService.ts');
const { parseDocument } = requireSource('main/agentDistillation/documentParser.ts');
const { loadDistillationPrompts, promptFingerprint } = requireSource('main/agentDistillation/prompts.ts');
const { modelRequestTimeoutMs } = requireSource('main/agentDistillation/requestPolicy.ts');
const { scanSkillSecurity } = requireSource('main/libs/skillSecurity/skillSecurityScanner.ts');
const { scanDistilledProfile } = requireSource('main/agentDistillation/v13/security.ts');
const { copySkillAssets } = requireSource('main/agentDistillation/v13/assets.ts');

const profileRoot = path.join(process.env.APPDATA, 'NextWorkDev');
const db = new DatabaseSync(path.join(profileRoot, 'nextclaw.sqlite'), { readOnly: true });
const row = db.prepare('SELECT payload FROM agent_distillation_jobs WHERE id=?').get(argument('--job'));
db.close();
if (!row) throw new Error('Original task not found');
const originalHash = crypto.createHash('sha256').update(row.payload).digest('hex');
const original = JSON.parse(row.payload);
let stored = args.includes('--resume-test') && fs.existsSync(checkpointPath) ? JSON.parse(fs.readFileSync(checkpointPath, 'utf8')) : structuredClone(original);
if (args.includes('--fresh') && !args.includes('--resume-test')) {
  stored.v13 = undefined;
  stored.job.validationIssues = [];
  stored.prompts = loadDistillationPrompts();
  stored.job.promptVersion = promptFingerprint(stored.prompts);
}
stored.job.status = DistillationStatus.Running;
stored.job.errorCode = undefined;
stored.job.diagnostic = undefined;
stored.artifacts = undefined;
stored.published = false;
stored.publicationPending = false;
const modelRef = stored.job.model || stored.input.model;
if (!modelRef.startsWith('lobsterai-server/')) throw new Error('This self-test only uses the selected server model through the running app proxy');
const model = modelRef.slice('lobsterai-server/'.length);
const outputTokenLimit = args.includes('--max-output-tokens') ? Number(argument('--max-output-tokens')) : DistillationLimits.ModelOutputTokens;
if (!Number.isInteger(outputTokenLimit) || outputTokenLimit < 1 || outputTokenLimit > DistillationLimits.ResolvedOutputTokens) throw new Error('Invalid output token limit');
const directory = path.join(output, 'job');
fs.mkdirSync(directory, { recursive: true });
for (const file of stored.job.files) {
  if (path.basename(file.id) !== file.id) throw new Error('Unsafe cached file ID');
  fs.copyFileSync(path.join(profileRoot, 'distillation', original.job.id, file.id), path.join(directory, file.id));
}
const started = Date.now();
const calls = [];
const signal = AbortSignal.timeout(15 * 60 * 1000);
const save = () => fs.writeFileSync(checkpointPath, JSON.stringify(stored, null, 2));
const record = result => {
  result.runStartedAt = started;
  result.recordedTotalRequestCount = history.reduce((total, run) => total + (run.calls?.length ?? 0), 0) + calls.length;
  fs.writeFileSync(resultPath, JSON.stringify(result, null, 2));
  fs.writeFileSync(historyPath, JSON.stringify([...history, result], null, 2));
};
const generate = async request => {
  if (calls.length >= 24) throw new Error('Self-test request budget exhausted');
  const stage = request.stage ?? stored.job.stage;
  const call = { number: calls.length + 1, stage, task: request.extractionKey, startedAt: Date.now(), attempt: request.attempt ?? 1,
    maxOutputTokens: Math.min(request.maxOutputTokens ?? DistillationLimits.ModelOutputTokens, outputTokenLimit) };
  calls.push(call);
  console.log(`[SelfTest] Request ${call.number} stage=${stage} task=${call.task ?? stage} attempt=${call.attempt} model=${modelRef}`);
  const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.any([signal, request.signal, AbortSignal.timeout(modelRequestTimeoutMs(request.extractionKey, stage))]),
    body: JSON.stringify({ model, stream: false, max_tokens: call.maxOutputTokens,
      messages: [{ role: 'system', content: request.system }, { role: 'user', content: request.input }] }),
  });
  if (!response.ok) throw new Error(`Model HTTP ${response.status}`);
  const payload = await response.json();
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('Model returned no text');
  call.durationMs = Date.now() - call.startedAt;
  call.outputCharacters = content.length;
  fs.writeFileSync(path.join(output, `response-${started}-${call.number}.txt`), content);
  console.log(`[SelfTest] Request ${call.number} ended durationMs=${call.durationMs}`);
  return content;
};

async function main() {
  const deps = { root: output, owner: () => stored.owner, prompts: () => stored.prompts, generate,
    parse: parseDocument, imageText: async () => { throw new Error('OCR is not enabled in this self-test'); }, publish: async () => {} };
  await runV13Pipeline({ stored, deps, directory, generate, signal, save, assertActive: () => signal.throwIfAborted(),
    stage: (stage, completed, total) => { stored.job.stage = stage; stored.job.completed = completed ?? 0; stored.job.total = total ?? 0; save(); console.log(`[SelfTest] Stage ${stage} ${completed ?? ''}/${total ?? ''}`); } });
  for (const file of PROFILE_FILES) {
    const findings = scanDistilledProfile(stored.artifacts.files[file], file);
    if (findings.length) throw new Error(`Profile safety scan failed: ${file}: ${JSON.stringify(findings)}`);
  }
  for (const skill of stored.artifacts.skills) {
    const staging = path.join(output, 'skill-scan', skill.id);
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(staging, 'SKILL.md'), skill.content);
    copySkillAssets(skill, stored.job.files, directory, staging);
    const report = await scanSkillSecurity(staging);
    if (report.riskLevel !== 'safe') throw new Error(`Skill safety scan failed: ${skill.id}: ${JSON.stringify(report.findings)}`);
  }
  let agent;
  const agents = { getAgent: () => agent, createAgent: request => { agent = { ...request, enabled: true }; return agent; },
    updateAgent: (_id, updates) => { agent = { ...agent, ...updates }; return agent; } };
  const workspace = () => path.join(output, 'workspace');
  const sync = async () => ({ success: true });
  const store = { save, saveProfile: (_id, revision, snapshot) => fs.writeFileSync(path.join(output, 'profile-version.json'), JSON.stringify({ revision, snapshot }, null, 2)) };
  const profiles = new AgentProfileService({ agents, workspace, sync, assertOwner: () => {} }, store);
  await publishDistillation(stored, signal, { agents, workspace, sync, store, profiles, owner: () => stored.owner,
    skillRoot: path.join(output, 'skills'), sourceRoot: directory, defaultModel: () => modelRef, transaction: operation => operation() });
  if (!stored.published || !agent.enabled) throw new Error('Isolated publication did not complete');
  for (const file of PROFILE_FILES) if (!fs.readFileSync(path.join(workspace(), file), 'utf8').trim()) throw new Error(`Missing published file: ${file}`);
  const currentDb = new DatabaseSync(path.join(profileRoot, 'nextclaw.sqlite'), { readOnly: true });
  const current = currentDb.prepare('SELECT payload FROM agent_distillation_jobs WHERE id=?').get(original.job.id);
  currentDb.close();
  const originalUnchanged = originalHash === crypto.createHash('sha256').update(current.payload).digest('hex');
  if (!originalUnchanged) throw new Error('Original task changed during the isolated test');
  const result = { passed: true, mode: args.includes('--resume-test') ? TestMode.CheckpointResume : args.includes('--fresh') ? TestMode.Fresh : TestMode.Resume,
    model: modelRef, promptVersion: stored.prompts.version, outputTokenLimit, durationMs: Date.now() - started,
    requestCount: calls.length, calls, originalTaskUnchanged: originalUnchanged, gatewaySync: 'isolated stub; live gateway not modified',
    profileFiles: PROFILE_FILES, skills: stored.artifacts.skills.map(skill => ({ id: skill.id, name: skill.name })), output };
  record(result);
  console.log('[SelfTest] PASS', JSON.stringify(result));
}

main().catch(error => {
  record({ passed: false, error: error.message, stack: error.stack, calls, durationMs: Date.now() - started });
  console.error('[SelfTest] FAIL', error);
  process.exitCode = 1;
});
