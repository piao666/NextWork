import { AuthSubscriptionStatus } from '@shared/auth/constants';
import { describe, expect, test, vi } from 'vitest';

import {
  ArtifactSubscriptionBlockReason,
  ArtifactSubscriptionFeature,
  getArtifactSubscriptionDecision,
  getArtifactSubscriptionPromptCopyKeys,
  resolveArtifactSubscriptionDecision,
} from './artifactSubscriptionGate';

describe('artifactSubscriptionGate', () => {
  test('allows a logged-in user without refreshing auth state', async () => {
    const refreshSnapshot = vi.fn();
    await expect(resolveArtifactSubscriptionDecision({
      isLoggedIn: true,
      subscriptionStatus: AuthSubscriptionStatus.Active,
    }, refreshSnapshot)).resolves.toEqual({ allowed: true });
    expect(refreshSnapshot).not.toHaveBeenCalled();
  });

  test('subscription status no longer blocks; non-active subscriber is allowed', () => {
    expect(getArtifactSubscriptionDecision({
      isLoggedIn: true,
      subscriptionStatus: AuthSubscriptionStatus.Free,
    })).toEqual({ allowed: true });
  });

  test('uses refreshed auth state before blocking the action', async () => {
    const refreshSnapshot = vi.fn().mockResolvedValue({
      isLoggedIn: true,
      subscriptionStatus: AuthSubscriptionStatus.Free,
    });
    await expect(resolveArtifactSubscriptionDecision({
      isLoggedIn: false,
    }, refreshSnapshot)).resolves.toEqual({ allowed: true });
    expect(refreshSnapshot).toHaveBeenCalledOnce();
  });

  test('blocks only when not logged in', () => {
    expect(getArtifactSubscriptionDecision({
      isLoggedIn: false,
    })).toEqual({
      allowed: false,
      reason: ArtifactSubscriptionBlockReason.LoginRequired,
    });
  });

  test.each([
    [
      ArtifactSubscriptionFeature.Share,
      ArtifactSubscriptionBlockReason.LoginRequired,
      'htmlShareLoginRequiredTitle',
    ],
    [
      ArtifactSubscriptionFeature.Share,
      ArtifactSubscriptionBlockReason.SubscriptionRequired,
      'htmlShareSubscriptionRequiredTitle',
    ],
    [
      ArtifactSubscriptionFeature.Deployment,
      ArtifactSubscriptionBlockReason.LoginRequired,
      'nodeDeploymentLoginRequiredTitle',
    ],
    [
      ArtifactSubscriptionFeature.Deployment,
      ArtifactSubscriptionBlockReason.SubscriptionRequired,
      'nodeDeploymentSubscriptionRequiredTitle',
    ],
  ])('maps %s and %s to feature-specific copy', (feature, reason, expectedTitleKey) => {
    expect(getArtifactSubscriptionPromptCopyKeys(feature, reason).titleKey).toBe(expectedTitleKey);
  });
});