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
import { router, useFocusEffect } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Icon, type IconName } from '../src/components/Icon';
import {
  listMyPayments,
  type DriverPaymentItem,
  type DriverPaymentsSummary,
} from '../src/api/payments';
import { formatAmount } from '../src/api/errors';
import { useRealtimeStore } from '../src/store/realtime';
import { useThemeStore } from '../src/store/theme';
import { typography, spacing, radius, gradients } from '../src/theme';
import type { ThemeColors } from '../src/theme/colors-themed';

type StatusFilter = 'all' | 'approved' | 'pending' | 'rejected';

function providerLabelKey(provider: string): string {
  switch ((provider || '').toLowerCase()) {
    case 'manual_app':
      return 'paymentHistory.providerAppCard';
    case 'manual_bot':
      return 'paymentHistory.providerBotCard';
    case 'atmos':
      return 'paymentHistory.providerAtmos';
    case 'click':
      return 'paymentHistory.providerClick';
    case 'payme':
      return 'paymentHistory.providerPayme';
    default:
      return 'paymentHistory.providerOther';
  }
}

function providerIcon(provider: string): IconName {
  const p = (provider || '').toLowerCase();
  if (p === 'manual_bot') return 'telegram';
  if (p === 'atmos') return 'wallet';
  return 'card';
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${dd}.${mm}.${d.getFullYear()} · ${hh}:${mi}`;
  } catch {
    return '—';
  }
}

export default function PaymentHistoryScreen() {
  const { t } = useTranslation();
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [payments, setPayments] = useState<DriverPaymentItem[]>([]);
  const [summary, setSummary] = useState<DriverPaymentsSummary>({
    total_approved_amount: 0,
    approved_count: 0,
    pending_count: 0,
    rejected_count: 0,
  });
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setLoading(true);
    try {
      const data = await listMyPayments();
      setPayments(Array.isArray(data.payments) ? data.payments : []);
      if (data.summary) {
        setSummary(data.summary);
      }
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

  useFocusEffect(
    useCallback(() => {
      load(true);
    }, [load])
  );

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

  const filtered = useMemo(() => {
    if (filter === 'approved') {
      return payments.filter((p) => p.status === 'approved');
    }
    if (filter === 'pending') {
      return payments.filter((p) => p.status === 'pending' || p.status === 'processing');
    }
    if (filter === 'rejected') {
      return payments.filter((p) => p.status === 'rejected' || p.status === 'cancelled');
    }
    return payments;
  }, [payments, filter]);

  const getStatusMeta = (status: string) => {
    if (status === 'approved') {
      return {
        label: t('paymentHistory.statusApproved'),
        color: colors.success,
        bg: colors.successLight,
        icon: 'accepted' as IconName,
      };
    }
    if (status === 'rejected' || status === 'cancelled') {
      return {
        label:
          status === 'cancelled'
            ? t('paymentHistory.statusCancelled')
            : t('paymentHistory.statusRejected'),
        color: colors.error,
        bg: colors.errorLight,
        icon: 'cancelled' as IconName,
      };
    }
    return {
      label: t('paymentHistory.statusPending'),
      color: '#D97706',
      bg: '#FEF3C7',
      icon: 'clock' as IconName,
    };
  };

  const renderItem = ({ item }: { item: DriverPaymentItem }) => {
    const meta = getStatusMeta(item.status);
    const totalCredited = item.amount + (item.bonus_amount || 0);
    return (
      <View style={styles.card}>
        <View style={styles.cardTopRow}>
          <View style={[styles.iconWrap, { backgroundColor: meta.bg }]}>
            <Icon name={providerIcon(item.provider)} size={20} color={meta.color} />
          </View>
          <View style={styles.cardMiddle}>
            <Text style={styles.providerTitle} numberOfLines={1}>
              {t(providerLabelKey(item.provider))} · #{item.id}
            </Text>
            <Text style={styles.dateText}>{formatDateTime(item.created_at)}</Text>
          </View>
          <View style={styles.amountCol}>
            <Text
              style={[
                styles.amountText,
                {
                  color:
                    item.status === 'approved'
                      ? colors.success
                      : item.status === 'rejected' || item.status === 'cancelled'
                      ? colors.textMuted
                      : colors.text,
                },
              ]}
            >
              {item.status === 'approved' ? '+' : ''}
              {formatAmount(item.amount)} {t('more.currency')}
            </Text>
            {item.bonus_amount > 0 && item.status === 'approved' && (
              <Text style={styles.bonusText}>
                +{formatAmount(item.bonus_amount)} {t('paymentHistory.bonusShort')}
              </Text>
            )}
          </View>
        </View>

        <View style={styles.cardBottomRow}>
          <View style={[styles.statusBadge, { backgroundColor: meta.bg }]}>
            <Icon name={meta.icon} size={13} color={meta.color} />
            <Text style={[styles.statusBadgeText, { color: meta.color }]}>
              {meta.label}
            </Text>
          </View>
          {item.processed_at ? (
            <Text style={styles.processedText}>
              {t('paymentHistory.processedAt', {
                time: formatDateTime(item.processed_at),
              })}
            </Text>
          ) : item.status === 'approved' && item.bonus_amount > 0 ? (
            <Text style={styles.processedText}>
              {t('paymentHistory.totalLabel', {
                amount: formatAmount(totalCredited),
              })}
            </Text>
          ) : null}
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
        <Text style={styles.title}>{t('paymentHistory.title')}</Text>
        <TouchableOpacity
          onPress={() => {
            setRefreshing(true);
            load(true);
          }}
          style={styles.backBtn}
          activeOpacity={0.7}
        >
          <Icon name="refresh" size={22} color={colors.primary} />
        </TouchableOpacity>
      </View>

      {loading && payments.length === 0 ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : failed && payments.length === 0 ? (
        <View style={styles.center}>
          <Icon name="warning" size={44} color={colors.textMuted} />
          <Text style={styles.emptyText}>{t('paymentHistory.loadFailed')}</Text>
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
          keyExtractor={(item) => String(item.id)}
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
                <View style={styles.heroTopRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.heroLabel}>
                      {t('paymentHistory.totalApproved')}
                    </Text>
                    <Text style={styles.heroValue}>
                      {formatAmount(summary.total_approved_amount)} {t('more.currency')}
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={styles.topUpBtn}
                    onPress={() => router.push('/top-up')}
                    activeOpacity={0.88}
                  >
                    <Text style={styles.topUpBtnText}>+ {t('more.topUp')}</Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.heroCountsRow}>
                  <View style={styles.heroCountPill}>
                    <View style={[styles.dot, { backgroundColor: '#10B981' }]} />
                    <Text style={styles.heroCountText}>
                      {t('paymentHistory.statusApproved')}: {summary.approved_count}
                    </Text>
                  </View>
                  <View style={styles.heroCountPill}>
                    <View style={[styles.dot, { backgroundColor: '#F59E0B' }]} />
                    <Text style={styles.heroCountText}>
                      {t('paymentHistory.statusPending')}: {summary.pending_count}
                    </Text>
                  </View>
                  {summary.rejected_count > 0 && (
                    <View style={styles.heroCountPill}>
                      <View style={[styles.dot, { backgroundColor: '#EF4444' }]} />
                      <Text style={styles.heroCountText}>
                        {t('paymentHistory.statusRejected')}: {summary.rejected_count}
                      </Text>
                    </View>
                  )}
                </View>
              </LinearGradient>

              <View style={styles.filterRow}>
                {(
                  [
                    { key: 'all', label: t('paymentHistory.filterAll') },
                    { key: 'approved', label: t('paymentHistory.statusApproved') },
                    { key: 'pending', label: t('paymentHistory.statusPending') },
                    { key: 'rejected', label: t('paymentHistory.statusRejected') },
                  ] as const
                ).map((tab) => {
                  const active = filter === tab.key;
                  return (
                    <TouchableOpacity
                      key={tab.key}
                      style={[styles.filterBtn, active && styles.filterBtnActive]}
                      onPress={() => setFilter(tab.key)}
                      activeOpacity={0.82}
                    >
                      <Text
                        style={[
                          styles.filterBtnText,
                          active && styles.filterBtnTextActive,
                        ]}
                        numberOfLines={1}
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
              <Text style={styles.emptyText}>{t('paymentHistory.empty')}</Text>
              <TouchableOpacity
                style={styles.retryBtn}
                onPress={() => router.push('/top-up')}
                activeOpacity={0.85}
              >
                <Text style={styles.retryText}>+ {t('profile.topUp')}</Text>
              </TouchableOpacity>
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
      borderBottomWidth: 1,
      borderBottomColor: colors.divider,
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
      borderRadius: radius.xl,
      padding: spacing.lg,
      marginBottom: spacing.md,
      gap: spacing.md,
    },
    heroTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
    },
    heroLabel: { ...typography.caption, color: 'rgba(255,255,255,0.75)' },
    heroValue: { ...typography.h2, color: '#F5B800', marginTop: 4, fontWeight: '900' },
    topUpBtn: {
      backgroundColor: '#F5B800',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      borderRadius: radius.pill,
    },
    topUpBtnText: { ...typography.bodyBold, color: '#0F172A', fontSize: 13 },
    heroCountsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      paddingTop: spacing.xs,
      borderTopWidth: 1,
      borderTopColor: 'rgba(255,255,255,0.12)',
    },
    heroCountPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: 'rgba(255,255,255,0.1)',
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.md,
    },
    dot: { width: 7, height: 7, borderRadius: 4 },
    heroCountText: {
      ...typography.small,
      color: 'rgba(255,255,255,0.9)',
      fontWeight: '700',
    },
    filterRow: {
      flexDirection: 'row',
      gap: 6,
      marginBottom: spacing.md,
    },
    filterBtn: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: 9,
      paddingHorizontal: 4,
      borderRadius: radius.md,
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.divider,
    },
    filterBtnActive: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    filterBtnText: {
      fontSize: 12,
      color: colors.textSecondary,
      fontWeight: '700',
    },
    filterBtnTextActive: {
      color: colors.textOnPrimary,
    },
    card: {
      backgroundColor: colors.background,
      borderRadius: radius.lg,
      padding: spacing.md,
      marginBottom: spacing.sm,
      borderWidth: 1,
      borderColor: colors.divider,
      gap: spacing.sm,
    },
    cardTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    iconWrap: {
      width: 42,
      height: 42,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cardMiddle: { flex: 1 },
    providerTitle: { ...typography.bodyBold, color: colors.text, fontSize: 14 },
    dateText: { ...typography.small, color: colors.textMuted, marginTop: 2 },
    amountCol: { alignItems: 'flex-end' },
    amountText: { ...typography.bodyBold, fontSize: 15, fontWeight: '800' },
    bonusText: {
      ...typography.small,
      color: colors.success,
      fontWeight: '700',
      marginTop: 2,
    },
    cardBottomRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingTop: spacing.xs,
      borderTopWidth: 1,
      borderTopColor: colors.divider,
      gap: 8,
    },
    statusBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: radius.sm,
    },
    statusBadgeText: {
      fontSize: 12,
      fontWeight: '800',
    },
    processedText: {
      ...typography.small,
      color: colors.textMuted,
      flexShrink: 1,
      textAlign: 'right',
    },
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
