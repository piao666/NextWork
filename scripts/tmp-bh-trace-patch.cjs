/**
 * 刀1 黑洞埋点补丁：给 gateway-bundle.mjs 的两段无 trace 黑洞打 6 个桩。
 * 黑洞①  CLI run-loop 段（starting... → server-start-import）：lifecycle eager import / gateway lock
 * 黑洞②  server bootstrap 前段（server-start-import → runtime.agent-cli）：bootstrap 入口 / state-write 断言 / 3 DB chunk import / schema preflight
 *
 * 打法：字符串字面量锚点 + IIFE 包裹（保持原 let 链语法位置不变）。
 * 幂等：重复跑会因锚点已改而 NOT FOUND 退出，不会双重打桩。
 * 备份：执行前手动 cp 到 gateway-bundle.mjs.bak-bhtrace-0911（勿删）。
 */
const fs = require('fs');
const P = 'vendor/openclaw-runtime/win-x64/gateway-bundle.mjs';
let b = fs.readFileSync(P, 'utf8');

const TR = (name) =>
  'if(process.env.OPENCLAW_GATEWAY_STARTUP_TRACE)process.stderr.write("[gateway] startup trace: bh.' +
  name +
  ' "+(__t1-__t0).toFixed(1)+"ms\\n")';

// 关键：wrap 的 code 是**表达式**（返回值被外层接住），必须 return。
// 首版漏 return → FCo()/nne() 返回 undefined → detectGatewayRespawnSupervisor
// 直接炸（stability bundle: gateway.startup_failed）。语句段（Eit+ikt）包成
// `return await (a(), await b())` 逗号表达式，同样合法且值无人使用。
const wrap = (code, name) =>
  'await(async()=>{let __t0=performance.now(),__t1=0;try{return await (' +
  code +
  ')}finally{__t1=performance.now();' +
  TR(name) +
  '}})()';

const patches = [
  // 1. lifecycle eager import（FCo = loadGatewayLifecycleRuntimeModule）
  {
    old: 'let t,n=await FCo(),r=n.detectGatewayRespawnSupervisor(',
    new: 'let t,n=' + wrap('FCo()', 'lifecycle-import') + ',r=n.detectGatewayRespawnSupervisor(',
  },
  // 2. acquireGatewayLock（nne）
  {
    old: 'o=await nne({port:e.lockPort}),s=null',
    new: 'o=' + wrap('nne({port:e.lockPort})', 'gateway-lock') + ',s=null',
  },
  // 3. bootstrap 入口分界行（VbE = prepareGatewayServerBootstrap）
  {
    old: 'async function VbE(e){let{port:t,opts:n,log:r,logSecrets:o,loadWorkerEnvironmentStartupModule:s}=e,a=e.formatRuntimeGatewayAuthTokenWarning;',
    new: 'async function VbE(e){if(process.env.OPENCLAW_GATEWAY_STARTUP_TRACE)process.stderr.write("[gateway] startup trace: bh.bootstrap-entry 0.0ms\\n");let{port:t,opts:n,log:r,logSecrets:o,loadWorkerEnvironmentStartupModule:s}=e,a=e.formatRuntimeGatewayAuthTokenWarning;',
  },
  // 4. state-write 断言（Eit=normalizeStateDirEnv + ikt=assertOpenClawStateWriteAllowedAtPath）
  {
    old: 'Eit(process.env),await ikt({databasePath:Vu(process.env),env:process.env})',
    new: wrap(
      'Eit(process.env),await ikt({databasePath:Vu(process.env),env:process.env})',
      'db-assert-state-write',
    ),
  },
  // 5. 三个 DB chunk 的动态 import（preflight / agent-db / state-db-contract）
  //     old 带 let 解构前缀：bundle 里 runDoctorHealthFlow 复用同一 Promise.all，靠前缀区分。
  {
    old: 'let[{OPENCLAW_DATABASE_SCHEMA_DOCS_URL:c,OpenClawDatabaseSchemaPreflightError:l,preflightOpenClawDatabaseSchemas:u},d,p]=await Promise.all([Promise.resolve().then(()=>(Uvo(),Bvo)),Promise.resolve().then(()=>(Tvo(),kvo)),Promise.resolve().then(()=>(Myl(),Oyl))])',
    new:
      'let[{OPENCLAW_DATABASE_SCHEMA_DOCS_URL:c,OpenClawDatabaseSchemaPreflightError:l,preflightOpenClawDatabaseSchemas:u},d,p]=' +
      wrap(
        'Promise.all([Promise.resolve().then(()=>(Uvo(),Bvo)),Promise.resolve().then(()=>(Tvo(),kvo)),Promise.resolve().then(()=>(Myl(),Oyl))])',
        'db-imports',
      ),
  },
  // 6. schema preflight（u = preflightOpenClawDatabaseSchemas）
  {
    old: 'm=u({env:process.env,supportedVersions:{state:p.OPENCLAW_STATE_SCHEMA_VERSION,agent:d.OPENCLAW_AGENT_SCHEMA_VERSION}})',
    new:
      'm=' +
      wrap(
        'u({env:process.env,supportedVersions:{state:p.OPENCLAW_STATE_SCHEMA_VERSION,agent:d.OPENCLAW_AGENT_SCHEMA_VERSION}})',
        'db-preflight',
      ),
  },
];

let applied = 0;
for (const p of patches) {
  const first = b.indexOf(p.old);
  const second = b.indexOf(p.old, first + 1);
  if (first === -1) {
    console.error('NOT FOUND:', JSON.stringify(p.old.slice(0, 80)));
    process.exit(1);
  }
  if (second !== -1) {
    console.error('NOT UNIQUE:', JSON.stringify(p.old.slice(0, 80)));
    process.exit(1);
  }
  b = b.slice(0, first) + p.new + b.slice(first + p.old.length);
  applied++;
  console.log('ok[' + applied + ']', p.new.slice(0, 70));
}
fs.writeFileSync(P, b, 'utf8');
console.log('written, new size', b.length);
