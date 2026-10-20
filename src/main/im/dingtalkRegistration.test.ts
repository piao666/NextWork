import { describe, expect, test } from 'vitest';

import {
  DEFAULT_DINGTALK_REGISTRATION_SOURCE,
  DINGTALK_REGISTRATION_SOURCE_ENV,
  resolveDingTalkRegistrationSource,
} from './dingtalkRegistration';

describe('resolveDingTalkRegistrationSource', () => {
  test('keeps the existing registration source when no override is configured', () => {
    expect(resolveDingTalkRegistrationSource({})).toBe(DEFAULT_DINGTALK_REGISTRATION_SOURCE);
  });

  test.each(['', ' ', '\n\t'])('ignores a blank override: %j', (source) => {
    expect(resolveDingTalkRegistrationSource({ [DINGTALK_REGISTRATION_SOURCE_ENV]: source }))
      .toBe(DEFAULT_DINGTALK_REGISTRATION_SOURCE);
  });

  test('passes through a provider-assigned source without renaming it', () => {
    const environment = { [DINGTALK_REGISTRATION_SOURCE_ENV]: '  provider-assigned-source  ' };
    expect(resolveDingTalkRegistrationSource(environment)).toBe('provider-assigned-source');
    expect(environment[DINGTALK_REGISTRATION_SOURCE_ENV]).toBe('  provider-assigned-source  ');
  });
});
