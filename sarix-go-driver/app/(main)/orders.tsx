import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import {
  View, Text, StyleSheet, FlatList, RefreshControl,
  TouchableOpacity, Alert, Switch, Modal, Linking, AppState, Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useTranslation } from 'react-i18next';
import * as Haptics from 'expo-haptics';
import * as Notifications from 'expo-notifications';
import * as Location from 'expo-location';
import { LinearGradient } from 'expo-linear-gradient';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';

import {
  listAvailableOrders, acceptOrder, setOnline as apiSetOnline, listMyActive,
  MIN_BALANCE_FALLBACK, type DriverOrder,
} from '../../src/api/driver';
import {
  DRIVER_YEAR_REVIEW_SEEN_KEY,
  isYearReviewActive,
} from '../../src/api/yearReview';
import { describeApiError } from '../../src/api/errors';
import { useDriverStore } from '../../src/store/driver';
import { useRealtimeStore } from '../../src/store/realtime';
import { useThemeStore } from '../../src/store/theme';
import { isAppForeground } from '../../src/utils/appForeground';
import { Icon, IconText, type IconName } from '../../src/components/Icon';
import {
  buildNavCandidates,
  derivePickup,
  formatDistance,
  haversineMeters,
  type Coords,
} from '../../src/components/driverMap.helpers';
import { IncomingOrderModal } from '../../src/components/IncomingOrderModal';
import { AcceptButton } from '../../src/components/AcceptButton';
import { WinterHolidayBanner } from '../../src/components/WinterHolidayBanner';
import { WinterSnowOverlay } from '../../src/components/WinterSnowOverlay';
import { YearInReviewModal } from '../../src/components/YearInReviewModal';
import {
  stopAlert,
  playDriverStatusChime,
  registerPushToken,
  requestNotificationPermissions,
  playNewOrderAlert,
  wasOrderAlerted,
  newOrderBody,
} from '../../src/services/notifications';
import { addNotification } from '../../src/services/notificationHistory';
import {
  startOnlineBackgroundWatch,
  stopOnlineBackgroundWatch,
} from '../../src/services/backgroundLocation';
import { typography, spacing, radius } from '../../src/theme';
import type { ThemeColors } from '../../src/theme/colors-themed';
import { formatDepartureTime } from '../../src/utils/departureTime';
import { GUIDE_SEEN_KEY } from '../guide';

export default function OrdersScreen() {
  const { t } = useTranslation();
  const colors = useThemeStore((s) => s.colors);
  const isDark = useThemeStore((s) => s.isDark);
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { order_id: deepLinkOrderId } = useLocalSearchParams<{ order_id?: string }>();
  const deepLinkOpenedRef = useRef<string | null>(null);
  const driver = useDriverStore((s) => s.driver);
  const isOnline = useDriverStore((s) => s.isOnline);
  const setOnlineLocal = useDriverStore((s) => s.setOnline);
  const loadDriver = useDriverStore((s) => s.loadDriver);
  const isVerified = driver?.is_verified === true;
  const onlineEnabled = isVerified && isOnline;

  const [orders, setOrders] = useState<DriverOrder[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [accepting, setAccepting] = useState<number | null>(null);
  const [showGuideBanner, setShowGuideBanner] = useState(false);
  const [showApprovedBonusRibbon, setShowApprovedBonusRibbon] = useState(false);
  // Synchronous guard so two rapid taps cannot both pass the check before a re-render.
  const acceptInFlightRef = useRef(false);
  const [canReceive, setCanReceive] = useState(true);
  const [receiveMsg, setReceiveMsg] = useState('');
  const [receiveCode, setReceiveCode] = useState('');
  // The newest incoming order shown in the ride-hailing style popup.
  const [incomingOrder, setIncomingOrder] = useState<DriverOrder | null>(null);
  // Mirror of incomingOrder for the realtime effect, which must not re-subscribe on
  // every popup change (its dep list is [lastEvent] only).
  const incomingOrderRef = useRef<DriverOrder | null>(null);
  const canReceiveRef = useRef(true);
  // Mirror the online flag into a ref so the realtime consumer (which runs off a
  // store subscription) always reads the freshest value without re-subscribing.
  const isOnlineRef = useRef(isOnline);
  // Last realtime event we've already consumed (by monotonic seq) so we never
  // re-process the same event on an unrelated re-render.
  //
  // `null` until the first run, which then BASELINES to the store's current seq. The store
  // is module-global and never cleared, so starting at 0 meant any remount of this screen
  // (e.g. router.replace('/(main)/orders') after handling an order) re-consumed the last
  // new_order event and re-opened the incoming-order popup with a fresh countdown for a
  // ride the driver had already dealt with. The order-detail screen already does this.
  const lastSeqRef = useRef<number | null>(null);
  const lastEvent = useRealtimeStore((s) => s.lastEvent);
  const realtimeStatus = useRealtimeStore((s) => s.status);
  // Synchronous guard for the online switch, plus a state copy to disable the control.
  const onlineInFlightRef = useRef(false);
  const [togglingOnline, setTogglingOnline] = useState(false);
  const [corridorFilter, setCorridorFilter] = useState<{ from: string; to: string } | null>(
    null
  );
  const [activeCorridor, setActiveCorridor] = useState<{
    from_city: string;
    to_city: string;
  } | null>(null);
  const [includeTransit, setIncludeTransit] = useState(true);
  const knownOrderIdsRef = useRef<Set<number> | null>(null);

  // Prominent disclosure modal for Google Play compliance before requesting location permission
  const [disclosureVisible, setDisclosureVisible] = useState(false);
  const disclosureVisibleRef = useRef(false);
  const disclosureResolverRef = useRef<((accepted: boolean) => void) | null>(null);
  const [bgPermMissing, setBgPermMissing] = useState(false);
  const [driverCoords, setDriverCoords] = useState<Coords | null>(null);
  const [yearReviewVisible, setYearReviewVisible] = useState(false);
  const yearReviewCheckedRef = useRef(false);

  useEffect(() => {
    disclosureVisibleRef.current = disclosureVisible;
  }, [disclosureVisible]);

  const checkBgPermissions = useCallback(async () => {
    try {
      const [notifPerm, locPerm] = await Promise.all([
        Notifications.getPermissionsAsync(),
        Location.getForegroundPermissionsAsync(),
      ]);
      setBgPermMissing(notifPerm.status !== 'granted' || locPerm.status !== 'granted');
      if (locPerm.status === 'granted') {
        const last = await Location.getLastKnownPositionAsync({
          maxAge: 15 * 60 * 1000,
          requiredAccuracy: 3000,
        }).catch(() => null);
        if (
          last?.coords &&
          Number.isFinite(last.coords.latitude) &&
          Number.isFinite(last.coords.longitude)
        ) {
          setDriverCoords({ lat: last.coords.latitude, lon: last.coords.longitude });
        }
      }
    } catch {
      setBgPermMissing(false);
    }
  }, []);

  const answerDisclosure = (accepted: boolean) => {
    setDisclosureVisible(false);
    const resolve = disclosureResolverRef.current;
    disclosureResolverRef.current = null;
    if (resolve) resolve(accepted);
  };

  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (disclosureResolverRef.current) {
        const resolve = disclosureResolverRef.current;
        disclosureResolverRef.current = null;
        resolve(false);
      }
    };
  }, []);

  useEffect(() => {
    if (!driver?.id || !isYearReviewActive() || yearReviewCheckedRef.current) return;
    yearReviewCheckedRef.current = true;

    let timer: ReturnType<typeof setTimeout> | null = null;
    AsyncStorage.getItem(DRIVER_YEAR_REVIEW_SEEN_KEY)
      .then((seen) => {
        if (!aliveRef.current || seen === '1') return;
        timer = setTimeout(() => {
          if (!aliveRef.current || incomingOrderRef.current || disclosureVisibleRef.current) return;
          AsyncStorage.setItem(DRIVER_YEAR_REVIEW_SEEN_KEY, '1').catch(() => {});
          setYearReviewVisible(true);
        }, 750);
      })
      .catch(() => {});

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [driver?.id]);

  const confirmBackgroundTracking = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        disclosureResolverRef.current = resolve;
        setDisclosureVisible(true);
      }),
    []
  );

  const handleEnableBgPermissions = useCallback(async () => {
    try {
      const notifPerm = await Notifications.getPermissionsAsync();
      if (notifPerm.status !== 'granted') {
        if (notifPerm.canAskAgain !== false) {
          await requestNotificationPermissions(true);
        } else {
          await Linking.openSettings();
          return;
        }
      }
      registerPushToken(true).catch(() => {});

      const locPerm = await Location.getForegroundPermissionsAsync();
      if (locPerm.status !== 'granted') {
        if (locPerm.canAskAgain !== false) {
          await startOnlineBackgroundWatch({
            labels: {
              title: `Sarix Driver — ${t('home.online')}`,
              body: t('home.noOrdersHint'),
            },
            confirm: confirmBackgroundTracking,
          });
        } else {
          await Linking.openSettings();
          return;
        }
      } else {
        await startOnlineBackgroundWatch({
          labels: {
            title: `Sarix Driver — ${t('home.online')}`,
            body: t('home.noOrdersHint'),
          },
          confirm: confirmBackgroundTracking,
        });
      }
      await checkBgPermissions();
    } catch {
      Linking.openSettings().catch(() => {});
    }
  }, [t, confirmBackgroundTracking, checkBgPermissions]);

  useEffect(() => {
    incomingOrderRef.current = incomingOrder;
  }, [incomingOrder]);

  useEffect(() => {
    canReceiveRef.current = canReceive;
  }, [canReceive]);

  useEffect(() => {
    isOnlineRef.current = isOnline;
  }, [isOnline]);

  useEffect(() => {
    if (onlineEnabled) {
      startOnlineBackgroundWatch({
        labels: {
          title: `Sarix Driver — ${t('home.online')}`,
          body: t('home.noOrdersHint'),
        },
        confirm: confirmBackgroundTracking,
      })
        .then(() => checkBgPermissions())
        .catch(() => checkBgPermissions());
    } else {
      setBgPermMissing(false);
    }
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && onlineEnabled) {
        checkBgPermissions();
      }
    });
    return () => sub.remove();
  }, [onlineEnabled, t, confirmBackgroundTracking, checkBgPermissions]);

  // `silent` keeps the polled refresh invisible. `refreshing` drives BOTH the
  // RefreshControl spinner and the empty-state gate, so the poll made the spinner
  // appear unprompted and blanked "yangi zakaslar yo'q" four times a minute.
  const load = useCallback(async (silent = false) => {
    if (!useDriverStore.getState().isAuthenticated) return;
    if (!silent) setRefreshing(true);
    try {
      const res = await listAvailableOrders({
        corridor_from: corridorFilter?.from,
        corridor_to: corridorFilter?.to,
        include_transit: includeTransit,
      });
      setCanReceive(res.can_receive !== false);
      setReceiveMsg(res.message || '');
      setReceiveCode(res.code || '');
      const avail = res.can_receive === false ? [] : res.orders;
      setOrders(avail);

      const effectiveOnline =
        res.is_online !== undefined ? res.is_online : isOnlineRef.current;
      if (effectiveOnline && res.has_push_token === false) {
        registerPushToken(true).catch(() => {});
      }
      const isInitialBaseline = knownOrderIdsRef.current === null;
      if (!knownOrderIdsRef.current) {
        knownOrderIdsRef.current = new Set<number>();
      }
      const now = Date.now();
      for (const o of avail) {
        const alreadyKnown = knownOrderIdsRef.current.has(o.id);
        knownOrderIdsRef.current.add(o.id);
        const createdMs = o.created_at ? new Date(o.created_at).getTime() : 0;
        const isFreshOrder = createdMs > 0 && now - createdMs < 90000;
        if (
          effectiveOnline &&
          (!alreadyKnown || isFreshOrder) &&
          (!isInitialBaseline || !isAppForeground() || isFreshOrder) &&
          !wasOrderAlerted(o.id)
        ) {
          playNewOrderAlert({
            from: o.from_city,
            to: o.to_city,
            price: o.price,
            orderId: o.id,
          });
          addNotification({
            title: t('notifications.newOrder'),
            body: newOrderBody({ from: o.from_city, to: o.to_city, price: o.price }),
            type: 'new_order',
            data: { order_id: o.id },
          });
          setIncomingOrder(o);
        }
      }

      if (deepLinkOrderId && deepLinkOpenedRef.current !== String(deepLinkOrderId)) {
        const matched = avail.find((o) => String(o.id) === String(deepLinkOrderId));
        if (matched) {
          deepLinkOpenedRef.current = String(deepLinkOrderId);
          setIncomingOrder(matched);
        }
      }
      setActiveCorridor(res.active_corridor ?? null);
      const currentDriver = useDriverStore.getState().driver;
      if (currentDriver && res.is_verified !== undefined) {
        useDriverStore.getState().setDriver({
          ...currentDriver,
          is_verified: res.is_verified,
          documents_submitted:
            res.documents_submitted ?? currentDriver.documents_submitted,
          is_online: onlineInFlightRef.current
            ? currentDriver.is_online
            : res.is_online ?? currentDriver.is_online,
        });
      }
      if (res.is_online !== undefined && !onlineInFlightRef.current) {
        setOnlineLocal(res.is_online);
        isOnlineRef.current = res.is_online;
      }
    } catch {
    } finally {
      setRefreshing(false);
    }
  }, [setOnlineLocal, corridorFilter, includeTransit, deepLinkOrderId, t]);

  useEffect(() => {
    load();
    // Poll every 8s whenever the app is in foreground OR the driver is Online in background.
    const interval = setInterval(() => {
      if (isAppForeground() || isOnlineRef.current) load(true);
    }, 8000);
    return () => clearInterval(interval);
  }, [load]);

  // Refresh the driver record whenever this tab comes into view. The accept gate below is
  // driven entirely by `driver.balance` and `driver.min_balance`, but nothing on this
  // screen ever refetched them: `load()` only reads the order list, and `loadDriver()` ran
  // just once at app start. Deferred commissions are debited by a background job 15
  // minutes after each ride, so the balance held here drifts further from reality with
  // every trip — blocking accepts the server would allow, or promising ones it will refuse.
  useFocusEffect(
    useCallback(() => {
      loadDriver();
    }, [loadDriver])
  );

  // Consume real-time events from the app-wide realtime store. The socket itself
  // lives in src/services/realtime.ts and is mounted in app/_layout.tsx, so the
  // loud alert + delivery work on any screen. Here we only update the list.
  useEffect(() => {
    // First run after mount: adopt the current seq as the baseline instead of replaying
    // whatever event happens to still be sitting in the global store.
    if (lastSeqRef.current === null) {
      lastSeqRef.current = lastEvent?.seq ?? 0;
      return;
    }
    if (!lastEvent || lastEvent.seq <= lastSeqRef.current) return;
    lastSeqRef.current = lastEvent.seq;

    if (lastEvent.kind === 'new_order' && lastEvent.order) {
      // Ignore incoming orders when offline or with no balance/trial (defense in
      // depth — the backend already filters these out, this guards against a race
      // where a WS event arrives just as the driver toggles offline).
      if (!isOnlineRef.current || !canReceiveRef.current) return;
      const order = lastEvent.order;
      setOrders((prev) => {
        if (prev.find((o) => o.id === order.id)) return prev;
        return [order, ...prev];
      });
      // Surface the ride-hailing style popup for the freshest order.
      setIncomingOrder(order);
    } else if (lastEvent.kind === 'order_cancelled' || lastEvent.kind === 'order_taken') {
      // The order is gone, so stop any alarm still ringing for it.
      if (incomingOrderRef.current?.id === lastEvent.orderId) stopAlert();
      // 'order_taken' = another driver got there first. Same cleanup as a cancellation
      // (drop from the list, dismiss the popup) but the realtime service raises no
      // sound/vibration for it, so losing a race stays silent.
      setOrders((prev) => prev.filter((o) => o.id !== lastEvent.orderId));
      setIncomingOrder((cur) => (cur && cur.id === lastEvent.orderId ? null : cur));
    } else if (lastEvent.kind === 'balance_updated') {
      loadDriver();
      load(true);
    }
  }, [lastEvent, load, loadDriver]);

  const toggleOnline = async (val: boolean) => {
    // Two rapid taps used to fire two overlapping requests; if the FIRST one failed, its
    // catch reverted the state and clobbered the second (successful) one, leaving the UI
    // and the server disagreeing about whether the driver is online.
    if (onlineInFlightRef.current) return;
    if (val && !isVerified) {
      setOnlineLocal(false);
      Alert.alert(
        t('docsStatus.notVerifiedTitle'),
        driver?.documents_submitted
          ? t('docsStatus.underReview')
          : t('docsStatus.submitFirst'),
        driver?.documents_submitted
          ? [{ text: t('common.ok') }]
          : [
              { text: t('common.cancel'), style: 'cancel' },
              { text: t('docsStatus.fillIn'), onPress: () => router.push('/driver-documents') },
            ]
      );
      return;
    }

    onlineInFlightRef.current = true;
    setTogglingOnline(true);
    setOnlineLocal(val);
    isOnlineRef.current = val;
    // Going offline: immediately clear the visible list + any incoming popup so the
    // driver doesn't keep seeing stale orders during the 15s poll gap. Going online:
    // refresh right away so orders appear without waiting for the next poll.
    if (!val) {
      setOrders([]);
      setIncomingOrder(null);
      stopOnlineBackgroundWatch().catch(() => {});
    } else {
      // Ensure push permission is granted and push token is registered on the server
      // so the driver receives loud new-order notifications even when the app is closed.
      registerPushToken(true).catch(() => {});
      startOnlineBackgroundWatch({
        labels: {
          title: `Sarix Driver — ${t('home.online')}`,
          body: t('home.noOrdersHint'),
        },
        confirm: confirmBackgroundTracking,
      }).catch(() => {});
      load();
    }
    try {
      await apiSetOnline(val);
      // Keep the driver object in sync so other screens see the change.
      const currentDriver = useDriverStore.getState().driver;
      if (currentDriver) {
        useDriverStore.getState().setDriver({ ...currentDriver, is_online: val });
      }
    } catch (e: any) {
      if (val) {
        stopOnlineBackgroundWatch().catch(() => {});
      }
      setOnlineLocal(!val);
      isOnlineRef.current = !val;
      // A 401 is already handled globally (session expired -> login), so don't also
      // raise a second alert on top of it.
      if (e?.response?.status !== 401 && aliveRef.current) {
        Alert.alert(t('common.error'), t('more.statusChangeFailed'));
      }
    } finally {
      onlineInFlightRef.current = false;
      if (aliveRef.current) setTogglingOnline(false);
    }
  };

  const handleAccept = async (order: DriverOrder) => {
    const balance = driver?.balance || 0;
    // Server-configured floor (admin panel can change it), not a literal.
    const MIN_BALANCE = driver?.min_balance ?? MIN_BALANCE_FALLBACK;
    const onFreeTrial = !!driver?.has_active_subscription;

    // During the free trial the driver pays no commission and needs no balance.
    if (!onFreeTrial) {
      if (balance < MIN_BALANCE) {
        Alert.alert(
          `💰 ${t('more.insufficientTitle')}`,
          t('more.insufficientBody', {
            min: MIN_BALANCE.toLocaleString(),
            balance: balance.toLocaleString(),
          }),
          [
            { text: t('order.cancel'), style: 'cancel' },
            { text: `💳 ${t('more.topUp')}`, onPress: () => router.push('/top-up') },
          ]
        );
        return;
      }

      if (balance < order.commission) {
        Alert.alert(
          t('order.insufficientBalance'),
          `${t('order.commission')}: ${order.commission} ${t('more.currency')}\n${t('order.yourBalance')}: ${balance} ${t('more.currency')}`,
          [
            { text: t('order.cancel'), style: 'cancel' },
            { text: `💳 ${t('more.topUp')}`, onPress: () => router.push('/top-up') },
          ]
        );
        return;
      }
    }

    // Global in-flight gate. `accepting` holds a single id and each card was disabled
    // only for its OWN id, so a second order stayed tappable while the first request was
    // in flight -> two accepts, two router.push, two deferred commissions.
    if (acceptInFlightRef.current) return;
    acceptInFlightRef.current = true;

    setAccepting(order.id);
    try {
      await acceptOrder(order.id);
      playDriverStatusChime('accepted');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      // Commission is now deferred: it is charged 15 minutes after acceptance by the
      // backend (skipped during the free trial). So we DON'T deduct the balance here.
      setIncomingOrder(null);
      // Drop the accepted order from the available list. `router.push` leaves this screen
      // mounted, so coming back showed the card as still available for up to a full poll
      // interval — and tapping it fired another accept for a ride already owned.
      setOrders((prev) => prev.filter((o) => o.id !== order.id));
      router.push(`/order/${order.id}`);
    } catch (e: any) {
      setIncomingOrder(null);

      // A failure with NO HTTP response (timeout, dropped connection) does not mean the
      // accept failed — only that we never heard the answer. The server may well have
      // assigned the order, and 15 minutes later the commission is debited for a ride the
      // driver never saw. Ask who owns the order before reporting anything.
      if (!e?.response) {
        try {
          const mine = await listMyActive();
          const claimed = mine.find((o) => o.id === order.id);
          if (claimed) {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            router.push(`/order/${order.id}`);
            return;
          }
        } catch {
          // Reconciliation itself failed; fall through to the error message below.
        }
      }

      // A 401 is already handled globally (session expired -> login), so don't
      // raise a second alert or fire another unauthenticated load() on top of it.
      if (e?.response?.status !== 401) {
        Alert.alert(t('common.error'), describeApiError(e, t));
        load();
      }
    } finally {
      setAccepting(null);
      acceptInFlightRef.current = false;
    }
  };

  const formatPrice = (p: number | null | undefined) =>
    (typeof p === 'number' && Number.isFinite(p) ? p : 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

  const formatTimeAgo = (iso: string) => {
    if (!iso) return '';
    const diff = (Date.now() - new Date(iso).getTime()) / 1000;
    if (diff < 60) return `${Math.floor(diff)}s`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m`;
    return `${Math.floor(diff / 3600)}h`;
  };

  const getServiceIcon = (type: string): IconName => {
    if (type === 'parcel') return 'parcel';
    if (type === 'full_car') return 'car';
    return 'taxi';
  };

  /**
   * What kind of job this is, in words.
   *
   * The card used to convey it with an icon alone — a small parcel box vs a small taxi in
   * the same grey tile — and a parcel is a completely different job (no passengers, price
   * negotiated with the sender). Naming it removes the guess.
   */
  const getServiceLabel = (type: string) =>
    t(type === 'parcel' ? 'more.parcelLabel' : type === 'full_car' ? 'more.fullCarLabel' : 'more.taxi');

  const openPickupOnMap = async (coords: Coords) => {
    const candidates = buildNavCandidates(
      coords.lat,
      coords.lon,
      Platform.OS === 'ios' ? 'ios' : 'android'
    );
    for (const url of candidates) {
      try {
        const ok = await Linking.canOpenURL(url);
        if (ok) {
          await Linking.openURL(url);
          return;
        }
      } catch {}
    }
    Linking.openURL(
      `https://yandex.com/maps/?pt=${coords.lon},${coords.lat}&z=16&l=map`
    ).catch(() => {});
  };

  const renderOrder = ({ item }: { item: DriverOrder }) => {
    const onFreeTrial = !!driver?.has_active_subscription;
    const insufficientBalance =
      !onFreeTrial && (driver?.balance || 0) < item.commission;
    const isParcel = item.service_type === 'parcel';
    const discount = (item.bonus_used ?? 0) + (item.promo_discount ?? 0);
    const payable = item.payable ?? item.price;
    const hasDiscount = !isParcel && discount > 0;
    const pickupCoords = derivePickup(item);
    const pickupMeters =
      driverCoords && pickupCoords ? haversineMeters(driverCoords, pickupCoords) : NaN;
    const pickupDistance = Number.isFinite(pickupMeters)
      ? formatDistance(pickupMeters, { km: t('more.unitKm'), m: t('more.unitM') })
      : null;
    return (
      <View style={[styles.card, item.female_only && styles.cardFemale]}>
        <View style={styles.cardHeader}>
          <View style={styles.cardHeaderLeft}>
            <View style={[styles.serviceIconTile, isParcel && styles.serviceIconTileParcel]}>
              <Icon
                name={getServiceIcon(item.service_type)}
                size={20}
                color={isParcel ? colors.success : colors.primary}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.serviceLabel}>{getServiceLabel(item.service_type)}</Text>
              <Text style={styles.timeAgo}>{formatTimeAgo(item.created_at)} {t('more.ago')}</Text>
            </View>
          </View>
          <View style={styles.cardHeaderBadges}>
            {pickupDistance && (
              <View style={styles.distanceBadge}>
                <IconText
                  name="location"
                  size={11}
                  color={colors.primary}
                  textStyle={styles.distanceBadgeText}
                >
                  {pickupDistance}
                </IconText>
              </View>
            )}
            {item.source === 'app' && (
              <View style={styles.sourceBadge}>
                <IconText name="mobile" size={11} color={colors.info} textStyle={styles.sourceBadgeText}>
                  {t('more.appBadge')}
                </IconText>
              </View>
            )}
          </View>
        </View>

        <View style={styles.routeBlock}>
          <View style={styles.routeRow}>
            <View style={[styles.routeMarker, { backgroundColor: colors.successLight }]}>
              <Icon name="location" size={13} color={colors.success} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.routeLabel, { color: colors.success }]}>{t('order.from')}</Text>
              <Text style={styles.routeText}>{item.from_city}</Text>
              {!!item.from_address && (
                <Text style={styles.routeSub} numberOfLines={1}>
                  {item.from_address}
                </Text>
              )}
            </View>
          </View>
          <View style={styles.routeConnector} />
          <View style={styles.routeRow}>
            <View style={[styles.routeMarker, { backgroundColor: colors.primary100 }]}>
              <Icon name="flag" size={13} color={colors.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.routeLabel, { color: colors.primary }]}>{t('order.to')}</Text>
              <Text style={styles.routeText}>{item.to_city}</Text>
              {!!item.to_address && (
                <Text style={styles.routeSub} numberOfLines={1}>
                  {item.to_address}
                </Text>
              )}
            </View>
          </View>
          {!!item.landmark && (
            <View style={{ marginTop: 6, marginLeft: 30 }}>
              <Text style={styles.landmarkText} numberOfLines={2}>
                📍 {t('order.landmarkLabel')}: {item.landmark}
              </Text>
            </View>
          )}
          {pickupCoords && (
            <TouchableOpacity
              style={styles.pickupLocBtn}
              onPress={() => openPickupOnMap(pickupCoords)}
              activeOpacity={0.82}
              accessibilityRole="button"
              accessibilityLabel={t('more.navPickupPassenger')}
            >
              <Icon name="location" size={14} color={colors.success} />
              <Text style={styles.pickupLocBtnText} numberOfLines={1}>
                {t('more.navPickupPassenger')}
                {pickupDistance ? ` · ${pickupDistance}` : ''}
              </Text>
              <Icon name="chevronRight" size={14} color={colors.success} />
            </TouchableOpacity>
          )}
        </View>

        {/* Tumanlararo badges: Transit match, Front seat, Parcel payer */}
        {(item.corridor_match === 'transit' ||
          item.front_seat ||
          item.female_only ||
          item.has_roof_rack ||
          (isParcel && item.parcel_payer)) && (
          <View style={styles.extrasBlock}>
            <View style={[styles.extrasRow, { marginTop: 0 }]}>
              {item.corridor_match === 'transit' && (
                <View style={[styles.extraTag, { backgroundColor: colors.accentSoft, borderColor: colors.primary }]}>
                  <Text style={[styles.extraTagText, { color: colors.primary }]}>
                    🛣 {t('order.corridorTransitBadge')}
                  </Text>
                </View>
              )}
              {item.front_seat && (
                <View style={styles.extraTag}>
                  <Text style={styles.extraTagText}>💺 {t('order.frontSeatBadge')}</Text>
                </View>
              )}
              {item.female_only && (
                <View style={styles.extraTag}>
                  <IconText name="female" size={12} color={colors.primary} textStyle={styles.extraTagText}>
                    {t('more.femaleInCabin')}
                  </IconText>
                </View>
              )}
              {item.has_roof_rack && (
                <View style={styles.extraTag}>
                  <IconText name="luggage" size={12} color={colors.primary} textStyle={styles.extraTagText}>
                    {t('more.roofRack')}
                  </IconText>
                </View>
              )}
              {isParcel && item.parcel_payer && (
                <View style={styles.extraTag}>
                  <Text style={styles.extraTagText}>
                    💳{' '}
                    {t(
                      item.parcel_payer === 'recipient'
                        ? 'order.parcelPayerRecipient'
                        : 'order.parcelPayerSender'
                    )}
                  </Text>
                </View>
              )}
            </View>
          </View>
        )}

        <View style={styles.cardInfo}>
          <IconText name="profile" size={13} color={colors.textSecondary} textStyle={styles.cardInfoText}>
            {item.passenger_name || t('more.passenger')}
          </IconText>
          {isParcel && item.parcel_recipient_name ? (
            <IconText name="parcel" size={13} color={colors.textSecondary} textStyle={styles.cardInfoText}>
              {t('order.parcelRecipient')}: {item.parcel_recipient_name}
            </IconText>
          ) : null}
          <IconText name="clock" size={13} color={colors.textSecondary} textStyle={styles.cardInfoText}>
            {t(item.service_type === 'parcel' ? 'more.dispatch' : 'more.departure')}
            : {formatDepartureTime(item.departure_time, t)}
          </IconText>
          <View style={styles.fareRow}>
            <Icon
              name={isParcel ? 'parcel' : 'people'}
              size={15}
              color={colors.textSecondary}
            />
            {isParcel ? (
              <Text style={styles.fareNegotiable}>
                {t('more.negotiable')} ·{' '}
                {item.payment_method === 'card' || (item.note || '').toLowerCase().includes('karta')
                  ? `💳 ${t('order.paymentCard')}`
                  : `💵 ${t('order.paymentCashShort')}`}
              </Text>
            ) : (
              <Text style={styles.fareText}>
                {t('more.peopleCount', { n: item.person_count })}
                {' · '}
                <Text style={styles.farePrice}>
                  {formatPrice(hasDiscount ? payable : item.price)} {t('more.currency')}
                </Text>
                {hasDiscount && (
                  <>
                    {' '}
                    <Text style={styles.fareOriginalStruck}>
                      {formatPrice(item.price)}
                    </Text>
                  </>
                )}
                {' · '}
                <Text style={{ fontWeight: '700', color: colors.text }}>
                  {item.payment_method === 'card' || (item.note || '').toLowerCase().includes('karta')
                    ? `💳 ${t('order.paymentCard')}`
                    : `💵 ${t('order.paymentCashShort')}`}
                </Text>
              </Text>
            )}
          </View>
          {hasDiscount && (
            <Text style={styles.discountHint}>
              {t('order.discountNote')}
            </Text>
          )}
          {!isParcel && item.use_bonus && !hasDiscount && (
            <Text style={styles.discountHint}>
              {t('order.mayUseBonus')}
            </Text>
          )}
          {item.note && (
            <IconText
              name="chat"
              size={13}
              color={colors.textSecondary}
              textStyle={styles.note}
              numberOfLines={2}
            >
              {item.note}
            </IconText>
          )}
        </View>

        <View style={styles.cardFooter}>
          <View>
            <Text style={styles.commissionLabel}>{t('order.commission')}</Text>
            <View style={styles.commissionRow}>
              <Text
                style={[
                  styles.commissionValue,
                  insufficientBalance && { color: colors.error },
                  onFreeTrial && styles.commissionStruck,
                ]}
              >
                -{formatPrice(item.commission)} {t('more.currency')}
              </Text>
              {onFreeTrial && (
                <View style={styles.bonusTag}>
                  <IconText name="gift" size={11} color={colors.success} textStyle={styles.bonusTagText}>
                    Bonus
                  </IconText>
                </View>
              )}
            </View>
          </View>
          <AcceptButton
            title={t('order.accept')}
            onPress={() => handleAccept(item)}
            loading={accepting === item.id}
            disabled={insufficientBalance}
            accessibilityLabel={t('more.a11yAcceptOrder', {
              from: item.from_city,
              to: item.to_city,
            })}
            accessibilityHint={t('more.a11yAcceptOrderHint')}
          />
        </View>
      </View>
    );
  };

  useEffect(() => {
    AsyncStorage.getItem(GUIDE_SEEN_KEY)
      .then((seen) => {
        if (seen === 'dismissed') {
          setShowGuideBanner(false);
        } else if (seen !== 'true' || (driver && (driver.total_orders || 0) === 0)) {
          setShowGuideBanner(true);
        } else {
          setShowGuideBanner(false);
        }
      })
      .catch(() => {});
  }, [driver]);

  const dismissGuideBanner = async () => {
    setShowGuideBanner(false);
    try {
      await AsyncStorage.setItem(GUIDE_SEEN_KEY, 'dismissed');
    } catch {}
  };

  // One-time welcome ribbon shown after the driver is approved: reminds them
  // about the 1-month free bonus period and the 10% per-order commission afterward.
  useEffect(() => {
    if (!driver?.id || !isVerified) {
      setShowApprovedBonusRibbon(false);
      return;
    }
    const key = `driver_approved_bonus_notice_v1_${driver.id}`;
    let active = true;
    AsyncStorage.getItem(key)
      .then((seen) => {
        if (active) setShowApprovedBonusRibbon(seen !== 'dismissed');
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [driver?.id, isVerified]);

  const dismissApprovedBonusRibbon = async () => {
    setShowApprovedBonusRibbon(false);
    if (!driver?.id) return;
    try {
      await AsyncStorage.setItem(`driver_approved_bonus_notice_v1_${driver.id}`, 'dismissed');
    } catch {}
  };

  const effFrom = corridorFilter?.from || activeCorridor?.from_city || '';
  const effTo = corridorFilter?.to || activeCorridor?.to_city || '';
  const isReturnMode =
    !!activeCorridor &&
    !!corridorFilter &&
    corridorFilter.from === activeCorridor.to_city &&
    corridorFilter.to === activeCorridor.from_city;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <WinterSnowOverlay height={135} count={9} variant={isDark ? 'dark' : 'light'} />
      {/* Header — title + sleek online/offline pill */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{t('home.available')}</Text>
          {onlineEnabled && realtimeStatus !== 'open' ? (
            <Text style={[styles.headerSub, { color: colors.error }]}>
              {t('more.reconnecting')}
            </Text>
          ) : (
            <Text style={styles.headerSub}>Sarix Go Driver</Text>
          )}
        </View>
        <View style={styles.headerRight}>
          <TouchableOpacity
            style={styles.guideHeaderBtn}
            onPress={() => router.push('/guide')}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={t('guide.title')}
          >
            <Icon name="book" size={18} color={colors.primary} />
          </TouchableOpacity>
          <View style={[styles.onlinePill, onlineEnabled && styles.onlinePillActive]}>
            <View
              style={[
                styles.statusDot,
                { backgroundColor: onlineEnabled ? colors.success : colors.textMuted },
              ]}
            />
            <Text style={[styles.onlineLabel, onlineEnabled && styles.onlineLabelActive]}>
              {onlineEnabled ? t('home.online') : t('home.offline')}
            </Text>
            <Switch
              value={onlineEnabled}
              onValueChange={toggleOnline}
              disabled={togglingOnline}
              trackColor={{ false: colors.border, true: colors.success }}
              thumbColor={colors.white}
              accessibilityRole="switch"
              accessibilityLabel={t('more.a11yOnlineToggle')}
              accessibilityHint={
                isVerified
                  ? t('more.a11yOnlineToggleHint')
                  : t('more.a11yOnlineToggleLocked')
              }
              accessibilityState={{
                checked: onlineEnabled,
                disabled: togglingOnline,
                busy: togglingOnline,
              }}
            />
          </View>
        </View>
      </View>

      {/* Seasonal Winter & New Year greeting card (auto-hidden Mar–Nov or when dismissed) */}
      <WinterHolidayBanner />

      {/* Festive Year-End Wrapped Entry Card (visible through Dec 31, auto-hidden from Jan 1) */}
      {isYearReviewActive() && (
        <TouchableOpacity
          onPress={() => {
            AsyncStorage.setItem(DRIVER_YEAR_REVIEW_SEEN_KEY, '1').catch(() => {});
            setYearReviewVisible(true);
          }}
          activeOpacity={0.88}
          accessibilityRole="button"
          style={styles.yearReviewWrap}
        >
          <LinearGradient
            colors={['#071A3F', '#11336E', '#1E4FA0']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.yearReviewCard}
          >
            <View style={styles.yearReviewIcon}>
              <MaterialCommunityIcons name="snowflake" size={20} color="#FDE68A" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.yearReviewTitle} numberOfLines={1}>
                {t('yearReview.bannerCta')}
              </Text>
              <Text style={styles.yearReviewSub} numberOfLines={1}>
                {t('yearReview.bannerSub')}
              </Text>
            </View>
            <View style={styles.yearReviewArrow}>
              <Icon name="arrowRight" size={15} color="#071A3F" />
            </View>
          </LinearGradient>
        </TouchableOpacity>
      )}

      {/* Background alert permission warning when Online */}
      {onlineEnabled && bgPermMissing && (
        <TouchableOpacity
          style={[
            styles.topupBanner,
            { backgroundColor: '#FEF3C7', borderColor: '#F59E0B', marginBottom: spacing.xs, marginTop: 0 },
          ]}
          onPress={handleEnableBgPermissions}
          activeOpacity={0.85}
        >
          <Text style={[styles.topupBannerText, { color: '#92400E', fontWeight: '600' }]}>
            🔔 {t('more.bgPermWarning')}
          </Text>
          <Text style={[styles.topupBannerBtn, { color: '#D97706' }]}>
            {t('more.enableNow')} →
          </Text>
        </TouchableOpacity>
      )}

      {/* New driver interactive guide banner */}
      {showGuideBanner && (
        <View style={styles.guideBanner}>
          <TouchableOpacity
            style={styles.guideBannerMain}
            onPress={() => router.push('/guide')}
            activeOpacity={0.85}
          >
            <View style={styles.guideBannerIcon}>
              <Icon name="book" size={20} color={colors.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.guideBannerTitle}>{t('guide.bannerTitle')}</Text>
              <Text style={styles.guideBannerSub}>{t('guide.bannerSub')}</Text>
            </View>
            <View style={styles.guideBannerCta}>
              <Text style={styles.guideBannerCtaText}>{t('guide.menuTitle')}</Text>
            </View>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.guideBannerClose}
            onPress={dismissGuideBanner}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Icon name="close" size={16} color={colors.textMuted} />
          </TouchableOpacity>
        </View>
      )}

      {/* One-time ribbon after driver approval: 1 month free bonus + 10% commission reminder */}
      {isVerified && showApprovedBonusRibbon && (
        <View style={styles.bonusNoticeWrap}>
          <LinearGradient
            colors={isDark ? ['#064E3B', '#0F766E'] : ['#ECFDF5', '#D1FAE5']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.bonusNoticeCard}
          >
            <View style={styles.bonusNoticeTopRow}>
              <View style={styles.bonusNoticeIcon}>
                <Icon name="gift" size={18} color={isDark ? '#6EE7B7' : '#047857'} />
              </View>
              <Text
                style={[
                  styles.bonusNoticeTitle,
                  { color: isDark ? '#ECFDF5' : '#064E3B' },
                ]}
              >
                {t('more.approvedBonusTitle')}
              </Text>
              <TouchableOpacity
                style={styles.bonusNoticeClose}
                onPress={dismissApprovedBonusRibbon}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel={t('more.approvedBonusGotIt')}
              >
                <Icon name="close" size={16} color={isDark ? '#A7F3D0' : '#047857'} />
              </TouchableOpacity>
            </View>
            <Text
              style={[
                styles.bonusNoticeBody,
                { color: isDark ? '#D1FAE5' : '#065F46' },
              ]}
            >
              {t('more.approvedBonusBody')}
            </Text>
            <TouchableOpacity
              style={[
                styles.bonusNoticeBtn,
                { backgroundColor: isDark ? '#10B981' : '#059669' },
              ]}
              onPress={dismissApprovedBonusRibbon}
              activeOpacity={0.85}
              accessibilityRole="button"
            >
              <Text style={styles.bonusNoticeBtnText}>{t('more.approvedBonusGotIt')}</Text>
            </TouchableOpacity>
          </LinearGradient>
        </View>
      )}

      {driver?.has_active_subscription && (
        <View style={styles.trialChip}>
          <IconText name="gift" size={14} color={colors.success} textStyle={styles.trialChipText}>
            {t('more.trialDaysLeft', { days: driver.subscription_days_left ?? 0 })}
          </IconText>
        </View>
      )}

      {/* Tumanlararo Corridor / Transit Filter Bar */}
      <View style={styles.corridorBar}>
        {(corridorFilter || activeCorridor) && (
          <View style={styles.corridorTopRow}>
            <View style={styles.corridorActionGroup}>
              <TouchableOpacity
                style={[
                  styles.transitToggle,
                  includeTransit && styles.transitToggleActive,
                ]}
                onPress={() => setIncludeTransit((v) => !v)}
                activeOpacity={0.8}
              >
                <Text
                  style={[
                    styles.transitToggleText,
                    includeTransit && styles.transitToggleTextActive,
                  ]}
                >
                  🛣 {t('order.corridorIncludeTransit')}
                </Text>
              </TouchableOpacity>

              {effFrom && effTo ? (
                <TouchableOpacity
                  style={[
                    styles.returnTripBtn,
                    isReturnMode && styles.returnTripBtnActive,
                  ]}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    if (isReturnMode) {
                      setCorridorFilter(null);
                    } else {
                      setCorridorFilter({ from: effTo, to: effFrom });
                    }
                  }}
                  activeOpacity={0.85}
                >
                  <Text
                    style={[
                      styles.returnTripBtnText,
                      isReturnMode && styles.returnTripBtnTextActive,
                    ]}
                  >
                    🔄 {t('order.returnTripBtn', { from: effTo, to: effFrom })}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        )}

        <FlatList
          horizontal
          showsHorizontalScrollIndicator={false}
          data={[
            { label: t('order.corridorAll'), value: null },
            { label: 'Termiz → Sariosiyo', value: { from: 'Termiz', to: 'Sariosiyo' } },
            { label: 'Sariosiyo → Termiz', value: { from: 'Sariosiyo', to: 'Termiz' } },
            { label: 'Termiz → Denov', value: { from: 'Termiz', to: 'Denov' } },
            { label: 'Denov → Termiz', value: { from: 'Denov', to: 'Termiz' } },
            { label: 'Termiz → Uzun', value: { from: 'Termiz', to: 'Uzun' } },
            { label: 'Uzun → Termiz', value: { from: 'Uzun', to: 'Termiz' } },
            { label: "Termiz → Sho'rchi", value: { from: 'Termiz', to: "Sho'rchi" } },
            { label: "Sho'rchi → Termiz", value: { from: "Sho'rchi", to: 'Termiz' } },
            { label: "Termiz → Qumqo'rg'on", value: { from: 'Termiz', to: "Qumqo'rg'on" } },
            { label: "Qumqo'rg'on → Termiz", value: { from: "Qumqo'rg'on", to: 'Termiz' } },
            { label: "Termiz → Jarqo'rg'on", value: { from: 'Termiz', to: "Jarqo'rg'on" } },
            { label: "Jarqo'rg'on → Termiz", value: { from: "Jarqo'rg'on", to: 'Termiz' } },
            { label: 'Denov → Sariosiyo', value: { from: 'Denov', to: 'Sariosiyo' } },
            { label: 'Sariosiyo → Denov', value: { from: 'Sariosiyo', to: 'Denov' } },
          ]}
          keyExtractor={(item, idx) => idx.toString()}
          contentContainerStyle={styles.corridorChips}
          renderItem={({ item }) => {
            const active =
              (!item.value && !corridorFilter) ||
              (item.value &&
                corridorFilter?.from === item.value.from &&
                corridorFilter?.to === item.value.to);
            return (
              <TouchableOpacity
                style={[styles.corridorChip, active && styles.corridorChipActive]}
                onPress={() => setCorridorFilter(item.value)}
                activeOpacity={0.85}
              >
                <Text
                  style={[
                    styles.corridorChipText,
                    active && styles.corridorChipTextActive,
                  ]}
                >
                  {item.label}
                </Text>
              </TouchableOpacity>
            );
          }}
        />
      </View>

      {!canReceive && ['verification_pending', 'documents_required'].includes(receiveCode) ? (
        <TouchableOpacity
          style={styles.topupBanner}
          onPress={() => router.push('/driver-documents')}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={t('docsStatus.a11yBanner')}
          accessibilityHint={
            receiveCode === 'documents_required'
              ? t('docsStatus.a11yOpenForm')
              : t('docsStatus.a11yWaitingApproval')
          }
        >
          <IconText name="idCard" size={13} color="#B00020" textStyle={styles.topupBannerText}>
            {receiveMsg}
          </IconText>
          {receiveCode === 'documents_required' && (
            <Text style={styles.topupBannerBtn}>{t('docsStatus.fillIn')}</Text>
          )}
        </TouchableOpacity>
      ) : !canReceive ? (
        <TouchableOpacity
          style={styles.topupBanner}
          onPress={() => router.push('/top-up')}
          activeOpacity={0.85}
        >
          <Text style={styles.topupBannerText}>
            {receiveMsg || t('more.balanceEmpty')}
          </Text>
          <IconText name="card" size={14} color={colors.primary} textStyle={styles.topupBannerBtn}>
            {t('more.topUp')}
          </IconText>
        </TouchableOpacity>
      ) : null}

      <FlatList
        data={orders}
        keyExtractor={(o) => o.id.toString()}
        renderItem={renderOrder}
        contentContainerStyle={[styles.list, orders.length === 0 && styles.listEmpty]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => load()}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
        ListEmptyComponent={
          refreshing ? null : (
            <View style={styles.empty}>
              <View style={styles.emptyIconCircle}>
                <Icon
                  name={canReceive ? 'taxi' : 'money'}
                  size={52}
                  color={colors.textMuted}
                />
              </View>
              <Text style={styles.emptyTitle}>
                {canReceive ? t('home.noOrders') : t('more.balanceEmptyOrders')}
              </Text>
              {canReceive && (
                <Text style={styles.emptySubtitle}>
                  {isOnline ? t('home.noOrdersHint') : t('home.offlineHint')}
                </Text>
              )}
              <IconText
                name="arrowDown"
                size={13}
                color={colors.textMuted}
                textStyle={styles.pullHint}
                style={styles.pullHintRow}
              >
                {t('home.pullToRefresh')}
              </IconText>
            </View>
          )
        }
      />

      {/* Ride-hailing style incoming-order popup */}
      <IncomingOrderModal
        visible={!!incomingOrder}
        order={incomingOrder}
        colors={colors}
        accepting={accepting === incomingOrder?.id}
        onFreeTrial={!!driver?.has_active_subscription}
        driverCoords={driverCoords}
        onAccept={() => {
          stopAlert();
          if (incomingOrder) handleAccept(incomingOrder);
        }}
        onDismiss={() => {
          stopAlert();
          setIncomingOrder(null);
        }}
      />

      {/* Google Play Prominent Disclosure Modal before requesting runtime location permission */}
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

      <YearInReviewModal
        visible={yearReviewVisible}
        onClose={() => setYearReviewVisible(false)}
      />
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    backgroundColor: colors.surface,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  guideHeaderBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  guideBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.primary,
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.md,
    paddingRight: spacing.sm,
    borderRadius: radius.lg,
    gap: spacing.xs,
  },
  guideBannerMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  guideBannerIcon: {
    width: 38,
    height: 38,
    borderRadius: radius.md,
    backgroundColor: colors.primary100,
    alignItems: 'center',
    justifyContent: 'center',
  },
  guideBannerTitle: { ...typography.bodyBold, color: colors.text, fontSize: 14 },
  guideBannerSub: { ...typography.small, color: colors.textSecondary, marginTop: 1 },
  guideBannerCta: {
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 6,
    borderRadius: radius.pill,
  },
  guideBannerCtaText: { ...typography.small, color: colors.textOnPrimary, fontWeight: '700' },
  guideBannerClose: {
    padding: 4,
  },
  yearReviewWrap: {
    borderRadius: radius.lg,
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm,
    overflow: 'hidden',
  },
  yearReviewCard: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 11,
    paddingHorizontal: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: 'rgba(253, 230, 138, 0.35)',
    gap: 10,
  },
  yearReviewIcon: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  yearReviewTitle: {
    ...typography.bodyBold,
    color: '#FFFFFF',
    fontWeight: '800',
    fontSize: 14,
  },
  yearReviewSub: {
    ...typography.small,
    color: '#DBEAFE',
    marginTop: 1,
  },
  yearReviewArrow: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#FDE68A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { ...typography.h1, color: colors.text },
  headerSub: { ...typography.small, color: colors.textMuted, marginTop: 2, fontWeight: '600' },
  bonusNoticeWrap: {
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm,
  },
  bonusNoticeCard: {
    borderRadius: radius.lg,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: '#10B981',
    gap: 8,
  },
  bonusNoticeTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  bonusNoticeIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: 'rgba(16, 185, 129, 0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bonusNoticeTitle: {
    ...typography.bodyBold,
    flex: 1,
    fontSize: 14,
    fontWeight: '800',
  },
  bonusNoticeClose: {
    padding: 4,
  },
  bonusNoticeBody: {
    ...typography.small,
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: '500',
  },
  bonusNoticeBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: radius.pill,
    marginTop: 2,
  },
  bonusNoticeBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  trialChip: {
    alignSelf: 'flex-start',
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    backgroundColor: colors.successLight,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: '#A7F3D0',
  },
  trialChipText: { ...typography.small, color: colors.success, fontWeight: '700' },
  topupBanner: {
    backgroundColor: colors.errorLight,
    borderColor: '#F5B5B5',
    borderWidth: 1,
    marginHorizontal: spacing.md,
    marginTop: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  topupBannerText: { ...typography.small, color: '#B00020', flex: 1 },
  topupBannerBtn: { ...typography.bodyBold, color: colors.primary },
  onlinePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.divider,
  },
  onlinePillActive: {
    borderColor: colors.success,
    backgroundColor: colors.successLight,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  onlineLabel: { ...typography.caption, color: colors.textSecondary, fontWeight: '700' },
  onlineLabelActive: { color: colors.success },
  list: { padding: spacing.md },
  listEmpty: { flexGrow: 1, justifyContent: 'center' },
  card: {
    backgroundColor: colors.background,
    borderRadius: 20,
    padding: spacing.md,
    marginBottom: spacing.md,
    shadowColor: '#0E1730',
    shadowOpacity: 0.06,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
  cardFemale: { borderLeftWidth: 4, borderLeftColor: '#EC4899' },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  cardHeaderLeft: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  serviceIconTile: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    backgroundColor: colors.primary100,
    alignItems: 'center',
    justifyContent: 'center',
  },
  serviceIconTileParcel: { backgroundColor: colors.successLight },
  serviceLabel: { ...typography.bodyBold, color: colors.text, fontSize: 15 },

  timeAgo: { ...typography.small, color: colors.textMuted },
  sourceBadge: {
    backgroundColor: colors.infoLight,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: radius.pill,
  },
  sourceBadgeText: { ...typography.small, color: colors.info, fontWeight: '700' },
  routeBlock: { paddingVertical: spacing.xs },
  routeRow: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 2 },
  routeMarker: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.sm,
    marginTop: 1,
  },
  routeLabel: {
    ...typography.small,
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  routeConnector: {
    width: 2,
    height: 18,
    borderRadius: 1,
    backgroundColor: colors.border,
    borderStyle: 'dotted',
    borderLeftWidth: 2,
    borderLeftColor: colors.border,
    marginLeft: 10,
  },
  routeText: { ...typography.bodyBold, color: colors.text },
  routeSub: { ...typography.small, color: colors.textMuted },
  pickupLocBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 8,
    marginLeft: 30,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.sm,
    backgroundColor: colors.successLight,
    borderWidth: 1,
    borderColor: colors.success,
  },
  pickupLocBtnText: {
    ...typography.small,
    color: colors.success,
    fontWeight: '700',
  },
  cardInfo: {
    backgroundColor: colors.surface,
    padding: spacing.md,
    borderRadius: radius.md,
    marginVertical: spacing.sm,
    gap: 2,
  },
  cardInfoText: { ...typography.caption, color: colors.text },
  fareRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  fareText: { ...typography.bodyBold, color: colors.text, flexShrink: 1 },
  farePrice: { color: colors.success, fontWeight: '800' },
  fareNegotiable: { ...typography.bodyBold, color: colors.primary, flexShrink: 1 },
  note: { ...typography.small, color: colors.textSecondary, marginTop: 4, fontStyle: 'italic' },
  extrasBlock: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.sm,
    marginTop: spacing.sm,
  },
  extrasTitle: { ...typography.small, color: colors.primary, fontWeight: '800', marginBottom: 6 },
  extrasRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  extraTag: {
    backgroundColor: colors.primary100,
    borderColor: '#BFDBFE',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  extraTagText: { ...typography.small, color: colors.primary, fontWeight: '700' },
  cardFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: spacing.sm,
  },
  commissionLabel: { ...typography.small, color: colors.textSecondary },
  commissionRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: 2 },
  commissionValue: { ...typography.bodyBold, color: colors.error },
  commissionStruck: {
    textDecorationLine: 'line-through',
    color: colors.textMuted,
  },
  bonusTag: {
    backgroundColor: colors.successLight,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  bonusTagText: { ...typography.small, color: colors.success, fontWeight: '700' },

  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xl },
  emptyIconCircle: {
    width: 108,
    height: 108,
    borderRadius: 54,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.divider,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.lg,
  },
  emptyTitle: { ...typography.h3, color: colors.text, textAlign: 'center', marginBottom: spacing.xs },
  emptySubtitle: {
    ...typography.caption,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.lg,
    lineHeight: 20,
  },
  refreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.primary,
  },
  refreshBtnText: { ...typography.bodyBold, color: colors.primary },
  pullHintRow: { justifyContent: 'center', marginTop: spacing.sm },
  pullHint: {
    ...typography.caption,
    color: colors.textMuted,
  },
  landmarkText: {
    ...typography.small,
    color: colors.primary,
    fontWeight: '700',
  },
  corridorBar: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xs,
    gap: 6,
  },
  corridorTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  cabinRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.background,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 6,
  },
  cabinText: {
    ...typography.small,
    color: colors.textSecondary,
  },
  seatDots: {
    flexDirection: 'row',
    gap: 4,
    marginLeft: 2,
  },
  seatDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.border,
  },
  seatDotFilled: {
    backgroundColor: colors.success,
  },
  corridorActionGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  transitToggle: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  transitToggleActive: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.primary,
  },
  transitToggleText: {
    ...typography.small,
    color: colors.textSecondary,
    fontWeight: '700',
  },
  transitToggleTextActive: {
    color: colors.primary,
  },
  returnTripBtn: {
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.primary,
    backgroundColor: colors.primary100,
  },
  returnTripBtnActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  returnTripBtnText: {
    ...typography.small,
    color: colors.primary,
    fontWeight: '700',
  },
  returnTripBtnTextActive: {
    color: colors.textOnPrimary,
  },
  corridorChips: {
    gap: 6,
    paddingVertical: 2,
  },
  corridorChip: {
    paddingHorizontal: spacing.sm + 4,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
  },
  corridorChipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  corridorChipText: {
    ...typography.small,
    color: colors.textSecondary,
    fontWeight: '700',
  },
  corridorChipTextActive: {
    color: colors.textOnPrimary,
  },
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
    ...typography.caption,
    color: colors.textSecondary,
    textAlign: 'center',
    lineHeight: 20,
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
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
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
    borderRadius: radius.lg,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disclosureAllowText: {
    ...typography.bodyBold,
    color: colors.textOnPrimary,
  },
  cardHeaderBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  distanceBadge: {
    backgroundColor: colors.primary50,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.primary100,
  },
  distanceBadgeText: {
    ...typography.small,
    color: colors.primary,
    fontWeight: '800',
  },
  fareOriginalStruck: {
    ...typography.small,
    color: colors.textMuted,
    textDecorationLine: 'line-through',
  },
  discountHint: {
    ...typography.small,
    color: colors.success,
    marginTop: 2,
  },
});
