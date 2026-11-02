import { describe, expect, test } from 'vitest';

import {
  hasExplicitDeliveryTarget,
  isCasingOnlyTargetDifference,
  isChannelNameAsPeerId,
  isChannelUnavailable,
  shouldAcceptGatewayHint,
  stripImSubtypePrefix,
} from './deliveryPolicy';

/**
 * [C5/S5 回归锁] 2026-10-21 ST-T207：delivery 判据收口。
 * 此前 8 个归一化函数散在 handlers.ts，判据隐式且无测试——本组用例
 * 锁住全部五条判据的表驱动矩阵。
 */
describe('deliveryPolicy (C5/S5)', () => {
  describe('hasExplicitDeliveryTarget', () => {
    test('true when both channel and to are non-empty', () => {
      expect(hasExplicitDeliveryTarget({ channel: 'dingtalk-connector', to: '0606' })).toBe(true);
    });
    test('false when channel is missing', () => {
      expect(hasExplicitDeliveryTarget({ to: '0606' })).toBe(false);
    });
    test('false when to is empty', () => {
      expect(hasExplicitDeliveryTarget({ channel: 'dingtalk-connector', to: '' })).toBe(false);
    });
    test('false when both are empty', () => {
      expect(hasExplicitDeliveryTarget({})).toBe(false);
    });
  });

  describe('isCasingOnlyTargetDifference (109eb657 regression lock)', () => {
    test('same string returns true', () => {
      expect(isCasingOnlyTargetDifference('Abc123', 'Abc123')).toBe(true);
    });
    test('case-only difference returns true', () => {
      expect(isCasingOnlyTargetDifference('Abc123', 'aBC123')).toBe(true);
    });
    test('structural difference returns false', () => {
      expect(isCasingOnlyTargetDifference('060600286821508330', 'channel:060600286821508330')).toBe(false);
    });
    test('unknown prefix candidate returns false (2026-10-10 four-problem A)', () => {
      expect(isCasingOnlyTargetDifference('0606', 'channel:0606')).toBe(false);
    });
  });

  describe('isChannelNameAsPeerId (2026-10-13 regression lock)', () => {
    test('peerId equals channel id returns true', () => {
      expect(isChannelNameAsPeerId('dingtalk-connector', 'dingtalk-connector')).toBe(true);
    });
    test('real peerId returns false', () => {
      expect(isChannelNameAsPeerId('dingtalk-connector', '060600286821508330')).toBe(false);
    });
    test('empty peerId returns false', () => {
      expect(isChannelNameAsPeerId('dingtalk-connector', '')).toBe(false);
    });
    test('alias match returns true', () => {
      expect(isChannelNameAsPeerId('dingtalk-connector', 'dt', ['dt', 'ding'])).toBe(true);
    });
  });

  describe('isChannelUnavailable', () => {
    test('channel not in list returns true', () => {
      expect(isChannelUnavailable('wecom', ['dingtalk-connector', 'feishu'])).toBe(true);
    });
    test('channel in list returns false', () => {
      expect(isChannelUnavailable('dingtalk-connector', ['dingtalk-connector', 'feishu'])).toBe(false);
    });
    test('case-insensitive match', () => {
      expect(isChannelUnavailable('DingTalk-Connector', ['dingtalk-connector'])).toBe(false);
    });
  });

  describe('shouldAcceptGatewayHint', () => {
    test('casing-only difference accepted', () => {
      expect(shouldAcceptGatewayHint('0606AB', '0606ab')).toBe(true);
    });
    test('structural difference rejected (four-problem A root cause)', () => {
      expect(shouldAcceptGatewayHint('0606AB', 'channel:0606AB')).toBe(false);
    });
  });

  describe('stripImSubtypePrefix', () => {
    test('strips direct: prefix', () => {
      expect(stripImSubtypePrefix('direct:ou_xxx')).toBe('ou_xxx');
    });
    test('strips group: prefix', () => {
      expect(stripImSubtypePrefix('group:oc_xxx')).toBe('oc_xxx');
    });
    test('bare id unchanged', () => {
      expect(stripImSubtypePrefix('060600286821508330')).toBe('060600286821508330');
    });
    test('channel: prefix also stripped (engine isChannelNameAsPeerId catches)', () => {
      expect(stripImSubtypePrefix('channel:0606')).toBe('0606');
    });
  });
});
