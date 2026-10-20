export const DINGTALK_REGISTRATION_SOURCE_ENV = 'DINGTALK_REGISTRATION_SOURCE';
export const DEFAULT_DINGTALK_REGISTRATION_SOURCE = 'DING_DWS_CLAW';

export function resolveDingTalkRegistrationSource(environment: NodeJS.ProcessEnv): string {
  return environment[DINGTALK_REGISTRATION_SOURCE_ENV]?.trim() || DEFAULT_DINGTALK_REGISTRATION_SOURCE;
}
