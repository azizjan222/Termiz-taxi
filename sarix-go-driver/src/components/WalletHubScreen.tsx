import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  FlatList,
  TouchableOpacity,
  Alert,
  Linking,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  Clipboard,
  Image,
  ActivityIndicator,
  RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { useTranslation } from 'react-i18next';

import { Icon, IconText, type IconName } from './Icon';
import { Button } from './Button';
import {
  listMethods,
  createAtmosPayment,
  verifyAtmosPayment,
  submitTopupScreenshot,
  listMyPayments,
  type PaymentMethod,
  type DriverPaymentItem,
  type DriverPaymentsSummary,
} from '../api/payments';
import {
  getBalanceHistory,
  MIN_BALANCE_FALLBACK,
  type BalanceLedgerItem,
  type DriverOrder,
} from '../api/driver';
import { describeApiError, formatAmount } from '../api/errors';
import { useDriverStore } from '../store/driver';
import { useRealtimeStore } from '../store/realtime';
import { useThemeStore } from '../store/theme';
import { typography, spacing, radius } from '../theme';
import type { ThemeColors } from '../theme/colors-themed';

export type WalletHubTab = 'topup' | 'payments' | 'ledger';
type PaymentStatusFilter = 'all' | 'approved' | 'pending' | 'rejected';
type LedgerFilter = 'all' | 'in' | 'out';

const PRESET_AMOUNTS = [10000, 20000, 50000, 100000];
const MIN_AMOUNT = 1000;
const MAX_AMOUNT = 5_000_000;

const METHOD_ICONS: Record<PaymentMethod['id'], IconName> = {
  card: 'card',
  atmos: 'wallet',
};

const METHOD_COLORS: Record<PaymentMethod['id'], string> = {
  card: '#2563EB',
  atmos: '#6C3CE9',
};

interface QuickPayApp {
  id: 'click' | 'payme' | 'uzum';
  label: string;
  accent: string;
  launchUrls: readonly string[];
}

const QUICK_PAY_APPS: readonly QuickPayApp[] = [
  {
    id: 'click',
    label: 'Click',
    accent: '#00AEEF',
    launchUrls: [
      'clickuz://',
      'market://details?id=air.com.ssdsoftwaresolutions.clickuz',
      'https://play.google.com/store/apps/details?id=air.com.ssdsoftwaresolutions.clickuz',
    ],
  },
  {
    id: 'payme',
    label: 'Payme',
    accent: '#00B6B6',
    launchUrls: [
      'payme://',
      'https://payme.uz/openapp',
      'market://details?id=uz.dida.payme',
      'https://play.google.com/store/apps/details?id=uz.dida.payme',
    ],
  },
  {
    id: 'uzum',
    label: 'Uzum Bank',
    accent: '#7000FF',
    launchUrls: [
      'uzumbank://',
      'apelsin://',
      'https://uzumbank.uz/goto',
      'market://details?id=uz.kapitalbank.android',
      'https://play.google.com/store/apps/details?id=uz.kapitalbank.android',
    ],
  },
];

function formatCardNumberDisplay(raw?: string | null): string {
  if (!raw) return '—';
  const digits = raw.replace(/\s+/g, '');
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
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

interface WalletHubScreenProps {
  initialTab?: WalletHubTab;
}

export function WalletHubScreen({ initialTab = 'topup' }: WalletHubScreenProps) {
  const { t } = useTranslation();
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => createStyles(colors), [colors]);
  const driver = useDriverStore((s) => s.driver);
  const loadDriver = useDriverStore((s) => s.loadDriver);

  const [activeTab, setActiveTab] = useState<WalletHubTab>(initialTab);

  // --- Top-up state ---
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [methodsLoading, setMethodsLoading] = useState(true);
  const [methodsError, setMethodsError] = useState(false);
  const [selectedMethod, setSelectedMethod] = useState<string>('card');
  const [amount, setAmount] = useState<number>(0);
  const [customAmount, setCustomAmount] = useState<string>('');
  const [atmosLoading, setAtmosLoading] = useState(false);
  const [screenshot, setScreenshot] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [copiedToast, setCopiedToast] = useState(false);

  // --- Payments history state ---
  const [payments, setPayments] = useState<DriverPaymentItem[]>([]);
  const [paymentsSummary, setPaymentsSummary] = useState<DriverPaymentsSummary>({
    total_approved_amount: 0,
    approved_count: 0,
    pending_count: 0,
    rejected_count: 0,
  });
  const [paymentFilter, setPaymentFilter] = useState<PaymentStatusFilter>('all');
  const [paymentsLoading, setPaymentsLoading] = useState(false);
  const [paymentsRefreshing, setPaymentsRefreshing] = useState(false);
  const [paymentsFailed, setPaymentsFailed] = useState(false);

  // --- Balance ledger state ---
  const [ledgerBalance, setLedgerBalance] = useState<number | null>(null);
  const [transactions, setTransactions] = useState<BalanceLedgerItem[]>([]);
  const [fallbackOrders, setFallbackOrders] = useState<DriverOrder[]>([]);
  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilter>('all');
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerRefreshing, setLedgerRefreshing] = useState(false);
  const [ledgerFailed, setLedgerFailed] = useState(false);

  const aliveRef = useRef(true);
  const focusedRef = useRef(true);
  const userPickedMethodRef = useRef(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef(false);
  const lastAtmosPaymentIdRef = useRef<number | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      focusedRef.current = false;
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const fetchMethods = useCallback(async () => {
    setMethodsLoading(true);
    try {
      const rawList = await listMethods();
      if (!aliveRef.current) return;
      const list = rawList.filter((m) => (m.id as string) !== 'click' && (m.id as string) !== 'payme');
      setMethods(list);
      setMethodsError(false);
      if (!userPickedMethodRef.current) {
        const preferred =
          list.find((m) => m.id === 'card' && !m.disabled) ||
          list.find((m) => !m.disabled);
        if (preferred) {
          setSelectedMethod(preferred.id);
        }
      }
    } catch {
      if (!aliveRef.current) return;
      setMethods([]);
      setMethodsError(true);
    } finally {
      if (aliveRef.current) setMethodsLoading(false);
    }
  }, []);

  const paymentsLoadedRef = useRef(false);
  const ledgerLoadedRef = useRef(false);

  const loadPayments = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setPaymentsLoading(true);
    try {
      const data = await listMyPayments();
      if (!aliveRef.current) return;
      setPayments(Array.isArray(data.payments) ? data.payments : []);
      if (data.summary) setPaymentsSummary(data.summary);
      paymentsLoadedRef.current = true;
      setPaymentsFailed(false);
    } catch {
      if (aliveRef.current) setPaymentsFailed(true);
    } finally {
      if (aliveRef.current) {
        setPaymentsLoading(false);
        setPaymentsRefreshing(false);
      }
    }
  }, []);

  const loadLedger = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setLedgerLoading(true);
    try {
      const data = await getBalanceHistory();
      if (!aliveRef.current) return;
      setLedgerBalance(data.balance ?? 0);
      setTransactions(Array.isArray(data.transactions) ? data.transactions : []);
      setFallbackOrders(Array.isArray(data.orders) ? data.orders : []);
      ledgerLoadedRef.current = true;
      setLedgerFailed(false);
    } catch {
      if (aliveRef.current) setLedgerFailed(true);
    } finally {
      if (aliveRef.current) {
        setLedgerLoading(false);
        setLedgerRefreshing(false);
      }
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      const pendingAtmosId = lastAtmosPaymentIdRef.current;
      if (pendingAtmosId) {
        verifyAtmosPayment(pendingAtmosId)
          .then((res) => {
            if (res.status === 'approved' || res.status === 'rejected' || res.status === 'cancelled') {
              lastAtmosPaymentIdRef.current = null;
            }
            if (res.status === 'approved' && focusedRef.current) {
              Alert.alert(
                t('topUp.autoApprovedTitle'),
                t('topUp.autoApprovedBody', { amount: formatAmount(res.amount) })
              );
            }
          })
          .catch(() => {})
          .finally(() => {
            loadDriver();
            loadPayments(true);
            loadLedger(true);
          });
      } else {
        loadDriver();
      }
      fetchMethods();
      loadPayments(paymentsLoadedRef.current);
      loadLedger(ledgerLoadedRef.current);
      return () => {
        focusedRef.current = false;
      };
    }, [fetchMethods, loadDriver, loadLedger, loadPayments, t])
  );

  // Realtime refresh when balance changes (top-up approved, commission deducted/refunded).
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
      loadDriver();
      loadPayments(true);
      loadLedger(true);
    }
  }, [lastEvent, loadDriver, loadLedger, loadPayments]);

  const cardMethod = methods.find((m) => m.id === 'card');
  const cardReady = Boolean(cardMethod?.card_number);
  const minBalance = driver?.min_balance ?? MIN_BALANCE_FALLBACK;
  const currentBalance = driver?.balance ?? ledgerBalance ?? 0;

  const getActualAmount = (): number => {
    if (customAmount) {
      const n = parseInt(customAmount.replace(/\s/g, ''), 10);
      return isNaN(n) ? 0 : n;
    }
    return amount;
  };

  const triggerCopiedIndicator = () => {
    setCopiedToast(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      if (aliveRef.current) setCopiedToast(false);
      copyTimerRef.current = null;
    }, 2600);
  };

  const copyCard = async () => {
    if (!cardMethod?.card_number) {
      Alert.alert(t('topUp.noCardTitle'), t('topUp.noCardBody'));
      return;
    }
    try {
      Clipboard?.setString?.(cardMethod.card_number);
    } catch {}
    triggerCopiedIndicator();
  };

  const openQuickPayApp = async (app: QuickPayApp) => {
    if (!cardMethod?.card_number) {
      Alert.alert(t('topUp.noCardTitle'), t('topUp.noCardBody'));
      return;
    }
    try {
      Clipboard?.setString?.(cardMethod.card_number);
    } catch {}
    triggerCopiedIndicator();

    for (const url of app.launchUrls) {
      try {
        await Linking.openURL(url);
        return;
      } catch {
        // Try next scheme / fallback
      }
    }

    if (focusedRef.current) {
      Alert.alert(t('topUp.openBankHint'), formatCardNumberDisplay(cardMethod.card_number));
    }
  };

  const pickScreenshot = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.8,
        allowsEditing: false,
      });
      if (!result.canceled && result.assets && result.assets.length > 0) {
        setScreenshot(result.assets[0].uri);
      }
    } catch (e: any) {
      const reason = e?.message || String(e);
      Alert.alert(t('topUp.errImagePick'), reason);
    }
  };

  const submitCardReceipt = async () => {
    if (!cardReady) {
      Alert.alert(t('topUp.noCardTitle'), t('topUp.noCardBody'));
      return;
    }
    if (!screenshot) {
      Alert.alert(t('topUp.needScreenshot'), t('topUp.needScreenshotBody'));
      return;
    }
    const shotUri = screenshot;
    setSubmitting(true);
    try {
      const res = await submitTopupScreenshot(shotUri);
      await Promise.all([loadDriver(), loadPayments(true), loadLedger(true)]);
      if (aliveRef.current) setScreenshot(null);
      if (!focusedRef.current) return;

      const detected =
        typeof res.detected_amount === 'number' && res.detected_amount > 0
          ? res.detected_amount
          : res.amount > 0
          ? res.amount
          : null;

      if (res.status === 'approved' || res.auto_approved) {
        Alert.alert(
          t('topUp.autoApprovedTitle'),
          t('topUp.autoApprovedBody', { amount: formatAmount(res.amount) }),
          [
            { text: t('walletHub.tabPayments'), onPress: () => setActiveTab('payments') },
            { text: t('common.ok') },
          ]
        );
      } else {
        const body = detected
          ? t('topUp.sentDetectedBody', { amount: formatAmount(detected) })
          : t('topUp.sentPendingBody');
        Alert.alert(
          t('topUp.sentTitle'),
          body,
          [
            { text: t('walletHub.tabPayments'), onPress: () => setActiveTab('payments') },
            { text: t('common.ok') },
          ]
        );
      }
    } catch (e: any) {
      if (!focusedRef.current) return;
      Alert.alert(t('common.error'), describeApiError(e, t));
    } finally {
      if (aliveRef.current) setSubmitting(false);
    }
  };

  const handleTopUp = async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      if (selectedMethod === 'card') {
        await submitCardReceipt();
        return;
      }

      const amt = getActualAmount();
      if (amt < MIN_AMOUNT) {
        Alert.alert(
          t('common.error'),
          t('topUp.errMinAmount', { amount: formatAmount(MIN_AMOUNT) })
        );
        return;
      }
      if (amt > MAX_AMOUNT) {
        Alert.alert(
          t('common.error'),
          t('topUp.errMaxAmount', { amount: formatAmount(MAX_AMOUNT) })
        );
        return;
      }

      setAtmosLoading(true);
      try {
        if (selectedMethod !== 'atmos') return;
        const result = await createAtmosPayment(amt);
        lastAtmosPaymentIdRef.current = result.payment_id;
        const isSafePaymentUrl = typeof result.url === 'string' && /^https?:\/\//i.test(result.url);
        const supported = isSafePaymentUrl && (await Linking.canOpenURL(result.url));
        if (supported) {
          await Linking.openURL(result.url);
          if (!focusedRef.current) return;
          Alert.alert(t('topUp.providerOpened'), t('topUp.providerOpenedBody'));
        } else {
          Alert.alert(t('common.error'), t('topUp.errBrowser'));
        }
      } catch (e: any) {
        if (!focusedRef.current) return;
        Alert.alert(t('common.error'), describeApiError(e, t));
      } finally {
        if (aliveRef.current) setAtmosLoading(false);
      }
    } finally {
      inFlightRef.current = false;
    }
  };

  const handleHeaderRefresh = () => {
    loadDriver();
    if (activeTab === 'topup') {
      fetchMethods();
    } else if (activeTab === 'payments') {
      setPaymentsRefreshing(true);
      loadPayments(true);
    } else {
      setLedgerRefreshing(true);
      loadLedger(true);
    }
  };

  // --- Filtered lists ---
  const filteredPayments = useMemo(() => {
    if (paymentFilter === 'approved') return payments.filter((p) => p.status === 'approved');
    if (paymentFilter === 'pending') {
      return payments.filter((p) => p.status === 'pending' || p.status === 'processing');
    }
    if (paymentFilter === 'rejected') {
      return payments.filter((p) => p.status === 'rejected' || p.status === 'cancelled');
    }
    return payments;
  }, [payments, paymentFilter]);

  const allLedgerItems: BalanceLedgerItem[] = useMemo(() => {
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

  const filteredLedger = useMemo(() => {
    if (ledgerFilter === 'in') return allLedgerItems.filter((item) => item.amount > 0);
    if (ledgerFilter === 'out') return allLedgerItems.filter((item) => item.amount < 0);
    return allLedgerItems;
  }, [allLedgerItems, ledgerFilter]);

  const getPaymentStatusMeta = (status: string) => {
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

  const renderMethod = (method: PaymentMethod) => {
    const isSelected = selectedMethod === method.id;
    const methodColor = METHOD_COLORS[method.id] ?? colors.primary;
    return (
      <TouchableOpacity
        key={method.id}
        style={[
          styles.methodCard,
          isSelected && styles.methodCardSelected,
          method.disabled && styles.methodCardDisabled,
        ]}
        onPress={() => {
          if (method.disabled) return;
          userPickedMethodRef.current = true;
          setSelectedMethod(method.id);
        }}
        activeOpacity={0.85}
        disabled={method.disabled}
        accessibilityRole="button"
        accessibilityLabel={method.name}
        accessibilityState={{ selected: isSelected, disabled: Boolean(method.disabled) }}
      >
        <View style={[styles.methodIcon, isSelected && styles.methodIconSelected]}>
          <Icon
            name={METHOD_ICONS[method.id] ?? 'card'}
            size={20}
            color={isSelected ? colors.primary : methodColor}
          />
        </View>
        <View style={styles.methodInfo}>
          <View style={styles.methodNameRow}>
            <Text style={styles.methodName} numberOfLines={1}>
              {method.name}
              {method.disabled && ` ${t('topUp.comingSoon')}`}
            </Text>
            {method.instant && !method.disabled && (
              <View style={styles.instantBadge}>
                <Icon name="payout" size={11} color="#047857" />
                <Text style={styles.instantBadgeText}>{t('topUp.instantBadge')}</Text>
              </View>
            )}
          </View>
          <Text style={styles.methodDesc} numberOfLines={2}>
            {method.description}
          </Text>
        </View>
        <View style={[styles.radio, isSelected && styles.radioSelected]}>
          {isSelected && <View style={styles.radioInner} />}
        </View>
      </TouchableOpacity>
    );
  };

  const renderPaymentItem = ({ item }: { item: DriverPaymentItem }) => {
    const meta = getPaymentStatusMeta(item.status);
    const totalCredited = item.amount + (item.bonus_amount || 0);
    const hasAmount = item.amount > 0;
    return (
      <View style={styles.listCard}>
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
                  color: !hasAmount
                    ? '#D97706'
                    : item.status === 'approved'
                    ? colors.success
                    : item.status === 'rejected' || item.status === 'cancelled'
                    ? colors.textMuted
                    : colors.text,
                },
              ]}
            >
              {!hasAmount
                ? t('paymentHistory.amountPending')
                : `${item.status === 'approved' ? '+' : ''}${formatAmount(item.amount)} ${t('more.currency')}`}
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
            <Text style={[styles.statusBadgeText, { color: meta.color }]}>{meta.label}</Text>
          </View>
          {item.processed_at ? (
            <Text style={styles.processedText}>
              {t('paymentHistory.processedAt', { time: formatDateTime(item.processed_at) })}
            </Text>
          ) : item.status === 'approved' && item.bonus_amount > 0 ? (
            <Text style={styles.processedText}>
              {t('paymentHistory.totalLabel', { amount: formatAmount(totalCredited) })}
            </Text>
          ) : null}
        </View>
      </View>
    );
  };

  const renderLedgerItem = ({ item }: { item: BalanceLedgerItem }) => {
    const isCredit = item.amount > 0;
    const refLabel =
      item.reference_type === 'order' && item.reference_id ? `#${item.reference_id}` : null;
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
          <Text style={[styles.txAmount, { color: isCredit ? colors.success : colors.error }]}>
            {isCredit ? '+' : ''}
            {formatAmount(item.amount)} {t('more.currency')}
          </Text>
          {transactions.length > 0 && (
            <Text style={styles.txBalanceAfter}>
              {t('balanceHistory.balanceAfter', { amount: formatAmount(item.balance_after) })}
            </Text>
          )}
        </View>
      </View>
    );
  };

  const busy = submitting || atmosLoading;

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {/* Unified Header */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.headerBtn}
          disabled={busy}
        >
          <Icon name="back" size={24} color={busy ? colors.textMuted : colors.primary} />
        </TouchableOpacity>
        <Text style={styles.title}>{t('walletHub.title')}</Text>
        <TouchableOpacity
          onPress={handleHeaderRefresh}
          style={styles.headerBtn}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={t('common.retry')}
        >
          <Icon name="refresh" size={21} color={busy ? colors.textMuted : colors.primary} />
        </TouchableOpacity>
      </View>

      {/* Shared Balance Card + 3-Tab Switcher */}
      <View style={styles.topBand}>
        <View style={styles.balanceCard}>
          <View style={styles.balanceTopRow}>
            <View style={styles.balanceIconWrap}>
              <Icon name="money" size={22} color="#F5B800" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.balanceLabel}>{t('topUp.currentBalance')}</Text>
              <Text style={styles.balanceValue}>
                {formatAmount(currentBalance)} {t('more.currency')}
              </Text>
            </View>
          </View>
          {currentBalance < minBalance && (
            <View style={styles.balanceWarningWrap}>
              <Text style={styles.balanceWarning}>
                {t('topUp.minBalanceHint', { min: formatAmount(minBalance) })}
              </Text>
            </View>
          )}
        </View>

        <View style={styles.tabBar}>
          {(
            [
              { key: 'topup', label: t('walletHub.tabTopUp') },
              { key: 'payments', label: t('walletHub.tabPayments') },
              { key: 'ledger', label: t('walletHub.tabLedger') },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.key;
            return (
              <TouchableOpacity
                key={tab.key}
                style={[styles.tabBtn, active && styles.tabBtnActive]}
                onPress={() => setActiveTab(tab.key)}
                activeOpacity={0.85}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
              >
                <Text
                  style={[styles.tabBtnText, active && styles.tabBtnTextActive]}
                  numberOfLines={1}
                >
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {/* TAB 1: TOP-UP (Screenshot-only for card transfers — NO top amount input!) */}
      {activeTab === 'topup' && (
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <ScrollView
            contentContainerStyle={styles.scroll}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {/* Payment methods selector (shown when Atmos or multiple methods exist) */}
            {(methods.length > 1 || methodsLoading || methodsError) && (
              <View style={styles.sectionCard}>
                <Text style={styles.sectionTitle}>{t('topUp.paymentType')}</Text>
                {methodsLoading && methods.length === 0 ? (
                  <Text style={styles.methodsNotice}>{t('topUp.loadingMethods')}</Text>
                ) : methodsError ? (
                  <View style={styles.methodsErrorBox}>
                    <Text style={styles.methodsErrorText}>{t('topUp.errMethodsLoad')}</Text>
                    <TouchableOpacity onPress={fetchMethods} disabled={methodsLoading}>
                      <Text style={styles.methodsRetry}>{t('common.retry')}</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View style={styles.methods}>{methods.map(renderMethod)}</View>
                )}
              </View>
            )}

            {/* Amount picker is ONLY shown for instant gateway methods (Atmos), NOT for card receipts */}
            {selectedMethod === 'atmos' && (
              <View style={styles.sectionCard}>
                <Text style={styles.sectionTitle}>{t('topUp.amount')}</Text>
                <View style={styles.amountsGrid}>
                  {PRESET_AMOUNTS.map((a) => {
                    const selected = amount === a && !customAmount;
                    return (
                      <TouchableOpacity
                        key={a}
                        style={[styles.amountChip, selected && styles.amountChipSelected]}
                        onPress={() => {
                          setAmount(a);
                          setCustomAmount('');
                        }}
                        activeOpacity={0.85}
                      >
                        <Text
                          style={[styles.amountChipText, selected && styles.amountChipTextSelected]}
                        >
                          {formatAmount(a)}
                        </Text>
                        <Text
                          style={[styles.amountChipSub, selected && styles.amountChipSubSelected]}
                        >
                          {t('more.currency')}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                <View
                  style={[
                    styles.customInputWrap,
                    Boolean(customAmount) && styles.customInputWrapActive,
                  ]}
                >
                  <TextInput
                    style={styles.customAmountInput}
                    placeholder={t('topUp.amountPlaceholder')}
                    placeholderTextColor={colors.textMuted}
                    keyboardType="number-pad"
                    value={customAmount}
                    maxLength={String(MAX_AMOUNT).length}
                    onChangeText={(text) => {
                      const cleaned = text.replace(/[^\d]/g, '');
                      setCustomAmount(cleaned);
                      if (cleaned) setAmount(0);
                    }}
                  />
                  <Text style={styles.customInputCurrency}>{t('more.currency')}</Text>
                </View>
              </View>
            )}

            {/* Card screenshot-only flow */}
            {selectedMethod === 'card' && (
              <View style={styles.sectionCard}>
                <Text style={styles.sectionTitle}>{t('topUp.step1')}</Text>
                <TouchableOpacity
                  style={styles.cardNumberBox}
                  onPress={copyCard}
                  activeOpacity={0.85}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.cardNumberLabel}>{t('topUp.cardNumber')}</Text>
                    <Text
                      style={styles.cardNumberValue}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.78}
                    >
                      {formatCardNumberDisplay(cardMethod?.card_number)}
                    </Text>
                    {!!cardMethod?.card_holder && (
                      <Text style={styles.cardHolder}>{cardMethod.card_holder}</Text>
                    )}
                  </View>
                  <View style={[styles.copyBadge, copiedToast && styles.copyBadgeCopied]}>
                    <IconText
                      name={copiedToast ? 'check' : 'document'}
                      size={14}
                      color={copiedToast ? '#047857' : colors.primary}
                      textStyle={[styles.copyBtn, copiedToast && styles.copyBtnCopied]}
                    >
                      {copiedToast ? t('topUp.copiedShort') : t('topUp.copy')}
                    </IconText>
                  </View>
                </TouchableOpacity>

                {cardReady && (
                  <View style={styles.quickPayWrap}>
                    <Text style={styles.quickPayHint}>{t('topUp.quickPayHint')}</Text>
                    <View style={styles.quickPayRow}>
                      {QUICK_PAY_APPS.map((bank) => (
                        <TouchableOpacity
                          key={bank.id}
                          style={styles.quickPayBtn}
                          onPress={() => openQuickPayApp(bank)}
                          activeOpacity={0.85}
                        >
                          <View style={[styles.quickPayDot, { backgroundColor: bank.accent }]} />
                          <Text style={styles.quickPayLabel} numberOfLines={1}>
                            {bank.label}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </View>
                )}

                {!cardReady && !methodsLoading && (
                  <View style={styles.noCardBox}>
                    <Text style={styles.noCardTitle}>{t('topUp.noCardTitle')}</Text>
                    <Text style={styles.noCardBody}>{t('topUp.noCardBody')}</Text>
                    <TouchableOpacity onPress={fetchMethods}>
                      <Text style={styles.methodsRetry}>{t('common.retry')}</Text>
                    </TouchableOpacity>
                  </View>
                )}

                <View style={styles.stepDivider} />

                <Text style={styles.sectionTitle}>{t('topUp.step2')}</Text>
                <Text style={styles.cardHint}>{t('topUp.autoDetectHint')}</Text>

                {screenshot ? (
                  <View style={styles.screenshotPreviewWrap}>
                    <Image source={{ uri: screenshot }} style={styles.screenshotPreview} />
                    <TouchableOpacity
                      style={styles.changeShotBtn}
                      onPress={pickScreenshot}
                      disabled={submitting}
                      activeOpacity={0.85}
                    >
                      <Icon name="camera" size={16} color={colors.primary} />
                      <Text style={styles.changeShotText}>{t('topUp.pickAnotherImage')}</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <TouchableOpacity
                    style={styles.uploadBtn}
                    onPress={pickScreenshot}
                    disabled={submitting}
                    activeOpacity={0.85}
                  >
                    <View style={styles.uploadIconCircle}>
                      <Icon name="camera" size={24} color={colors.primary} />
                    </View>
                    <Text style={styles.uploadText}>{t('topUp.uploadScreenshot')}</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
          </ScrollView>

          {/* Footer CTA */}
          <View style={styles.footer}>
            {selectedMethod === 'atmos' && (
              <View style={styles.footerInfo}>
                <Text style={styles.footerLabel}>{t('topUp.payable')}</Text>
                <Text style={styles.footerAmount}>
                  {formatAmount(getActualAmount())} {t('more.currency')}
                </Text>
              </View>
            )}
            <Button
              title={
                selectedMethod === 'card'
                  ? submitting
                    ? t('topUp.sending')
                    : t('topUp.sendReceipt')
                  : atmosLoading
                  ? '...'
                  : t('topUp.pay')
              }
              onPress={handleTopUp}
              loading={busy}
              disabled={
                selectedMethod === 'card'
                  ? submitting || !screenshot || !cardReady
                  : getActualAmount() < MIN_AMOUNT || getActualAmount() > MAX_AMOUNT || atmosLoading
              }
              variant="primary"
              fullWidth={selectedMethod === 'card'}
              style={selectedMethod === 'atmos' ? { flex: 1, marginLeft: spacing.md } : undefined}
            />
          </View>
        </KeyboardAvoidingView>
      )}

      {/* TAB 2: PAYMENT HISTORY (To'lovlar tarixi) */}
      {activeTab === 'payments' &&
        (paymentsLoading && payments.length === 0 ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        ) : paymentsFailed && payments.length === 0 ? (
          <View style={styles.center}>
            <Icon name="warning" size={44} color={colors.textMuted} />
            <Text style={styles.emptyText}>{t('paymentHistory.loadFailed')}</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={() => loadPayments()}>
              <Text style={styles.retryText}>{t('common.retry')}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <FlatList
            data={filteredPayments}
            keyExtractor={(item) => String(item.id)}
            renderItem={renderPaymentItem}
            contentContainerStyle={styles.list}
            showsVerticalScrollIndicator={false}
            refreshControl={
              <RefreshControl
                refreshing={paymentsRefreshing}
                onRefresh={() => {
                  setPaymentsRefreshing(true);
                  loadPayments(true);
                }}
                tintColor={colors.primary}
              />
            }
            ListHeaderComponent={
              <View>
                <View style={styles.summaryStrip}>
                  <View style={styles.summaryMetric}>
                    <Text style={styles.summaryLabel}>{t('paymentHistory.totalApproved')}</Text>
                    <Text style={styles.summaryValue}>
                      {formatAmount(paymentsSummary.total_approved_amount)} {t('more.currency')}
                    </Text>
                  </View>
                  <View style={styles.summaryPills}>
                    <View style={styles.miniPill}>
                      <View style={[styles.dot, { backgroundColor: '#10B981' }]} />
                      <Text style={styles.miniPillText}>{paymentsSummary.approved_count}</Text>
                    </View>
                    <View style={styles.miniPill}>
                      <View style={[styles.dot, { backgroundColor: '#F59E0B' }]} />
                      <Text style={styles.miniPillText}>{paymentsSummary.pending_count}</Text>
                    </View>
                    {paymentsSummary.rejected_count > 0 && (
                      <View style={styles.miniPill}>
                        <View style={[styles.dot, { backgroundColor: '#EF4444' }]} />
                        <Text style={styles.miniPillText}>{paymentsSummary.rejected_count}</Text>
                      </View>
                    )}
                  </View>
                </View>

                <View style={styles.filterRow}>
                  {(
                    [
                      { key: 'all', label: t('paymentHistory.filterAll') },
                      { key: 'approved', label: t('paymentHistory.statusApproved') },
                      { key: 'pending', label: t('paymentHistory.statusPending') },
                      { key: 'rejected', label: t('paymentHistory.statusRejected') },
                    ] as const
                  ).map((tab) => {
                    const active = paymentFilter === tab.key;
                    return (
                      <TouchableOpacity
                        key={tab.key}
                        style={[styles.filterBtn, active && styles.filterBtnActive]}
                        onPress={() => setPaymentFilter(tab.key)}
                        activeOpacity={0.82}
                      >
                        <Text
                          style={[styles.filterBtnText, active && styles.filterBtnTextActive]}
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
                <Icon name="inboxEmpty" size={44} color={colors.textMuted} />
                <Text style={styles.emptyText}>{t('paymentHistory.empty')}</Text>
                <TouchableOpacity
                  style={styles.retryBtn}
                  onPress={() => setActiveTab('topup')}
                  activeOpacity={0.85}
                >
                  <Text style={styles.retryText}>+ {t('profile.topUp')}</Text>
                </TouchableOpacity>
              </View>
            }
          />
        ))}

      {/* TAB 3: BALANCE LEDGER (Balans tarixi) */}
      {activeTab === 'ledger' &&
        (ledgerLoading && allLedgerItems.length === 0 ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        ) : ledgerFailed && allLedgerItems.length === 0 ? (
          <View style={styles.center}>
            <Icon name="warning" size={44} color={colors.textMuted} />
            <Text style={styles.emptyText}>{t('balanceHistory.loadFailed')}</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={() => loadLedger()}>
              <Text style={styles.retryText}>{t('common.retry')}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <FlatList
            data={filteredLedger}
            keyExtractor={(item, idx) => `${item.id}-${idx}`}
            renderItem={renderLedgerItem}
            contentContainerStyle={styles.list}
            showsVerticalScrollIndicator={false}
            refreshControl={
              <RefreshControl
                refreshing={ledgerRefreshing}
                onRefresh={() => {
                  setLedgerRefreshing(true);
                  loadLedger(true);
                }}
                tintColor={colors.primary}
              />
            }
            ListHeaderComponent={
              <View style={styles.filterRow}>
                {(
                  [
                    { key: 'all', label: t('balanceHistory.filterAll') },
                    { key: 'in', label: t('balanceHistory.filterIn') },
                    { key: 'out', label: t('balanceHistory.filterOut') },
                  ] as const
                ).map((tab) => {
                  const active = ledgerFilter === tab.key;
                  return (
                    <TouchableOpacity
                      key={tab.key}
                      style={[styles.filterBtn, active && styles.filterBtnActive]}
                      onPress={() => setLedgerFilter(tab.key)}
                      activeOpacity={0.82}
                    >
                      <Text
                        style={[styles.filterBtnText, active && styles.filterBtnTextActive]}
                        numberOfLines={1}
                      >
                        {tab.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            }
            ListEmptyComponent={
              <View style={styles.emptyBox}>
                <Icon name="inboxEmpty" size={44} color={colors.textMuted} />
                <Text style={styles.emptyText}>{t('balanceHistory.empty')}</Text>
              </View>
            }
          />
        ))}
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
      backgroundColor: colors.white,
      borderBottomWidth: 1,
      borderBottomColor: colors.divider,
    },
    headerBtn: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    title: { ...typography.h3, color: colors.text, fontWeight: '800' },
    topBand: {
      paddingHorizontal: spacing.md,
      paddingTop: spacing.md,
      paddingBottom: spacing.xs,
      gap: spacing.sm + 2,
    },
    balanceCard: {
      backgroundColor: '#0E172A',
      borderRadius: radius.xl,
      padding: spacing.md + 2,
      shadowColor: '#0E172A',
      shadowOpacity: 0.16,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 5 },
      elevation: 4,
    },
    balanceTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
    },
    balanceIconWrap: {
      width: 44,
      height: 44,
      borderRadius: 13,
      backgroundColor: 'rgba(245, 184, 0, 0.14)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    balanceLabel: {
      ...typography.caption,
      color: 'rgba(255,255,255,0.72)',
      fontWeight: '600',
    },
    balanceValue: {
      ...typography.h1,
      fontSize: 25,
      lineHeight: 30,
      color: '#F5B800',
      fontWeight: '900',
      marginTop: 2,
    },
    balanceWarningWrap: {
      marginTop: spacing.xs + 2,
      paddingTop: spacing.xs + 2,
      borderTopWidth: 1,
      borderTopColor: 'rgba(255,255,255,0.1)',
    },
    balanceWarning: {
      ...typography.small,
      color: '#F5B800',
      fontWeight: '600',
    },
    tabBar: {
      flexDirection: 'row',
      backgroundColor: colors.white,
      borderRadius: radius.lg,
      padding: 4,
      borderWidth: 1,
      borderColor: colors.divider,
      gap: 4,
    },
    tabBtn: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 9,
      paddingHorizontal: 6,
      borderRadius: radius.md,
    },
    tabBtnActive: {
      backgroundColor: colors.primary,
    },
    tabBtnText: {
      fontSize: 12.5,
      fontWeight: '700',
      color: colors.textSecondary,
    },
    tabBtnTextActive: {
      color: colors.textOnPrimary,
      fontWeight: '800',
    },
    scroll: {
      padding: spacing.md,
      paddingBottom: spacing.xl,
      gap: spacing.md,
    },
    list: {
      padding: spacing.md,
      paddingBottom: spacing.xxl,
    },
    center: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: spacing.xl,
    },
    sectionCard: {
      backgroundColor: colors.white,
      borderRadius: radius.xl,
      padding: spacing.md,
      borderWidth: 1,
      borderColor: colors.divider,
    },
    sectionTitle: {
      ...typography.bodyBold,
      color: colors.text,
      fontWeight: '800',
      marginBottom: spacing.sm,
    },
    amountsGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      rowGap: spacing.sm,
      marginBottom: spacing.sm,
    },
    amountChip: {
      width: '48.5%',
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'center',
      gap: 4,
      backgroundColor: colors.surface,
      paddingVertical: 12,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.lg,
      borderWidth: 1.5,
      borderColor: colors.border,
    },
    amountChipSelected: {
      borderColor: colors.primary,
      backgroundColor: colors.primary100,
    },
    amountChipText: { ...typography.h3, fontSize: 17, color: colors.text, fontWeight: '800' },
    amountChipTextSelected: { color: colors.primary },
    amountChipSub: { ...typography.small, color: colors.textSecondary, fontWeight: '600' },
    amountChipSubSelected: { color: colors.primary },
    customInputWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.surface,
      borderRadius: radius.lg,
      paddingHorizontal: spacing.md,
      borderWidth: 1.5,
      borderColor: colors.border,
    },
    customInputWrapActive: {
      borderColor: colors.primary,
      backgroundColor: colors.white,
    },
    customAmountInput: {
      flex: 1,
      paddingVertical: 12,
      ...typography.bodyBold,
      color: colors.text,
    },
    customInputCurrency: {
      ...typography.small,
      color: colors.textSecondary,
      fontWeight: '700',
      marginLeft: spacing.xs,
    },
    methods: { gap: spacing.sm },
    methodsNotice: {
      ...typography.small,
      color: colors.textSecondary,
      paddingVertical: spacing.md,
      textAlign: 'center',
    },
    methodsErrorBox: {
      backgroundColor: colors.surface,
      padding: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1.5,
      borderColor: colors.error,
      gap: spacing.xs,
    },
    methodsErrorText: { ...typography.small, color: colors.error },
    methodsRetry: {
      ...typography.small,
      color: colors.primary,
      fontWeight: '700',
      paddingVertical: spacing.xs,
    },
    noCardBox: {
      backgroundColor: colors.surface,
      padding: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1.5,
      borderColor: colors.error,
      marginTop: spacing.sm,
      gap: spacing.xs,
    },
    noCardTitle: { ...typography.small, color: colors.error, fontWeight: '700' },
    noCardBody: { ...typography.small, color: colors.textSecondary },
    methodCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.surface,
      padding: spacing.sm + 2,
      borderRadius: radius.lg,
      borderWidth: 1.5,
      borderColor: colors.border,
    },
    methodCardSelected: {
      borderColor: colors.primary,
      backgroundColor: colors.primary100,
    },
    methodCardDisabled: { opacity: 0.5 },
    methodIcon: {
      width: 40,
      height: 40,
      borderRadius: 11,
      backgroundColor: colors.white,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: spacing.sm + 2,
    },
    methodIconSelected: { backgroundColor: colors.white },
    methodInfo: { flex: 1, marginRight: spacing.sm },
    methodNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
    },
    methodName: { ...typography.bodyBold, color: colors.text, fontWeight: '800', flexShrink: 1 },
    instantBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      backgroundColor: '#D1FAE5',
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: radius.sm,
    },
    instantBadgeText: { fontSize: 11, fontWeight: '800', color: '#047857' },
    methodDesc: { ...typography.small, color: colors.textSecondary, marginTop: 2 },
    radio: {
      width: 22,
      height: 22,
      borderRadius: 11,
      borderWidth: 2,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.white,
    },
    radioSelected: { borderColor: colors.primary },
    radioInner: { width: 11, height: 11, borderRadius: 6, backgroundColor: colors.primary },
    stepDivider: {
      height: 1,
      backgroundColor: colors.divider,
      marginVertical: spacing.md,
    },
    cardNumberBox: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.surface,
      padding: spacing.md,
      borderRadius: radius.lg,
      borderWidth: 1.5,
      borderColor: colors.primary,
      gap: spacing.sm,
    },
    cardNumberLabel: { ...typography.small, color: colors.textSecondary, fontWeight: '600' },
    cardNumberValue: {
      ...typography.h3,
      fontSize: 18,
      color: colors.text,
      fontWeight: '800',
      letterSpacing: 0.8,
      marginTop: 2,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    },
    cardHolder: { ...typography.small, color: colors.textSecondary, marginTop: 2, fontWeight: '600' },
    copyBadge: {
      backgroundColor: colors.primary100,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: radius.pill,
    },
    copyBadgeCopied: { backgroundColor: '#D1FAE5' },
    copyBtn: { ...typography.small, color: colors.primary, fontWeight: '800' },
    copyBtnCopied: { color: '#047857' },
    quickPayWrap: { marginTop: spacing.sm, gap: 8 },
    quickPayHint: { ...typography.small, color: colors.textSecondary, fontWeight: '600' },
    quickPayRow: { flexDirection: 'row', gap: 8 },
    quickPayBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radius.md,
      paddingVertical: 10,
      paddingHorizontal: 6,
    },
    quickPayDot: { width: 8, height: 8, borderRadius: 4 },
    quickPayLabel: { ...typography.small, color: colors.text, fontWeight: '700' },
    cardHint: {
      ...typography.small,
      color: colors.textSecondary,
      marginBottom: spacing.sm,
      lineHeight: 18,
    },
    uploadBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surface,
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.md,
      borderRadius: radius.lg,
      borderWidth: 1.5,
      borderStyle: 'dashed',
      borderColor: colors.primary,
      gap: spacing.sm,
    },
    uploadIconCircle: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.primary100,
      alignItems: 'center',
      justifyContent: 'center',
    },
    uploadText: { ...typography.bodyBold, color: colors.primary, fontWeight: '800' },
    screenshotPreviewWrap: { alignItems: 'center', gap: spacing.sm },
    screenshotPreview: {
      width: '100%',
      height: 210,
      borderRadius: radius.lg,
      resizeMode: 'contain',
      backgroundColor: colors.surface,
    },
    changeShotBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.primary100,
      paddingHorizontal: spacing.md,
      paddingVertical: 8,
      borderRadius: radius.pill,
    },
    changeShotText: { ...typography.small, color: colors.primary, fontWeight: '800' },
    footer: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.md,
      borderTopWidth: 1,
      borderTopColor: colors.divider,
      backgroundColor: colors.white,
    },
    footerInfo: { flex: 0 },
    footerLabel: { ...typography.small, color: colors.textSecondary, fontWeight: '600' },
    footerAmount: { ...typography.h3, color: colors.primary, fontWeight: '900' },
    summaryStrip: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: colors.white,
      borderRadius: radius.lg,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      marginBottom: spacing.sm + 2,
      borderWidth: 1,
      borderColor: colors.divider,
      gap: spacing.sm,
    },
    summaryMetric: { flex: 1 },
    summaryLabel: { ...typography.small, color: colors.textSecondary },
    summaryValue: { ...typography.bodyBold, color: colors.success, fontSize: 16, fontWeight: '800', marginTop: 2 },
    summaryPills: { flexDirection: 'row', gap: 6 },
    miniPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      backgroundColor: colors.surface,
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.divider,
    },
    dot: { width: 7, height: 7, borderRadius: 4 },
    miniPillText: { ...typography.small, color: colors.text, fontWeight: '800' },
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
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.divider,
    },
    filterBtnActive: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    filterBtnText: { fontSize: 12, color: colors.textSecondary, fontWeight: '700' },
    filterBtnTextActive: { color: colors.textOnPrimary },
    listCard: {
      backgroundColor: colors.white,
      borderRadius: radius.lg,
      padding: spacing.md,
      marginBottom: spacing.sm,
      borderWidth: 1,
      borderColor: colors.divider,
      gap: spacing.sm,
    },
    cardTopRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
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
    amountText: { ...typography.bodyBold, fontSize: 14, fontWeight: '800' },
    bonusText: { ...typography.small, color: colors.success, fontWeight: '700', marginTop: 2 },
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
    statusBadgeText: { fontSize: 12, fontWeight: '800' },
    processedText: {
      ...typography.small,
      color: colors.textMuted,
      flexShrink: 1,
      textAlign: 'right',
    },
    txCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.white,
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

export default WalletHubScreen;
