import { describe, expect, test, vi } from 'vitest';

import { LOGIN_THROUGH_NODE_SVG } from './canvasLoginThroughNode.test.helpers';
import { LOGIN_CLEAN_SVG, LOGIN_REDRAW_BRIEF, LOGIN_REDRAW_SVG } from './widgetBriefCoverage.test.helpers';
import { fixWidgetDecisionBranchStyles } from './widgetDecisionBranchStyleFix';
import {
  PHONE_FLOW_FIRST_BRIEF,
  PHONE_FLOW_FIRST_SVG,
  PHONE_FLOW_REDRAW_BRIEF,
  PHONE_FLOW_WIRES_ONLY_SVG,
} from './widgetPhoneFlow.test.helpers';
import { droppedAllPreviousText, WIDGET_RENDER_PREVIOUS_DRAFT_MODEL, WidgetRenderService, type WidgetRenderServiceDeps } from './widgetRenderService';
import { SCORE_FIELD_BRIEF, SCORE_FIELD_SVG } from './widgetScoreField.test.helpers';

const FLASH = 'lobsterai-server/deepseek-v4.1-flash-1017';
const PRO = 'lobsterai-server/deepseek-v4-pro-0813';
const SVG = '<svg viewBox="0 0 10 10"><rect/></svg>';

const createService = (
  generate: WidgetRenderServiceDeps['generate'],
  userMessageId = { value: 'm1' },
) => new WidgetRenderService({
  generate,
  resolveSession: () => ({ sessionId: 's1', userMessageId: userMessageId.value }),
  getFallbackModel: () => 'lobsterai-server/kimi-k3',
  getSystemPrompt: () => 'SYSTEM',
});

const request = (widgetCode: string) => ({ sessionKey: 'agent:main:lobsterai:s1', title: '流程', widgetCode });

describe('WidgetRenderService', () => {
  test('说明书交给 flash 生成，返回替换代码', async () => {
    const generate = vi.fn().mockResolvedValue(`\`\`\`svg\n${SVG}\n\`\`\``);
    const result = await createService(generate).handle(request('修改上一张图: 否\n用户明确不满: 否\n画流程图'));
    expect(result).toEqual({ action: 'replace', widgetCode: SVG, model: FLASH });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0]).toMatchObject({ modelRef: FLASH, system: 'SYSTEM' });
    expect(generate.mock.calls[0][0].input).toContain('画流程图');
  });

  test('出图 system prompt 按图标题 + 说明书选章节', async () => {
    const generate = vi.fn().mockResolvedValue(`\`\`\`svg\n${SVG}\n\`\`\``);
    const getSystemPrompt = vi.fn().mockReturnValue('SYSTEM');
    const service = new WidgetRenderService({
      generate,
      resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
      getFallbackModel: () => 'lobsterai-server/kimi-k3',
      getSystemPrompt,
    });
    await service.handle({
      sessionKey: 'agent:main:lobsterai:s1',
      title: '订单状态机',
      widgetCode: '修改上一张图: 否\n用户明确不满: 否\n画状态机：待支付 → 已支付',
    });
    expect(getSystemPrompt).toHaveBeenCalledWith(expect.stringContaining('订单状态机'));
    expect(getSystemPrompt.mock.calls[0][0]).toContain('画状态机');
  });

  test('主模型已写完整代码：原样放行，不调用出图模型', async () => {
    const generate = vi.fn();
    const result = await createService(generate).handle(request(SVG));
    expect(result).toEqual({ action: 'passthrough' });
    expect(generate).not.toHaveBeenCalled();
  });

  test('flash 失败回落到本轮原模型', async () => {
    const generate = vi.fn()
      .mockRejectedValueOnce(new Error('HTTP 429'))
      .mockResolvedValueOnce(SVG);
    const result = await createService(generate).handle(request('画图'));
    expect(result).toMatchObject({ action: 'replace', model: 'lobsterai-server/kimi-k3' });
    expect(generate.mock.calls.map(call => call[0].modelRef)).toEqual([FLASH, 'lobsterai-server/kimi-k3']);
  });

  test('全部失败时 block 并写明原因', async () => {
    const generate = vi.fn().mockRejectedValue(new Error('boom'));
    const result = await createService(generate).handle(request('画图'));
    expect(result.action).toBe('block');
    expect((result as { reason: string }).reason).toContain('图表生成失败');
    expect((result as { reason: string }).reason).toContain('不要说「出图服务不可用」');
  });

  // 2026-11-26 诊断包 dff1fab5：原因只写 `cancelled`，主模型意译成「出图服务当前不可用」。
  test('超时失败：原因写明超时秒数，并点明不是服务不可用', async () => {
    const generate = vi.fn().mockImplementation(({ signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    }));
    const service = new WidgetRenderService({
      generate,
      resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
      getFallbackModel: () => null,
      getSystemPrompt: () => 'SYSTEM',
      shouldThink: () => false,
      attemptTimeoutMs: 20,
    });
    const result = await service.handle(request('画图'));
    expect(result.action).toBe('block');
    const reason = (result as { reason: string }).reason;
    expect(reason).toContain('超时（0 秒未出图）');
    expect(reason).toContain('不是出图服务不可用');
    expect(reason).not.toContain('cancelled');
  });

  // 2026-12-08 诊断包「流程图」：出图途中本机断网约 5 秒，HTTP 503 是本机代理自己包出来的，
  // 不是服务端返回的；原先立刻换备用模型，同一个网络下必然再失败一次。
  describe('出图途中本机断网：等 5 秒重试一次，仍失败提示检查网络（2026-12-08 诊断包「流程图」）', () => {
    const networkError = () => Object.assign(new Error('net::ERR_INTERNET_DISCONNECTED'), { code: 'ERR_INTERNET_DISCONNECTED' });

    test('首次网络错误：等 5 秒后在同一个模型上重试，不换备用模型', async () => {
      const generate = vi.fn()
        .mockRejectedValueOnce(networkError())
        .mockResolvedValueOnce(`\`\`\`svg\n${SVG}\n\`\`\``);
      const service = new WidgetRenderService({
        generate,
        resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
        getFallbackModel: () => 'lobsterai-server/kimi-k3',
        getSystemPrompt: () => 'SYSTEM',
        shouldThink: () => false,
        networkRetryDelayMs: 0,
      });
      const result = await service.handle(request('画图'));
      expect(result).toMatchObject({ action: 'replace', model: FLASH });
      expect(generate.mock.calls.map(call => call[0].modelRef)).toEqual([FLASH, FLASH]);
    });

    test('重试仍网络错误：不再换备用模型，block 并提示用户检查网络', async () => {
      const generate = vi.fn().mockRejectedValue(networkError());
      const service = new WidgetRenderService({
        generate,
        resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
        getFallbackModel: () => 'lobsterai-server/kimi-k3',
        getSystemPrompt: () => 'SYSTEM',
        shouldThink: () => false,
        networkRetryDelayMs: 0,
      });
      const result = await service.handle(request('画图'));
      expect(result.action).toBe('block');
      const reason = (result as { reason: string }).reason;
      expect(reason).toContain('网络连接失败（ERR_INTERNET_DISCONNECTED）');
      expect(reason).toContain('请检查网络连接');
      // 提示里引用了「不要说出图服务返回异常」这句禁令，所以只断言它没有被当成失败原因。
      expect(reason).not.toMatch(/出图服务(返回异常|不可用)[。，；]/);
      expect(generate).toHaveBeenCalledTimes(2);
      expect(generate.mock.calls.every(call => call[0].modelRef === FLASH)).toBe(true);
    });

    test('服务端真的返回 503：照旧换备用模型，不等待', async () => {
      const generate = vi.fn()
        .mockRejectedValueOnce(new Error('HTTP 503'))
        .mockResolvedValueOnce(`\`\`\`svg\n${SVG}\n\`\`\``);
      const service = new WidgetRenderService({
        generate,
        resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
        getFallbackModel: () => 'lobsterai-server/kimi-k3',
        getSystemPrompt: () => 'SYSTEM',
        shouldThink: () => false,
        networkRetryDelayMs: 60_000,
      });
      const result = await service.handle(request('画图'));
      expect(result).toMatchObject({ action: 'replace', model: 'lobsterai-server/kimi-k3' });
      expect(generate.mock.calls.map(call => call[0].modelRef)).toEqual([FLASH, 'lobsterai-server/kimi-k3']);
    });
  });

  test('用户选的主模型就是 flash 时，flash 超时后回落到 pro，而不是直接 block（2026-11-20 现场）', async () => {
    const generate = vi.fn()
      .mockRejectedValueOnce(new Error('cancelled'))
      .mockResolvedValueOnce(SVG);
    const service = new WidgetRenderService({
      generate,
      resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
      getFallbackModel: () => 'deepseek-v4.1-flash-1017',
      getSystemPrompt: () => 'SYSTEM',
    });
    const result = await service.handle(request('画图'));
    expect(result).toEqual({ action: 'replace', widgetCode: SVG, model: PRO });
    expect(generate.mock.calls.map(call => call[0].modelRef)).toEqual([FLASH, PRO]);
  });

  test('同一张图连续两次明确不满：第二次改用 pro，并带上上一版代码', async () => {
    const generate = vi.fn().mockResolvedValue(SVG);
    const message = { value: 'm1' };
    const service = createService(generate, message);
    await service.handle(request('修改上一张图: 否\n用户明确不满: 否\n画流程图'));
    message.value = 'm2';
    await service.handle(request('修改上一张图: 是\n用户明确不满: 是\n太丑了'));
    message.value = 'm3';
    await service.handle(request('修改上一张图: 是\n用户明确不满: 是\n还是不行'));
    expect(generate.mock.calls.map(call => call[0].modelRef)).toEqual([FLASH, FLASH, PRO]);
    expect(generate.mock.calls[2][0].input).toContain('上一版 widget 代码');
  });

  test('改图随附上一版代码时写明：图型变了只沿用数据和文字，版式按新图型重画（2026-11-24 柱状图改饼图现场）', async () => {
    const generate = vi.fn().mockResolvedValue(SVG);
    const message = { value: 'm1' };
    const service = createService(generate, message);
    await service.handle(request('修改上一张图: 否\n用户明确不满: 否\n柱状图：A 100、B 80、C 120'));
    message.value = 'm2';
    await service.handle(request('修改上一张图: 是\n用户明确不满: 否\n改成饼图'));
    const input = generate.mock.calls[1][0].input as string;
    expect(input).toContain('上一版 widget 代码');
    expect(input).toContain('若说明书的图型与上一版不同');
    expect(input).toContain('按新图型的设计规范重画');
  });

  describe('改图底稿按图标题取（2026-11-25 诊断包 a956a423）', () => {
    const LOGIN = '<svg viewBox="0 0 200 100"><text x="20" y="50">登录</text></svg>';
    const REFUND = '<svg viewBox="0 0 200 100"><text x="20" y="50">退款</text></svg>';
    const draw = (title: string, widgetCode: string) => ({ sessionKey: 'k', title, widgetCode });

    test('同一轮先画登录图再画退款图，改登录图时随附的是登录图而不是最后画的退款图', async () => {
      const generate = vi.fn()
        .mockResolvedValueOnce(LOGIN)
        .mockResolvedValueOnce(REFUND)
        .mockResolvedValueOnce(LOGIN);
      const service = createService(generate);
      await service.handle(draw('登录流程图', '修改上一张图: 否\n用户明确不满: 否\n画登录流程'));
      await service.handle(draw('退款流程图', '修改上一张图: 否\n用户明确不满: 否\n画退款流程'));
      await service.handle(draw('登录流程图', '修改上一张图: 是\n用户明确不满: 否\n只修正版式'));
      const input = generate.mock.calls[2][0].input as string;
      expect(input).toContain('上一版 widget 代码');
      expect(input).toContain('登录');
      expect(input).not.toContain('退款');
    });

    test('会话里画过多张、标题都对不上：不给底稿，按说明书重画', async () => {
      const generate = vi.fn().mockResolvedValue(SVG);
      const service = createService(generate);
      await service.handle(draw('登录流程图', '修改上一张图: 否\n用户明确不满: 否\n画登录流程'));
      await service.handle(draw('退款流程图', '修改上一张图: 否\n用户明确不满: 否\n画退款流程'));
      await service.handle(draw('注册流程图', '修改上一张图: 是\n用户明确不满: 否\n改一下'));
      expect(generate.mock.calls[2][0].input).not.toContain('上一版 widget 代码');
    });

    test('会话里只有一张图时改了标题也能拿到底稿（柱状图改饼图）', async () => {
      const generate = vi.fn().mockResolvedValue(SVG);
      const service = createService(generate);
      await service.handle(draw('季度营收柱状图', '修改上一张图: 否\n用户明确不满: 否\n柱状图'));
      await service.handle(draw('季度营收饼图', '修改上一张图: 是\n用户明确不满: 否\n改成饼图'));
      expect(generate.mock.calls[1][0].input).toContain('上一版 widget 代码');
    });

    // 2026-11-25 会话 7ece4db7：几何重驱重画时主模型写了「修改上一张图: 否」，出图模型从头重画，
    // 退款图连线从 12 根掉到 2 根。同一条用户消息里同标题再画一次只可能是重画。
    test('同一条用户消息里同标题再画一次（写了「否」）：照样带上上一版当底稿', async () => {
      const generate = vi.fn().mockResolvedValueOnce(REFUND).mockResolvedValueOnce(REFUND);
      const service = createService(generate);
      await service.handle(draw('退款流程图', '修改上一张图: 否\n用户明确不满: 否\n画退款流程'));
      await service.handle(draw('退款流程图', '修改上一张图: 否\n用户明确不满: 否\n画退款流程，修正排版'));
      const input = generate.mock.calls[1][0].input as string;
      expect(input).toContain('上一版 widget 代码');
      expect(input).toContain('退款');
    });

    test('新的用户消息里同标题画新图（写了「否」）：不带底稿', async () => {
      const generate = vi.fn().mockResolvedValue(REFUND);
      const message = { value: 'm1' };
      const service = createService(generate, message);
      await service.handle(draw('退款流程图', '修改上一张图: 否\n用户明确不满: 否\n画退款流程'));
      message.value = 'm2';
      await service.handle(draw('退款流程图', '修改上一张图: 否\n用户明确不满: 否\n再画一张退款流程'));
      expect(generate.mock.calls[1][0].input).not.toContain('上一版 widget 代码');
    });

    test('同一条消息里不同标题（写了「否」）：不带底稿', async () => {
      const generate = vi.fn().mockResolvedValue(SVG);
      const service = createService(generate);
      await service.handle(draw('登录流程图', '修改上一张图: 否\n用户明确不满: 否\n画登录流程'));
      await service.handle(draw('退款流程图', '修改上一张图: 否\n用户明确不满: 否\n画退款流程'));
      expect(generate.mock.calls[1][0].input).not.toContain('上一版 widget 代码');
    });

    // 2026-11-26 诊断包 dff1fab5：第一版已画好，几何重驱重画三个候选全超时，block 后
    // 主模型只能说「没能生成」。同轮重画失败时退回已画好的上一版。
    test('同一条消息里重画同标题失败：退回本轮上一版，不 block', async () => {
      const generate = vi.fn().mockResolvedValueOnce(REFUND).mockRejectedValue(new Error('HTTP 500'));
      const service = createService(generate);
      await service.handle(draw('六层组织架构图', '修改上一张图: 否\n用户明确不满: 否\n画组织架构'));
      const result = await service.handle(draw('六层组织架构图', '修改上一张图: 是\n用户明确不满: 否\n修正排版'));
      expect(result).toEqual({ action: 'replace', widgetCode: REFUND, model: WIDGET_RENDER_PREVIOUS_DRAFT_MODEL });
    });

    test('新的用户消息里改图失败：照常 block（上一轮的图不能冒充这次的修改结果）', async () => {
      const generate = vi.fn().mockResolvedValueOnce(REFUND).mockRejectedValue(new Error('HTTP 500'));
      const message = { value: 'm1' };
      const service = createService(generate, message);
      await service.handle(draw('六层组织架构图', '修改上一张图: 否\n用户明确不满: 否\n画组织架构'));
      message.value = 'm2';
      const result = await service.handle(draw('六层组织架构图', '修改上一张图: 是\n用户明确不满: 否\n改成三层'));
      expect(result.action).toBe('block');
    });

    // 2026-11-26 诊断包 32374e3b：看板第一版已画好，几何重驱重画按候选链 150 + 150 + 300 秒
    // 逐个超时，用户干等 10 分钟。同轮重画受总时限约束，到点直接退回上一版。
    const hangUntilAbort = ({ signal }: { signal: AbortSignal }) => new Promise<string>((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    });
    const createBudgetService = (generate: WidgetRenderServiceDeps['generate'], message = { value: 'm1' }) => new WidgetRenderService({
      generate,
      resolveSession: () => ({ sessionId: 's1', userMessageId: message.value }),
      getFallbackModel: () => 'lobsterai-server/qwen3.6-plus',
      getSystemPrompt: () => 'SYSTEM',
      attemptTimeoutMs: 1_000,
      thinkingAttemptTimeoutMs: 1_000,
      sameTurnRedrawBudgetMs: 40,
      repairSevereGeometry: false,
    });

    test('同轮重画受总时限约束：到点不再试后续候选，退回上一版', async () => {
      const generate = vi.fn()
        .mockResolvedValueOnce(REFUND)
        .mockImplementation(hangUntilAbort);
      const service = createBudgetService(generate);
      await service.handle(draw('技能选择策略看板', '修改上一张图: 否\n用户明确不满: 否\n画看板'));
      const startedAt = Date.now();
      const result = await service.handle(draw('技能选择策略看板', '修改上一张图: 是\n用户明确不满: 否\n修正连线'));
      expect(result).toEqual({ action: 'replace', widgetCode: REFUND, model: WIDGET_RENDER_PREVIOUS_DRAFT_MODEL });
      // 第一版 1 次 + 重画只来得及试 1 次（总时限 40ms < 单次 1000ms），不再换 qwen。
      expect(generate).toHaveBeenCalledTimes(2);
      expect(Date.now() - startedAt).toBeLessThan(900);
    });

    // 2026-11-26 诊断包 d7c2e1c6：退款流程图几何重驱重画按整条候选链开思考重来，
    // flash 150 + qwen 150 + qwen 关思考 300 秒全部超时。同轮重画只用首选模型关思考在上一版上改。
    test('同轮重画走快速通道：只用首选模型、关思考、带上一版；失败不换 qwen，直接退回上一版', async () => {
      const generate = vi.fn()
        .mockResolvedValueOnce(REFUND)
        .mockRejectedValueOnce(new Error('HTTP 500'));
      const service = createBudgetService(generate);
      await service.handle(draw('退款流程图', '修改上一张图: 否\n用户明确不满: 否\n画退款流程'));
      const result = await service.handle(draw('退款流程图', '修改上一张图: 是\n用户明确不满: 否\n修正连线'));
      expect(result).toEqual({ action: 'replace', widgetCode: REFUND, model: WIDGET_RENDER_PREVIOUS_DRAFT_MODEL });
      expect(generate.mock.calls.map(call => [call[0].modelRef, call[0].thinking])).toEqual([
        [FLASH, true], [FLASH, false],
      ]);
      expect(generate.mock.calls[1][0].input).toContain('上一版 widget 代码');
    });

    // 2026-11-26 会话 972c9313「退货流程泳道图」：首版关思考画出 severe 16，同轮重画又按快速
    // 通道关思考，修出 severe 10 原样交付。上一版问题太多时，同轮重画开思考重新排版。
    const POOR_DRAFT = '<svg viewBox="0 0 400 200"><rect x="20" y="20" width="100" height="44" rx="8"/>'
      + Array.from({ length: 6 }, (_, i) => `<text x="${700 + i * 10}" y="${20 + i * 20}">越界文字${i}</text>`).join('')
      + '</svg>';

    test('上一版 severe 问题太多：同轮重画仍只用首选模型、带上一版，但开思考', async () => {
      const generate = vi.fn()
        .mockResolvedValueOnce(POOR_DRAFT)
        .mockResolvedValueOnce(REFUND);
      const logs: string[] = [];
      const service = new WidgetRenderService({
        generate,
        resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
        getFallbackModel: () => 'lobsterai-server/qwen3.6-plus',
        getSystemPrompt: () => 'SYSTEM',
        repairSevereGeometry: false,
        log: message => logs.push(message),
      });
      await service.handle(draw('退货流程泳道图', '修改上一张图: 否\n用户明确不满: 否\n画泳道图'));
      const result = await service.handle(draw('退货流程泳道图', '修改上一张图: 是\n用户明确不满: 否\n修正排版'));
      expect(result).toEqual({ action: 'replace', widgetCode: REFUND, model: FLASH });
      expect(generate.mock.calls.map(call => [call[0].modelRef, call[0].thinking])).toEqual([
        [FLASH, true], [FLASH, true],
      ]);
      expect(generate.mock.calls[1][0].input).toContain('上一版 widget 代码');
      expect(logs.some(message => message.includes('thoroughRedraw=true(previous severe 6)'))).toBe(true);
    });

    test('上一版问题太多但开思考重画仍失败：退回上一版', async () => {
      const generate = vi.fn()
        .mockResolvedValueOnce(POOR_DRAFT)
        .mockRejectedValue(new Error('HTTP 500'));
      const service = createBudgetService(generate);
      await service.handle(draw('退货流程泳道图', '修改上一张图: 否\n用户明确不满: 否\n画泳道图'));
      const result = await service.handle(draw('退货流程泳道图', '修改上一张图: 是\n用户明确不满: 否\n修正排版'));
      expect(result).toEqual({ action: 'replace', widgetCode: POOR_DRAFT, model: WIDGET_RENDER_PREVIOUS_DRAFT_MODEL });
      // 开思考那轮报的不是截断 / 超时（HTTP 500），不再关思考补一轮，也不换 qwen。
      expect(generate.mock.calls.map(call => [call[0].modelRef, call[0].thinking])).toEqual([
        [FLASH, true], [FLASH, true],
      ]);
    });

    test('纯数据图（shouldThink=false）上一版问题再多，同轮重画也不开思考', async () => {
      const generate = vi.fn()
        .mockResolvedValueOnce(POOR_DRAFT)
        .mockResolvedValueOnce(REFUND);
      const service = new WidgetRenderService({
        generate,
        resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
        getFallbackModel: () => 'lobsterai-server/qwen3.6-plus',
        getSystemPrompt: () => 'SYSTEM',
        shouldThink: () => false,
        repairSevereGeometry: false,
      });
      await service.handle(draw('季度营收柱状图', '修改上一张图: 否\n用户明确不满: 否\n画柱状图'));
      await service.handle(draw('季度营收柱状图', '修改上一张图: 是\n用户明确不满: 否\n修正排版'));
      expect(generate.mock.calls.map(call => call[0].thinking)).toEqual([false, false]);
    });

    // 2026-11-26 会话 5c1b705d：登录图上一版 severe 只有 2（不到「问题太多」的阈值），但漏画了
    // 节点、分支连错，关思考快速重画后更糟。按说明书核对出流程画错时，同轮重画开思考。
    test('上一版漏画节点 / 连错（流程语义问题）：severe 不多也开思考重画', async () => {
      const generate = vi.fn()
        .mockResolvedValueOnce(LOGIN_REDRAW_SVG)
        .mockResolvedValueOnce(LOGIN_CLEAN_SVG);
      const logs: string[] = [];
      const service = new WidgetRenderService({
        generate,
        resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
        getFallbackModel: () => 'lobsterai-server/qwen3.6-plus',
        getSystemPrompt: () => 'SYSTEM',
        repairSevereGeometry: false,
        log: message => logs.push(message),
      });
      await service.handle(draw('用户登录流程', LOGIN_REDRAW_BRIEF.replace('修改上一张图: 是', '修改上一张图: 否')));
      await service.handle(draw('用户登录流程', LOGIN_REDRAW_BRIEF));
      expect(generate.mock.calls.map(call => [call[0].modelRef, call[0].thinking])).toEqual([
        [FLASH, true], [FLASH, true],
      ]);
      expect(logs.some(message => /thoroughRedraw=true\(previous severe \d+\) previousFlow=\d+/.test(message))).toBe(true);
      // 出图日志带上说明书核对后的流程语义问题数。
      expect(logs.some(message => message.includes('rendered by') && / flow=\d+/.test(message))).toBe(true);
    });

    // 2026-11-27 会话 b5b5f7d0：登录图上一版 severe 只有 1–2 处、没有流程语义问题，但「是」出边
    // 直穿错误框。关思考快速重画只挪坐标、两版同一个结构。连线走向问题同样开思考重画。
    test('上一版连线穿过无关节点：severe 不多也开思考重画', async () => {
      const generate = vi.fn()
        .mockResolvedValueOnce(LOGIN_THROUGH_NODE_SVG)
        .mockResolvedValueOnce(REFUND);
      const logs: string[] = [];
      const service = new WidgetRenderService({
        generate,
        resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
        getFallbackModel: () => 'lobsterai-server/qwen3.6-plus',
        getSystemPrompt: () => 'SYSTEM',
        repairSevereGeometry: false,
        log: message => logs.push(message),
      });
      await service.handle(draw('用户登录流程', '修改上一张图: 否\n用户明确不满: 否\n画登录流程图'));
      await service.handle(draw('用户登录流程', '修改上一张图: 是\n用户明确不满: 否\n修正连线'));
      expect(generate.mock.calls.map(call => [call[0].modelRef, call[0].thinking])).toEqual([
        [FLASH, true], [FLASH, true],
      ]);
      // 没有流程语义问题，开思考只因为连线走向（previousFlow 不出现）。
      expect(logs.some(message => /thoroughRedraw=true\(previous severe 2\) previousRouting=1 /.test(message))).toBe(true);
    });

    test('几何修复按说明书核对：修复版补齐节点 / 连线才采用', async () => {
      const generate = vi.fn()
        .mockResolvedValueOnce(LOGIN_REDRAW_SVG)
        .mockResolvedValueOnce(LOGIN_REDRAW_SVG);
      const logs: string[] = [];
      const service = new WidgetRenderService({
        generate,
        resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
        getFallbackModel: () => 'lobsterai-server/qwen3.6-plus',
        getSystemPrompt: () => 'SYSTEM',
        log: message => logs.push(message),
      });
      await service.handle(draw('用户登录流程', LOGIN_REDRAW_BRIEF.replace('修改上一张图: 是', '修改上一张图: 否')));
      // 修复提示里带上说明书核对出的问题（漏画节点），修复版原样没改 → 不采用。
      expect(generate.mock.calls[1][0].input).toContain('「提示账号异常」没有画出来');
      expect(logs.some(message => message.includes('repair discarded'))).toBe(true);
    });

    test('新的用户消息里改图不受同轮重画总时限约束，也不走快速通道', async () => {
      let calls = 0;
      const generate = vi.fn().mockImplementation(async (args: { signal: AbortSignal }) => {
        calls += 1;
        if (calls === 1) return REFUND;
        if (calls === 2) return hangUntilAbort(args);
        return LOGIN;
      });
      const message = { value: 'm1' };
      const service = createBudgetService(generate, message);
      await service.handle(draw('技能选择策略看板', '修改上一张图: 否\n用户明确不满: 否\n画看板'));
      message.value = 'm2';
      const result = await service.handle(draw('技能选择策略看板', '修改上一张图: 是\n用户明确不满: 否\n加一栏'));
      // flash 开思考超时（1000ms，未被 40ms 掐断）后照常同模型关思考重来。
      expect(result).toEqual({ action: 'replace', widgetCode: LOGIN, model: FLASH });
      expect(generate.mock.calls.slice(1).map(call => call[0].thinking)).toEqual([true, false]);
    });

    // 2026-12-02 诊断包 832d2314「手机选购筛选主链路」：几何重驱带上一版重画，出图模型只交回连线，
    // 节点框与文字全没了，校验报 0 个问题、替换了有文字的上一版。
    describe('改图交回的代码丢光了上一版的文字', () => {
      test('同轮重画：不采用，退回本轮上一版', async () => {
        const generate = vi.fn()
          .mockResolvedValueOnce(PHONE_FLOW_FIRST_SVG)
          .mockResolvedValueOnce(PHONE_FLOW_WIRES_ONLY_SVG);
        const logs: string[] = [];
        const service = new WidgetRenderService({
          generate,
          resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
          getFallbackModel: () => 'lobsterai-server/qwen3.6-plus',
          getSystemPrompt: () => 'SYSTEM',
          repairSevereGeometry: false,
          log: message => logs.push(message),
        });
        const title = '手机选购筛选主链路';
        await service.handle(draw(title, PHONE_FLOW_FIRST_BRIEF));
        const result = await service.handle(draw(title, PHONE_FLOW_REDRAW_BRIEF));
        expect(result).toEqual({ action: 'replace', widgetCode: PHONE_FLOW_FIRST_SVG, model: WIDGET_RENDER_PREVIOUS_DRAFT_MODEL });
        expect(generate).toHaveBeenCalledTimes(2);
        expect(logs.some(message => message.includes('只交回了改动的部分'))).toBe(true);
      });

      test('新消息里改图：换下一个候选重画，不交付只剩连线的版本', async () => {
        const generate = vi.fn()
          .mockResolvedValueOnce(PHONE_FLOW_FIRST_SVG)
          .mockResolvedValueOnce(PHONE_FLOW_WIRES_ONLY_SVG)
          .mockResolvedValueOnce(PHONE_FLOW_FIRST_SVG);
        const message = { value: 'm1' };
        const service = new WidgetRenderService({
          generate,
          resolveSession: () => ({ sessionId: 's1', userMessageId: message.value }),
          getFallbackModel: () => 'lobsterai-server/qwen3.6-plus',
          getSystemPrompt: () => 'SYSTEM',
          repairSevereGeometry: false,
        });
        await service.handle(draw('手机选购筛选主链路', PHONE_FLOW_FIRST_BRIEF));
        message.value = 'm2';
        const result = await service.handle(draw('手机选购筛选主链路', PHONE_FLOW_REDRAW_BRIEF));
        expect(result).toEqual({ action: 'replace', widgetCode: PHONE_FLOW_FIRST_SVG, model: 'lobsterai-server/qwen3.6-plus' });
      });

      test('改图提示写明必须输出完整代码', async () => {
        const generate = vi.fn().mockResolvedValue(PHONE_FLOW_FIRST_SVG);
        const service = createService(generate);
        await service.handle(draw('手机选购筛选主链路', PHONE_FLOW_FIRST_BRIEF));
        await service.handle(draw('手机选购筛选主链路', PHONE_FLOW_REDRAW_BRIEF));
        expect(generate.mock.calls[1][0].input).toContain('必须输出修改后的完整代码');
      });
    });
  });

  test('用户中途没表达不满，计数清零，不升 pro', async () => {
    const generate = vi.fn().mockResolvedValue(SVG);
    const message = { value: 'm1' };
    const service = createService(generate, message);
    await service.handle(request('修改上一张图: 是\n用户明确不满: 是\n不对'));
    message.value = 'm2';
    await service.handle(request('修改上一张图: 是\n用户明确不满: 否\n把 B 加进去'));
    message.value = 'm3';
    await service.handle(request('修改上一张图: 是\n用户明确不满: 是\n不行'));
    expect(generate.mock.calls.every(call => call[0].modelRef === FLASH)).toBe(true);
  });

  test('已取消的请求不再尝试下一个模型', async () => {
    const controller = new AbortController();
    const generate = vi.fn().mockImplementation(async () => {
      controller.abort();
      throw new Error('aborted');
    });
    const result = await createService(generate).handle(request('画图'), controller.signal);
    expect(result.action).toBe('block');
    expect(generate).toHaveBeenCalledTimes(1);
  });

  test('纯数据图关思考、结构图开思考（shouldThink 按标题 + 说明书判）', async () => {
    const generate = vi.fn().mockResolvedValue(SVG);
    const shouldThink = vi.fn((hint: string) => !hint.includes('趋势'));
    const service = new WidgetRenderService({
      generate,
      resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
      getFallbackModel: () => null,
      getSystemPrompt: () => 'SYSTEM',
      shouldThink,
    });
    await service.handle({ sessionKey: 'k', title: '订单量趋势', widgetCode: '画折线图' });
    await service.handle({ sessionKey: 'k', title: '系统架构', widgetCode: '画架构图' });
    expect(generate.mock.calls.map(call => call[0].thinking)).toEqual([false, true]);
  });

  test('未注入 shouldThink 时默认开思考', async () => {
    const generate = vi.fn().mockResolvedValue(SVG);
    await createService(generate).handle(request('画图'));
    expect(generate.mock.calls[0][0].thinking).toBe(true);
  });

  describe('思考预算耗尽：同模型关思考重试（2026-11-22）', () => {
    const truncated = () => Object.assign(new Error('Model output was truncated'), { finishReason: 'length' });
    const make = (generate: WidgetRenderServiceDeps['generate'], extra: Partial<WidgetRenderServiceDeps> = {}) =>
      new WidgetRenderService({
        generate,
        resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
        getFallbackModel: () => 'lobsterai-server/qwen3.6-plus',
        getSystemPrompt: () => 'SYSTEM',
        repairSevereGeometry: false,
        ...extra,
      });

    test('开思考被 max_tokens 截断：同一个 flash 关思考重来，不回落 qwen', async () => {
      const generate = vi.fn().mockRejectedValueOnce(truncated()).mockResolvedValueOnce(SVG);
      const result = await make(generate).handle(request('画架构图'));
      expect(result).toEqual({ action: 'replace', widgetCode: SVG, model: FLASH });
      expect(generate.mock.calls.map(call => [call[0].modelRef, call[0].thinking])).toEqual([[FLASH, true], [FLASH, false]]);
    });

    test('开思考超时：同样关思考重试同一个模型', async () => {
      const generate = vi.fn()
        .mockImplementationOnce(({ signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        }))
        .mockResolvedValueOnce(SVG);
      const result = await make(generate, { thinkingAttemptTimeoutMs: 20 }).handle(request('画架构图'));
      expect(result).toMatchObject({ action: 'replace', model: FLASH });
      expect(generate.mock.calls.map(call => call[0].thinking)).toEqual([true, false]);
    });

    test('普通错误（如 429）不走关思考重试，直接回落到下一个模型', async () => {
      const generate = vi.fn().mockRejectedValueOnce(new Error('HTTP 429')).mockResolvedValueOnce(SVG);
      const result = await make(generate).handle(request('画架构图'));
      expect(result).toMatchObject({ action: 'replace', model: 'lobsterai-server/qwen3.6-plus' });
      expect(generate.mock.calls.map(call => call[0].modelRef)).toEqual([FLASH, 'lobsterai-server/qwen3.6-plus']);
    });

    test('本来就关思考时被截断：不重试同模型，直接回落', async () => {
      const generate = vi.fn().mockRejectedValueOnce(truncated()).mockResolvedValueOnce(SVG);
      const result = await make(generate, { shouldThink: () => false }).handle(request('画折线图'));
      expect(result).toMatchObject({ model: 'lobsterai-server/qwen3.6-plus' });
      expect(generate).toHaveBeenCalledTimes(2);
    });

    test('用户取消不触发重试', async () => {
      const controller = new AbortController();
      const generate = vi.fn().mockImplementation(async () => {
        controller.abort();
        throw truncated();
      });
      const result = await make(generate).handle(request('画架构图'), controller.signal);
      expect(result.action).toBe('block');
      expect(generate).toHaveBeenCalledTimes(1);
    });

    test('关思考重试仍失败：才回落到原模型', async () => {
      const generate = vi.fn()
        .mockRejectedValueOnce(truncated())
        .mockRejectedValueOnce(new Error('HTTP 500'))
        .mockResolvedValueOnce(SVG);
      const result = await make(generate).handle(request('画架构图'));
      expect(result).toMatchObject({ model: 'lobsterai-server/qwen3.6-plus' });
      expect(generate.mock.calls.map(call => [call[0].modelRef, call[0].thinking])).toEqual([
        [FLASH, true], [FLASH, false], ['lobsterai-server/qwen3.6-plus', true],
      ]);
    });
  });

  describe('出图后 severe 几何问题：内部关思考修复一次', () => {
    // 文字 x=500 超出 viewBox 宽 200：text-outside-viewbox（severe）。
    const BAD = '<svg viewBox="0 0 200 100"><text x="500" y="20" style="font-size:13px">很长很长的文字</text></svg>';
    const GOOD = '<svg viewBox="0 0 200 100"><text x="20" y="20" style="font-size:13px">正常</text></svg>';
    const make = (generate: WidgetRenderServiceDeps['generate'], extra: Partial<WidgetRenderServiceDeps> = {}) =>
      new WidgetRenderService({
        generate,
        resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
        getFallbackModel: () => null,
        getSystemPrompt: () => 'SYSTEM',
        ...extra,
      });

    test('有 severe：带具体问题和上一版代码让同一个模型关思考修一次，用修好的版本', async () => {
      const generate = vi.fn().mockResolvedValueOnce(BAD).mockResolvedValueOnce(GOOD);
      const result = await make(generate).handle(request('画图'));
      expect(result).toEqual({ action: 'replace', widgetCode: GOOD, model: FLASH });
      expect(generate).toHaveBeenCalledTimes(2);
      expect(generate.mock.calls[1][0]).toMatchObject({ modelRef: FLASH, thinking: false });
      expect(generate.mock.calls[1][0].input).toContain('几何问题');
      expect(generate.mock.calls[1][0].input).toContain('很长很长的文字');
    });

    test('修复清单与说明书分段：程序给的坐标不被「说明书坐标一律忽略」抹掉（2026-11-25 诊断包 d5fafb2c）', async () => {
      const generate = vi.fn().mockResolvedValueOnce(BAD).mockResolvedValueOnce(GOOD);
      await make(generate).handle(request('画图'));
      const input: string = generate.mock.calls[1][0].input;
      const briefStart = input.indexOf('# 绘图说明书');
      const repairStart = input.indexOf('# 上一版的几何问题');
      expect(briefStart).toBeGreaterThanOrEqual(0);
      expect(repairStart).toBeGreaterThan(briefStart);
      // 说明书段（到下一个一级标题为止）里不含修复清单。
      const briefSection = input.slice(briefStart, input.indexOf('\n\n# ', briefStart + 1));
      expect(briefSection).not.toContain('很长很长的文字');
      expect(input.slice(repairStart)).toContain('很长很长的文字');
      expect(input.slice(repairStart)).toContain('不受上面「说明书坐标一律忽略」的约束');
    });

    test('没有 severe：不触发修复', async () => {
      const generate = vi.fn().mockResolvedValue(GOOD);
      await make(generate).handle(request('画图'));
      expect(generate).toHaveBeenCalledTimes(1);
    });

    test('修完 severe 没有变少：丢弃修复，保留原图', async () => {
      const generate = vi.fn().mockResolvedValue(BAD);
      const result = await make(generate).handle(request('画图'));
      expect(result).toMatchObject({ action: 'replace', widgetCode: BAD });
      expect(generate).toHaveBeenCalledTimes(2);
    });

    test('修复版 severe 变少但数据仍偏离坐标轴、偏轴处没变少：丢弃修复（2026-11-25 双轴图 10→8 被采用）', async () => {
      // 单轴柱状图（widgetDualAxisFix 不处理）：0–4 刻度，3.1 的柱顶画在 2.5 处 → 偏轴；
      // 原图另有一处字出画布，修复版只修好了字，柱仍偏轴。
      const chart = (extra: string) => '<svg viewBox="0 0 400 300" data-chart="bar">'
        + ['4', '3', '2', '1', '0'].map((v, i) => `<text x="52" y="${44 + i * 60}" text-anchor="end" font-size="12">${v}</text>`).join('')
        + '<rect x="100" y="90" width="40" height="150" data-x="Q1" data-y="3.1亿" data-series="营收" data-axis="left"/>'
        + '<rect x="200" y="120" width="40" height="120" data-x="Q2" data-y="2亿" data-series="营收" data-axis="left"/>'
        + `${extra}</svg>`;
      const before = chart('<text x="500" y="20" style="font-size:13px">很长很长的文字</text>');
      const after = chart('');
      const generate = vi.fn().mockResolvedValueOnce(before).mockResolvedValueOnce(after);
      const log = vi.fn();
      const result = await make(generate, { log }).handle(request('画图'));
      expect(generate).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({ action: 'replace' });
      expect((result as { widgetCode: string }).widgetCode).toContain('很长很长的文字');
      expect(log.mock.calls.some(([message]) => String(message).includes('data off axis'))).toBe(true);
    });

    describe('修复版坐标轴校验（2026-11-26 诊断包 72900738 连续 8 天评分）', () => {
      const SCORES = [6.0, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7];
      const BASE_TICKS: Array<[number, string]> = [[344, '5.8'], [269, '6.0'], [194, '6.2'], [119, '6.4'], [44, '6.6']];
      const onScale = (v: number) => Math.round((339.8 - (v - 5.8) * 375) * 10) / 10;
      const scoreSvg = (ticks: Array<[number, string]>, cy: (v: number) => number) =>
        '<svg viewBox="0 0 680 400" data-chart="line" data-plot="60 40 640 340">'
        + ticks.map(([y, v]) => `<text x="52" y="${y}" text-anchor="end" font-size="12">${v}</text>`).join('')
        + SCORES.map((v, i) => `<circle cx="${96 + i * 78}" cy="${cy(v)}" r="3" data-x="第${i + 1}天" data-y="${v.toFixed(1)}"/>`).join('')
        + '</svg>';
      /** 首版 cv_407：刻度 5.8–6.6、点按 5.9–6.7 算。 */
      const FIRST = scoreSvg(BASE_TICKS, v => onScale(v - 0.1));

      test('修复版补了写错位置的刻度、末点跑出绘图区：丢弃修复，保留原图', async () => {
        const repaired = scoreSvg([...BASE_TICKS, [24, '6.8']], onScale);
        const generate = vi.fn().mockResolvedValueOnce(FIRST).mockResolvedValueOnce(repaired);
        const log = vi.fn();
        const result = await make(generate, { log }).handle(request('画图'));
        expect(generate).toHaveBeenCalledTimes(2);
        expect((result as { widgetCode: string }).widgetCode).not.toContain('>6.8<');
        expect(log.mock.calls.some(([message]) => /repair discarded.*(introduced axis issues|data off axis)/.test(String(message)))).toBe(true);
      });

      test('修复版刻度不等距、比例尺核对不了：不当成「0 个问题」采用', async () => {
        const uneven: Array<[number, string]> = [[344, '5.8'], [300, '6.0'], [194, '6.2'], [150, '6.4'], [44, '6.6'], [20, '6.8']];
        const repaired = scoreSvg(uneven, v => 40 + (6.8 - v) * 250);
        const generate = vi.fn().mockResolvedValueOnce(FIRST).mockResolvedValueOnce(repaired);
        const log = vi.fn();
        const result = await make(generate, { log }).handle(request('画图'));
        expect((result as { widgetCode: string }).widgetCode).not.toContain('>6.8<');
        expect(log.mock.calls.some(([message]) => String(message).includes('repair discarded'))).toBe(true);
      });

      test('修复版刻度 5.8–6.8 等距、点全对：采用修复', async () => {
        const ticks: Array<[number, string]> = [[344, '5.8'], [284, '6.0'], [224, '6.2'], [164, '6.4'], [104, '6.6'], [44, '6.8']];
        const repaired = scoreSvg(ticks, v => Math.round((339.8 - (v - 5.8) * 300) * 10) / 10);
        const generate = vi.fn().mockResolvedValueOnce(FIRST).mockResolvedValueOnce(repaired);
        const result = await make(generate).handle(request('画图'));
        expect((result as { widgetCode: string }).widgetCode).toContain('>6.8<');
      });

      test('首版带网格线：程序直接重写刻度、重算点位，不再调模型修复', async () => {
        const grid = [340, 265, 190, 115, 40].map(y => `<line x1="60" y1="${y}" x2="640" y2="${y}" stroke="var(--border)" stroke-dasharray="4"/>`).join('');
        const first = FIRST.replace('data-plot="60 40 640 340">', `data-plot="60 40 640 340">${grid}`);
        const generate = vi.fn().mockResolvedValue(first);
        const log = vi.fn();
        const result = await make(generate, { log }).handle(request('画图'));
        expect(generate).toHaveBeenCalledTimes(1);
        const code = (result as { widgetCode: string }).widgetCode;
        expect(code).toContain('<text x="52" y="44" text-anchor="end" font-size="12">6.8</text>');
        expect(code).toContain('cy="340" r="3" data-x="第1天"');
        expect(code).toContain('cy="77.5" r="3" data-x="第8天"');
        expect(log.mock.calls.some(([message]) => /line axis fixed [1-9]/.test(String(message)))).toBe(true);
      });
    });

    // 2026-11-26 诊断包 b765184e：现场图点没写 data-x / data-y、刻度只到 6.5、末两点冲出绘图区。
    test('现场 cv_988：程序补标注 + 重算刻度点位，不再调模型修复', async () => {
      const generate = vi.fn().mockResolvedValue(SCORE_FIELD_SVG);
      const log = vi.fn();
      const result = await make(generate, { log }).handle({ ...request(SCORE_FIELD_BRIEF), title: '连续8天评分趋势' });
      expect(generate).toHaveBeenCalledTimes(1);
      const code = (result as { widgetCode: string }).widgetCode;
      expect(code).toContain('data-x="第8天" data-y="6.7"');
      expect(code).not.toMatch(/cy="-/);
      expect(log.mock.calls.some(([message]) => /line annotated [1-9].*line axis fixed [1-9].*severe=0/.test(String(message)))).toBe(true);
    });

    test('修复请求失败：保留原图，不拖垮出图', async () => {
      const generate = vi.fn().mockResolvedValueOnce(BAD).mockRejectedValueOnce(new Error('HTTP 503'));
      const result = await make(generate).handle(request('画图'));
      expect(result).toMatchObject({ action: 'replace', widgetCode: BAD, model: FLASH });
    });

    test('repairSevereGeometry=false 时完全不修复', async () => {
      const generate = vi.fn().mockResolvedValue(BAD);
      await make(generate, { repairSevereGeometry: false }).handle(request('画图'));
      expect(generate).toHaveBeenCalledTimes(1);
    });

    test('修复只做一次，不循环', async () => {
      const generate = vi.fn().mockResolvedValue(BAD);
      await make(generate).handle(request('画图'));
      expect(generate.mock.calls.length).toBe(2);
    });
  });

  test('出图结果里写坏的文字 style 声明被程序修好（2026-11-23 Transformer 图文字偏右）', async () => {
    const BROKEN = '<svg viewBox="0 0 200 100"><g style="font-size:13px;text-anchor="middle" transform="translate(0 0)"><text x="100" y="50">居中</text></g></svg>';
    const generate = vi.fn().mockResolvedValue(BROKEN);
    const result = await createService(generate).handle(request('画图'));
    expect(result.action).toBe('replace');
    const code = (result as { widgetCode: string }).widgetCode;
    expect(code).toContain('text-anchor:middle" transform=');
    expect(code).not.toContain('text-anchor="middle"');
  });

  test('出图结果里柱高与刻度比例尺不一致被程序校正（2026-11-24 四季度营收柱状图）', async () => {
    const BAR = [
      '<svg viewBox="0 0 680 380" data-chart="bar">',
      ...[['4', 40], ['3', 110], ['2', 180], ['1', 250], ['0', 320]]
        .map(([v, y]) => `<text x="52" y="${y}" text-anchor="end">${v}</text>`),
      '<rect x="100" y="251.4" width="72" height="68.6" data-x="Q1" data-y="1.2亿"/>',
      '<rect x="520" y="142.9" width="72" height="177.1" data-x="Q4" data-y="3.1亿"/>',
      '</svg>',
    ].join('');
    const generate = vi.fn().mockResolvedValue(BAR);
    const result = await createService(generate).handle(request('画柱状图'));
    const code = (result as { widgetCode: string }).widgetCode;
    expect(code).toContain('<rect x="100" y="236" width="72" height="84"');
    expect(code).toContain('<rect x="520" y="103" width="72" height="217"');
  });

  test('折线画成贝塞尔曲线、点不在线上：程序按圆心改成直线折线（2026-11-25 诊断包 b145af0f）', async () => {
    const LINE = [
      '<svg viewBox="0 0 680 380" data-chart="line" data-plot="60 60 640 320">',
      '<path d="M100,276 C150,200 250,300 300,224" fill="none" stroke="var(--accent-fill)"/>',
      '<circle cx="100" cy="276" r="3" data-x="1月" data-y="3.1%"/>',
      '<circle cx="200" cy="250" r="3" data-x="2月" data-y="3.2%"/>',
      '<circle cx="300" cy="224" r="3" data-x="3月" data-y="3.4%"/>',
      '</svg>',
    ].join('');
    const brief = (extra: string) => `修改上一张图: 否\n用户明确不满: 否\n图型：折线图\n${extra}`;
    const run = async (text: string) => {
      const result = await createService(vi.fn().mockResolvedValue(LINE)).handle(request(text));
      return (result as { widgetCode: string }).widgetCode;
    };
    // 说明书写了「平滑」也改直：这条曲线没经过 2 月的点。
    for (const text of [brief(''), brief('- 用平滑折线连接各数据点')]) {
      const code = await run(text);
      expect(code).toContain('d="M100,276 L200,250 L300,224"');
      expect(code).not.toMatch(/d="M100,276 C/);
    }
  });

  test('单折线图只给末点写了标签：程序补齐其余点的数值标签（2026-11-25 连续 8 天评分）', async () => {
    const LINE = [
      '<svg viewBox="0 0 680 380" data-chart="line" data-plot="60 60 640 320">',
      '<polyline points="100,276 200,250 300,224" style="fill:none"/>',
      '<circle cx="100" cy="276" r="3" data-x="11/18" data-y="6.0"/>',
      '<circle cx="200" cy="250" r="3" data-x="11/19" data-y="6.1"/>',
      '<circle cx="300" cy="224" r="4" data-x="11/20" data-y="6.2"/>',
      '<text x="300" y="214" text-anchor="middle" style="font-size:12px">6.2</text>',
      '</svg>',
    ].join('');
    const log = vi.fn();
    const service = new WidgetRenderService({
      generate: vi.fn().mockResolvedValue(LINE),
      resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
      getFallbackModel: () => null,
      getSystemPrompt: () => 'SYSTEM',
      log,
    });
    const result = await service.handle(request('画折线图'));
    const code = (result as { widgetCode: string }).widgetCode;
    expect(code).toContain('>6.0</text>');
    expect(code).toContain('>6.1</text>');
    expect(code.match(/>6\.2<\/text>/g)).toHaveLength(1);
    expect(log.mock.calls.some(([line]) => String(line).includes('line labels added 2'))).toBe(true);
  });
});

describe('droppedAllPreviousText', () => {
  test('上一版有文字、新版一个字都没有才算丢光', () => {
    expect(droppedAllPreviousText(PHONE_FLOW_FIRST_SVG, PHONE_FLOW_WIRES_ONLY_SVG)).toBe(true);
    expect(droppedAllPreviousText(PHONE_FLOW_FIRST_SVG, PHONE_FLOW_FIRST_SVG)).toBe(false);
    // 上一版本来就没什么文字（如纯图形）：不拦。
    expect(droppedAllPreviousText(SVG, PHONE_FLOW_WIRES_ONLY_SVG)).toBe(false);
    // <style> / <script> / <title> 里的内容不算可见文字。
    expect(droppedAllPreviousText(
      PHONE_FLOW_FIRST_SVG,
      '<svg><title>手机选购筛选</title><style>.a{fill:red}</style><path d="M0,0 L1,1"/></svg>',
    )).toBe(true);
    // 数据图（数值挂在 data-x / data-y 上）不在这里拦。
    expect(droppedAllPreviousText(PHONE_FLOW_FIRST_SVG, '<svg data-chart="pie"><circle data-x="A" data-y="1"/></svg>')).toBe(false);
  });
});

describe('WidgetRenderService 用户点名的颜色不被统一改色抹掉（2026-11-25 诊断包 79739252）', () => {
  const bars = (fillA: string, fillB: string, b = '80') => [
    '<svg viewBox="0 0 680 300" data-chart="bar" data-plot="60 40 640 260">',
    ...[['120', 40], ['90', 95], ['60', 150], ['30', 205], ['0', 260]]
      .map(([v, y]) => `<text x="52" y="${y}" text-anchor="end">${v}</text>`),
    `<rect x="205" y="76.7" width="90" height="183.3" rx="5" style="fill:${fillA}" data-x="产品 A" data-y="100万件"/>`,
    `<rect x="405" y="${(260 - Number(b) * 220 / 120).toFixed(1)}" width="90" height="${(Number(b) * 220 / 120).toFixed(1)}" rx="5" style="fill:${fillB}" data-x="产品 B" data-y="${b}万件"/>`,
    '</svg>',
  ].join('');
  const DEEP_A = 'color-mix(in srgb, var(--accent-fill) 70%, var(--text-strong))';
  const DEEP_B = 'color-mix(in srgb, var(--accent-fill) 45%, var(--text-strong))';
  const title = '产品 A、B 销量对比（万件）';
  const draw = (widgetCode: string) => ({ sessionKey: 'k', title, widgetCode });

  test('「柱子颜色改深一点」：保留出图模型加深后的颜色；之后改数据时出图模型画回默认色，程序按上一版带回加深色', async () => {
    // 2026-11-25 dev 复现（会话 cffb914f）：第 3 轮说明书只写「B 改为 95」，出图模型按设计规范
    // 画回 80% / 45% 默认配色，第 2 轮加深的颜色丢了。
    const DEFAULT_A = 'color-mix(in srgb, var(--accent-fill) 80%, var(--card))';
    const DEFAULT_B = 'color-mix(in srgb, var(--accent-fill) 45%, var(--card))';
    const generate = vi.fn()
      .mockResolvedValueOnce(bars('var(--accent-fill)', DEFAULT_B))
      .mockResolvedValueOnce(bars(DEEP_A, DEEP_B))
      .mockResolvedValueOnce(bars(DEFAULT_A, DEFAULT_B, '95'));
    const message = { value: 'm1' };
    const log = vi.fn();
    const service = new WidgetRenderService({
      generate,
      resolveSession: () => ({ sessionId: 's1', userMessageId: message.value }),
      getFallbackModel: () => null,
      getSystemPrompt: () => 'SYSTEM',
      log,
    });
    await service.handle(draw('修改上一张图: 否\n用户明确不满: 否\n柱状图：A 100、B 80'));
    message.value = 'm2';
    const deepened = await service.handle(draw('修改上一张图: 是\n用户明确不满: 否\n用户原话：「把 A、B 的柱子颜色改深一点」'));
    const deepCode = (deepened as { widgetCode: string }).widgetCode;
    expect(deepCode).toContain(`fill:${DEEP_A}`);
    expect(deepCode).toContain(`fill:${DEEP_B}`);
    expect(generate.mock.calls[1][0].input).toContain('保持原有色相');
    message.value = 'm3';
    const updated = await service.handle(draw('修改上一张图: 是\n用户明确不满: 否\n改动：产品 B 数值改为 95，柱顶数值重新显示'));
    const updatedCode = (updated as { widgetCode: string }).widgetCode;
    expect(generate.mock.calls[2][0].input).toContain('说明书没提颜色时，每个数据元素沿用上一版的颜色');
    expect(updatedCode).toContain(`fill:${DEEP_A}`);
    expect(updatedCode).toContain(`fill:${DEEP_B}`);
    expect(updatedCode).toContain('data-y="95万件"');
    expect(log.mock.calls.some(([line]) => String(line).includes('chart colors fixed carry(2)'))).toBe(true);
  });

  test('首次出图：模型按规范写的配色保留，只给没写颜色的元素补色（2026-12-03 色板交给规范）', async () => {
    // 色板从「程序常量」搬进 resources/widget-guidelines 后，覆盖式改色会把模型画对的
    // 配色抹回默认（诊断包 79739252 的机制）。默认只补缺失。
    const generate = vi.fn().mockResolvedValue(bars(
      'color-mix(in srgb, var(--viz-blue-500) 80%, var(--viz-bg-primary))',
      'var(--viz-red-500)',
    ));
    const result = await createService(generate).handle(draw('修改上一张图: 否\n用户明确不满: 否\n柱状图：A 100、B 80'));
    const code = (result as { widgetCode: string }).widgetCode;
    // 模型写的颜色原样保留。
    expect(code).toContain('fill:var(--viz-red-500)');
    expect(code).toContain('fill:color-mix(in srgb, var(--viz-blue-500) 80%, var(--viz-bg-primary))');
  });

  test('设置 unifyColorsByDefault 时退回旧行为：按规范统一改色（灰度回退）', async () => {
    const generate = vi.fn().mockResolvedValue(bars('var(--accent-fill)', 'var(--muted)'));
    const service = new WidgetRenderService({
      generate,
      resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
      getFallbackModel: () => null,
      getSystemPrompt: () => 'SYSTEM',
      unifyColorsByDefault: true,
    });
    const code = (await service.handle(draw('修改上一张图: 否\n用户明确不满: 否\n柱状图：A 100、B 80')) as { widgetCode: string }).widgetCode;
    expect(code).not.toContain('fill:var(--muted)');
    expect(code).toContain('color-mix(in srgb, var(--accent-fill) 80%, var(--card))');
  });

  test('模型没写颜色时仍按规范补齐', async () => {
    const noFill = '<svg viewBox="0 0 680 300" data-chart="bar" data-plot="60 40 640 260">'
      + '<rect x="205" y="76.7" width="90" height="183.3" rx="5" data-x="产品 A" data-y="100万件"/>'
      + '<rect x="405" y="86.7" width="90" height="173.3" rx="5" data-x="产品 B" data-y="95万件"/>'
      + '</svg>';
    const result = await createService(vi.fn().mockResolvedValue(noFill))
      .handle(draw('修改上一张图: 否\n用户明确不满: 否\n柱状图：A 100、B 95'));
    const code = (result as { widgetCode: string }).widgetCode;
    expect(code).toContain('fill:color-mix(in srgb, var(--accent-fill) 80%, var(--card))');
  });

  test('用户定的配色只沿用到同图型：改成饼图仍按饼图规范统一改色', async () => {
    const pie = '<svg viewBox="0 0 400 300" data-chart="pie">'
      + '<circle cx="200" cy="150" r="80" stroke-dasharray="10 90" style="fill:none;stroke:var(--accent-fill)" data-x="产品 A" data-y="100"/>'
      + '<circle cx="200" cy="150" r="80" stroke-dasharray="10 90" style="fill:none;stroke:var(--accent-fill)" data-x="产品 B" data-y="80"/>'
      + '</svg>';
    const generate = vi.fn()
      .mockResolvedValueOnce(bars(DEEP_A, DEEP_B))
      .mockResolvedValueOnce(pie);
    const message = { value: 'm1' };
    const service = createService(generate, message);
    await service.handle(draw('修改上一张图: 是\n用户明确不满: 否\n柱子颜色改深一点'));
    message.value = 'm2';
    const result = await service.handle(draw('修改上一张图: 是\n用户明确不满: 否\n改成饼图'));
    expect((result as { widgetCode: string }).widgetCode).toContain('stroke:var(--ok)');
  });
});

describe('WidgetRenderService 说明书里的尺寸不覆盖设计规范（2026-11-25 会话 cf018a82）', () => {
  test('出图输入声明：说明书写的 viewBox / 坐标 / 字号一律忽略，宽度上限 680', async () => {
    const generate = vi.fn().mockResolvedValue(`\`\`\`svg\n${SVG}\n\`\`\``);
    await createService(generate).handle(request('修改上一张图: 否\n用户明确不满: 否\n组织架构图，viewBox 宽度至少 2800px，字号 12-13px'));
    const input: string = generate.mock.calls[0][0].input;
    expect(input).toContain('一律忽略，按设计规范排版');
    expect(input).toContain('viewBox 宽不超过 680');
    expect(input).toContain('不要加宽画布或缩小字号');
  });
});

describe('WidgetRenderService 每轮出图张数上限（2026-11-25 用户要求）', () => {
  const brief = '修改上一张图: 否\n用户明确不满: 否\n画流程图';

  test('同一条用户消息第 5 张新图被拦，不调用出图模型；主模型直接写代码也计数', async () => {
    const generate = vi.fn().mockResolvedValue(`\`\`\`svg\n${SVG}\n\`\`\``);
    const service = createService(generate);
    for (const title of ['A', 'B', 'C']) {
      expect((await service.handle({ ...request(brief), title })).action).toBe('replace');
    }
    expect((await service.handle({ ...request(SVG), title: 'D' })).action).toBe('passthrough');
    const blocked = await service.handle({ ...request(brief), title: 'E' });
    expect(blocked).toMatchObject({ action: 'block' });
    expect(blocked.action === 'block' && blocked.reason).toContain('本轮已画满 4 张图');
    expect(generate).toHaveBeenCalledTimes(3);
  });

  test('几何重驱重画同标题不被拦；用户要求多图时放行', async () => {
    const generate = vi.fn().mockResolvedValue(`\`\`\`svg\n${SVG}\n\`\`\``);
    const service = createService(generate);
    for (const title of ['A', 'B', 'C', 'D']) await service.handle({ ...request(brief), title });
    const redraw = await service.handle({ ...request('修改上一张图: 是\n用户明确不满: 否\n修正重叠'), title: 'B' });
    expect(redraw.action).toBe('replace');
    const more = await service.handle({
      ...request('修改上一张图: 否\n用户明确不满: 否\n用户要求多图: 是\n画第五张'),
      title: 'E',
    });
    expect(more.action).toBe('replace');
  });
});

describe('WidgetRenderService 结构图流程语义（2026-11-26 诊断包 fef1484c）', () => {
  const QWEN = 'lobsterai-server/qwen3.6-plus';
  const BRIEF = '修改上一张图: 否\n用户明确不满: 否\n图型：流程图\n- 输入密码 → 密码正确？→ 是/否';
  const flowRequest = (brief: string) => ({ sessionKey: 'k', title: '登录流程图', widgetCode: brief });
  // 菱形「密码正确？」没有入边（输入密码与它之间没画线）：decision-branch-missing（severe）。
  const NO_IN_EDGE = '<svg viewBox="0 0 520 260">'
    + '<rect x="20" y="30" width="100" height="44" rx="8"/><polygon points="220,20 280,52 220,84 160,52"/>'
    + '<rect x="340" y="30" width="100" height="44" rx="8"/><rect x="170" y="160" width="100" height="44" rx="8"/>'
    + '<g style="fill:none;stroke:#999" marker-end="url(#arrow)">'
    + '<line x1="280" y1="52" x2="340" y2="52"/><line x1="220" y1="84" x2="220" y2="160"/></g>'
    + '<g text-anchor="middle" dominant-baseline="central"><text x="70" y="52">输入密码</text>'
    + '<text x="220" y="52">密码正确？</text><text x="390" y="52">进入首页</text><text x="220" y="182">提示错误</text></g>'
    + '<g text-anchor="middle" dominant-baseline="central" style="font-size:12px">'
    + '<text x="310" y="32">是</text><text x="236" y="122" text-anchor="start">否</text></g></svg>';
  const FIXED = NO_IN_EDGE.replace('<line x1="280"', '<line x1="120" y1="52" x2="160" y2="52"/><line x1="280"');
  const FIXED_OUTPUT = fixWidgetDecisionBranchStyles(FIXED).code;
  // 修复版：入边仍然没画，但多出一处文字越界被模型「修好」—— severe 总数持平、语义没好转。
  const NO_IN_EDGE_WITH_OVERFLOW = NO_IN_EDGE.replace('</svg>', '<text x="600" y="20">多余</text></svg>');
  const NO_IN_EDGE_WITH_OVERFLOW_OUTPUT = fixWidgetDecisionBranchStyles(NO_IN_EDGE_WITH_OVERFLOW).code;

  const make = (generate: WidgetRenderServiceDeps['generate'], extra: Partial<WidgetRenderServiceDeps> = {}) =>
    new WidgetRenderService({
      generate,
      resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
      getFallbackModel: () => QWEN,
      getSystemPrompt: () => 'SYSTEM',
      ...extra,
    });

  test('出图后判定缺入边：交给修复；修复版补上入边就采用', async () => {
    const generate = vi.fn().mockResolvedValueOnce(NO_IN_EDGE).mockResolvedValueOnce(FIXED);
    const result = await make(generate).handle(flowRequest(BRIEF));
    expect(result).toMatchObject({ action: 'replace', widgetCode: FIXED_OUTPUT });
    expect(generate.mock.calls[1][0].input).toContain('没有入边');
  });

  test('修复版 severe 变少但流程语义问题没减少：不采用', async () => {
    const generate = vi.fn().mockResolvedValueOnce(NO_IN_EDGE_WITH_OVERFLOW).mockResolvedValueOnce(NO_IN_EDGE);
    const logs: string[] = [];
    const result = await make(generate, { log: message => logs.push(message) }).handle(flowRequest(BRIEF));
    expect(result).toMatchObject({ action: 'replace', widgetCode: NO_IN_EDGE_WITH_OVERFLOW_OUTPUT });
    expect(logs.some(message => message.includes('flow semantics 1->1'))).toBe(true);
  });

  test('判定数超预算的流程图说明书：不调出图模型，直接退回主模型', async () => {
    const generate = vi.fn();
    const brief = `${BRIEF}\n- 是 → 账号正常？→ 是/否\n- 是 → 首次登录？→ 是/否\n- 是 → 风控通过？→ 是/否`;
    const result = await make(generate).handle(flowRequest(brief));
    expect(result.action).toBe('block');
    expect(result.action === 'block' && result.reason).toContain('4 个判定');
    expect(generate).not.toHaveBeenCalled();
  });

  describe('结构图思考超时：同模型关思考重画，几何修复兜底（2026-11-26 诊断包 d7c2e1c6）', () => {
    const truncated = () => Object.assign(new Error('Model output was truncated'), { finishReason: 'length' });

    test('flash 开思考超时 → flash 关思考，不换 qwen 开思考', async () => {
      const generate = vi.fn().mockRejectedValueOnce(truncated()).mockResolvedValueOnce(FIXED);
      const result = await make(generate).handle(flowRequest(BRIEF));
      expect(result).toMatchObject({ action: 'replace', model: FLASH });
      expect(generate.mock.calls.map(call => [call[0].modelRef, call[0].thinking])).toEqual([
        [FLASH, true], [FLASH, false],
      ]);
    });

    test('flash 关思考画出缺入边：交给修复，修复版补上就采用', async () => {
      const generate = vi.fn()
        .mockRejectedValueOnce(truncated())
        .mockResolvedValueOnce(NO_IN_EDGE)
        .mockResolvedValueOnce(FIXED);
      const result = await make(generate).handle(flowRequest(BRIEF));
      expect(result).toMatchObject({ action: 'replace', widgetCode: FIXED_OUTPUT, model: FLASH });
    });

    test('flash 两轮都失败：才回落 qwen', async () => {
      const generate = vi.fn()
        .mockRejectedValueOnce(truncated())
        .mockRejectedValueOnce(new Error('HTTP 500'))
        .mockResolvedValueOnce(FIXED);
      const result = await make(generate, { repairSevereGeometry: false }).handle(flowRequest(BRIEF));
      expect(result).toMatchObject({ action: 'replace', model: QWEN });
      expect(generate.mock.calls.map(call => [call[0].modelRef, call[0].thinking])).toEqual([
        [FLASH, true], [FLASH, false], [QWEN, true],
      ]);
    });
  });

  test('回落到 qwen 出图后，几何修复仍交给 flash 关思考（2026-11-26 诊断包 d7c2e1c6 qwen 修复 60 秒超时）', async () => {
    const generate = vi.fn()
      .mockRejectedValueOnce(new Error('HTTP 429'))
      .mockResolvedValueOnce(NO_IN_EDGE)
      .mockResolvedValueOnce(FIXED);
    const result = await make(generate).handle(flowRequest(BRIEF));
    expect(result).toMatchObject({ action: 'replace', widgetCode: FIXED_OUTPUT, model: QWEN });
    expect(generate.mock.calls.map(call => [call[0].modelRef, call[0].thinking])).toEqual([
      [FLASH, true], [QWEN, true], [FLASH, false],
    ]);
  });
});

describe('WidgetRenderService 出图总时限（2026-11-26 诊断包 d7c2e1c6 一次出图 645 秒）', () => {
  const hangUntilAbort = ({ signal }: { signal: AbortSignal }) => new Promise<string>((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
  });
  const BAD = '<svg viewBox="0 0 200 100"><text x="500" y="20" style="font-size:13px">很长很长的文字</text></svg>';
  const make = (generate: WidgetRenderServiceDeps['generate'], renderBudgetMs: number) => new WidgetRenderService({
    generate,
    resolveSession: () => ({ sessionId: 's1', userMessageId: 'm1' }),
    getFallbackModel: () => 'lobsterai-server/qwen3.6-plus',
    getSystemPrompt: () => 'SYSTEM',
    attemptTimeoutMs: 1_000,
    thinkingAttemptTimeoutMs: 1_000,
    renderBudgetMs,
  });

  test('总时限用完：不再试后续候选，block 并写明超时', async () => {
    const generate = vi.fn().mockImplementation(hangUntilAbort);
    const startedAt = Date.now();
    const result = await make(generate, 40).handle(request('画架构图'));
    expect(result.action).toBe('block');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(Date.now() - startedAt).toBeLessThan(900);
    const reason = (result as { reason: string }).reason;
    expect(reason).toContain('出图总时限');
    expect(reason).toContain('不是出图服务不可用');
  });

  test('总时限所剩无几：跳过几何修复，交付原图', async () => {
    const generate = vi.fn().mockResolvedValue(BAD);
    const result = await make(generate, 3_000).handle(request('画图'));
    expect(result).toMatchObject({ action: 'replace', widgetCode: BAD, model: FLASH });
    expect(generate).toHaveBeenCalledTimes(1);
  });
});

// 2026-11-27 会话 6b3aed25：泳道归属没写进说明书时出图模型按版式就近摆，「修改采购单」进了部门主管泳道。
describe('WidgetRenderService 泳道图说明书必须写明节点归属', () => {
  const NARRATIVE = [
    '修改上一张图: 否',
    '用户明确不满: 否',
    '图型：泳道图',
    '泳道：客户、客服、仓储',
    '1. 客户 → 提交退货申请',
    '2. 客服 → 审核退货信息 → 判定菱形：审核通过？',
    '   - 否 → 通知客户驳回原因 → 流程结束',
    '3. 客户 → 寄回商品',
  ].join('\n');

  test('没写归属：先退回一次（不出图）；同一张图再交一次就放行，不来回退', async () => {
    const generate = vi.fn().mockResolvedValue(SVG);
    const service = createService(generate);
    const first = await service.handle({ ...request(NARRATIVE), title: '退货流程泳道图' });
    expect(first).toMatchObject({ action: 'block' });
    expect(first.action === 'block' && first.reason).toContain('没有写明每个节点属于哪条泳道');
    expect(generate).not.toHaveBeenCalled();
    const second = await service.handle({ ...request(NARRATIVE), title: '退货流程泳道图' });
    expect(second).toMatchObject({ action: 'replace' });
  });

  test('按泳道分组写全了：直接出图', async () => {
    const generate = vi.fn().mockResolvedValue(SVG);
    const brief = [
      '修改上一张图: 否',
      '用户明确不满: 否',
      '图型：泳道图',
      '泳道：客户、客服',
      '- 客户泳道：「提交退货申请」',
      '- 客服泳道：「审核退货信息」',
      '- 提交退货申请 → 审核退货信息',
    ].join('\n');
    expect(await createService(generate).handle({ ...request(brief), title: '退货流程泳道图' })).toMatchObject({ action: 'replace' });
  });
});
