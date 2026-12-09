import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  Animated,
  Easing,
  Dimensions,
} from 'react-native';

import { useTranslation } from 'react-i18next';

import { type DriverOrder } from '../api/driver';
import { Icon, IconText, type IconName } from './Icon';
import {
  derivePickup,
  formatDistance,
  haversineMeters,
  type Coords,
} from './driverMap.helpers';
import { typography, spacing, radius } from '../theme';
import { AcceptButton } from './AcceptButton';
import type { ThemeColors } from '../theme/colors-themed';
import { formatDepartureTime } from '../utils/departureTime';

const { height: SCREEN_H } = Dimensions.get('window');

// Seconds the driver has to respond before the popup auto-dismisses.
const COUNTDOWN_SEC = 25;

interface Props {
  visible: boolean;
  order: DriverOrder | null;
  colors: ThemeColors;
  accepting: boolean;
  /** True during the free trial — commission is shown as a struck-through bonus. */
  onFreeTrial?: boolean;
  /** Optional driver GPS coordinates to display pickup distance. */
  driverCoords?: Coords | null;
  onAccept: () => void;
  onDismiss: () => void;
}

const formatPrice = (p: number | null | undefined) =>
  (typeof p === 'number' && Number.isFinite(p) ? p : 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

const serviceIcon = (type: string): IconName =>
  type === 'parcel' ? 'parcel' : type === 'full_car' ? 'car' : 'taxi';

/**
 * Ride-hailing style "new order" popup. Slides up from the bottom with a
 * dimmed backdrop, an animated countdown bar, the route, price/commission and
 * big Accept / Skip actions. Auto-dismisses after COUNTDOWN_SEC.
 */
export const IncomingOrderModal: React.FC<Props> = ({
  visible, order, colors, accepting, onFreeTrial, driverCoords, onAccept, onDismiss,
}) => {
  const { t } = useTranslation();
  const styles = React.useMemo(() => createStyles(colors), [colors]);

  const [slide] = useState(() => new Animated.Value(SCREEN_H));
  const [backdrop] = useState(() => new Animated.Value(0));
  const [countdown] = useState(() => new Animated.Value(1));
  const [secsLeft, setSecsLeft] = useState(COUNTDOWN_SEC);
  const acceptingRef = useRef(accepting);
  const countdownAnimRef = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    acceptingRef.current = accepting;
    if (accepting) {
      // Freeze the bar while the network request is in flight so slow networks
      // never make the driver think the order expired mid-accept.
      countdownAnimRef.current?.stop();
    }
  }, [accepting]);

  useEffect(() => {
    if (!visible) return;

    setSecsLeft(COUNTDOWN_SEC);
    slide.setValue(SCREEN_H);
    backdrop.setValue(0);
    countdown.setValue(1);

    Animated.parallel([
      Animated.spring(slide, { toValue: 0, friction: 9, tension: 65, useNativeDriver: true }),
      Animated.timing(backdrop, { toValue: 1, duration: 250, useNativeDriver: true }),
    ]).start();

    // Countdown bar (width-driven, JS driver) + auto-dismiss.
    // Kept in a ref so accepting=true or cleanup can stop it cleanly.
    const countdownAnim = Animated.timing(countdown, {
      toValue: 0,
      duration: COUNTDOWN_SEC * 1000,
      easing: Easing.linear,
      useNativeDriver: false,
    });
    countdownAnimRef.current = countdownAnim;
    if (!acceptingRef.current) {
      countdownAnim.start();
    }

    // Held so cleanup can cancel it: otherwise the deferred dismiss survived unmount and
    // fired setIncomingOrder(null) on a gone component — and could land mid-accept.
    let dismissTimer: ReturnType<typeof setTimeout> | null = null;

    const tick = setInterval(() => {
      if (acceptingRef.current) return;
      setSecsLeft((s) => {
        if (s <= 1) {
          clearInterval(tick);
          // Defer onDismiss out of the state updater to avoid calling a parent
          // setState from inside this updater (React "Cannot update a component
          // while rendering a different component" warning) — same guard AdBanner uses.
          dismissTimer = setTimeout(() => {
            if (!acceptingRef.current) onDismiss();
          }, 0);
          return 0;
        }
        return s - 1;
      });
    }, 1000);

    return () => {
      clearInterval(tick);
      if (dismissTimer) clearTimeout(dismissTimer);
      countdownAnim.stop();
      if (countdownAnimRef.current === countdownAnim) {
        countdownAnimRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, order?.id]);

  if (!order) return null;

  const isParcel = order.service_type === 'parcel';
  // Optional on the wire (an OTA can outrun the backend), so fall back to the old
  // behaviour of showing the gross price rather than rendering an empty amount.
  const discount = (order.bonus_used ?? 0) + (order.promo_discount ?? 0);
  const payable = order.payable ?? order.price;
  const hasDiscount = !isParcel && discount > 0;
  const pickupCoords = derivePickup(order);
  const pickupMeters =
    driverCoords && pickupCoords ? haversineMeters(driverCoords, pickupCoords) : NaN;
  const pickupDistanceLabel = Number.isFinite(pickupMeters)
    ? formatDistance(pickupMeters, { km: t('more.unitKm'), m: t('more.unitM') })
    : null;
  const countdownWidth = countdown.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      onRequestClose={() => {
        if (!accepting) onDismiss();
      }}
    >
      <Animated.View style={[styles.backdrop, { opacity: backdrop }]} />
      <View style={styles.wrap} pointerEvents="box-none">
        <Animated.View style={[styles.sheet, { transform: [{ translateY: slide }] }]}>
          {/* Countdown bar */}
          <View style={styles.countdownTrack}>
            <Animated.View style={[styles.countdownFill, { width: countdownWidth }]} />
          </View>

          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <View style={styles.iconTile}>
                <Icon name={serviceIcon(order.service_type)} size={22} color={colors.primary} />
              </View>
              <View>
                <View style={styles.headerTitleRow}>
                  <Icon name="notification" size={18} color={colors.text} />
                  <Text style={styles.headerTitle}>{t('incoming.title')}</Text>
                </View>
                <Text style={styles.headerSub}>
                  {order.source === 'app' ? t('incoming.sourceApp') : 'Telegram'} · {secsLeft}s
                </Text>
              </View>
            </View>
            {order.female_only && (
              <View style={styles.femaleTag}>
                <IconText name="female" size={12} color="#DB2777" textStyle={styles.femaleTagText}>
                  {t('incoming.female')}
                </IconText>
              </View>
            )}
          </View>

          {/* Route — labelled "Qayerdan" / "Qayerga" with a pin/flag icon */}
          <View style={styles.routeBlock}>
            <View style={styles.routeRow}>
              <View style={[styles.routeMarker, { backgroundColor: colors.successLight }]}>
                <Icon name="location" size={13} color={colors.success} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.routeLabel, { color: colors.success }]}>{t('order.from')}</Text>
                <Text style={styles.routeCity}>{order.from_city}</Text>
                {!!order.from_address && (
                  <Text style={styles.routeAddr} numberOfLines={1}>{order.from_address}</Text>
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
                <Text style={styles.routeCity}>{order.to_city}</Text>
                {!!order.to_address && (
                  <Text style={styles.routeAddr} numberOfLines={1}>{order.to_address}</Text>
                )}
              </View>
            </View>
            {!!order.landmark && (
              <Text style={[styles.routeAddr, { marginTop: 6, color: colors.primary, fontWeight: '700' }]} numberOfLines={2}>
                📍 {t('order.landmarkLabel')}: {order.landmark}
              </Text>
            )}
          </View>

          {/* Qo'shimcha talablar — shown right under the route (high & prominent) so the
              driver clearly sees special requirements BEFORE accepting. */}
          {(order.female_only ||
            order.has_roof_rack ||
            order.front_seat ||
            (isParcel && order.parcel_payer)) && (
            <View style={styles.extrasBlock}>
              <IconText name="history" size={12} color={colors.primary} textStyle={styles.extrasTitle}>
                {t('incoming.extras')}
              </IconText>
              <View style={styles.extrasRow}>
                {order.front_seat && (
                  <View style={styles.extraTag}>
                    <Text style={styles.extraTagText}>💺 {t('order.frontSeatBadge')}</Text>
                  </View>
                )}
                {order.female_only && (
                  <View style={styles.extraTag}>
                    <IconText name="female" size={12} color={colors.primary} textStyle={styles.extraTagText}>
                      {t('incoming.femaleInCar')}
                    </IconText>
                  </View>
                )}
                {order.has_roof_rack && (
                  <View style={styles.extraTag}>
                    <IconText name="luggage" size={12} color={colors.primary} textStyle={styles.extraTagText}>
                      {t('incoming.roofRack')}
                    </IconText>
                  </View>
                )}
                {isParcel && order.parcel_payer && (
                  <View style={styles.extraTag}>
                    <Text style={styles.extraTagText}>
                      💳{' '}
                      {t(
                        order.parcel_payer === 'recipient'
                          ? 'order.parcelPayerRecipient'
                          : 'order.parcelPayerSender'
                      )}
                    </Text>
                  </View>
                )}
              </View>
            </View>
          )}

          {/* Meta chips */}
          <View style={styles.chipsRow}>
            <View style={styles.chip}>
              <IconText name="profile" size={13} color={colors.textSecondary} textStyle={styles.chipText}>
                {order.passenger_name || t('order.persons')}
              </IconText>
            </View>
            <View style={styles.chip}>
              <IconText name="clock" size={13} color={colors.textSecondary} textStyle={styles.chipText}>
                {formatDepartureTime(order.departure_time, t)}
              </IconText>
            </View>
            {!isParcel && (
              <View style={styles.chip}>
                <IconText name="people" size={13} color={colors.textSecondary} textStyle={styles.chipText}>
                  {t('more.peopleCount', { n: order.person_count })}
                </IconText>
              </View>
            )}
            <View style={styles.chip}>
              <Text style={styles.chipText}>
                {order.payment_method === 'card' || (order.note || '').toLowerCase().includes('karta')
                  ? `💳 ${t('order.paymentCard')}`
                  : `💵 ${t('order.paymentCash')}`}
              </Text>
            </View>
            {pickupDistanceLabel && (
              <View style={[styles.chip, { backgroundColor: colors.primary50 }]}>
                <IconText name="location" size={13} color={colors.primary} textStyle={[styles.chipText, { color: colors.primary, fontWeight: '700' }]}>
                  {pickupDistanceLabel}
                </IconText>
              </View>
            )}
          </View>

          {/* Price + commission */}
          <View style={styles.priceRow}>
            <View>
              <Text style={styles.priceLabel}>
                {hasDiscount ? t('order.payable') : t('order.price')}
              </Text>
              <Text style={styles.priceValue}>
                {isParcel
                  ? t('more.negotiable')
                  : `${formatPrice(hasDiscount ? payable : order.price)} ${t('more.currency')}`}
              </Text>
              {hasDiscount && (
                <Text style={styles.discountLine}>
                  {t('order.price')}: {formatPrice(order.price)} · -{formatPrice(discount)}
                </Text>
              )}
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={styles.priceLabel}>{t('order.commission')}</Text>
              <Text style={[styles.commission, onFreeTrial && styles.commissionStruck]}>
                -{formatPrice(order.commission)} {t('more.currency')}
              </Text>
              {onFreeTrial && <IconText name="gift" size={12} color={colors.success} textStyle={styles.bonusText}>
                {t('incoming.bonusPeriod')}
              </IconText>}
            </View>
          </View>

          {!isParcel && order.use_bonus && !hasDiscount && (
            <Text style={styles.discountNote}>{t('order.mayUseBonus')}</Text>
          )}
          {hasDiscount && (
            <Text style={styles.discountNote}>{t('order.discountNote')}</Text>
          )}

          {!!order.note && (
            <IconText
              name="chat"
              size={13}
              color={colors.textSecondary}
              textStyle={styles.note}
              numberOfLines={2}
            >
              {order.note}
            </IconText>
          )}

          <View style={styles.acceptWrap}>
            <AcceptButton
              title={t('order.accept')}
              onPress={onAccept}
              loading={accepting}
              fullWidth
            />
          </View>

          <TouchableOpacity
            onPress={onDismiss}
            disabled={accepting}
            style={[styles.skipBtn, accepting && { opacity: 0.45 }]}
            activeOpacity={0.7}
          >
            <Text style={styles.skipBtnText}>{t('incoming.skip')}</Text>
          </TouchableOpacity>
        </Animated.View>
      </View>
    </Modal>
  );
};

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(8,12,28,0.55)' },
  wrap: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.background,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: -6 },
    elevation: 20,
  },
  countdownTrack: {
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.border,
    overflow: 'hidden',
    marginBottom: spacing.md,
  },
  countdownFill: { height: '100%', borderRadius: 3, backgroundColor: colors.success },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  iconTile: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    backgroundColor: colors.primary100,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  headerTitle: { ...typography.h3, color: colors.text },
  headerSub: { ...typography.small, color: colors.textSecondary, marginTop: 2 },
  femaleTag: {
    backgroundColor: '#FCE7F3',
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: radius.pill,
  },
  femaleTagText: { ...typography.small, color: '#DB2777', fontWeight: '700' },
  extrasBlock: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.sm,
    marginBottom: spacing.md,
  },
  extrasTitle: { ...typography.small, color: colors.primary, fontWeight: '800', marginBottom: 6 },
  extrasRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  extraTag: {
    backgroundColor: colors.primary100,
    borderColor: '#BFDBFE',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  extraTagText: { ...typography.small, color: colors.primary, fontWeight: '700' },

  routeBlock: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  // flex-start: each leg is a label / city / address stack, so the marker pins to the top.
  routeRow: { flexDirection: 'row', alignItems: 'flex-start' },
  // Replaces the bare dotFrom/dotTo circles — same slot, now holding the pin/flag icon.
  routeMarker: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.md,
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
    width: 0,
    height: 20,
    borderLeftWidth: 2,
    borderStyle: 'dashed',
    borderColor: colors.border,
    // Centred under the 22px marker (11) less half the 2px border.
    marginLeft: 10,
    marginVertical: 2,
  },
  routeCity: { ...typography.bodyBold, color: colors.text, fontSize: 16 },
  routeAddr: { ...typography.small, color: colors.textSecondary, marginTop: 1 },

  chipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.md },
  chip: {
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radius.pill,
  },
  chipText: { ...typography.caption, color: colors.text },

  priceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    marginBottom: spacing.sm,
  },
  priceLabel: { ...typography.small, color: colors.textSecondary },
  priceValue: { ...typography.h2, color: colors.primary },
  commission: { ...typography.bodyBold, color: colors.error, marginTop: 2 },
  commissionStruck: { textDecorationLine: 'line-through', color: colors.textMuted },
  bonusText: { ...typography.small, color: colors.success, fontWeight: '700', marginTop: 2 },
  discountLine: { ...typography.small, color: colors.textMuted, marginTop: 2 },
  discountNote: {
    ...typography.small,
    color: colors.textMuted,
    marginTop: spacing.xs,
    lineHeight: 16,
  },
  note: { ...typography.small, color: colors.textSecondary, fontStyle: 'italic', marginBottom: spacing.md },

  acceptWrap: { marginTop: spacing.sm },
  skipBtn: { alignItems: 'center', paddingVertical: spacing.md, marginTop: spacing.xs },
  skipBtnText: { ...typography.body, color: colors.textSecondary, fontWeight: '600' },
});
