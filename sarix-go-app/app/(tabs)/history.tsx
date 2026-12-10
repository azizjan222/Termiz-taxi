import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  RefreshControl,
  TouchableOpacity,
  Pressable,
  Modal,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Icon } from '../../src/components/Icon';
import { listMyOrders, type Order } from '../../src/api/orders';
import { useOrderStore } from '../../src/store/order';
import { useThemeStore } from '../../src/store/theme';
import { typography, spacing, radius } from '../../src/theme';
import type { ThemeColors } from '../../src/theme/colors-themed';
import { formatDateTime } from '../../src/utils/dateLocale';

export default function HistoryScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const colors = useThemeStore((s) => s.colors);
  const isDark = useThemeStore((s) => s.isDark);
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const resetOrder = useOrderStore((s) => s.reset);
  const setOrderField = useOrderStore((s) => s.setField);

  const [orders, setOrders] = useState<Order[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [activeTab, setActiveTab] = useState<'taxi' | 'parcel'>('taxi');
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const reqIdRef = useRef(0);

  const loadOrders = useCallback(async (isRefresh = false) => {
    const reqId = ++reqIdRef.current;
    if (isRefresh) setRefreshing(true);
    try {
      const list = await listMyOrders('all');
      if (reqId !== reqIdRef.current) return;
      setOrders(list);
      setLoadError(false);
    } catch {
      if (reqId !== reqIdRef.current) return;
      setLoadError(true);
    } finally {
      if (reqId === reqIdRef.current) {
        setRefreshing(false);
        setLoading(false);
      }
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadOrders();
    }, [loadOrders])
  );

  const filtered = orders.filter((o) =>
    activeTab === 'parcel' ? o.service_type === 'parcel' : o.service_type !== 'parcel'
  );

  const formatPrice = (p: number | null | undefined) =>
    typeof p === 'number' && Number.isFinite(p)
      ? p.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
      : '—';

  const formatDate = (iso: string) => formatDateTime(iso);

  const handleCardPress = (item: Order) => {
    if (item.status === 'new') {
      router.push({ pathname: '/searching', params: { orderId: item.id.toString() } });
      return;
    }
    if (item.status === 'accepted' || item.status === 'in_progress') {
      router.push(`/order/${item.id}`);
      return;
    }
    setSelectedOrder(item);
  };

  const repeatOrder = (order: Order) => {
    setSelectedOrder(null);
    resetOrder();
    setOrderField(
      'serviceType',
      order.service_type === 'parcel'
        ? 'parcel'
        : order.service_type === 'full_car'
          ? 'full_car'
          : 'taxi'
    );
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

  const renderOrder = ({ item }: { item: Order }) => {
    const isParcel = item.service_type === 'parcel';
    const discount = (item.bonus_used ?? 0) + (item.promo_discount ?? 0);
    const payable = item.payable ?? item.price;
    const hasDiscount = !isParcel && discount > 0;
    return (
      <TouchableOpacity
        style={styles.card}
        onPress={() => handleCardPress(item)}
        activeOpacity={0.85}
      >
        <View
          style={[
            styles.iconTile,
            {
              backgroundColor: isParcel
                ? (isDark ? 'rgba(245, 158, 11, 0.16)' : '#FEF3C7')
                : colors.accentSoft,
            },
          ]}
        >
          <Icon
            name={isParcel ? 'parcel' : 'taxi'}
            size={22}
            color={isParcel ? (isDark ? '#FBBF24' : '#D97706') : (isDark ? '#2DD4BF' : colors.primary)}
          />
        </View>

        <View style={styles.cardMiddle}>
          <Text style={styles.cardRoute} numberOfLines={1}>
            {item.from_city} → {item.to_city}
          </Text>
          <View style={styles.cardDateRow}>
            <Icon name="calendar" size={11} color={colors.textMuted} style={styles.cardDateIcon} />
            <Text style={styles.cardDate}>{formatDate(item.created_at)}</Text>
          </View>
        </View>

        <View style={styles.cardRight}>
          <View style={[styles.badge, styles[`badge_${item.status}`]]}>
            <Text style={[styles.badgeText, styles[`badgeText_${item.status}`]]}>
              {t(`status.${item.status}`)}
            </Text>
          </View>
          {isParcel ? (
            <Text style={styles.cardPrice}>{t('order.negotiable')}</Text>
          ) : (
            <>
              <Text style={styles.cardPrice}>
                {formatPrice(hasDiscount ? payable : item.price)} {t('common.currency')}
              </Text>
              {hasDiscount && (
                <Text style={styles.cardPriceOriginal}>
                  {formatPrice(item.price)} {t('common.currency')}
                </Text>
              )}
            </>
          )}
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.title}>{t('profile.orderHistory')}</Text>
      </View>

      {/* Modern Segmented Track matching WalletHubScreen */}
      <View style={styles.segmentedTrack}>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'taxi' && styles.tabActive]}
          onPress={() => setActiveTab('taxi')}
          activeOpacity={0.85}
        >
          <Icon
            name="taxi"
            size={15}
            color={activeTab === 'taxi' ? (isDark ? '#2DD4BF' : colors.primary) : colors.textMuted}
          />
          <Text style={[styles.tabText, activeTab === 'taxi' && styles.tabTextActive]}>
            {t('home.orderTaxi')}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'parcel' && styles.tabActive]}
          onPress={() => setActiveTab('parcel')}
          activeOpacity={0.85}
        >
          <Icon
            name="parcel"
            size={15}
            color={activeTab === 'parcel' ? (isDark ? '#2DD4BF' : colors.primary) : colors.textMuted}
          />
          <Text style={[styles.tabText, activeTab === 'parcel' && styles.tabTextActive]}>
            {t('tariff.parcel')}
          </Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.empty}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : loadError && orders.length === 0 ? (
        <View style={styles.empty}>
          <Icon name="blocked" size={64} color={colors.textMuted} />
          <Text style={styles.emptyText}>{t('errors.networkError')}</Text>
          <TouchableOpacity
            style={styles.retryBtn}
            onPress={() => loadOrders()}
            activeOpacity={0.85}
          >
            <Text style={styles.retryBtnText}>{t('common.retry')}</Text>
          </TouchableOpacity>
        </View>
      ) : filtered.length === 0 ? (
        <View style={styles.empty}>
          <Icon name="inboxEmpty" size={64} color={colors.textMuted} />
          <Text style={styles.emptyText}>{t('history.empty')}</Text>
        </View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={(o) => o.id.toString()}
          renderItem={renderOrder}
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => loadOrders(true)}
              tintColor={colors.primary}
            />
          }
        />
      )}

      {/* Floating Bottom Sheet for Past Order Quick Actions */}
      <Modal
        visible={selectedOrder !== null}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setSelectedOrder(null)}
      >
        <View style={styles.sheetOverlay}>
          <Pressable style={styles.sheetBackdrop} onPress={() => setSelectedOrder(null)} />
          {selectedOrder && (
            <View style={[styles.sheetCard, { paddingBottom: Math.max(insets.bottom, 20) + 8 }]}>
              <View style={styles.sheetHandle} />
              <Text style={styles.sheetTitle}>{t('history.sheetTitle')}</Text>

              <View style={styles.sheetSummary}>
                <View style={styles.sheetRouteRow}>
                  <View style={styles.sheetRouteIcon}>
                    <Icon
                      name={selectedOrder.service_type === 'parcel' ? 'parcel' : 'route'}
                      size={20}
                      color={isDark ? '#2DD4BF' : colors.primary}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.sheetRouteText} numberOfLines={1}>
                      {selectedOrder.from_city} → {selectedOrder.to_city}
                    </Text>
                    <Text style={styles.sheetDateText}>
                      #{selectedOrder.id} · {formatDate(selectedOrder.created_at)}
                    </Text>
                  </View>
                  <View style={[styles.badge, styles[`badge_${selectedOrder.status}`]]}>
                    <Text style={[styles.badgeText, styles[`badgeText_${selectedOrder.status}`]]}>
                      {t(`status.${selectedOrder.status}`)}
                    </Text>
                  </View>
                </View>

                <View style={styles.sheetPriceRow}>
                  <Text style={styles.sheetPriceLabel}>{t('order.price')}</Text>
                  <Text style={styles.sheetPriceValue}>
                    {selectedOrder.service_type === 'parcel'
                      ? t('order.negotiable')
                      : `${formatPrice(selectedOrder.payable ?? selectedOrder.price)} ${t('common.currency')}`}
                  </Text>
                </View>
              </View>

              <View style={styles.sheetActions}>
                <TouchableOpacity
                  style={styles.sheetPrimaryBtn}
                  onPress={() => repeatOrder(selectedOrder)}
                  activeOpacity={0.85}
                >
                  <Icon name="refresh" size={18} color="#FFFFFF" />
                  <Text style={styles.sheetPrimaryText}>{t('history.repeatOrder')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.sheetSecondaryBtn}
                  onPress={() => {
                    const id = selectedOrder.id;
                    setSelectedOrder(null);
                    router.push(`/order/${id}`);
                  }}
                  activeOpacity={0.85}
                >
                  <Text style={styles.sheetSecondaryText}>{t('history.viewDetails')}</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors, isDark: boolean) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },
  header: { paddingHorizontal: 18, paddingTop: 14, paddingBottom: 12 },
  title: { ...typography.h2, color: colors.text, fontWeight: '800' },
  segmentedTrack: {
    flexDirection: 'row',
    marginHorizontal: 18,
    marginBottom: 14,
    padding: 4,
    borderRadius: 16,
    backgroundColor: isDark ? colors.card : '#E6EFEA',
    borderWidth: 1,
    borderColor: colors.border,
  },
  tab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 12,
  },
  tabActive: {
    backgroundColor: isDark ? colors.elevated : '#FFFFFF',
    shadowColor: '#064E3B',
    shadowOpacity: isDark ? 0.25 : 0.08,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  tabText: {
    fontSize: 13.5,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  tabTextActive: {
    color: isDark ? '#2DD4BF' : colors.primary,
    fontWeight: '800',
  },
  list: { paddingHorizontal: 18, paddingTop: 2, paddingBottom: 24 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: 20,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: '#064E3B',
    shadowOpacity: isDark ? 0.18 : 0.04,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 2,
  },
  iconTile: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  cardMiddle: { flex: 1, marginRight: spacing.sm },
  cardRoute: { fontSize: 15, fontWeight: '700', color: colors.text },
  cardDateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 4,
  },
  cardDateIcon: { marginRight: 4 },
  cardDate: { fontSize: 12, color: colors.textSecondary, fontVariant: ['tabular-nums'] },
  cardRight: { alignItems: 'flex-end' },
  cardPrice: {
    fontSize: 14.5,
    fontWeight: '800',
    color: isDark ? '#2DD4BF' : colors.primary,
    marginTop: 6,
    fontVariant: ['tabular-nums'],
  },
  cardPriceOriginal: {
    fontSize: 11.5,
    color: colors.textMuted,
    textDecorationLine: 'line-through',
    marginTop: 1,
    fontVariant: ['tabular-nums'],
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  badge_new: { backgroundColor: colors.infoLight },
  badge_accepted: { backgroundColor: colors.warningLight },
  badge_in_progress: { backgroundColor: colors.warningLight },
  badge_completed: { backgroundColor: colors.successLight },
  badge_cancelled: { backgroundColor: colors.errorLight },
  badge_expired: { backgroundColor: colors.errorLight },
  badgeText: { fontSize: 11, fontWeight: '700', color: colors.text },
  badgeText_new: { color: colors.info },
  badgeText_accepted: { color: colors.warning },
  badgeText_in_progress: { color: colors.warning },
  badgeText_completed: { color: colors.success },
  badgeText_cancelled: { color: colors.error },
  badgeText_expired: { color: colors.error },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  emptyText: { ...typography.body, color: colors.textSecondary, textAlign: 'center', marginTop: 10 },
  retryBtn: {
    marginTop: spacing.md,
    paddingVertical: 12,
    paddingHorizontal: 22,
    borderRadius: 14,
    backgroundColor: colors.primary,
  },
  retryBtnText: { ...typography.bodyBold, color: '#FFFFFF' },
  // Floating Bottom Sheet
  sheetOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheetBackdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.backdrop,
  },
  sheetCard: {
    backgroundColor: colors.card,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  sheetHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
    alignSelf: 'center',
    marginBottom: 14,
  },
  sheetTitle: {
    ...typography.h3,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'center',
    marginBottom: 14,
  },
  sheetSummary: {
    backgroundColor: colors.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    marginBottom: 16,
  },
  sheetRouteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  sheetRouteIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetRouteText: {
    fontSize: 15,
    fontWeight: '800',
    color: colors.text,
  },
  sheetDateText: {
    fontSize: 12,
    color: colors.textSecondary,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  sheetPriceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 12,
  },
  sheetPriceLabel: {
    fontSize: 13.5,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  sheetPriceValue: {
    fontSize: 16,
    fontWeight: '800',
    color: isDark ? '#2DD4BF' : colors.primary,
    fontVariant: ['tabular-nums'],
  },
  sheetActions: {
    gap: 10,
  },
  sheetPrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.primary,
    paddingVertical: 15,
    borderRadius: 16,
  },
  sheetPrimaryText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  sheetSecondaryBtn: {
    paddingVertical: 14,
    borderRadius: 16,
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  sheetSecondaryText: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
  },
});
