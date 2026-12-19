import { create } from 'zustand';
import * as Updates from 'expo-updates';
import * as Haptics from 'expo-haptics';

export type OtaUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'upToDate'
  | 'error';

interface OtaUpdateStore {
  status: OtaUpdateStatus;
  visible: boolean;
  progress: number; // 0..100
  updateId: string | null;
  dismissedUpdateId: string | null;
  lastCheckedAt: number;
  errorMessage: string | null;
  checkForUpdate: (options?: { manual?: boolean; openModalIfAvailable?: boolean }) => Promise<boolean>;
  downloadAndInstall: () => Promise<void>;
  restartNow: () => Promise<void>;
  dismissModal: () => void;
  openModal: () => void;
}

const AUTO_CHECK_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes between automatic checks
let checkInFlight: Promise<boolean> | null = null;
let progressTimer: ReturnType<typeof setInterval> | null = null;

function clearProgressTimer() {
  if (progressTimer) {
    clearInterval(progressTimer);
    progressTimer = null;
  }
}

export const useOtaUpdateStore = create<OtaUpdateStore>((set, get) => ({
  status: 'idle',
  visible: false,
  progress: 0,
  updateId: null,
  dismissedUpdateId: null,
  lastCheckedAt: 0,
  errorMessage: null,

  checkForUpdate: async ({ manual = false, openModalIfAvailable = true } = {}) => {
    const state = get();
    if (state.status === 'downloading' || state.status === 'ready') {
      if (manual) set({ visible: true });
      return true;
    }

    const now = Date.now();
    if (!manual && state.lastCheckedAt > 0 && now - state.lastCheckedAt < AUTO_CHECK_COOLDOWN_MS) {
      return state.status === 'available';
    }

    if (checkInFlight) {
      return checkInFlight;
    }

    // In local dev / Expo Go, expo-updates is disabled; treat cleanly as up-to-date.
    if (__DEV__ || !Updates.isEnabled) {
      if (manual) {
        set({ status: 'upToDate', lastCheckedAt: now, errorMessage: null });
      }
      return false;
    }

    const run = (async (): Promise<boolean> => {
      set({ status: 'checking', errorMessage: null });
      try {
        const result = await Updates.checkForUpdateAsync();
        const checkedAt = Date.now();
        if (result.isAvailable) {
          const manifestId =
            (result.manifest && 'id' in result.manifest && typeof result.manifest.id === 'string'
              ? result.manifest.id
              : null) || String(checkedAt);
          const alreadyDismissed = !manual && get().dismissedUpdateId === manifestId;
          set({
            status: 'available',
            updateId: manifestId,
            lastCheckedAt: checkedAt,
            progress: 0,
            errorMessage: null,
            visible: openModalIfAvailable ? !alreadyDismissed : get().visible,
          });
          return true;
        }

        set({
          status: manual ? 'upToDate' : 'idle',
          lastCheckedAt: checkedAt,
          errorMessage: null,
        });
        return false;
      } catch (err: any) {
        set({
          status: manual ? 'error' : 'idle',
          lastCheckedAt: Date.now(),
          errorMessage: manual ? (err?.message || 'check_failed') : null,
        });
        return false;
      } finally {
        checkInFlight = null;
      }
    })();

    checkInFlight = run;
    return run;
  },

  downloadAndInstall: async () => {
    const state = get();
    if (state.status === 'downloading') return;
    if (state.status === 'ready') {
      await get().restartNow();
      return;
    }

    if (__DEV__ || !Updates.isEnabled) {
      set({ status: 'upToDate', visible: false });
      return;
    }

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    clearProgressTimer();
    set({ status: 'downloading', visible: true, progress: 8, errorMessage: null });

    // Smooth visual progress while expo-updates downloads the JS bundle & assets
    progressTimer = setInterval(() => {
      set((s) => {
        if (s.status !== 'downloading') return s;
        const step = s.progress < 60 ? 7 : s.progress < 85 ? 3 : 1;
        return { progress: Math.min(92, s.progress + step) };
      });
    }, 260);

    try {
      const fetched = await Updates.fetchUpdateAsync();
      clearProgressTimer();
      if (fetched.isNew || fetched.manifest) {
        set({ status: 'ready', progress: 100, errorMessage: null });
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        // Give the user a brief visual confirmation before reloading cleanly in-app
        setTimeout(() => {
          if (get().status === 'ready') {
            Updates.reloadAsync().catch(() => {});
          }
        }, 900);
      } else {
        set({ status: 'upToDate', progress: 100, visible: false, errorMessage: null });
      }
    } catch (err: any) {
      clearProgressTimer();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      set({
        status: 'error',
        progress: 0,
        errorMessage: err?.message || 'download_failed',
      });
    }
  },

  restartNow: async () => {
    try {
      await Updates.reloadAsync();
    } catch {
      set({ status: 'error', errorMessage: 'reload_failed' });
    }
  },

  dismissModal: () => {
    const { status, updateId } = get();
    if (status === 'downloading') return;
    set({
      visible: false,
      dismissedUpdateId: updateId ?? get().dismissedUpdateId,
    });
  },

  openModal: () => {
    set({ visible: true });
  },
}));
