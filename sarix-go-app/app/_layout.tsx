import React, { useEffect, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import { Stack, router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import i18n, { initI18n } from '../src/i18n';
import { setUnauthorizedHandler } from '../src/api/client';
import { needsProfileCompletion, useAuthStore } from '../src/store/auth';
import { useOrderStore } from '../src/store/order';
import { useThemeStore } from '../src/store/theme';
import { ForceUpdateModal } from '../src/components/ForceUpdateModal';
import { InAppUpdateModal } from '../src/components/InAppUpdateModal';
import { MaintenanceModal } from '../src/components/MaintenanceModal';
import { AnimatedSplash } from '../src/components/AnimatedSplash';
import { useAppUpdate } from '../src/hooks/useAppUpdate';
import {
  registerPushToken,
  addNotificationReceivedListener,
  addNotificationResponseListener,
  getLastNotificationResponseAsync,
  presentLocalNotification,
  wasChatMessageAlerted,
} from '../src/services/notifications';
import { addNotification, syncAnnouncements } from '../src/services/notificationHistory';
import { connectPassengerSocket } from '../src/services/passengerSocket';
import { CrashScreen } from '../src/components/CrashScreen';

/**
 * Catch render errors for the whole app.
 *
 * expo-router renders the `ErrorBoundary` exported from a layout instead of that segment's
 * tree when it throws; exported from the ROOT layout it covers every screen. Without it a
 * render exception produced a blank screen with no message and no way out — the app looked
 * frozen and the failure was unreportable.
 */
export { CrashScreen as ErrorBoundary };

export default function RootLayout() {
  const [ready, setReady] = useState(false);
  const [splashDone, setSplashDone] = useState(false);
  const splashDoneRef = useRef(false);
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
  const loadUser = useAuthStore((s) => s.loadUser);
  const isAuth = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);
  const userId = user?.id;
  const isProfileComplete = isAuth && !needsProfileCompletion(user);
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

    const hardTimer = setTimeout(() => {
      if (!cancelled) setReady(true);
    }, 4500);

    (async () => {
      try {
        await withTimeout(initI18n(), 2000, 'uz');
        await withTimeout(themeInit(), 1500, undefined);
        await withTimeout(loadUser(), 3500, undefined);
        // Check force-update / maintenance in the background without blocking splash dismissal.
        checkAppUpdate().catch(() => true);
      } finally {
        clearTimeout(hardTimer);
        if (!cancelled) setReady(true);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(hardTimer);
    };
    // One-time bootstrap (i18n/theme/user/config); store actions are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Safety net: if AnimatedSplash ever fails to fire onFinish after bootstrap is ready,
  // dismiss the splash so the app cannot remain stuck on the wordmark screen.
  useEffect(() => {
    if (!ready || splashDone) return;
    const timer = setTimeout(() => setSplashDone(true), 3200);
    return () => clearTimeout(timer);
  }, [ready, splashDone]);

  // Session expiry: the server rejected our token. Sign the user out locally and send them
  // to the login flow. Without this the app kept rendering a signed-in UI (Home greeting
  // the user by name, History showing "no orders") while every request failed.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      const wasAuthenticated = useAuthStore.getState().isAuthenticated;
      const uiMounted = splashDoneRef.current;
      useAuthStore.getState().expireSession();
      if (wasAuthenticated && uiMounted) {
        router.replace('/(auth)/telegram-login');
        Alert.alert(i18n.t('common.error'), i18n.t('errors.sessionExpired'));
      }
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  // Register push token after auth, with foreground retry if initial registration failed.
  const pushRegisteredRef = useRef(false);
  useEffect(() => {
    if (!isProfileComplete || !ready || !splashDone) {
      pushRegisteredRef.current = false;
      return;
    }
    const ensurePush = () => {
      if (pushRegisteredRef.current) return;
      registerPushToken()
        .then((ok) => {
          if (ok) pushRegisteredRef.current = true;
        })
        .catch(() => {});
    };
    ensurePush();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') ensurePush();
    });
    return () => sub.remove();
  }, [isProfileComplete, ready, splashDone]);

  // Pull admin announcements once signed in, and again whenever the app is brought back
  // to the foreground. Push is not a reliable delivery channel — it needs a registered
  // token on a real device — so this sync is what actually makes a broadcast arrive.
  useEffect(() => {
    if (!isProfileComplete || !ready || !splashDone) return;
    syncAnnouncements().catch(() => {});
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') syncAnnouncements().catch(() => {});
    });
    return () => sub.remove();
  }, [isProfileComplete, ready, splashDone]);

  // Global passenger WebSocket so chat messages from the driver alert the passenger
  // even when they are on the Home, History, or Profile tab (not only on /order/[id]).
  useEffect(() => {
    if (!isProfileComplete || !ready || !splashDone || !userId) return;
    const ORDER_STATUS_EVENTS = new Set([
      'order_accepted',
      'order_started',
      'driver_arrived',
      'order_completed',
      'order_cancelled',
      'order_expired',
    ]);
    const handle = connectPassengerSocket({
      userId,
      onMessage: (msg) => {
        if (ORDER_STATUS_EVENTS.has(msg.type)) {
          useOrderStore.getState().bumpOrderEvent();
        }
        if (
          msg.type === 'order_message' &&
          msg.order_id &&
          msg.message &&
          msg.message.sender_role === 'driver'
        ) {
          const msgId = Number(msg.message.id);
          if (msgId && wasChatMessageAlerted(msgId)) return;
          const title = `💬 ${i18n.t('common.driver', 'Haydovchi')} (#${msg.order_id})`;
          const body = String(msg.message.text || '');
          presentLocalNotification(title, body, {
            type: 'order_message',
            order_id: msg.order_id,
            message_id: msgId,
          });
          addNotification({
            title,
            body,
            type: 'order_message',
            data: { order_id: msg.order_id, message_id: msgId },
          });
        }
      },
    });
    return () => handle.close();
  }, [isProfileComplete, ready, splashDone, userId]);

  // Persist every received push notification into the in-app history.
  useEffect(() => {
    const sub = addNotificationReceivedListener((notification) => {
      const content = notification?.request?.content;
      if (!content) return;
      if ((content.data as any)?._local === true) return;
      addNotification({
        title: content.title || i18n.t('notifHistory.fallbackTitle'),
        body: content.body || '',
        type: (content.data as any)?.type,
        data: (content.data as any) || {},
      });
    });
    return () => sub.remove();
  }, []);

  const handledNotifIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const handleResponse = (response: any) => {
      const notifId = response?.notification?.request?.identifier;
      if (notifId) {
        if (handledNotifIdsRef.current.has(notifId)) return;
        handledNotifIdsRef.current.add(notifId);
      }
      const data = (response?.notification?.request?.content?.data || {}) as any;
      if (!useAuthStore.getState().isAuthenticated) return;
      if (data.type === 'order_cancelled' || data.type === 'order_expired') return;
      const orderId = data.order_id ?? data.orderId;
      if (orderId == null) return;
      const numericId = Number(orderId);
      if (!Number.isFinite(numericId) || numericId <= 0) return;
      router.push(`/order/${numericId}`);
    };

    const sub = addNotificationResponseListener(handleResponse);
    if (ready && splashDone && isAuth) {
      getLastNotificationResponseAsync().then((last) => {
        if (last) handleResponse(last);
      });
    }
    return () => sub.remove();
  }, [ready, splashDone, isAuth]);

  // Show animated splash until both app is ready AND the exit animation finished.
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
          playUrl={forceUpdate.url}
          onRetry={recheckForceUpdate}
        />
        {/* Force update wins when both apply: it is the one the user can actually act on,
            and stacking two full-screen blockers would hide it behind a retry button that
            cannot succeed. */}
        <MaintenanceModal visible={maintenance && !forceUpdate.show} onRetry={recheckMaintenance} />
        <InAppUpdateModal suppressed={forceUpdate.show || maintenance} />
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: themeColors.background },
            animation: 'slide_from_right',
          }}
        >
          <Stack.Screen name="index" />
          <Stack.Screen name="(auth)" />
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="order-entry" />
          <Stack.Screen name="route-select" options={{ presentation: 'modal' }} />
          <Stack.Screen name="new-order" />
          <Stack.Screen name="tariff" />
          <Stack.Screen name="confirm-order" />
          <Stack.Screen name="searching" options={{ gestureEnabled: false }} />
          <Stack.Screen name="order/[id]" />
          <Stack.Screen name="ai-chat" options={{ presentation: 'modal' }} />
          <Stack.Screen name="rate-driver" />
          <Stack.Screen name="referral" />
          <Stack.Screen name="bonus-history" />
          <Stack.Screen name="settings" />
          <Stack.Screen name="saved-addresses" />
          <Stack.Screen name="notifications" />
          <Stack.Screen name="faq" />
          <Stack.Screen name="support" />
          <Stack.Screen name="terms" />
        </Stack>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
