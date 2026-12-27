import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import type { User } from '../api/auth';
import { getMe } from '../api/auth';
import { clearAuthToken, getAuthToken, notifyUnauthorized } from '../api/client';

const USER_CACHE_KEY = 'sarixgo_user_cache';
const ONBOARDING_KEY = '@sarixgo/onboarded';

export function hasValidUserPhone(user: User | null | undefined): boolean {
  if (!user) return false;
  const contact = (user.contact_phone || '').trim();
  if (contact && !contact.startsWith('google:')) return true;
  const phone = (user.phone || '').trim();
  return Boolean(phone) && !phone.startsWith('google:');
}

export function needsProfileCompletion(user: User | null | undefined): boolean {
  if (!user) return false;
  return !user.first_name?.trim() || !hasValidUserPhone(user);
}

interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;

  setUser: (user: User | null) => void;
  loadUser: () => Promise<void>;
  logout: () => Promise<void>;
  /**
   * Drop the session locally after the server rejected our token.
   * Deliberately performs NO network call — `logout()` touches the API, which would 401
   * again and re-enter the same handler.
   */
  expireSession: () => void;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  isAuthenticated: false,
  isLoading: true,

  setUser: (user) => {
    set({ user, isAuthenticated: !!user, isLoading: false });
    // Cache the user only once their profile is complete (real phone + name), so closing
    // the app mid-registration never persists an incomplete Google session.
    if (user && !needsProfileCompletion(user)) {
      SecureStore.setItemAsync(USER_CACHE_KEY, JSON.stringify(user)).catch(() => {});
      AsyncStorage.setItem(ONBOARDING_KEY, 'true').catch(() => {});
    } else {
      SecureStore.deleteItemAsync(USER_CACHE_KEY).catch(() => {});
    }
  },

  loadUser: async () => {
    try {
      const token = await getAuthToken();
      if (!token) {
        set({ user: null, isAuthenticated: false, isLoading: false });
        return;
      }

      // Read cached user FIRST so cold start opens immediately instead of blocking
      // the splash screen for up to 60+ seconds on flaky mobile networks.
      let cached: User | null = null;
      try {
        const raw = await SecureStore.getItemAsync(USER_CACHE_KEY);
        if (raw) cached = JSON.parse(raw);
      } catch {}

      const refreshFromServer = async (maxAttempts: number, timeoutMs: number): Promise<void> => {
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          try {
            const user = await getMe({ skipUnauthorizedHandler: true, timeout: timeoutMs });
            if (needsProfileCompletion(user)) {
              await clearAuthToken();
              await SecureStore.deleteItemAsync(USER_CACHE_KEY).catch(() => {});
              if (get().isAuthenticated) {
                notifyUnauthorized();
              } else {
                set({ user: null, isAuthenticated: false, isLoading: false });
              }
              return;
            }
            await SecureStore.setItemAsync(USER_CACHE_KEY, JSON.stringify(user)).catch(() => {});
            const currentToken = await getAuthToken();
            if (!currentToken) return;
            set({ user, isAuthenticated: true, isLoading: false });
            return;
          } catch (e: any) {
            if (e?.response?.status === 401) {
              // Token genuinely rejected -> log out.
              const wasAuthenticated = get().isAuthenticated;
              await clearAuthToken();
              await SecureStore.deleteItemAsync(USER_CACHE_KEY).catch(() => {});
              await AsyncStorage.setItem(ONBOARDING_KEY, 'true').catch(() => {});
              if (wasAuthenticated) {
                notifyUnauthorized();
              } else {
                set({ user: null, isAuthenticated: false, isLoading: false });
              }
              return;
            }
            if (attempt < maxAttempts - 1) {
              await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
            }
          }
        }
        if (!get().user) {
          set({ user: null, isAuthenticated: false, isLoading: false });
        }
      };

      if (cached) {
        if (needsProfileCompletion(cached)) {
          await clearAuthToken();
          await SecureStore.deleteItemAsync(USER_CACHE_KEY).catch(() => {});
          set({ user: null, isAuthenticated: false, isLoading: false });
          return;
        }
        set({ user: cached, isAuthenticated: true, isLoading: false });
        void refreshFromServer(2, 10000);
        return;
      }

      await refreshFromServer(2, 5000);
    } catch {
      set({ user: null, isAuthenticated: false, isLoading: false });
    }
  },

  expireSession: () => {
    set({ user: null, isAuthenticated: false, isLoading: false });
    clearAuthToken().catch(() => {});
    SecureStore.deleteItemAsync(USER_CACHE_KEY).catch(() => {});
    AsyncStorage.setItem(ONBOARDING_KEY, 'true').catch(() => {});
    import('./order').then(({ useOrderStore }) => useOrderStore.getState().reset()).catch(() => {});
  },

  logout: async () => {
    // Unregister push token before clearing auth so logged-out devices stop receiving alerts.
    try {
      const { unregisterPushToken } = await import('../services/notifications');
      await unregisterPushToken();
    } catch {}
    // Drop the cached notification history too. Announcements are per-account, so on a
    // shared phone the next person to sign in would otherwise read the previous user's
    // messages out of local storage.
    try {
      const { resetNotificationHistory } = await import('../services/notificationHistory');
      await resetNotificationHistory();
    } catch {}
    try {
      const { useOrderStore } = await import('./order');
      useOrderStore.getState().reset();
    } catch {}
    await clearAuthToken();
    await SecureStore.deleteItemAsync(USER_CACHE_KEY).catch(() => {});
    set({ user: null, isAuthenticated: false });
  },
}));
