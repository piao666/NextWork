import { describe, expect, test, vi } from 'vitest';

import { DEVICE_STATE_BRIEF, DEVICE_STATE_SVG } from './widgetDeviceState.test.helpers';
import { WidgetRenderService, type WidgetRenderServiceDeps } from './widgetRenderService';

const createService = (generate: WidgetRenderServiceDeps['generate']) => new WidgetRenderService({
  generate,
  resolveSession: () => ({ sessionId: 'device', userMessageId: 'message' }),
  getFallbackModel: () => null,
  getSystemPrompt: () => 'SYSTEM',
});

const request = (brief: string) => ({
  sessionKey: 'agent:main:lobsterai:device',
  title: '设备状态机',
  widgetCode: '修改上一张图: 否\n用户明确不满: 否\n' + brief,
});

const CORRECT_SVG = `<svg viewBox="0 0 600 120">
  <defs><marker id="arrow"/></defs>
  <rect x="20" y="40" width="100" height="44" rx="8"/>
  <text x="70" y="62" text-anchor="middle" dominant-baseline="central">暂停</text>
  <rect x="240" y="40" width="100" height="44" rx="8"/>
  <text x="290" y="62" text-anchor="middle" dominant-baseline="central">空闲</text>
  <rect x="460" y="40" width="100" height="44" rx="8"/>
  <text x="510" y="62" text-anchor="middle" dominant-baseline="central">离线</text>
  <g fill="none" stroke="blue" marker-end="url(#arrow)">
    <line x1="120" y1="62" x2="240" y2="62"/>
    <line x1="340" y1="62" x2="460" y2="62"/>
  </g>
  <text x="180" y="36" text-anchor="middle">取消任务</text>
  <text x="400" y="36" text-anchor="middle">停机下线</text>
</svg>`;
const WRONG_SVG = CORRECT_SVG.replace('x2="240" y2="62"', 'x2="460" y2="62"');

describe('state machine automatic repair', () => {
  test('captured colon-style brief supplies wrong targets, overlaps and arrow entry to repair', async () => {
    const generate = vi.fn().mockResolvedValue(DEVICE_STATE_SVG);
    await createService(generate).handle(request(DEVICE_STATE_BRIEF));
    expect(generate).toHaveBeenCalledTimes(2);
    const repairInput: string = generate.mock.calls[1][0].input;
    expect(repairInput).toContain('暂停 --取消任务--> 空闲');
    expect(repairInput).toContain('运行 --运行异常--> 故障');
    expect(repairInput).toContain('共用了线段');
    expect(repairInput).toContain('沿目标「离线」框边滑行或朝外');
  });

  test('adopts a repair that restores the specified target in a colon-style brief', async () => {
    const generate = vi.fn().mockResolvedValueOnce(WRONG_SVG).mockResolvedValueOnce(CORRECT_SVG);
    const result = await createService(generate).handle(request(
      '图型：状态机\n- 暂停 → 空闲：取消任务\n- 空闲 → 离线：停机下线',
    ));
    expect(generate).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ action: 'replace', widgetCode: CORRECT_SVG });
  });
});
