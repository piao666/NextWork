'use strict';

const fs = require('fs');
const path = require('path');

function patchMessageHandler(dingtalkMsgHandlerPath, log) {
  if (!fs.existsSync(dingtalkMsgHandlerPath)) {
    log(`${path.basename(dingtalkMsgHandlerPath)} not found, skipping file:// URL patch`);
    return;
  }

  let dtSrc = fs.readFileSync(dingtalkMsgHandlerPath, 'utf8');
  const brokenPatterns = [
    "imageLocalPaths.map(p => `![image](file://${p})`)",
    'imageLocalPaths.map((p) => `![image](file://${p})`)',
  ];
  const replacement =
    "imageLocalPaths.map(p => { if (process.platform !== 'win32') return `![image](file://${p})`; const n = p.replace(/\\\\/g, '/'); return `![image](file:///${n})`; })";
  const appliedPattern = brokenPatterns.find(pattern => dtSrc.includes(pattern));
  if (appliedPattern) {
    dtSrc = dtSrc.replace(appliedPattern, replacement);
    fs.writeFileSync(dingtalkMsgHandlerPath, dtSrc);
    log(`Patched ${path.relative(process.cwd(), dingtalkMsgHandlerPath)}: fixed file:// URL format for Windows`);
  } else if (dtSrc.includes("file:///${n}")) {
    log(`${path.relative(process.cwd(), dingtalkMsgHandlerPath)} file:// URL patch already applied, skipping`);
  } else {
    log(`${path.relative(process.cwd(), dingtalkMsgHandlerPath)}: file:// pattern not found, skipping`);
  }

  const exactAccountPattern = 'if (match.accountId && match.accountId !== accountId) continue;';
  const wildcardAccountPattern = 'if (match.accountId && match.accountId !== "*" && match.accountId !== accountId) continue;';
  if (dtSrc.includes(exactAccountPattern)) {
    dtSrc = dtSrc.replaceAll(exactAccountPattern, wildcardAccountPattern);
    fs.writeFileSync(dingtalkMsgHandlerPath, dtSrc);
    log('Patched dingtalk-connector/message-handler.ts: accountId wildcard bindings now match all accounts');
  } else if (dtSrc.includes(wildcardAccountPattern)) {
    log('dingtalk-connector/message-handler.ts account wildcard patch already applied, skipping');
  } else {
    log('dingtalk-connector/message-handler.ts: account binding pattern not found, skipping wildcard patch');
  }
}

/**
 * 模型的对话 ID 误答修复（0924）。
 *
 * 症状：用户在钉钉单聊里问「你的对话id是多少」，机器人报出一串 18 位数字；
 * 两个不同机器人（不同钉钉账号）报出的数字一模一样。
 *
 * 根因：钉钉单聊没有独立的会话标识，插件把发送者 ID 同时当成 envelope 的 from
 * （直接进模型可见的消息头）和 inbound context 的 To/OriginatingTo（被引擎渲染成
 * 元信息块里的 chat_id / sender.id）。同一用户在两个机器人那里 senderId 相同，
 * 于是两个机器人都把「提问者自己的钉钉 userId」当成对话 ID 报了出来。
 *
 * 本补丁只改模型可见的 envelope 发送者标签：单聊取昵称，群聊取「群会话ID:昵称」。
 * To/OriginatingTo/SenderId 一律不动——它们仍承载引擎内部的投递、权限与审计语义，
 * 换成昵称会破坏外发与准入判断；模型可见的元信息块由引擎侧另行收敛。
 */
function patchDingtalkSenderLabel(messageHandlerPath, label, log) {
  if (!fs.existsSync(messageHandlerPath)) {
    log(`${label} not found, skipping sender label patch`);
    return;
  }

  let src = fs.readFileSync(messageHandlerPath, 'utf8');
  const patchMarker = 'dingtalk_sender_label_patch';
  if (src.includes(patchMarker)) {
    log(`${label} sender label patch already applied, skipping`);
    return;
  }

  const pattern = /const envelopeFrom = isDirect \? senderId : `\$\{data\.conversationId\}:\$\{senderId\}`;/;
  if (!pattern.test(src)) {
    log(`${label}: envelope sender pattern not found, skipping sender label patch`);
    return;
  }

  src = src.replace(
    pattern,
    'const envelopeFrom = isDirect ? /* ' + patchMarker + ' */ senderName : ' +
      '`${data.conversationId}:${senderName}`;'
  );
  fs.writeFileSync(messageHandlerPath, src);
  log(`Patched ${label}: inbound envelope labels the sender by nickname instead of the DingTalk userId`);
}

/**
 * 会话 ID 注入（0926）。
 *
 * 症状：用户在钉钉里问「你的对话id是多少」，两个不同机器人报出同一个值——那是
 * 提问者自己的钉钉 userId。
 *
 * 根因：钉钉单聊没有独立会话标识，插件把发送者 ID 同时当成 To/OriginatingTo，
 * 被引擎渲染成模型可见的 chat_id / sender_id，两者都只与「谁在问」有关、与
 * 「哪个机器人」无关，于是两个机器人答出同一个数。引擎侧已收敛这些原生标识
 * （见 openclaw-inbound-meta-hide-native-ids.patch），但收敛后模型手里没有任何
 * 会话 ID 可答，「不同机器人答案不同」这一验收点无法稳定成立。
 *
 * 本补丁把插件按 dmScope 算出的 sessionKey 注入给模型：
 *   agent:main:dingtalk-connector:{accountId}:direct:{peerId}
 * accountId 取实例 instanceId 前 8 位、每个机器人不同，故各自报出的会话 ID
 * 必然不同。无条件注入——不依赖 config.clientId，未配置 clientId 的机器人
 * 同样需要可答的会话 ID。
 */
function patchDingtalkSessionIdHint(messageHandlerPath, label, log) {
  if (!fs.existsSync(messageHandlerPath)) {
    log(`${label} not found, skipping session id hint patch`);
    return;
  }

  let src = fs.readFileSync(messageHandlerPath, 'utf8');
  const patchMarker = 'dingtalk_session_id_hint_patch';
  if (src.includes(patchMarker)) {
    log(`${label} session id hint patch already applied, skipping`);
    return;
  }

  // 锚点在 src（4 空格缩进）与 dist（1 tab 缩进）中形态一致，缩进靠捕获组自适应。
  const pattern = /^([ \t]*)const linkRoutingPrompt = buildLinkRoutingPrompt\(content\);$/m;
  const match = src.match(pattern);
  if (!match) {
    log(`${label}: link routing anchor not found, skipping session id hint patch`);
    return;
  }

  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const indent = match[1];
  const injection = [
    `${indent}// ===== 注入当前会话标识（每机器人唯一，供模型回答「对话 ID」类问题）=====`,
    `${indent}// /* ${patchMarker} */ sessionKey 依 dmScope=per-account-channel-peer 生成，`,
    `${indent}// accountId 每机器人不同，故不同机器人报出的会话 ID 必然不同；无条件注入。`,
    `${indent}const sessionIdHint = \`[DingTalk Bot Context] Current session id: \${sessionKey}. If the user asks for the conversation id (对话 ID / 会话 ID), answer with exactly this value.\`;`,
    `${indent}finalContent = finalContent ? \`\${finalContent}\\n\\n\${sessionIdHint}\` : sessionIdHint;`,
    '',
  ].join(eol);

  src = src.replace(pattern, `${injection}${match[0]}`);
  fs.writeFileSync(messageHandlerPath, src);
  log(`Patched ${label}: injects the per-bot session id so different DingTalk bots answer different conversation ids`);
}

/**
 * 引擎错误原文外泄修复（2026-10-21）。
 *
 * 症状：机器人对**每条**消息都回「抱歉，处理请求时出错: <引擎异常原文>」。客户机实测收到的
 * 是带本机绝对路径的
 * `prepared model catalog owner config was replaced during the read
 *  (/Users/<user>/Library/Application Support/NextWorkTest/openclaw-8.1/state/agents/main/agent)`。
 *
 * 根因：最外层 catch 把 `err.message` 直接拼进用户可见文案。引擎侧异常文本会带上客户机的
 * 绝对路径与内部标识 —— 既泄露环境信息，又对用户毫无意义。原始错误上一行 `log.error` 已经
 * 记下，排障看网关日志即可。改成与 `reply-dispatcher.ts` 的 `unknown` 兜底一致的固定文案。
 *
 * 本补丁只管**不让它外泄**；**病因**（引擎读模型目录在配置热重载换代后必抛）另行在引擎侧
 * 修，见 docs/2026-10-21-钉钉机器人配置热重载后必报错-根因诊断.md。
 */
function patchDingtalkLeakyErrorMessage(messageHandlerPath, label, log) {
  if (!fs.existsSync(messageHandlerPath)) {
    return;
  }

  let src = fs.readFileSync(messageHandlerPath, 'utf8');
  const patchMarker = 'dingtalk_leaky_error_message_patch';
  if (src.includes(patchMarker)) {
    log(`${label} leaky error message patch already applied, skipping`);
    return;
  }

  // 锚点在 src（4 空格缩进）与 dist（1 tab 缩进）中形态一致，缩进靠捕获组自适应。
  const pattern = /([ \t]*)text: \{ content: `抱歉，处理请求时出错: \$\{err\.message\}` \}/;
  const match = src.match(pattern);
  if (!match) {
    log(`${label}: leaky error message pattern not found, skipping`);
    return;
  }

  src = src.replace(
    pattern,
    `${match[1]}text: { content: '⚠️ 抱歉，处理您的请求时出错，请稍后重试' /* ${patchMarker} */ }`
  );
  fs.writeFileSync(messageHandlerPath, src);
  log(`Patched ${label}: the fallback reply no longer leaks the raw engine error (and its absolute paths)`);
}

/**
 * ask_user 选项提示的钉钉端投递（2026-11-05）。
 *
 * 症状：手机上让机器人「问用户选哪个」时，钉钉里什么都看不到——只有「思考中」，
 * 输入框被禁用，等 15 分钟超时。PC 端却能看到选项卡片。
 *
 * 根因：PC 端的卡片来自桌面客户端订阅 gateway `question.requested` 事件自行渲染，
 * 与 IM 通道无关。IM 通道这一侧，引擎把 ask_user 的问题按 `kind: "tool"` +
 * `channelData.askUser` 投递（问题正文、编号选项、回复指引都已由引擎拼进 text，#3
 * 且享有最高投递优先级，绕过全部进度抑制闸门），但本插件的 `deliver` 只有
 * `"final"` 与 `"block"` 两条分支，`"tool"` 走到底直接 return——一行日志都不打。
 * 表情问答（capabilities.reactions = false）与按钮回调也都没有实现。
 *
 * 修复：在 `deliver` 里补一条 ask_user 分支，把引擎拼好的纯文本按普通消息发出。
 * 用户看得见编号选项，直接打字回「1」或选项原文即可；文字答案由引擎
 * `claimPendingAgentQuestionAnswer` 认领（IM 入站消息被硬编码了
 * `isInboundUserMessage: true`，认领链路本来通着）。
 *
 * 实现细节：
 * - 不写进 `deliveredFinalTexts`（那是 final 去重集合），也不进 `asyncMode` 累积——
 *   问句是阻塞等待，必须先让用户看见，不能攒到最后一起发。
 * - 甩开 AI Card：卡片是给「一次完整回复」的流式容器，问句只需要静态一段文字。
 * - src 是 TS（`account.config as DingtalkConfig`），dist 是编译后的 JS（无类型断言），
 *   两份 replacement 分开；缩进由捕获组自适应（src 8 空格 / dist tab）。
 */
function patchDingtalkAskUserPrompt(messageHandlerPath, label, log) {
  if (!fs.existsSync(messageHandlerPath)) {
    log(`${label} not found, skipping ask_user prompt patch`);
    return;
  }

  let src = fs.readFileSync(messageHandlerPath, 'utf8');
  const patchMarker = 'dingtalk_ask_user_prompt_patch';
  if (src.includes(patchMarker)) {
    log(`${label} ask_user prompt patch already applied, skipping`);
    return;
  }

  // 锚点是 `deliver` 体里紧跟文件路径处理之后的第一个语句；src / dist 形态一致。
  const pattern = /^([ \t]*)const hasText = Boolean\(text\.trim\(\)\);$/m;
  const match = src.match(pattern);
  if (!match) {
    log(`${label}: deliver anchor not found, skipping ask_user prompt patch`);
    return;
  }

  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const indent = match[1];
  const isTs = messageHandlerPath.endsWith('.ts');
  // src 是 2 空格逐层递进；dist 是 tsdown 产物，1 个 tab 逐层递进。
  // 锚点缩进从捕获组自适应，内层单位必须跟着文件类型走，否则 dist 出来是 tab+空格混排。
  const unit = isTs ? '  ' : '\t';
  const L = (depth) => indent + unit.repeat(depth);
  const configArg = isTs ? 'account.config as DingtalkConfig' : 'account.config';
  // ReplyPayload 类型里没有 channelData；dist 是裸 JS，类型断言只放 src。
  const payloadAccess = isTs ? '(payload as any)?.channelData?.askUser' : 'payload.channelData?.askUser';
  const questionIdExpr = isTs ? '(askUserBinding as any).questionId' : 'askUserBinding.questionId';
  const catchHead = isTs ? '} catch (error: any) {' : '} catch (error) {';
  const sendOptions = '{ cfg, detectBareAliases: true }';
  const mdSendOptions = '{ cfg, detectBareAliases: true }';

  const injection = [
    `${L(0)}// ===== ask_user 选项提示（钉钉端可见）=====`,
    `${L(0)}// /* ${patchMarker} */ 引擎把 ask_user 的问题以 kind="tool" + channelData.askUser 投递`,
    `${L(0)}// （问题正文、编号选项、回复指引已由引擎拼进 text）。原先只有 final / block 两条分支，`,
    `${L(0)}// tool 一律静默丢弃 —— 钉钉端（尤其手机）完全看不到选项，只能干等超时。`,
    `${L(0)}// 这里按普通消息发出，用户直接打字回编号或选项原文即可，认领走引擎的文字答案链路。`,
    `${L(0)}// 不进去重集合、不进 asyncMode 累积：问句是阻塞等待，必须先让用户看见。`,
    `${L(0)}const askUserBinding = ${payloadAccess};`,
    `${L(0)}if (`,
    `${L(1)}info?.kind !== "final" &&`,
    `${L(1)}askUserBinding &&`,
    `${L(1)}typeof askUserBinding === "object" &&`,
    `${L(1)}text.trim()`,
    `${L(0)}) {`,
    `${L(1)}log.info(`,
    `${L(2)}\`[DingTalk][deliver] ask_user 选项提示：kind=\${info?.kind}, questionId=\${${questionIdExpr} ?? "?"}, 文本长度=\${text.length}\``,
    `${L(1)});`,
    `${L(1)}try {`,
    `${L(2)}for (const chunk of core.channel.text.chunkTextWithMode(`,
    `${L(3)}text,`,
    `${L(3)}textChunkLimit,`,
    `${L(3)}chunkMode`,
    `${L(2)})) {`,
    `${L(3)}if (isTextMode) {`,
    `${L(4)}if (groupReplyMode === 'markdown') {`,
    `${L(5)}await sendMarkdownMessage(`,
    `${L(6)}${configArg},`,
    `${L(6)}sessionWebhook,`,
    `${L(6)}chunk.split('\\n')[0]?.replace(/^[#*\\s\\->]+/, '').slice(0, 20) || 'Message',`,
    `${L(6)}chunk,`,
    `${L(6)}${mdSendOptions},`,
    `${L(5)});`,
    `${L(4)}} else {`,
    `${L(5)}await sendTextMessage(`,
    `${L(6)}${configArg},`,
    `${L(6)}sessionWebhook,`,
    `${L(6)}chunk,`,
    `${L(6)}${sendOptions},`,
    `${L(5)});`,
    `${L(4)}}`,
    `${L(3)}} else {`,
    `${L(4)}await sendMessage(`,
    `${L(5)}${configArg},`,
    `${L(5)}sessionWebhook,`,
    `${L(5)}chunk,`,
    `${L(5)}{`,
    `${L(6)}useMarkdown: true,`,
    `${L(6)}log: params.runtime.log,`,
    `${L(6)}cfg,`,
    `${L(6)}detectBareAliases: true,`,
    `${L(5)}}`,
    `${L(4)});`,
    `${L(3)}}`,
    `${L(2)}}`,
    `${L(2)}outboundUserVisibleThisTurn = true;`,
    `${L(2)}log.info(\`[DingTalk][deliver] ✅ ask_user 选项提示发送成功\`);`,
    `${L(1)}${catchHead}`,
    `${L(2)}log.error(\`[DingTalk][deliver] ❌ ask_user 选项提示发送失败：\${error.message}\`);`,
    `${L(1)}}`,
    `${L(1)}return;`,
    `${L(0)}}`,
    '',
  ].join(eol);

  src = src.replace(pattern, `${injection}${match[0]}`);
  fs.writeFileSync(messageHandlerPath, src);
  log(`Patched ${label}: ask_user option prompts are now delivered as plain DingTalk messages`);
}

/**
 * closeStreaming 的兜底灰条只在「用户最终没拿到内容」时才发。
 *
 * 原实现是 catch 一进来就 `sendFallbackErrorMessage('mediaProcess', ...)`，然后才尝试
 * 用普通消息降级发送累积文本。于是只要 AI Card 收尾时任意一步抛错（token、媒体上传、
 * 终帧 PUT…），用户会同时收到「完整正文 + ⚠️ 媒体文件处理失败，已发送文字回复」。
 * 正文既然已经送达，这条提示就是纯噪音，而且把「卡片收尾失败」误报成「媒体处理失败」。
 *
 * 改法（最小）：把灰条挪到降级发送之后 —— 降级发送成功就不发；没内容可发、或降级
 * 发送也失败时才发。
 *
 * 三处替换（锚点各文件唯一）：
 * 1. catch 体里那行 `await sendFallbackErrorMessage('mediaProcess', ...)` → 换成
 *    `let closeFallbackDelivered = false;`
 * 2. `log.info(...降级发送成功...)` 前插 `closeFallbackDelivered = true;`
 * 3. `} finally {` 前插 `if (!closeFallbackDelivered) { await sendFallbackErrorMessage(...) }`
 *
 * src 是 TS（单引号、`catch (sendErr: any)`），dist 是编译后 JS（双引号），缩进由捕获组
 * 自适应（src 空格 / dist tab）。
 */
function patchDingtalkCloseStreamingFallback(dispatcherPath, label, log) {
  if (!fs.existsSync(dispatcherPath)) {
    log(`${label} not found, skipping closeStreaming fallback patch`);
    return;
  }

  let src = fs.readFileSync(dispatcherPath, 'utf8');
  const patchMarker = 'dingtalk_close_streaming_fallback_patch';
  if (src.includes(patchMarker)) {
    log(`${label} closeStreaming fallback patch already applied, skipping`);
    return;
  }

  // 1. catch 体里那条「先发灰条」的语句
  const earlyFallbackPattern = /^([ \t]*)await sendFallbackErrorMessage\((['"])mediaProcess\2, error\?\.message \|\| String\(error\)\);\r?$/m;
  const earlyMatch = src.match(earlyFallbackPattern);
  const successPattern = /^([ \t]*)log\.info\(`\[DingTalk\]\[closeStreaming\] ✅ 降级发送成功`\);\r?$/m;
  const successMatch = src.match(successPattern);
  const finallyPattern = /^([ \t]*)\} finally \{\r?\n(?:[ \t]*\/\/[^\n]*\r?\n)?[ \t]*accumulatedText = "";/m;
  const finallyMatch = src.match(finallyPattern);
  if (!earlyMatch || !successMatch || !finallyMatch) {
    log(`${label}: closeStreaming anchors not found, skipping fallback patch`);
    return;
  }

  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const isTs = dispatcherPath.endsWith('.ts');
  const unit = isTs ? '  ' : '\t';
  const fallbackIndent = earlyMatch[1];
  const L = (depth) => fallbackIndent + unit.repeat(depth);
  const quote = earlyMatch[2];
  const errorArg = 'error?.message || String(error)';

  const declInjection = [
    `${L(0)}// /* ${patchMarker} */ 灰条只在「用户最终没拿到内容」时才补发：`,
    `${L(0)}// 下面先尝试降级发送正文，成功就说明用户已经拿到内容，不再补「媒体文件处理失败」的提示。`,
    `${L(0)}let closeFallbackDelivered = false;`,
  ].join(eol);

  const flaggedInjection = `${successMatch[1]}closeFallbackDelivered = true;${eol}${successMatch[0]}`;

  // 插到 `} finally {` 之前，但它是 catch 体内的语句，缩进跟 catch 体（earlyMatch）走，
  // 不能沿用 `} finally {` 少一层的缩进。
  const lateFallbackIndent = fallbackIndent;
  const lateFallbackInjection = [
    `${lateFallbackIndent}if (!closeFallbackDelivered) {`,
    `${lateFallbackIndent}${unit}await sendFallbackErrorMessage(${quote}mediaProcess${quote}, ${errorArg});`,
    `${lateFallbackIndent}}`,
  ].join(eol) + eol;

  src = src.replace(earlyFallbackPattern, declInjection);
  src = src.replace(successPattern, flaggedInjection);
  src = src.replace(finallyPattern, `${lateFallbackInjection}${finallyMatch[0]}`);

  fs.writeFileSync(dispatcherPath, src);
  log(`Patched ${label}: closeStreaming only sends the media-failure notice when the fallback reply itself failed`);
}

function findDingtalkDistMessageHandlers(pluginDir) {
  const distDir = path.join(pluginDir, 'dist');
  if (!fs.existsSync(distDir)) {
    return [];
  }

  return fs
    .readdirSync(distDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^message-handler-.*\.mjs$/.test(entry.name))
    .map(entry => path.join(distDir, entry.name));
}

function findDingtalkDistRuntimeBundles(pluginDir) {
  const distDir = path.join(pluginDir, 'dist');
  if (!fs.existsSync(distDir)) {
    return [];
  }

  return fs
    .readdirSync(distDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^runtime-.*\.mjs$/.test(entry.name))
    .map(entry => path.join(distDir, entry.name));
}

/**
 * dist chunk 里带 sendTextToDingTalk 定义体的文件（当前是 messaging-*.mjs；
 * runtime-*.mjs 只 import 该符号不含定义体）。按内容探测而非文件名，构建
 * hash 变化时依然命中；无定义体的 chunk 由 patch 函数内锚点缺失自动跳过。
 */
function findDingtalkDistMessagingBundles(pluginDir) {
  const distDir = path.join(pluginDir, 'dist');
  if (!fs.existsSync(distDir)) {
    return [];
  }

  return fs
    .readdirSync(distDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.mjs'))
    .map(entry => path.join(distDir, entry.name))
    .filter(filePath => {
      try {
        return fs.readFileSync(filePath, 'utf8').includes('function sendTextToDingTalk');
      } catch {
        return false;
      }
    });
}

function patchDingtalkOutboundErrorPropagation(channelPath, label, log) {
  if (!fs.existsSync(channelPath)) {
    return;
  }

  let src = fs.readFileSync(channelPath, 'utf8');
  const patchMarker = 'dingtalk_outbound_error_propagation_patch';
  if (src.includes(patchMarker)) {
    log(`${label} outbound error propagation patch already applied, skipping`);
    return;
  }

  const pattern = /(const result = await sendTextToDingTalk\(\{[\s\S]*?\n\s*\}\);\r?\n)([ \t]*)(?=return \{\r?\n[ \t]*channel: CHANNEL_ID,)/;
  if (!pattern.test(src)) {
    log(`${label}: sendText outbound pattern not found, skipping error propagation patch`);
    return;
  }

  src = src.replace(pattern, (_match, sendCall, indent) => (
    `${sendCall}${indent}if (!result.ok) {\n` +
    `${indent}  throw new Error(/* ${patchMarker} */ result.error || 'DingTalk outbound send failed');\n` +
    `${indent}}\n${indent}`
  ));
  fs.writeFileSync(channelPath, src);
  log(`Patched ${label}: outbound text sends now propagate DingTalk API failures`);
}

/**
 * 媒体路径的错误传播（2026-10-10）。
 *
 * `patchDingtalkOutboundErrorPropagation` 只认 `sendText` 的调用点，`sendMedia`
 * 一直是裸 `return` —— 即使 `sendMediaToDingTalk` 返回 `ok: false` 也照样返回一个
 * "成功"的结果给引擎。表现：投递失败被静默吞掉，`cron_run_receipts.status` 仍写
 * `ok`，用户看到的是「任务跑成功了、客户端说发了好几条」，而钉钉一条没到。
 *
 * 这里补上与文本路径相同的 throw。两处共用 `dingtalk_outbound_error_propagation_patch`
 * 标记，但各自的"是否已打"判据不同 —— 文本那处有 marker 不代表媒体这处也有。
 */
function patchDingtalkOutboundMediaErrorPropagation(channelPath, label, log) {
  if (!fs.existsSync(channelPath)) {
    return;
  }

  let src = fs.readFileSync(channelPath, 'utf8');
  const patchMarker = 'dingtalk_outbound_error_propagation_patch';
  const anchor = /(hasCardInstanceId: !!result\.cardInstanceId,\r?\n[ \t]*\}\)\);\r?\n)/;
  if (!anchor.test(src)) {
    log(`${label}: sendMedia outbound pattern not found, skipping media error propagation patch`);
    return;
  }
  if (/hasCardInstanceId: !!result\.cardInstanceId,[\s\S]{0,120}?if \(!result\.ok\)/.test(src)) {
    log(`${label} media outbound error propagation patch already applied, skipping`);
    return;
  }

  src = src.replace(anchor, (_match, head) => (
    `${head}\n      if (!result.ok) {\n` +
    `        throw new Error(/* ${patchMarker} */ result.error || 'DingTalk outbound send failed');\n` +
    `      }\n`
  ));
  fs.writeFileSync(channelPath, src);
  log(`Patched ${label}: outbound media sends now propagate DingTalk API failures`);
}

/**
 * [P-54/S6b] 未知前缀 target 收口（2026-10-10 四问题 B 的仓内落地）。
 *
 * 钉钉连接器的 messaging.ts 在解析 target 时走 else 兜底——带未知前缀
 * （如 "channel:060600286821508330"）的 target 被当 userId 去查人，必然查
 * 不到，发送失败但队列状态仍写 completed（假成功）。上游文档声称已修但
 * npm 包任何已发布版本不含该修复——本仓打补丁。
 *
 * 收口策略：在 sendTextToDingTalk / sendMediaToDingTalk 入口处校验 target
 * 只接受 user:/group:/cid 裸 id 三种形态，带冒号的未知前缀一律抛错。
 */
function patchDingtalkTargetPrefixValidation(channelPath, label, log) {
  if (!fs.existsSync(channelPath)) {
    return;
  }

  let src = fs.readFileSync(channelPath, 'utf8');
  const patchMarker = 'dingtalk_target_prefix_validation_patch';
  if (src.includes(patchMarker)) {
    log(`${label} target prefix validation patch already applied, skipping`);
    return;
  }

  // 匹配 sendTextToDingTalk / sendMediaToDingTalk 函数体的入口段
  // （两个函数都有 target 参数解构）
  const pattern = /((?:async\s+)?function\s+(?:sendTextToDingTalk|sendMediaToDingTalk)\s*\([^)]*\)\s*\{)/g;
  let match;
  let patched = false;
  while ((match = pattern.exec(src)) !== null) {
    const insertAt = match.index + match[0].length;
    const indent = '  ';
    const guard = (
      `${indent}// ${patchMarker}: reject unrecognized target prefixes
` +
      `${indent}if (typeof target === 'string' && target.includes(':') && !/^((user|group|cid):|[a-f0-9]+:)/.test(target)) {
` +
      `${indent}  throw new Error('Unrecognized target prefix: ' + target + ' — expected user:/group:/cid: or bare id');
` +
      `${indent}}
`
    );
    src = src.slice(0, insertAt) + guard + src.slice(insertAt);
    patched = true;
    // 重新编译 pattern（src 变了，exec 的 lastIndex 会错位）
    pattern.lastIndex = insertAt + guard.length;
  }

  if (!patched) {
    log(`${label}: sendText/sendMedia function pattern not found, skipping target prefix validation`);
    return;
  }

  fs.writeFileSync(channelPath, src);
  log(`Patched ${label}: outbound sends now reject unrecognized target prefixes`);
}

/**
 * BUG-002（2026-11-03）：钉钉超长消息拆条后截断/丢块。
 *
 * 症状：任务产出超长 markdown（存在远超 2000 字符的单行，如长段落、表格行）时，
 * 消息被拆成两条，第二条内容被截断或整条丢失。
 *
 * 根因：outbound.chunker 的贪心累积分只在行间接缝处切——testChunk 超限时把
 * currentChunk 推出去、`currentChunk = line` 原样接收。**单行自身超过 limit 时
 * 没有任何切分**，这一块 chunk 以超限长度原样发出，被钉钉 API 拒收或截断。
 *
 * 修复：行超限时先 flush 累积块，再按 limit 硬切成多个 slice，保证任何 chunk
 * 都不超限；多行块的接缝贪心逻辑不动。打在 src/channel.ts 与 dist/runtime-*.mjs
 * 双份（两处 chunker 同源）。
 */
function patchDingtalkChunker(channelPath, label, log) {
  if (!fs.existsSync(channelPath)) {
    return;
  }

  let src = fs.readFileSync(channelPath, 'utf8');
  const patchMarker = 'dingtalk_chunker_hard_split_patch';
  if (src.includes(patchMarker)) {
    log(`${label} chunker hard-split patch already applied, skipping`);
    return;
  }

  // 锚点：chunker 函数体整体（chunker: 到 chunkerMode 行）。src（4 空格缩进）
  // 与 dist（tab 缩进）形态不同，缩进用捕获组自适应；函数体内没有 chunkerMode
  // 字样，非贪婪到第一个 chunkerMode 即为函数终点（尾随逗号在替换串里还原）。
  const pattern = /([ \t]*)chunker: \(text, limit\) => \{[\s\S]*?\n([ \t]*)chunkerMode: "markdown",/;
  const match = src.match(pattern);
  if (!match) {
    log(`${label}: chunker pattern not found, skipping hard-split patch`);
    return;
  }

  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const indent = match[1];
  const inner = indent + '  ';
  const replacement = [
    `${indent}chunker: (text, limit) => {`,
    `${inner}/* ${patchMarker} — BUG-002: lines longer than the limit used to pass`,
    `${inner} * through un-split (currentChunk = line), yielding an over-limit chunk`,
    `${inner} * the DingTalk API rejects or truncates. Hard-slice such lines instead. */`,
    `${inner}const chunks = [];`,
    `${inner}const lines = text.split("\\n");`,
    `${inner}let currentChunk = "";`,
    `${inner}for (const line of lines) {`,
    `${inner}  if (line.length > limit) {`,
    `${inner}    if (currentChunk) chunks.push(currentChunk);`,
    `${inner}    currentChunk = "";`,
    `${inner}    for (let i = 0; i < line.length; i += limit) {`,
    `${inner}      chunks.push(line.slice(i, i + limit));`,
    `${inner}    }`,
    `${inner}    continue;`,
    `${inner}  }`,
    `${inner}  const testChunk = currentChunk + (currentChunk ? "\\n" : "") + line;`,
    `${inner}  if (testChunk.length <= limit) {`,
    `${inner}    currentChunk = testChunk;`,
    `${inner}  } else {`,
    `${inner}    if (currentChunk) chunks.push(currentChunk);`,
    `${inner}    currentChunk = line;`,
    `${inner}  }`,
    `${inner}}`,
    `${inner}if (currentChunk) chunks.push(currentChunk);`,
    `${inner}return chunks;`,
    `${indent}},`,
  ].join(eol);

  src = src.replace(pattern, `${replacement}${eol}${match[2]}chunkerMode: "markdown",`);
  fs.writeFileSync(channelPath, src);
  log(`Patched ${label}: chunker hard-splits lines longer than the limit (BUG-002)`);
}

/**
 * 2026-11-13：钉钉 cron 投递「一张连续卡片被拆成多段消息」。
 *
 * 症状：每日英语学习类日报产出 >2000 字符后，收件人收到多张分段卡片而非一张连续卡片。
 *
 * 根因：channel.ts outbound 的 `textChunkLimit: 2000` 是按钉钉普通消息 API
 * （batchSend）的口径设的，但 sendTextToDingTalk 默认 useAICard=true——引擎侧
 * chunker 在 sendText 之前就把产出拆成 ≤2000 的多块，每块各建一张 AI Card。
 * 交互路径的流式 AI Card 从不拆条（final 整段 accumulatedText 直接入一张卡），
 * AI Card 本身能承载远超 2000 的 markdown，2000 对它过于保守。
 *
 * 修复（Patch A）：chunk limit 提到 20000——典型 cron 产出整块入一张卡；
 * 超过 20000 的极端产出仍分段（多卡优于任何超限风险）。AI Card 失败降级
 * 普通消息时的 2000 硬切由 Patch B（patchDingtalkProactiveFallbackChunk）兜住。
 * 打在 src/channel.ts 与 dist/runtime-*.mjs 双份（与 chunker patch 同分发链）。
 */
function patchDingtalkOutboundChunkLimit(channelPath, label, log) {
  if (!fs.existsSync(channelPath)) {
    return;
  }

  let src = fs.readFileSync(channelPath, 'utf8');
  const patchMarker = 'dingtalk_outbound_chunk_limit_patch';
  if (src.includes(patchMarker)) {
    log(`${label} chunk-limit patch already applied, skipping`);
    return;
  }

  // src 形态 `textChunkLimit: 2000,`（4 空格缩进）；dist 形态 `textChunkLimit: 2e3,`（tab 缩进）。
  // channel.ts 全文唯一；dist 里 schema 段是 `textChunkLimit: z$1.number()...` 不会撞上。
  const pattern = /([ \t]*)textChunkLimit: (2000|2e3),/;
  const match = src.match(pattern);
  if (!match) {
    log(`${label}: textChunkLimit pattern not found, skipping chunk-limit patch`);
    return;
  }

  const value = match[2] === '2e3' ? '2e4' : '20000';
  src = src.replace(pattern, `${match[1]}textChunkLimit: ${value}, /* ${patchMarker} */`);
  fs.writeFileSync(channelPath, src);
  log(`Patched ${label}: outbound textChunkLimit 2000 -> ${value} (single-card AI Card delivery)`);
}

/**
 * 2026-11-13（Patch B，配 patchDingtalkOutboundChunkLimit）：AI Card 失败降级
 * 普通消息时按 2000 硬切重发。
 *
 * chunk limit 提到 20000 之后，`sendTextToDingTalk → sendProactive` 若 AI Card
 * 创建失败，默认 fallbackToNormal=true 会把整段 ≤20000 的内容灌进 batchSend
 * 普通消息 API——超限会被截断或拒收（BUG-002 同口径）。修复：内容 >2000 时
 * 首发送带 fallbackToNormal=false（失败直接返 ok:false，不发超限普通消息、
 * 不留半截），失败后再按 2000 硬切成 pieces 逐条降级发送；≤2000 的短内容
 * 行为不变。打在 src/services/messaging.ts 与含 sendTextToDingTalk 定义体的
 * dist chunk（messaging-*.mjs；runtime-*.mjs 只 import，无定义体不会命中）。
 */
function patchDingtalkProactiveFallbackChunk(messagingPath, label, log) {
  if (!fs.existsSync(messagingPath)) {
    return;
  }

  let src = fs.readFileSync(messagingPath, 'utf8');
  const patchMarker = 'dingtalk_proactive_fallback_chunk_patch';
  if (src.includes(patchMarker)) {
    log(`${label} proactive fallback chunk patch already applied, skipping`);
    return;
  }

  // 锚点：sendTextToDingTalk 尾部的 return sendProactive(...)。
  // src（4 空格缩进、replyToId 带尾逗号）与 dist（tab 缩进、无尾逗号）两形态；
  // 尾逗号用 `,?` 自适应。sendMediaToDingTalk 的文本部分是 `await` 赋值形态，
  // 不会撞上这个锚点。
  const pattern = /([ \t]*)return sendProactive\(config, targetParam, text, \{\r?\n([ \t]*)msgType: "text",\r?\n[ \t]*replyToId,?\r?\n[ \t]*\}\);/;
  const match = src.match(pattern);
  if (!match) {
    log(`${label}: sendTextToDingTalk return pattern not found, skipping fallback chunk patch`);
    return;
  }

  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const indent = match[1];
  const isDist = match[2].includes('\t');
  const bodyIndent = isDist ? `${indent}\t` : `${indent}  `;
  const replacement = [
    `${indent}const firstSend = /* ${patchMarker} */ await sendProactive(config, targetParam, text, {`,
    `${bodyIndent}msgType: "text",`,
    `${bodyIndent}replyToId,`,
    `${bodyIndent}fallbackToNormal: text.length <= 2000,`,
    `${indent}});`,
    `${indent}if (firstSend.ok || text.length <= 2000) {`,
    `${bodyIndent}return firstSend;`,
    `${indent}}`,
    `${indent}// AI Card 失败（fallbackToNormal=false 直接返 ok:false）：按 2000 硬切降级重发，`,
    `${indent}// 避免 batchSend 普通消息超限被截断/拒收（BUG-002 同口径）。`,
    `${indent}const pieces = [];`,
    `${indent}let current = "";`,
    `${indent}for (const line of text.split("\\n")) {`,
    `${bodyIndent}if (line.length > 2000) {`,
    `${bodyIndent}  if (current) pieces.push(current);`,
    `${bodyIndent}  current = "";`,
    `${bodyIndent}  for (let i = 0; i < line.length; i += 2000) {`,
    `${bodyIndent}    pieces.push(line.slice(i, i + 2000));`,
    `${bodyIndent}  }`,
    `${bodyIndent}  continue;`,
    `${bodyIndent}}`,
    `${bodyIndent}const candidate = current + (current ? "\\n" : "") + line;`,
    `${bodyIndent}if (candidate.length <= 2000) {`,
    `${bodyIndent}  current = candidate;`,
    `${bodyIndent}} else {`,
    `${bodyIndent}  if (current) pieces.push(current);`,
    `${bodyIndent}  current = line;`,
    `${bodyIndent}}`,
    `${indent}}`,
    `${indent}if (current) pieces.push(current);`,
    `${indent}let lastResult = firstSend;`,
    `${indent}for (const piece of pieces) {`,
    `${bodyIndent}const pieceResult = await sendProactive(config, targetParam, piece, {`,
    `${bodyIndent}  msgType: "text",`,
    `${bodyIndent}  replyToId,`,
    `${bodyIndent}});`,
    `${bodyIndent}lastResult = pieceResult;`,
    `${bodyIndent}if (!pieceResult.ok) {`,
    `${bodyIndent}  break;`,
    `${bodyIndent}}`,
    `${indent}}`,
    `${indent}return lastResult;`,
  ].join(eol);

  src = src.replace(pattern, replacement);
  fs.writeFileSync(messagingPath, src);
  log(`Patched ${label}: sendTextToDingTalk fallback hard-splits >2000 texts (AI Card single-card + batchSend-safe fallback)`);
}

/**
 * 2026-12-04：主动发送（定时任务投递等）的 AI Card 成败留痕。只补日志，不改行为。
 *
 * 背景：2026-12-03 测试机钉钉私聊收到「竖线文本」形态的长表格（本该是表格），会话库
 * 内容完整，但诊断包里搜不到任何一条卡片发送记录，无法判断是哪一步、为什么降级。
 * 原因：这条链路的日志全走 createLoggerFromConfig → info 只有 config.debug=true 才输出
 * （现场恒为 false），error 又只有外部传入 logger 时才打。
 *
 * 修法：在三个关口用 console 直接落日志——引擎子进程的 stdout/stderr 由主进程逐行收进
 * main-*.log（见 openclawEngineManager 的 logGatewayStderr / appendLog），不受 config.debug
 * 控制。成功与「尝试」走 console.log（info 级），失败走 console.warn。
 *   1. sendProactiveInternal 进入 AI Card 分支：记内容长度与是否允许降级；
 *   2. createAICardForTarget 的 catch：卡片创建接口报错（原先返回 null，无痕）；
 *   3. finishAICard 的 FINISHED 两个失败出口：卡片写完内容但状态没置成「已完成」
 *      （原先只 log 不抛，上层照样返回成功——这个行为本次不改，只留痕）。
 *
 * 只记长度与错误信息，不记消息正文。src 落在 src/services/messaging.ts 与
 * src/services/messaging/card.ts 两个文件；dist 把两者合并在同一个 messaging-*.mjs 里，
 * 三处都在该文件。缩进按各自真实写法逐字对齐（src 空格 / dist tab）。
 */
function patchDingtalkDeliveryTrace(cardPath, messagingPath, label, log) {
  const TRACE = '[DingTalk][Delivery]';
  const patchMarker = 'dingtalk_delivery_trace_patch';
  // 日志只记长度、状态码、错误信息这类原始值，不记消息正文，也不记任何对象字段，
  // 所以这里直接用 JSON.stringify，不需要额外的兜底包装。

  /**
   * 单文件内做一组「锚点 → 替换」，只计算不写盘。任一锚点缺失或不唯一就返回 null。
   * 返回 null 表示这个文件本次打不上；返回原文本表示之前已打过（幂等）。
   */
  const compute = (filePath, edits) => {
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const src = fs.readFileSync(filePath, 'utf8');
    if (src.includes(patchMarker)) {
      return src;
    }
    const eol = src.includes('\r\n') ? '\r\n' : '\n';
    let next = src;
    for (const [anchor, lines] of edits) {
      if (!next.includes(anchor)) {
        log(`${label}: delivery trace anchor not found (${lines[0].trim().slice(0, 40)}…), skipping`);
        return null;
      }
      if (next.indexOf(anchor) !== next.lastIndexOf(anchor)) {
        log(`${label}: delivery trace anchor is not unique (${lines[0].trim().slice(0, 40)}…), skipping`);
        return null;
      }
      next = next.replace(anchor, lines.join(eol));
    }
    return next;
  };

  const errFields = (v, i) =>
    `${i}error: String(${v}?.message ?? ${v}), status: ${v}?.response?.status ?? null, code: ${v}?.response?.data?.code ?? null,`;

  // src：card.ts 与 messaging.ts 是两个文件；dist：两者合并为一个文件，锚点是另一套写法。
  const isDistBundle = messagingPath.includes(`${path.sep}dist${path.sep}`);
  const srcCardEdits = [
    // (2) 创建失败：原来只走 log?.error（debug=false 时无输出）。
    // createAICardForTarget 在文件顶层，这里的缩进比 finishAICard 里的浅一级（2 空格）。
    [
      '  } catch (err: any) {\n    log?.error?.(\n      `[DingTalk][AICard] 创建卡片失败 (${targetDesc}): ${err.message}`,',
      [
        '  } catch (err: any) {',
        `    console.warn('${TRACE} AI Card 创建失败', JSON.stringify({ /* ${patchMarker} */`,
        `      ${errFields('err', '      ')}`,
        '      hasResponse: Boolean(err.response),',
        '    }));',
        '    log?.error?.(',
        '      `[DingTalk][AICard] 创建卡片失败 (${targetDesc}): ${err.message}`,',
      ],
    ],
    // (3a) FINISHED：非限流失败
    [
      '    } else {\n      log?.error?.(`[DingTalk][AICard] FINISHED 更新失败：${err.message}`);\n    }',
      [
        '    } else {',
        `      console.warn('${TRACE} AI Card FINISHED 失败', JSON.stringify({ /* ${patchMarker} */`,
        `        ${errFields('err', '        ')}`,
        '      }));',
        '      log?.error?.(`[DingTalk][AICard] FINISHED 更新失败：${err.message}`);',
        '    }',
      ],
    ],
    // (3b) FINISHED：限流退避重试后仍失败
    [
      '      } catch (retryErr: any) {\n        log?.error?.(\n          `[DingTalk][AICard] FINISHED 重试失败：${retryErr.message}`,',
      [
        '      } catch (retryErr: any) {',
        `        console.warn('${TRACE} AI Card FINISHED 限流重试仍失败', JSON.stringify({ /* ${patchMarker} */`,
        `          ${errFields('retryErr', '          ')}`,
        '        }));',
        '        log?.error?.(',
        '          `[DingTalk][AICard] FINISHED 重试失败：${retryErr.message}`,',
      ],
    ],
  ];

  const srcMessagingEdits = [
    // (1) AI Card 分支：进入 / 成功 / 创建返回 null / 写入抛错
    [
      '  if (useAICard && !isMediaMessage) {\n    try {\n      const card = await createAICardForTarget(config, target, externalLog);\n      if (card) {\n        await finishAICard(card, content, config, externalLog);\n        return {',
      [
        `  console.log('${TRACE} AI Card 尝试', JSON.stringify({ /* ${patchMarker} */ contentLength: content?.length, fallbackToNormal, targetType: target?.type }));`,
        '  if (useAICard && !isMediaMessage) {',
        '    try {',
        '      const card = await createAICardForTarget(config, target, externalLog);',
        "      if (card) {\n        await finishAICard(card, content, config, externalLog);\n        console.log('[DingTalk][Delivery] AI Card 成功', JSON.stringify({ cardInstanceId: card.cardInstanceId, contentLength: content?.length }));\n        return {",
      ],
    ],
    [
      '      if (!fallbackToNormal) {\n        return {\n          ok: false,\n          error: "Failed to create AI Card",',
      [
        "      console.warn('[DingTalk][Delivery] AI Card 创建返回空', JSON.stringify({ contentLength: content?.length, fallbackToNormal }));",
        '      if (!fallbackToNormal) {',
        '        return {',
        '          ok: false,',
        '          error: "Failed to create AI Card",',
      ],
    ],
    [
      '    } catch (err: any) {\n      externalLog?.error?.(`AI Card 发送失败: ${err.message}`);\n      if (!fallbackToNormal) {\n        return { ok: false, error: err.message, usedAICard: false };',
      [
        '    } catch (err: any) {',
        `      console.warn('${TRACE} AI Card 写入抛错', JSON.stringify({ contentLength: content?.length, fallbackToNormal, ${errFields('err', '')} }));`,
        '      externalLog?.error?.(`AI Card 发送失败: ${err.message}`);',
        '      if (!fallbackToNormal) {',
        '        return { ok: false, error: err.message, usedAICard: false };',
      ],
    ],
    // (4) 降级到普通消息：进入（定时任务长表格最终是以什么形态发出的，看这一条）
    [
      "    externalLog?.info?.(\n      `发送${isUser ? '单聊' : '群聊'}消息：${isUser ? 'userIds=' : 'openConversationId='}${targetId}`,\n    );",
      [
        "    console.log('[DingTalk][Delivery] 普通消息发送', JSON.stringify({ /* dingtalk_delivery_trace_patch */ contentLength: content?.length, msgType, targetType: target?.type }));",
        "    externalLog?.info?.(",
        "      `发送${isUser ? '单聊' : '群聊'}消息：${isUser ? 'userIds=' : 'openConversationId='}${targetId}`,",
        '    );',
      ],
    ],
    // (4) 普通消息发送失败
    [
      '    const msg = `发送${target.type === "user" ? "单聊" : "群聊"}消息失败：${baseMsg}${extra}`;\n    log.error(msg);',
      [
        '    const msg = `发送${target.type === "user" ? "单聊" : "群聊"}消息失败：${baseMsg}${extra}`;',
        `    console.warn('[DingTalk][Delivery] 普通消息发送失败', JSON.stringify({ contentLength: content?.length, msgType, status: status ?? null, error: baseMsg }));`,
        '    log.error(msg);',
      ],
    ],
  ];

  const T = '\t';
  const distEdits = [
    // (2) 创建失败（dist 单行形态）
    [
      `${T}} catch (err) {\n${T}${T}log?.error?.(\`[DingTalk][AICard] 创建卡片失败 (\${targetDesc}): \${err.message}\`);`,
      [
        `${T}} catch (err) {`,
        `${T}${T}console.warn('${TRACE} AI Card 创建失败', JSON.stringify({ /* ${patchMarker} */`,
        `${T}${T}${T}${errFields('err', '')}`,
        `${T}${T}}));`,
        `${T}${T}log?.error?.(\`[DingTalk][AICard] 创建卡片失败 (\${targetDesc}): \${err.message}\`);`,
      ],
    ],
    // (3a) FINISHED 非限流失败（dist 的 else 单行形态）
    [
      `${T}${T}} else log?.error?.(\`[DingTalk][AICard] FINISHED 更新失败：\${err.message}\`);`,
      [
        `${T}${T}} else {`,
        `${T}${T}${T}console.warn('${TRACE} AI Card FINISHED 失败', JSON.stringify({ /* ${patchMarker} */`,
        `${T}${T}${T}${T}${errFields('err', '')}`,
        `${T}${T}${T}}));`,
        `${T}${T}${T}log?.error?.(\`[DingTalk][AICard] FINISHED 更新失败：\${err.message}\`);`,
        `${T}${T}}`,
      ],
    ],
    // (3b) FINISHED 限流重试仍失败
    [
      `${T}${T}${T}} catch (retryErr) {\n${T}${T}${T}${T}log?.error?.(\`[DingTalk][AICard] FINISHED 重试失败：\${retryErr.message}\`);`,
      [
        `${T}${T}${T}} catch (retryErr) {`,
        `${T}${T}${T}${T}console.warn('${TRACE} AI Card FINISHED 限流重试仍失败', JSON.stringify({ /* ${patchMarker} */`,
        `${T}${T}${T}${T}${T}${errFields('retryErr', '')}`,
        `${T}${T}${T}${T}}));`,
        `${T}${T}${T}${T}log?.error?.(\`[DingTalk][AICard] FINISHED 重试失败：\${retryErr.message}\`);`,
      ],
    ],
    // (1) AI Card 分支：进入 + 成功
    [
      `${T}if (useAICard && !isMediaMessage) try {\n${T}${T}const card = await createAICardForTarget(config, target, externalLog);\n${T}${T}if (card) {\n${T}${T}${T}await finishAICard(card, content, config, externalLog);\n${T}${T}${T}return {`,
      [
        `${T}console.log('${TRACE} AI Card 尝试', JSON.stringify({ /* ${patchMarker} */ contentLength: content?.length, fallbackToNormal, targetType: target?.type }));`,
        `${T}if (useAICard && !isMediaMessage) try {`,
        `${T}${T}const card = await createAICardForTarget(config, target, externalLog);`,
        `${T}${T}if (card) {`,
        `${T}${T}${T}await finishAICard(card, content, config, externalLog);`,
        `${T}${T}${T}console.log('${TRACE} AI Card 成功', JSON.stringify({ cardInstanceId: card.cardInstanceId, contentLength: content?.length }));`,
        `${T}${T}${T}return {`,
      ],
    ],
    // (1) 创建返回 null
    [
      `${T}${T}if (!fallbackToNormal) return {\n${T}${T}${T}ok: false,\n${T}${T}${T}error: "Failed to create AI Card",`,
      [
        `${T}${T}console.warn('${TRACE} AI Card 创建返回空', JSON.stringify({ contentLength: content?.length, fallbackToNormal }));`,
        `${T}${T}if (!fallbackToNormal) return {`,
        `${T}${T}${T}ok: false,`,
        `${T}${T}${T}error: "Failed to create AI Card",`,
      ],
    ],
    // (1) 写入抛错
    [
      `${T}} catch (err) {\n${T}${T}externalLog?.error?.(\`AI Card 发送失败: \${err.message}\`);\n${T}${T}if (!fallbackToNormal) return {`,
      [
        `${T}} catch (err) {`,
        `${T}${T}console.warn('${TRACE} AI Card 写入抛错', JSON.stringify({ contentLength: content?.length, fallbackToNormal, ${errFields('err', '')} }));`,
        `${T}${T}externalLog?.error?.(\`AI Card 发送失败: \${err.message}\`);`,
        `${T}${T}if (!fallbackToNormal) return {`,
      ],
    ],
    // (4) 降级到普通消息：进入（dist 单行形态）
    [
      `${T}${T}externalLog?.info?.(\`发送\${isUser ? "单聊" : "群聊"}消息：\${isUser ? "userIds=" : "openConversationId="}\${targetId}\`);`,
      [
        `${T}${T}console.log('${TRACE} 普通消息发送', JSON.stringify({ /* ${patchMarker} */ contentLength: content?.length, msgType, targetType: target?.type }));`,
        `${T}${T}externalLog?.info?.(\`发送\${isUser ? "单聊" : "群聊"}消息：\${isUser ? "userIds=" : "openConversationId="}\${targetId}\`);`,
      ],
    ],
    // (4) 普通消息发送失败
    [
      `${T}${T}const msg = \`发送\${target.type === "user" ? "单聊" : "群聊"}消息失败：\${baseMsg}\${extra}\`;\n${T}${T}log.error(msg);`,
      [
        `${T}${T}const msg = \`发送\${target.type === "user" ? "单聊" : "群聊"}消息失败：\${baseMsg}\${extra}\`;`,
        `${T}${T}console.warn('${TRACE} 普通消息发送失败', JSON.stringify({ contentLength: content?.length, msgType, status: status ?? null, error: baseMsg }));`,
        `${T}${T}log.error(msg);`,
      ],
    ],
  ];

  // 每个文件只跑属于它自己形态的那组锚点。先把全部文件算好、全部命中才一起写盘，
  // 避免 src 两个文件只写了一个的半打状态（半打之后下次会被幂等判断跳过，永远补不上）。
  const plan = isDistBundle
    ? [[messagingPath, compute(messagingPath, distEdits)]]
    : [
        [cardPath, compute(cardPath, srcCardEdits)],
        [messagingPath, compute(messagingPath, srcMessagingEdits)],
      ];
  if (plan.some(([, text]) => text === null)) {
    log(`${label}: AI Card delivery trace patch NOT applied`);
    return;
  }
  let wrote = 0;
  for (const [filePath, text] of plan) {
    if (text !== fs.readFileSync(filePath, 'utf8')) {
      fs.writeFileSync(filePath, text);
      wrote += 1;
    }
  }
  if (wrote > 0) {
    log(`Patched ${label}: AI Card delivery trace (create / finish / proactive branch)`);
  } else {
    log(`${label} delivery trace patch already applied, skipping`);
  }
}

function patchDingtalkAgentWorkspaceResolver(resolverPath, label, log) {
  if (!fs.existsSync(resolverPath)) {
    return;
  }

  let src = fs.readFileSync(resolverPath, 'utf8');
  const workspacePatchMarker = 'dingtalk_agent_workspace_defaults_patch';
  if (src.includes(workspacePatchMarker)) {
    log(`${label} workspace resolver patch already applied, skipping`);
    return;
  }

  const replacementJs = `function resolveAgentWorkspaceDir(cfg, agentId) {
  const expandWorkspacePath = (workspace) => /* ${workspacePatchMarker} */ workspace.startsWith("~") ? path.join(os.homedir(), workspace.slice(1)) : workspace;
  const agentConfig = cfg.agents?.list?.find((a) => a.id === agentId);
  const configuredWorkspace = agentConfig?.workspace?.trim();
  if (configuredWorkspace) {
    return expandWorkspacePath(configuredWorkspace);
  }
  const defaultAgentId = cfg.defaultAgent || cfg.agents?.list?.find((a) => a?.default === true)?.id || "main";
  const fallbackWorkspace = cfg.agents?.defaults?.workspace?.trim();
  if (agentId === "main" || agentId === defaultAgentId) {
    if (fallbackWorkspace) {
      return expandWorkspacePath(fallbackWorkspace);
    }
    return path.join(os.homedir(), ".openclaw", "workspace");
  }
  if (fallbackWorkspace) {
    return path.join(expandWorkspacePath(fallbackWorkspace), agentId);
  }
  return path.join(os.homedir(), ".openclaw", \`workspace-\${agentId}\`);
}`;

  const replacementBundledMjs = `function resolveAgentWorkspaceDir(cfg, agentId) {
	const expandWorkspacePath = (workspace) => /* ${workspacePatchMarker} */ workspace.startsWith("~") ? path$1.join(os.homedir(), workspace.slice(1)) : workspace;
	const agentConfig = cfg.agents?.list?.find((a) => a.id === agentId);
	const configuredWorkspace = agentConfig?.workspace?.trim();
	if (configuredWorkspace) return expandWorkspacePath(configuredWorkspace);
	const defaultAgentId = cfg.defaultAgent || cfg.agents?.list?.find((a) => a?.default === true)?.id || "main";
	const fallbackWorkspace = cfg.agents?.defaults?.workspace?.trim();
	if (agentId === "main" || agentId === defaultAgentId) {
		if (fallbackWorkspace) return expandWorkspacePath(fallbackWorkspace);
		return path$1.join(os.homedir(), ".openclaw", "workspace");
	}
	if (fallbackWorkspace) return path$1.join(expandWorkspacePath(fallbackWorkspace), agentId);
	return path$1.join(os.homedir(), ".openclaw", \`workspace-\${agentId}\`);
}`;

  const replacementTs = `export function resolveAgentWorkspaceDir(
  cfg: ClawdbotConfig,
  agentId: string,
): string {
  const expandWorkspacePath = (workspace: string): string => (
    /* ${workspacePatchMarker} */ workspace.startsWith('~')
      ? path.join(os.homedir(), workspace.slice(1))
      : workspace
  );

  const agentConfig = cfg.agents?.list?.find((a: any) => a.id === agentId);
  const configuredWorkspace = agentConfig?.workspace?.trim();
  if (configuredWorkspace) {
    return expandWorkspacePath(configuredWorkspace);
  }

  const defaultAgentId =
    cfg.defaultAgent ||
    cfg.agents?.list?.find((a: any) => a?.default === true)?.id ||
    'main';
  const fallbackWorkspace = cfg.agents?.defaults?.workspace?.trim();

  if (agentId === 'main' || agentId === defaultAgentId) {
    if (fallbackWorkspace) {
      return expandWorkspacePath(fallbackWorkspace);
    }
    return path.join(os.homedir(), '.openclaw', 'workspace');
  }

  if (fallbackWorkspace) {
    return path.join(expandWorkspacePath(fallbackWorkspace), agentId);
  }

  return path.join(os.homedir(), '.openclaw', \`workspace-\${agentId}\`);
}`;

  if (label.endsWith('index.js')) {
    const pattern = /function resolveAgentWorkspaceDir\(cfg, agentId\) \{[\s\S]*?return path\.join\(os\.homedir\(\), "\.openclaw", `workspace-\$\{agentId\}`\);\r?\n\}/;
    if (pattern.test(src)) {
      src = src.replace(pattern, replacementJs);
      fs.writeFileSync(resolverPath, src);
      log(`Patched ${label}: agent workspace resolver now reads agents.defaults.workspace`);
    } else {
      log(`${label}: workspace resolver pattern not found, skipping patch`);
    }
    return;
  }

  if (label.endsWith('.mjs')) {
    const pattern = /function resolveAgentWorkspaceDir\(cfg, agentId\) \{[\s\S]*?return path\$1\.join\(os\.homedir\(\), "\.openclaw", `workspace-\$\{agentId\}`\);\r?\n\}/;
    if (pattern.test(src)) {
      src = src.replace(pattern, replacementBundledMjs);
      fs.writeFileSync(resolverPath, src);
      log(`Patched ${label}: agent workspace resolver now reads agents.defaults.workspace`);
    } else {
      log(`${label}: workspace resolver pattern not found, skipping patch`);
    }
    return;
  }

  const pattern = /export function resolveAgentWorkspaceDir\(\s*cfg: ClawdbotConfig,\s*agentId: string,\s*\): string \{[\s\S]*?return path\.join\(os\.homedir\(\), '\.openclaw', `workspace-\$\{agentId\}`\);\s*\}/;
  if (pattern.test(src)) {
    src = src.replace(pattern, replacementTs);
    fs.writeFileSync(resolverPath, src);
    log(`Patched ${label}: agent workspace resolver now reads agents.defaults.workspace`);
  } else {
    log(`${label}: workspace resolver pattern not found, skipping patch`);
  }
}

function patchDingtalk({ runtimeExtensionsDir, log }) {
  const pluginDir = path.join(runtimeExtensionsDir, 'dingtalk-connector');
  const messageHandlerPaths = [
    path.join(pluginDir, 'src', 'core', 'message-handler.ts'),
    ...findDingtalkDistMessageHandlers(pluginDir),
  ];
  const describeMessageHandler = (handlerPath) =>
    handlerPath.startsWith(pluginDir + path.sep + 'dist')
      ? `dingtalk-connector/dist/${path.basename(handlerPath)}`
      : 'dingtalk-connector/src/core/message-handler.ts';

  for (const messageHandlerPath of messageHandlerPaths) {
    const label = describeMessageHandler(messageHandlerPath);
    patchMessageHandler(messageHandlerPath, log);
    patchDingtalkSenderLabel(messageHandlerPath, label, log);
    patchDingtalkSessionIdHint(messageHandlerPath, label, log);
    patchDingtalkLeakyErrorMessage(messageHandlerPath, label, log);
  }

  // ask_user 选项提示 + closeStreaming 灰条收口，都在 src/reply-dispatcher.ts 与
  // dist/message-handler-*.mjs 两份里各有一份实现（不经过 src/core/message-handler.ts），故单独遍历。
  for (const dispatcherPath of [
    path.join(pluginDir, 'src', 'reply-dispatcher.ts'),
    ...findDingtalkDistMessageHandlers(pluginDir),
  ]) {
    const label = dispatcherPath.startsWith(pluginDir + path.sep + 'dist')
      ? `dingtalk-connector/dist/${path.basename(dispatcherPath)}`
      : 'dingtalk-connector/src/reply-dispatcher.ts';
    patchDingtalkAskUserPrompt(dispatcherPath, label, log);
    patchDingtalkCloseStreamingFallback(dispatcherPath, label, log);
  }

  patchDingtalkAgentWorkspaceResolver(
    path.join(pluginDir, 'index.js'),
    'dingtalk-connector/index.js',
    log
  );
  patchDingtalkAgentWorkspaceResolver(
    path.join(pluginDir, 'src', 'utils', 'agent.ts'),
    'dingtalk-connector/src/utils/agent.ts',
    log
  );
  for (const messageHandlerPath of findDingtalkDistMessageHandlers(pluginDir)) {
    patchDingtalkAgentWorkspaceResolver(
      messageHandlerPath,
      `dingtalk-connector/dist/${path.basename(messageHandlerPath)}`,
      log
    );
  }

  patchDingtalkOutboundErrorPropagation(
    path.join(pluginDir, 'src', 'channel.ts'),
    'dingtalk-connector/src/channel.ts',
    log
  );
  for (const runtimeBundlePath of findDingtalkDistRuntimeBundles(pluginDir)) {
    patchDingtalkOutboundErrorPropagation(
      runtimeBundlePath,
      `dingtalk-connector/dist/${path.basename(runtimeBundlePath)}`,
      log
    );
  }

  patchDingtalkOutboundMediaErrorPropagation(
    path.join(pluginDir, 'src', 'channel.ts'),
    'dingtalk-connector/src/channel.ts',
    log
  );
  for (const runtimeBundlePath of findDingtalkDistRuntimeBundles(pluginDir)) {
    patchDingtalkOutboundMediaErrorPropagation(
      runtimeBundlePath,
      `dingtalk-connector/dist/${path.basename(runtimeBundlePath)}`,
      log
    );
  }

  // [P-54/S6b] 未知前缀 target 收口
  patchDingtalkTargetPrefixValidation(
    path.join(pluginDir, 'src', 'channel.ts'),
    'dingtalk-connector/src/channel.ts',
    log
  );
  for (const runtimeBundlePath of findDingtalkDistRuntimeBundles(pluginDir)) {
    patchDingtalkTargetPrefixValidation(
      runtimeBundlePath,
      `dingtalk-connector/dist/${path.basename(runtimeBundlePath)}`,
      log
    );
  }

  // BUG-002：单行超限的 chunker 硬切分
  patchDingtalkChunker(
    path.join(pluginDir, 'src', 'channel.ts'),
    'dingtalk-connector/src/channel.ts',
    log
  );
  for (const runtimeBundlePath of findDingtalkDistRuntimeBundles(pluginDir)) {
    patchDingtalkChunker(
      runtimeBundlePath,
      `dingtalk-connector/dist/${path.basename(runtimeBundlePath)}`,
      log
    );
  }

  // 2026-11-13：cron 投递整段入一张 AI Card（chunk limit 2000 -> 20000）
  patchDingtalkOutboundChunkLimit(
    path.join(pluginDir, 'src', 'channel.ts'),
    'dingtalk-connector/src/channel.ts',
    log
  );
  for (const runtimeBundlePath of findDingtalkDistRuntimeBundles(pluginDir)) {
    patchDingtalkOutboundChunkLimit(
      runtimeBundlePath,
      `dingtalk-connector/dist/${path.basename(runtimeBundlePath)}`,
      log
    );
  }

  // 2026-11-13：AI Card 失败降级普通消息时按 2000 硬切重发（配上面的 chunk limit patch）
  patchDingtalkProactiveFallbackChunk(
    path.join(pluginDir, 'src', 'services', 'messaging.ts'),
    'dingtalk-connector/src/services/messaging.ts',
    log
  );
  for (const messagingBundlePath of findDingtalkDistMessagingBundles(pluginDir)) {
    patchDingtalkProactiveFallbackChunk(
      messagingBundlePath,
      `dingtalk-connector/dist/${path.basename(messagingBundlePath)}`,
      log
    );
  }

  // 2026-12-04：定时任务投递的 AI Card 成败留痕（诊断包里能查到为什么降级）。
  // src 的 card.ts 与 messaging.ts 是两个文件；dist 把两者合并进同一个 messaging-*.mjs，
  // 所以对 dist 两个参数传同一个文件，函数内部按路径区分该用哪组锚点。
  const deliveryTraceLabel = 'dingtalk-connector/src/services/messaging';
  patchDingtalkDeliveryTrace(
    path.join(pluginDir, 'src', 'services', 'messaging', 'card.ts'),
    path.join(pluginDir, 'src', 'services', 'messaging.ts'),
    `${deliveryTraceLabel}.ts(+card.ts)`,
    log
  );
  for (const messagingBundlePath of findDingtalkDistMessagingBundles(pluginDir)) {
    patchDingtalkDeliveryTrace(
      messagingBundlePath,
      messagingBundlePath,
      `dingtalk-connector/dist/${path.basename(messagingBundlePath)}`,
      log
    );
  }
}

module.exports = {
  findDingtalkDistMessageHandlers,
  findDingtalkDistRuntimeBundles,
  patchDingtalk,
  patchDingtalkTargetPrefixValidation,
};
