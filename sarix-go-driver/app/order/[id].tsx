import React, { useEffect, useRef, useState, useMemo } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  Linking, Alert, Platform, ActivityIndicator, Image, Modal,
  TextInput, KeyboardAvoidingView, AppState,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import { describeApiError } from '../../src/api/errors';
import { useTranslation } from 'react-i18next';
import * as Location from 'expo-location';
import {
  startBackgroundLocation,
  stopBackgroundLocation,
  isBackgroundSending,
} from '../../src/services/backgroundLocation';

import { Icon, IconText, type IconName } from '../../src/components/Icon';
import {
  listMyActive,
  completeOrder,
  startTrip,
  markArrived,
  cancelOrder,
  updateDriverLocation,
  listDriverOrderMessages,
  sendDriverOrderMessage,
  type DriverOrder,
  type OrderChatMessage,
} from '../../src/api/driver';
import {
  playDriverStatusChime,
  playChatMessageAlert,
  wasChatMessageAlerted,
} from '../../src/services/notifications';
import { API_URL } from '../../src/api/client';
import { useDriverStore } from '../../src/store/driver';
import { useRealtimeStore } from '../../src/store/realtime';
import YandexMap, { type YandexMapHandle } from '../../src/components/YandexMap';
import {
  buildNavCandidates,
  buildNavCandidatesByText,
  buildNavTextQuery,
  deriveTarget,
  isEnRouteToDestination,
  deriveMapVisible,
  deriveMarkers,
  deriveInitialCenter,
  deriveShouldDrawRoute,
  haversineMeters,
  formatDistance,
  formatEta,
  formatOrderRouteAddress,
  ETA_AVG_SPEED_KMH,
  type Coords,
} from '../../src/components/driverMap.helpers';
import { typography, spacing, radius } from '../../src/theme';
import { useThemeStore } from '../../src/store/theme';
import { isAppForeground } from '../../src/utils/appForeground';
import type { ThemeColors } from '../../src/theme/colors-themed';
import { formatDepartureTime } from '../../src/utils/departureTime';

const CONTACT_WINDOW_MINUTES = 15;
// Live-distance watcher tuning: update the display on meter-level movement while
// throttling the backend broadcast to its existing ~10s cadence.
const WATCH_DISTANCE_INTERVAL_M = 10; // meters of movement that trigger an update
const WATCH_TIME_INTERVAL_MS = 2000;  // floor between updates (smoothing)
const BACKEND_MIN_INTERVAL_MS = 10000; // preserve the existing ~10s broadcast cadence
// Toggle for the optional ETA hint shown next to the live distance.
const ETA_HINT_ENABLED = true;
// How often to re-fetch the order. The realtime socket delivers cancellations instantly;
// this poll is the fallback for when it is down, so it does not need to be aggressive.
const ORDER_POLL_MS = 10000;

export default function OrderDetailScreen() {
  const { t } = useTranslation();
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { id, openCancel } = useLocalSearchParams<{ id: string; openCancel?: string }>();
  const numericOrderId = Number(id);
  const isValidOrderId = Number.isInteger(numericOrderId) && numericOrderId > 0;

  const [order, setOrder] = useState<DriverOrder | null>(null);
  const [loading, setLoading] = useState(false);
  const [remainingSec, setRemainingSec] = useState<number | null>(null);
  // Set the moment THIS order is cancelled (by the passenger) so the heavy live
  // effects (GPS watcher + map route redraw) stop immediately instead of running
  // behind the cancellation alert — which previously made the screen freeze.
  const [cancelled, setCancelled] = useState(false);

  // Set once the order is no longer among our active orders (cancelled / taken / done).
  const [gone, setGone] = useState(false);
  const goneHandledRef = useRef(false);
  // Set when the order was NEVER ours to begin with (opened by id without accepting it).
  // Kept apart from `gone` on purpose: "it disappeared while I was watching" is worth
  // warning about, "it was never in my list" is not — conflating the two is what made a
  // brand-new order announce itself as cancelled.
  const [notMine, setNotMine] = useState(false);
  // Only ever true after a poll actually found this order in our active list. `gone` must
  // not be inferred from a single absent response before that: absence then means "not
  // ours yet", not "no longer active".
  const everLoadedRef = useRef(false);
  // True once WE completed the ride, so the `gone` watcher treats the order leaving the
  // active list as the expected outcome rather than something to warn about.
  const completedByMeRef = useRef(false);
  // Synchronous in-flight guards for the irreversible actions on this screen.
  const startInFlightRef = useRef(false);
  const completeInFlightRef = useRef(false);
  const arrivedInFlightRef = useRef(false);
  const cancelInFlightRef = useRef(false);

  // Driver "Yetib keldim" arrival state + live waiting timer
  const [arrivedAtMs, setArrivedAtMs] = useState<number | null>(null);
  const [waitingSec, setWaitingSec] = useState(0);
  const [sendingArrived, setSendingArrived] = useState(false);

  // Driver cancel reason picker modal
  const [cancelModalVisible, setCancelModalVisible] = useState(false);
  const [selectedCancelReason, setSelectedCancelReason] = useState<string>('');
  const [cancellingOrder, setCancellingOrder] = useState(false);
  const openCancelConsumedRef = useRef(false);

  useEffect(() => {
    if (openCancel === '1' && order && !cancelled && !gone && !openCancelConsumedRef.current) {
      openCancelConsumedRef.current = true;
      setSelectedCancelReason('');
      setCancelModalVisible(true);
    }
  }, [openCancel, order, cancelled, gone]);

  // Imperative handle + live driver position for the in-app pickup map.
  const mapRef = useRef<YandexMapHandle>(null);
  const [driverCoords, setDriverCoords] = useState<Coords | null>(null);
  const [mapReady, setMapReady] = useState(false);

  // Live-location watcher lifecycle (kept in refs so re-renders don't restart it).
  const subscriptionRef = useRef<Location.LocationSubscription | null>(null);
  const lastSentAtRef = useRef(0);

  // In-app order chat state
  const [chatVisible, setChatVisible] = useState(false);
  const chatVisibleRef = useRef(false);
  const [messages, setMessages] = useState<OrderChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const chatScrollRef = useRef<ScrollView>(null);
  const lastSeenMsgIdRef = useRef<number | null>(null);

  useEffect(() => {
    chatVisibleRef.current = chatVisible;
    if (chatVisible) {
      setUnreadCount(0);
      setTimeout(() => chatScrollRef.current?.scrollToEnd({ animated: true }), 120);
    }
  }, [chatVisible]);

  const loadMessages = async () => {
    if (!isValidOrderId || cancelled || gone || notMine || !useDriverStore.getState().isAuthenticated) return;
    try {
      const res = await listDriverOrderMessages(numericOrderId);
      const list = res.messages || [];
      setMessages(list);
      const maxId = list.reduce((acc, m) => (m.id > acc ? m.id : acc), 0);
      if (lastSeenMsgIdRef.current === null) {
        lastSeenMsgIdRef.current = maxId;
        let trailingPassenger = 0;
        for (let i = list.length - 1; i >= 0; i -= 1) {
          if (list[i].sender_role === 'passenger') trailingPassenger += 1;
          else break;
        }
        if (!chatVisibleRef.current && trailingPassenger > 0) {
          setUnreadCount((c) => Math.max(c, trailingPassenger));
          const lastMsg = list[list.length - 1];
          const ageMs = lastMsg?.created_at
            ? Date.now() - new Date(lastMsg.created_at).getTime()
            : 0;
          if (
            lastMsg &&
            lastMsg.sender_role === 'passenger' &&
            ageMs >= 0 &&
            ageMs < 90000 &&
            !wasChatMessageAlerted(lastMsg.id)
          ) {
            playChatMessageAlert({
              orderId: numericOrderId,
              text: lastMsg.text,
              messageId: lastMsg.id,
            });
          }
        }
      } else if (maxId > lastSeenMsgIdRef.current) {
        const prevMax = lastSeenMsgIdRef.current;
        lastSeenMsgIdRef.current = maxId;
        const freshFromPassenger = list.filter(
          (m) => m.id > prevMax && m.sender_role === 'passenger'
        );
        if (freshFromPassenger.length > 0) {
          setTimeout(() => chatScrollRef.current?.scrollToEnd({ animated: true }), 80);
          if (!chatVisibleRef.current) {
            setUnreadCount((c) => c + freshFromPassenger.length);
          }
          const latest = freshFromPassenger[freshFromPassenger.length - 1];
          if (latest && !wasChatMessageAlerted(latest.id)) {
            playChatMessageAlert({
              orderId: numericOrderId,
              text: latest.text,
              messageId: latest.id,
            });
          }
        }
      }
    } catch {
      // Ignore transient poll errors
    }
  };

  useEffect(() => {
    if (!isValidOrderId || cancelled || gone || notMine) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        loadMessages();
      }
    });
    const chatPoll = setInterval(() => {
      if (isAppForeground()) {
        loadMessages();
      }
    }, 3500);
    return () => {
      sub.remove();
      clearInterval(chatPoll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, isValidOrderId, cancelled, gone, notMine]);

  // Load the order, then KEEP polling. This is the screen the driver lands on right
  // after accepting a ride, and it has no other refresh path: a single un-caught fetch
  // error used to leave `order` null forever, wedging the screen on "Yuklanmoqda..."
  // with no passenger phone, no navigation and no way to complete the trip.
  //
  // The poll used to be re-armed ONLY on failure, so on success the order was fetched
  // exactly once for the lifetime of the screen. The realtime socket was then the only way
  // to learn about a cancellation — and if it was down (backgrounded app, bad tunnel,
  // rejected token) the driver kept driving to a pickup that no longer existed, with the
  // 15-minute contact countdown still ticking.
  useEffect(() => {
    if (!isValidOrderId) {
      setNotMine(true);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let initialMissRetried = false;

    const load = async (forceFetch = false) => {
      if ((forceFetch || isAppForeground()) && useDriverStore.getState().isAuthenticated) {
        try {
          const orders = await listMyActive();
          if (!cancelled) {
            const o = orders.find((x) => x.id.toString() === String(id));
            if (o) {
              everLoadedRef.current = true;
              setOrder(o);
              setGone(false);
              setNotMine(false);
              loadMessages();
            } else if (everLoadedRef.current) {
              setGone(true);
            } else if (!initialMissRetried) {
              initialMissRetried = true;
              timer = setTimeout(() => load(true), 600);
              return;
            } else {
              setNotMine(true);
            }
          }
        } catch {
          // Network/API failure: keep whatever we already have and retry.
        }
      }
      if (!cancelled) timer = setTimeout(() => load(false), ORDER_POLL_MS);
    };

    load(true);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // The order stopped being active while we were looking at it. The realtime path handles
  // this instantly when the socket is up; this covers the case where it is not.
  useEffect(() => {
    if (!gone || goneHandledRef.current) return;
    // Whatever the reason the order left the active list — cancelled, taken, completed by
    // us — it is no longer something to report a position for. Runs before the
    // `completedByMeRef` early return below, because the completion path needs this too.
    stopBackgroundLocation().catch(() => {});
    // A ride the driver just finished themselves also disappears from listMyActive, so the
    // poll set `gone` and this fired "zakas endi faol emas" on top of the completion
    // dialog — and its OK button navigates to the orders list, pre-empting the jump to
    // /rate-passenger. The driver was told their finished ride had vanished and lost the
    // chance to rate the passenger. Completing is a normal exit, not a surprise.
    if (completedByMeRef.current) return;
    goneHandledRef.current = true;
    Alert.alert(t('common.attention'), t('more.orderNoLongerActive'), [
      { text: t('common.ok'), onPress: () => router.replace('/(main)/orders') },
    ]);
  }, [gone, t]);

  // React to a passenger cancelling THIS order in real time: the global realtime
  // handler already plays the one-time voice alert + vibration; here we surface an
  // on-screen message and send the driver back to the orders list. A seq baseline
  // captured on mount ensures we only react to cancellations that happen while this
  // screen is open (never a stale, pre-existing event).
  const lastEvent = useRealtimeStore((s) => s.lastEvent);
  const handledSeqRef = useRef<number | null>(null);
  useEffect(() => {
    if (handledSeqRef.current === null) {
      handledSeqRef.current = lastEvent?.seq ?? 0;
      return;
    }
    if (!lastEvent || lastEvent.seq <= handledSeqRef.current) return;
    handledSeqRef.current = lastEvent.seq;
    if (lastEvent.kind === 'order_cancelled' && String(lastEvent.orderId) === String(id)) {
      // Stop the live GPS watcher + map route redraw right away (see `cancelled`
      // guards below) so the screen can't keep doing heavy work behind the alert.
      setCancelled(true);
      // The trip is over, so the OS task must go too: it outlives this screen, and nothing
      // else on this path would ever shut it down.
      stopBackgroundLocation().catch(() => {});
      Alert.alert(
        t('notifications.orderCancelled'),
        t('notifications.orderCancelledBody'),
        [{ text: t('common.close'), onPress: () => router.replace('/(main)/orders') }],
        { cancelable: false },
      );
    } else if (
      lastEvent.kind === 'order_message' &&
      String(lastEvent.orderId) === String(id) &&
      lastEvent.message
    ) {
      const incoming = lastEvent.message;
      lastSeenMsgIdRef.current = Math.max(lastSeenMsgIdRef.current ?? 0, incoming.id);
      setMessages((prev) =>
        prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]
      );
      setTimeout(() => chatScrollRef.current?.scrollToEnd({ animated: true }), 80);
      if (!chatVisibleRef.current && incoming.sender_role === 'passenger') {
        setUnreadCount((c) => c + 1);
      }
    }
  }, [lastEvent, id, t]);

  // 15-minute contact-window countdown (based on accepted_at).
  useEffect(() => {
    if (!order?.accepted_at) {
      setRemainingSec(null);
      return;
    }
    const acceptedMs = new Date(order.accepted_at).getTime();
    const endMs = acceptedMs + CONTACT_WINDOW_MINUTES * 60 * 1000;
    const tick = () => {
      const left = Math.max(0, Math.floor((endMs - Date.now()) / 1000));
      setRemainingSec(left);
    };
    tick();
    const i = setInterval(tick, 1000);
    return () => clearInterval(i);
  }, [order?.accepted_at]);

  // Live waiting timer once driver taps "Yetib keldim"
  useEffect(() => {
    if (!arrivedAtMs || order?.status !== 'accepted') return;
    const tick = () => {
      setWaitingSec(Math.max(0, Math.floor((Date.now() - arrivedAtMs) / 1000)));
    };
    tick();
    const i = setInterval(tick, 1000);
    return () => clearInterval(i);
  }, [arrivedAtMs, order?.status]);

  const formatPrice = (p: number | null | undefined) =>
    (typeof p === 'number' && Number.isFinite(p) ? p : 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const mmss = (s: number) =>
    `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

  // Prominent disclosure for location & background location, shown BEFORE any OS prompt.
  //
  // This is a strict Google Play requirement: an app that requests location permissions
  // (including ACCESS_FINE_LOCATION and ACCESS_BACKGROUND_LOCATION) must first display a
  // prominent in-app disclosure explaining what data is collected, how it is used, and that
  // it is collected even when the app is closed or not in use.
  //
  // Rendered as a dedicated non-dismissible Modal so the driver must make an explicit choice
  // ("Roziman" / "Rad etish") and cannot accidentally bypass or dismiss it via back tap.
  const [disclosureVisible, setDisclosureVisible] = useState(false);
  const disclosureResolverRef = useRef<((accepted: boolean) => void) | null>(null);

  const answerDisclosure = (accepted: boolean) => {
    setDisclosureVisible(false);
    const resolve = disclosureResolverRef.current;
    disclosureResolverRef.current = null;
    if (resolve) {
      resolve(accepted);
    }
  };

  useEffect(() => {
    return () => {
      if (disclosureResolverRef.current) {
        const resolve = disclosureResolverRef.current;
        disclosureResolverRef.current = null;
        resolve(false);
      }
    };
  }, []);

  const confirmBackgroundTracking = () =>
    new Promise<boolean>((resolve) => {
      disclosureResolverRef.current = resolve;
      setDisclosureVisible(true);
    });

  // While the order is active, continuously watch the driver's GPS position. The
  // display, driver marker, and route refresh on every meter-level update, while the
  // backend broadcast (updateDriverLocation) is throttled to its existing ~10s cadence
  // so we don't increase backend traffic. A single subscription is kept at all times.
  useEffect(() => {
    if (cancelled || !order || !['accepted', 'in_progress'].includes(order.status)) return;
    let torndown = false;

    const onPosition = async (pos: Location.LocationObject) => {
      if (torndown) return;
      try {
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        // Always refresh the local display (distance, marker, route).
        setDriverCoords({ lat, lon });
        // Skip our POST while the OS task owns reporting, otherwise a foregrounded app
        // would send the same position twice. While the app is alive the task runs in this
        // same JS context, so the flag it sets is visible here.
        if (isBackgroundSending()) return;
        if (!useDriverStore.getState().isAuthenticated) return;
        // Throttle the backend broadcast to preserve the ~10s cadence.
        const now = Date.now();
        if (now - lastSentAtRef.current >= BACKEND_MIN_INTERVAL_MS) {
          await updateDriverLocation(lat, lon);
          lastSentAtRef.current = now;
        }
      } catch {}
    };

    (async () => {
      try {
        // Ask the background-location service first. It shows the prominent
        // in-app disclosure BEFORE any runtime location permission prompt, as required
        // by Google Play.
        await startBackgroundLocation({
          orderId: id,
          labels: {
            title: t('tracking.serviceTitle'),
            body: t('tracking.serviceBody'),
          },
          confirm: confirmBackgroundTracking,
        });
        if (torndown) return;

        // Read-only check: NEVER call `requestForegroundPermissionsAsync()` here, because if
        // the driver declined the prominent disclosure above, calling `request...` would
        // still pop up the OS runtime permission dialog without consent (violating Google
        // Play's Prominent Disclosure and Consent policy).
        const { status } = await Location.getForegroundPermissionsAsync();
        if (status !== 'granted' || torndown) return;

        const sub = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.Balanced,
            timeInterval: WATCH_TIME_INTERVAL_MS,
            distanceInterval: WATCH_DISTANCE_INTERVAL_M,
          },
          onPosition,
        );
        // If we were torn down while awaiting, remove immediately to keep <=1 active.
        if (torndown) {
          sub.remove();
          return;
        }
        subscriptionRef.current = sub;
      } catch {}
    })();

    return () => {
      torndown = true;
      subscriptionRef.current?.remove();
      subscriptionRef.current = null;
      // Deliberately NOT stopping background tracking here.
      //
      // This cleanup runs on every status change and whenever the driver simply navigates
      // away — back to the orders list, into the profile, anywhere. Stopping here meant
      // tracking survived the app being backgrounded only while this exact screen stayed
      // mounted, which defeats the point of handing the job to the OS in the first place.
      //
      // It also raced the re-run's `start`: both were fire-and-forget, and one interleaving
      // left the OS task stopped while `isBackgroundSending()` still reported true, so
      // neither path reported for the rest of the trip.
      //
      // Tracking is bound to the ORDER's lifetime instead — stopped when the trip completes,
      // when it is cancelled, when it leaves the active list, on sign-out, and by the task
      // itself once the backend reports no active orders.
    };
    // Re-subscribe only on the fields that matter; the full order object changes on
    // every poll, which would needlessly tear down/re-create the location watcher.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.id, order?.status, cancelled]);

  // Keep the in-app map in sync with the driver's movement. The target depends on the
  // trip stage: BEFORE pickup (accepted) it's the passenger's location; AFTER pickup
  // (in_progress) it's the destination. Draw/refit the driver->target route when both
  // points exist, otherwise just center on the target.
  useEffect(() => {
    if (!mapReady || cancelled) return;
    const target = deriveTarget(order);
    const driver = driverCoords;
    if (deriveShouldDrawRoute(driver, target)) {
      mapRef.current?.drawRoute([driver!.lat, driver!.lon], [target!.lat, target!.lon]);
      mapRef.current?.fitBounds(deriveMarkers(target, driver));
    } else if (target) {
      mapRef.current?.setCenter(target.lat, target.lon);
    }
    // Redraw only when the coordinate/stage fields change, not on every order poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, driverCoords, cancelled, order?.status, order?.from_lat, order?.from_lon, order?.to_lat, order?.to_lon]);

  const openNavigation = async () => {
    // Navigate to the current stage target: passenger pickup before pickup,
    // destination once the passenger is on board.
    const target = deriveTarget(order);
    let candidates: string[];
    let webFallback: string;

    if (target) {
      // We have a precise pin -> route straight to the coordinates.
      candidates = buildNavCandidates(target.lat, target.lon, Platform.OS === 'ios' ? 'ios' : 'android');
      webFallback = `https://yandex.com/maps/?rtext=~${target.lat}%2C${target.lon}&rtt=auto`;
    } else {
      // No coordinates (common for inter-city orders that only carry city/address
      // text) -> fall back to a Yandex SEARCH for the address text instead of failing.
      const query = buildNavTextQuery(order);
      if (!query) {
        // Truly nothing to navigate to: neither a pin nor an address/city.
        Alert.alert(
          t('common.error'),
          isEnRouteToDestination(order)
            ? t('more.locUnavailableDest')
            : order?.service_type === 'parcel'
              ? t('more.locUnavailableParcel')
              : t('more.locUnavailablePassenger'),
        );
        return;
      }
      candidates = buildNavCandidatesByText(query);
      webFallback = `https://yandex.com/maps/?text=${encodeURIComponent(query)}`;
    }

    // Try Yandex Navigator, then Yandex Maps app, then the web fallback.
    for (const url of candidates) {
      try {
        const ok = await Linking.canOpenURL(url);
        if (ok) {
          await Linking.openURL(url);
          return;
        }
      } catch {}
    }
    // Last resort: open Yandex Maps on the web (never Google Maps).
    Linking.openURL(webFallback).catch(() => {});
  };

  const callPassenger = () => {
    if (order?.passenger_phone) {
      Linking.openURL(`tel:${order.passenger_phone}`).catch(() => {});
    }
  };

  const openChat = () => {
    setChatVisible(true);
    loadMessages();
  };

  const handleSendChat = async (presetText?: string) => {
    const textToSend = (presetText ?? chatInput).trim();
    if (!textToSend || sendingChat) return;
    if (
      cancelled ||
      gone ||
      !order ||
      !['accepted', 'in_progress'].includes(order.status)
    ) {
      Alert.alert(t('common.attention'), t('order.chatClosedNotice'));
      return;
    }
    setSendingChat(true);
    if (!presetText) setChatInput('');
    try {
      const res = await sendDriverOrderMessage(order.id, textToSend);
      setMessages((prev) =>
        prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]
      );
      if (presetText) {
        setChatVisible(true);
      }
      setTimeout(() => chatScrollRef.current?.scrollToEnd({ animated: true }), 80);
    } catch (e: any) {
      if (!presetText) setChatInput(textToSend);
      if (e?.response?.status !== 401) {
        Alert.alert(t('common.error'), describeApiError(e, t));
      }
    } finally {
      setSendingChat(false);
    }
  };

  const recenterDriverMap = () => {
    const target = deriveTarget(order);
    const driver = driverCoords;
    if (deriveShouldDrawRoute(driver, target)) {
      mapRef.current?.fitBounds(deriveMarkers(target, driver));
    } else if (target) {
      mapRef.current?.setCenter(target.lat, target.lon);
    } else if (driver) {
      mapRef.current?.setCenter(driver.lat, driver.lon);
    }
  };

  const handleMarkArrived = async () => {
    if (arrivedInFlightRef.current || !isValidOrderId || sendingArrived) return;
    arrivedInFlightRef.current = true;
    setSendingArrived(true);
    try {
      await markArrived(numericOrderId);
      playDriverStatusChime('started');
      setArrivedAtMs(Date.now());
      setWaitingSec(0);
    } catch (e: any) {
      if (e?.response?.status !== 401) {
        Alert.alert(t('common.error'), describeApiError(e, t));
      }
    } finally {
      arrivedInFlightRef.current = false;
      setSendingArrived(false);
    }
  };

  const handleConfirmCancelOrder = async () => {
    if (cancelInFlightRef.current || !isValidOrderId || cancellingOrder) return;
    cancelInFlightRef.current = true;
    setCancellingOrder(true);
    try {
      const reasonText = selectedCancelReason.trim() || undefined;
      await cancelOrder(numericOrderId, reasonText);
      completedByMeRef.current = true;
      setCancelled(true);
      setCancelModalVisible(false);
      await stopBackgroundLocation().catch(() => {});
      router.replace('/(main)/orders');
    } catch (e: any) {
      cancelInFlightRef.current = false;
      if (e?.response?.status !== 401) {
        Alert.alert(t('common.error'), describeApiError(e, t));
      }
    } finally {
      setCancellingOrder(false);
    }
  };

  const handleStartTrip = () => {
    const parcel = order?.service_type === 'parcel';
    Alert.alert(
      parcel ? t('more.pickedQParcel') : t('more.pickedQPassenger'),
      parcel ? t('more.pickedBodyParcel') : t('more.pickedBodyPassenger'),
      [
        { text: t('common.no'), style: 'cancel' },
        {
          text: t('more.yesPickedUp'),
          onPress: async () => {
            if (startInFlightRef.current || !isValidOrderId) return;
            startInFlightRef.current = true;
            setLoading(true);
            try {
              const res = await startTrip(numericOrderId);
              playDriverStatusChime('started');
              if (res?.order) setOrder(res.order);
            } catch (e: any) {
              if (e?.response?.status !== 401) {
                Alert.alert(t('common.error'), describeApiError(e, t));
              }
            } finally {
              startInFlightRef.current = false;
              setLoading(false);
            }
          },
        },
      ],
    );
  };

  const handleComplete = () => {
    Alert.alert(t('order.complete'), t('more.completeQ'), [
      { text: t('common.no'), style: 'cancel' },
      {
        text: t('common.yes'),
        onPress: async () => {
          if (completeInFlightRef.current || !isValidOrderId) return;
          completeInFlightRef.current = true;
          setLoading(true);
          try {
            const passengerName = order?.passenger_name || '';
            const canRate = order?.can_rate_passenger === true;
            await completeOrder(numericOrderId);
            playDriverStatusChime('completed');
            completedByMeRef.current = true;
            await stopBackgroundLocation().catch(() => {});

            const done = () =>
              canRate
                ? router.replace({
                    pathname: '/rate-passenger',
                    params: { orderId: String(id), passengerName },
                  })
                : router.replace('/(main)/orders');

            Alert.alert(
              `✅ ${t('more.completedTitle')}`,
              t('more.completedBody'),
              [{ text: canRate ? t('rating.rateNow') : t('more.nextOrder'), onPress: done }],
              { onDismiss: done },
            );
          } catch (e: any) {
            completeInFlightRef.current = false;
            if (e?.response?.status !== 401) {
              Alert.alert(t('common.error'), describeApiError(e, t));
            }
            setLoading(false);
          }
        },
      },
    ]);
  };

  if (!order) {
    const isMissing = gone || notMine;
    return (
      <SafeAreaView style={styles.container} edges={['top']}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
            <Icon name="back" size={26} color={colors.primary} />
          </TouchableOpacity>
          <Text style={styles.title}>{id ? `#${id}` : ''}</Text>
          <View style={{ width: 40 }} />
        </View>
        <View style={styles.center}>
          {!isMissing ? (
            <>
              <ActivityIndicator size="large" color={colors.primary} style={{ marginBottom: 12 }} />
              <Text style={{ color: colors.textSecondary, textAlign: 'center', fontWeight: '600' }}>
                {t('common.loading')}
              </Text>
            </>
          ) : (
            <>
              <Text style={{ color: colors.textSecondary, textAlign: 'center', fontSize: 15 }}>
                {t('order.notFound')}
              </Text>
              <TouchableOpacity
                style={styles.emptyAction}
                onPress={() => router.replace('/(main)/orders')}
                activeOpacity={0.85}
              >
                <Text style={styles.emptyActionText}>{t('more.nextOrder')}</Text>
              </TouchableOpacity>
            </>
          )}
        </View>
      </SafeAreaView>
    );
  }

  const enRoute = isEnRouteToDestination(order);
  const isParcel = order.service_type === 'parcel';

  const bonusUsed = order.bonus_used ?? 0;
  const promoDiscount = order.promo_discount ?? 0;
  const payable = order.payable ?? order.price;
  const commissionEffective = order.commission_effective ?? null;
  const hasDiscount = !isParcel && bonusUsed + promoDiscount > 0;
  const isCardPayment =
    order.payment_method === 'card' || (order.note || '').toLowerCase().includes('karta');
  const serviceIcon: IconName = isParcel
    ? 'parcel'
    : order.service_type === 'full_car'
    ? 'car'
    : 'taxi';
  const serviceBadgeLabel = isParcel
    ? t('more.parcelLabel')
    : order.service_type === 'full_car'
    ? t('more.fullCarLabel')
    : t('more.taxi');
  const contactLabel = isParcel ? t('more.sender') : t('more.passenger');
  const pickupBannerText = isParcel ? t('more.goPickupParcel') : t('more.goPickupPassenger');
  const destBannerText = isParcel ? t('more.deliverParcel') : t('more.deliverPassenger');
  const pickedUpBtnText = isParcel ? t('more.pickedBtnParcel') : t('more.pickedBtnPassenger');
  const lastPassengerMessage = [...messages]
    .reverse()
    .find((m) => m.sender_role === 'passenger');
  const target = deriveTarget(order);
  const markerLabels = {
    pickup: `A • ${enRoute ? t('more.address') : isParcel ? t('more.sender') : t('more.passenger')}`,
    driver: `B • ${t('more.driverFallback')}`,
  };
  const distanceMeters = driverCoords && target ? haversineMeters(driverCoords, target) : NaN;
  let mapDistanceText: string | null = null;
  if (deriveMapVisible(order) && target !== null) {
    if (!driverCoords) {
      mapDistanceText = t('more.calculating');
    } else if (Number.isFinite(distanceMeters) && distanceMeters < 50) {
      mapDistanceText = t('order.nearbyShort');
    } else {
      const etaHint =
        ETA_HINT_ENABLED && Number.isFinite(distanceMeters)
          ? ` · ~${formatEta(distanceMeters, ETA_AVG_SPEED_KMH, t('stats.minutes'))}`
          : '';
      mapDistanceText = `${formatDistance(distanceMeters, {
        km: t('more.unitKm'),
        m: t('more.unitM'),
      })}${etaHint}`;
    }
  }

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {/* Clean Modern Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} activeOpacity={0.75}>
          <Icon name="back" size={22} color={colors.text} />
        </TouchableOpacity>
        <View style={styles.headerCenter}>
          <Text style={styles.title}>{t('order.orderNumber', { id: order.id })}</Text>
        </View>
        {!cancelled && !gone ? (
          <TouchableOpacity
            style={styles.headerCancelBtn}
            onPress={() => {
              setSelectedCancelReason('');
              setCancelModalVisible(true);
            }}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={t('order.cancelOrderBtn')}
          >
            <Icon name="cancelled" size={14} color={colors.error} />
            <Text style={styles.headerCancelBtnText} numberOfLines={1}>
              {t('order.cancelConfirmBtn')}
            </Text>
          </TouchableOpacity>
        ) : (
          <View style={styles.serviceChip}>
            <IconText
              name={serviceIcon}
              size={13}
              color={colors.primary}
              textStyle={styles.serviceChipText}
            >
              {serviceBadgeLabel}
            </IconText>
          </View>
        )}
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        {/* Compact Stage & Countdown Banner */}
        {enRoute ? (
          <View style={styles.destBanner}>
            <View style={styles.bannerTopRow}>
              <View style={styles.destIconCircle}>
                <Icon name="compass" size={20} color={colors.success} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.destBannerText}>{destBannerText}</Text>
                <Text style={styles.destBannerSub} numberOfLines={1}>
                  {formatOrderRouteAddress(order.to_address, order.to_city)}
                </Text>
              </View>
            </View>
            <View style={styles.stageStepsRow}>
              <View style={[styles.stageStepBar, styles.stageStepBarSuccess]} />
              <View style={[styles.stageStepBar, styles.stageStepBarSuccess]} />
            </View>
          </View>
        ) : remainingSec !== null && remainingSec > 0 ? (
          <View style={styles.timerBanner}>
            <View style={styles.bannerTopRow}>
              <View style={styles.timerIconCircle}>
                <Icon name="clock" size={18} color="#38BDF8" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.timerText} numberOfLines={1}>
                  {t('order.contactSubject', { subject: contactLabel })}
                </Text>
                <Text style={styles.timerSub} numberOfLines={1}>
                  {t('order.contactSubHint')}
                </Text>
              </View>
              <View style={styles.timerCountdownPill}>
                <Text style={styles.timerCountdown}>{mmss(remainingSec)}</Text>
              </View>
            </View>
            <View style={styles.stageStepsRow}>
              <View style={[styles.stageStepBar, styles.stageStepBarCyan]} />
              <View style={styles.stageStepBarDark} />
            </View>
          </View>
        ) : (
          <View style={styles.statusBanner}>
            <View style={styles.bannerTopRow}>
              <View style={styles.statusIconCircle}>
                <Icon
                  name={isParcel ? 'parcel' : 'taxi'}
                  size={20}
                  color={colors.primary}
                />
              </View>
              <Text style={styles.statusText}>{pickupBannerText}</Text>
            </View>
            <View style={styles.stageStepsRow}>
              <View style={[styles.stageStepBar, styles.stageStepBarPrimary]} />
              <View style={styles.stageStepBar} />
            </View>
          </View>
        )}

        {/* "Yetib keldim" stage & live waiting timer before picking up passenger */}
        {!enRoute && !cancelled && !gone && (
          arrivedAtMs ? (
            <View style={styles.arrivedWaitingCard}>
              <View style={styles.arrivedWaitingIcon}>
                <Icon name="accepted" size={20} color="#FFFFFF" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.arrivedWaitingTitle}>{t('order.arrivedNotified')}</Text>
                <Text style={styles.arrivedWaitingSub}>
                  {t('order.waitingTimeLabel', { time: mmss(waitingSec) })}
                </Text>
              </View>
              <View style={styles.arrivedTimerPill}>
                <Text style={styles.arrivedTimerText}>{mmss(waitingSec)}</Text>
              </View>
            </View>
          ) : (
            <TouchableOpacity
              style={styles.arrivedActionBtn}
              onPress={handleMarkArrived}
              disabled={sendingArrived}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={t('order.markArrivedBtn')}
            >
              {sendingArrived ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <>
                  <Icon name="location" size={18} color={colors.primary} />
                  <Text style={styles.arrivedActionBtnText}>{t('order.markArrivedBtn')}</Text>
                </>
              )}
            </TouchableOpacity>
          )
        )}

        {/* In-app map — driver position, target pin, and driver->target route. */}
        {deriveMapVisible(order) && (
          <View style={styles.mapCard}>
            <YandexMap
              ref={mapRef}
              initialLat={deriveInitialCenter(target, driverCoords).lat}
              initialLon={deriveInitialCenter(target, driverCoords).lon}
              initialZoom={14}
              markers={deriveMarkers(target, driverCoords, markerLabels)}
              onMapReady={() => setMapReady(true)}
              style={StyleSheet.absoluteFill}
            />
            {target === null && (
              <View style={styles.mapUnavailable} pointerEvents="none">
                <Text style={styles.mapUnavailableText}>
                  {enRoute
                    ? t('more.mapUnavailableDest')
                    : t('more.mapUnavailablePassenger')}
                </Text>
              </View>
            )}
            {mapDistanceText && (
              <View style={styles.mapDistanceBadge} pointerEvents="none">
                <IconText
                  name="location"
                  size={12}
                  color="#FFFFFF"
                  textStyle={styles.mapDistanceText}
                >
                  {mapDistanceText}
                </IconText>
              </View>
            )}
            <TouchableOpacity
              style={styles.mapRecenterBtn}
              onPress={recenterDriverMap}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={t('order.recenterMap')}
            >
              <Icon name="target" size={18} color={colors.primary} />
            </TouchableOpacity>
          </View>
        )}

        {/* Modern Passenger / Sender Card */}
        <View style={styles.card}>
          <View style={styles.passengerTopRow}>
            {order.passenger_photo_url ? (
              <Image
                source={{
                  uri: order.passenger_photo_url.startsWith('http')
                    ? order.passenger_photo_url
                    : `${API_URL}${order.passenger_photo_url}`,
                }}
                style={styles.avatar}
              />
            ) : (
              <View style={styles.avatar}>
                <Text style={styles.avatarText}>
                  {order.passenger_name?.[0]?.toUpperCase() || '?'}
                </Text>
              </View>
            )}
            <View style={{ flex: 1 }}>
              <Text style={styles.roleSmallLabel}>{contactLabel}</Text>
              <Text style={styles.passengerName} numberOfLines={1}>
                {order.passenger_name || t('more.passenger')}
              </Text>
              <TouchableOpacity onPress={callPassenger} activeOpacity={0.7}>
                <Text style={styles.passengerPhone}>{order.passenger_phone || '—'}</Text>
              </TouchableOpacity>
            </View>

            {/* Quick Fare & Payment Badge right on the passenger card */}
            <View style={styles.fareSummaryBadge}>
              <Text style={styles.fareSummaryPrice} numberOfLines={1}>
                {isParcel
                  ? t('more.negotiable')
                  : `${formatPrice(hasDiscount ? payable : order.price)} ${t('more.currency')}`}
              </Text>
              <Text style={styles.fareSummaryMethod}>
                {isCardPayment ? `💳 ${t('order.paymentCard')}` : `💵 ${t('order.paymentCash')}`}
              </Text>
            </View>
          </View>

          {/* Side-by-Side Labeled Action Buttons (Xabar yozish + Qo'ng'iroq) */}
          <View style={styles.contactActionsRow}>
            <TouchableOpacity
              style={styles.chatActionBtn}
              onPress={openChat}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={t('order.chatTitle')}
            >
              <Icon name="chat" size={18} color="#FFFFFF" />
              <Text style={styles.chatActionBtnText}>{t('order.writeMessage')}</Text>
              {unreadCount > 0 && (
                <View style={styles.unreadBadge}>
                  <Text style={styles.unreadBadgeText}>
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </Text>
                </View>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.callActionBtn}
              onPress={callPassenger}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={t('more.a11yCall', { subject: contactLabel })}
              accessibilityHint={t('more.a11yCallHint')}
            >
              <Icon name="phone" size={18} color="#FFFFFF" />
              <Text style={styles.callActionBtnText}>{t('order.callShort')}</Text>
            </TouchableOpacity>
          </View>

          {/* Inline Preview Banner when Passenger sends a message */}
          {lastPassengerMessage && (
            <TouchableOpacity
              style={[
                styles.latestMsgBanner,
                unreadCount > 0 && styles.latestMsgBannerUnread,
              ]}
              onPress={openChat}
              activeOpacity={0.85}
            >
              <View style={styles.latestMsgDot} />
              <View style={{ flex: 1 }}>
                <Text style={styles.latestMsgTitle}>
                  💬 {t('order.wroteMessage', { name: order.passenger_name || contactLabel })}
                </Text>
                <Text style={styles.latestMsgText} numberOfLines={2}>
                  {lastPassengerMessage.text}
                </Text>
              </View>
              <Text style={styles.latestMsgReply}>{t('order.replyArrow')}</Text>
            </TouchableOpacity>
          )}

          {/* 1-Tap Quick Driver Chat Templates */}
          {!cancelled && !gone && ['accepted', 'in_progress'].includes(order.status) ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.quickSmsRow}
            >
              {[
                t('order.quickChatArrived'),
                t('order.quickChat5Min'),
                t('order.quickChatOnWay'),
              ].map((msg) => (
                <TouchableOpacity
                  key={msg}
                  style={styles.quickSmsChip}
                  onPress={() => handleSendChat(msg)}
                  activeOpacity={0.8}
                >
                  <Text style={styles.quickSmsChipText}>{msg}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          ) : (
            <View style={styles.chatClosedInline}>
              <Text style={styles.chatClosedInlineText}>{t('order.chatClosedNotice')}</Text>
            </View>
          )}
        </View>

        {/* Parcel Recipient Card (if parcel has recipient info) */}
        {isParcel && (order.parcel_recipient_name || order.parcel_recipient_phone || order.parcel_payer) && (
          <View style={[styles.card, { marginTop: spacing.md }]}>
            <Text style={styles.cardTitle}>{t('order.parcelRecipient')}</Text>
            <View style={styles.passengerTopRow}>
              <View style={styles.avatar}>
                <Icon name="parcel" size={20} color={colors.textOnPrimary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.passengerName}>
                  {order.parcel_recipient_name || t('order.parcelRecipient')}
                </Text>
                {order.parcel_recipient_phone ? (
                  <Text style={styles.passengerPhone}>{order.parcel_recipient_phone}</Text>
                ) : null}
                {order.parcel_payer ? (
                  <Text style={[styles.passengerPhone, { color: colors.primary, fontWeight: '700', marginTop: 2 }]}>
                    {t(
                      order.parcel_payer === 'recipient'
                        ? 'order.parcelPayerRecipient'
                        : 'order.parcelPayerSender'
                    )}
                  </Text>
                ) : null}
              </View>
              {order.parcel_recipient_phone ? (
                <TouchableOpacity
                  style={styles.callCircleBtn}
                  onPress={() => Linking.openURL(`tel:${order.parcel_recipient_phone}`).catch(() => {})}
                  accessibilityRole="button"
                  accessibilityLabel={t('order.callRecipient')}
                >
                  <Icon name="phone" size={20} color={colors.textOnPrimary} />
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        )}

        {/* Modern Route Timeline & Payment Details Card */}
        <View style={[styles.card, { marginTop: spacing.md }]}>
          <Text style={styles.cardTitle}>{t('order.routeAndPayment')}</Text>

          {/* Visual Route Timeline Box */}
          <View style={styles.routeTimelineBox}>
            <View style={styles.routeStopRow}>
              <View style={[styles.routeDot, { backgroundColor: '#10B981' }]} />
              <View style={styles.routeStopTextWrap}>
                <Text style={[styles.routeStopLabel, { color: '#059669' }]}>
                  {t('order.fromPickupCap')}
                </Text>
                <Text style={styles.routeStopCity} numberOfLines={2}>
                  {formatOrderRouteAddress(order.from_address, order.from_city)}
                </Text>
              </View>
            </View>

            <View style={styles.routeConnectorLine} />

            <View style={styles.routeStopRow}>
              <View style={[styles.routeDot, { backgroundColor: colors.primary }]} />
              <View style={styles.routeStopTextWrap}>
                <Text style={[styles.routeStopLabel, { color: colors.primary }]}>
                  {t('order.toDropoffCap')}
                </Text>
                <Text style={styles.routeStopCity} numberOfLines={2}>
                  {formatOrderRouteAddress(order.to_address, order.to_city)}
                </Text>
              </View>
            </View>

            {order.landmark ? (
              <View style={styles.landmarkInlineBox}>
                <Icon name="pin" size={14} color={colors.primary} />
                <Text style={styles.landmarkInlineText} numberOfLines={2}>
                  {t('order.landmarkLabel')}: {order.landmark}
                </Text>
              </View>
            ) : null}
          </View>

          {/* Qo'shimcha talablar (extras — home pickup excluded as it is default) */}
          {(order.female_only || order.has_roof_rack || order.front_seat) && (
            <View style={styles.extrasSection}>
              <Text style={styles.extrasLabel}>{t('more.extras')}</Text>
              <View style={styles.extrasRow}>
                {order.front_seat && (
                  <View style={styles.extraTag}>
                    <Text style={styles.extraTagText}>💺 {t('order.frontSeatBadge')}</Text>
                  </View>
                )}
                {order.female_only && (
                  <View style={styles.extraTag}>
                    <IconText name="female" size={12} color={colors.primary} textStyle={styles.extraTagText}>
                      {t('more.femaleInCabin')}
                    </IconText>
                  </View>
                )}
                {order.has_roof_rack && (
                  <View style={styles.extraTag}>
                    <IconText name="luggage" size={12} color={colors.primary} textStyle={styles.extraTagText}>
                      {t('more.roofRack')}
                    </IconText>
                  </View>
                )}
              </View>
            </View>
          )}

          {/* Compact Details Rows */}
          <View style={styles.row}>
            <IconText name="clock" size={13} color={colors.textSecondary} textStyle={styles.label}>
              {t(isParcel ? 'more.dispatchTime' : 'more.departureTime')}
            </IconText>
            <Text style={styles.value}>{formatDepartureTime(order.departure_time, t)}</Text>
          </View>
          <View style={styles.divider} />
          {isParcel || order.service_type === 'full_car' ? (
            <View style={styles.row}>
              <IconText name={serviceIcon} size={13} color={colors.textSecondary} textStyle={styles.label}>
                {t('more.serviceType')}
              </IconText>
              <Text style={styles.value}>{serviceBadgeLabel}</Text>
            </View>
          ) : (
            <View style={styles.row}>
              <IconText name="people" size={13} color={colors.textSecondary} textStyle={styles.label}>
                {t('order.persons')}
              </IconText>
              <Text style={styles.value}>
                {t('more.peopleCount', { n: order.person_count })}
                {order.front_seat ? ` (${t('order.frontSeatBadge')})` : ''}
              </Text>
            </View>
          )}
          <View style={styles.divider} />
          <View style={styles.row}>
            <IconText name="card" size={13} color={colors.textSecondary} textStyle={styles.label}>
              {t('order.paymentMethodLabel')}
            </IconText>
            <View
              style={[
                styles.paymentBadge,
                isCardPayment ? styles.paymentBadgeCard : styles.paymentBadgeCash,
              ]}
            >
              <Text
                style={[
                  styles.paymentBadgeText,
                  isCardPayment ? styles.paymentBadgeTextCard : styles.paymentBadgeTextCash,
                ]}
              >
                {isCardPayment ? `💳 ${t('order.paymentByCard')}` : `💵 ${t('order.paymentCash')}`}
              </Text>
            </View>
          </View>
          <View style={styles.divider} />
          <View style={styles.row}>
            <IconText name="cash" size={13} color={colors.textSecondary} textStyle={styles.label}>
              {isParcel ? t('order.parcelFareLabel') : t('order.rideFareLabel')}
            </IconText>
            <Text
              style={[
                styles.value,
                { fontSize: 18, color: isParcel ? colors.info : (hasDiscount ? colors.text : colors.success) },
              ]}
            >
              {isParcel ? t('more.negotiable') : `${formatPrice(order.price)} ${t('more.currency')}`}
            </Text>
          </View>

          {hasDiscount && (
            <>
              {bonusUsed > 0 && (
                <>
                  <View style={styles.divider} />
                  <View style={styles.row}>
                    <IconText name="gift" size={12} color={colors.textSecondary} textStyle={styles.label}>
                      {t('order.bonusDiscount')}
                    </IconText>
                    <Text style={[styles.value, { color: colors.warning }]}>
                      -{formatPrice(bonusUsed)} {t('more.currency')}
                    </Text>
                  </View>
                </>
              )}
              {promoDiscount > 0 && (
                <>
                  <View style={styles.divider} />
                  <View style={styles.row}>
                    <IconText name="tag" size={12} color={colors.textSecondary} textStyle={styles.label}>
                      {t('order.promoDiscount')}
                    </IconText>
                    <Text style={[styles.value, { color: colors.warning }]}>
                      -{formatPrice(promoDiscount)} {t('more.currency')}
                    </Text>
                  </View>
                </>
              )}
              <View style={styles.divider} />
              <View style={styles.row}>
                <IconText name="cash" size={12} color={colors.success} textStyle={styles.label}>
                  {t('order.payable')}
                </IconText>
                <Text style={[styles.value, { fontSize: 18, color: colors.success }]}>
                  {formatPrice(payable)} {t('more.currency')}
                </Text>
              </View>
              {commissionEffective !== null && (
                <>
                  <View style={styles.divider} />
                  <View style={styles.row}>
                    <Text style={styles.label}>{t('order.commissionAfterDiscount')}</Text>
                    <Text style={[styles.value, { color: colors.textSecondary }]}>
                      -{formatPrice(commissionEffective)} {t('more.currency')}
                    </Text>
                  </View>
                </>
              )}
              <Text style={styles.discountNote}>{t('order.discountNote')}</Text>
            </>
          )}

          {!hasDiscount && order.use_bonus && !isParcel && (
            <Text style={styles.discountNote}>{t('order.mayUseBonus')}</Text>
          )}
        </View>

        {order.note && (
          <View style={[styles.card, { marginTop: spacing.md }]}>
            <Text style={styles.cardTitle}>{t('order.note')}</Text>
            <Text style={styles.noteText}>{order.note}</Text>
          </View>
        )}

        {/* Driver Cancel Order action (available while order is accepted or in progress) */}
        {!cancelled && !gone && (
          <TouchableOpacity
            style={styles.cancelOrderBtn}
            onPress={() => {
              setSelectedCancelReason('');
              setCancelModalVisible(true);
            }}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={t('order.cancelOrderBtn')}
          >
            <Icon name="cancelled" size={17} color={colors.error} />
            <Text style={styles.cancelOrderBtnText}>{t('order.cancelOrderBtn')}</Text>
          </TouchableOpacity>
        )}
      </ScrollView>

      {/* Compact Side-by-Side Action Footer */}
      <View style={styles.footer}>
        <TouchableOpacity
          onPress={openNavigation}
          activeOpacity={0.85}
          style={styles.navBtnSecondary}
          accessibilityRole="button"
          accessibilityLabel={t(enRoute ? 'more.a11yNavDropoff' : 'more.a11yNavPickup')}
          accessibilityHint={t('more.a11yNavHint')}
        >
          <Icon name="compass" size={18} color={colors.primary} style={styles.navBtnIcon} />
          <Text style={styles.navBtnSecondaryText} numberOfLines={1}>
            {enRoute
              ? (isParcel ? t('more.navDeliverParcel') : t('more.navigation'))
              : (isParcel ? t('more.navPickupParcel') : t('more.navPickupPassenger'))}
          </Text>
        </TouchableOpacity>

        {enRoute ? (
          <TouchableOpacity
            style={styles.primaryActionWrap}
            onPress={handleComplete}
            disabled={loading}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel={t('more.a11yCompleteOrder')}
            accessibilityHint={t('more.a11yCompleteOrderHint')}
            accessibilityState={{ disabled: loading, busy: loading }}
          >
            <LinearGradient
              colors={['#10B981', '#059669']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.completeBtn}
            >
              {loading ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <IconText
                  name="check"
                  size={16}
                  color="#FFFFFF"
                  textStyle={styles.completeBtnText}
                >
                  {t('order.complete')}
                </IconText>
              )}
            </LinearGradient>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={styles.primaryActionWrap}
            onPress={handleStartTrip}
            disabled={loading}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel={t(isParcel ? 'more.pickedBtnParcel' : 'more.pickedBtnPassenger')}
            accessibilityHint={t('more.a11yStartTripHint')}
            accessibilityState={{ disabled: loading, busy: loading }}
          >
            <LinearGradient
              colors={['#10B981', '#059669']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.completeBtn}
            >
              {loading ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <IconText
                  name="check"
                  size={16}
                  color="#FFFFFF"
                  textStyle={styles.completeBtnText}
                >
                  {pickedUpBtnText}
                </IconText>
              )}
            </LinearGradient>
          </TouchableOpacity>
        )}
      </View>

      {/* Prominent Disclosure Modal required by Google Play User Data policy before
          requesting runtime location / background location permissions. */}
      <Modal
        visible={disclosureVisible}
        transparent
        animationType="none"
        onRequestClose={() => answerDisclosure(false)}
      >
        <View style={styles.disclosureBackdrop}>
          <View style={styles.disclosureCard}>
            <View style={styles.disclosureIconWrap}>
              <Icon name="location" size={32} color={colors.primary} />
            </View>
            <Text style={styles.disclosureTitle}>{t('tracking.disclosureTitle')}</Text>
            <Text style={styles.disclosureBody}>{t('tracking.disclosureBody')}</Text>
            <View style={styles.disclosureActions}>
              <TouchableOpacity
                style={styles.disclosureDenyBtn}
                onPress={() => answerDisclosure(false)}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel={t('tracking.disclosureDeny')}
              >
                <Text style={styles.disclosureDenyText}>{t('tracking.disclosureDeny')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.disclosureAllowBtn}
                onPress={() => answerDisclosure(true)}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel={t('tracking.disclosureAllow')}
              >
                <Text style={styles.disclosureAllowText}>{t('tracking.disclosureAllow')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Driver Cancel Order Reason Modal */}
      <Modal
        visible={cancelModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => !cancellingOrder && setCancelModalVisible(false)}
      >
        <View style={styles.disclosureBackdrop}>
          <View style={styles.cancelModalCard}>
            <Text style={styles.cancelModalTitle}>{t('order.cancelModalTitle')}</Text>
            <Text style={styles.cancelModalSub}>{t('order.cancelModalSub')}</Text>
            <View style={styles.cancelNoRefundBanner}>
              <Icon name="warning" size={18} color={colors.error} />
              <Text style={styles.cancelNoRefundText}>
                {t('order.cancelNoRefundWarning')}
              </Text>
            </View>
            <View style={styles.cancelReasonsList}>
              {[
                t('order.cancelReasonNoAnswer'),
                t('order.cancelReasonChangedMind'),
                t('order.cancelReasonCarIssue'),
                t('order.cancelReasonTooFar'),
              ].map((reason) => {
                const selected = selectedCancelReason === reason;
                return (
                  <TouchableOpacity
                    key={reason}
                    style={[
                      styles.cancelReasonItem,
                      selected && styles.cancelReasonItemActive,
                    ]}
                    onPress={() => setSelectedCancelReason(reason)}
                    activeOpacity={0.8}
                  >
                    <View
                      style={[
                        styles.cancelReasonRadio,
                        selected && styles.cancelReasonRadioActive,
                      ]}
                    />
                    <Text
                      style={[
                        styles.cancelReasonText,
                        selected && styles.cancelReasonTextActive,
                      ]}
                    >
                      {reason}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <View style={styles.disclosureActions}>
              <TouchableOpacity
                style={styles.disclosureDenyBtn}
                onPress={() => setCancelModalVisible(false)}
                disabled={cancellingOrder}
                activeOpacity={0.8}
              >
                <Text style={styles.disclosureDenyText}>{t('common.back')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.cancelConfirmBtn,
                  (!selectedCancelReason || cancellingOrder) && { opacity: 0.55 },
                ]}
                onPress={handleConfirmCancelOrder}
                disabled={!selectedCancelReason || cancellingOrder}
                activeOpacity={0.85}
              >
                {cancellingOrder ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.cancelConfirmBtnText}>{t('order.cancelConfirmBtn')}</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* In-App Order Chat Modal (Driver <-> Passenger) */}
      <Modal
        visible={chatVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setChatVisible(false)}
      >
        <KeyboardAvoidingView
          style={styles.chatModalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={styles.chatSheet}>
            <View style={styles.chatHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.chatHeaderTitle}>{t('order.chatTitle')}</Text>
                <Text style={styles.chatHeaderSub}>
                  {order.passenger_name || t('more.passenger')}
                </Text>
              </View>
              <TouchableOpacity
                style={styles.chatCloseBtn}
                onPress={() => setChatVisible(false)}
              >
                <Icon name="close" size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView
              ref={chatScrollRef}
              style={styles.chatMessagesList}
              contentContainerStyle={styles.chatMessagesContent}
              onContentSizeChange={() =>
                chatScrollRef.current?.scrollToEnd({ animated: true })
              }
            >
              {messages.length === 0 ? (
                <View style={styles.chatEmptyWrap}>
                  <Icon name="chat" size={32} color={colors.textMuted} />
                  <Text style={styles.chatEmptyText}>{t('order.chatEmpty')}</Text>
                </View>
              ) : (
                messages.map((m) => {
                  const isMine = m.sender_role === 'driver';
                  const timeStr = m.created_at
                    ? new Date(m.created_at).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : '';
                  return (
                    <View
                      key={m.id}
                      style={[
                        styles.chatBubble,
                        isMine ? styles.chatBubbleMine : styles.chatBubbleTheirs,
                      ]}
                    >
                      <Text
                        style={[
                          styles.chatBubbleText,
                          isMine ? styles.chatBubbleTextMine : styles.chatBubbleTextTheirs,
                        ]}
                      >
                        {m.text}
                      </Text>
                      <Text
                        style={[
                          styles.chatBubbleTime,
                          isMine && { color: 'rgba(255,255,255,0.75)' },
                        ]}
                      >
                        {timeStr}
                      </Text>
                    </View>
                  );
                })
              )}
            </ScrollView>

            {!cancelled && !gone && ['accepted', 'in_progress'].includes(order.status) ? (
              <View style={styles.chatInputBar}>
                <TextInput
                  style={styles.chatInput}
                  value={chatInput}
                  onChangeText={setChatInput}
                  placeholder={t('order.chatPlaceholder')}
                  placeholderTextColor={colors.textMuted}
                  maxLength={500}
                  returnKeyType="send"
                  onSubmitEditing={() => handleSendChat()}
                />
                <TouchableOpacity
                  style={[
                    styles.chatSendBtn,
                    (!chatInput.trim() || sendingChat) && { opacity: 0.5 },
                  ]}
                  onPress={() => handleSendChat()}
                  disabled={!chatInput.trim() || sendingChat}
                >
                  {sendingChat ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Icon name="arrowRight" size={20} color="#FFFFFF" />
                  )}
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.chatClosedBanner}>
                <Text style={styles.chatClosedText}>{t('order.chatClosedNotice')}</Text>
              </View>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },
  disclosureBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(14, 23, 48, 0.68)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  disclosureCard: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: colors.white,
    borderRadius: radius.xl,
    padding: spacing.lg,
    alignItems: 'center',
    shadowColor: '#0E1730',
    shadowOpacity: 0.25,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
    elevation: 10,
  },
  disclosureIconWrap: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.primary100,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
  },
  disclosureTitle: {
    ...typography.h3,
    color: colors.text,
    textAlign: 'center',
    marginBottom: spacing.sm,
  },
  disclosureBody: {
    ...typography.body,
    color: colors.textSecondary,
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: spacing.lg,
  },
  disclosureActions: {
    flexDirection: 'row',
    width: '100%',
    gap: spacing.sm,
  },
  disclosureDenyBtn: {
    flex: 1,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disclosureDenyText: {
    ...typography.bodyBold,
    color: colors.textSecondary,
  },
  disclosureAllowBtn: {
    flex: 1,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disclosureAllowText: {
    ...typography.bodyBold,
    color: colors.textOnPrimary,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    backgroundColor: colors.white,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  headerCenter: {
    flex: 1,
    alignItems: 'center',
  },
  serviceChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary100,
  },
  serviceChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.primary,
  },
  headerCancelBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.errorLight,
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.35)',
  },
  headerCancelBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: colors.error,
  },
  title: {
    fontSize: 17,
    fontWeight: '800',
    color: colors.text,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  emptyAction: {
    marginTop: spacing.lg,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
  },
  emptyActionText: { ...typography.bodyBold, color: colors.textOnPrimary },
  scroll: { padding: spacing.md, paddingBottom: spacing.xl },
  mapCard: {
    height: 205,
    borderRadius: 20,
    overflow: 'hidden',
    marginBottom: spacing.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.divider,
    shadowColor: '#0E1730',
    shadowOpacity: 0.08,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
  mapUnavailable: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.surface,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    alignItems: 'center',
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  mapUnavailableText: { ...typography.caption, color: colors.textSecondary },
  mapDistanceBadge: {
    position: 'absolute',
    top: 10,
    left: 10,
    backgroundColor: 'rgba(14,27,61,0.88)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    flexDirection: 'row',
    alignItems: 'center',
  },
  mapDistanceText: { fontSize: 12, color: '#FFFFFF', fontWeight: '700' },
  mapRecenterBtn: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#0E1730',
    shadowOpacity: 0.15,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  bannerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  stageStepsRow: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 10,
  },
  stageStepBar: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(148, 163, 184, 0.3)',
  },
  stageStepBarDark: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
  },
  stageStepBarPrimary: {
    backgroundColor: colors.primary,
  },
  stageStepBarCyan: {
    backgroundColor: '#38BDF8',
  },
  stageStepBarSuccess: {
    backgroundColor: colors.success,
  },
  statusBanner: {
    backgroundColor: colors.primary100,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 18,
    marginBottom: spacing.md,
    borderWidth: 1,
    borderColor: '#BFDBFE',
  },
  statusIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  statusText: { ...typography.bodyBold, color: colors.primary, flex: 1, fontSize: 15 },
  destBanner: {
    backgroundColor: colors.successLight,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 18,
    marginBottom: spacing.md,
    borderWidth: 1,
    borderColor: '#A7F3D0',
  },
  destIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  destBannerText: { ...typography.bodyBold, color: colors.success, fontSize: 15 },
  destBannerSub: { ...typography.small, color: colors.textSecondary, marginTop: 1 },
  timerBanner: {
    backgroundColor: '#0E1B3D',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 18,
    marginBottom: spacing.md,
  },
  timerIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(56, 189, 248, 0.16)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  timerText: { fontSize: 15, fontWeight: '800', color: '#FFFFFF' },
  timerSub: { fontSize: 12, color: 'rgba(255,255,255,0.75)', marginTop: 1 },
  timerCountdownPill: {
    backgroundColor: 'rgba(56, 189, 248, 0.18)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
    marginLeft: 8,
  },
  timerCountdown: {
    fontSize: 16,
    color: '#38BDF8',
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  card: {
    backgroundColor: colors.white,
    borderRadius: 20,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.divider,
    shadowColor: '#0E1730',
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: colors.primary,
    marginBottom: 10,
  },
  passengerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  roleSmallLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  avatar: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  avatarText: { fontSize: 20, color: colors.textOnPrimary, fontWeight: '800' },
  passengerName: { fontSize: 16, fontWeight: '800', color: colors.text, marginTop: 1 },
  passengerPhone: { fontSize: 13, fontWeight: '600', color: colors.primary, marginTop: 2 },
  fareSummaryBadge: {
    alignItems: 'flex-end',
    backgroundColor: colors.surface,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    marginLeft: 8,
  },
  fareSummaryPrice: {
    fontSize: 14,
    fontWeight: '800',
    color: colors.success,
  },
  fareSummaryMethod: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.textSecondary,
    marginTop: 2,
  },
  contactActionsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
  },
  chatActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
    paddingVertical: 11,
    borderRadius: 12,
    gap: 7,
  },
  chatActionBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  callActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.success,
    paddingVertical: 11,
    borderRadius: 12,
    gap: 7,
  },
  callActionBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  callCircleBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unreadBadge: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.error,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
    marginLeft: 2,
  },
  unreadBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  latestMsgBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginTop: 10,
    gap: 8,
  },
  latestMsgBannerUnread: {
    backgroundColor: colors.primary50,
    borderColor: colors.primary,
  },
  latestMsgDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.primary,
  },
  latestMsgTitle: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.primary,
  },
  latestMsgText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.text,
    marginTop: 1,
  },
  latestMsgReply: {
    fontSize: 12,
    fontWeight: '800',
    color: colors.primary,
  },
  chatClosedInline: {
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  chatClosedInlineText: {
    ...typography.small,
    color: colors.textMuted,
    textAlign: 'center',
  },
  quickSmsRow: {
    gap: 8,
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  quickSmsChip: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  quickSmsChipText: {
    fontSize: 12,
    color: colors.primary,
    fontWeight: '700',
  },
  routeTimelineBox: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: colors.divider,
  },
  routeStopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  routeDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    marginTop: 5,
    marginRight: 10,
  },
  routeStopTextWrap: {
    flex: 1,
  },
  routeStopLabel: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  routeStopCity: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
    marginTop: 1,
  },
  routeConnectorLine: {
    width: 2,
    height: 14,
    backgroundColor: colors.border,
    marginLeft: 4,
    marginVertical: 3,
  },
  landmarkInlineBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  landmarkInlineText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    color: colors.primary,
  },
  extrasSection: {
    marginBottom: 8,
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  extrasLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.textSecondary,
    marginBottom: 6,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
  },
  label: { ...typography.caption, color: colors.textSecondary },
  value: { ...typography.bodyBold, color: colors.text, flexShrink: 1, textAlign: 'right', marginLeft: spacing.sm },
  divider: { height: 1, backgroundColor: colors.divider },
  paymentBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  paymentBadgeCash: {
    backgroundColor: '#ECFDF5',
    borderColor: '#A7F3D0',
  },
  paymentBadgeCard: {
    backgroundColor: '#EFF6FF',
    borderColor: '#BFDBFE',
  },
  paymentBadgeText: {
    fontSize: 12,
    fontWeight: '800',
  },
  paymentBadgeTextCash: {
    color: '#059669',
  },
  paymentBadgeTextCard: {
    color: '#1D4ED8',
  },
  discountNote: {
    ...typography.small,
    color: colors.textMuted,
    marginTop: spacing.sm,
    lineHeight: 18,
  },
  noteText: { ...typography.body, color: colors.text },
  extrasRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  extraTag: {
    backgroundColor: colors.primary100,
    borderColor: '#BFDBFE',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  extraTagText: { ...typography.small, color: colors.primary, fontWeight: '700' },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
    backgroundColor: colors.white,
    gap: 10,
  },
  navBtnSecondary: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 13,
    paddingHorizontal: 10,
    borderRadius: 14,
    backgroundColor: colors.primary100,
    borderWidth: 1.5,
    borderColor: colors.primary,
  },
  navBtnIcon: { marginRight: 6 },
  navBtnSecondaryText: { fontSize: 14, color: colors.primary, fontWeight: '800', flexShrink: 1 },
  primaryActionWrap: {
    flex: 1.25,
  },
  completeBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    paddingHorizontal: 12,
    borderRadius: 14,
    shadowColor: '#059669',
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 3,
  },
  completeBtnText: { fontSize: 15, color: '#FFFFFF', fontWeight: '800' },
  chatModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(14, 23, 48, 0.55)',
    justifyContent: 'flex-end',
  },
  chatSheet: {
    backgroundColor: colors.white,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    maxHeight: '82%',
    minHeight: '55%',
    overflow: 'hidden',
  },
  chatHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  chatHeaderTitle: {
    ...typography.bodyBold,
    color: colors.text,
  },
  chatHeaderSub: {
    ...typography.small,
    color: colors.textSecondary,
    marginTop: 2,
  },
  chatCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chatMessagesList: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  chatMessagesContent: {
    padding: spacing.md,
    gap: spacing.sm,
  },
  chatEmptyWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.lg,
    gap: spacing.sm,
  },
  chatEmptyText: {
    ...typography.caption,
    color: colors.textSecondary,
    textAlign: 'center',
  },
  chatBubble: {
    maxWidth: '80%',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.lg,
  },
  chatBubbleMine: {
    alignSelf: 'flex-end',
    backgroundColor: colors.primary,
    borderBottomRightRadius: 4,
  },
  chatBubbleTheirs: {
    alignSelf: 'flex-start',
    backgroundColor: colors.white,
    borderBottomLeftRadius: 4,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chatBubbleText: {
    ...typography.body,
  },
  chatBubbleTextMine: {
    color: '#FFFFFF',
  },
  chatBubbleTextTheirs: {
    color: colors.text,
  },
  chatBubbleTime: {
    fontSize: 10,
    color: colors.textMuted,
    alignSelf: 'flex-end',
    marginTop: 3,
  },
  chatInputBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.white,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
    gap: spacing.sm,
  },
  chatInput: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    color: colors.text,
    ...typography.body,
  },
  chatSendBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chatClosedBanner: {
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
    alignItems: 'center',
  },
  chatClosedText: {
    ...typography.caption,
    color: colors.textSecondary,
    fontWeight: '700',
  },
  arrivedActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.primary50,
    borderWidth: 1.5,
    borderColor: colors.primary,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: spacing.md,
    marginBottom: spacing.md,
  },
  arrivedActionBtnText: {
    fontSize: 15,
    fontWeight: '800',
    color: colors.primary,
  },
  arrivedWaitingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#059669',
    borderRadius: 14,
    paddingVertical: 11,
    paddingHorizontal: 14,
    marginBottom: spacing.md,
  },
  arrivedWaitingIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  arrivedWaitingTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  arrivedWaitingSub: {
    fontSize: 12,
    fontWeight: '600',
    color: 'rgba(255,255,255,0.9)',
    marginTop: 1,
  },
  arrivedTimerPill: {
    backgroundColor: 'rgba(255,255,255,0.2)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
  },
  arrivedTimerText: {
    fontSize: 13,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  cancelOrderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: spacing.md,
    paddingVertical: 13,
    borderRadius: 14,
    backgroundColor: colors.errorLight,
    borderWidth: 1,
    borderColor: colors.error,
  },
  cancelOrderBtnText: {
    ...typography.bodyBold,
    color: colors.error,
    fontSize: 14,
  },
  cancelModalCard: {
    width: '100%',
    backgroundColor: colors.background,
    borderRadius: radius.xl,
    padding: spacing.lg,
  },
  cancelModalTitle: {
    ...typography.h3,
    color: colors.text,
    textAlign: 'center',
    marginBottom: 4,
  },
  cancelModalSub: {
    ...typography.caption,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.sm,
  },
  cancelNoRefundBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.errorLight,
    borderWidth: 1,
    borderColor: colors.error,
    borderRadius: radius.md,
    paddingVertical: 9,
    paddingHorizontal: 11,
    marginBottom: spacing.md,
  },
  cancelNoRefundText: {
    ...typography.small,
    color: colors.error,
    fontWeight: '700',
    flex: 1,
    lineHeight: 17,
  },
  cancelReasonsList: {
    gap: 8,
    marginBottom: spacing.lg,
  },
  cancelReasonItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  cancelReasonItemActive: {
    borderColor: colors.error,
    backgroundColor: colors.errorLight,
  },
  cancelReasonRadio: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: colors.textMuted,
  },
  cancelReasonRadioActive: {
    borderColor: colors.error,
    backgroundColor: colors.error,
  },
  cancelReasonText: {
    ...typography.caption,
    color: colors.text,
    flex: 1,
    fontWeight: '600',
  },
  cancelReasonTextActive: {
    color: colors.error,
    fontWeight: '800',
  },
  cancelConfirmBtn: {
    flex: 1,
    paddingVertical: spacing.md,
    borderRadius: radius.lg,
    backgroundColor: colors.error,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelConfirmBtnText: {
    ...typography.bodyBold,
    color: '#FFFFFF',
  },
});

