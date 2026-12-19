import { create } from 'zustand';
import * as Updates from 'expo-updates';
import * as Haptics from 'expo-haptics';
import {
  checkPlayUpdate,
  completePlayUpdate,
  isPlayUpdatesSupported,
  startPlayUpdate,
  subscribePlayUpdateState,
} from '../../modules/sarix-play-updates';

export type OtaUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'upToDate'
  | 'error';

export type InAppUpdateSource = 'none' | 'play' | 'ota';

interface OtaUpdateStore {
  status: OtaUpdateStatus;
  source: InAppUpdateSource;
  visible: boolean;
  progress: number; // 0..100
  bytesDownloaded: number;
  totalBytesToDownload: number;
  availableVersionCode: number | null;
  updateId: string | null;
  dismissedUpdateId: string | null;
  lastCheckedAt: number;
  errorMessage: string | null;
  checkForUpdate: (options?: { manual?: boolean; openModalIfAvailable?: boolean }) => Promise<boolean>;
  downloadAndInstall: (options?: { immediate?: boolean }) => Promise<void>;
  restartNow: () => Promise<void>;
  dismissModal: () => void;
  openModal: () => void;
}

const AUTO_CHECK_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes between automatic checks
let checkInFlight: Promise<boolean> | null = null;
let progressTimer: ReturnType<typeof setInterval> | null = null;
let unsubscribePlayState: (() => void) | null = null;

function clearProgressTimer() {
  if (progressTimer) {
    clearInterval(progressTimer);
    progressTimer = null;
  }
}

function clearPlayListener() {
  if (unsubscribePlayState) {
    unsubscribePlayState();
    unsubscribePlayState = null;
  }
}

export const useOtaUpdateStore = create<OtaUpdateStore>((set, get) => ({
  status: 'idle',
  source: 'none',
  visible: false,
  progress: 0,
  bytesDownloaded: 0,
  totalBytesToDownload: 0,
  availableVersionCode: null,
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

    const playSupported = !__DEV__ && isPlayUpdatesSupported();
    const otaSupported = !__DEV__ && Updates.isEnabled;

    // In local dev / Expo Go, both native Play updates and expo-updates are disabled.
    if (!playSupported && !otaSupported) {
      if (manual) {
        set({ status: 'upToDate', source: 'none', lastCheckedAt: now, errorMessage: null });
      }
      return false;
    }

    const run = (async (): Promise<boolean> => {
      set({ status: 'checking', errorMessage: null });
      try {
        // 1) Check Google Play In-App Updates first (new AAB released on Play Console).
        if (playSupported) {
          const playInfo = await checkPlayUpdate();
          const checkedAt = Date.now();
          if (playInfo?.alreadyDownloaded) {
            const playId = `play-${playInfo.availableVersionCode || checkedAt}`;
            set({
              source: 'play',
              status: 'ready',
              updateId: playId,
              availableVersionCode: playInfo.availableVersionCode || null,
              progress: 100,
              lastCheckedAt: checkedAt,
              errorMessage: null,
              visible: openModalIfAvailable ? true : get().visible,
            });
            return true;
          }

          if (playInfo?.available && (playInfo.flexibleAllowed || playInfo.immediateAllowed)) {
            const playId = `play-${playInfo.availableVersionCode || checkedAt}`;
            const alreadyDismissed = !manual && get().dismissedUpdateId === playId;
            set({
              source: 'play',
              status: 'available',
              updateId: playId,
              availableVersionCode: playInfo.availableVersionCode || null,
              progress: 0,
              bytesDownloaded: 0,
              totalBytesToDownload: 0,
              lastCheckedAt: checkedAt,
              errorMessage: null,
              visible: openModalIfAvailable ? !alreadyDismissed : get().visible,
            });
            return true;
          }
        }

        // 2) Fallback / companion check: Expo EAS OTA updates (instant in-app JS/UI updates).
        if (otaSupported) {
          const result = await Updates.checkForUpdateAsync();
          const checkedAt = Date.now();
          if (result.isAvailable) {
            const manifestId =
              (result.manifest && 'id' in result.manifest && typeof result.manifest.id === 'string'
                ? result.manifest.id
                : null) || String(checkedAt);
            const alreadyDismissed = !manual && get().dismissedUpdateId === manifestId;
            set({
              source: 'ota',
              status: 'available',
              updateId: manifestId,
              availableVersionCode: null,
              lastCheckedAt: checkedAt,
              progress: 0,
              bytesDownloaded: 0,
              totalBytesToDownload: 0,
              errorMessage: null,
              visible: openModalIfAvailable ? !alreadyDismissed : get().visible,
            });
            return true;
          }
        }

        set({
          source: 'none',
          status: manual ? 'upToDate' : 'idle',
          lastCheckedAt: Date.now(),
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

  downloadAndInstall: async ({ immediate = false } = {}) => {
    const state = get();
    if (state.status === 'downloading') return;
    if (state.status === 'ready') {
      await get().restartNow();
      return;
    }

    // --- Branch A: Google Play In-App Update (new AAB directly inside the app) ---
    if (state.source === 'play') {
      if (__DEV__ || !isPlayUpdatesSupported()) {
        set({ status: 'upToDate', visible: false });
        return;
      }

      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      clearPlayListener();

      if (!immediate) {
        unsubscribePlayState = subscribePlayUpdateState((ev) => {
          if (ev.status === 'pending' || ev.status === 'downloading') {
            set({
              status: 'downloading',
              visible: true,
              progress: ev.percent > 0 ? ev.percent : Math.max(get().progress, 6),
              bytesDownloaded: ev.bytesDownloaded || 0,
              totalBytesToDownload: ev.totalBytesToDownload || 0,
              errorMessage: null,
            });
          } else if (ev.status === 'downloaded') {
            clearPlayListener();
            set({
              status: 'ready',
              visible: true,
              progress: 100,
              bytesDownloaded: ev.bytesDownloaded || get().totalBytesToDownload,
              errorMessage: null,
            });
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
          } else if (ev.status === 'installing') {
            set({ status: 'ready', progress: 100, errorMessage: null });
          } else if (ev.status === 'installed') {
            clearPlayListener();
            set({ status: 'upToDate', visible: false, progress: 100, errorMessage: null });
          } else if (ev.status === 'canceled') {
            clearPlayListener();
            set({ status: 'available', progress: 0, errorMessage: null });
          } else if (ev.status === 'failed') {
            clearPlayListener();
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
            set({
              status: 'error',
              progress: 0,
              errorMessage: `play_install_error_${ev.installErrorCode}`,
            });
          }
        });
      }

      set({
        status: 'downloading',
        visible: true,
        progress: 6,
        bytesDownloaded: 0,
        totalBytesToDownload: 0,
        errorMessage: null,
      });

      try {
        const outcome = await startPlayUpdate(immediate);
        if (outcome === 'downloaded') {
          clearPlayListener();
          set({ status: 'ready', progress: 100, errorMessage: null });
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
          if (immediate) {
            await completePlayUpdate().catch(() => {});
          }
        } else if (outcome === 'cancelled') {
          clearPlayListener();
          set({ status: 'available', progress: 0, errorMessage: null });
        } else if (outcome === 'not_available' || outcome === 'not_allowed' || outcome === 'unsupported') {
          clearPlayListener();
          set({ status: 'upToDate', source: 'none', visible: false, progress: 0 });
        } else if (outcome === 'accepted' && immediate) {
          // Google Play Immediate flow handles full download + restart natively.
          set({ status: 'ready', progress: 100, errorMessage: null });
        }
        // For FLEXIBLE + 'accepted', live events from subscribePlayUpdateState drive progress -> 'ready'.
      } catch (err: any) {
        clearPlayListener();
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        set({
          status: 'error',
          progress: 0,
          errorMessage: err?.message || 'play_update_failed',
        });
      }
      return;
    }

    // --- Branch B: Expo EAS OTA Update (JS/UI bundle update directly inside the app) ---
    if (__DEV__ || !Updates.isEnabled) {
      set({ status: 'upToDate', visible: false });
      return;
    }

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    clearProgressTimer();
    set({
      status: 'downloading',
      visible: true,
      progress: 8,
      bytesDownloaded: 0,
      totalBytesToDownload: 0,
      errorMessage: null,
    });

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
        setTimeout(() => {
          if (get().status === 'ready' && get().source === 'ota') {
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
    const { source } = get();
    try {
      if (source === 'play') {
        await completePlayUpdate();
      } else {
        await Updates.reloadAsync();
      }
    } catch {
      set({ status: 'error', errorMessage: 'reload_failed' });
    }
  },

  dismissModal: () => {
    const { status, source, updateId } = get();
    if (status === 'downloading') {
      // Google Play Flexible updates continue downloading natively in the background.
      if (source === 'play') {
        set({ visible: false });
      }
      return;
    }
    set({
      visible: false,
      dismissedUpdateId: updateId ?? get().dismissedUpdateId,
    });
  },

  openModal: () => {
    set({ visible: true });
  },
}));
