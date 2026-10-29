import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { EnterpriseTokenExpiry } from '@shared/auth/enterpriseAuth';
import type { EnterprisePaymentConfig } from '@shared/enterpriseAccount/types';

export interface UserInfo {
  id: string;
  phone: string;
  username?: string;
  nickname?: string;
  avatar?: string;
  token?: string;
  refreshToken?: string;
  expiresTime?: EnterpriseTokenExpiry;
  deptId?: string; // 部门ID
  
  // 多企业登录新增字段
  userName?: string;           // 用户姓名（实名）
  enterpriseId?: number;       // 当前选择的企业ID
  enterpriseName?: string;     // 当前企业名称
  role?: string;               // 当前角色（如：企业管理、普通角色、财务管理等）
  roleId?: number;             // 当前角色ID（用于权限判断）
  computeBalance?: number;     // 企业算力余额
  paymentConfig?: EnterprisePaymentConfig;
}

// 企业身份信息
export interface EnterpriseIdentity {
  userId: number;              // 用户记录ID（仅展示用）
  deptId: number;              // 企业ID（用于登录确认）
  enterpriseName: string;      // 企业名称
  role: string;                // 角色名称（如：普通角色、企业管理、财务管理）
  roleId?: number;             // 角色ID（用于唯一标识）
  nickname: string;            // 用户在该企业的昵称
}

export interface LoginState {
  isLoggedIn: boolean;
  isLoading: boolean;
  userInfo: UserInfo | null;
  error: string | null;
  logoutNotice: string | null;
  countdown: number;
}

const initialState: LoginState = {
  isLoggedIn: false,
  isLoading: false,
  userInfo: null,
  error: null,
  logoutNotice: null,
  countdown: 0,
};

const loginSlice = createSlice({
  name: 'login',
  initialState,
  reducers: {
    setLoading: (state, action: PayloadAction<boolean>) => {
      state.isLoading = action.payload;
      if (action.payload) state.error = null;
    },
    loginSuccess: (state, action: PayloadAction<UserInfo>) => {
      state.logoutNotice = null;
      state.isLoggedIn = true;
      state.isLoading = false;
      state.userInfo = action.payload;
      state.error = null;
    },
    loginFailure: (state, action: PayloadAction<string>) => {
      state.isLoggedIn = false;
      state.isLoading = false;
      state.error = action.payload;
    },
    logout: (state) => {
      state.isLoading = false;
      state.isLoggedIn = false;
      state.userInfo = null;
      state.error = null;
      state.countdown = 0;
    },
    setCountdown: (state, action: PayloadAction<number>) => {
      state.countdown = action.payload;
    },
    clearError: (state) => {
      state.error = null;
    },
    setLogoutNotice: (state, action: PayloadAction<string | null>) => {
      state.logoutNotice = action.payload;
    },
    updateUserInfo: (state, action: PayloadAction<Partial<UserInfo>>) => {
      if (state.userInfo) {
        state.userInfo = { ...state.userInfo, ...action.payload };
      }
    },
  },
});

export const { setLoading, loginSuccess, loginFailure, logout, setCountdown, clearError, setLogoutNotice, updateUserInfo } = loginSlice.actions;
export default loginSlice.reducer;
