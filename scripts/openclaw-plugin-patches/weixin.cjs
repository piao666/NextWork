'use strict';

const fs = require('fs');
const path = require('path');

const { readJsonFile, writeJsonFile } = require('./common.cjs');

const WEIXIN_PLUGIN_VERSION = '2.4.9';
const WEIXIN_LAZY_OUTBOUND_HOOKS_MARKER = 'lobster_weixin_lazy_outbound_hooks';
const WEIXIN_LAZY_INBOUND_SDK_MARKER = 'lobster_weixin_lazy_inbound_sdk';

function assertWeixinPluginVersion(pluginDir) {
  if (!fs.existsSync(pluginDir)) {
    return false;
  }

  const packageJson = readJsonFile(path.join(pluginDir, 'package.json'));
  if (packageJson?.version !== WEIXIN_PLUGIN_VERSION) {
    throw new Error(
      `openclaw-weixin startup patch expects ${WEIXIN_PLUGIN_VERSION}, found ${packageJson?.version ?? 'unknown'}`,
    );
  }
  return true;
}

function patchWeixinNarrowSdkImports(filePath, label, log) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const original = fs.readFileSync(filePath, 'utf8');
  let src = original.replace(
    /import \{([^}]*)\} from "openclaw\/plugin-sdk\/infra-runtime";/g,
    (statement, importedNames) => {
      const hasFileLock = importedNames.includes('withFileLock');
      const hasTempPath = importedNames.includes('resolvePreferredOpenClawTmpDir');
      if (hasFileLock === hasTempPath) {
        return statement;
      }
      return statement.replace(
        'openclaw/plugin-sdk/infra-runtime',
        hasFileLock ? 'openclaw/plugin-sdk/file-lock' : 'openclaw/plugin-sdk/temp-path',
      );
    },
  );
  // Upstream 2.4.7 already imports from `channel-message`; only the older
  // 2.4.3 layout still needs its `channel-runtime` subpath renamed.
  if (!src.includes('openclaw/plugin-sdk/channel-message')) {
    src = src.replaceAll(
      'openclaw/plugin-sdk/channel-runtime',
      'openclaw/plugin-sdk/channel-reply-pipeline',
    );
  }

  if (src !== original) {
    fs.writeFileSync(filePath, src);
    log(`Patched ${label}: replaced broad OpenClaw SDK imports with narrow entry points`);
  }
}

function buildLazyOutboundHooksHelpers(relativeImport, isTypeScript) {
  const applyParams = isTypeScript
    ? `params: {\n  to: string;\n  text: string;\n  accountId?: string;\n  mediaUrl?: string;\n}`
    : 'params';
  const emitParams = isTypeScript
    ? `params: {\n  to: string;\n  content: string;\n  success: boolean;\n  error?: string;\n  accountId?: string;\n}`
    : 'params';
  const promiseDeclaration = isTypeScript
    ? `let weixinOutboundHooksPromise: Promise<typeof import("${relativeImport}")> | null = null;`
    : 'let weixinOutboundHooksPromise = null;';

  return `// ${WEIXIN_LAZY_OUTBOUND_HOOKS_MARKER}: hooks are not needed for registration or QR login.\n${promiseDeclaration}\nfunction loadWeixinOutboundHooks() {\n  weixinOutboundHooksPromise ??= import("${relativeImport}");\n  return weixinOutboundHooksPromise;\n}\n\nasync function applyWeixinMessageSendingHook(${applyParams}) {\n  try {\n    const hooks = await loadWeixinOutboundHooks();\n    return hooks.applyWeixinMessageSendingHook(params);\n  } catch (error) {\n    logger.warn(\`message_sending hook load error, proceeding with send: \${String(error)}\`);\n    return { cancelled: false, text: params.text };\n  }\n}\n\nfunction emitWeixinMessageSent(${emitParams}) {\n  void loadWeixinOutboundHooks()\n    .then((hooks) => hooks.emitWeixinMessageSent(params))\n    .catch((error) => logger.warn(\`message_sent hook load error: \${String(error)}\`));\n}\n\n`;
}

function patchWeixinLazyOutboundHooks(filePath, label, relativeImport, insertionMarker, log) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  let src = fs.readFileSync(filePath, 'utf8');
  if (src.includes(WEIXIN_LAZY_OUTBOUND_HOOKS_MARKER)) {
    log(`${label} outbound hooks already load lazily, skipping patch`);
    return;
  }

  const staticImport = new RegExp(
    `import \\{\\s*applyWeixinMessageSendingHook,\\s*emitWeixinMessageSent[,]?\\s*\\} from "${relativeImport.replaceAll('.', '\\.')}";\\r?\\n`,
  );
  if (!staticImport.test(src)) {
    throw new Error(`${label}: expected outbound hooks import was not found`);
  }
  src = src.replace(staticImport, '');
  src = src.replace(
    /\/\/ Lazy-imported inside startAccount to avoid pulling in the monitor -> process-message ->\r?\n\/\/ command-auth chain during plugin registration, which can re-enter plugin\/provider registry\r?\n\/\/ resolution before the account actually starts\.\r?\n/,
    '',
  );

  const markerIndex = src.indexOf(insertionMarker);
  if (markerIndex === -1) {
    throw new Error(`${label}: lazy outbound hooks insertion marker was not found`);
  }
  const helpers = buildLazyOutboundHooksHelpers(relativeImport, filePath.endsWith('.ts'));
  src = src.slice(0, markerIndex) + helpers + src.slice(markerIndex);
  fs.writeFileSync(filePath, src);
  log(`Patched ${label}: deferred outbound hook runtime until the first send`);
}

function patchWeixinLazyInboundSdk(processMessagePath, label, log) {
  if (!fs.existsSync(processMessagePath)) {
    return;
  }

  let src = fs.readFileSync(processMessagePath, 'utf8');
  if (src.includes(WEIXIN_LAZY_INBOUND_SDK_MARKER)) {
    log(`${label} inbound SDK already loads lazily, skipping patch`);
    return;
  }

  // Upstream 2.4.7 moved this import to `channel-message`; detect whichever
  // subpath this build uses so the lazy import re-enters the same module.
  const typingImport = /import \{ createTypingCallbacks \} from "openclaw\/plugin-sdk\/(channel-message|channel-reply-pipeline)";\r?\n/;
  const typingMatch = src.match(typingImport);
  const commandAuthImport = /import \{\s*resolveSenderCommandAuthorizationWithRuntime,\s*resolveDirectDmAuthorizationOutcome,?\s*\} from "openclaw\/plugin-sdk\/command-auth";\r?\n/;
  if (!typingMatch || !commandAuthImport.test(src)) {
    throw new Error(`${label}: expected eager inbound SDK imports were not found`);
  }
  const typingSubpath = typingMatch[1];
  src = src.replace(typingImport, '').replace(commandAuthImport, '');

  const authorizationCall = /^(\s*)const \{ senderAllowedForCommands, commandAuthorized \} =/m;
  if (!authorizationCall.test(src)) {
    throw new Error(`${label}: command authorization call was not found`);
  }
  src = src.replace(
    authorizationCall,
    `$1// ${WEIXIN_LAZY_INBOUND_SDK_MARKER}: load command processing only for an inbound message.\n$1const {\n$1  resolveSenderCommandAuthorizationWithRuntime,\n$1  resolveDirectDmAuthorizationOutcome,\n$1} = await import("openclaw/plugin-sdk/command-auth");\n$1const { senderAllowedForCommands, commandAuthorized } =`,
  );

  const typingCall = /^(\s*)const typingCallbacks = createTypingCallbacks\(/m;
  if (!typingCall.test(src)) {
    throw new Error(`${label}: typing callback call was not found`);
  }
  src = src.replace(
    typingCall,
    `$1const { createTypingCallbacks } = await import("openclaw/plugin-sdk/${typingSubpath}");\n$1const typingCallbacks = createTypingCallbacks(`,
  );

  fs.writeFileSync(processMessagePath, src);
  log(`Patched ${label}: deferred command and typing SDK imports until the first inbound message`);
}

function patchWeixinGatewayMethods(channelPath, label, log) {
  if (!fs.existsSync(channelPath)) {
    return;
  }

  let src = fs.readFileSync(channelPath, 'utf8');
  if (!src.includes('gatewayMethods')) {
    const marker = 'configSchema: {';
    const idx = src.indexOf(marker);
    if (idx !== -1) {
      src = src.slice(0, idx) + 'gatewayMethods: ["web.login.start", "web.login.wait"],\n  ' + src.slice(idx);
      fs.writeFileSync(channelPath, src);
      log(`Patched ${label}: added gatewayMethods declaration`);
    }
  } else {
    log(`${label} already has gatewayMethods, skipping patch`);
  }
}

function patchWeixinStartupActivation(weixinManifestPath, log) {
  if (!fs.existsSync(weixinManifestPath)) {
    return;
  }

  const manifest = readJsonFile(weixinManifestPath);
  if (!manifest) {
    log('openclaw-weixin/openclaw.plugin.json could not be parsed, skipping startup activation patch');
    return;
  }

  if (manifest?.activation?.onStartup !== true) {
    manifest.activation = {
      ...(manifest.activation && typeof manifest.activation === 'object' ? manifest.activation : {}),
      onStartup: true,
    };
    writeJsonFile(weixinManifestPath, manifest);
    log('Patched openclaw-weixin/openclaw.plugin.json: enabled startup activation for QR login discovery');
  } else {
    log('openclaw-weixin/openclaw.plugin.json already has startup activation, skipping patch');
  }
}

function patchWeixinDmPolicy(processMsgPath, label, log) {
  if (!fs.existsSync(processMsgPath)) {
    return;
  }

  let pmSrc = fs.readFileSync(processMsgPath, 'utf8');
  const dmPolicyPatchMarker = 'chanCfg_dmPolicy_patch';
  if (!pmSrc.includes(dmPolicyPatchMarker)) {
    const oldAllowFrom = 'configuredAllowFrom: [],';
    const oldDmPolicy = 'dmPolicy: "pairing",';
    const patchedDmPolicy = `dmPolicy: (() => { /* ${dmPolicyPatchMarker} */ const _cc = (deps.config.channels)?.['openclaw-weixin'] ?? {}; return _cc.dmPolicy || 'pairing'; })(),`;
    if (pmSrc.includes(oldDmPolicy) && pmSrc.includes(oldAllowFrom)) {
      pmSrc = pmSrc.replaceAll(oldDmPolicy, patchedDmPolicy);
      pmSrc = pmSrc.replace(
        oldAllowFrom,
        `configuredAllowFrom: (() => { const _cc = (deps.config.channels)?.['openclaw-weixin'] ?? {}; return Array.isArray(_cc.allowFrom) ? _cc.allowFrom.map(String) : []; })(),`
      );
      fs.writeFileSync(processMsgPath, pmSrc);
      log(`Patched ${label}: dmPolicy/allowFrom now read from config`);
    }
  } else {
    log(`${label} dmPolicy patch already applied, skipping`);
  }
}

function patchWeixinAllowFromWildcard(processMsgPath, label, log) {
  if (!fs.existsSync(processMsgPath)) {
    return;
  }

  let pmSrc = fs.readFileSync(processMsgPath, 'utf8');
  const wildcardNeedle = "list.includes('*')";
  if (pmSrc.includes(wildcardNeedle)) {
    log(`${label} allowFrom wildcard patch already applied, skipping`);
    return;
  }

  const replacements = [
    {
      from: 'isSenderAllowed: (id: string, list: string[]) => list.length === 0 || list.includes(id),',
      to: "isSenderAllowed: (id: string, list: string[]) => list.length === 0 || list.includes('*') || list.includes(id),",
    },
    {
      from: 'isSenderAllowed: (id, list) => list.length === 0 || list.includes(id),',
      to: "isSenderAllowed: (id, list) => list.length === 0 || list.includes('*') || list.includes(id),",
    },
  ];

  let patched = false;
  for (const { from, to } of replacements) {
    if (pmSrc.includes(from)) {
      pmSrc = pmSrc.replaceAll(from, to);
      patched = true;
    }
  }

  if (patched) {
    fs.writeFileSync(processMsgPath, pmSrc);
    log(`Patched ${label}: allowFrom now honors wildcard entries`);
  }
}

function patchWeixinMissingContextToken(channelPath, label, log) {
  if (!fs.existsSync(channelPath)) {
    return;
  }

  let src = fs.readFileSync(channelPath, 'utf8');
  const patchMarker = 'nextwork_weixin_missing_context_token';
  if (src.includes(patchMarker)) {
    log(`${label} missing context token validation already applied, skipping`);
    return;
  }

  const isTypeScript = channelPath.endsWith('.ts');
  // 2.4.9 formats the TypeScript source with the `aLog.warn` call wrapped across
  // lines while the compiled dist keeps it inline, so locate the guard block by
  // its own indentation instead of a fixed single-line literal.
  const newline = src.includes('\r\n') ? '\r\n' : '\n';
  const indent = isTypeScript ? '  ' : '    ';
  const startMarker = `${newline}${indent}if (!params.contextToken) {`;
  const startIndex = src.indexOf(startMarker);
  const endMarker = `${newline}${indent}}`;
  const endIndex = startIndex === -1 ? -1 : src.indexOf(endMarker, startIndex);
  if (startIndex === -1 || endIndex === -1) {
    log(`${label} missing context token validation source did not match, skipping`);
    return;
  }

  const replacementBlock = isTypeScript
    ? `${indent}if (!params.contextToken) {${newline}${indent}  // ${patchMarker}${newline}${indent}  throw new Error(${newline}${indent}    \`Weixin delivery requires an active conversation context for to=\${params.to}. Ask the recipient to send a new message before retrying.\`,${newline}${indent}  );${newline}${indent}}`
    : `${indent}if (!params.contextToken) {${newline}${indent}    // ${patchMarker}${newline}${indent}    throw new Error(\`Weixin delivery requires an active conversation context for to=\${params.to}. Ask the recipient to send a new message before retrying.\`);${newline}${indent}}`;

  const bodyStart = startIndex + newline.length;
  const bodyEnd = endIndex + endMarker.length;
  src = src.slice(0, bodyStart) + replacementBlock + src.slice(bodyEnd);
  fs.writeFileSync(channelPath, src);
  log(`${label}: reject delivery without an active conversation context`);
}

/**
 * Upstream `startAccount` awaits `notifyStart` (a ~2.7s network round-trip) *before*
 * booting the monitor. During that window the gateway health monitor sees
 * `setStatus({ running: true })` with no live ingress, restarts the account, and
 * aborts the signal this very start call reserved. When `notifyStart` finally
 * returns, the monitor is handed an aborted signal, so its
 * `while (!abortSignal?.aborted)` body never executes: the channel reports
 * "started" while polling zero times, WeChat never sees the bot online, and
 * inbound messages silently stop (log signature: `Monitor started` and
 * `Monitor ended` in the same millisecond).
 *
 * Boot the monitor first and report `notifyStart` in the background instead.
 */
function patchWeixinStartAccountOrder(channelPath, label, log) {
  if (!fs.existsSync(channelPath)) {
    return;
  }

  let src = fs.readFileSync(channelPath, 'utf8');
  const marker = 'nextwork_weixin_notify_start_after_monitor';
  if (src.includes(marker)) {
    log(`${label} startAccount ordering already patched, skipping`);
    return;
  }

  const newline = src.includes('\r\n') ? '\r\n' : '\n';
  const isTypeScript = channelPath.endsWith('.ts');
  const indent = isTypeScript ? '      ' : '            ';
  const lines = src.split(newline);

  // Drop the blocking notifyStart try/catch that sits ahead of the monitor boot.
  const notifyCallIndex = lines.findIndex((line) => line.includes('await notifyStart({'));
  if (notifyCallIndex === -1) {
    log(`${label} startAccount notifyStart call not found, skipping`);
    return;
  }
  let blockStart = notifyCallIndex;
  while (blockStart >= 0 && !/^\s*try \{$/.test(lines[blockStart])) {
    blockStart -= 1;
  }
  let blockEnd = lines.findIndex(
    (line, index) =>
      index > notifyCallIndex && line.includes('notifyStart failed during startup (ignored)'),
  );
  if (blockStart === -1 || blockEnd === -1) {
    log(`${label} startAccount notifyStart block bounds not found, skipping`);
    return;
  }
  while (blockEnd < lines.length && lines[blockEnd].trim() !== '}') {
    blockEnd += 1;
  }
  if (blockEnd >= lines.length) {
    log(`${label} startAccount notifyStart block terminator not found, skipping`);
    return;
  }
  lines.splice(blockStart, blockEnd - blockStart + 1);

  // Rename the returned monitor task so notifyStart can run alongside it.
  const returnIndex = lines.findIndex((line) => line.includes('return monitorWeixinProvider({'));
  if (returnIndex === -1) {
    log(`${label} startAccount monitor return not found, skipping`);
    return;
  }
  lines[returnIndex] = lines[returnIndex].replace(
    'return monitorWeixinProvider({',
    'const weixinMonitorTask = monitorWeixinProvider({',
  );

  let callEnd = returnIndex;
  while (callEnd < lines.length && lines[callEnd].trim() !== '});') {
    callEnd += 1;
  }
  if (callEnd >= lines.length) {
    log(`${label} startAccount monitor call terminator not found, skipping`);
    return;
  }

  // Two blocks are spliced around the monitor call, not one in front of it:
  // the monitor boot itself is the line being renamed, so anything that has to
  // run *before* it (the abort guard — `monitorWeixinProvider` checks
  // `abortSignal.aborted` synchronously) goes above, and anything that has to
  // run *after* it (the background notifyStart, plus the return of the task)
  // goes below. Returning before the `const` declaration is declared is a
  // temporal-dead-zone error, which is what an earlier single-block version of
  // this patch did.
  const guardLines = [
    `${indent}// ${marker}: boot the monitor before the ~2.7s notifyStart round-trip.`,
    `${indent}// Awaiting notifyStart first let the gateway health monitor restart this`,
    `${indent}// account mid-start, so the signal handed to the monitor was already`,
    `${indent}// aborted and it exited without polling a single time.`,
    `${indent}// The guard below turns that failure loud: an already-aborted signal means`,
    `${indent}// this start was superseded, so refuse to boot a monitor that would poll`,
    `${indent}// zero times and still report the channel as running.`,
    `${indent}if (ctx.abortSignal?.aborted) {`,
    `${indent}  const abortedMessage =`,
    `${indent}    "startAccount received an already-aborted signal; refusing to boot the weixin monitor";`,
    `${indent}  aLog.error(abortedMessage);`,
    `${indent}  ctx.setStatus?.({ accountId: account.accountId, running: false });`,
    `${indent}  throw new Error(abortedMessage);`,
    `${indent}}`,
  ].join(newline);

  const notifyLines = [
    `${indent}void notifyStart({`,
    `${indent}  baseUrl: account.baseUrl,`,
    `${indent}  token: account.token,`,
    `${indent}})`,
    `${indent}  .then((resp) => {`,
    `${indent}    aLog.info("notifyStart acknowledged: ret=" + String(resp.ret));`,
    `${indent}    if (resp.ret !== undefined && resp.ret !== 0) {`,
    `${indent}      aLog.warn("notifyStart: ret=" + String(resp.ret) + " errmsg=" + String(resp.errmsg ?? ""));`,
    `${indent}    }`,
    `${indent}  })`,
    `${indent}  .catch((err) => {`,
    `${indent}    aLog.warn("notifyStart failed during startup (ignored): " + String(err));`,
    `${indent}  });`,
    `${indent}return weixinMonitorTask;`,
  ].join(newline);

  const head = lines.slice(0, returnIndex).join(newline);
  const monitorCall = lines.slice(returnIndex, callEnd + 1).join(newline);
  const tail = lines.slice(callEnd + 1).join(newline);
  src = `${head}${newline}${guardLines}${newline}${monitorCall}${newline}${notifyLines}${tail.length > 0 ? newline + tail : ''}`;

  fs.writeFileSync(channelPath, src);
  log(`${label}: boot monitor before notifyStart (fixes zero-poll false start)`);
}

function patchWeixin({ runtimeExtensionsDir, log }) {
  const pluginDir = path.join(runtimeExtensionsDir, 'openclaw-weixin');
  if (!assertWeixinPluginVersion(pluginDir)) {
    return;
  }

  const sdkImportFiles = [
    path.join(pluginDir, 'index.js'),
    path.join(pluginDir, 'src', 'channel.ts'),
    path.join(pluginDir, 'dist', 'src', 'channel.js'),
    path.join(pluginDir, 'src', 'auth', 'pairing.ts'),
    path.join(pluginDir, 'dist', 'src', 'auth', 'pairing.js'),
    path.join(pluginDir, 'src', 'util', 'logger.ts'),
    path.join(pluginDir, 'dist', 'src', 'util', 'logger.js'),
    path.join(pluginDir, 'src', 'messaging', 'process-message.ts'),
    path.join(pluginDir, 'dist', 'src', 'messaging', 'process-message.js'),
  ];
  for (const filePath of sdkImportFiles) {
    patchWeixinNarrowSdkImports(
      filePath,
      `openclaw-weixin/${path.relative(pluginDir, filePath).replaceAll('\\', '/')}`,
      log,
    );
  }

  patchWeixinLazyOutboundHooks(
    path.join(pluginDir, 'src', 'channel.ts'),
    'openclaw-weixin/src/channel.ts',
    './messaging/outbound-hooks.js',
    '/** Returns true when mediaUrl refers to a local filesystem path (absolute or relative). */',
    log,
  );
  patchWeixinLazyOutboundHooks(
    path.join(pluginDir, 'dist', 'src', 'channel.js'),
    'openclaw-weixin/dist/src/channel.js',
    './messaging/outbound-hooks.js',
    '/** Returns true when mediaUrl refers to a local filesystem path (absolute or relative). */',
    log,
  );
  patchWeixinLazyOutboundHooks(
    path.join(pluginDir, 'src', 'messaging', 'process-message.ts'),
    'openclaw-weixin/src/messaging/process-message.ts',
    './outbound-hooks.js',
    'const MEDIA_OUTBOUND_TEMP_DIR',
    log,
  );
  patchWeixinLazyOutboundHooks(
    path.join(pluginDir, 'dist', 'src', 'messaging', 'process-message.js'),
    'openclaw-weixin/dist/src/messaging/process-message.js',
    './outbound-hooks.js',
    'const MEDIA_OUTBOUND_TEMP_DIR',
    log,
  );

  patchWeixinLazyInboundSdk(
    path.join(pluginDir, 'src', 'messaging', 'process-message.ts'),
    'openclaw-weixin/src/messaging/process-message.ts',
    log,
  );
  patchWeixinLazyInboundSdk(
    path.join(pluginDir, 'dist', 'src', 'messaging', 'process-message.js'),
    'openclaw-weixin/dist/src/messaging/process-message.js',
    log,
  );

  patchWeixinGatewayMethods(
    path.join(pluginDir, 'src', 'channel.ts'),
    'openclaw-weixin/src/channel.ts',
    log
  );
  patchWeixinGatewayMethods(
    path.join(pluginDir, 'dist', 'src', 'channel.js'),
    'openclaw-weixin/dist/src/channel.js',
    log
  );

  patchWeixinStartupActivation(
    path.join(pluginDir, 'openclaw.plugin.json'),
    log
  );

  patchWeixinDmPolicy(
    path.join(pluginDir, 'src', 'messaging', 'process-message.ts'),
    'openclaw-weixin/src/messaging/process-message.ts',
    log
  );
  patchWeixinAllowFromWildcard(
    path.join(pluginDir, 'src', 'messaging', 'process-message.ts'),
    'openclaw-weixin/src/messaging/process-message.ts',
    log
  );
  patchWeixinDmPolicy(
    path.join(pluginDir, 'dist', 'src', 'messaging', 'process-message.js'),
    'openclaw-weixin/dist/src/messaging/process-message.js',
    log
  );
  patchWeixinAllowFromWildcard(
    path.join(pluginDir, 'dist', 'src', 'messaging', 'process-message.js'),
    'openclaw-weixin/dist/src/messaging/process-message.js',
    log
  );
  patchWeixinMissingContextToken(
    path.join(runtimeExtensionsDir, 'openclaw-weixin', 'src', 'channel.ts'),
    'openclaw-weixin/src/channel.ts',
    log
  );
  patchWeixinMissingContextToken(
    path.join(runtimeExtensionsDir, 'openclaw-weixin', 'dist', 'src', 'channel.js'),
    'openclaw-weixin/dist/src/channel.js',
    log
  );

  patchWeixinStartAccountOrder(
    path.join(runtimeExtensionsDir, 'openclaw-weixin', 'src', 'channel.ts'),
    'openclaw-weixin/src/channel.ts',
    log,
  );
  patchWeixinStartAccountOrder(
    path.join(runtimeExtensionsDir, 'openclaw-weixin', 'dist', 'src', 'channel.js'),
    'openclaw-weixin/dist/src/channel.js',
    log,
  );
}

module.exports = {
  WEIXIN_PLUGIN_VERSION,
  assertWeixinPluginVersion,
  patchWeixin,
  patchWeixinLazyInboundSdk,
  patchWeixinLazyOutboundHooks,
  patchWeixinStartAccountOrder,
  patchWeixinNarrowSdkImports,
};
