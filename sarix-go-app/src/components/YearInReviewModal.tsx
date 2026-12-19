import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Dimensions,
  Easing,
  Modal,
  Pressable,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import * as Haptics from 'expo-haptics';
import { useTranslation } from 'react-i18next';

import {
  getLocalPassengerVisits,
  getPassengerYearInReview,
  type PassengerYearInReview,
} from '../api/yearReview';
import { radius, spacing } from '../theme';

const formatAmount = (n: number): string =>
  Math.round(Number.isFinite(n) ? n : 0)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

const SLIDE_PALETTES: readonly (readonly [string, string, string])[] = [
  ['#051026', '#0D2554', '#183F85'], // Slide 1: Midnight New Year Sky
  ['#03221C', '#074539', '#0F6B56'], // Slide 2: Festive Pine Emerald
  ['#10153C', '#1D296B', '#2F3F99'], // Slide 3: Arctic Aurora Indigo
  ['#241206', '#4A240B', '#733812'], // Slide 4: Warm Holiday Hearth Gold
  ['#080E24', '#152047', '#24346B'], // Slide 5: Champagne Midnight Finale
];

const TOTAL_SLIDES = 5;

interface FlakeSpec {
  id: number;
  x: number;
  size: number;
  duration: number;
  delay: number;
  sway: number;
  opacity: number;
  isIcon: boolean;
}

const FLAKES: FlakeSpec[] = Array.from({ length: 26 }, (_, i) => {
  const s1 = (i * 41 + 13) % 100;
  const s2 = (i * 67 + 29) % 100;
  const s3 = (i * 23 + 7) % 100;
  return {
    id: i,
    x: (s1 / 100) * (SCREEN_W - 24) + 12,
    size: i % 3 === 0 ? 14 + (i % 4) * 2 : 5 + (i % 4) * 2,
    duration: 5800 + (s2 % 50) * 110,
    delay: (s3 % 45) * 130,
    sway: (i % 2 === 0 ? 1 : -1) * (10 + (s2 % 18)),
    opacity: 0.35 + (s1 % 50) / 100,
    isIcon: i % 3 === 0,
  };
});

interface StarSpec {
  id: number;
  x: number;
  y: number;
  size: number;
  delay: number;
}

const STARS: StarSpec[] = Array.from({ length: 14 }, (_, i) => ({
  id: i,
  x: ((i * 53 + 17) % 92) + 4,
  y: ((i * 31 + 11) % 34) + 5,
  size: i % 3 === 0 ? 14 : 9,
  delay: i * 240,
}));

const FestiveSnowBackdrop: React.FC<{ reduceMotion: boolean }> = React.memo(function FestiveSnowBackdrop({ reduceMotion }) {
  const flakeAnims = useMemo(() => FLAKES.map(() => new Animated.Value(0)), []);
  const starAnims = useMemo(() => STARS.map(() => new Animated.Value(0.35)), []);

  useEffect(() => {
    if (reduceMotion) return;
    const loops: Animated.CompositeAnimation[] = [];

    FLAKES.forEach((f, idx) => {
      const anim = flakeAnims[idx];
      anim.setValue(0);
      const loop = Animated.loop(
        Animated.sequence([
          Animated.delay(f.delay),
          Animated.timing(anim, {
            toValue: 1,
            duration: f.duration,
            easing: Easing.linear,
            useNativeDriver: true,
          }),
          Animated.timing(anim, { toValue: 0, duration: 0, useNativeDriver: true }),
        ])
      );
      loops.push(loop);
      loop.start();
    });

    STARS.forEach((s, idx) => {
      const anim = starAnims[idx];
      const loop = Animated.loop(
        Animated.sequence([
          Animated.delay(s.delay),
          Animated.timing(anim, {
            toValue: 1,
            duration: 1300,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(anim, {
            toValue: 0.25,
            duration: 1300,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ])
      );
      loops.push(loop);
      loop.start();
    });

    return () => {
      loops.forEach((l) => l.stop());
    };
  }, [flakeAnims, starAnims, reduceMotion]);

  if (reduceMotion) return null;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" accessibilityElementsHidden>
      {STARS.map((s, idx) => (
        <Animated.View
          key={`star-${s.id}`}
          style={{
            position: 'absolute',
            left: `${s.x}%`,
            top: `${s.y}%`,
            opacity: starAnims[idx],
          }}
        >
          <MaterialCommunityIcons name="star-four-points" size={s.size} color="#FDE68A" />
        </Animated.View>
      ))}
      {FLAKES.map((f, idx) => {
        const progress = flakeAnims[idx];
        const translateY = progress.interpolate({
          inputRange: [0, 1],
          outputRange: [-30, SCREEN_H + 30],
        });
        const translateX = progress.interpolate({
          inputRange: [0, 0.25, 0.5, 0.75, 1],
          outputRange: [0, f.sway, 0, -f.sway, 0],
        });
        const opacity = progress.interpolate({
          inputRange: [0, 0.08, 0.85, 1],
          outputRange: [0, f.opacity, f.opacity, 0],
        });
        return (
          <Animated.View
            key={`flake-${f.id}`}
            style={{
              position: 'absolute',
              left: f.x,
              top: 0,
              opacity,
              transform: [{ translateY }, { translateX }],
            }}
          >
            {f.isIcon ? (
              <MaterialCommunityIcons name="snowflake" size={f.size} color="#E0F2FE" />
            ) : (
              <View
                style={{
                  width: f.size,
                  height: f.size,
                  borderRadius: f.size / 2,
                  backgroundColor: 'rgba(224, 242, 254, 0.92)',
                }}
              />
            )}
          </Animated.View>
        );
      })}
    </View>
  );
});

const CountUpNumber: React.FC<{
  value: number;
  reduceMotion: boolean;
  style?: any;
  suffix?: string;
}> = ({ value, reduceMotion, style, suffix = '' }) => {
  const [display, setDisplay] = useState(reduceMotion ? value : 0);

  useEffect(() => {
    if (reduceMotion || value <= 0) {
      setDisplay(value);
      return;
    }
    const startTs = Date.now();
    const duration = 680;
    let rafId = 0;

    const tick = () => {
      const elapsed = Date.now() - startTs;
      const p = Math.min(1, elapsed / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setDisplay(Math.round(value * eased));
      if (p < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        setDisplay(value);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [value, reduceMotion]);

  return (
    <Text style={style}>
      {formatAmount(display)}
      {suffix}
    </Text>
  );
};

interface YearInReviewModalProps {
  visible: boolean;
  onClose: () => void;
}

export const YearInReviewModal: React.FC<YearInReviewModalProps> = ({ visible, onClose }) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();

  const [slide, setSlide] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [data, setData] = useState<PassengerYearInReview | null>(null);
  const [localVisits, setLocalVisits] = useState(0);
  const [reduceMotion, setReduceMotion] = useState(false);

  const [cardAnim] = useState(() => new Animated.Value(1));

  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setReduceMotion(Boolean(enabled));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const res = await getPassengerYearInReview();
      const visits = await getLocalPassengerVisits(res.year);
      setData(res);
      setLocalVisits(visits);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (visible) {
      setSlide(0);
      fetchData();
    }
  }, [visible, fetchData]);

  useEffect(() => {
    if (!visible || reduceMotion) {
      cardAnim.setValue(1);
      return;
    }
    cardAnim.setValue(0);
    Animated.timing(cardAnim, {
      toValue: 1,
      duration: 360,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [slide, visible, data, reduceMotion, cardAnim]);

  const goNext = useCallback(() => {
    Haptics.selectionAsync().catch(() => {});
    if (slide < TOTAL_SLIDES - 1) {
      setSlide((s) => s + 1);
    } else {
      onClose();
    }
  }, [slide, onClose]);

  const goPrev = useCallback(() => {
    if (slide <= 0) return;
    Haptics.selectionAsync().catch(() => {});
    setSlide((s) => s - 1);
  }, [slide]);

  const appUsageCount = data ? Math.max(data.app_usage_count, localVisits) : 0;

  const handleShare = useCallback(async () => {
    if (!data) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    const nextYear = data.year + 1;
    const routeLine = data.favorite_route
      ? `\n📍 ${t('yearReview.favoriteRoute')}: ${data.favorite_route.from_city} → ${data.favorite_route.to_city} (${data.favorite_route.count})`
      : '';
    const distLine =
      data.total_distance_km > 0
        ? `\n🛣 ${t('yearReview.distanceTraveled')}: ${formatAmount(data.total_distance_km)} km`
        : '';
    const message =
      `❄️ ${t('yearReview.shareHeader', { year: data.year })}\n` +
      `🚕 ${t('yearReview.totalOrders')}: ${data.total_orders}\n` +
      `📱 ${t('yearReview.appUsages')}: ${appUsageCount}\n` +
      `🗓 ${t('yearReview.daysTogether')}: ${data.days_with_app}${routeLine}${distLine}\n\n` +
      `🎄 ${t('yearReview.happyNewYearShort', { nextYear })}`;
    try {
      await Share.share({ message });
    } catch {}
  }, [data, appUsageCount, t]);

  const monthName = (m?: number | null) => {
    if (!m || m < 1 || m > 12) return '';
    return t(`yearReview.months.${m}`);
  };

  const palette = SLIDE_PALETTES[slide] || SLIDE_PALETTES[0];
  const cardTranslateY = cardAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [24, 0],
  });

  const renderSlideBody = () => {
    if (loading && !data) {
      return (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color="#FDE68A" />
          <Text style={styles.centerHint}>{t('yearReview.loading')}</Text>
        </View>
      );
    }

    if (error || !data) {
      return (
        <View style={styles.centerState}>
          <MaterialCommunityIcons name="snowflake-alert" size={52} color="#FDE68A" />
          <Text style={styles.centerTitle}>{t('yearReview.loadError')}</Text>
          <TouchableOpacity style={styles.retryBtn} onPress={fetchData} activeOpacity={0.85}>
            <Text style={styles.retryBtnText}>{t('common.retry')}</Text>
          </TouchableOpacity>
        </View>
      );
    }

    const nextYear = data.year + 1;
    const displayName = data.user_name || t('yearReview.dearPassenger');

    if (slide === 0) {
      return (
        <View style={styles.slideInner}>
          <View style={styles.emblemHalo}>
            <MaterialCommunityIcons name="pine-tree" size={44} color="#FDE68A" />
          </View>
          <Text style={styles.kicker}>
            {t('yearReview.kicker', { year: data.year, nextYear })}
          </Text>
          <Text style={styles.heroTitle}>{t('yearReview.welcomeTitle', { name: displayName })}</Text>
          <Text style={styles.heroLead}>{t('yearReview.passengerIntro', { year: data.year })}</Text>

          <View style={styles.primaryMetricCard}>
            <Text style={styles.metricEyebrow}>{t('yearReview.appUsages')}</Text>
            <CountUpNumber
              value={appUsageCount}
              reduceMotion={reduceMotion}
              style={styles.giantNumber}
            />
            <Text style={styles.metricSub}>{t('yearReview.appUsagesHint')}</Text>

            <View style={styles.hairline} />

            <View style={styles.splitRow}>
              <View style={styles.splitCell}>
                <Text style={styles.splitValue}>{formatAmount(data.days_with_app)}</Text>
                <Text style={styles.splitLabel}>{t('yearReview.daysTogether')}</Text>
              </View>
              <View style={styles.verticalDivider} />
              <View style={styles.splitCell}>
                <Text style={styles.splitValue}>{formatAmount(data.active_days)}</Text>
                <Text style={styles.splitLabel}>{t('yearReview.activeDays')}</Text>
              </View>
            </View>
            {data.joined_at ? (
              <Text style={styles.footnote}>
                {t('yearReview.joinedSince', { date: data.joined_at })}
              </Text>
            ) : null}
          </View>
        </View>
      );
    }

    if (slide === 1) {
      return (
        <View style={styles.slideInner}>
          <View style={styles.emblemHalo}>
            <MaterialCommunityIcons name="car-estate" size={42} color="#6EE7B7" />
          </View>
          <Text style={styles.kicker}>{t('yearReview.ordersKicker', { year: data.year })}</Text>
          <Text style={styles.heroTitle}>{t('yearReview.ordersHeading')}</Text>

          <View style={styles.primaryMetricCard}>
            <Text style={styles.metricEyebrow}>{t('yearReview.totalOrders')}</Text>
            <CountUpNumber
              value={data.total_orders}
              reduceMotion={reduceMotion}
              style={styles.giantNumber}
            />
            <Text style={styles.metricSub}>
              {data.total_orders > 0
                ? t('yearReview.ordersSummaryNote', { completed: data.completed_orders })
                : t('yearReview.zeroOrdersNote', { nextYear })}
            </Text>

            <View style={styles.hairline} />

            <View style={styles.tripleRow}>
              <View style={styles.tripleCell}>
                <Text style={[styles.tripleValue, { color: '#6EE7B7' }]}>
                  {formatAmount(data.completed_orders)}
                </Text>
                <Text style={styles.tripleLabel}>{t('yearReview.completed')}</Text>
              </View>
              <View style={styles.verticalDivider} />
              <View style={styles.tripleCell}>
                <Text style={styles.tripleValue}>{formatAmount(data.taxi_orders + data.full_car_orders)}</Text>
                <Text style={styles.tripleLabel}>{t('yearReview.taxiTrips')}</Text>
              </View>
              <View style={styles.verticalDivider} />
              <View style={styles.tripleCell}>
                <Text style={styles.tripleValue}>{formatAmount(data.parcel_orders)}</Text>
                <Text style={styles.tripleLabel}>{t('yearReview.parcels')}</Text>
              </View>
            </View>

            {data.cancelled_orders > 0 ? (
              <Text style={styles.footnote}>
                {t('yearReview.cancelledNote', { count: data.cancelled_orders })}
              </Text>
            ) : null}
          </View>
        </View>
      );
    }

    if (slide === 2) {
      return (
        <View style={styles.slideInner}>
          <View style={styles.emblemHalo}>
            <MaterialCommunityIcons name="map-marker-path" size={42} color="#93C5FD" />
          </View>
          <Text style={styles.kicker}>{t('yearReview.roadsKicker')}</Text>
          <Text style={styles.heroTitle}>{t('yearReview.roadsHeading')}</Text>

          <View style={styles.primaryMetricCard}>
            {data.favorite_route ? (
              <>
                <Text style={styles.metricEyebrow}>{t('yearReview.favoriteRoute')}</Text>
                <Text style={styles.routeHeadline} numberOfLines={2}>
                  {data.favorite_route.from_city} → {data.favorite_route.to_city}
                </Text>
                <Text style={styles.metricSub}>
                  {t('yearReview.routeCount', { count: data.favorite_route.count })}
                </Text>
              </>
            ) : (
              <>
                <Text style={styles.metricEyebrow}>{t('yearReview.favoriteRoute')}</Text>
                <Text style={styles.routeHeadline}>{t('yearReview.noRouteYet')}</Text>
                <Text style={styles.metricSub}>{t('yearReview.noRouteHint', { nextYear })}</Text>
              </>
            )}

            <View style={styles.hairline} />

            <View style={styles.splitRow}>
              <View style={styles.splitCell}>
                <Text style={styles.splitValue}>
                  {data.total_distance_km > 0
                    ? `${formatAmount(data.total_distance_km)} km`
                    : formatAmount(data.total_seats_booked)}
                </Text>
                <Text style={styles.splitLabel}>
                  {data.total_distance_km > 0
                    ? t('yearReview.distanceTraveled')
                    : t('yearReview.seatsBooked')}
                </Text>
              </View>
              <View style={styles.verticalDivider} />
              <View style={styles.splitCell}>
                <Text style={styles.splitValue}>
                  {data.busiest_month ? monthName(data.busiest_month.month) : '—'}
                </Text>
                <Text style={styles.splitLabel}>{t('yearReview.busiestMonth')}</Text>
              </View>
            </View>
          </View>
        </View>
      );
    }

    if (slide === 3) {
      return (
        <View style={styles.slideInner}>
          <View style={styles.emblemHalo}>
            <MaterialCommunityIcons name="gift-open-outline" size={42} color="#FCD34D" />
          </View>
          <Text style={styles.kicker}>{t('yearReview.rewardsKicker')}</Text>
          <Text style={styles.heroTitle}>{t('yearReview.rewardsHeading')}</Text>

          <View style={styles.primaryMetricCard}>
            <Text style={styles.metricEyebrow}>
              {data.total_saved > 0
                ? t('yearReview.totalSaved')
                : t('yearReview.currentBonus')}
            </Text>
            <CountUpNumber
              value={data.total_saved > 0 ? data.total_saved : data.bonus_balance}
              reduceMotion={reduceMotion}
              style={styles.giantNumberSm}
              suffix={` ${t('yearReview.currency')}`}
            />
            <Text style={styles.metricSub}>
              {data.total_saved > 0
                ? t('yearReview.savedHint')
                : t('yearReview.bonusHint')}
            </Text>

            <View style={styles.hairline} />

            <View style={styles.splitRow}>
              <View style={styles.splitCell}>
                <Text style={styles.splitValue}>
                  {data.rating != null ? `${data.rating.toFixed(1)} ★` : '—'}
                </Text>
                <Text style={styles.splitLabel}>
                  {data.rating_count > 0
                    ? t('yearReview.ratingWithCount', { count: data.rating_count })
                    : t('yearReview.noRatingYet')}
                </Text>
              </View>
              <View style={styles.verticalDivider} />
              <View style={styles.splitCell}>
                <Text style={styles.splitValue}>{formatAmount(data.referral_count)}</Text>
                <Text style={styles.splitLabel}>{t('yearReview.friendsInvited')}</Text>
              </View>
            </View>
          </View>
        </View>
      );
    }

    // Slide 5: Festive Summary & Share Finale
    return (
      <View style={styles.slideInner}>
        <View style={[styles.emblemHalo, styles.goldHalo]}>
          <MaterialCommunityIcons name="trophy-award" size={44} color="#FDE68A" />
        </View>
        <Text style={styles.kicker}>{t('yearReview.finaleKicker', { year: data.year })}</Text>
        <Text style={styles.heroTitle}>{t(`yearReview.tiers.${data.tier}`)}</Text>
        <Text style={styles.heroLead}>{t('yearReview.happyNewYearWish', { nextYear })}</Text>

        <View style={styles.summaryGrid}>
          <View style={styles.summaryCell}>
            <Text style={styles.summaryNum}>{formatAmount(data.total_orders)}</Text>
            <Text style={styles.summaryLbl}>{t('yearReview.totalOrders')}</Text>
          </View>
          <View style={styles.summaryCell}>
            <Text style={styles.summaryNum}>{formatAmount(appUsageCount)}</Text>
            <Text style={styles.summaryLbl}>{t('yearReview.appUsages')}</Text>
          </View>
          <View style={styles.summaryCell}>
            <Text style={styles.summaryNum}>{formatAmount(data.days_with_app)}</Text>
            <Text style={styles.summaryLbl}>{t('yearReview.daysTogether')}</Text>
          </View>
          <View style={styles.summaryCell}>
            <Text style={styles.summaryNum}>
              {data.total_distance_km > 0
                ? `${formatAmount(data.total_distance_km)} km`
                : formatAmount(data.completed_orders)}
            </Text>
            <Text style={styles.summaryLbl}>
              {data.total_distance_km > 0
                ? t('yearReview.distanceShort')
                : t('yearReview.completed')}
            </Text>
          </View>
        </View>

        <TouchableOpacity
          style={styles.shareBtn}
          onPress={handleShare}
          activeOpacity={0.86}
          accessibilityRole="button"
        >
          <MaterialCommunityIcons name="share-variant" size={20} color="#07152F" />
          <Text style={styles.shareBtnText}>{t('yearReview.shareBtn')}</Text>
        </TouchableOpacity>
      </View>
    );
  };

  return (
    <Modal
      visible={visible}
      animationType="fade"
      statusBarTranslucent
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <LinearGradient colors={palette} start={{ x: 0.1, y: 0 }} end={{ x: 0.9, y: 1 }} style={styles.root}>
        <FestiveSnowBackdrop reduceMotion={reduceMotion} />

        {/* Top segmented progress + close */}
        <View style={[styles.topBar, { paddingTop: Math.max(insets.top, 16) + 8 }]}>
          <View style={styles.progressRow}>
            {Array.from({ length: TOTAL_SLIDES }).map((_, idx) => (
              <TouchableOpacity
                key={idx}
                style={styles.progressTrack}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setSlide(idx);
                }}
                activeOpacity={0.8}
                hitSlop={{ top: 10, bottom: 10, left: 2, right: 2 }}
              >
                <View
                  style={[
                    styles.progressFill,
                    idx <= slide ? styles.progressFillActive : styles.progressFillIdle,
                  ]}
                />
              </TouchableOpacity>
            ))}
          </View>

          <View style={styles.headerMeta}>
            <View style={styles.brandRow}>
              <MaterialCommunityIcons name="snowflake" size={16} color="#FDE68A" />
              <Text style={styles.brandText}>Sarix Go · {data?.year ?? new Date().getFullYear()}</Text>
            </View>
            <TouchableOpacity
              style={styles.closeBtn}
              onPress={onClose}
              activeOpacity={0.75}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityRole="button"
              accessibilityLabel={t('yearReview.close')}
            >
              <MaterialCommunityIcons name="close" size={20} color="#F8FAFC" />
            </TouchableOpacity>
          </View>
        </View>

        {/* Tappable story stage */}
        <View style={styles.stage}>
          <Pressable
            style={styles.tapLeft}
            onPress={goPrev}
            accessibilityElementsHidden
          />
          <Pressable
            style={styles.tapRight}
            onPress={goNext}
            accessibilityElementsHidden
          />
          <Animated.View
            style={[
              styles.contentWrap,
              { opacity: cardAnim, transform: [{ translateY: cardTranslateY }] },
            ]}
            pointerEvents="box-none"
          >
            {renderSlideBody()}
          </Animated.View>
        </View>

        {/* Bottom thumb-zone navigation */}
        <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, 16) + 12 }]}>
          <TouchableOpacity
            style={[styles.navGhostBtn, slide === 0 && styles.navDisabled]}
            onPress={goPrev}
            disabled={slide === 0}
            activeOpacity={0.8}
            accessibilityRole="button"
          >
            <MaterialCommunityIcons name="chevron-left" size={22} color="#E2E8F0" />
            <Text style={styles.navGhostText}>{t('common.back')}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.navPrimaryBtn}
            onPress={goNext}
            activeOpacity={0.88}
            accessibilityRole="button"
          >
            <Text style={styles.navPrimaryText}>
              {slide === TOTAL_SLIDES - 1 ? t('yearReview.finishBtn') : t('common.next')}
            </Text>
            <MaterialCommunityIcons
              name={slide === TOTAL_SLIDES - 1 ? 'check' : 'chevron-right'}
              size={22}
              color="#07152F"
            />
          </TouchableOpacity>
        </View>
      </LinearGradient>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  topBar: {
    paddingHorizontal: spacing.lg,
    zIndex: 10,
  },
  progressRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: spacing.sm + 4,
  },
  progressTrack: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
  },
  progressFillActive: {
    width: '100%',
    backgroundColor: '#FDE68A',
  },
  progressFillIdle: {
    width: '0%',
  },
  headerMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  brandText: {
    color: '#E0F2FE',
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  closeBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stage: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  tapLeft: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: '28%',
    zIndex: 1,
  },
  tapRight: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: '28%',
    zIndex: 1,
  },
  contentWrap: {
    zIndex: 2,
  },
  slideInner: {
    alignItems: 'center',
  },
  emblemHalo: {
    width: 82,
    height: 82,
    borderRadius: 41,
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    borderWidth: 1.5,
    borderColor: 'rgba(253, 230, 138, 0.4)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
  },
  goldHalo: {
    backgroundColor: 'rgba(251, 191, 36, 0.16)',
    borderColor: 'rgba(253, 230, 138, 0.65)',
  },
  kicker: {
    color: '#FDE68A',
    fontSize: 11.5,
    fontWeight: '800',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
    textAlign: 'center',
    marginBottom: spacing.xs + 2,
  },
  heroTitle: {
    color: '#FFFFFF',
    fontSize: 27,
    fontWeight: '800',
    textAlign: 'center',
    letterSpacing: -0.4,
    lineHeight: 33,
    marginBottom: spacing.xs + 2,
  },
  heroLead: {
    color: '#CBD5E1',
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    maxWidth: 320,
    marginBottom: spacing.lg,
  },
  primaryMetricCard: {
    width: '100%',
    borderRadius: radius.xl,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.lg,
    backgroundColor: 'rgba(7, 17, 38, 0.56)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    alignItems: 'center',
    marginTop: spacing.xs,
  },
  metricEyebrow: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginBottom: 4,
  },
  giantNumber: {
    color: '#FFFFFF',
    fontSize: 56,
    fontWeight: '900',
    letterSpacing: -1.5,
    fontVariant: ['tabular-nums'],
    lineHeight: 64,
  },
  giantNumberSm: {
    color: '#FDE68A',
    fontSize: 38,
    fontWeight: '900',
    letterSpacing: -0.8,
    fontVariant: ['tabular-nums'],
    lineHeight: 46,
    textAlign: 'center',
  },
  routeHeadline: {
    color: '#FFFFFF',
    fontSize: 23,
    fontWeight: '800',
    textAlign: 'center',
    lineHeight: 30,
    marginVertical: 4,
  },
  metricSub: {
    color: '#CBD5E1',
    fontSize: 13.5,
    lineHeight: 19,
    textAlign: 'center',
    marginTop: 4,
  },
  hairline: {
    width: '100%',
    height: 1,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    marginVertical: spacing.md + 2,
  },
  splitRow: {
    flexDirection: 'row',
    width: '100%',
    alignItems: 'center',
  },
  splitCell: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: spacing.xs,
  },
  splitValue: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
  splitLabel: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
    marginTop: 3,
  },
  tripleRow: {
    flexDirection: 'row',
    width: '100%',
    alignItems: 'center',
  },
  tripleCell: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: 2,
  },
  tripleValue: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  tripleLabel: {
    color: '#94A3B8',
    fontSize: 11.5,
    fontWeight: '600',
    textAlign: 'center',
    marginTop: 3,
  },
  verticalDivider: {
    width: 1,
    height: 36,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
  },
  footnote: {
    color: '#93C5FD',
    fontSize: 12,
    fontWeight: '600',
    marginTop: spacing.md,
    textAlign: 'center',
  },
  summaryGrid: {
    width: '100%',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: spacing.md + 2,
  },
  summaryCell: {
    width: '48%',
    flexGrow: 1,
    borderRadius: radius.lg,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm + 4,
    backgroundColor: 'rgba(7, 17, 38, 0.56)',
    borderWidth: 1,
    borderColor: 'rgba(253, 230, 138, 0.24)',
    alignItems: 'center',
  },
  summaryNum: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  summaryLbl: {
    color: '#CBD5E1',
    fontSize: 12,
    fontWeight: '600',
    marginTop: 4,
    textAlign: 'center',
  },
  shareBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    width: '100%',
    minHeight: 50,
    borderRadius: radius.lg,
    backgroundColor: '#FDE68A',
    paddingHorizontal: spacing.lg,
  },
  shareBtnText: {
    color: '#07152F',
    fontSize: 15.5,
    fontWeight: '800',
  },
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    gap: 12,
    zIndex: 10,
  },
  navGhostBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 50,
    paddingHorizontal: spacing.md,
    borderRadius: radius.lg,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    gap: 4,
  },
  navDisabled: {
    opacity: 0.35,
  },
  navGhostText: {
    color: '#F8FAFC',
    fontSize: 15,
    fontWeight: '700',
  },
  navPrimaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 50,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.lg,
    backgroundColor: '#FFFFFF',
    gap: 4,
  },
  navPrimaryText: {
    color: '#07152F',
    fontSize: 15.5,
    fontWeight: '800',
  },
  centerState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.xl,
    gap: spacing.md,
  },
  centerTitle: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'center',
  },
  centerHint: {
    color: '#DBEAFE',
    fontSize: 14,
    fontWeight: '600',
  },
  retryBtn: {
    minHeight: 46,
    paddingHorizontal: spacing.xl,
    borderRadius: radius.lg,
    backgroundColor: '#FDE68A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryBtnText: {
    color: '#07152F',
    fontSize: 15,
    fontWeight: '800',
  },
});
