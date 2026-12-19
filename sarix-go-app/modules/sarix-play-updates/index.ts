import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

export interface PlayUpdateCheckResult {
  available: boolean;
  alreadyDownloaded: boolean;
  inProgress: boolean;
  immediateAllowed: boolean;
  flexibleAllowed: boolean;
  availableVersionCode: number;
  stalenessDays: number;
  updatePriority: number;
  installStatus: string;
  unavailableReason?: string;
}

export interface PlayUpdateStateEvent {
  status:
    | 'pending'
    | 'downloading'
    | 'downloaded'
    | 'installing'
    | 'installed'
    | 'failed'
    | 'canceled'
    | 'unknown';
  statusCode: number;
  bytesDownloaded: number;
  totalBytesToDownload: number;
  percent: number;
  installErrorCode: number;
}

interface NativeEventSubscription {
  remove?: () => void;
}

interface NativeSarixPlayUpdates {
  checkForUpdate(): Promise<PlayUpdateCheckResult>;
  startUpdate(immediate: boolean): Promise<string>;
  completeUpdate(): Promise<boolean>;
  addListener?: (
    eventName: string,
    listener: (event: PlayUpdateStateEvent) => void
  ) => NativeEventSubscription;
}

let cachedModule: NativeSarixPlayUpdates | null | undefined;

function getNativeModule(): NativeSarixPlayUpdates | null {
  if (Platform.OS !== 'android') return null;
  if (cachedModule !== undefined) return cachedModule;
  try {
    cachedModule = requireOptionalNativeModule<NativeSarixPlayUpdates>('SarixPlayUpdates');
  } catch {
    cachedModule = null;
  }
  return cachedModule ?? null;
}

export function isPlayUpdatesSupported(): boolean {
  return getNativeModule() !== null;
}

export async function checkPlayUpdate(): Promise<PlayUpdateCheckResult | null> {
  const mod = getNativeModule();
  if (!mod) return null;
  try {
    return await mod.checkForUpdate();
  } catch {
    return null;
  }
}

export async function startPlayUpdate(immediate = false): Promise<string> {
  const mod = getNativeModule();
  if (!mod) return 'unsupported';
  return mod.startUpdate(immediate);
}

export async function completePlayUpdate(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod) return false;
  return mod.completeUpdate();
}

export function subscribePlayUpdateState(
  listener: (event: PlayUpdateStateEvent) => void
): () => void {
  const mod = getNativeModule();
  if (!mod || typeof mod.addListener !== 'function') return () => {};
  try {
    const sub = mod.addListener('onPlayUpdateState', listener);
    return () => {
      try {
        sub?.remove?.();
      } catch {
        // Ignore cleanup errors
      }
    };
  } catch {
    return () => {};
  }
}
