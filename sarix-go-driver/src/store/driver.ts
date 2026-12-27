import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { type Driver, getMe } from '../api/driver';
import { clearAuthToken, getAuthToken, notifyUnauthorized } from '../api/client';

const DRIVER_CACHE_KEY = 'sarixgo_driver_cache';
const ONBOARDED_KEY = '@sarixgo-driver/onboarded';

export function hasValidDriverPhone(driver: Driver | null | undefined): boolean {
  if (!driver) return false;
  const contact = (driver.contact_phone || '').trim();
  if (contact && !contact.startsWith('google:')) return true;
  const phone = (driver.phone || '').trim();
  return Boolean(phone) && !phone.startsWith('google:');
}

export function needsDriverProfileCompletion(driver: Driver | null | undefined): boolean {
  if (!driver) return false;
  return !driver.first_name?.trim() || !hasValidDriverPhone(driver);
}

interface DriverState {
  driver: Driver | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  isOnline: boolean;

  setDriver: (d: Driver | null) => void;
  setOnline: (online: boolean) => void;
  loadDriver: () => Promise<void>;
  logout: () => Promise<void>;
  /**
   * Drop the session locally after the server rejected our token.
   * Deliberately performs NO network call — `logout()` unregisters the push token, which
   * would 401 again and re-enter the same handler.
   */
  expireSession: () => void;
}

export const useDriverStore = create<DriverState>((set, get) => ({
  driver: null,
  isAuthenticated: false,
  isLoading: true,
  isOnline: false,

  setDriver: (d) => {
    set({
      driver: d,
      isAuthenticated: !!d,
      isLoading: false,
      isOnline: d?.is_online || false,
    });
    if (d && !needsDriverProfileCompletion(d)) {
      SecureStore.setItemAsync(DRIVER_CACHE_KEY, JSON.stringify(d)).catch(() => {});
      AsyncStorage.setItem(ONBOARDED_KEY, 'true').catch(() => {});
    } else {
      SecureStore.deleteItemAsync(DRIVER_CACHE_KEY).catch(() => {});
    }
  },

  setOnline: (online) => set({ isOnline: online }),

  loadDriver: async () => {
    try {
      const token = await getAuthToken();
      if (!token) {
        set({ driver: null, isAuthenticated: false, isOnline: false, isLoading: false });
        return;
      }

      // Read cached driver FIRST so cold start opens immediately instead of blocking
      // the splash screen for up to 60+ seconds on flaky mobile networks.
      let cached: Driver | null = null;
      try {
        const raw = await SecureStore.getItemAsync(DRIVER_CACHE_KEY);
        if (raw) cached = JSON.parse(raw);
      } catch {}

      const refreshFromServer = async (maxAttempts: number, timeoutMs: number): Promise<void> => {
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          try {
            const driver = await getMe({ skipUnauthorizedHandler: true, timeout: timeoutMs });
            if (needsDriverProfileCompletion(driver)) {
              await clearAuthToken();
              await SecureStore.deleteItemAsync(DRIVER_CACHE_KEY).catch(() => {});
              if (get().isAuthenticated) {
                notifyUnauthorized();
              } else {
                set({ driver: null, isAuthenticated: false, isOnline: false, isLoading: false });
              }
              return;
            }
            await SecureStore.setItemAsync(DRIVER_CACHE_KEY, JSON.stringify(driver)).catch(() => {});
            // Only apply if the driver did not sign out while the request was in flight.
            const currentToken = await getAuthToken();
            if (!currentToken) return;
            set({
              driver,
              isAuthenticated: true,
              isOnline: driver.is_online,
              isLoading: false,
            });
            return;
          } catch (e: any) {
            if (e?.response?.status === 401) {
              const wasAuthenticated = get().isAuthenticated;
              await clearAuthToken();
              await SecureStore.deleteItemAsync(DRIVER_CACHE_KEY).catch(() => {});
              await AsyncStorage.setItem(ONBOARDED_KEY, 'true').catch(() => {});
              import('../services/backgroundLocation')
                .then((m) => m.stopBackgroundLocation())
                .catch(() => {});
              if (wasAuthenticated) {
                notifyUnauthorized();
              } else {
                set({ driver: null, isAuthenticated: false, isOnline: false, isLoading: false });
              }
              return;
            }
            if (attempt < maxAttempts - 1) {
              await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
            }
          }
        }
        if (!get().driver) {
          set({ driver: null, isAuthenticated: false, isOnline: false, isLoading: false });
        }
      };

      if (cached) {
        if (needsDriverProfileCompletion(cached)) {
          await clearAuthToken();
          await SecureStore.deleteItemAsync(DRIVER_CACHE_KEY).catch(() => {});
          set({ driver: null, isAuthenticated: false, isOnline: false, isLoading: false });
          return;
        }
        set({
          driver: cached,
          isAuthenticated: true,
          isOnline: cached.is_online || false,
          isLoading: false,
        });
        // Revalidate and refresh balance/status in the background without blocking launch.
        void refreshFromServer(2, 10000);
        return;
      }

      // No local cache yet: wait briefly for server profile (bounded timeout so launch never hangs).
      await refreshFromServer(2, 5000);
    } catch {
      set({ driver: null, isAuthenticated: false, isOnline: false, isLoading: false });
    }
  },

  expireSession: () => {
    set({ driver: null, isAuthenticated: false, isOnline: false, isLoading: false });
    clearAuthToken().catch(() => {});
    SecureStore.deleteItemAsync(DRIVER_CACHE_KEY).catch(() => {});
    AsyncStorage.setItem(ONBOARDED_KEY, 'true').catch(() => {});
    import('../services/realtime')
      .then((m) => m.disconnect())
      .catch(() => {});
    import('../services/notifications')
      .then((m) => m.stopAlert())
      .catch(() => {});
    import('../services/backgroundLocation')
      .then((m) => m.stopBackgroundLocation())
      .catch(() => {});
  },

  logout: async () => {
    // Unregister the push token BEFORE clearing auth (the call itself needs the token).
    // Without this a logged-out driver kept receiving that account's new-order alarms,
    // which use importance MAX and bypassDnd on the orders channel.
    try {
      const { unregisterPushToken, stopAlert } = await import('../services/notifications');
      await stopAlert();
      await unregisterPushToken();
    } catch {}
    // Close realtime socket immediately so no orders or alerts arrive after sign-out.
    try {
      const { disconnect } = await import('../services/realtime');
      disconnect();
    } catch {}
    // Drop the cached notification history too. Announcements are per-account, so on a
    // shared phone the next driver to sign in would otherwise read the previous one's
    // messages out of local storage.
    try {
      const { resetNotificationHistory } = await import('../services/notificationHistory');
      await resetNotificationHistory();
    } catch {}
    // Stop OS-driven location updates. They outlive the app process, so without this a
    // signed-out driver would keep a foreground-service notification and keep reporting
    // their position under the account that just logged out.
    try {
      const { stopBackgroundLocation } = await import('../services/backgroundLocation');
      await stopBackgroundLocation();
    } catch {}
    await clearAuthToken();
    await SecureStore.deleteItemAsync(DRIVER_CACHE_KEY).catch(() => {});
    set({ driver: null, isAuthenticated: false, isOnline: false });
  },
}));
