import React, { useEffect, useMemo, useState, useRef, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Animated,
  Easing,
  Alert,
  ScrollView,
  Dimensions,
  NativeSyntheticEvent,
  NativeScrollEvent,
  Vibration,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Icon, IconText, type IconName } from '../src/components/Icon';
import { Button } from '../src/components/Button';
import { getOrder, cancelOrder, type Order } from '../src/api/orders';
import { describeApiError } from '../src/api/errors';
import { useAuthStore } from '../src/store/auth';
import { useOrderStore } from '../src/store/order';
import { connectPassengerSocket } from '../src/services/passengerSocket';
import { presentLocalNotification } from '../src/services/notifications';
import { isAppForeground } from '../src/utils/appForeground';
import { addNotification } from '../src/services/notificationHistory';
import { formatDepartureTime, resolveDepartureWire } from '../src/utils/departureTime';
import { useThemeStore } from '../src/store/theme';
import { typography, spacing, radius } from '../src/theme';
import type { ThemeColors } from '../src/theme/colors-themed';

const { width: SCREEN_W } = Dimensions.get('window');

// Promo / info banners shown while the passenger waits. Copy and colors adapt
// automatically to the current season (winter / spring / summer / autumn).
type Season = 'winter' | 'spring' | 'summer' | 'autumn';
type Banner = { icon: IconName; titleKey: string; textKey: string; bg: string; darkBg: string };

function getCurrentSeason(date: Date = new Date()): Season {
  const month = date.getMonth(); // 0 = Jan ... 11 = Dec
  if (month === 11 || month <= 1) return 'winter';
  if (month >= 2 && month <= 4) return 'spring';
  if (month >= 5 && month <= 7) return 'summer';
  return 'autumn';
}

const SEASONAL_BANNERS: Record<Season, Banner[]> = {
  winter: [
    {
      icon: 'car',
      titleKey: 'searching.winter1Title',
      textKey: 'searching.winter1Text',
      bg: '#E0F2FE',
      darkBg: '#162C46',
    },
    {
      icon: 'shield',
      titleKey: 'searching.winter2Title',
      textKey: 'searching.winter2Text',
      bg: '#EEF2FF',
      darkBg: '#1E294B',
    },
    {
      icon: 'clock',
      titleKey: 'searching.winter3Title',
      textKey: 'searching.winter3Text',
      bg: '#ECFDF5',
      darkBg: '#13322A',
    },
  ],
  spring: [
    {
      icon: 'route',
      titleKey: 'searching.spring1Title',
      textKey: 'searching.spring1Text',
      bg: '#ECFDF5',
      darkBg: '#13322A',
    },
    {
      icon: 'taxi',
      titleKey: 'searching.spring2Title',
      textKey: 'searching.spring2Text',
      bg: '#EEF2FF',
      darkBg: '#1E294B',
    },
    {
      icon: 'card',
      titleKey: 'searching.spring3Title',
      textKey: 'searching.spring3Text',
      bg: '#FEF3C7',
      darkBg: '#3A2A10',
    },
  ],
  summer: [
    {
      icon: 'sun',
      titleKey: 'searching.summer1Title',
      textKey: 'searching.summer1Text',
      bg: '#FEF3C7',
      darkBg: '#3A2A10',
    },
    {
      icon: 'flash',
      titleKey: 'searching.summer2Title',
      textKey: 'searching.summer2Text',
      bg: '#E0F2FE',
      darkBg: '#162C46',
    },
    {
      icon: 'taxi',
      titleKey: 'searching.summer3Title',
      textKey: 'searching.summer3Text',
      bg: '#ECFDF5',
      darkBg: '#13322A',
    },
  ],
  autumn: [
    {
      icon: 'car',
      titleKey: 'searching.autumn1Title',
      textKey: 'searching.autumn1Text',
      bg: '#FFF7ED',
      darkBg: '#3B2314',
    },
    {
      icon: 'shield',
      titleKey: 'searching.autumn2Title',
      textKey: 'searching.autumn2Text',
      bg: '#EEF2FF',
      darkBg: '#1E294B',
    },
    {
      icon: 'card',
      titleKey: 'searching.autumn3Title',
      textKey: 'searching.autumn3Text',
      bg: '#ECFDF5',
      darkBg: '#13322A',
    },
  ],
};

const AUTO_ROTATE_MS = 7000;
// Consecutive failed status polls before we tell the passenger we've lost contact.
const POLL_FAILURES_BEFORE_WARNING = 3;

export default function SearchingScreen() {
  const { t } = useTranslation();
  const colors = useThemeStore((s) => s.colors);
  const isDark = useThemeStore((s) => s.isDark);
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { orderId } = useLocalSearchParams<{ orderId: string }>();
  const user = useAuthStore((s) => s.user);
  const orderDraft = useOrderStore();
  const banners = useMemo(() => SEASONAL_BANNERS[getCurrentSeason()], []);
  const [status, setStatus] = useState<'new' | 'accepted' | 'expired'>('new');
  const [orderData, setOrderData] = useState<Order | null>(null);
  const [elapsed, setElapsed] = useState(0);
  // True after several consecutive failed polls, so the passenger is told the app has lost
  // contact instead of watching the timer climb forever.
  const [connectionLost, setConnectionLost] = useState(false);
  // Synchronous guard so two taps can't stack two confirm dialogs and fire two cancels.
  const cancelInFlightRef = useRef(false);
  const [cancelling, setCancelling] = useState(false);
  const [pulseAnim] = useState(() => new Animated.Value(0));
  // Fire the "driver found" notification exactly once (WS and polling can both
  // observe the acceptance — this guard prevents a duplicate alert).
  const notifiedRef = useRef(false);

  const formatPrice = (p: number | null | undefined) =>
    (typeof p === 'number' && Number.isFinite(p) ? p : 0)
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

  // Notify the passenger that a driver accepted: a visible+audible local
  // notification, a vibration, and an entry in the in-app notification history.
  const notifyDriverFound = useCallback(() => {
    if (notifiedRef.current) return;
    notifiedRef.current = true;
    const title = t('order.driverFound');
    const body = t('order.driverAccepted');
    try {
      Vibration.vibrate(400);
    } catch {}
    presentLocalNotification(title, body, { type: 'order_accepted', order_id: parseInt(orderId) });
    addNotification({ title, body, type: 'order_accepted', data: { order_id: parseInt(orderId) } });
  }, [t, orderId]);

  // --- Banner carousel state ---
  const bannerRef = useRef<ScrollView>(null);
  const [bannerIndex, setBannerIndex] = useState(0);
  const bannerIndexRef = useRef(0);

  // Elapsed timer (counts up mm:ss from actual order creation time so navigating
  // away and returning to this screen preserves the real waiting duration).
  const mountTimeRef = useRef(Date.now());
  const orderCreatedAt = orderData?.created_at;
  useEffect(() => {
    const parsed = orderCreatedAt ? Date.parse(orderCreatedAt) : NaN;
    const startedAt = Number.isFinite(parsed) ? parsed : mountTimeRef.current;
    const syncElapsed = () => {
      setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    };
    syncElapsed();
    const i = setInterval(syncElapsed, 1000);
    return () => clearInterval(i);
  }, [orderCreatedAt]);

  const mmss = (s: number) =>
    `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

  // Pulse animation (only meaningful while searching)
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 1500,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 0,
          duration: 1500,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
    // pulseAnim is a stable Animated.Value ref; run this loop once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-rotate banners right -> left every 7s.
  useEffect(() => {
    const id = setInterval(() => {
      const next = (bannerIndexRef.current + 1) % banners.length;
      bannerIndexRef.current = next;
      setBannerIndex(next);
      bannerRef.current?.scrollTo({ x: next * SCREEN_W, animated: true });
    }, AUTO_ROTATE_MS);
    return () => clearInterval(id);
  }, [banners.length]);

  const onBannerScrollEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const i = Math.round(e.nativeEvent.contentOffset.x / SCREEN_W);
      bannerIndexRef.current = i;
      setBannerIndex(i);
    },
    []
  );

  const terminalHandledRef = useRef(false);
  const handleTerminalStatus = useCallback(
    (kind: 'cancelled' | 'expired', numericId: number) => {
      if (terminalHandledRef.current) return;
      terminalHandledRef.current = true;
      const title = t(
        kind === 'expired' ? 'searching.expiredTitle' : 'searching.cancelledTitle'
      );
      const body = t(
        kind === 'expired' ? 'searching.expiredBody' : 'searching.cancelledBody'
      );
      const notifType = kind === 'expired' ? 'order_expired' : 'order_cancelled';
      presentLocalNotification(title, body, {
        type: notifType,
        order_id: numericId,
      });
      addNotification({
        title,
        body,
        type: notifType,
        data: { order_id: numericId },
      });
      if (kind === 'expired') {
        try {
          Vibration.vibrate(150);
        } catch {}
        setStatus('expired');
        return;
      }
      Alert.alert(
        title,
        body,
        [{ text: t('common.ok'), onPress: () => router.replace('/(tabs)/home') }]
      );
    },
    [t]
  );

  const handleRetryOrder = useCallback(() => {
    const src = orderData;
    const setField = orderDraft.setField;
    if (src) {
      if (src.from_city) setField('fromCity', src.from_city);
      if (src.to_city) setField('toCity', src.to_city);
      if (src.from_address) setField('fromAddress', src.from_address);
      if (src.to_address) setField('toAddress', src.to_address);
      if (typeof src.from_lat === 'number') setField('fromLat', src.from_lat);
      if (typeof src.from_lon === 'number') setField('fromLon', src.from_lon);
      if (typeof src.to_lat === 'number') setField('toLat', src.to_lat);
      if (typeof src.to_lon === 'number') setField('toLon', src.to_lon);
      if (src.service_type) setField('serviceType', src.service_type);
      if (typeof src.person_count === 'number' && src.person_count > 0) {
        orderDraft.setPersonCount(src.person_count);
      }
      setField('hasRoofRack', Boolean(src.has_roof_rack));
      setField('femaleOnly', Boolean(src.female_only));
      setField('note', (src.note || '').trim());
    }
    const svc = src?.service_type || orderDraft.serviceType;
    router.replace(svc === 'parcel' ? '/tariff' : '/new-order');
  }, [orderData, orderDraft]);

  // Connect to WebSocket — on accept, show the "driver found" status and then
  // move to the live order screen after a short pause (so the message is seen).
  useEffect(() => {
    if (!user) return;
    const numericId = parseInt(orderId);
    const handle = connectPassengerSocket({
      userId: user.id,
      onMessage: (msg) => {
        if (msg.order_id?.toString() !== orderId) return;
        if (msg.type === 'order_accepted') {
          notifyDriverFound();
          setStatus('accepted');
        } else if (msg.type === 'order_cancelled') {
          handleTerminalStatus('cancelled', numericId);
        } else if (msg.type === 'order_expired') {
          handleTerminalStatus('expired', numericId);
        }
      },
    });
    return () => handle.close();
    // Re-open the socket only when the user/order changes; notifyDriverFound is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, orderId]);

  // Polling fallback (in case the WS event is missed).
  useEffect(() => {
    const id = parseInt(orderId);
    if (!Number.isFinite(id) || id <= 0) {
      router.replace('/(tabs)/home');
      return;
    }
    let alive = true;
    let failures = 0;
    const poll = async () => {
      if (!alive || !isAppForeground() || !useAuthStore.getState().isAuthenticated) return;
      if (terminalHandledRef.current) return;
      try {
        const order = await getOrder(id);
        if (!alive) return;
        setOrderData(order);
        failures = 0;
        setConnectionLost(false);
        if (order.status === 'accepted' || order.status === 'in_progress') {
          notifyDriverFound();
          setStatus('accepted');
        } else if (order.status === 'completed') {
          if (terminalHandledRef.current) return;
          terminalHandledRef.current = true;
          clearInterval(interval);
          router.replace(`/order/${id}`);
        } else if (order.status === 'cancelled' || order.status === 'expired') {
          clearInterval(interval);
          handleTerminalStatus(order.status, id);
        }
      } catch {
        if (!alive) return;
        failures += 1;
        if (failures >= POLL_FAILURES_BEFORE_WARNING) setConnectionLost(true);
      }
    };
    poll();
    const interval = setInterval(poll, 5000);
    return () => {
      alive = false;
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  // Once a driver is found, auto-open the live order screen after a short pause.
  useEffect(() => {
    if (status !== 'accepted') return;
    const tmo = setTimeout(() => router.replace(`/order/${orderId}`), 3500);
    return () => clearTimeout(tmo);
  }, [status, orderId]);

  const handleCancel = () => {
    Alert.alert(t('order.cancelOrder'), t('common.confirm') + '?', [
      { text: t('common.no'), style: 'cancel' },
      {
        text: t('common.yes'),
        style: 'destructive',
        onPress: async () => {
          if (cancelInFlightRef.current) return;
          cancelInFlightRef.current = true;
          setCancelling(true);
          try {
            await cancelOrder(parseInt(orderId));
            router.replace('/(tabs)/home');
          } catch (e: any) {
            cancelInFlightRef.current = false;
            setCancelling(false);
            Alert.alert(t('common.error'), describeApiError(e, t));
          }
        },
      },
    ]);
  };

  const found = status === 'accepted';
  const expired = status === 'expired';

  // Full order details: prefer live server `orderData`, fall back to the local draft so
  // the passenger sees every detail the very instant they tap "Buyurtma berish".
  const details = useMemo(() => {
    if (orderData) {
      const noteText = (orderData.note || '').trim();
      const isCard =
        noteText.toLowerCase().includes('karta orqali') ||
        noteText.toLowerCase().includes('карт') ||
        noteText.toLowerCase().includes('card');
      return {
        fromCity: orderData.from_city,
        toCity: orderData.to_city,
        fromAddress: orderData.from_address,
        toAddress: orderData.to_address,
        serviceType: orderData.service_type,
        personCount: orderData.person_count,
        departureTime: orderData.departure_time,
        price: orderData.payable ?? orderData.price,
        paymentMethod: isCard ? 'card' : 'cash',
        hasRoofRack: Boolean(orderData.has_roof_rack),
        femaleOnly: Boolean(orderData.female_only),
        note: noteText,
      };
    }
    if (orderDraft.fromCity && orderDraft.toCity) {
      return {
        fromCity: orderDraft.fromCity,
        toCity: orderDraft.toCity,
        fromAddress: orderDraft.fromAddress,
        toAddress: orderDraft.toAddress,
        serviceType: orderDraft.serviceType,
        personCount: orderDraft.personCount,
        departureTime: resolveDepartureWire(
          orderDraft.departureTime,
          orderDraft.customDepartureTime
        ),
        price: null as number | null,
        paymentMethod: orderDraft.paymentMethod,
        hasRoofRack: Boolean(orderDraft.hasRoofRack),
        femaleOnly: Boolean(orderDraft.femaleOnly),
        note: (orderDraft.note || '').trim(),
      };
    }
    return null;
  }, [orderData, orderDraft]);

  const scale = pulseAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 1.35] });
  const opacity = pulseAnim.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] });

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Status header */}
        <View style={styles.statusCard}>
          <View style={styles.statusIconWrap}>
            {!found && !expired && (
              <Animated.View style={[styles.pulse, { transform: [{ scale }], opacity }]} />
            )}
            {expired && (
              <View
                style={[
                  styles.expiredHalo,
                  { backgroundColor: isDark ? 'rgba(245, 158, 11, 0.16)' : 'rgba(245, 158, 11, 0.14)' },
                ]}
              />
            )}
            <View
              style={[
                styles.statusIcon,
                found && styles.statusIconFound,
                expired && styles.statusIconExpired,
              ]}
            >
              <Icon
                name={found ? 'accepted' : expired ? 'active' : 'search'}
                size={28}
                color="#FFFFFF"
              />
            </View>
          </View>

          <View
            style={[
              styles.sentPill,
              expired && {
                backgroundColor: isDark ? 'rgba(245, 158, 11, 0.18)' : '#FEF3C7',
              },
            ]}
          >
            <IconText
              name={expired ? 'clock' : 'check'}
              size={13}
              color={expired ? (isDark ? '#FBBF24' : '#B45309') : colors.success}
              textStyle={[
                styles.sentLabel,
                expired && { color: isDark ? '#FBBF24' : '#B45309' },
              ]}
              style={styles.sentLabelRow}
            >
              {expired ? t('searching.expiredBadge') : t('searching.orderSent')}
            </IconText>
          </View>

          {found ? (
            <>
              <Text style={styles.statusTitle}>{t('searching.statusFound')}</Text>
              <Text style={styles.statusSub}>{t('searching.statusFoundSub')}</Text>
            </>
          ) : expired ? (
            <>
              <Text style={styles.statusTitle}>{t('searching.expiredTitle')}</Text>
              <Text style={styles.expiredExplanation}>{t('searching.expiredBody')}</Text>
              <View
                style={[
                  styles.noChargeBadge,
                  {
                    backgroundColor: isDark ? 'rgba(16, 185, 129, 0.14)' : '#ECFDF5',
                    borderColor: isDark ? 'rgba(16, 185, 129, 0.3)' : '#A7F3D0',
                  },
                ]}
              >
                <Icon name="shieldCheck" size={15} color={colors.success} />
                <Text style={styles.noChargeText}>{t('searching.expiredNoCharge')}</Text>
              </View>
            </>
          ) : (
            <>
              <Text style={styles.statusTitle}>{t('searching.statusSearching')}</Text>
              <Text style={styles.timer}>{mmss(elapsed)}</Text>
              <Text style={[styles.statusSub, connectionLost && { color: colors.error }]}>
                {connectionLost
                  ? t('searching.connectionLost')
                  : t('searching.statusSearchingSub')}
              </Text>
            </>
          )}

          {/* Full Order Details Card (Buyurtma tafsilotlari) */}
          {details && (
            <View style={styles.orderSummaryCard}>
              <View style={styles.orderSummaryHeader}>
                <Text style={styles.orderSummaryHeading}>
                  {t('newOrder.orderDetailsTitle')}
                </Text>
                <Text style={styles.orderSummaryPrice}>
                  {details.serviceType === 'parcel'
                    ? t('order.negotiable')
                    : details.price != null
                    ? `${formatPrice(details.price)} ${t('common.currency')}`
                    : '…'}
                </Text>
              </View>

              <View style={styles.orderSummaryRoute}>
                <View style={styles.dotGreen} />
                <Text style={styles.orderSummaryCity} numberOfLines={1}>
                  {details.fromCity}
                </Text>
                <Icon name="arrowRight" size={14} color={colors.textMuted} />
                <View style={styles.dotPrimary} />
                <Text style={styles.orderSummaryCity} numberOfLines={1}>
                  {details.toCity}
                </Text>
              </View>

              {!!details.fromAddress && details.fromAddress !== details.fromCity && (
                <Text style={styles.orderSummaryAddress} numberOfLines={1}>
                  {details.fromAddress}
                </Text>
              )}

              <View style={styles.orderSummaryChips}>
                <View style={styles.orderDetailChip}>
                  <Icon name="clock" size={13} color={colors.primary} />
                  <Text style={styles.orderDetailChipText}>
                    {formatDepartureTime(details.departureTime, t)}
                  </Text>
                </View>

                <View style={styles.orderDetailChip}>
                  <Icon
                    name={
                      details.serviceType === 'parcel'
                        ? 'parcel'
                        : details.serviceType === 'full_car'
                        ? 'car'
                        : 'people'
                    }
                    size={13}
                    color={colors.primary}
                  />
                  <Text style={styles.orderDetailChipText}>
                    {details.serviceType === 'parcel'
                      ? t('order.parcel')
                      : details.serviceType === 'full_car'
                      ? t('order.fullCar')
                      : t('order.personsCount', { count: details.personCount })}
                  </Text>
                </View>

                <View style={styles.orderDetailChip}>
                  <Icon
                    name={details.paymentMethod === 'card' ? 'card' : 'cash'}
                    size={13}
                    color={colors.primary}
                  />
                  <Text style={styles.orderDetailChipText}>
                    {details.paymentMethod === 'card' ? t('order.card') : t('order.cash')}
                  </Text>
                </View>
              </View>

              {(details.hasRoofRack || details.femaleOnly || !!details.note) && (
                <View style={styles.orderExtrasWrap}>
                  {details.hasRoofRack && (
                    <Text style={styles.orderExtraTag}>🧳 {t('newOrder.roofRack')}</Text>
                  )}
                  {details.femaleOnly && (
                    <Text style={styles.orderExtraTag}>👩 {t('newOrder.femaleInCabin')}</Text>
                  )}
                  {!!details.note && (
                    <Text style={styles.orderNoteText} numberOfLines={2}>
                      ✍️ {details.note}
                    </Text>
                  )}
                </View>
              )}
            </View>
          )}
        </View>

        {/* Helpful tips when no driver was found, or seasonal info banners while waiting */}
        {expired ? (
          <View style={styles.tipsArea}>
            <View style={styles.tipsCard}>
              <Text style={styles.tipsTitle}>{t('searching.expiredTipsTitle')}</Text>
              {(
                [
                  { icon: 'refresh' as IconName, key: 'searching.expiredTip1' },
                  { icon: 'clock' as IconName, key: 'searching.expiredTip2' },
                  { icon: 'location' as IconName, key: 'searching.expiredTip3' },
                ] as const
              ).map((tip, idx) => (
                <View key={tip.key} style={[styles.tipRow, idx > 0 && styles.tipRowBorder]}>
                  <View
                    style={[
                      styles.tipIconWrap,
                      { backgroundColor: isDark ? 'rgba(20, 184, 166, 0.14)' : '#F0FDFA' },
                    ]}
                  >
                    <Icon name={tip.icon} size={17} color={colors.primary} />
                  </View>
                  <Text style={styles.tipText}>{t(tip.key)}</Text>
                </View>
              ))}
            </View>
          </View>
        ) : (
          <View style={styles.bannerArea}>
            <ScrollView
              ref={bannerRef}
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              onMomentumScrollEnd={onBannerScrollEnd}
              scrollEventThrottle={16}
            >
              {banners.map((b, i) => (
                <View key={i} style={styles.bannerPage}>
                  <View style={[styles.banner, { backgroundColor: isDark ? b.darkBg : b.bg }]}>
                    <Icon name={b.icon} size={34} color={colors.primary} style={styles.bannerEmoji} />
                    <Text style={styles.bannerTitle}>{t(b.titleKey)}</Text>
                    <Text style={styles.bannerText}>{t(b.textKey)}</Text>
                  </View>
                </View>
              ))}
            </ScrollView>
            {/* Dots */}
            <View style={styles.dots}>
              {banners.map((_, i) => (
                <View key={i} style={[styles.dot, i === bannerIndex && styles.dotActive]} />
              ))}
            </View>
          </View>
        )}
      </ScrollView>

      <View style={styles.footer}>
        {found ? (
          <Button title={t('searching.viewOrder')} onPress={() => router.replace(`/order/${orderId}`)} />
        ) : expired ? (
          <View style={styles.expiredFooterActions}>
            <Button title={t('searching.retryOrder')} onPress={handleRetryOrder} />
            <Button
              title={t('searching.backHome')}
              onPress={() => router.replace('/(tabs)/home')}
              variant="outline"
            />
          </View>
        ) : (
          <Button
            title={t('order.cancelOrder')}
            onPress={handleCancel}
            variant="outline"
            loading={cancelling}
            disabled={cancelling}
          />
        )}
      </View>
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  scrollContent: { flexGrow: 1, justifyContent: 'space-between', paddingBottom: spacing.sm },
  statusCard: {
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  statusIconWrap: {
    width: 76,
    height: 76,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xs,
  },
  pulse: {
    position: 'absolute',
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: colors.primary,
  },
  statusIcon: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.primary,
    shadowOpacity: 0.25,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  statusIconFound: { backgroundColor: colors.success },
  statusIconExpired: {
    backgroundColor: '#F59E0B',
    shadowColor: '#F59E0B',
  },
  expiredHalo: {
    position: 'absolute',
    width: 76,
    height: 76,
    borderRadius: 38,
  },
  sentPill: {
    backgroundColor: colors.successLight,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: radius.pill,
    marginBottom: spacing.xs,
  },
  sentLabelRow: { justifyContent: 'center', flex: 0 },
  sentLabel: { ...typography.small, color: colors.success, fontWeight: '700' },
  statusTitle: { ...typography.h3, color: colors.text, textAlign: 'center' },
  timer: {
    ...typography.h2,
    color: colors.primary,
    textAlign: 'center',
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  statusSub: {
    ...typography.caption,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: 2,
    paddingHorizontal: spacing.md,
  },
  expiredExplanation: {
    ...typography.caption,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: 6,
    paddingHorizontal: spacing.sm,
    lineHeight: 21,
  },
  noChargeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: spacing.sm + 2,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  noChargeText: {
    ...typography.small,
    color: colors.success,
    fontWeight: '700',
    flexShrink: 1,
  },
  orderSummaryCard: {
    width: '100%',
    marginTop: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 6,
  },
  orderSummaryHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  orderSummaryHeading: {
    ...typography.small,
    color: colors.textMuted,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  orderSummaryRoute: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dotGreen: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.success,
  },
  dotPrimary: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.primary,
  },
  orderSummaryCity: {
    ...typography.bodyBold,
    color: colors.text,
    flexShrink: 1,
  },
  orderSummaryAddress: {
    ...typography.small,
    color: colors.textSecondary,
  },
  orderSummaryChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  orderDetailChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.background,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  orderDetailChipText: {
    ...typography.small,
    color: colors.text,
    fontWeight: '700',
    fontSize: 12,
  },
  orderExtrasWrap: {
    gap: 3,
    paddingTop: 2,
  },
  orderExtraTag: {
    ...typography.small,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  orderNoteText: {
    ...typography.small,
    color: colors.textSecondary,
  },
  orderSummaryPrice: {
    ...typography.bodyBold,
    color: colors.primary,
    fontWeight: '800',
  },
  bannerArea: { justifyContent: 'center', paddingVertical: spacing.sm },
  bannerPage: {
    width: SCREEN_W,
    paddingHorizontal: spacing.lg,
    justifyContent: 'center',
  },
  banner: {
    borderRadius: radius.lg,
    padding: spacing.md + 2,
    minHeight: 132,
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
  },
  bannerEmoji: { marginBottom: spacing.xs },
  bannerTitle: { ...typography.h3, color: colors.text, marginBottom: spacing.xs },
  bannerText: { ...typography.caption, color: colors.textSecondary, lineHeight: 20 },
  dots: {
    flexDirection: 'row',
    justifyContent: 'center',
    marginTop: spacing.sm + 2,
    gap: 6,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.divider,
  },
  dotActive: { backgroundColor: colors.primary, width: 20 },
  tipsArea: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs,
    paddingBottom: spacing.sm,
  },
  tipsCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 4,
    borderWidth: 1,
    borderColor: colors.border,
  },
  tipsTitle: {
    ...typography.small,
    color: colors.textMuted,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: spacing.xs + 2,
  },
  tipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
  },
  tipRowBorder: {
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  tipIconWrap: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tipText: {
    ...typography.caption,
    color: colors.textSecondary,
    flex: 1,
    lineHeight: 19,
  },
  expiredFooterActions: {
    gap: spacing.sm,
  },
  footer: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
});
