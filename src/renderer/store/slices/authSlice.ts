import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import {
  AuthSessionStatus,
  type AuthSessionStatus as AuthSessionStatusValue,
} from '@shared/auth/constants';

/**
 * Per-account stable scope for library cloud / sites. Mirrors the upstream
 * (official) createAccountOwnerKey precedence — userId ?? id ?? yid — without
 * the enterprise prefix, since the enterprise account pipeline is not merged
 * into this branch.
 */
const resolveAccountOwnerKey = (user: UserProfile | null | undefined): string | null => {
  const userId = user?.userId?.trim();
  if (userId) return userId;
  const id = user?.id ?? user?.userId;
  if (typeof id === 'number' && Number.isFinite(id)) return String(id);
  const yid = user?.yid?.trim();
  if (yid) return yid;
  return null;
};

export interface UserProfile {
  yid: string;
  nickname: string;
  avatarUrl: string | null;
  phone?: string | null;   // exchange endpoint only, always null currently
  userId?: string;         // exchange endpoint only (string "6")
  id?: number;             // profile endpoint only (number 6)
  status?: number;         // profile endpoint only
  accountMode?: 'personal' | 'enterprise';
}

export interface UserQuota {
  planName: string;           // "免费", "标准", "进阶", "专业"
  subscriptionStatus: string; // "free" | "active" | "enterprise"
  creditsLimit: number;       // total credits limit
  creditsUsed: number;        // credits used
  creditsRemaining: number;   // credits remaining
  hasPaidCredits?: boolean;   // true if user has subscription, boost, or invitation credits
  mediaGenerationEntitled?: boolean; // explicit server-computed media entitlement
  shareEntitled?: boolean;    // explicit server-computed sharing entitlement
  deploymentEntitled?: boolean; // explicit server-computed deployment entitlement
  accountMode?: 'personal' | 'enterprise';
  enterpriseId?: number;
}

export interface CreditItem {
  type: 'subscription' | 'boost' | 'free' | 'bonus' | 'invitation' | 'campaign';
  label: string;
  labelEn: string;
  creditsRemaining: number;
  expiresAt: string | null;
}

export interface CreditsResetCampaignStatus {
  enabled: boolean;
  active: boolean;
  registeredEligible: boolean;
  participated: boolean;
  participationType: string | null;
  identity: 'subscription' | 'free';
  availableResetCount: number;
  availablePromoSubscriptionCount: number;
  promoPlanId: number;
  promoAmount: number;
  campaignCode: string;
  startAt: string;
  endAt: string;
  registeredBefore: string;
  reason: string;
  resetEntitlements: CreditsResetEntitlement[];
  availableFreeCreditsRewardCount: number;
  freeCreditsReward: FreeCreditsReward | null;
  freeCreditsRewards?: FreeCreditsReward[];
}

export interface CreditsResetEntitlement {
  campaignCode: string;
  expiresAt: string;
}

export interface FreeCreditsReward {
  campaignCode: string;
  credits: number;
  claimDeadline: string;
  validityDays: number;
  presentation?: CampaignPresentation | null;
}

export interface CampaignPresentation {
  titleZh?: string | null;
  titleEn?: string | null;
  actionTextZh?: string | null;
  actionTextEn?: string | null;
  posterUrl?: string | null;
  iconUrl?: string | null;
}

export interface ProfileSummary {
  id: number;
  nickname: string;
  avatarUrl: string | null;
  totalCreditsRemaining: number;
  creditItems: CreditItem[];
  creditsResetCampaign?: CreditsResetCampaignStatus;
  availableResetCount?: number;
  availablePromoSubscriptionCount?: number;
}

interface AuthState {
  isLoggedIn: boolean;
  isLoading: boolean;
  sessionStatus: AuthSessionStatusValue;
  user: UserProfile | null;
  quota: UserQuota | null;
  profileSummary: ProfileSummary | null;
  ownerAccountKey: string | null;
  accountGeneration: number;
}

const initialState: AuthState = {
  isLoggedIn: false,
  isLoading: true,
  sessionStatus: AuthSessionStatus.Unauthenticated,
  user: null,
  quota: null,
  profileSummary: null,
  ownerAccountKey: null,
  accountGeneration: 0,
};

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    setAuthLoading(state, action: PayloadAction<boolean>) {
      state.isLoading = action.payload;
    },
    setLoggedIn(state, action: PayloadAction<{ user: UserProfile; quota: UserQuota }>) {
      const nextOwnerAccountKey = resolveAccountOwnerKey(action.payload.user);
      if (state.ownerAccountKey !== nextOwnerAccountKey) {
        state.accountGeneration += 1;
        state.profileSummary = null;
      }
      state.isLoggedIn = true;
      state.isLoading = false;
      state.sessionStatus = AuthSessionStatus.Authenticated;
      state.user = action.payload.user;
      state.quota = action.payload.quota;
      state.ownerAccountKey = nextOwnerAccountKey;
    },
    setLoggedOut(state) {
      if (state.ownerAccountKey !== null) {
        state.accountGeneration += 1;
      }
      state.isLoggedIn = false;
      state.isLoading = false;
      state.sessionStatus = AuthSessionStatus.Unauthenticated;
      state.user = null;
      state.quota = null;
      state.profileSummary = null;
      state.ownerAccountKey = null;
    },
    setAuthExpired(state) {
      if (state.ownerAccountKey !== null) {
        state.accountGeneration += 1;
      }
      state.isLoggedIn = false;
      state.isLoading = false;
      state.sessionStatus = AuthSessionStatus.Expired;
      state.user = null;
      state.quota = null;
      state.profileSummary = null;
      state.ownerAccountKey = null;
    },
    setAuthTemporarilyUnavailable(
      state,
      action: PayloadAction<{
        hasCredentials: boolean;
        cachedUser?: UserProfile | null;
      }>,
    ) {
      state.isLoading = false;
      state.sessionStatus = AuthSessionStatus.TemporarilyUnavailable;
      if (action.payload.hasCredentials) {
        state.isLoggedIn = true;
      }
      if (action.payload.cachedUser) {
        state.user = action.payload.cachedUser;
        const nextOwnerAccountKey = resolveAccountOwnerKey(action.payload.cachedUser);
        if (state.ownerAccountKey !== nextOwnerAccountKey) {
          state.accountGeneration += 1;
          state.profileSummary = null;
        }
        state.ownerAccountKey = nextOwnerAccountKey;
      }
    },
    updateQuota(state, action: PayloadAction<UserQuota>) {
      state.quota = action.payload;
    },
    setProfileSummary(state, action: PayloadAction<ProfileSummary>) {
      state.profileSummary = action.payload;
    },
  },
});

export const {
  setAuthExpired,
  setAuthLoading,
  setAuthTemporarilyUnavailable,
  setLoggedIn,
  setLoggedOut,
  setProfileSummary,
  updateQuota,
} = authSlice.actions;
export default authSlice.reducer;
