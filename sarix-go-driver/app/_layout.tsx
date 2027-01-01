import React, { useEffect, useRef, useState } from 'react';
import { Stack, router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Alert, AppState } from 'react-native';

import i18n, { initI18n } from '../src/i18n';
import { setUnauthorizedHandler } from '../src/api/client';
import { needsDriverProfileCompletion, useDriverStore } from '../src/store/driver';
import { useThemeStore } from '../src/store/theme';
import {
  registerPushToken,
  isPushRegistered,
  addNotificationReceivedListener,
  addNotificationResponseListener,
  getLastNotificationResponseAsync,
  stopAlert,
} from '../src/services/notifications';
import { addNotification, syncAnnouncements } from '../src/services/notificationHistory';
import * as realtime from '../src/services/realtime';
// Imported for its side effect too: the background-location task must be registered with
// TaskManager during startup, in EVERY JS context — including the headless one the OS
// creates after the app has been killed. Registering it from a screen would be too late.
import {
  syncBackgroundLocationState,
  startOnlineBackgroundWatch,
  stopOnlineBackgroundWatch,
  checkNewOrdersInBackground,
} from '../src/services/backgroundLocation';
import { AnimatedSplash } from '../src/components/AnimatedSplash';
import { ForceUpdateModal } from '../src/components/ForceUpdateModal';
import { InAppUpdateModal } from '../src/components/InAppUpdateModal';
import { MaintenanceModal } from '../src/components/MaintenanceModal';
import { useAppUpdate } from '../src/hooks/useAppUpdate';
import { CrashScreen } from '../src/components/CrashScreen';

/**
 * Catch render errors for the whole app.
 *
 * expo-router renders the `ErrorBoundary` exported from a layout instead of that segment's
 * tree when it throws; exported from the ROOT layout it covers every screen. Without it a
 * render exception produced a blank screen with no message and no way out. Added here as
 * well as in the passenger app: a driver staring at a blank screen cannot take orders, and
 * the failure would be just as unreportable.
 */
export { CrashScreen as ErrorBoundary };

// Module-level session latch: when Android destroys & recreates MainActivity after hours
// in the background while the foreground location service kept the JS runtime alive,
// RootLayout remounts in the SAME process. Skipping the splash replay makes reopening
// instant and eliminates mid-animation splash freezes on Fabric surface re-attachment.
let hasBootstrappedSession = false;

export default function RootLayout() {
  const [ready, setReady] = useState(hasBootstrappedSession);
  const [splashDone, setSplashDone] = useState(hasBootstrappedSession);
  const splashMountedAtRef = useRef(Date.now());
  const lastDriverRefreshAtRef = useRef(Date.now());
  const splashDoneRef = useRef(splashDone);
  useEffect(() => {
    splashDoneRef.current = splashDone;
  }, [splashDone]);
  const {
    forceUpdate,
    maintenance,
    checkAppUpdate,
    recheckForceUpdate,
    recheckMaintenance,
  } = useAppUpdate(ready);
  const loadDriver = useDriverStore((s) => s.loadDriver);
  const isAuth = useDriverStore((s) => s.isAuthenticated);
  const isOnline = useDriverStore((s) => s.isOnline);
  const driver = useDriverStore((s) => s.driver);
  const isProfileComplete = isAuth && !needsDriverProfileCompletion(driver);
  const themeInit = useThemeStore((s) => s.init);
  const themeColors = useThemeStore((s) => s.colors);
  const isDark = useThemeStore((s) => s.isDark);

  useEffect(() => {
    let cancelled = false;
    const withTimeout = <T,>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
      new Promise<T>((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve(fallback);
          }
        }, ms);
        promise
          .then((val) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(val);
            }
          })
          .catch(() => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(fallback);
            }
          });
      });

    // If this JS runtime already bootstrapped earlier (e.g., Activity recreated after long
    // idle while the foreground service stayed alive), silently refresh state without
    // re-blocking the UI on the splash screen.
    if (hasBootstrappedSession) {
      loadDriver().catch(() => {});
      syncBackgroundLocationState().catch(() => {});
      checkAppUpdate().catch(() => true);
      return;
    }

    // Hard upper bound: never leave the driver frozen on the splash screen even if a
    // native storage/location module stalls on cold start.
    const hardTimer = setTimeout(() => {
      if (!cancelled) {
        hasBootstrappedSession = true;
        setReady(true);
      }
    }, 3000);

    (async () => {
      try {
        await Promise.all([
          withTimeout(initI18n(), 1800, 'uz'),
          withTimeout(themeInit(), 1200, undefined),
          withTimeout(loadDriver(), 2500, undefined),
        ]);
        // Reconcile background location & app config without blocking splash dismissal.
        syncBackgroundLocationState().catch(() => false);
        checkAppUpdate().catch(() => true);
      } finally {
        clearTimeout(hardTimer);
        hasBootstrappedSession = true;
        if (!cancelled) setReady(true);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(hardTimer);
    };
    // One-time bootstrap (i18n/theme/driver); store actions are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Absolute splash watchdog: guarantees splashDone flips to true both via timer AND
  // immediately on AppState 'active' if Android suspended timers while backgrounded/dozing.
  useEffect(() => {
    if (splashDone) return;
    const absoluteTimer = setTimeout(() => {
      hasBootstrappedSession = true;
      setReady(true);
      setSplashDone(true);
    }, 3500);
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && Date.now() - splashMountedAtRef.current >= 2200) {
        hasBootstrappedSession = true;
        setReady(true);
        setSplashDone(true);
      }
    });
    return () => {
      clearTimeout(absoluteTimer);
      sub.remove();
    };
  }, [splashDone]);

  // Register the push token after auth, and keep retrying until it succeeds.
  //
  // This used to be a single fire-and-forget attempt with the error thrown away. One
  // failure — permission not granted yet, no network at launch — left the driver without a
  // token for the whole install, and nothing surfaced it: the backend skips tokenless
  // drivers, so those orders are not even logged as failed sends. Admin diagnostics found
  // 3 of 5 online drivers like that, receiving orders only while the app was open.
  //
  // Retrying when the app returns to the foreground covers the recoverable cases (network
  // came back, permission granted later from Settings).
  useEffect(() => {
    if (!(isProfileComplete && ready && splashDone)) return;
    let cancelled = false;

    const attempt = () => {
      if (cancelled) return;
      if (isPushRegistered() && driver?.has_push_token !== false) return;
      registerPushToken(true).catch(() => {
        // registerPushToken already logs; never let this reject unhandled.
      });
    };

    attempt();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') attempt();
    });
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, [isProfileComplete, ready, splashDone, driver?.has_push_token]);

  // Pull admin announcements once signed in, and again whenever the app is brought back
  // to the foreground. Push is not a reliable delivery channel — it needs a registered
  // token on a real device — so this sync is what actually makes a broadcast arrive.
  useEffect(() => {
    if (!(isProfileComplete && ready && splashDone)) return;
    syncAnnouncements().catch(() => {});
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') syncAnnouncements().catch(() => {});
    });
    return () => sub.remove();
  }, [isProfileComplete, ready, splashDone]);

  // Session expiry: the server rejected our token (HTTP 401, or the realtime socket's
  // "unauthorized" frame). Sign the driver out locally and send them to login.
  //
  // Without this the app stayed on the orders screen showing the green "Onlayn" pill while
  // every request failed and the socket reconnect-looped — the driver received no orders
  // and nothing on screen said why.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      const wasAuthenticated = useDriverStore.getState().isAuthenticated;
      const uiMounted = splashDoneRef.current;
      realtime.disconnect();
      stopOnlineBackgroundWatch().catch(() => {});
      useDriverStore.getState().expireSession();
      // Only show the "session expired" alert if the driver was already signed in and
      // actively using the mounted app. Cold-start token checks or stray requests before
      // splash finishes (or on /language / /login) silently clear the stale token so the
      // app lands cleanly on /login without a modal error popup.
      if (wasAuthenticated && uiMounted) {
        router.replace('/login');
        Alert.alert(i18n.t('common.error'), i18n.t('more.sessionExpired'));
      }
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  // App-wide realtime order socket: connect once the driver is authenticated and the
  // navigation stack is mounted, disconnect on logout / id loss.
  useEffect(() => {
    if (ready && splashDone && isProfileComplete && driver?.telegram_id) {
      realtime.connect(driver.telegram_id);
      return () => {
        realtime.disconnect();
      };
    }
  }, [ready, splashDone, isProfileComplete, driver?.telegram_id]);

  // Keep the Android Foreground Service & background order watcher active whenever the
  // driver is Online so new orders trigger loud notifications even when the app is
  // minimized, another app is in front, or the phone screen is locked.
  useEffect(() => {
    if (!ready || !splashDone || !isProfileComplete) return;
    if (isOnline && driver?.is_verified) {
      startOnlineBackgroundWatch({
        labels: {
          title: `Sarix Driver — ${i18n.t('home.online')}`,
          body: i18n.t('home.noOrdersHint'),
        },
      }).catch(() => {});

      const pollTimer = setInterval(() => {
        const st = useDriverStore.getState();
        if (!st.isAuthenticated || !st.isOnline) return;
        if (!realtime.isOpen() && st.driver?.telegram_id) {
          realtime.connect(st.driver.telegram_id);
        }
        checkNewOrdersInBackground().catch(() => {});
      }, 8000);

      return () => {
        clearInterval(pollTimer);
      };
    } else if (!isOnline) {
      stopOnlineBackgroundWatch().catch(() => {});
    }
  }, [ready, splashDone, isAuth, isOnline, driver?.is_verified]);

  // Reconnect when the app changes state (foreground or background while online)
  // and the socket is not OPEN (the manager is idempotent, so a redundant call is a no-op).
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (!splashDoneRef.current) return;
      const st = useDriverStore.getState();
      if (!st.isAuthenticated) return;
      if (nextState === 'active' && Date.now() - lastDriverRefreshAtRef.current > 120000) {
        lastDriverRefreshAtRef.current = Date.now();
        st.loadDriver().catch(() => {});
      }
      if ((nextState === 'active' || st.isOnline) && !realtime.isOpen()) {
        const id = st.driver?.telegram_id;
        if (id) realtime.connect(id);
      }
      if (st.isOnline && st.driver?.is_verified) {
        checkNewOrdersInBackground().catch(() => {});
      }
    });
    return () => sub.remove();
  }, []);

  // Persist every received push notification into the in-app history.
  useEffect(() => {
    const sub = addNotificationReceivedListener((notification) => {
      const content = notification?.request?.content;
      if (!content) return;
      // Skip our own local "new order" alert (already saved via the WebSocket handler).
      if ((content.data as any)?.alert === true) return;
      addNotification({
        title: content.title || i18n.t('notifications.fallbackTitle'),
        body: content.body || '',
        type: (content.data as any)?.type,
        data: (content.data as any) || {},
      });
    });
    return () => sub.remove();
  }, []);

  // Tapping a notification must open the thing it is about. `addNotificationResponseListener`
  // existed but was never wired up, so a driver who tapped a new-order push just landed on
  // whatever screen was already open. Tapping also silences the loud alarm.
  useEffect(() => {
    let handledResponseId: string | null = null;

    const handleResponse = (response: any) => {
      if (!response?.notification) return;
      const responseId = response.notification.request?.identifier;
      if (responseId && handledResponseId === responseId) return;
      if (responseId) handledResponseId = responseId;

      stopAlert();

      const data = (response?.notification?.request?.content?.data || {}) as any;
      if (
        data.type === 'order_cancelled' ||
        data.type === 'order_expired' ||
        data.type === 'order_completed'
      ) {
        return;
      }

      if (!useDriverStore.getState().isAuthenticated) return;

      const orderId = data.order_id ?? data.orderId;
      if (data.type === 'new_order') {
        if (orderId != null && Number.isFinite(Number(orderId))) {
          router.push({ pathname: '/(main)/orders', params: { order_id: String(orderId) } });
        } else {
          router.push('/(main)/orders');
        }
        return;
      }

      if (orderId == null) return;

      const numericId = Number(orderId);
      if (!Number.isFinite(numericId)) return;
      router.push(`/order/${numericId}`);
    };

    if (ready && splashDone && isAuth) {
      getLastNotificationResponseAsync()
        .then((res) => {
          if (res) handleResponse(res);
        })
        .catch(() => {});
    }

    const sub = addNotificationResponseListener(handleResponse);
    return () => sub.remove();
  }, [ready, splashDone, isAuth]);

  // `ready` is forwarded so the splash only starts fading out once bootstrap is
  // done — otherwise a slow boot would leave an empty screen after the fade.
  if (!ready || !splashDone) {
    return <AnimatedSplash ready={ready} onFinish={() => setSplashDone(true)} />;
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <ForceUpdateModal
          visible={forceUpdate.show}
          updateUrl={forceUpdate.url}
          onRetry={recheckForceUpdate}
        />
        <MaintenanceModal
          visible={maintenance && !forceUpdate.show}
          onRetry={recheckMaintenance}
        />
        <InAppUpdateModal suppressed={forceUpdate.show || maintenance} />
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: themeColors.background },
            animation: 'slide_from_right',
          }}
        >
          <Stack.Screen name="index" />
          <Stack.Screen name="language" />
          <Stack.Screen name="login" />
          <Stack.Screen name="login-otp" />
          <Stack.Screen name="driver-documents" />
          <Stack.Screen name="(main)" />
          <Stack.Screen name="order/[id]" />
          <Stack.Screen name="ai-chat" options={{ presentation: 'modal' }} />
          <Stack.Screen name="top-up" />
          <Stack.Screen name="payment-history" />
          <Stack.Screen name="balance-history" />
          <Stack.Screen name="stats" />
          <Stack.Screen name="order-history" />
          <Stack.Screen name="notifications" />
          <Stack.Screen name="settings" />
          <Stack.Screen name="guide" />
          <Stack.Screen name="faq" />
          <Stack.Screen name="terms" />
          <Stack.Screen name="car-photo" />
          <Stack.Screen name="driver-info" />
          <Stack.Screen name="rate-passenger" />
          <Stack.Screen name="rating-info" />
        </Stack>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
