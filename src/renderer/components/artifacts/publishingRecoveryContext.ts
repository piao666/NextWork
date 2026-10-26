import {
  PublishingResourceKind,
  type PublishingSubscriptionRecoveryMode,
} from '@shared/publishing/constants';

/**
 * Identifier generator shared by the publishing-recovery plumbing. The id is
 * used as the recovery trace id that travels with arm / register / pricing
 * entry, so a single share or deployment session keeps one stable id.
 */
export const createRecoveryTraceId = (): string => (
  globalThis.crypto?.randomUUID?.()
  ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
);

/** Recovery modes that participate in the subscription-recovery flow. */
export type PublishingRecoveryMode =
  | typeof PublishingSubscriptionRecoveryMode.Automatic
  | typeof PublishingSubscriptionRecoveryMode.RedeployRequired;

export type PublishingRecoveryResourceKind =
  | typeof PublishingResourceKind.File
  | typeof PublishingResourceKind.Site;

/**
 * Business context for a recoverable publishing resource (share link or
 * deployed site). It is consumed by the subscription-recovery coordinator and
 * by the pricing CTA, and it carries no reporting payload.
 */
export interface PublishingRecoveryContext {
  /** Stable trace id for this recovery session. */
  attemptId: string;
  ownerAccountKey: string;
  resourceKey: string;
  resourceKind: PublishingRecoveryResourceKind;
  subscriptionRecoveryMode: PublishingRecoveryMode;
}

export interface CreatePublishingRecoveryContextInput {
  attemptId?: string;
  ownerAccountKey: string;
  resourceKey: string;
  resourceKind: PublishingRecoveryResourceKind;
  subscriptionRecoveryMode: PublishingRecoveryMode;
}

export const createPublishingRecoveryContext = (
  input: CreatePublishingRecoveryContextInput,
): PublishingRecoveryContext => ({
  attemptId: input.attemptId ?? createRecoveryTraceId(),
  ownerAccountKey: input.ownerAccountKey,
  resourceKey: input.resourceKey,
  resourceKind: input.resourceKind,
  subscriptionRecoveryMode: input.subscriptionRecoveryMode,
});