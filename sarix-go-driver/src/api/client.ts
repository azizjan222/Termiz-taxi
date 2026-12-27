import axios, { AxiosInstance, AxiosError } from 'axios';
import * as SecureStore from 'expo-secure-store';
import Constants from 'expo-constants';

const TOKEN_KEY = 'sarixgo_driver_token';

const API_URL =
  process.env.EXPO_PUBLIC_API_URL ||
  (Constants.expoConfig?.extra as any)?.apiBaseUrl ||
  'https://termiz-taxi-production.up.railway.app';

export const WS_URL =
  process.env.EXPO_PUBLIC_WS_URL ||
  API_URL.replace(/^http/, 'ws') + '/ws';

export const BOT_USERNAME =
  process.env.EXPO_PUBLIC_BOT_USERNAME || 'termizsariosiyotaxi_bot';

export const api: AxiosInstance = axios.create({
  baseURL: API_URL,
  timeout: 20000,
  headers: { 'Content-Type': 'application/json' },
});

/**
 * Called once when the server rejects our token.
 *
 * Registered from the root layout rather than imported directly: the driver store already
 * imports this module, so importing it back here would be a cycle. It also must NOT be an
 * API call — the token is gone by then, so any request would 401 again and re-enter this
 * handler.
 */
type UnauthorizedHandler = () => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;
let unauthorizedFired = false;

export function setUnauthorizedHandler(fn: UnauthorizedHandler | null) {
  unauthorizedHandler = fn;
  unauthorizedFired = false;
}

/** Fire the session-expired handler at most once per session. */
export function notifyUnauthorized() {
  if (unauthorizedFired) return;
  unauthorizedFired = true;
  try {
    unauthorizedHandler?.();
  } catch {}
}

// In-memory cache backed by SecureStore. Reading Android Keystore on every single
// request can transiently fail or race during background wake-ups / deep links, which
// previously sent requests without Authorization or opened WebSockets with an empty token.
let cachedToken: string | null | undefined = undefined;

export const getAuthToken = async (): Promise<string | null> => {
  if (cachedToken !== undefined) return cachedToken;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const tok = await SecureStore.getItemAsync(TOKEN_KEY);
      cachedToken = tok ?? null;
      return cachedToken;
    } catch {
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
      }
    }
  }
  // Transient SecureStore read error: do not overwrite an unknown state permanently.
  return null;
};

export const setAuthToken = async (t: string, options?: { persist?: boolean }) => {
  cachedToken = t;
  unauthorizedFired = false;
  if (options?.persist === false) {
    try {
      await SecureStore.deleteItemAsync(TOKEN_KEY);
    } catch {}
    return;
  }
  await SecureStore.setItemAsync(TOKEN_KEY, t);
};

export const persistCurrentAuthToken = async () => {
  if (!cachedToken) return;
  await SecureStore.setItemAsync(TOKEN_KEY, cachedToken);
};

export const clearAuthToken = async () => {
  cachedToken = null;
  try {
    await SecureStore.deleteItemAsync(TOKEN_KEY);
  } catch {}
};

api.interceptors.request.use(async (config) => {
  const token = await getAuthToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

const AUTH_ENDPOINTS = [
  '/api/driver/telegram/',
  '/api/driver/google',
  '/api/driver/verify-otp',
  '/api/driver/request-otp',
];

function extractBearerToken(headers: any): string | null {
  if (!headers) return null;
  const raw =
    headers.Authorization ||
    headers.authorization ||
    (typeof headers.get === 'function' ? headers.get('Authorization') : null);
  if (typeof raw !== 'string' || !raw.startsWith('Bearer ')) return null;
  return raw.slice(7).trim() || null;
}

api.interceptors.response.use(
  (r) => r,
  async (e: AxiosError) => {
    if (e.response?.status === 401) {
      const cfg = e.config as (typeof e.config & { _skipUnauthorizedHandler?: boolean }) | undefined;
      const url = cfg?.url || '';
      const isAuthEndpoint = AUTH_ENDPOINTS.some((p) => url.includes(p));
      const reqToken = extractBearerToken(cfg?.headers);
      // Ignore a 401 from an older in-flight request if we are already signed out or the
      // user has already signed in with a newer token.
      const matchesCurrentToken = Boolean(cachedToken && reqToken && reqToken === cachedToken);

      if (!isAuthEndpoint && matchesCurrentToken) {
        await clearAuthToken();
        if (!cfg?._skipUnauthorizedHandler) {
          // Previously this only dropped the token and left the store believing the driver was
          // still signed in. Nothing re-validated afterwards, so the app kept showing "Onlayn"
          // while every request and the realtime socket failed — the driver silently received
          // no orders at all until they reinstalled.
          notifyUnauthorized();
        }
      }
    }
    return Promise.reject(e);
  }
);

export { API_URL };
