import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  FlatList,
  TouchableOpacity,
  TouchableWithoutFeedback,
  Alert,
  Linking,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  Clipboard,
  Image,
  ActivityIndicator,
  RefreshControl,
  Modal,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useFocusEffect } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { useTranslation } from 'react-i18next';

import { Icon, IconText, type IconName } from './Icon';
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

interface QuickPayApp {
  id: 'click' | 'payme' | 'uzum';
  label: string;
  accentLight: string;
  accentDark: string;
  bgLight: string;
  bgDark: string;
  borderLight: string;
  borderDark: string;
  launchUrls: readonly string[];
}

const QUICK_PAY_APPS: readonly QuickPayApp[] = [
  {
    id: 'click',
    label: 'Click',
    accentLight: '#0284C7',
    accentDark: '#38BDF8',
    bgLight: '#F0F9FF',
    bgDark: 'rgba(56, 189, 248, 0.14)',
    borderLight: '#BAE6FD',
    borderDark: 'rgba(56, 189, 248, 0.28)',
    launchUrls: [
      'clickuz://',
      'market://details?id=air.com.ssdsoftwaresolutions.clickuz',
      'https://play.google.com/store/apps/details?id=air.com.ssdsoftwaresolutions.clickuz',
    ],
  },
  {
    id: 'payme',
    label: 'Payme',
    accentLight: '#0F766E',
    accentDark: '#2DD4BF',
    bgLight: '#F0FDFA',
    bgDark: 'rgba(45, 212, 191, 0.14)',
    borderLight: '#99F6E4',
    borderDark: 'rgba(45, 212, 191, 0.28)',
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
    accentLight: '#6D28D9',
    accentDark: '#A78BFA',
    bgLight: '#F5F3FF',
    bgDark: 'rgba(167, 139, 250, 0.14)',
    borderLight: '#DDD6FE',
    borderDark: 'rgba(167, 139, 250, 0.28)',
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
  const isDark = useThemeStore((s) => s.isDark);
  const accent = isDark ? '#14B8A6' : '#0F766E';
  const accentSoft = isDark ? 'rgba(20, 184, 166, 0.16)' : '#ECFDF5';
  const accentBorder = isDark ? 'rgba(45, 212, 191, 0.34)' : '#99F6E4';
  const styles = useMemo(
    () => createStyles(colors, isDark, accent, accentSoft, accentBorder),
    [colors, isDark, accent, accentSoft, accentBorder]
  );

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

  // --- Floating Bottom Sheets ---
  const [methodSheetOpen, setMethodSheetOpen] = useState(false);
  const [receiptSheetOpen, setReceiptSheetOpen] = useState(false);
  const [selectedPayment, setSelectedPayment] = useState<DriverPaymentItem | null>(null);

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
  const paymentsLoadedRef = useRef(false);
  const ledgerLoadedRef = useRef(false);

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
  const activeMethodObj = methods.find((m) => m.id === selectedMethod) || cardMethod;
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
    }, 2400);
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

  const pickFromGallery = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.82,
        allowsEditing: false,
      });
      if (!result.canceled && result.assets && result.assets.length > 0) {
        setScreenshot(result.assets[0].uri);
        setReceiptSheetOpen(true);
      }
    } catch (e: any) {
      const reason = e?.message || String(e);
      Alert.alert(t('topUp.errImagePick'), reason);
    }
  };

  const pickFromCamera = async () => {
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        if (!perm.canAskAgain) {
          Alert.alert(t('docs.permTitle'), t('docs.permDeniedBody'), [
            { text: t('common.cancel'), style: 'cancel' },
            { text: t('docs.openSettings'), onPress: () => Linking.openSettings().catch(() => {}) },
          ]);
        }
        return;
      }
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 0.82,
        allowsEditing: false,
      });
      if (!result.canceled && result.assets && result.assets.length > 0) {
        setScreenshot(result.assets[0].uri);
        setReceiptSheetOpen(true);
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
      setReceiptSheetOpen(true);
      return;
    }
    const shotUri = screenshot;
    setSubmitting(true);
    try {
      const res = await submitTopupScreenshot(shotUri);
      await Promise.all([loadDriver(), loadPayments(true), loadLedger(true)]);
      if (aliveRef.current) {
        setScreenshot(null);
        setReceiptSheetOpen(false);
      }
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
    if (selectedMethod === 'card' && !screenshot) {
      setReceiptSheetOpen(true);
      return;
    }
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
        color: isDark ? '#34D399' : '#059669',
        bg: isDark ? 'rgba(16, 185, 129, 0.16)' : '#ECFDF5',
        icon: 'accepted' as IconName,
      };
    }
    if (status === 'rejected' || status === 'cancelled') {
      return {
        label:
          status === 'cancelled'
            ? t('paymentHistory.statusCancelled')
            : t('paymentHistory.statusRejected'),
        color: isDark ? '#F87171' : '#DC2626',
        bg: isDark ? 'rgba(239, 68, 68, 0.16)' : '#FEF2F2',
        icon: 'cancelled' as IconName,
      };
    }
    return {
      label: t('paymentHistory.statusPending'),
      color: isDark ? '#FBBF24' : '#B45309',
      bg: isDark ? 'rgba(245, 158, 11, 0.16)' : '#FFFBEB',
      icon: 'clock' as IconName,
    };
  };

  const renderPaymentItem = ({ item }: { item: DriverPaymentItem }) => {
    const meta = getPaymentStatusMeta(item.status);
    const hasAmount = item.amount > 0;
    return (
      <TouchableOpacity
        style={styles.listRow}
        onPress={() => setSelectedPayment(item)}
        activeOpacity={0.78}
        accessibilityRole="button"
      >
        <View style={[styles.iconWrap, { backgroundColor: meta.bg }]}>
          <Icon name={providerIcon(item.provider)} size={20} color={meta.color} />
        </View>
        <View style={styles.cardMiddle}>
          <Text style={styles.providerTitle} numberOfLines={1}>
            {t(providerLabelKey(item.provider))} · #{item.id}
          </Text>
          <View style={styles.metaLine}>
            <Icon name={meta.icon} size={12} color={meta.color} />
            <Text style={[styles.metaStatusText, { color: meta.color }]} numberOfLines={1}>
              {meta.label}
            </Text>
            <Text style={styles.metaDot}>·</Text>
            <Text style={styles.dateText} numberOfLines={1}>
              {formatDateTime(item.created_at)}
            </Text>
          </View>
        </View>
        <View style={styles.amountCol}>
          <Text
            style={[
              styles.amountText,
              {
                color: !hasAmount
                  ? meta.color
                  : item.status === 'approved'
                  ? isDark
                    ? '#34D399'
                    : '#059669'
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
        <Icon name="chevronRight" size={18} color={colors.textMuted} />
      </TouchableOpacity>
    );
  };

  const renderLedgerItem = ({ item }: { item: BalanceLedgerItem }) => {
    const isCredit = item.amount > 0;
    const creditColor = isDark ? '#34D399' : '#059669';
    const debitColor = isDark ? '#F87171' : '#DC2626';
    const refLabel =
      item.reference_type === 'order' && item.reference_id ? `#${item.reference_id}` : null;
    return (
      <View style={styles.txCard}>
        <View
          style={[
            styles.txIconWrap,
            {
              backgroundColor: isCredit
                ? isDark
                  ? 'rgba(16, 185, 129, 0.16)'
                  : '#ECFDF5'
                : isDark
                ? 'rgba(239, 68, 68, 0.16)'
                : '#FEF2F2',
            },
          ]}
        >
          <Icon
            name={sourceIcon(item.source, item.amount)}
            size={18}
            color={isCredit ? creditColor : debitColor}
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
          <Text style={[styles.txAmount, { color: isCredit ? creditColor : debitColor }]}>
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
  const heroGradient: readonly [string, string, string] = isDark
    ? ['#042F2E', '#0F4C4A', '#115E59']
    : ['#064E3B', '#0F766E', '#0D9488'];
  const bankCardGradient: readonly [string, string, string] = isDark
    ? ['#111827', '#1E293B', '#134E4A']
    : ['#0F172A', '#1E293B', '#115E59'];

  const footerCtaDisabled =
    selectedMethod === 'card'
      ? submitting || !cardReady
      : getActualAmount() < MIN_AMOUNT || getActualAmount() > MAX_AMOUNT || atmosLoading;

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {/* Compact Header */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.headerBtn}
          disabled={busy}
          activeOpacity={0.75}
          accessibilityRole="button"
        >
          <Icon name="back" size={22} color={busy ? colors.textMuted : colors.text} />
        </TouchableOpacity>
        <Text style={styles.title} numberOfLines={1}>
          {t('walletHub.title')}
        </Text>
        <TouchableOpacity
          onPress={handleHeaderRefresh}
          style={styles.headerBtn}
          disabled={busy}
          activeOpacity={0.75}
          accessibilityRole="button"
          accessibilityLabel={t('common.retry')}
        >
          <Icon name="refresh" size={20} color={busy ? colors.textMuted : accent} />
        </TouchableOpacity>
      </View>

      {/* Emerald Fintech Hero Card + Segmented Tabs */}
      <View style={styles.topBand}>
        <LinearGradient
          colors={heroGradient}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.balanceCard}
        >
          {/* Subtle decorative rings */}
          <View style={styles.heroGlowRing} pointerEvents="none" />
          <View style={styles.heroGlowRingInner} pointerEvents="none" />

          <View style={styles.balanceTopRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.balanceLabel}>{t('topUp.currentBalance')}</Text>
              <Text
                style={styles.balanceValue}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}
              >
                {formatAmount(currentBalance)} {t('more.currency')}
              </Text>
            </View>
            <View style={styles.balanceIconWrap}>
              <Icon name="wallet" size={22} color="#FDE68A" />
            </View>
          </View>

          {currentBalance < minBalance && (
            <View style={styles.balanceWarningWrap}>
              <Icon name="warning" size={14} color="#FDE68A" />
              <Text style={styles.balanceWarning} numberOfLines={2}>
                {t('topUp.minBalanceHint', { min: formatAmount(minBalance) })}
              </Text>
            </View>
          )}
        </LinearGradient>

        {/* Clean 3-Tab Segmented Switcher */}
        <View style={styles.tabBar}>
          {(
            [
              { key: 'topup', label: t('walletHub.tabTopUp') },
              {
                key: 'payments',
                label:
                  paymentsSummary.pending_count > 0
                    ? `${t('walletHub.tabPayments')} · ${paymentsSummary.pending_count}`
                    : t('walletHub.tabPayments'),
              },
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

      {/* TAB 1: TOP-UP */}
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
            {/* Compact Payment Method Trigger Row -> Opens Floating Bottom Sheet */}
            {methodsError ? (
              <View style={styles.methodsErrorBox}>
                <Text style={styles.methodsErrorText}>{t('topUp.errMethodsLoad')}</Text>
                <TouchableOpacity onPress={fetchMethods} disabled={methodsLoading}>
                  <Text style={styles.methodsRetry}>{t('common.retry')}</Text>
                </TouchableOpacity>
              </View>
            ) : methods.length > 1 ? (
              <TouchableOpacity
                style={styles.methodCompactBar}
                onPress={() => setMethodSheetOpen(true)}
                activeOpacity={0.8}
                accessibilityRole="button"
              >
                <View style={styles.methodCompactIcon}>
                  <Icon
                    name={METHOD_ICONS[selectedMethod as PaymentMethod['id']] ?? 'card'}
                    size={19}
                    color={accent}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.methodCompactCaption}>{t('topUp.paymentType')}</Text>
                  <Text style={styles.methodCompactName} numberOfLines={1}>
                    {activeMethodObj?.name || t('paymentHistory.providerAppCard')}
                  </Text>
                </View>
                <View style={styles.methodCompactChange}>
                  <Text style={styles.methodCompactChangeText}>
                    {t('walletHub.changeMethod')}
                  </Text>
                  <Icon name="chevronDown" size={16} color={accent} />
                </View>
              </TouchableOpacity>
            ) : null}

            {/* Atmos Amount Picker (only when Atmos is selected) */}
            {selectedMethod === 'atmos' && (
              <View style={styles.sectionBlock}>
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
                          style={[
                            styles.amountChipText,
                            selected && styles.amountChipTextSelected,
                          ]}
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

            {/* Card Transfer Flow (Sleek Virtual Card + Bank Shortcuts + Receipt Dropzone) */}
            {selectedMethod === 'card' && (
              <>
                <View style={styles.sectionBlock}>
                  <Text style={styles.sectionTitle}>{t('topUp.step1')}</Text>

                  {/* Virtual Bank Card */}
                  <TouchableOpacity
                    onPress={copyCard}
                    activeOpacity={0.9}
                    accessibilityRole="button"
                  >
                    <LinearGradient
                      colors={bankCardGradient}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 1 }}
                      style={styles.virtualCard}
                    >
                      <View style={styles.virtualCardTop}>
                        <Text style={styles.virtualCardLabel}>{t('topUp.cardNumber')}</Text>
                        <View
                          style={[
                            styles.copyActionBtn,
                            copiedToast && styles.copyActionBtnCopied,
                          ]}
                        >
                          <IconText
                            name={copiedToast ? 'check' : 'document'}
                            size={13}
                            color={copiedToast ? '#064E3B' : '#FFFFFF'}
                            textStyle={[
                              styles.copyActionText,
                              copiedToast && styles.copyActionTextCopied,
                            ]}
                          >
                            {copiedToast ? t('topUp.copiedShort') : t('topUp.copy')}
                          </IconText>
                        </View>
                      </View>

                      <Text
                        style={styles.virtualCardDigits}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.76}
                      >
                        {formatCardNumberDisplay(cardMethod?.card_number)}
                      </Text>

                      {!!cardMethod?.card_holder && (
                        <Text style={styles.virtualCardHolder} numberOfLines={1}>
                          {cardMethod.card_holder}
                        </Text>
                      )}
                    </LinearGradient>
                  </TouchableOpacity>

                  {/* Branded 1-Tap Bank App Launchers */}
                  {cardReady && (
                    <View style={styles.quickPayWrap}>
                      <Text style={styles.quickPayHint}>{t('topUp.quickPayHint')}</Text>
                      <View style={styles.quickPayRow}>
                        {QUICK_PAY_APPS.map((bank) => (
                          <TouchableOpacity
                            key={bank.id}
                            style={[
                              styles.quickPayBtn,
                              {
                                backgroundColor: isDark ? bank.bgDark : bank.bgLight,
                                borderColor: isDark ? bank.borderDark : bank.borderLight,
                              },
                            ]}
                            onPress={() => openQuickPayApp(bank)}
                            activeOpacity={0.82}
                          >
                            <Text
                              style={[
                                styles.quickPayLabel,
                                { color: isDark ? bank.accentDark : bank.accentLight },
                              ]}
                              numberOfLines={1}
                            >
                              {bank.label}
                            </Text>
                            <Icon
                              name="arrowRight"
                              size={13}
                              color={isDark ? bank.accentDark : bank.accentLight}
                            />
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
                </View>

                {/* Step 2: Receipt Upload Block */}
                <View style={styles.sectionBlock}>
                  <Text style={styles.sectionTitle}>{t('topUp.step2')}</Text>
                  <Text style={styles.cardHint}>{t('topUp.autoDetectHint')}</Text>

                  {screenshot ? (
                    <TouchableOpacity
                      style={styles.receiptPreviewCard}
                      onPress={() => setReceiptSheetOpen(true)}
                      activeOpacity={0.88}
                    >
                      <Image source={{ uri: screenshot }} style={styles.receiptThumb} />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.receiptReadyTitle} numberOfLines={1}>
                          {t('walletHub.reviewReceiptTitle')}
                        </Text>
                        <Text style={styles.receiptReadySub} numberOfLines={2}>
                          {t('topUp.autoDetectHint')}
                        </Text>
                      </View>
                      <View style={styles.receiptEditBtn}>
                        <Icon name="edit" size={16} color={accent} />
                      </View>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity
                      style={styles.uploadZone}
                      onPress={() => setReceiptSheetOpen(true)}
                      disabled={submitting}
                      activeOpacity={0.84}
                    >
                      <View style={styles.uploadIconCircle}>
                        <Icon name="upload" size={22} color={accent} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.uploadTitle}>{t('topUp.uploadScreenshot')}</Text>
                        <Text style={styles.uploadSub}>
                          {t('walletHub.fromGallery')} · {t('walletHub.fromCamera')}
                        </Text>
                      </View>
                      <Icon name="chevronRight" size={20} color={accent} />
                    </TouchableOpacity>
                  )}
                </View>
              </>
            )}
          </ScrollView>

          {/* Clean Pinned Footer CTA */}
          <View style={styles.footer}>
            {selectedMethod === 'atmos' && (
              <View style={styles.footerInfo}>
                <Text style={styles.footerLabel}>{t('topUp.payable')}</Text>
                <Text style={styles.footerAmount}>
                  {formatAmount(getActualAmount())} {t('more.currency')}
                </Text>
              </View>
            )}
            <TouchableOpacity
              style={[
                styles.primaryCta,
                selectedMethod === 'atmos' && { flex: 1, marginLeft: spacing.md },
                footerCtaDisabled && styles.primaryCtaDisabled,
              ]}
              onPress={handleTopUp}
              disabled={footerCtaDisabled}
              activeOpacity={0.86}
              accessibilityRole="button"
            >
              {busy ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <>
                  <Icon
                    name={selectedMethod === 'card' ? (screenshot ? 'send' : 'upload') : 'wallet'}
                    size={18}
                    color="#FFFFFF"
                  />
                  <Text style={styles.primaryCtaText} numberOfLines={1}>
                    {selectedMethod === 'card'
                      ? screenshot
                        ? t('topUp.sendReceipt')
                        : t('walletHub.chooseReceiptTitle')
                      : t('topUp.pay')}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      )}

      {/* TAB 2: PAYMENT HISTORY (To'lovlar tarixi) */}
      {activeTab === 'payments' &&
        (paymentsLoading && payments.length === 0 ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={accent} />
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
                tintColor={accent}
              />
            }
            ListHeaderComponent={
              <View>
                {/* Clean Summary Strip (unboxed metrics) */}
                <View style={styles.summaryStrip}>
                  <View style={styles.summaryMetric}>
                    <Text style={styles.summaryLabel}>{t('paymentHistory.totalApproved')}</Text>
                    <Text style={styles.summaryValue}>
                      {formatAmount(paymentsSummary.total_approved_amount)} {t('more.currency')}
                    </Text>
                  </View>
                  <View style={styles.summaryCountsRow}>
                    <Text style={[styles.summaryCountText, { color: isDark ? '#34D399' : '#059669' }]}>
                      ✓ {paymentsSummary.approved_count}
                    </Text>
                    <Text style={styles.metaDot}>·</Text>
                    <Text style={[styles.summaryCountText, { color: isDark ? '#FBBF24' : '#B45309' }]}>
                      ◷ {paymentsSummary.pending_count}
                    </Text>
                    {paymentsSummary.rejected_count > 0 && (
                      <>
                        <Text style={styles.metaDot}>·</Text>
                        <Text style={[styles.summaryCountText, { color: isDark ? '#F87171' : '#DC2626' }]}>
                          ✕ {paymentsSummary.rejected_count}
                        </Text>
                      </>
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
            <ActivityIndicator size="large" color={accent} />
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
                tintColor={accent}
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

      {/* FLOATING TOAST: Card Copied */}
      {copiedToast && (
        <View style={styles.floatingToastWrap} pointerEvents="none">
          <View style={styles.floatingToast}>
            <Icon name="check" size={16} color="#34D399" />
            <Text style={styles.floatingToastText}>{t('walletHub.cardCopiedToast')}</Text>
          </View>
        </View>
      )}

      {/* FLOATING BOTTOM SHEET 1: Payment Method Picker */}
      <Modal
        visible={methodSheetOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setMethodSheetOpen(false)}
      >
        <View style={styles.sheetOverlay}>
          <TouchableWithoutFeedback onPress={() => setMethodSheetOpen(false)}>
            <View style={styles.sheetBackdrop} />
          </TouchableWithoutFeedback>
          <View style={styles.sheetContainer}>
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>{t('topUp.paymentType')}</Text>
              <TouchableOpacity
                style={styles.sheetCloseBtn}
                onPress={() => setMethodSheetOpen(false)}
                activeOpacity={0.75}
              >
                <Icon name="close" size={18} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <View style={styles.sheetBody}>
              {methods.map((method) => {
                const isSelected = selectedMethod === method.id;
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
                      setMethodSheetOpen(false);
                    }}
                    disabled={method.disabled}
                    activeOpacity={0.84}
                  >
                    <View
                      style={[
                        styles.methodIcon,
                        isSelected && { backgroundColor: accentSoft },
                      ]}
                    >
                      <Icon
                        name={METHOD_ICONS[method.id] ?? 'card'}
                        size={20}
                        color={isSelected ? accent : colors.textSecondary}
                      />
                    </View>
                    <View style={styles.methodInfo}>
                      <Text style={styles.methodName} numberOfLines={1}>
                        {method.name}
                        {method.disabled ? ` ${t('topUp.comingSoon')}` : ''}
                      </Text>
                      <Text style={styles.methodDesc} numberOfLines={2}>
                        {method.description}
                      </Text>
                    </View>
                    <View style={[styles.radio, isSelected && styles.radioSelected]}>
                      {isSelected && <View style={styles.radioInner} />}
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        </View>
      </Modal>

      {/* FLOATING BOTTOM SHEET 2: Receipt Source Picker & Review Confirmation */}
      <Modal
        visible={receiptSheetOpen}
        transparent
        animationType="slide"
        onRequestClose={() => {
          if (!submitting) setReceiptSheetOpen(false);
        }}
      >
        <View style={styles.sheetOverlay}>
          <TouchableWithoutFeedback
            onPress={() => {
              if (!submitting) setReceiptSheetOpen(false);
            }}
          >
            <View style={styles.sheetBackdrop} />
          </TouchableWithoutFeedback>
          <View style={styles.sheetContainer}>
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>
                {screenshot
                  ? t('walletHub.reviewReceiptTitle')
                  : t('walletHub.chooseReceiptTitle')}
              </Text>
              <TouchableOpacity
                style={styles.sheetCloseBtn}
                onPress={() => setReceiptSheetOpen(false)}
                disabled={submitting}
                activeOpacity={0.75}
              >
                <Icon name="close" size={18} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            {screenshot ? (
              <View style={styles.sheetBody}>
                <Image source={{ uri: screenshot }} style={styles.sheetReceiptImg} />
                <Text style={styles.sheetHint}>{t('topUp.autoDetectHint')}</Text>
                <View style={styles.sheetActionsRow}>
                  <TouchableOpacity
                    style={styles.secondarySheetBtn}
                    onPress={pickFromGallery}
                    disabled={submitting}
                    activeOpacity={0.82}
                  >
                    <Icon name="image" size={17} color={accent} />
                    <Text style={styles.secondarySheetBtnText} numberOfLines={1}>
                      {t('topUp.pickAnotherImage')}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.primaryCta,
                      { flex: 1.2 },
                      submitting && styles.primaryCtaDisabled,
                    ]}
                    onPress={handleTopUp}
                    disabled={submitting}
                    activeOpacity={0.86}
                  >
                    {submitting ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <>
                        <Icon name="send" size={17} color="#FFFFFF" />
                        <Text style={styles.primaryCtaText} numberOfLines={1}>
                          {t('topUp.sendReceipt')}
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <View style={styles.sheetBody}>
                <TouchableOpacity
                  style={styles.sheetOptionRow}
                  onPress={pickFromGallery}
                  activeOpacity={0.82}
                >
                  <View style={styles.sheetOptionIcon}>
                    <Icon name="image" size={22} color={accent} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.sheetOptionTitle}>{t('walletHub.fromGallery')}</Text>
                    <Text style={styles.sheetOptionSub}>{t('walletHub.fromGallerySub')}</Text>
                  </View>
                  <Icon name="chevronRight" size={20} color={colors.textMuted} />
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.sheetOptionRow}
                  onPress={pickFromCamera}
                  activeOpacity={0.82}
                >
                  <View style={styles.sheetOptionIcon}>
                    <Icon name="camera" size={22} color={accent} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.sheetOptionTitle}>{t('walletHub.fromCamera')}</Text>
                    <Text style={styles.sheetOptionSub}>{t('walletHub.fromCameraSub')}</Text>
                  </View>
                  <Icon name="chevronRight" size={20} color={colors.textMuted} />
                </TouchableOpacity>

                <Text style={styles.sheetHint}>{t('topUp.autoDetectHint')}</Text>
              </View>
            )}
          </View>
        </View>
      </Modal>

      {/* FLOATING BOTTOM SHEET 3: Payment Detail Sheet (from To'lovlar tab) */}
      <Modal
        visible={Boolean(selectedPayment)}
        transparent
        animationType="slide"
        onRequestClose={() => setSelectedPayment(null)}
      >
        <View style={styles.sheetOverlay}>
          <TouchableWithoutFeedback onPress={() => setSelectedPayment(null)}>
            <View style={styles.sheetBackdrop} />
          </TouchableWithoutFeedback>
          {selectedPayment && (() => {
            const meta = getPaymentStatusMeta(selectedPayment.status);
            const hasAmount = selectedPayment.amount > 0;
            return (
              <View style={styles.sheetContainer}>
                <View style={styles.sheetHandle} />
                <View style={styles.sheetHeader}>
                  <Text style={styles.sheetTitle}>
                    {t('walletHub.paymentDetailTitle')} · #{selectedPayment.id}
                  </Text>
                  <TouchableOpacity
                    style={styles.sheetCloseBtn}
                    onPress={() => setSelectedPayment(null)}
                    activeOpacity={0.75}
                  >
                    <Icon name="close" size={18} color={colors.textSecondary} />
                  </TouchableOpacity>
                </View>

                <View style={styles.sheetBody}>
                  <View style={styles.detailHeroAmountWrap}>
                    <Text style={[styles.detailHeroAmount, { color: meta.color }]}>
                      {!hasAmount
                        ? t('paymentHistory.amountPending')
                        : `${selectedPayment.status === 'approved' ? '+' : ''}${formatAmount(
                            selectedPayment.amount
                          )} ${t('more.currency')}`}
                    </Text>
                    <View style={styles.detailStatusRow}>
                      <Icon name={meta.icon} size={15} color={meta.color} />
                      <Text style={[styles.detailStatusLabel, { color: meta.color }]}>
                        {meta.label}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.detailList}>
                    <View style={styles.detailRow}>
                      <Text style={styles.detailKey}>{t('walletHub.detailProvider')}</Text>
                      <Text style={styles.detailVal}>
                        {t(providerLabelKey(selectedPayment.provider))}
                      </Text>
                    </View>
                    <View style={styles.detailDivider} />
                    <View style={styles.detailRow}>
                      <Text style={styles.detailKey}>{t('walletHub.detailCreated')}</Text>
                      <Text style={styles.detailVal}>
                        {formatDateTime(selectedPayment.created_at)}
                      </Text>
                    </View>
                    {selectedPayment.processed_at && (
                      <>
                        <View style={styles.detailDivider} />
                        <View style={styles.detailRow}>
                          <Text style={styles.detailKey}>{t('walletHub.detailProcessed')}</Text>
                          <Text style={styles.detailVal}>
                            {formatDateTime(selectedPayment.processed_at)}
                          </Text>
                        </View>
                      </>
                    )}
                    {selectedPayment.bonus_amount > 0 && selectedPayment.status === 'approved' && (
                      <>
                        <View style={styles.detailDivider} />
                        <View style={styles.detailRow}>
                          <Text style={styles.detailKey}>{t('walletHub.detailBonus')}</Text>
                          <Text
                            style={[
                              styles.detailVal,
                              { color: isDark ? '#34D399' : '#059669' },
                            ]}
                          >
                            +{formatAmount(selectedPayment.bonus_amount)} {t('more.currency')}
                          </Text>
                        </View>
                      </>
                    )}
                  </View>

                  <TouchableOpacity
                    style={styles.detailCloseCta}
                    onPress={() => setSelectedPayment(null)}
                    activeOpacity={0.85}
                  >
                    <Text style={styles.detailCloseCtaText}>{t('walletHub.close')}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })()}
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const createStyles = (
  colors: ThemeColors,
  isDark: boolean,
  accent: string,
  accentSoft: string,
  accentBorder: string
) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: isDark ? colors.surface : '#F3F7F6',
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.md,
      paddingVertical: 10,
      backgroundColor: colors.white,
      borderBottomWidth: 1,
      borderBottomColor: colors.divider,
    },
    headerBtn: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: isDark ? colors.surface : '#F1F5F4',
      alignItems: 'center',
      justifyContent: 'center',
    },
    title: {
      ...typography.h3,
      fontSize: 17,
      color: colors.text,
      fontWeight: '800',
    },
    topBand: {
      paddingHorizontal: spacing.md,
      paddingTop: spacing.md,
      paddingBottom: spacing.xs,
      gap: 12,
    },
    balanceCard: {
      borderRadius: 22,
      paddingHorizontal: 18,
      paddingVertical: 18,
      overflow: 'hidden',
      shadowColor: '#064E3B',
      shadowOpacity: isDark ? 0.35 : 0.18,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 6 },
      elevation: 4,
    },
    heroGlowRing: {
      position: 'absolute',
      top: -36,
      right: -28,
      width: 132,
      height: 132,
      borderRadius: 66,
      backgroundColor: 'rgba(255, 255, 255, 0.08)',
    },
    heroGlowRingInner: {
      position: 'absolute',
      bottom: -48,
      right: 42,
      width: 110,
      height: 110,
      borderRadius: 55,
      backgroundColor: 'rgba(253, 230, 138, 0.08)',
    },
    balanceTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
    },
    balanceIconWrap: {
      width: 46,
      height: 46,
      borderRadius: 15,
      backgroundColor: 'rgba(255, 255, 255, 0.14)',
      borderWidth: 1,
      borderColor: 'rgba(255, 255, 255, 0.18)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    balanceLabel: {
      fontSize: 12.5,
      color: '#A7F3D0',
      fontWeight: '600',
      letterSpacing: 0.2,
    },
    balanceValue: {
      fontSize: 28,
      lineHeight: 34,
      color: '#FFFFFF',
      fontWeight: '900',
      marginTop: 2,
      fontVariant: ['tabular-nums'],
    },
    balanceWarningWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      marginTop: 12,
      paddingTop: 10,
      borderTopWidth: 1,
      borderTopColor: 'rgba(255,255,255,0.14)',
    },
    balanceWarning: {
      flex: 1,
      fontSize: 12,
      color: '#FDE68A',
      fontWeight: '600',
      lineHeight: 16,
    },
    tabBar: {
      flexDirection: 'row',
      backgroundColor: colors.white,
      borderRadius: 16,
      padding: 4,
      borderWidth: 1,
      borderColor: colors.divider,
      gap: 4,
    },
    tabBtn: {
      flex: 1,
      minHeight: 40,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 9,
      paddingHorizontal: 6,
      borderRadius: 12,
    },
    tabBtnActive: {
      backgroundColor: accent,
    },
    tabBtnText: {
      fontSize: 12.5,
      fontWeight: '700',
      color: colors.textSecondary,
    },
    tabBtnTextActive: {
      color: '#FFFFFF',
      fontWeight: '800',
    },
    scroll: {
      padding: spacing.md,
      paddingBottom: spacing.xl,
      gap: 14,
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
    methodCompactBar: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.white,
      borderRadius: 18,
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderWidth: 1,
      borderColor: colors.divider,
      gap: 12,
      minHeight: 58,
    },
    methodCompactIcon: {
      width: 40,
      height: 40,
      borderRadius: 12,
      backgroundColor: accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    methodCompactCaption: {
      fontSize: 11.5,
      color: colors.textSecondary,
      fontWeight: '600',
    },
    methodCompactName: {
      fontSize: 14.5,
      color: colors.text,
      fontWeight: '800',
      marginTop: 1,
    },
    methodCompactChange: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      paddingLeft: 8,
    },
    methodCompactChangeText: {
      fontSize: 12.5,
      fontWeight: '700',
      color: accent,
    },
    sectionBlock: {
      backgroundColor: colors.white,
      borderRadius: 22,
      padding: 16,
      borderWidth: 1,
      borderColor: colors.divider,
    },
    sectionTitle: {
      fontSize: 15,
      color: colors.text,
      fontWeight: '800',
      marginBottom: 12,
    },
    virtualCard: {
      borderRadius: 18,
      padding: 18,
      gap: 12,
      shadowColor: '#0F172A',
      shadowOpacity: isDark ? 0.35 : 0.14,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 4 },
      elevation: 3,
    },
    virtualCardTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    virtualCardLabel: {
      fontSize: 12,
      color: 'rgba(255, 255, 255, 0.68)',
      fontWeight: '600',
    },
    copyActionBtn: {
      backgroundColor: 'rgba(255, 255, 255, 0.16)',
      borderWidth: 1,
      borderColor: 'rgba(255, 255, 255, 0.22)',
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 10,
      minHeight: 32,
      justifyContent: 'center',
    },
    copyActionBtnCopied: {
      backgroundColor: '#A7F3D0',
      borderColor: '#A7F3D0',
    },
    copyActionText: {
      fontSize: 12,
      color: '#FFFFFF',
      fontWeight: '800',
    },
    copyActionTextCopied: {
      color: '#064E3B',
    },
    virtualCardDigits: {
      fontSize: 21,
      color: '#FFFFFF',
      fontWeight: '800',
      letterSpacing: 1.4,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
      fontVariant: ['tabular-nums'],
    },
    virtualCardHolder: {
      fontSize: 12.5,
      color: '#99F6E4',
      fontWeight: '700',
      letterSpacing: 0.4,
    },
    quickPayWrap: { marginTop: 14, gap: 8 },
    quickPayHint: {
      fontSize: 12,
      color: colors.textSecondary,
      fontWeight: '600',
    },
    quickPayRow: { flexDirection: 'row', gap: 8 },
    quickPayBtn: {
      flex: 1,
      minHeight: 46,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 5,
      borderWidth: 1,
      borderRadius: 14,
      paddingVertical: 10,
      paddingHorizontal: 8,
    },
    quickPayLabel: {
      fontSize: 13,
      fontWeight: '800',
    },
    cardHint: {
      fontSize: 12.5,
      color: colors.textSecondary,
      marginBottom: 12,
      lineHeight: 18,
    },
    uploadZone: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: accentSoft,
      paddingHorizontal: 14,
      paddingVertical: 14,
      borderRadius: 16,
      borderWidth: 1.5,
      borderStyle: 'dashed',
      borderColor: accentBorder,
      gap: 12,
      minHeight: 68,
    },
    uploadIconCircle: {
      width: 44,
      height: 44,
      borderRadius: 14,
      backgroundColor: colors.white,
      alignItems: 'center',
      justifyContent: 'center',
    },
    uploadTitle: {
      fontSize: 14.5,
      color: accent,
      fontWeight: '800',
    },
    uploadSub: {
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 2,
      fontWeight: '500',
    },
    receiptPreviewCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: accentSoft,
      borderRadius: 16,
      padding: 12,
      borderWidth: 1,
      borderColor: accentBorder,
      gap: 12,
    },
    receiptThumb: {
      width: 56,
      height: 72,
      borderRadius: 10,
      backgroundColor: colors.surface,
      resizeMode: 'cover',
    },
    receiptReadyTitle: {
      fontSize: 14,
      fontWeight: '800',
      color: colors.text,
    },
    receiptReadySub: {
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 3,
      lineHeight: 16,
    },
    receiptEditBtn: {
      width: 40,
      height: 40,
      borderRadius: 12,
      backgroundColor: colors.white,
      alignItems: 'center',
      justifyContent: 'center',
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
      backgroundColor: isDark ? colors.surface : '#F4F7F6',
      paddingVertical: 13,
      paddingHorizontal: spacing.sm,
      borderRadius: 14,
      borderWidth: 1.5,
      borderColor: colors.divider,
    },
    amountChipSelected: {
      borderColor: accent,
      backgroundColor: accentSoft,
    },
    amountChipText: {
      fontSize: 17,
      color: colors.text,
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
    },
    amountChipTextSelected: { color: accent },
    amountChipSub: { fontSize: 12, color: colors.textSecondary, fontWeight: '600' },
    amountChipSubSelected: { color: accent },
    customInputWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: isDark ? colors.surface : '#F4F7F6',
      borderRadius: 14,
      paddingHorizontal: spacing.md,
      borderWidth: 1.5,
      borderColor: colors.divider,
    },
    customInputWrapActive: {
      borderColor: accent,
      backgroundColor: colors.white,
    },
    customAmountInput: {
      flex: 1,
      paddingVertical: 12,
      ...typography.bodyBold,
      color: colors.text,
      fontVariant: ['tabular-nums'],
    },
    customInputCurrency: {
      fontSize: 12.5,
      color: colors.textSecondary,
      fontWeight: '700',
      marginLeft: spacing.xs,
    },
    methodsErrorBox: {
      backgroundColor: colors.white,
      padding: spacing.md,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.error,
      gap: spacing.xs,
    },
    methodsErrorText: { ...typography.small, color: colors.error },
    methodsRetry: {
      ...typography.small,
      color: accent,
      fontWeight: '800',
      paddingVertical: spacing.xs,
    },
    noCardBox: {
      backgroundColor: isDark ? 'rgba(239, 68, 68, 0.1)' : '#FEF2F2',
      padding: spacing.md,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.error,
      marginTop: spacing.sm,
      gap: spacing.xs,
    },
    noCardTitle: { ...typography.small, color: colors.error, fontWeight: '700' },
    noCardBody: { ...typography.small, color: colors.textSecondary },
    footer: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: spacing.md,
      paddingVertical: 12,
      borderTopWidth: 1,
      borderTopColor: colors.divider,
      backgroundColor: colors.white,
    },
    footerInfo: { flex: 0 },
    footerLabel: { fontSize: 11.5, color: colors.textSecondary, fontWeight: '600' },
    footerAmount: {
      fontSize: 17,
      color: accent,
      fontWeight: '900',
      fontVariant: ['tabular-nums'],
    },
    primaryCta: {
      flex: 1,
      minHeight: 50,
      borderRadius: 15,
      backgroundColor: accent,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingHorizontal: 18,
    },
    primaryCtaDisabled: {
      opacity: 0.45,
    },
    primaryCtaText: {
      fontSize: 15,
      fontWeight: '800',
      color: '#FFFFFF',
    },
    summaryStrip: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: colors.white,
      borderRadius: 18,
      paddingHorizontal: 16,
      paddingVertical: 14,
      marginBottom: 12,
      borderWidth: 1,
      borderColor: colors.divider,
      gap: spacing.sm,
    },
    summaryMetric: { flex: 1 },
    summaryLabel: { fontSize: 12, color: colors.textSecondary, fontWeight: '600' },
    summaryValue: {
      fontSize: 17,
      color: isDark ? '#34D399' : '#059669',
      fontWeight: '900',
      marginTop: 2,
      fontVariant: ['tabular-nums'],
    },
    summaryCountsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    summaryCountText: {
      fontSize: 13,
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
    },
    filterRow: {
      flexDirection: 'row',
      gap: 6,
      marginBottom: 12,
    },
    filterBtn: {
      flex: 1,
      minHeight: 38,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 8,
      paddingHorizontal: 4,
      borderRadius: 12,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.divider,
    },
    filterBtnActive: {
      backgroundColor: accent,
      borderColor: accent,
    },
    filterBtnText: { fontSize: 12, color: colors.textSecondary, fontWeight: '700' },
    filterBtnTextActive: { color: '#FFFFFF', fontWeight: '800' },
    listRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.white,
      borderRadius: 16,
      padding: 14,
      marginBottom: 10,
      borderWidth: 1,
      borderColor: colors.divider,
      gap: 12,
      minHeight: 68,
    },
    iconWrap: {
      width: 42,
      height: 42,
      borderRadius: 13,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cardMiddle: { flex: 1 },
    providerTitle: { fontSize: 14, color: colors.text, fontWeight: '800' },
    metaLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      marginTop: 4,
    },
    metaStatusText: { fontSize: 12, fontWeight: '700' },
    metaDot: { fontSize: 12, color: colors.textMuted, fontWeight: '700' },
    dateText: { fontSize: 11.5, color: colors.textMuted, flexShrink: 1 },
    amountCol: { alignItems: 'flex-end' },
    amountText: { fontSize: 14, fontWeight: '800', fontVariant: ['tabular-nums'] },
    bonusText: {
      fontSize: 11.5,
      color: isDark ? '#34D399' : '#059669',
      fontWeight: '700',
      marginTop: 2,
    },
    txCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.white,
      borderRadius: 16,
      padding: 14,
      marginBottom: 10,
      borderWidth: 1,
      borderColor: colors.divider,
      gap: 12,
      minHeight: 68,
    },
    txIconWrap: {
      width: 42,
      height: 42,
      borderRadius: 13,
      alignItems: 'center',
      justifyContent: 'center',
    },
    txMiddle: { flex: 1 },
    txTitle: { fontSize: 14, color: colors.text, fontWeight: '800' },
    txNote: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    txDate: { fontSize: 11.5, color: colors.textMuted, marginTop: 2 },
    txRight: { alignItems: 'flex-end' },
    txAmount: { fontSize: 14, fontWeight: '800', fontVariant: ['tabular-nums'] },
    txBalanceAfter: {
      fontSize: 11.5,
      color: colors.textMuted,
      marginTop: 2,
      fontVariant: ['tabular-nums'],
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
      backgroundColor: accent,
      paddingHorizontal: 22,
      paddingVertical: 11,
      borderRadius: 14,
      minHeight: 44,
      justifyContent: 'center',
    },
    retryText: { fontSize: 14, fontWeight: '800', color: '#FFFFFF' },

    // --- Floating Toast ---
    floatingToastWrap: {
      position: 'absolute',
      bottom: 84,
      left: 0,
      right: 0,
      alignItems: 'center',
    },
    floatingToast: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: '#0F172A',
      paddingHorizontal: 16,
      paddingVertical: 11,
      borderRadius: 14,
      shadowColor: '#000',
      shadowOpacity: 0.22,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
    },
    floatingToastText: {
      fontSize: 13,
      fontWeight: '700',
      color: '#FFFFFF',
    },

    // --- Floating Bottom Sheets ---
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
      backgroundColor: 'rgba(2, 6, 23, 0.52)',
    },
    sheetContainer: {
      backgroundColor: colors.white,
      borderTopLeftRadius: 28,
      borderTopRightRadius: 28,
      paddingHorizontal: 20,
      paddingTop: 10,
      paddingBottom: Platform.OS === 'ios' ? 34 : 24,
      shadowColor: '#000',
      shadowOpacity: 0.25,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: -4 },
      elevation: 16,
    },
    sheetHandle: {
      width: 40,
      height: 5,
      borderRadius: 3,
      backgroundColor: colors.border,
      alignSelf: 'center',
      marginBottom: 14,
    },
    sheetHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 16,
    },
    sheetTitle: {
      fontSize: 17,
      fontWeight: '800',
      color: colors.text,
      flex: 1,
    },
    sheetCloseBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: isDark ? colors.surface : '#F1F5F4',
      alignItems: 'center',
      justifyContent: 'center',
    },
    sheetBody: {
      gap: 12,
    },
    sheetOptionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: isDark ? colors.surface : '#F4F7F6',
      borderRadius: 16,
      padding: 14,
      gap: 14,
      minHeight: 68,
    },
    sheetOptionIcon: {
      width: 44,
      height: 44,
      borderRadius: 14,
      backgroundColor: accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sheetOptionTitle: {
      fontSize: 15,
      fontWeight: '800',
      color: colors.text,
    },
    sheetOptionSub: {
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 2,
    },
    sheetHint: {
      fontSize: 12.5,
      color: colors.textSecondary,
      textAlign: 'center',
      lineHeight: 18,
      marginTop: 2,
    },
    sheetReceiptImg: {
      width: '100%',
      height: 260,
      borderRadius: 16,
      resizeMode: 'contain',
      backgroundColor: isDark ? colors.surface : '#F4F7F6',
    },
    sheetActionsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      marginTop: 4,
    },
    secondarySheetBtn: {
      flex: 1,
      minHeight: 50,
      borderRadius: 15,
      backgroundColor: accentSoft,
      borderWidth: 1,
      borderColor: accentBorder,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingHorizontal: 12,
    },
    secondarySheetBtnText: {
      fontSize: 13.5,
      fontWeight: '800',
      color: accent,
    },
    methodCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: isDark ? colors.surface : '#F4F7F6',
      padding: 14,
      borderRadius: 16,
      borderWidth: 1.5,
      borderColor: 'transparent',
      minHeight: 68,
    },
    methodCardSelected: {
      borderColor: accent,
      backgroundColor: accentSoft,
    },
    methodCardDisabled: { opacity: 0.48 },
    methodIcon: {
      width: 42,
      height: 42,
      borderRadius: 12,
      backgroundColor: colors.white,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 12,
    },
    methodInfo: { flex: 1, marginRight: spacing.sm },
    methodName: { fontSize: 14.5, color: colors.text, fontWeight: '800' },
    methodDesc: { fontSize: 12, color: colors.textSecondary, marginTop: 2, lineHeight: 16 },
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
    radioSelected: { borderColor: accent },
    radioInner: { width: 11, height: 11, borderRadius: 6, backgroundColor: accent },
    detailHeroAmountWrap: {
      alignItems: 'center',
      paddingVertical: 10,
      gap: 6,
    },
    detailHeroAmount: {
      fontSize: 26,
      fontWeight: '900',
      fontVariant: ['tabular-nums'],
    },
    detailStatusRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    detailStatusLabel: {
      fontSize: 13.5,
      fontWeight: '700',
    },
    detailList: {
      backgroundColor: isDark ? colors.surface : '#F4F7F6',
      borderRadius: 16,
      paddingHorizontal: 16,
      paddingVertical: 4,
    },
    detailRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 12,
      gap: 12,
    },
    detailKey: {
      fontSize: 13,
      color: colors.textSecondary,
      fontWeight: '600',
    },
    detailVal: {
      fontSize: 13.5,
      color: colors.text,
      fontWeight: '800',
      textAlign: 'right',
      flexShrink: 1,
    },
    detailDivider: {
      height: 1,
      backgroundColor: colors.divider,
    },
    detailCloseCta: {
      minHeight: 48,
      borderRadius: 14,
      backgroundColor: isDark ? colors.surface : '#F1F5F4',
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 4,
    },
    detailCloseCtaText: {
      fontSize: 14.5,
      fontWeight: '800',
      color: colors.text,
    },
  });

export default WalletHubScreen;
