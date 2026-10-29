import { EnterprisePaymentMethod } from '@shared/enterpriseAccount/constants';
import { describe, expect, test } from 'vitest';

import loginReducer, { clearError, loginFailure, loginSuccess, logout, setLoading, setLogoutNotice, updateUserInfo } from './loginSlice';

describe('enterprise login loading state', () => {
  test('keeps forced logout notice until a new login succeeds', () => {
    const notice = 'Account disabled';
    const notified = loginReducer(undefined, setLogoutNotice(notice));
    let state = loginReducer(notified, logout());
    state = loginReducer(state, clearError());
    state = loginReducer(state, setLoading(true));
    state = loginReducer(state, loginFailure('Login rejected'));
    expect(state.logoutNotice).toBe(notice);
    expect(loginReducer(state, loginSuccess({ id: '2', phone: '' })).logoutNotice).toBeNull();
  });

  test('stops the loading indicator when forced offline during sign-in', () => {
    expect(loginReducer(loginReducer(undefined, setLoading(true)), logout()).isLoading).toBe(false);
  });

  test('does not retain postpaid configuration when switching accounts or logging out', () => {
    const user = {
      id: '1024',
      phone: '',
      deptId: '216',
      paymentConfig: { paymentMethod: EnterprisePaymentMethod.Postpaid, showComputeBalance: false },
    };
    const loggedIn = loginReducer(undefined, loginSuccess(user));
    const switched = loginReducer(loggedIn, loginSuccess({ id: '2048', phone: '', deptId: '512' }));
    expect(switched.userInfo?.paymentConfig).toBeUndefined();
    const loggedOut = loginReducer(loggedIn, logout());
    expect(loggedOut.userInfo).toBeNull();
    expect(loginReducer(loggedOut, updateUserInfo({ paymentConfig: user.paymentConfig }))).toEqual(loggedOut);
  });

  test('preserves a backend error when request cleanup finishes', () => {
    const loading = loginReducer(undefined, setLoading(true));
    const failed = loginReducer(loading, loginFailure('登录失败，账号密码不正确'));
    const finished = loginReducer(failed, setLoading(false));
    expect(finished.error).toBe('登录失败，账号密码不正确');
    expect(finished.isLoading).toBe(false);
    expect(finished.isLoggedIn).toBe(false);
  });

  test('clears an earlier error when a new request starts', () => {
    const failed = loginReducer(undefined, loginFailure('old error'));
    const loading = loginReducer(failed, setLoading(true));
    expect(loading.error).toBeNull();
    expect(loading.isLoading).toBe(true);
  });

  test('supports explicit error clearing without changing the loading state', () => {
    const failed = loginReducer(undefined, loginFailure('old error'));
    const cleared = loginReducer(failed, clearError());
    expect(cleared.error).toBeNull();
    expect(cleared.isLoading).toBe(false);
  });

  test('retains a username-only session when request cleanup finishes', () => {
    const user = { id: '1024', username: 'employee', phone: '', deptId: '216', token: 'test-token' };
    const loggedIn = loginReducer(undefined, loginSuccess(user));
    const finished = loginReducer(loggedIn, setLoading(false));
    expect(finished.isLoggedIn).toBe(true);
    expect(finished.userInfo).toEqual(user);
    expect(finished.error).toBeNull();
  });

  test('a late balance refresh cannot restore a logged-out user', () => {
    const user = { id: '1024', phone: '', deptId: '216', token: 'test-token', computeBalance: 12 };
    const loggedIn = loginReducer(undefined, loginSuccess(user));
    const loggedOut = loginReducer(loggedIn, logout());
    expect(loginReducer(loggedOut, updateUserInfo({ computeBalance: 24 }))).toEqual(loggedOut);
  });

  test('a balance refresh only updates the balance rather than overwriting profile fields', () => {
    const user = { id: '1024', phone: '', deptId: '216', token: 'test-token', nickname: 'Current name', computeBalance: 12 };
    const loggedIn = loginReducer(undefined, loginSuccess(user));
    expect(loginReducer(loggedIn, updateUserInfo({ computeBalance: 24 })).userInfo).toEqual({ ...user, computeBalance: 24 });
  });
});
