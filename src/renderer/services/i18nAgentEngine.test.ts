import { afterAll, describe, expect, test } from 'vitest';

import { i18nService } from './i18n';

const originalLanguage = i18nService.getLanguage();

afterAll(() => {
  i18nService.setLanguage(originalLanguage, { persist: false });
});

describe('Agent Engine translations', () => {
  test('provides English maintenance and repair copy', () => {
    i18nService.setLanguage('en', { persist: false });

    expect(i18nService.t('openClawMaintenanceTitle')).toBe('Maintenance');
    expect(i18nService.t('openClawRepairGatewayStateTitle')).toBe('Repair Startup Issues');
    expect(i18nService.t('openClawRepairGatewayStateDesc')).toBe(
      'Back up and rebuild the NextWork configuration, then restart the gateway.',
    );
  });
});
