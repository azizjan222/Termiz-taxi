import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Icon, type IconName } from '../src/components/Icon';
import {
  getBalanceHistory,
  type BalanceLedgerItem,
  type DriverOrder,
} from '../src/api/driver';
import { formatAmount } from '../src/api/errors';
import { useRealtimeStore } from '../src/store/realtime';
import { useThemeStore } from '../src/store/theme';
import { typography, spacing, radius, gradients } from '../src/theme';
import type { ThemeColors } from '../src/theme/colors-themed';

type LedgerFilter = 'all' | 'in' | 'out';

function sourceLabelKey(source: string): string {
  switch (source) {
    case 'topup':
      return 'balanceHistory.srcTopup';
    case 'order_commission':
      return 'balanceHistory.srcCommission';
    case 'commission_debt':
      return 'balanceHistory.srcCommissionDebt';
    case 'commission_refund':
      return 'balanceHistory.srcCommissionRefund';
    case 'discount_reimbursement':
      return 'balanceHistory.srcReimbursement';
    case 'reimbursement_reversal':
      return 'balanceHistory.srcReimbursementReversal';
    default:
      return 'balanceHistory.srcOther';
  }
}

function sourceIcon(source: string, amount: number): IconName {
  if (source === 'topup') return 'money';
  if (source === 'commission_refund' || source === 'discount_reimbursement') return 'gift';
  if (amount > 0) return 'arrowDown';
  return 'taxi';
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${dd}.${mm}.${d.getFullYear()} · ${hh}:${mi}`;
  } catch {
    return '';
  }
}

export default function BalanceHistoryScreen() {
  const { t } = useTranslation();
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [balance, setBalance] = useState(0);
  const [transactions, setTransactions] = useState<BalanceLedgerItem[]>([]);
  const [fallbackOrders, setFallbackOrders] = useState<DriverOrder[]>([]);
  const [filter, setFilter] = useState<LedgerFilter>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setLoading(true);
    try {
      const data = await getBalanceHistory();
      setBalance(data.balance ?? 0);
      setTransactions(Array.isArray(data.transactions) ? data.transactions : []);
      setFallbackOrders(Array.isArray(data.orders) ? data.orders : []);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const lastEvent = useRealtimeStore((s) => s.lastEvent);
  const lastSeqRef = useRef<number | null>(null);
  useEffect(() => {
    if (lastSeqRef.current === null) {
      lastSeqRef.current = lastEvent?.seq ?? 0;
      return;
    }
    if (!lastEvent || lastEvent.seq <= lastSeqRef.current) return;
    lastSeqRef.current = lastEvent.seq;
    if (lastEvent.kind === 'balance_updated') {
      load(true);
    }
  }, [lastEvent, load]);

  // If the backend has not rolled out `transactions` yet, build commission items from orders.
  const allItems: BalanceLedgerItem[] = useMemo(() => {
    if (transactions.length > 0) return transactions;
    return fallbackOrders
      .filter((o) => o.commission > 0)
      .map((o) => ({
        id: o.id,
        amount: -(o.commission_effective ?? o.commission),
        balance_after: 0,
        source: 'order_commission',
        reference_type: 'order',
        reference_id: o.id,
        note: `${o.from_city} → ${o.to_city}`,
        created_at: o.created_at,
      }));
  }, [transactions, fallbackOrders]);

  const filtered = useMemo(() => {
    if (filter === 'in') return allItems.filter((item) => item.amount > 0);
    if (filter === 'out') return allItems.filter((item) => item.amount < 0);
    return allItems;
  }, [allItems, filter]);

  const renderItem = ({ item }: { item: BalanceLedgerItem }) => {
    const isCredit = item.amount > 0;
    const refLabel =
      item.reference_type === 'order' && item.reference_id
        ? `#${item.reference_id}`
        : null;
    return (
      <View style={styles.txCard}>
        <View
          style={[
            styles.txIconWrap,
            { backgroundColor: isCredit ? colors.successLight : colors.errorLight },
          ]}
        >
          <Icon
            name={sourceIcon(item.source, item.amount)}
            size={18}
            color={isCredit ? colors.success : colors.error}
          />
        </View>
        <View style={styles.txMiddle}>
          <Text style={styles.txTitle} numberOfLines={1}>
            {t(sourceLabelKey(item.source))}
            {refLabel ? ` · ${refLabel}` : ''}
          </Text>
          {!!item.note && (
            <Text style={styles.txNote} numberOfLines={1}>
              {item.note}
            </Text>
          )}
          <Text style={styles.txDate}>{formatDateTime(item.created_at)}</Text>
        </View>
        <View style={styles.txRight}>
          <Text
            style={[
              styles.txAmount,
              { color: isCredit ? colors.success : colors.error },
            ]}
          >
            {isCredit ? '+' : ''}
            {formatAmount(item.amount)} {t('more.currency')}
          </Text>
          {transactions.length > 0 && (
            <Text style={styles.txBalanceAfter}>
              {t('balanceHistory.balanceAfter', {
                amount: formatAmount(item.balance_after),
              })}
            </Text>
          )}
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backBtn}
          activeOpacity={0.7}
        >
          <Icon name="back" size={26} color={colors.primary} />
        </TouchableOpacity>
        <Text style={styles.title}>{t('balanceHistory.title')}</Text>
        <TouchableOpacity
          onPress={() => router.push('/payment-history')}
          style={styles.backBtn}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={t('paymentHistory.title')}
        >
          <Icon name="card" size={22} color={colors.primary} />
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : failed && allItems.length === 0 ? (
        <View style={styles.center}>
          <Icon name="warning" size={44} color={colors.textMuted} />
          <Text style={styles.emptyText}>{t('balanceHistory.loadFailed')}</Text>
          <TouchableOpacity
            style={styles.retryBtn}
            onPress={() => load()}
            activeOpacity={0.85}
          >
            <Text style={styles.retryText}>{t('common.retry')}</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={(item, idx) => `${item.id}-${idx}`}
          renderItem={renderItem}
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                load(true);
              }}
              tintColor={colors.primary}
            />
          }
          ListHeaderComponent={
            <View>
              <LinearGradient
                colors={gradients.navy}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.heroCard}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.heroLabel}>{t('profile.balance')}</Text>
                  <Text style={styles.heroValue}>
                    {formatAmount(balance)} {t('more.currency')}
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.topUpBtn}
                  onPress={() => router.push('/top-up')}
                  activeOpacity={0.88}
                >
                  <Text style={styles.topUpBtnText}>+ {t('more.topUp')}</Text>
                </TouchableOpacity>
              </LinearGradient>

              <View style={styles.filterRow}>
                {(
                  [
                    { key: 'all', label: t('balanceHistory.filterAll') },
                    { key: 'in', label: t('balanceHistory.filterIn') },
                    { key: 'out', label: t('balanceHistory.filterOut') },
                  ] as const
                ).map((tab) => {
                  const active = filter === tab.key;
                  return (
                    <TouchableOpacity
                      key={tab.key}
                      style={[styles.filterPill, active && styles.filterPillActive]}
                      onPress={() => setFilter(tab.key)}
                      activeOpacity={0.82}
                    >
                      <Text
                        style={[
                          styles.filterPillText,
                          active && styles.filterPillTextActive,
                        ]}
                      >
                        {tab.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          }
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Icon name="inboxEmpty" size={48} color={colors.textMuted} />
              <Text style={styles.emptyText}>{t('balanceHistory.empty')}</Text>
            </View>
          }
        />
      )}
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.surface },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      backgroundColor: colors.background,
    },
    backBtn: {
      width: 40,
      height: 40,
      borderRadius: 20,
      alignItems: 'center',
      justifyContent: 'center',
    },
    title: { ...typography.h3, color: colors.text, fontWeight: '800' },
    center: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: spacing.xl,
    },
    list: { padding: spacing.md, paddingBottom: spacing.xxl },
    heroCard: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: radius.xl,
      padding: spacing.lg,
      marginBottom: spacing.md,
      gap: spacing.md,
    },
    heroLabel: { ...typography.caption, color: 'rgba(255,255,255,0.75)' },
    heroValue: { ...typography.h2, color: '#F5B800', marginTop: 4 },
    topUpBtn: {
      backgroundColor: '#F5B800',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      borderRadius: radius.pill,
    },
    topUpBtnText: { ...typography.bodyBold, color: '#0F172A', fontSize: 13 },
    filterRow: {
      flexDirection: 'row',
      gap: spacing.sm,
      marginBottom: spacing.md,
    },
    filterPill: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: 9,
      borderRadius: radius.pill,
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.divider,
    },
    filterPillActive: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    filterPillText: {
      ...typography.caption,
      color: colors.textSecondary,
      fontWeight: '700',
    },
    filterPillTextActive: {
      color: colors.textOnPrimary,
    },
    txCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.background,
      borderRadius: radius.lg,
      padding: spacing.md,
      marginBottom: spacing.sm,
      borderWidth: 1,
      borderColor: colors.divider,
      gap: 12,
    },
    txIconWrap: {
      width: 40,
      height: 40,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    txMiddle: { flex: 1 },
    txTitle: { ...typography.bodyBold, color: colors.text, fontSize: 14 },
    txNote: { ...typography.small, color: colors.textSecondary, marginTop: 2 },
    txDate: { ...typography.small, color: colors.textMuted, marginTop: 2 },
    txRight: { alignItems: 'flex-end' },
    txAmount: { ...typography.bodyBold, fontSize: 14 },
    txBalanceAfter: { ...typography.small, color: colors.textMuted, marginTop: 2 },
    emptyBox: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: spacing.xxl,
    },
    emptyText: {
      ...typography.body,
      color: colors.textSecondary,
      textAlign: 'center',
      marginTop: spacing.sm,
    },
    retryBtn: {
      marginTop: spacing.md,
      backgroundColor: colors.primary,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm + 2,
      borderRadius: radius.pill,
    },
    retryText: { ...typography.bodyBold, color: colors.textOnPrimary },
  });
