import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  Animated,
  Modal,
  TextInput,
  Switch,
  KeyboardAvoidingView,
  Platform,
  type LayoutChangeEvent,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { describeApiError } from '../src/api/errors';
import { useTranslation } from 'react-i18next';
import { LinearGradient } from 'expo-linear-gradient';

import {
  createOrder,
  getPriceQuote,
  getRouteLiveStats,
  type PriceQuote,
  type RouteLiveStats,
} from '../src/api/orders';
import { getReferralInfo } from '../src/api/promo';
import { BONUS_UI_ENABLED } from '../src/config/features';
import { Icon } from '../src/components/Icon';
import { OrderCtaButton } from '../src/components/OrderCtaButton';
import { useOrderStore } from '../src/store/order';
import { useThemeStore } from '../src/store/theme';
import { typography, spacing, radius } from '../src/theme';
import { gradients } from '../src/theme/colors';
import type { ThemeColors } from '../src/theme/colors-themed';
import {
  DEPARTURE_CODES,
  departureKey,
  resolveDepartureWire,
} from '../src/utils/departureTime';

/** Inner padding of the passenger-count segmented control, in px. */
const SEG_PAD = 4;
const PERSON_OPTIONS = [1, 2, 3, 4] as const;

/**
 * The order screen.
 *
 * It used to present itself as a numbered form ("3. Ketish vaqti", "4. Yo'lovchi soni")
 * with the price, the payment card, the extras card and the CTA all stacked as
 * similar-looking blocks, so the passenger had to read the whole screen to find the one
 * button that mattered — and on a short phone that button was below the fold.
 *
 * Now: the route is a single card, each choice is one compact control, and the price plus
 * the CTA live in a pinned footer that is visible no matter how far the page is scrolled.
 * The numbers are gone — the route is already chosen by the time this screen opens, so
 * there was never a sequence to walk through here.
 */
export default function NewOrderScreen() {
  const { t } = useTranslation();
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => createStyles(colors), [colors]);
  const orderStore = useOrderStore();

  const [quote, setQuote] = useState<PriceQuote | null>(null);
  const [liveStats, setLiveStats] = useState<RouteLiveStats | null>(null);
  const [routeUnavailable, setRouteUnavailable] = useState(false);
  // Non-404 quote failure (network etc.): distinct from "route not available".
  const [quoteFailed, setQuoteFailed] = useState(false);
  const [quoteReloadKey, setQuoteReloadKey] = useState(0);
  const [submitting, setSubmitting] = useState<number | 'find' | null>(null);
  // Explicit user selection flags: departure time and passenger count must NOT be
  // auto-selected on open; they only activate after the passenger taps them.
  const [timePicked, setTimePicked] = useState(false);
  const [personsPicked, setPersonsPicked] = useState(false);
  const [missingHint, setMissingHint] = useState<'time' | 'persons' | 'both' | null>(null);
  // Synchronous double-submit guard. `submitting` is state, so the `disabled` prop below
  // only takes effect after a React commit — a fast second tap lands before that and,
  // with a 20s axios timeout, both taps get through and create TWO orders. The server
  // allows MAX_ACTIVE_ORDERS_PER_USER = 2, so nothing stops it: the passenger is taken to
  // /searching for the second order while the first stays open and is accepted by another
  // driver, who then calls about a ride the passenger has no record of (and is charged a
  // commission for). confirm-order.tsx already guards its submit exactly this way.
  const submitInFlightRef = useRef(false);

  // Bonus wallet. This screen is where taxi/full_car orders are actually created, and it
  // never offered the toggle nor sent `use_bonus` — so `reserve_bonus_for_order` failed its
  // very first guard on every ride and the wallet could only ever grow. The one screen that
  // did have the checkbox (confirm-order) is reached only by parcels, which hide it because
  // a negotiated fare has no commission to fund a discount from. Result: bonus was
  // unspendable in practice. Balance is fetched (not stored) because every completed ride
  // can change it server-side and a stale figure would misstate the discount on offer.
  const [bonusBalance, setBonusBalance] = useState(0);
  const [useBonus, setUseBonus] = useState(false);

  // Bottom action-bar sheets
  const [paymentSheet, setPaymentSheet] = useState(false);
  const [optionsSheet, setOptionsSheet] = useState(false);
  // "Boshqa odam" (ordering for someone else) — kept locally, folded into the note.
  const [otherName, setOtherName] = useState('');
  const [otherPhone, setOtherPhone] = useState('');

  const from = orderStore.fromCity || '';
  const to = orderStore.toCity || '';
  const persons = orderStore.personCount;
  // "Bo'sh mashina" (full car): books the whole car, priced as 4 people.
  const isFullCar = orderStore.serviceType === 'full_car';
  const selectedFullCar = personsPicked && isFullCar;

  const formatPrice = (p: number | null | undefined) =>
    (typeof p === 'number' && Number.isFinite(p) ? p : 0)
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

  // --- Passenger-count segmented control ---
  // The sliding indicator needs the real track width, which is only known after layout.
  const [segWidth, setSegWidth] = useState(0);
  // useState, not useRef().current — react-hooks/refs forbids reading a ref during render.
  const [segAnim] = useState(() => new Animated.Value(persons - 1));
  const cell = segWidth > 0 ? (segWidth - SEG_PAD * 2) / PERSON_OPTIONS.length : 0;

  useEffect(() => {
    Animated.spring(segAnim, {
      toValue: persons - 1,
      useNativeDriver: true,
      speed: 20,
      bounciness: 8,
    }).start();
  }, [persons, segAnim]);

  const handleSegLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    setSegWidth((prev) => (Math.abs(prev - w) > 1 ? w : prev));
  };

  // Bonus wallet balance, so the passenger can choose to spend it on this ride.
  //
  // Silent on failure, like confirm-order.tsx: the toggle is an optional saving and a
  // network hiccup must never block ordering a taxi. A zero balance just hides the row.
  //
  // Skipped entirely while BONUS_UI_ENABLED is false — no toggle means no reason to spend a
  // request on the balance, and leaving `bonusBalance` at 0 keeps the row hidden and
  // `use_bonus` out of the payload even if this effect is ever reordered.
  useEffect(() => {
    if (!BONUS_UI_ENABLED) return;
    let active = true;
    getReferralInfo()
      .then((info) => {
        if (active) setBonusBalance(info.bonus_balance || 0);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Price for the current route + passenger count (or full car = 4 people).
  // Runs even before personsPicked so routeUnavailable (404) is detected immediately,
  // while the displayed price stays hidden until the passenger chooses passenger count.
  useEffect(() => {
    let active = true;
    if (!from || !to) return;
    setRouteUnavailable(false);
    setQuoteFailed(false);
    const quoteType = selectedFullCar ? 'full_car' : 'taxi';
    const quotePersons = selectedFullCar ? 4 : personsPicked ? persons : 1;
    getPriceQuote(from, to, quoteType, quotePersons)
      .then((q) => {
        if (!active) return;
        setQuote(q);
        setRouteUnavailable(false);
        setQuoteFailed(false);
      })
      .catch((e: any) => {
        if (!active) return;
        setQuote(null);
        // 404 => this from->to pair has no defined route ("Bu yo'nalish hozircha mavjud emas").
        // Other errors (network, etc.) are NOT treated as "unavailable".
        setRouteUnavailable(e?.response?.status === 404);
        // Track non-404 failures separately so the CTA can be blocked: previously the
        // price bar sat on "..." forever while the order button stayed enabled, letting
        // the passenger order without ever having been shown a price.
        setQuoteFailed(e?.response?.status !== 404);
      });
    return () => {
      active = false;
    };
  }, [from, to, persons, personsPicked, selectedFullCar, quoteReloadKey]);

  // Live driver / free-seat availability on this route (silent on failure).
  useEffect(() => {
    let active = true;
    if (!from || !to) {
      setLiveStats(null);
      return;
    }
    getRouteLiveStats(from, to)
      .then((stats) => {
        if (active) setLiveStats(stats);
      })
      .catch(() => {
        if (active) setLiveStats(null);
      });
    return () => {
      active = false;
    };
  }, [from, to]);

  // Recommendations were removed: passengers no longer see/choose specific drivers.
  // Orders are broadcast to all eligible drivers via the "Buyurtma berish" button.

  // setPersonCount, not setField: it keeps maleCount + femaleCount === personCount, which
  // is what actually goes to the driver.
  const selectDepartureTime = (code: (typeof DEPARTURE_CODES)[number]) => {
    setTimePicked(true);
    setMissingHint((prev) => (prev === 'time' ? null : prev === 'both' ? 'persons' : prev));
    orderStore.setField('departureTime', code);
  };

  const selectPersons = (n: number) => {
    setPersonsPicked(true);
    setMissingHint((prev) => (prev === 'persons' ? null : prev === 'both' ? 'time' : prev));
    orderStore.setPersonCount(n);
    orderStore.setField('serviceType', 'taxi');
  };

  const toggleFullCar = (on: boolean) => {
    setPersonsPicked(true);
    setMissingHint((prev) => (prev === 'persons' ? null : prev === 'both' ? 'time' : prev));
    orderStore.setField('serviceType', on ? 'full_car' : 'taxi');
    orderStore.setPersonCount(on ? 4 : 1);
  };

  // How many optional extras are set, so the row can say so instead of always reading
  // "Sozlamalar" whether or not anything was actually chosen.
  const extrasCount = [
    orderStore.note.trim(),
    otherName.trim() || otherPhone.trim(),
    orderStore.femaleOnly,
    orderStore.hasRoofRack,
    orderStore.promoCode.trim(),
  ].filter(Boolean).length;

  const paymentLabel =
    orderStore.paymentMethod === 'card' ? t('order.card') : t('order.cash');

  const departureSummaryLabel = timePicked
    ? t(departureKey(orderStore.departureTime))
    : t('newOrder.notSelected');

  const personsSummaryLabel = personsPicked
    ? selectedFullCar
      ? t('tariff.fullCar')
      : t('order.personsCount', { count: persons })
    : t('newOrder.notSelected');

  const activeExtraLabels = useMemo(() => {
    const items: string[] = [];
    if (orderStore.hasRoofRack) items.push(`🧳 ${t('newOrder.roofRack')}`);
    if (orderStore.femaleOnly) items.push(`👩 ${t('newOrder.femaleInCabin')}`);
    if (otherName.trim() || otherPhone.trim()) items.push(t('newOrder.forSomeoneElse'));
    if (orderStore.note.trim()) items.push(`✍️ ${orderStore.note.trim()}`);
    return items;
  }, [orderStore.hasRoofRack, orderStore.femaleOnly, orderStore.note, otherName, otherPhone, t]);

  const submit = async (targetDriverId?: number) => {
    if (!from || !to) return;
    if (routeUnavailable) {
      Alert.alert(t('common.attention'), t('newOrder.routeUnavailable'));
      return;
    }
    if (!timePicked && !personsPicked) {
      setMissingHint('both');
      Alert.alert(t('common.attention'), t('newOrder.selectTimeAndPersons'));
      return;
    }
    if (!timePicked) {
      setMissingHint('time');
      Alert.alert(t('common.attention'), t('newOrder.selectTimePrompt'));
      return;
    }
    if (!personsPicked) {
      setMissingHint('persons');
      Alert.alert(t('common.attention'), t('newOrder.selectPersonsPrompt'));
      return;
    }
    if (submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    setSubmitting(targetDriverId ?? 'find');
    try {
      // Fold the optional "Boshqa odam" (someone else) details into the driver note.
      let note = orderStore.note || '';
      if (otherName.trim() || otherPhone.trim()) {
        // Sent to the driver, so label it in the driver-facing canonical language rather
        // than in whatever language the passenger happens to be using.
        const other = `Boshqa odam: ${otherName.trim()} ${otherPhone.trim()}`.trim();
        note = note ? `${note}\n${other}` : other;
      }
      if (orderStore.paymentMethod === 'card') {
        const payTag = "To'lov: Karta orqali";
        if (!note.includes(payTag)) {
          note = note ? `${note}\n${payTag}` : payTag;
        }
      }
      const result = await createOrder({
        service_type: selectedFullCar ? 'full_car' : 'taxi',
        from_city: from,
        to_city: to,
        from_address: orderStore.fromAddress,
        to_address: orderStore.toAddress,
        from_lat: orderStore.fromLat || undefined,
        from_lon: orderStore.fromLon || undefined,
        to_lat: orderStore.toLat || undefined,
        to_lon: orderStore.toLon || undefined,
        person_count: selectedFullCar ? 4 : persons,
        male_count: orderStore.maleCount,
        female_count: orderStore.femaleCount,
        // Canonical wire value, not the localized label the passenger saw.
        departure_time: resolveDepartureWire(
          orderStore.departureTime,
          orderStore.customDepartureTime
        ),
        note: note || undefined,
        has_roof_rack: orderStore.hasRoofRack,
        female_only: orderStore.femaleOnly,
        front_seat: orderStore.frontSeat || undefined,
        pickup_type: 'door',
        landmark: orderStore.landmark.trim() || undefined,
        target_driver_id: targetDriverId,
        // Redeem the code the passenger entered. The store already held promoCode but it
        // was never sent, so a code could never actually be applied to an order.
        promo_code: orderStore.promoCode.trim() || undefined,
        // Only sent when the passenger opted in AND has something to spend. The amount is
        // never sent: the server caps it at this ride's commission (minus any promo) and at
        // BONUS_MAX_PER_RIDE, then reports the result as `order.bonus_used` once a driver
        // accepts. Sending `undefined` rather than `false` keeps the payload unchanged for
        // everyone who has no bonus — which is also exactly what happens while
        // BONUS_UI_ENABLED is false, so the flag needs no server-side counterpart.
        use_bonus: BONUS_UI_ENABLED && useBonus && bonusBalance > 0 ? true : undefined,
      });
      // See confirm-order.tsx: resetting the draft here re-rendered this still-mounted
      // screen with a wiped draft, and `startOrder()` already resets before every new
      // order, so it was redundant as well as risky.
      router.replace({
        pathname: '/searching',
        params: { orderId: result.order.id.toString() },
      });
    } catch (e: any) {
      // Release the guard ONLY on failure. On success we navigate away, and clearing it
      // in a `finally` would reopen the double-submit window for the whole duration of
      // the router.replace animation.
      submitInFlightRef.current = false;
      setSubmitting(null);
      Alert.alert(t('common.error'), describeApiError(e, t));
    }
  };

  const timeMissing = missingHint === 'time' || missingHint === 'both';
  const personsMissing = missingHint === 'persons' || missingHint === 'both';

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <Icon name="back" size={26} color={colors.primary} />
        </TouchableOpacity>
        <Text style={styles.title}>{t('newOrder.title')}</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {/* Route: Qayerdan → Qayerga */}
        <View style={styles.routeCard}>
          <View style={styles.routeCol}>
            <View style={styles.routeRow}>
              <View style={styles.dotFrom} />
              <View style={styles.routeTexts}>
                <Text style={styles.routeLabel}>{t('order.from')}</Text>
                <Text style={styles.routeValue} numberOfLines={1}>
                  {from}
                </Text>
                {!!orderStore.fromAddress && orderStore.fromAddress !== from && (
                  <Text style={styles.routeAddress} numberOfLines={1}>
                    {orderStore.fromAddress}
                  </Text>
                )}
              </View>
            </View>

            <View style={styles.routeConnector} />

            <View style={styles.routeRow}>
              <View style={styles.dotTo} />
              <View style={styles.routeTexts}>
                <Text style={styles.routeLabel}>{t('order.to')}</Text>
                <Text style={styles.routeValue} numberOfLines={1}>
                  {to}
                </Text>
                {!!orderStore.toAddress && orderStore.toAddress !== to && (
                  <Text style={styles.routeAddress} numberOfLines={1}>
                    {orderStore.toAddress}
                  </Text>
                )}
              </View>
            </View>
          </View>

          <TouchableOpacity
            style={styles.swapBtn}
            onPress={orderStore.swapRoute}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={t('newOrder.a11ySwap')}
          >
            <Icon name="swap" size={20} color={colors.primary} />
          </TouchableOpacity>
        </View>

        {/* Live driver & free-seat availability indicator */}
        {liveStats &&
          !routeUnavailable &&
          (liveStats.online_drivers > 0 || liveStats.free_seats_in_filling_cars > 0) && (
            <View style={styles.liveStatsStrip}>
              <View style={styles.liveStatsDot} />
              <Text style={styles.liveStatsText} numberOfLines={2}>
                {liveStats.free_seats_in_filling_cars > 0
                  ? t('newOrder.liveDriversAndSeats', {
                      drivers: liveStats.online_drivers,
                      seats: liveStats.free_seats_in_filling_cars,
                    })
                  : t('newOrder.liveDriversOnline', {
                      drivers: liveStats.online_drivers,
                    })}
              </Text>
            </View>
          )}

        {/* Ketish vaqti — one scrollable row, only highlighted after the user taps */}
        <View style={styles.sectionHead}>
          <Icon name="clock" size={16} color={timeMissing ? colors.error : colors.textMuted} />
          <Text style={[styles.sectionLabel, timeMissing && styles.sectionLabelMissing]}>
            {t('order.departureTime')}
          </Text>
        </View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.timeRow}
        >
          {DEPARTURE_CODES.map((code) => {
            const selected = timePicked && orderStore.departureTime === code;
            return (
              <TouchableOpacity
                key={code}
                style={[
                  styles.timeChip,
                  selected && styles.timeChipSelected,
                  timeMissing && !timePicked && styles.missingOutline,
                ]}
                onPress={() => selectDepartureTime(code)}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityState={{ selected }}
              >
                <Text style={[styles.timeChipText, selected && styles.timeChipTextSelected]}>
                  {t(departureKey(code))}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Yo'lovchi soni + 1-tap Bo'sh mashina (Salon) toggle */}
        <View style={styles.sectionHeadRow}>
          <View style={styles.sectionHeadInline}>
            <Icon
              name="people"
              size={16}
              color={personsMissing ? colors.error : colors.textMuted}
            />
            <Text style={[styles.sectionLabel, personsMissing && styles.sectionLabelMissing]}>
              {t('newOrder.personsStep')}
            </Text>
          </View>
          <TouchableOpacity
            style={[styles.fullCarPill, selectedFullCar && styles.fullCarPillActive]}
            onPress={() => toggleFullCar(!selectedFullCar)}
            activeOpacity={0.85}
            accessibilityRole="switch"
            accessibilityState={{ checked: selectedFullCar }}
            accessibilityLabel={t('tariff.fullCar')}
          >
            <Icon
              name="car"
              size={14}
              color={selectedFullCar ? colors.textOnPrimary : colors.primary}
            />
            <Text
              style={[styles.fullCarPillText, selectedFullCar && styles.fullCarPillTextActive]}
            >
              {t('tariff.fullCar')}
            </Text>
          </TouchableOpacity>
        </View>
        <View
          style={[styles.segment, personsMissing && !personsPicked && styles.missingOutline]}
          onLayout={handleSegLayout}
        >
          {cell > 0 && personsPicked && !selectedFullCar && (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.segIndicator,
                { width: cell, transform: [{ translateX: Animated.multiply(segAnim, cell) }] },
              ]}
            >
              <LinearGradient
                colors={gradients.purple}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={StyleSheet.absoluteFill}
              />
            </Animated.View>
          )}
          {PERSON_OPTIONS.map((n) => {
            const selected = personsPicked && !selectedFullCar && persons === n;
            return (
              <TouchableOpacity
                key={n}
                style={styles.segCell}
                onPress={() => selectPersons(n)}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityState={{ selected }}
              >
                <Text style={[styles.segText, selected && styles.segTextSelected]}>{n}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* To'lov usuli: Naqd pul yoki Karta */}
        <View style={styles.sectionHead}>
          <Icon name="cash" size={16} color={colors.textMuted} />
          <Text style={styles.sectionLabel}>{t('newOrder.paymentMethod')}</Text>
        </View>
        <View style={styles.paymentRow}>
          <TouchableOpacity
            style={[
              styles.paymentPill,
              orderStore.paymentMethod === 'cash' && styles.paymentPillActive,
            ]}
            onPress={() => orderStore.setField('paymentMethod', 'cash')}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityState={{ selected: orderStore.paymentMethod === 'cash' }}
          >
            <Icon
              name="cash"
              size={18}
              color={orderStore.paymentMethod === 'cash' ? colors.primary : colors.textSecondary}
            />
            <Text
              style={[
                styles.paymentPillText,
                orderStore.paymentMethod === 'cash' && styles.paymentPillTextActive,
              ]}
            >
              {t('order.cash')}
            </Text>
            {orderStore.paymentMethod === 'cash' && (
              <Icon name="check" size={15} color={colors.primary} />
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.paymentPill,
              orderStore.paymentMethod === 'card' && styles.paymentPillActive,
            ]}
            onPress={() => orderStore.setField('paymentMethod', 'card')}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityState={{ selected: orderStore.paymentMethod === 'card' }}
          >
            <Icon
              name="card"
              size={18}
              color={orderStore.paymentMethod === 'card' ? colors.primary : colors.textSecondary}
            />
            <Text
              style={[
                styles.paymentPillText,
                orderStore.paymentMethod === 'card' && styles.paymentPillTextActive,
              ]}
            >
              {t('order.card')}
            </Text>
            {orderStore.paymentMethod === 'card' && (
              <Icon name="check" size={15} color={colors.primary} />
            )}
          </TouchableOpacity>
        </View>

        {/* 1-Tap Quick Preferences (Luggage + Female + Note) */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.quickTagsRow}
        >

          <TouchableOpacity
            style={[styles.quickTag, orderStore.hasRoofRack && styles.quickTagActive]}
            onPress={() => orderStore.setField('hasRoofRack', !orderStore.hasRoofRack)}
            activeOpacity={0.8}
          >
            <Text
              style={[
                styles.quickTagText,
                orderStore.hasRoofRack && styles.quickTagTextActive,
              ]}
            >
              🧳 {t('newOrder.roofRack')}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.quickTag, orderStore.femaleOnly && styles.quickTagActive]}
            onPress={() => orderStore.setField('femaleOnly', !orderStore.femaleOnly)}
            activeOpacity={0.8}
          >
            <Text
              style={[
                styles.quickTagText,
                orderStore.femaleOnly && styles.quickTagTextActive,
              ]}
            >
              👩 {t('newOrder.femaleInCabin')}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.quickTag, extrasCount > 0 && styles.quickTagActive]}
            onPress={() => setOptionsSheet(true)}
            activeOpacity={0.8}
          >
            <Text
              style={[
                styles.quickTagText,
                extrasCount > 0 && styles.quickTagTextActive,
              ]}
            >
              ✍️ {t('newOrder.extras')}
              {extrasCount > 0 ? ` (${extrasCount})` : ''}
            </Text>
          </TouchableOpacity>
        </ScrollView>

        {/* Bonusdan foydalanish. Hidden at a zero balance. */}
        {BONUS_UI_ENABLED && bonusBalance > 0 && (
          <View style={[styles.fullCarRow, useBonus && styles.fullCarRowOn]}>
            <View style={styles.fullCarIcon}>
              <Icon name="gift" size={20} color={colors.primary} />
            </View>
            <View style={styles.fullCarTexts}>
              <Text style={styles.fullCarTitle}>{t('order.useBonus')}</Text>
              <Text style={styles.fullCarHint}>
                {t('order.useBonusHint', { amount: formatPrice(bonusBalance) })}
              </Text>
            </View>
            <Switch
              value={useBonus}
              onValueChange={setUseBonus}
              trackColor={{ false: colors.border, true: colors.primary }}
              accessibilityLabel={t('order.useBonus')}
            />
          </View>
        )}

        {routeUnavailable && (
          <View style={styles.unavailableBar}>
            <Icon name="blocked" size={20} color={colors.error} />
            <View style={styles.unavailableTexts}>
              <Text style={styles.unavailableTitle}>{t('newOrder.routeUnavailable')}</Text>
              <Text style={styles.unavailableSub}>{t('newOrder.routeUnavailableHint')}</Text>
            </View>
          </View>
        )}
      </ScrollView>

      {/* Pinned footer: Buyurtma tafsilotlari directly above the Buyurtma berish CTA */}
      <View style={styles.footer}>
        <View style={styles.detailsCard}>
          <View style={styles.detailsHeader}>
            <Text style={styles.detailsTitle}>{t('newOrder.orderDetailsTitle')}</Text>
            {quoteFailed ? (
              <TouchableOpacity
                onPress={() => setQuoteReloadKey((k) => k + 1)}
                activeOpacity={0.75}
                style={styles.retryPriceBtn}
              >
                <Text style={styles.retryPriceText}>↻ {t('common.retry')}</Text>
              </TouchableOpacity>
            ) : (
              <Text style={styles.priceValue}>
                {routeUnavailable
                  ? '—'
                  : !personsPicked
                  ? '—'
                  : quote
                  ? `${formatPrice(quote.price)} ${t('common.currency')}`
                  : '…'}
              </Text>
            )}
          </View>

          <View style={styles.detailsRouteRow}>
            <View style={styles.detailDotFrom} />
            <Text style={styles.detailsRouteText} numberOfLines={1}>
              {from} → {to}
            </Text>
          </View>

          <View style={styles.detailsChipsRow}>
            <View style={styles.detailChip}>
              <Icon
                name="clock"
                size={13}
                color={timePicked ? colors.primary : colors.textMuted}
              />
              <Text
                style={[styles.detailChipText, !timePicked && styles.detailChipMuted]}
                numberOfLines={1}
              >
                {departureSummaryLabel}
              </Text>
            </View>
            <View style={styles.detailChip}>
              <Icon
                name={selectedFullCar ? 'car' : 'people'}
                size={13}
                color={personsPicked ? colors.primary : colors.textMuted}
              />
              <Text
                style={[styles.detailChipText, !personsPicked && styles.detailChipMuted]}
                numberOfLines={1}
              >
                {personsSummaryLabel}
              </Text>
            </View>
            <View style={styles.detailChip}>
              <Icon
                name={orderStore.paymentMethod === 'card' ? 'card' : 'cash'}
                size={13}
                color={colors.primary}
              />
              <Text style={styles.detailChipText} numberOfLines={1}>
                {paymentLabel}
              </Text>
            </View>
          </View>

          {activeExtraLabels.length > 0 && (
            <Text style={styles.detailsExtrasText} numberOfLines={1}>
              {activeExtraLabels.join(' · ')}
            </Text>
          )}

          {(routeUnavailable || quoteFailed) && (
            <Text style={styles.priceNoteError} numberOfLines={1}>
              {routeUnavailable ? t('newOrder.routeUnavailable') : t('errors.networkError')}
            </Text>
          )}
        </View>

        <OrderCtaButton
          title={submitting === 'find' ? t('common.sending') : t('order.confirm')}
          onPress={() => submit()}
          loading={submitting !== null}
          disabled={routeUnavailable || quoteFailed}
          accessibilityLabel={t('order.confirm')}
          accessibilityHint={t('newOrder.a11ySubmitHint')}
        />
      </View>

      {/* Payment method sheet — only cash is selectable for now */}
      <Modal
        visible={paymentSheet}
        transparent
        animationType="slide"
        onRequestClose={() => setPaymentSheet(false)}
      >
        <TouchableOpacity
          style={styles.sheetBackdrop}
          activeOpacity={1}
          onPress={() => setPaymentSheet(false)}
        >
          <TouchableOpacity activeOpacity={1} style={styles.sheet}>
            <View style={styles.sheetHandle} />
            <Text style={styles.sheetTitle}>{t('newOrder.paymentMethod')}</Text>

            <TouchableOpacity
              style={[
                styles.payOption,
                orderStore.paymentMethod === 'cash' && styles.payOptionSelected,
              ]}
              onPress={() => {
                orderStore.setField('paymentMethod', 'cash');
                setPaymentSheet(false);
              }}
              activeOpacity={0.85}
            >
              <Icon name="cash" size={20} color={colors.text} style={styles.payOptionIcon} />
              <Text style={styles.payOptionText}>{t('order.cash')}</Text>
              {orderStore.paymentMethod === 'cash' && (
                <Icon name="check" size={16} color={colors.primary} />
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.payOption,
                orderStore.paymentMethod === 'card' && styles.payOptionSelected,
              ]}
              onPress={() => {
                orderStore.setField('paymentMethod', 'card');
                setPaymentSheet(false);
              }}
              activeOpacity={0.85}
            >
              <Icon name="card" size={20} color={colors.text} style={styles.payOptionIcon} />
              <Text style={styles.payOptionText}>{t('order.card')}</Text>
              {orderStore.paymentMethod === 'card' && (
                <Icon name="check" size={16} color={colors.primary} />
              )}
            </TouchableOpacity>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      {/* Extra options sheet */}
      <Modal
        visible={optionsSheet}
        transparent
        animationType="slide"
        onRequestClose={() => setOptionsSheet(false)}
      >
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
        <TouchableOpacity
          style={styles.sheetBackdrop}
          activeOpacity={1}
          onPress={() => setOptionsSheet(false)}
        >
          <TouchableOpacity activeOpacity={1} style={styles.sheet}>
            <View style={styles.sheetHandle} />
            <Text style={styles.sheetTitle}>{t('newOrder.extras')}</Text>

            <ScrollView keyboardShouldPersistTaps="handled">
              {/* Haydovchi uchun izoh */}
              <Text style={styles.optLabel}>{t('newOrder.noteForDriver')}</Text>
              <TextInput
                style={styles.optInput}
                placeholder={t('newOrder.notePlaceholder')}
                placeholderTextColor={colors.textSecondary}
                value={orderStore.note}
                onChangeText={(v) => orderStore.setField('note', v)}
                multiline
              />

              {/* Boshqa odam */}
              <Text style={styles.optLabel}>{t('newOrder.forSomeoneElse')}</Text>
              <View style={styles.optRowInputs}>
                <TextInput
                  style={[styles.optInput, { flex: 1, marginRight: spacing.sm }]}
                  placeholder={t('common.name')}
                  placeholderTextColor={colors.textSecondary}
                  value={otherName}
                  onChangeText={setOtherName}
                />
                <TextInput
                  style={[styles.optInput, { flex: 1 }]}
                  placeholder={t('common.phone')}
                  placeholderTextColor={colors.textSecondary}
                  value={otherPhone}
                  onChangeText={setOtherPhone}
                  keyboardType="phone-pad"
                />
              </View>

              {/* Salonida ayol kishi bor */}
              <View style={styles.optToggleRow}>
                <Text style={styles.optToggleText}>{t('newOrder.femaleInCabin')}</Text>
                <Switch
                  value={orderStore.femaleOnly}
                  onValueChange={(v) => orderStore.setField('femaleOnly', v)}
                  trackColor={{ false: colors.border, true: colors.primary }}
                />
              </View>

              {/* Tomida yukxona bor */}
              <View style={styles.optToggleRow}>
                <Text style={styles.optToggleText}>{t('newOrder.roofRack')}</Text>
                <Switch
                  value={orderStore.hasRoofRack}
                  onValueChange={(v) => orderStore.setField('hasRoofRack', v)}
                  trackColor={{ false: colors.border, true: colors.primary }}
                />
              </View>

              <TouchableOpacity
                style={styles.optDoneBtn}
                onPress={() => setOptionsSheet(false)}
                activeOpacity={0.9}
              >
                <Text style={styles.optDoneText}>{t('common.save')}</Text>
              </TouchableOpacity>
            </ScrollView>
          </TouchableOpacity>
        </TouchableOpacity>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  backBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  title: { ...typography.h3, color: colors.text },
  scroll: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.lg },

  // Route card
  routeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    padding: spacing.md,
    marginBottom: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: '#0E1730',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.05,
    shadowRadius: 12,
    elevation: 2,
  },
  routeCol: { flex: 1 },
  routeRow: { flexDirection: 'row', alignItems: 'center' },
  routeTexts: { flex: 1 },
  dotFrom: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.success,
    marginRight: spacing.md,
  },
  dotTo: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.primary,
    marginRight: spacing.md,
  },
  routeConnector: {
    width: 0,
    height: 18,
    borderLeftWidth: 2,
    borderStyle: 'dotted',
    borderColor: colors.border,
    marginLeft: 4,
    marginVertical: 4,
  },
  routeLabel: { ...typography.small, color: colors.textMuted },
  routeValue: { ...typography.bodyBold, color: colors.text },
  routeAddress: { ...typography.small, color: colors.textSecondary, marginTop: 1 },
  swapBtn: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: spacing.sm,
  },
  liveStatsStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.primary50,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
    marginBottom: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  liveStatsDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.success,
  },
  liveStatsText: {
    ...typography.small,
    color: colors.text,
    fontWeight: '700',
    flex: 1,
  },

  // Section headings — quiet labels, not headlines competing with the CTA
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: spacing.xs,
  },
  sectionHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.xs,
  },
  sectionHeadInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  sectionLabel: {
    ...typography.small,
    color: colors.textMuted,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  sectionLabelMissing: {
    color: colors.error,
  },
  missingOutline: {
    borderColor: colors.error,
  },
  fullCarPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.primary,
    backgroundColor: colors.primary50,
  },
  fullCarPillActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  fullCarPillText: {
    ...typography.small,
    color: colors.primary,
    fontWeight: '700',
  },
  fullCarPillTextActive: {
    color: colors.textOnPrimary,
  },

  // Ketish vaqti
  timeRow: { gap: spacing.sm, paddingRight: spacing.lg, paddingBottom: spacing.md },
  timeChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  timeChipSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  timeChipText: { ...typography.caption, color: colors.text, fontWeight: '600' },
  timeChipTextSelected: { color: colors.textOnPrimary, fontWeight: '700' },

  // Yo'lovchi soni segmented control
  segment: {
    flexDirection: 'row',
    backgroundColor: colors.card,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.border,
    padding: SEG_PAD,
    marginBottom: spacing.md,
  },
  segIndicator: {
    position: 'absolute',
    top: SEG_PAD,
    bottom: SEG_PAD,
    left: SEG_PAD,
    borderRadius: radius.pill,
    overflow: 'hidden',
  },
  segCell: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 9 },
  segText: { ...typography.bodyBold, color: colors.textSecondary },
  segTextSelected: { color: colors.textOnPrimary, fontWeight: '700' },

  // Qayerdan chiqasiz (Mahalla vs Pitak)
  pickupRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  pickupOption: {
    flex: 1,
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderColor: colors.border,
    paddingHorizontal: spacing.sm,
    paddingVertical: 10,
  },
  pickupOptionActive: {
    backgroundColor: colors.primary50,
    borderColor: colors.primary,
  },
  pickupOptionTitle: {
    ...typography.caption,
    color: colors.text,
    fontWeight: '700',
  },
  pickupOptionTitleActive: {
    color: colors.primary,
  },
  pickupOptionSub: {
    ...typography.small,
    color: colors.textSecondary,
    marginTop: 2,
    fontSize: 11,
  },

  // To'lov usuli (Naqd pul / Karta)
  paymentRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  paymentPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: 11,
  },
  paymentPillActive: {
    backgroundColor: colors.primary50,
    borderColor: colors.primary,
  },
  paymentPillText: {
    ...typography.caption,
    color: colors.text,
    fontWeight: '700',
  },
  paymentPillTextActive: {
    color: colors.primary,
  },

  // Quick preference tags
  quickTagsRow: {
    gap: spacing.xs,
    paddingBottom: spacing.sm,
  },
  quickTag: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  quickTagActive: {
    backgroundColor: colors.primary50,
    borderColor: colors.primary,
  },
  quickTagText: {
    ...typography.small,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  quickTagTextActive: {
    color: colors.primary,
    fontWeight: '700',
  },

  // Bo'sh mashina / Bonus row
  fullCarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  fullCarRowOn: { borderColor: colors.primary, backgroundColor: colors.primary50 },
  fullCarIcon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.primary50,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.md,
  },
  fullCarTexts: { flex: 1, marginRight: spacing.sm },
  fullCarTitle: { ...typography.bodyBold, color: colors.text },
  fullCarHint: { ...typography.small, color: colors.textSecondary, marginTop: 1 },

  // Route unavailable
  unavailableBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.errorLight,
    borderRadius: radius.md,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.error,
  },
  unavailableTexts: { flex: 1 },
  unavailableTitle: { ...typography.bodyBold, color: colors.error },
  unavailableSub: { ...typography.small, color: colors.textSecondary, marginTop: 2 },

  // Pinned footer
  footer: {
    backgroundColor: colors.card,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm + 2,
    paddingBottom: spacing.md,
    shadowColor: '#0E1730',
    shadowOffset: { width: 0, height: -6 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 12,
  },
  detailsCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    marginBottom: spacing.sm + 2,
    gap: 6,
  },
  detailsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  detailsTitle: {
    ...typography.small,
    color: colors.textMuted,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  detailsRouteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  detailDotFrom: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.success,
  },
  detailsRouteText: {
    ...typography.bodyBold,
    color: colors.text,
    fontSize: 14,
    flex: 1,
  },
  detailsChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  detailChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.card,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  detailChipText: {
    ...typography.small,
    color: colors.text,
    fontWeight: '700',
    fontSize: 12,
  },
  detailChipMuted: {
    color: colors.textMuted,
    fontWeight: '600',
  },
  detailsExtrasText: {
    ...typography.small,
    color: colors.textSecondary,
    fontSize: 12,
  },
  retryPriceBtn: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: colors.primary50,
  },
  retryPriceText: { color: colors.primary, fontWeight: '700', fontSize: 12 },
  priceNoteError: { ...typography.small, color: colors.error, fontWeight: '600' },
  priceValue: { ...typography.h3, color: colors.primary, fontWeight: '800' },

  // Sheets
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: spacing.lg,
    maxHeight: '80%',
  },
  sheetHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
    alignSelf: 'center',
    marginBottom: spacing.md,
  },
  sheetTitle: { ...typography.h3, color: colors.primary, marginBottom: spacing.md },
  sheetNote: { ...typography.small, color: colors.textSecondary, marginTop: spacing.sm },
  payOption: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: colors.surface,
    marginBottom: spacing.sm,
  },
  payOptionSelected: { borderColor: colors.success, backgroundColor: colors.card },
  payOptionDisabled: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    opacity: 0.5,
  },
  payOptionIcon: { marginRight: spacing.md },
  payOptionText: { ...typography.bodyBold, color: colors.text, flex: 1 },
  payOptionTextDisabled: { ...typography.bodyBold, color: colors.textSecondary, flex: 1 },
  optLabel: {
    ...typography.caption,
    color: colors.textSecondary,
    marginBottom: spacing.xs,
    marginTop: spacing.sm,
  },
  optInput: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: spacing.md,
    ...typography.body,
    color: colors.text,
    marginBottom: spacing.sm,
  },
  optRowInputs: { flexDirection: 'row' },
  optToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  optToggleText: { ...typography.body, color: colors.text },
  optDoneBtn: {
    backgroundColor: colors.primary,
    borderRadius: radius.md,
    paddingVertical: spacing.md,
    alignItems: 'center',
    marginTop: spacing.lg,
  },
  optDoneText: { ...typography.h3, color: colors.textOnPrimary },
});
