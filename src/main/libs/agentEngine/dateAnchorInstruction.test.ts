import { describe, expect, it } from 'vitest';
import { buildDateAnchorInstruction } from './dateAnchorInstruction';

describe('buildDateAnchorInstruction', () => {
  it('anchors the known Monday that triggered the fix (2026-09-14)', () => {
    const anchor = buildDateAnchorInstruction(new Date(2026, 8, 14, 21, 30, 0));
    expect(anchor).toContain('2026-09-14');
    expect(anchor).toContain('星期一');
  });

  it('anchors Sunday and midweek correctly', () => {
    expect(buildDateAnchorInstruction(new Date(2026, 8, 13))).toContain('星期日');
    expect(buildDateAnchorInstruction(new Date(2026, 8, 16))).toContain('星期三');
  });

  it('rolls the date and weekday across midnight', () => {
    const lateNight = buildDateAnchorInstruction(new Date(2026, 8, 14, 23, 59, 59));
    const nextMinute = buildDateAnchorInstruction(new Date(2026, 8, 15, 0, 0, 1));
    expect(lateNight).toContain('2026-09-14');
    expect(lateNight).toContain('星期一');
    expect(nextMinute).toContain('2026-09-15');
    expect(nextMinute).toContain('星期二');
  });

  it('crosses the year boundary with the right weekday', () => {
    expect(buildDateAnchorInstruction(new Date(2026, 11, 31))).toContain('星期四');
    expect(buildDateAnchorInstruction(new Date(2027, 0, 1))).toContain('星期五');
  });

  it('pads single-digit month and day', () => {
    expect(buildDateAnchorInstruction(new Date(2027, 0, 5))).toContain('2027-01-05');
  });
});
