import { describe, expect, test } from 'vitest';

import { findNearCanvasDocumentId } from './embedRefMatch';

const REAL = 'cv_00beba53ce064b52aae55466be63b30d';
const OTHER = 'cv_a229caa730a648bf9ca63e1ed0f2cd53';

describe('findNearCanvasDocumentId', () => {
  test('诊断包 050614b3 现场：`aae` 抄成 `eaa` → 映射回真实 id', () => {
    expect(findNearCanvasDocumentId('cv_00beba53ce064b52eaa55466be63b30d', [OTHER, REAL])).toBe(REAL);
  });

  test('大小写不同 + 末位抄错也能映射；位数不对（不是 id 形态）不映射', () => {
    expect(findNearCanvasDocumentId('cv_00BEBA53CE064B52AAE55466BE63B30E', [REAL])).toBe(REAL);
    expect(findNearCanvasDocumentId('cv_00beba53ce064b52ae55466be63b30d', [REAL])).toBeUndefined();
  });

  test('完全命中、非 id 形态、与候选差太远 → 不映射', () => {
    expect(findNearCanvasDocumentId(REAL, [REAL])).toBeUndefined();
    expect(findNearCanvasDocumentId('cv_placeholder', [REAL])).toBeUndefined();
    expect(findNearCanvasDocumentId('cv_e940905e6906474081e73a9a68591aa4', [REAL, OTHER])).toBeUndefined();
    expect(findNearCanvasDocumentId('cv_00beba53ce064b52eaa55466be63b30d', [undefined, 'login_flow'])).toBeUndefined();
  });

  test('两个候选同样接近时判不了 → 不映射', () => {
    const a = 'cv_00000000000000000000000000000001';
    const b = 'cv_00000000000000000000000000000002';
    expect(findNearCanvasDocumentId('cv_00000000000000000000000000000003', [a, b])).toBeUndefined();
    expect(findNearCanvasDocumentId('cv_00000000000000000000000000000003', [a, a])).toBe(a);
  });
});
