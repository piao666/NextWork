import { describe, expect, test } from 'vitest';

import { isInternalSessionBoundarySystemText } from '../../common/coworkSystemMessages';
import {
  buildScheduledReminderSystemMessage,
  extractGatewayHistoryEntries,
  extractGatewayHistoryEntry,
  extractGatewayMessageText,
  extractGatewayMessageThinking,
  isGatewayMessageDegraded,
  isHeartbeatAckText,
  isHeartbeatPromptText,
  isPreCompactionMemoryFlushPromptText,
  isSilentReplyPrefixText,
  isSilentReplyText,
  stripTrailingSilentReplyTail,
  stripTrailingSilentReplyToken,
} from './openclawHistory';

describe('openclawHistory', () => {
  test('extracts plain text content blocks', () => {
    expect(
      extractGatewayMessageText({
        content: [{ type: 'text', text: 'hello world' }],
      })
    ).toBe('hello world');
  });

  test('strips leaked inline thinking from history assistant text', () => {
    expect(
      extractGatewayMessageText({
        role: 'assistant',
        content: 'Let me think through the image first.\n</think>\n这是一张截图',
      })
    ).toBe('Let me think through the image first.\n\n这是一张截图');
  });

  test('extracts output_text style content blocks', () => {
    expect(
      extractGatewayMessageText({
        content: [{ type: 'output_text', text: 'gemini output' }],
      })
    ).toBe('gemini output');
  });

  test('extracts nested parts content blocks', () => {
    expect(
      extractGatewayMessageText({
        content: {
          parts: [
            { text: 'first line' },
            { type: 'toolCall', name: 'message', arguments: { action: 'send' } },
            { text: 'second line' },
          ],
        },
      })
    ).toBe('first line\nsecond line');
  });

  test('extracts top-level OpenAI-compatible reasoning fields as thinking', () => {
    expect(
      extractGatewayMessageThinking({
        role: 'assistant',
        reasoning_content: 'inspect the request payload',
        content: [{ type: 'text', text: 'done' }],
      })
    ).toBe('inspect the request payload');
  });

  test('extracts balanced think tags from history assistant text into thinking', () => {
    expect(
      extractGatewayMessageThinking({
        role: 'assistant',
        content: '<think>先分析图片主体</think>这是一张截图',
      })
    ).toBe('先分析图片主体');
  });

  test('builds history entry from assistant message with non-anthropic text shape', () => {
    expect(
      extractGatewayHistoryEntry({
        role: 'assistant',
        content: [{ type: 'output_text', text: 'final answer' }],
      })
    ).toEqual({
      role: 'assistant',
      text: 'final answer',
    });
  });

  test('keeps gateway message timestamps when present', () => {
    expect(
      extractGatewayHistoryEntry({
        role: 'user',
        content: 'hello',
        createdAt: '2026-05-09T10:20:30.000Z',
      })
    ).toEqual({
      role: 'user',
      text: 'hello',
      timestamp: Date.parse('2026-05-09T10:20:30.000Z'),
    });
  });

  test('extracts OpenClaw 6.1 media path metadata from user messages', () => {
    expect(
      extractGatewayHistoryEntry({
        role: 'user',
        content: '[Image]\nDescription:\nA sticker.',
        MediaPath: String.raw`C:\Users\zhangsan\AppData\Roaming\LobsterAI\openclaw\state\media\inbound\a.jpg`,
        MediaPaths: [
          String.raw`C:\Users\zhangsan\AppData\Roaming\LobsterAI\openclaw\state\media\inbound\a.jpg`,
          String.raw`C:\Users\zhangsan\AppData\Roaming\LobsterAI\openclaw\state\media\inbound\b.png`,
        ],
        MediaType: 'image/jpeg',
        MediaTypes: ['image/jpeg', 'image/png'],
      })
    ).toEqual({
      role: 'user',
      text: '[Image]\nDescription:\nA sticker.',
      mediaAttachments: [
        {
          localPath: String.raw`C:\Users\zhangsan\AppData\Roaming\LobsterAI\openclaw\state\media\inbound\a.jpg`,
          mimeType: 'image/jpeg',
        },
        {
          localPath: String.raw`C:\Users\zhangsan\AppData\Roaming\LobsterAI\openclaw\state\media\inbound\b.png`,
          mimeType: 'image/png',
        },
      ],
    });
  });

  test('joins text content blocks separated by toolCall blocks', () => {
    const text = extractGatewayMessageText({
      content: [
        { type: 'text', text: 'First line' },
        { type: 'toolCall', name: 'cron', arguments: { action: 'add' } },
        { type: 'text', text: 'Second line' },
      ],
    });
    expect(text).toBe('First line\nSecond line');
  });

  test('keeps system messages', () => {
    const entry = extractGatewayHistoryEntry({
      role: 'system',
      content: [{ type: 'text', text: 'Reminder fired' }],
    });
    expect(entry).toEqual({ role: 'system', text: 'Reminder fired' });
  });

  test('filters internal session boundary system labels', () => {
    expect(isInternalSessionBoundarySystemText('Compaction')).toBe(true);
    expect(isInternalSessionBoundarySystemText('--- COMPACTION ---')).toBe(true);
    expect(isInternalSessionBoundarySystemText('Reset')).toBe(true);
    expect(isInternalSessionBoundarySystemText('--- reset ---')).toBe(true);
    expect(
      extractGatewayHistoryEntry({
        role: 'system',
        content: [{ type: 'text', text: 'Compaction' }],
      })
    ).toBeNull();
    expect(
      extractGatewayHistoryEntry({
        role: 'system',
        content: [{ type: 'text', text: '--- COMPACTION ---' }],
      })
    ).toBeNull();
    expect(
      extractGatewayHistoryEntry({
        role: 'system',
        content: [{ type: 'text', text: 'Reset' }],
      })
    ).toBeNull();
  });

  test('keeps user-visible system messages that mention compaction', () => {
    expect(isInternalSessionBoundarySystemText('Context compaction completed')).toBe(false);
    expect(
      extractGatewayHistoryEntry({
        role: 'system',
        content: [{ type: 'text', text: 'Context compaction completed' }],
      })
    ).toEqual({ role: 'system', text: 'Context compaction completed' });
  });

  test('filters pure heartbeat ack assistant messages', () => {
    const entry = extractGatewayHistoryEntry({
      role: 'assistant',
      content: [{ type: 'text', text: 'HEARTBEAT_OK' }],
    });
    expect(entry).toBeNull();
  });

  test('filters pure silent token assistant messages', () => {
    expect(
      extractGatewayHistoryEntry({
        role: 'assistant',
        content: [{ type: 'text', text: 'NO_REPLY' }],
      })
    ).toBeNull();
    expect(
      extractGatewayHistoryEntry({
        role: 'assistant',
        content: [{ type: 'text', text: '`no_reply`' }],
      })
    ).toBeNull();
  });

  test('filters pre-compaction memory flush user messages', () => {
    const entry = extractGatewayHistoryEntry({
      role: 'user',
      content: `Pre-compaction memory flush. Store durable memories only in memory/2026-05-09.md (create memory/ if needed). Treat workspace bootstrap/reference files such as MEMORY.md as read-only during this flush. If nothing to store, reply with NO_REPLY.
Current time: Saturday, May 9th, 2026 - 11:57 (Asia/Shanghai) / 2026-05-09 03:57 UTC`,
    });
    expect(entry).toBeNull();
  });

  test('filters pure heartbeat ack system messages with punctuation wrappers', () => {
    const entry = extractGatewayHistoryEntry({
      role: 'system',
      content: [{ type: 'text', text: '("HEARTBEAT_OK")' }],
    });
    expect(entry).toBeNull();
  });

  test('filters heartbeat prompt user messages', () => {
    const entry = extractGatewayHistoryEntry({
      role: 'user',
      content: `Read HEARTBEAT.md if it exists (workspace context). Follow it strictly.
When reading HEARTBEAT.md, use workspace file /tmp/HEARTBEAT.md.
Do not infer or repeat old tasks from prior chats. If nothing needs attention, reply HEARTBEAT_OK.`,
    });
    expect(entry).toBeNull();
  });

  test('filters unsupported roles and empty messages', () => {
    const entries = extractGatewayHistoryEntries([
      { role: 'user', content: 'Set a reminder' },
      { role: 'system', content: [{ type: 'text', text: 'Reminder fired' }] },
      { role: 'tool', content: 'ignored' },
      { role: 'assistant', content: [{ type: 'toolCall', name: 'cron', arguments: {} }] },
      { role: 'assistant', content: 'Done' },
    ]);
    expect(entries).toEqual([
      { role: 'user', text: 'Set a reminder' },
      { role: 'system', text: 'Reminder fired' },
      { role: 'assistant', text: 'Done' },
    ]);
  });

  test('remaps scheduled reminder prompts to system messages', () => {
    const entry = extractGatewayHistoryEntry({
      role: 'user',
      content: `A scheduled reminder has been triggered. The reminder content is:

⏰ 提醒：该去买菜了！

Handle this reminder internally. Do not relay it to the user unless explicitly requested.
Current time: Sunday, March 15th, 2026 — 11:27 (Asia/Shanghai)`,
    });
    expect(entry).toEqual({ role: 'system', text: '⏰ 提醒：该去买菜了！' });
  });

  test('remaps plain scheduled reminder text to a system message', () => {
    const entry = extractGatewayHistoryEntry({
      role: 'user',
      content: '⏰ 提醒：该去钉钉打卡啦！别忘了打卡哦～',
    });
    expect(entry).toEqual({ role: 'system', text: '⏰ 提醒：该去钉钉打卡啦！别忘了打卡哦～' });
  });

  test('buildScheduledReminderSystemMessage returns null for regular user text', () => {
    expect(buildScheduledReminderSystemMessage('普通聊天消息')).toBeNull();
  });

  test('isHeartbeatAckText matches token with lightweight wrappers only', () => {
    expect(isHeartbeatAckText('HEARTBEAT_OK')).toBe(true);
    expect(isHeartbeatAckText('`HEARTBEAT_OK`')).toBe(true);
    expect(isHeartbeatAckText('HEARTBEAT_OK: all clear')).toBe(false);
  });

  test('isHeartbeatPromptText matches canonical heartbeat instructions only', () => {
    expect(
      isHeartbeatPromptText(`Read HEARTBEAT.md if it exists.
When reading HEARTBEAT.md, use workspace file /tmp/HEARTBEAT.md.
Do not infer or repeat old tasks from prior chats.
If nothing needs attention, reply HEARTBEAT_OK.`)
    ).toBe(true);
    expect(isHeartbeatPromptText('Please read README.md and reply OK.')).toBe(false);
  });

  test('silent and memory flush detectors are narrow', () => {
    expect(isSilentReplyText('NO_REPLY')).toBe(true);
    expect(isSilentReplyPrefixText('NO_REP')).toBe(true);
    expect(isSilentReplyPrefixText('NO_REPLY')).toBe(false);
    expect(isSilentReplyPrefixText('NO_REPLY after saving memory')).toBe(false);
    expect(isSilentReplyText('NO_REPLY after saving memory')).toBe(false);
    expect(isPreCompactionMemoryFlushPromptText(`Pre-compaction memory flush.
Store durable memories only in memory/2026-05-09.md.
If nothing to store, reply with NO_REPLY.`)).toBe(true);
    expect(isPreCompactionMemoryFlushPromptText('Please write a memory summary.')).toBe(false);
  });

  test('isSilentReplyText matches exact NO_REPLY token only', () => {
    expect(isSilentReplyText('NO_REPLY')).toBe(true);
    expect(isSilentReplyText('  NO_REPLY  ')).toBe(true);
    expect(isSilentReplyText('no_reply')).toBe(true);
    expect(isSilentReplyText('This is a message ending with NO_REPLY')).toBe(false);
    expect(isSilentReplyText('NO_REPLY: explanation')).toBe(false);
    expect(isSilentReplyText('NO')).toBe(false);
    expect(isSilentReplyText('')).toBe(false);
  });

  test('shouldSuppressHeartbeatText suppresses NO_REPLY for assistant and system', () => {
    // Imported at module level, test via extractGatewayHistoryEntry
    const entry = extractGatewayHistoryEntry({
      role: 'assistant',
      content: [{ type: 'text', text: 'NO_REPLY' }],
    });
    expect(entry).toBeNull();
  });

  test('shouldSuppressHeartbeatText does not suppress user NO_REPLY', () => {
    const entry = extractGatewayHistoryEntry({
      role: 'user',
      content: 'NO_REPLY',
    });
    expect(entry).toEqual({ role: 'user', text: 'NO_REPLY' });
  });

  test('isSilentReplyPrefixText matches streaming prefix fragments', () => {
    expect(isSilentReplyPrefixText('NO')).toBe(true);
    expect(isSilentReplyPrefixText('NO_')).toBe(true);
    expect(isSilentReplyPrefixText('NO_R')).toBe(true);
    expect(isSilentReplyPrefixText('NO_RE')).toBe(true);
    expect(isSilentReplyPrefixText('NO_REP')).toBe(true);
    expect(isSilentReplyPrefixText('NO_REPL')).toBe(true);
  });

  test('isSilentReplyPrefixText rejects non-prefix text', () => {
    expect(isSilentReplyPrefixText('')).toBe(false);
    expect(isSilentReplyPrefixText('N')).toBe(false);
    expect(isSilentReplyPrefixText('No')).toBe(false);
    expect(isSilentReplyPrefixText('NO,')).toBe(false);
    expect(isSilentReplyPrefixText('NOT')).toBe(false);
    expect(isSilentReplyPrefixText('hello')).toBe(false);
  });

  describe('stripTrailingSilentReplyToken', () => {
    test('strips trailing NO_REPLY after newline', () => {
      expect(stripTrailingSilentReplyToken('Content here.\n\nNO_REPLY')).toBe('Content here.');
    });

    test('strips trailing NO_REPLY with extra whitespace', () => {
      expect(stripTrailingSilentReplyToken('Content here.\n  NO_REPLY  ')).toBe('Content here.');
    });

    test('strips case-insensitively', () => {
      expect(stripTrailingSilentReplyToken('Content\n\nno_reply')).toBe('Content');
    });

    test('does not strip NO_REPLY in the middle of text', () => {
      const input = 'The token NO_REPLY is used.\nMore text.';
      expect(stripTrailingSilentReplyToken(input)).toBe(input);
    });

    test('does not strip when NO_REPLY is the entire message', () => {
      expect(stripTrailingSilentReplyToken('NO_REPLY')).toBe('NO_REPLY');
    });

    test('returns empty string when stripping leaves nothing', () => {
      expect(stripTrailingSilentReplyToken('\nNO_REPLY')).toBe('');
    });

    test('does not modify normal text', () => {
      const input = 'Normal response without the token.';
      expect(stripTrailingSilentReplyToken(input)).toBe(input);
    });
  });

  describe('stripTrailingSilentReplyTail', () => {
    test('strips complete trailing NO_REPLY', () => {
      expect(stripTrailingSilentReplyTail('Content\n\nNO_REPLY')).toBe('Content');
    });

    test('strips partial prefix NO', () => {
      expect(stripTrailingSilentReplyTail('Content\nNO')).toBe('Content');
    });

    test('strips partial prefix NO_', () => {
      expect(stripTrailingSilentReplyTail('Content\nNO_')).toBe('Content');
    });

    test('strips partial prefix NO_R', () => {
      expect(stripTrailingSilentReplyTail('Content\nNO_R')).toBe('Content');
    });

    test('strips partial prefix NO_RE', () => {
      expect(stripTrailingSilentReplyTail('Content\nNO_RE')).toBe('Content');
    });

    test('strips partial prefix NO_REP', () => {
      expect(stripTrailingSilentReplyTail('Content\nNO_REP')).toBe('Content');
    });

    test('strips partial prefix NO_REPL', () => {
      expect(stripTrailingSilentReplyTail('Content\nNO_REPL')).toBe('Content');
    });

    test('does not strip NO without preceding newline', () => {
      expect(stripTrailingSilentReplyTail('say NO')).toBe('say NO');
    });

    test('does not strip non-matching tail', () => {
      expect(stripTrailingSilentReplyTail('Content\nNOT')).toBe('Content\nNOT');
      expect(stripTrailingSilentReplyTail('Content\nNORMAL')).toBe('Content\nNORMAL');
    });

    test('does not modify normal text', () => {
      const input = 'Normal response.';
      expect(stripTrailingSilentReplyTail(input)).toBe(input);
    });
  });

  test('extractGatewayHistoryEntry strips trailing NO_REPLY from assistant', () => {
    const entry = extractGatewayHistoryEntry({
      role: 'assistant',
      content: [{ type: 'text', text: 'Background notifications handled.\n\nNO_REPLY' }],
    });
    expect(entry).toEqual({
      role: 'assistant',
      text: 'Background notifications handled.',
    });
  });

  test('extractGatewayHistoryEntry does not strip trailing NO_REPLY from user', () => {
    const entry = extractGatewayHistoryEntry({
      role: 'user',
      content: 'Some user text\n\nNO_REPLY',
    });
    expect(entry).toEqual({
      role: 'user',
      text: 'Some user text\n\nNO_REPLY',
    });
  });

  test('extractGatewayHistoryEntry returns null when stripping leaves empty text', () => {
    const entry = extractGatewayHistoryEntry({
      role: 'assistant',
      content: [{ type: 'text', text: '\nNO_REPLY' }],
    });
    expect(entry).toBeNull();
  });

  // 2026-11-07 比赛助手会话实测：kimi-k3 一轮正文 182632 字符（280KB），引擎
  // chat.history 对单条 UTF-8 > 128KB 的消息整条换成占位符，客户端
  // syncFinalAssistantWithHistory 把这 41 字符当成权威正文，把已经正确落库的
  // 原文永久改写成占位符（`updating last segment: 182632 -> 41`）。
  describe('rejects gateway degraded sentinels', () => {
    const OVERSIZED = '[chat.history omitted: message too large]';
    const UNAVAILABLE =
      '[chat.history unavailable: transcript too large to display; the full history is preserved on disk]';

    test('extractGatewayMessageText returns empty for both sentinels', () => {
      expect(extractGatewayMessageText({ role: 'assistant', content: OVERSIZED })).toBe('');
      expect(extractGatewayMessageText({
        role: 'assistant',
        content: [{ type: 'text', text: UNAVAILABLE }],
      })).toBe('');
    });

    test('extractGatewayHistoryEntry drops a degraded assistant message entirely', () => {
      expect(extractGatewayHistoryEntry({ role: 'assistant', content: OVERSIZED })).toBeNull();
      expect(extractGatewayHistoryEntries([
        { role: 'user', content: '你好' },
        { role: 'assistant', content: OVERSIZED },
      ])).toEqual([{ role: 'user', text: '你好' }]);
    });

    test('isGatewayMessageDegraded looks at the raw body', () => {
      expect(isGatewayMessageDegraded({ role: 'assistant', content: OVERSIZED })).toBe(true);
      expect(isGatewayMessageDegraded({ role: 'assistant', content: UNAVAILABLE })).toBe(true);
      expect(isGatewayMessageDegraded({ role: 'assistant', content: '正常正文' })).toBe(false);
      expect(isGatewayMessageDegraded('正常正文')).toBe(false);
    });

    test('a body that merely quotes the sentinel is not degraded', () => {
      const quoted = `引擎会写成「${OVERSIZED}」这种占位符。`;
      expect(isGatewayMessageDegraded({ role: 'assistant', content: quoted })).toBe(false);
      expect(extractGatewayMessageText({ role: 'assistant', content: quoted })).toBe(quoted);
    });
  });

  // 2026-10-13 客户机复现：定时任务正文里 `</minimax:tool_call>` 残留。
  // 定时任务走 syncCronRunHistory，正文全部来自 chat.history，而引擎的
  // chat.history 显示投影只做截断、不做 assistant 可见文本投影 —— 残渣原样回灌，
  // 落库上屏。收口点在 extractGatewayMessageText，这里锁住它，防止再回退。
  describe('strips tool-call XML leaked into assistant body text', () => {
    test('extractGatewayMessageText strips a minimax tool-call envelope', () => {
      const text = extractGatewayMessageText({
        role: 'assistant',
        content: '以下是今天的科技动态。\n\n<invoke name="web_search">\n<parameter name="query">AI</parameter>\n</invoke>\n</minimax:tool_call>',
      });
      expect(text).not.toContain('minimax:tool_call');
      expect(text).not.toContain('<invoke');
      expect(text).toContain('以下是今天的科技动态。');
    });

    test('extractGatewayHistoryEntry returns clean assistant text for a cron run', () => {
      const entry = extractGatewayHistoryEntry({
        role: 'assistant',
        content: [{ type: 'text', text: '已完成检索。\n</minimax:tool_call>' }],
      });
      expect(entry).toEqual({ role: 'assistant', text: '已完成检索。' });
    });

    test('leaves code-fenced tool-call samples untouched', () => {
      const fenced = '示例：\n```\n</minimax:tool_call>\n```';
      expect(extractGatewayMessageText({ role: 'assistant', content: fenced })).toBe(fenced);
    });
  });

  // 2026-11-13 钉钉私聊 0007ba52 现场：定时任务用 `message` 工具把结果投递到钉钉，
  // 引擎侧落的助手行 `model="delivery-mirror"`（记账标记，不是模型名）但带 usage。
  // 入口把它拦成 `model` 缺席之后，下游再也分不清「引擎没给模型」和「被我们拦掉了」——
  // 前者该保持空白，后者该去同轮邻居借模型（见 openclawRuntimeAdapter 的
  // lastAssistantModel）。所以拦掉伪名的同时必须留下这个事实。
  describe('bookkeeping model markers leave a trace for downstream fallback', () => {
    test('a delivery-mirror row keeps usage but reports modelIsBookkeeping', () => {
      const entry = extractGatewayHistoryEntry({
        role: 'assistant',
        content: 'AI 行业周报草稿（2026-11-09 ~ 2026-11-13）…',
        model: 'delivery-mirror',
        usage: { input: 0, output: 0, totalTokens: 0 },
      });

      expect(entry).toEqual({
        role: 'assistant',
        text: 'AI 行业周报草稿（2026-11-09 ~ 2026-11-13）…',
        usage: { input: 0, output: 0, totalTokens: 0 },
        modelIsBookkeeping: true,
      });
      // 伪名一个字都不许漏出去。
      expect(entry?.model).toBeUndefined();
    });

    test('a gateway-injected row reports modelIsBookkeeping too', () => {
      const entry = extractGatewayHistoryEntry({
        role: 'assistant',
        content: '网关注入的播报正文',
        model: 'gateway-injected',
        usage: { input: 12, output: 34 },
      });

      expect(entry?.model).toBeUndefined();
      expect(entry?.modelIsBookkeeping).toBe(true);
    });

    // 2026-11-25 线上 1.1.43：「周报草稿」定时任务 19:39 跑完，后台结果 19:40 落进
    // 会话，底部模型名显示字面量「automation-result」。引擎 background-session-result.ts
    // 的 AUTOMATION_RESULT_MODEL 是记账标记（不是真实模型），但它与前两代不同 ——
    // 引擎注释说这是**真实对话产出**，故意不让 replay 过滤，所以正文一个字都不能丢，
    // 只剥 model 字段。剥掉后留 modelIsBookkeeping，下游 lastAssistantModel 会去
    // 同轮邻居借真名（借不到就空白，绝不显示伪名）。
    test('an automation-result background completion keeps its text and reports modelIsBookkeeping', () => {
      const entry = extractGatewayHistoryEntry({
        role: 'assistant',
        content: '周报草稿\n\n【待补充】优先级最高的3-5项工作安排',
        model: 'automation-result',
        usage: { input: 0, output: 0, totalTokens: 0 },
      });

      expect(entry?.text).toBe('周报草稿\n\n【待补充】优先级最高的3-5项工作安排');
      expect(entry?.model).toBeUndefined();
      expect(entry?.modelIsBookkeeping).toBe(true);
    });

    test('a real model name does not set modelIsBookkeeping', () => {
      const entry = extractGatewayHistoryEntry({
        role: 'assistant',
        content: '正常回复',
        model: 'lobsterai-server/glm-5.3',
        usage: { input: 1, output: 2 },
      });

      expect(entry?.model).toBe('lobsterai-server/glm-5.3');
      expect(entry?.modelIsBookkeeping).toBeUndefined();
    });

    // 「引擎压根没给 model」是另一回事：那可能根本不是模型产出的行，下游不能凭空
    // 造一个模型名出来 —— 所以没有 model 字段时标记位也必须缺席。
    test('an assistant row without any model field stays unmarked', () => {
      const entry = extractGatewayHistoryEntry({
        role: 'assistant',
        content: '没有模型字段的助手行',
      });

      expect(entry?.model).toBeUndefined();
      expect(entry?.modelIsBookkeeping).toBeUndefined();
    });

    // 非 assistant 行不看 model：user 行的 model 字段没有语义。
    test('user rows never carry the bookkeeping flag', () => {
      const entry = extractGatewayHistoryEntry({
        role: 'user',
        content: '你好',
        model: 'delivery-mirror',
      });

      expect(entry?.model).toBeUndefined();
      expect(entry?.modelIsBookkeeping).toBeUndefined();
    });
  });
});
