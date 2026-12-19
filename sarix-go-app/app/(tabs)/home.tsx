import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { useTranslation } from 'react-i18next';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { LinearGradient } from 'expo-linear-gradient';
import * as Location from 'expo-location';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';

import { Icon, type IconName } from '../../src/components/Icon';
import { WinterHolidayBanner } from '../../src/components/WinterHolidayBanner';
import { isWinterSeason, WinterSnowOverlay } from '../../src/components/WinterSnowOverlay';
import { YearInReviewModal } from '../../src/components/YearInReviewModal';
import { listMyOrders, type Order } from '../../src/api/orders';
import {
  PASSENGER_YEAR_REVIEW_SEEN_KEY,
  recordPassengerAppVisit,
} from '../../src/api/yearReview';
import { getUnreadCount } from '../../src/services/notificationHistory';
import { useAuthStore } from '../../src/store/auth';
import { useOrderStore } from '../../src/store/order';
import { useThemeStore } from '../../src/store/theme';
import { typography, spacing, radius } from '../../src/theme';
import type { ThemeColors } from '../../src/theme/colors-themed';

/**
 * Soft card washes.
 *
 * Not in the shared `gradients` export: those are saturated fills for buttons and headers
 * (white text on top), while these are pale backgrounds that carry body text, so they need
 * the opposite contrast. The dark-mode pairs keep the warm/cool hue but sit at navy
 * lightness — the light creams would otherwise glare on a dark background.
 */
const CARD_WASH = {
  taxi: {
    light: isWinterSeason() ? (['#E6FAF5', '#CCFBF1'] as const) : (['#ECFDF5', '#CCFBF1'] as const),
    dark: isWinterSeason() ? (['#0B2B29', '#12403C'] as const) : (['#0B2B29', '#12403C'] as const),
  },
  parcel: {
    light: isWinterSeason() ? (['#FFFBEB', '#FEF3C7'] as const) : (['#FFFBEB', '#FEF3C7'] as const),
    dark: isWinterSeason() ? (['#2B210B', '#3D2E0F'] as const) : (['#2B210B', '#3D2E0F'] as const),
  },
};

/** A quality tag on a service card: an icon plus one word. */
interface Tag {
  icon: IconName;
  labelKey: string;
}

const TAXI_TAGS: Tag[] = [
  { icon: 'flash', labelKey: 'home.tagFast' },
  { icon: 'shield', labelKey: 'home.tagComfortable' },
  { icon: 'star', labelKey: 'home.tagReliable' },
];

const PARCEL_TAGS: Tag[] = [
  { icon: 'shield', labelKey: 'home.tagSafe' },
  { icon: 'flash', labelKey: 'home.tagReliable' },
  { icon: 'clock', labelKey: 'home.tagQuick' },
];

export default function HomeScreen() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const resetOrder = useOrderStore((s) => s.reset);
  const setOrderField = useOrderStore((s) => s.setField);
  const orderEventSeq = useOrderStore((s) => s.orderEventSeq);
  const colors = useThemeStore((s) => s.colors);
  const isDark = useThemeStore((s) => s.isDark);
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [unread, setUnread] = useState(0);
  const [activeOrder, setActiveOrder] = useState<Order | null>(null);
  const [recentRoutes, setRecentRoutes] = useState<Order[]>([]);
  const [yearReviewVisible, setYearReviewVisible] = useState(false);
  const locationPromptedRef = useRef(false);
  const yearReviewCheckedRef = useRef(false);
  const activeOrderRef = useRef<Order | null>(null);
  const mountedRef = useRef(true);
  const lastEventSeqRef = useRef(orderEventSeq);

  useEffect(() => {
    activeOrderRef.current = activeOrder;
  }, [activeOrder]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!user?.id) return;
    recordPassengerAppVisit().catch(() => {});

    if (yearReviewCheckedRef.current) return;
    yearReviewCheckedRef.current = true;

    let timer: ReturnType<typeof setTimeout> | null = null;
    AsyncStorage.getItem(PASSENGER_YEAR_REVIEW_SEEN_KEY)
      .then((seen) => {
        if (!mountedRef.current || seen === '1') return;
        timer = setTimeout(() => {
          if (!mountedRef.current || activeOrderRef.current) return;
          AsyncStorage.setItem(PASSENGER_YEAR_REVIEW_SEEN_KEY, '1').catch(() => {});
          setYearReviewVisible(true);
        }, 700);
      })
      .catch(() => {});

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [user?.id]);

  const refreshOrders = useCallback(() => {
    listMyOrders('all')
      .then((list) => {
        if (!mountedRef.current) return;
        const orders = Array.isArray(list) ? list : [];
        const ongoing =
          orders.find((o) => ['new', 'accepted', 'in_progress'].includes(o.status)) || null;
        setActiveOrder(ongoing);

        const seen = new Set<string>();
        const uniqueRecent: Order[] = [];
        for (const o of orders) {
          if (o.service_type === 'parcel') continue;
          if (!o.from_city || !o.to_city) continue;
          const key = `${o.from_city.trim().toLowerCase()}->${o.to_city.trim().toLowerCase()}`;
          if (seen.has(key)) continue;
          seen.add(key);
          uniqueRecent.push(o);
          if (uniqueRecent.length >= 3) break;
        }
        setRecentRoutes(uniqueRecent);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (orderEventSeq === lastEventSeqRef.current) return;
    lastEventSeqRef.current = orderEventSeq;
    refreshOrders();
  }, [orderEventSeq, refreshOrders]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      getUnreadCount()
        .then((n) => {
          if (active) setUnread(n);
        })
        .catch(() => {});

      refreshOrders();

      // Pre-warm location permission and OS FusedLocationProvider cache on HomeScreen
      // so when a first-time user taps "Taksi chaqirish", the GPS chip is already warm.
      // Only prompt once per session if denied so we never nag the user on every focus.
      (async () => {
        try {
          const perm = await Location.getForegroundPermissionsAsync();
          let status = perm.status;
          if (status !== 'granted' && perm.canAskAgain !== false && !locationPromptedRef.current) {
            locationPromptedRef.current = true;
            status = (await Location.requestForegroundPermissionsAsync()).status;
          }
          if (status === 'granted') {
            Location.getCurrentPositionAsync({
              accuracy: Location.Accuracy.Balanced,
            }).catch(() => {});
          }
        } catch {}
      })();

      return () => {
        active = false;
      };
    }, [refreshOrders])
  );

  const openActiveOrder = (order: Order) => {
    if (order.status === 'new') {
      router.push({ pathname: '/searching', params: { orderId: order.id.toString() } });
    } else {
      router.push(`/order/${order.id}`);
    }
  };

  const repeatRecentRoute = (order: Order) => {
    resetOrder();
    setOrderField('serviceType', order.service_type === 'full_car' ? 'full_car' : 'taxi');
    setOrderField('fromCity', order.from_city);
    setOrderField('toCity', order.to_city);
    if (order.from_address) setOrderField('fromAddress', order.from_address);
    if (order.to_address) setOrderField('toAddress', order.to_address);
    if (order.from_lat != null && order.from_lon != null) {
      setOrderField('fromLat', order.from_lat);
      setOrderField('fromLon', order.from_lon);
    }
    if (order.to_lat != null && order.to_lon != null) {
      setOrderField('toLat', order.to_lat);
      setOrderField('toLon', order.to_lon);
    }
    router.push('/new-order');
  };

  const startOrder = async (type: 'taxi' | 'parcel') => {
    resetOrder();
    setOrderField('serviceType', type);
    try {
      const perm = await Location.getForegroundPermissionsAsync();
      if (perm.status !== 'granted') {
        await Location.requestForegroundPermissionsAsync();
      }
      const lastKnown = await Location.getLastKnownPositionAsync({
        maxAge: 15 * 60 * 1000,
        requiredAccuracy: 2000,
      }).catch(() => null);
      if (
        lastKnown?.coords &&
        Number.isFinite(lastKnown.coords.latitude) &&
        Number.isFinite(lastKnown.coords.longitude)
      ) {
        setOrderField('fromLat', lastKnown.coords.latitude);
        setOrderField('fromLon', lastKnown.coords.longitude);
      }
    } catch {}
    router.push('/order-entry');
  };

  /** One service card: wash, icon tile, copy, arrow and quality tags. */
  const renderServiceCard = (opts: {
    service: 'taxi' | 'parcel';
    titleKey: string;
    subtitleKey: string;
    hintKey: string;
    icon: IconName;
    tags: Tag[];
  }) => {
    const isTaxi = opts.service === 'taxi';
    const wash = CARD_WASH[opts.service][isDark ? 'dark' : 'light'];
    const accentColor = isTaxi ? colors.primary : colors.warning;

    return (
      <TouchableOpacity
        onPress={() => startOrder(opts.service)}
        activeOpacity={0.9}
        accessibilityRole="button"
        accessibilityLabel={t(opts.titleKey)}
        accessibilityHint={t(opts.hintKey)}
        style={styles.cardShadow}
      >
        <LinearGradient
          colors={wash}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.card}
        >
          <View style={styles.watermark} pointerEvents="none" aria-hidden>
            <Icon name={opts.icon} size={110} color={accentColor} />
          </View>

          <View style={styles.cardTop}>
            <View
              style={[
                styles.cardIcon,
                { backgroundColor: isTaxi ? colors.primary : '#D97706' },
              ]}
            >
              <Icon
                name={opts.icon}
                size={24}
                color={colors.textOnPrimary}
              />
            </View>

            <View style={styles.cardCopy}>
              <Text style={styles.cardTitle}>{t(opts.titleKey)}</Text>
              <Text style={styles.cardSubtitle}>{t(opts.subtitleKey)}</Text>
            </View>

            <View style={styles.cardArrow}>
              <Icon name="arrowRight" size={18} color={accentColor} />
            </View>
          </View>

          <View style={styles.tagRow}>
            {opts.tags.map((tag) => (
              <View key={tag.labelKey} style={styles.tag}>
                <Icon name={tag.icon} size={12} color={accentColor} />
                <Text style={styles.tagText}>{t(tag.labelKey)}</Text>
              </View>
            ))}
          </View>
        </LinearGradient>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <WinterSnowOverlay height={175} count={10} variant={isDark ? 'dark' : 'light'} />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {/* Greeting + inbox */}
        <View style={styles.header}>
          <Text style={styles.greeting} numberOfLines={2}>
            {t('home.hello')}{' '}
            <Text style={styles.greetingName}>
              {t('home.greetingName', {
                name: user?.first_name || t('auth.namePlaceholder'),
              })}
            </Text>
          </Text>

          <TouchableOpacity
            style={styles.bell}
            onPress={() => router.push('/notifications')}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={t('profile.notifications')}
          >
            <Icon name="notification" size={20} color={colors.primary} />
            {unread > 0 && <View style={styles.bellDot} />}
          </TouchableOpacity>
        </View>

        {/* Active Order Quick-Return Banner */}
        {activeOrder && (
          <TouchableOpacity
            style={styles.activeOrderBanner}
            onPress={() => openActiveOrder(activeOrder)}
            activeOpacity={0.88}
            accessibilityRole="button"
          >
            <View style={styles.activeOrderLeft}>
              <View style={styles.activeOrderPulse} />
              <View style={{ flex: 1 }}>
                <Text style={styles.activeOrderBadge}>
                  {t('home.activeOrderBanner')} · #{activeOrder.id}
                </Text>
                <Text style={styles.activeOrderRoute} numberOfLines={1}>
                  {activeOrder.from_city} → {activeOrder.to_city}
                </Text>
                <Text style={styles.activeOrderStatus} numberOfLines={1}>
                  {t(`status.${activeOrder.status}`)}
                  {activeOrder.driver?.car_model
                    ? ` · ${activeOrder.driver.car_model}`
                    : ''}
                </Text>
              </View>
            </View>
            <View style={styles.activeOrderCta}>
              <Text style={styles.activeOrderCtaText}>{t('home.activeOrderOpen')}</Text>
              <Icon name="arrowRight" size={14} color="#FFFFFF" />
            </View>
          </TouchableOpacity>
        )}

        {/* Seasonal Winter & New Year greeting card (auto-hidden Mar–Nov or when dismissed) */}
        <WinterHolidayBanner />

        {/* Festive Year-End Wrapped Entry Card */}
        <TouchableOpacity
          onPress={() => {
            AsyncStorage.setItem(PASSENGER_YEAR_REVIEW_SEEN_KEY, '1').catch(() => {});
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
              <MaterialCommunityIcons name="snowflake" size={22} color="#FDE68A" />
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
              <Icon name="arrowRight" size={16} color="#071A3F" />
            </View>
          </LinearGradient>
        </TouchableOpacity>

        {/* The actual question, asked once */}
        <Text style={styles.sectionTitle}>{t('home.whereToGo')}</Text>
        <Text style={styles.sectionSubtitle}>{t('home.chooseService')}</Text>

        {renderServiceCard({
          service: 'taxi',
          titleKey: 'home.orderTaxi',
          subtitleKey: 'home.taxiSub',
          hintKey: 'home.a11yTaxiHint',
          icon: 'taxi',
          tags: TAXI_TAGS,
        })}

        {renderServiceCard({
          service: 'parcel',
          titleKey: 'home.orderParcel',
          subtitleKey: 'home.parcelSub',
          hintKey: 'home.a11yParcelHint',
          icon: 'parcel',
          tags: PARCEL_TAGS,
        })}

        {/* Quick Repeat Recent Routes + Saved Addresses Shortcut */}
        <View style={styles.quickSection}>
          <View style={styles.quickHeaderRow}>
            <Text style={styles.quickSectionTitle}>
              {recentRoutes.length > 0
                ? t('home.recentRoutesTitle')
                : t('profile.savedAddresses')}
            </Text>
            <TouchableOpacity
              style={styles.savedShortcutBtn}
              onPress={() => router.push('/saved-addresses')}
              activeOpacity={0.75}
            >
              <Icon name="bookmark" size={14} color={colors.primary} />
              <Text style={styles.savedShortcutText}>{t('home.savedAddressesShort')}</Text>
            </TouchableOpacity>
          </View>

          {recentRoutes.length > 0 && (
            <View style={styles.recentList}>
              {recentRoutes.map((routeOrder) => (
                <TouchableOpacity
                  key={routeOrder.id}
                  style={styles.recentCard}
                  onPress={() => repeatRecentRoute(routeOrder)}
                  activeOpacity={0.82}
                >
                  <View style={styles.recentIconWrap}>
                    <Icon name="route" size={18} color={colors.primary} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.recentRouteText} numberOfLines={1}>
                      {routeOrder.from_city} → {routeOrder.to_city}
                    </Text>
                    <Text style={styles.recentSubText} numberOfLines={1}>
                      {t('home.repeatRouteHint')}
                    </Text>
                  </View>
                  <Icon name="chevronRight" size={18} color={colors.textMuted} />
                </TouchableOpacity>
              ))}
            </View>
          )}
        </View>
      </ScrollView>

      <YearInReviewModal
        visible={yearReviewVisible}
        onClose={() => setYearReviewVisible(false)}
      />
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  scroll: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.lg,
  },

  // Greeting
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  greeting: { ...typography.h2, color: colors.text, flex: 1, marginRight: spacing.md },
  /** The personal half of the greeting — same line, brand colour. */
  greetingName: { color: colors.primary },
  bell: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bellDot: {
    position: 'absolute',
    top: 8,
    right: 9,
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: colors.error,
    // Ring in the screen background so the dot stays legible on top of the bell glyph.
    borderWidth: 2,
    borderColor: colors.surface,
  },

  // Section
  sectionTitle: { ...typography.h2, color: colors.text },
  sectionSubtitle: {
    ...typography.caption,
    color: colors.textMuted,
    marginTop: 2,
    marginBottom: spacing.md,
  },

  // Service cards
  cardShadow: {
    borderRadius: 20,
    marginBottom: spacing.sm + 4,
    shadowColor: '#064E3B',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.09,
    shadowRadius: 14,
    elevation: 4,
  },
  card: {
    borderRadius: radius.lg,
    padding: spacing.md,
    // Clips the oversized watermark glyph to the card's rounded corners.
    overflow: 'hidden',
  },
  watermark: {
    position: 'absolute',
    right: -24,
    bottom: -28,
    opacity: 0.14,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center' },
  cardIcon: {
    width: 46,
    height: 46,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.md,
  },
  cardCopy: { flex: 1, marginRight: spacing.sm },
  cardTitle: { ...typography.bodyBold, color: colors.text, fontWeight: '800' },
  cardSubtitle: { ...typography.small, color: colors.textSecondary, marginTop: 1 },
  cardArrow: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: spacing.sm + 2,
  },
  tag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.card,
  },
  tagText: { ...typography.small, color: colors.text, fontWeight: '700' },

  // Active order quick-return banner
  activeOrderBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#059669',
    borderRadius: radius.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    marginBottom: spacing.md,
    gap: spacing.sm,
    shadowColor: '#059669',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.22,
    shadowRadius: 12,
    elevation: 4,
  },
  activeOrderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    gap: 10,
  },
  activeOrderPulse: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#A7F3D0',
  },
  activeOrderBadge: {
    fontSize: 11,
    fontWeight: '700',
    color: 'rgba(255,255,255,0.88)',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  activeOrderRoute: {
    fontSize: 15,
    fontWeight: '800',
    color: '#FFFFFF',
    marginTop: 1,
  },
  activeOrderStatus: {
    fontSize: 12,
    fontWeight: '600',
    color: 'rgba(255,255,255,0.9)',
    marginTop: 1,
  },
  activeOrderCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(255,255,255,0.2)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
  },
  activeOrderCtaText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#FFFFFF',
  },

  // Quick repeat routes & saved addresses
  quickSection: {
    marginTop: spacing.sm,
  },
  quickHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.xs + 2,
  },
  quickSectionTitle: {
    ...typography.caption,
    fontWeight: '800',
    color: colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  savedShortcutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: colors.accentSoft,
  },
  savedShortcutText: {
    ...typography.small,
    color: colors.primary,
    fontWeight: '700',
  },
  recentList: {
    gap: 8,
  },
  recentCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: 16,
    paddingHorizontal: spacing.md,
    paddingVertical: 11,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 10,
  },
  recentIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recentRouteText: {
    ...typography.bodyBold,
    color: colors.text,
    fontSize: 14,
  },
  recentSubText: {
    ...typography.small,
    color: colors.textMuted,
    marginTop: 1,
  },
  yearReviewWrap: {
    borderRadius: radius.lg,
    marginBottom: spacing.md,
    overflow: 'hidden',
  },
  yearReviewCard: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 13,
    paddingHorizontal: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: 'rgba(253, 230, 138, 0.35)',
    gap: 12,
  },
  yearReviewIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  yearReviewTitle: {
    ...typography.bodyBold,
    color: '#FFFFFF',
    fontWeight: '800',
  },
  yearReviewSub: {
    ...typography.small,
    color: '#DBEAFE',
    marginTop: 1,
  },
  yearReviewArrow: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#FDE68A',
    alignItems: 'center',
    justifyContent: 'center',
  },
});

