import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, Pressable, Alert, Linking, Image,
  Modal, TextInput, ActivityIndicator, KeyboardAvoidingView, Platform,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useFocusEffect } from 'expo-router';
import { useTranslation } from 'react-i18next';
import * as ImagePicker from 'expo-image-picker';
import Constants from 'expo-constants';

import { Icon, type IconName } from '../../src/components/Icon';
import { LogoutConfirmModal } from '../../src/components/LogoutConfirmModal';
import { YearInReviewModal } from '../../src/components/YearInReviewModal';
import { useDriverStore } from '../../src/store/driver';
import { getSupportInfo, type SupportInfo } from '../../src/api/ai';
import {
  uploadDriverProfilePhoto, updateDriverInfo, MIN_BALANCE_FALLBACK,
} from '../../src/api/driver';
import { API_URL } from '../../src/api/client';
import { describeApiError, formatAmount } from '../../src/api/errors';
import { useThemeStore } from '../../src/store/theme';
import { typography, spacing, radius } from '../../src/theme';
import type { ThemeColors } from '../../src/theme/colors-themed';

const HERO_GRADIENT = ['#064E3B', '#0F766E', '#0D9488'] as const;
const BALANCE_GRADIENT = ['#0F172A', '#132A2E', '#0F4C45'] as const;

export default function ProfileScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const colors = useThemeStore((s) => s.colors);
  const isDark = useThemeStore((s) => s.isDark);
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const driver = useDriverStore((s) => s.driver);
  const setDriver = useDriverStore((s) => s.setDriver);
  const logout = useDriverStore((s) => s.logout);
  const loadDriver = useDriverStore((s) => s.loadDriver);

  const [support, setSupport] = useState<SupportInfo | null>(null);
  const [uploading, setUploading] = useState(false);
  const [editVisible, setEditVisible] = useState(false);
  const [photoSheetVisible, setPhotoSheetVisible] = useState(false);
  const [carSheetVisible, setCarSheetVisible] = useState(false);
  const [logoutVisible, setLogoutVisible] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [yearReviewVisible, setYearReviewVisible] = useState(false);
  const [firstNameDraft, setFirstNameDraft] = useState('');
  const [lastNameDraft, setLastNameDraft] = useState('');
  const [saving, setSaving] = useState(false);

  const aliveRef = useRef(true);
  useEffect(() => () => { aliveRef.current = false; }, []);

  const photoInFlightRef = useRef(false);
  const saveInFlightRef = useRef(false);

  useEffect(() => {
    getSupportInfo()
      .then((info) => { if (aliveRef.current) setSupport(info); })
      .catch(() => {});
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadDriver();
    }, [loadDriver])
  );

  const uploadFromSource = async (source: 'gallery' | 'camera') => {
    if (photoInFlightRef.current) return;
    photoInFlightRef.current = true;
    setPhotoSheetVisible(false);
    try {
      let result: ImagePicker.ImagePickerResult;
      if (source === 'camera') {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) {
          Alert.alert(t('common.error'), t('profileSheet.cameraDenied'));
          return;
        }
        result = await ImagePicker.launchCameraAsync({
          mediaTypes: ['images'],
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.7,
        });
      } else {
        result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.7,
        });
      }
      if (result.canceled || !result.assets?.[0]?.uri) return;
      setUploading(true);
      const { url } = await uploadDriverProfilePhoto(result.assets[0].uri);
      const current = useDriverStore.getState().driver;
      if (current) setDriver({ ...current, profile_photo_url: url });
    } catch (e: any) {
      if (!aliveRef.current) return;
      Alert.alert(t('common.error'), describeApiError(e, t));
    } finally {
      photoInFlightRef.current = false;
      if (aliveRef.current) setUploading(false);
    }
  };

  const formatPrice = formatAmount;

  const openEditModal = () => {
    setFirstNameDraft(driver?.first_name || '');
    setLastNameDraft(driver?.last_name || '');
    setEditVisible(true);
  };

  const handleSaveProfile = async () => {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    try {
      const firstName = firstNameDraft.trim();
      const lastName = lastNameDraft.trim();
      if (!firstName) {
        Alert.alert(t('common.error'), t('more.enterFirstName'));
        return;
      }
      try {
        setSaving(true);
        const { driver: updated } = await updateDriverInfo({
          first_name: firstName,
          last_name: lastName,
        });
        const current = useDriverStore.getState().driver;
        if (current) {
          setDriver({ ...current, ...updated });
        }
        if (aliveRef.current) setEditVisible(false);
      } catch (e: any) {
        if (!aliveRef.current) return;
        Alert.alert(t('common.error'), describeApiError(e, t));
      } finally {
        if (aliveRef.current) setSaving(false);
      }
    } finally {
      saveInFlightRef.current = false;
    }
  };

  const confirmLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logout();
      setLogoutVisible(false);
      router.replace('/login');
    } finally {
      if (aliveRef.current) setLoggingOut(false);
    }
  };

  const openSupport = () => {
    if (support?.telegram_url) {
      Linking.openURL(support.telegram_url);
    } else {
      Linking.openURL('https://t.me/SarixGo_support_bot');
    }
  };

  const minBalance = driver?.min_balance ?? MIN_BALANCE_FALLBACK;
  const lowBalance = (driver?.balance || 0) < minBalance;

  const ratingCount = typeof driver?.rating_count === 'number' ? driver.rating_count : null;
  const ratingValue = typeof driver?.rating === 'number' ? driver.rating : 0;
  const hasRatings =
    ratingCount != null
      ? ratingCount > 0
      : ratingValue > 0 && (driver?.total_orders || 0) > 0;

  const fullName = [driver?.first_name, driver?.last_name].filter(Boolean).join(' ')
    || t('more.driverFallback');

  const avatarUri = driver?.profile_photo_url
    ? (driver.profile_photo_url.startsWith('http')
      ? driver.profile_photo_url
      : `${API_URL}${driver.profile_photo_url}`)
    : null;

  const menuGroups: {
    items: {
      key: string;
      icon: IconName;
      iconBg: string;
      iconColor: string;
      title: string;
      sub: string;
      onPress: () => void;
    }[];
  }[] = [
    {
      items: [
        {
          key: 'yearReview',
          icon: 'star',
          iconBg: isDark ? 'rgba(251, 191, 36, 0.2)' : '#FEF3C7',
          iconColor: isDark ? '#FDE68A' : '#D97706',
          title: t('yearReview.menuTitle'),
          sub: t('yearReview.menuSub'),
          onPress: () => setYearReviewVisible(true),
        },
        {
          key: 'wallet',
          icon: 'wallet',
          iconBg: isDark ? 'rgba(16, 185, 129, 0.18)' : '#ECFDF5',
          iconColor: isDark ? '#34D399' : '#059669',
          title: t('walletHub.title'),
          sub: t('walletHub.menuSub'),
          onPress: () => router.push('/top-up'),
        },
        {
          key: 'stats',
          icon: 'chart',
          iconBg: isDark ? 'rgba(20, 184, 166, 0.18)' : '#F0FDFA',
          iconColor: isDark ? '#2DD4BF' : '#0F766E',
          title: t('stats.title'),
          sub: t('more.statsSub'),
          onPress: () => router.push('/stats'),
        },
        {
          key: 'history',
          icon: 'history',
          iconBg: isDark ? 'rgba(14, 165, 233, 0.18)' : '#E0F2FE',
          iconColor: isDark ? '#38BDF8' : '#0284C7',
          title: t('profile.orderHistory'),
          sub: t('more.historySub'),
          onPress: () => router.push('/order-history'),
        },
      ],
    },
    {
      items: [
        {
          key: 'notifications',
          icon: 'notification',
          iconBg: isDark ? 'rgba(245, 158, 11, 0.18)' : '#FEF3C7',
          iconColor: isDark ? '#FBBF24' : '#D97706',
          title: t('profile.notifications'),
          sub: t('more.notificationsSub'),
          onPress: () => router.push('/notifications'),
        },
        {
          key: 'docs',
          icon: 'document',
          iconBg: isDark ? 'rgba(20, 184, 166, 0.18)' : '#CCFBF1',
          iconColor: isDark ? '#5EEAD4' : '#0F766E',
          title: t('more.myInfo'),
          sub: t('more.myInfoSub'),
          onPress: () =>
            router.push(driver?.documents_submitted ? '/driver-info' : '/driver-documents'),
        },
        {
          key: 'ai',
          icon: 'robot',
          iconBg: isDark ? 'rgba(16, 185, 129, 0.18)' : '#D1FAE5',
          iconColor: isDark ? '#34D399' : '#047857',
          title: t('profile.aiAssistant'),
          sub: t('profile.aiAssistantHint'),
          onPress: () => router.push('/ai-chat'),
        },
      ],
    },
    {
      items: [
        {
          key: 'support',
          icon: 'chat',
          iconBg: isDark ? 'rgba(14, 165, 233, 0.18)' : '#E0F2FE',
          iconColor: isDark ? '#38BDF8' : '#0369A1',
          title: t('profile.support'),
          sub: support ? `@${support.telegram_username}` : t('profile.supportHint'),
          onPress: openSupport,
        },
        {
          key: 'settings',
          icon: 'settings',
          iconBg: isDark ? 'rgba(148, 163, 184, 0.18)' : '#F1F5F9',
          iconColor: isDark ? '#CBD5E1' : '#475569',
          title: t('profile.settings'),
          sub: t('more.settingsSub'),
          onPress: () => router.push('/settings'),
        },
      ],
    },
  ];

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {/* Emerald-Teal Fintech Hero Header */}
        <LinearGradient
          colors={HERO_GRADIENT}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.headerGradient}
        >
          <View style={styles.heroOrbLarge} pointerEvents="none" />
          <View style={styles.heroOrbSmall} pointerEvents="none" />

          <View style={styles.headerTopRow}>
            {driver?.is_verified ? (
              <View style={styles.verifiedBadge}>
                <Icon name="shieldCheck" size={14} color="#A7F3D0" />
                <Text style={styles.verifiedBadgeText}>{t('profileSheet.statusVerified')}</Text>
              </View>
            ) : (
              <View />
            )}

            <TouchableOpacity
              style={styles.editPill}
              onPress={openEditModal}
              activeOpacity={0.85}
            >
              <Icon name="edit" size={13} color="#FFFFFF" />
              <Text style={styles.editPillText}>{t('more.editProfile')}</Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            onPress={() => setPhotoSheetVisible(true)}
            disabled={uploading}
            activeOpacity={0.85}
            style={styles.avatarTouch}
          >
            {avatarUri ? (
              <Image source={{ uri: avatarUri }} style={styles.avatar} />
            ) : (
              <View style={styles.avatar}>
                <Text style={styles.avatarText}>
                  {driver?.first_name?.[0]?.toUpperCase() || '?'}
                </Text>
              </View>
            )}
            <View style={styles.avatarEdit}>
              {uploading ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Icon name="camera" size={14} color="#FFFFFF" />
              )}
            </View>
          </TouchableOpacity>

          <Text style={styles.userName} numberOfLines={1}>{fullName}</Text>
          <Text style={styles.userPhone}>
            {driver?.phone?.startsWith('google:')
              ? driver?.contact_phone || 'Google'
              : driver?.phone}
          </Text>
        </LinearGradient>

        <View style={styles.body}>
          {/* Metallic Fintech Balance Card */}
          <TouchableOpacity
            onPress={() => router.push('/top-up')}
            activeOpacity={0.92}
            style={styles.balanceCardShadow}
          >
            <LinearGradient
              colors={BALANCE_GRADIENT}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.balanceCard}
            >
              <View style={styles.balanceOrb} pointerEvents="none" />
              <View style={styles.balanceIconTile}>
                <Icon name="wallet" size={22} color="#5EEAD4" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.balanceLabel}>{t('profile.balance')}</Text>
                <View style={styles.balanceValueRow}>
                  <Text style={[styles.balanceValue, lowBalance && { color: '#FBBF24' }]}>
                    {formatPrice(driver?.balance || 0)}
                  </Text>
                  <Text style={styles.balanceCurrency}>{t('more.currency')}</Text>
                </View>
                {lowBalance && (
                  <View style={styles.balanceWarningRow}>
                    <Icon name="warning" size={13} color="#FCA5A5" />
                    <Text style={styles.balanceWarning}>
                      {t('more.minBalanceShort', { min: formatAmount(minBalance) })}
                    </Text>
                  </View>
                )}
              </View>
              <View style={styles.topUpBtn}>
                <Icon name="plus" size={15} color="#042F2E" />
                <Text style={styles.topUpBtnText}>{t('more.topUp')}</Text>
              </View>
            </LinearGradient>
          </TouchableOpacity>

          {/* 2-Column KPI Cards */}
          <View style={styles.statsRow}>
            <TouchableOpacity
              style={styles.statBox}
              onPress={() => router.push('/order-history')}
              activeOpacity={0.85}
            >
              <View
                style={[
                  styles.statIconTile,
                  { backgroundColor: isDark ? 'rgba(20, 184, 166, 0.16)' : '#ECFDF5' },
                ]}
              >
                <Icon name="taxi" size={20} color={isDark ? '#2DD4BF' : '#0F766E'} />
              </View>
              <Text style={styles.statValue}>{driver?.total_orders || 0}</Text>
              <Text style={styles.statLabel} numberOfLines={1}>{t('profile.totalOrders')}</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.statBox}
              onPress={() => router.push('/rating-info')}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityHint={t('ratingInfo.title')}
            >
              <View
                style={[
                  styles.statIconTile,
                  { backgroundColor: isDark ? 'rgba(245, 158, 11, 0.16)' : '#FEF3C7' },
                ]}
              >
                <Icon
                  name={hasRatings ? 'star' : 'starOutline'}
                  size={20}
                  color={isDark ? '#FBBF24' : '#D97706'}
                />
              </View>
              <Text style={styles.statValue}>
                {hasRatings ? ratingValue.toFixed(1) : '—'}
              </Text>
              <Text style={styles.statLabel} numberOfLines={1}>
                {hasRatings
                  ? ratingCount != null
                    ? `${t('profile.rating')} · ${ratingCount} ${t('more.ratingsCount')}`
                    : t('profile.rating')
                  : t('more.noRatingsYet')}
              </Text>
            </TouchableOpacity>
          </View>

          {/* Interactive Car Summary Card -> Opens Floating Car Details Sheet */}
          {driver?.car_model && (
            <TouchableOpacity
              style={styles.carCard}
              onPress={() => setCarSheetVisible(true)}
              activeOpacity={0.85}
            >
              <View style={styles.carIconTile}>
                <Icon name="car" size={20} color={isDark ? '#2DD4BF' : '#0F766E'} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>{t('profile.car')}</Text>
                <Text style={styles.cardValue} numberOfLines={1}>
                  {driver.car_model}
                </Text>
              </View>
              {driver.car_number ? (
                <View style={styles.plateChip}>
                  <Text style={styles.plateChipText}>{driver.car_number}</Text>
                </View>
              ) : null}
              <Icon name="chevronRight" size={18} color={colors.textMuted} />
            </TouchableOpacity>
          )}

          {/* Grouped Clean Menu Cards */}
          {menuGroups.map((group, gIdx) => (
            <View key={gIdx} style={styles.menuGroup}>
              {group.items.map((item, idx) => (
                <TouchableOpacity
                  key={item.key}
                  style={[
                    styles.menuItem,
                    idx < group.items.length - 1 && styles.menuItemBorder,
                  ]}
                  onPress={item.onPress}
                  activeOpacity={0.75}
                >
                  <View style={[styles.menuIcon, { backgroundColor: item.iconBg }]}>
                    <Icon name={item.icon} size={20} color={item.iconColor} />
                  </View>
                  <View style={styles.menuText}>
                    <Text style={styles.menuTitle}>{item.title}</Text>
                    <Text style={styles.menuSub} numberOfLines={1}>{item.sub}</Text>
                  </View>
                  <Icon name="chevronRight" size={18} color={colors.textMuted} />
                </TouchableOpacity>
              ))}
            </View>
          ))}

          {/* Logout Button */}
          <TouchableOpacity
            style={styles.logoutBtn}
            onPress={() => setLogoutVisible(true)}
            activeOpacity={0.85}
          >
            <Icon name="logout" size={17} color={colors.error} />
            <Text style={styles.logoutText}>{t('profile.logout')}</Text>
          </TouchableOpacity>

          <Text style={styles.version}>
            {t('more.version')} {Constants.expoConfig?.version || '1.0.59'}
          </Text>
        </View>
      </ScrollView>

      {/* Logout Floating Bottom Sheet */}
      <LogoutConfirmModal
        visible={logoutVisible}
        loading={loggingOut}
        onCancel={() => setLogoutVisible(false)}
        onConfirm={confirmLogout}
      />

      {/* Floating Bottom Sheet 1: Photo Source Picker */}
      <Modal
        visible={photoSheetVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setPhotoSheetVisible(false)}
      >
        <View style={styles.sheetOverlay}>
          <Pressable
            style={styles.sheetBackdrop}
            onPress={() => setPhotoSheetVisible(false)}
          />
          <View style={[styles.sheetCard, { paddingBottom: Math.max(insets.bottom, 20) + 8 }]}>
            <View style={styles.sheetHandle} />
            <Text style={styles.sheetTitle}>{t('profileSheet.photoTitle')}</Text>
            <TouchableOpacity
              style={styles.sheetOptionRow}
              onPress={() => uploadFromSource('gallery')}
              activeOpacity={0.8}
            >
              <View style={[styles.sheetOptionIcon, { backgroundColor: isDark ? 'rgba(20, 184, 166, 0.18)' : '#ECFDF5' }]}>
                <Icon name="image" size={20} color={isDark ? '#2DD4BF' : '#0F766E'} />
              </View>
              <Text style={styles.sheetOptionText}>{t('profileSheet.pickGallery')}</Text>
              <Icon name="chevronRight" size={18} color={colors.textMuted} />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.sheetOptionRow}
              onPress={() => uploadFromSource('camera')}
              activeOpacity={0.8}
            >
              <View style={[styles.sheetOptionIcon, { backgroundColor: isDark ? 'rgba(14, 165, 233, 0.18)' : '#E0F2FE' }]}>
                <Icon name="camera" size={20} color={isDark ? '#38BDF8' : '#0284C7'} />
              </View>
              <Text style={styles.sheetOptionText}>{t('profileSheet.takePhoto')}</Text>
              <Icon name="chevronRight" size={18} color={colors.textMuted} />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.sheetCancelBtn}
              onPress={() => setPhotoSheetVisible(false)}
              activeOpacity={0.8}
            >
              <Text style={styles.sheetCancelText}>{t('common.cancel')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Floating Bottom Sheet 2: Vehicle Details */}
      <Modal
        visible={carSheetVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setCarSheetVisible(false)}
      >
        <View style={styles.sheetOverlay}>
          <Pressable
            style={styles.sheetBackdrop}
            onPress={() => setCarSheetVisible(false)}
          />
          <View style={[styles.sheetCard, { paddingBottom: Math.max(insets.bottom, 20) + 8 }]}>
            <View style={styles.sheetHandle} />
            <View style={styles.carSheetHeader}>
              <View style={styles.carSheetIcon}>
                <Icon name="car" size={24} color={isDark ? '#2DD4BF' : '#0F766E'} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.sheetTitleLeft}>{t('profileSheet.carSheetTitle')}</Text>
                <View style={styles.carSheetStatusRow}>
                  <Icon
                    name={driver?.is_verified ? 'shieldCheck' : 'clock'}
                    size={14}
                    color={driver?.is_verified ? colors.success : colors.warning}
                  />
                  <Text
                    style={[
                      styles.carSheetStatusText,
                      { color: driver?.is_verified ? colors.success : colors.warning },
                    ]}
                  >
                    {driver?.is_verified
                      ? t('profileSheet.statusVerified')
                      : t('profileSheet.statusPending')}
                  </Text>
                </View>
              </View>
            </View>

            <View style={styles.detailGrid}>
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>{t('profileSheet.carModel')}</Text>
                <Text style={styles.detailValue}>{driver?.car_model || '—'}</Text>
              </View>
              {!!driver?.car_number && (
                <View style={styles.detailRow}>
                  <Text style={styles.detailLabel}>{t('profileSheet.carNumber')}</Text>
                  <View style={styles.plateChip}>
                    <Text style={styles.plateChipText}>{driver.car_number}</Text>
                  </View>
                </View>
              )}
              {!!driver?.car_color && (
                <View style={styles.detailRow}>
                  <Text style={styles.detailLabel}>{t('profileSheet.carColor')}</Text>
                  <Text style={styles.detailValue}>{driver.car_color}</Text>
                </View>
              )}
              {!!driver?.car_year && (
                <View style={styles.detailRow}>
                  <Text style={styles.detailLabel}>{t('profileSheet.carYear')}</Text>
                  <Text style={styles.detailValue}>{driver.car_year}</Text>
                </View>
              )}
              {typeof driver?.seats === 'number' && driver.seats > 0 && (
                <View style={[styles.detailRow, { borderBottomWidth: 0 }]}>
                  <Text style={styles.detailLabel}>{t('profileSheet.carSeats')}</Text>
                  <Text style={styles.detailValue}>{driver.seats}</Text>
                </View>
              )}
            </View>

            <TouchableOpacity
              style={styles.sheetPrimaryBtn}
              onPress={() => {
                setCarSheetVisible(false);
                router.push(driver?.documents_submitted ? '/driver-info' : '/driver-documents');
              }}
              activeOpacity={0.85}
            >
              <Icon name="document" size={18} color="#FFFFFF" />
              <Text style={styles.sheetPrimaryBtnText}>{t('profileSheet.manageDocs')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Floating Bottom Sheet 3: Edit Profile */}
      <Modal
        visible={editVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setEditVisible(false)}
      >
        <KeyboardAvoidingView
          style={styles.sheetOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Pressable
            style={styles.sheetBackdrop}
            onPress={() => { if (!saving) setEditVisible(false); }}
          />
          <View style={[styles.sheetCard, { paddingBottom: Math.max(insets.bottom, 20) + 8 }]}>
            <View style={styles.sheetHandle} />
            <Text style={styles.sheetTitle}>{t('more.editProfileModalTitle')}</Text>

            <TouchableOpacity
              style={styles.modalAvatarWrap}
              onPress={() => {
                setEditVisible(false);
                setTimeout(() => setPhotoSheetVisible(true), 180);
              }}
              disabled={uploading}
              activeOpacity={0.8}
            >
              {avatarUri ? (
                <Image source={{ uri: avatarUri }} style={styles.modalAvatar} />
              ) : (
                <View style={styles.modalAvatar}>
                  <Text style={styles.avatarText}>
                    {driver?.first_name?.[0]?.toUpperCase() || '?'}
                  </Text>
                </View>
              )}
              <View style={styles.modalAvatarBadge}>
                <Icon name="camera" size={13} color="#FFFFFF" />
              </View>
            </TouchableOpacity>

            <Text style={styles.modalLabel}>{t('more.firstName')}</Text>
            <TextInput
              style={styles.modalInput}
              value={firstNameDraft}
              onChangeText={setFirstNameDraft}
              placeholder={t('more.firstName')}
              placeholderTextColor={colors.textMuted}
              autoCapitalize="words"
            />
            <Text style={styles.modalLabel}>{t('more.lastName')}</Text>
            <TextInput
              style={styles.modalInput}
              value={lastNameDraft}
              onChangeText={setLastNameDraft}
              placeholder={t('more.lastName')}
              placeholderTextColor={colors.textMuted}
              autoCapitalize="words"
            />

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnCancel]}
                onPress={() => setEditVisible(false)}
                disabled={saving}
                activeOpacity={0.8}
              >
                <Text style={styles.modalBtnCancelText}>{t('common.cancel')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnSave]}
                onPress={handleSaveProfile}
                disabled={saving}
                activeOpacity={0.85}
              >
                {saving ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={styles.modalBtnSaveText}>{t('common.save')}</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <YearInReviewModal
        visible={yearReviewVisible}
        onClose={() => setYearReviewVisible(false)}
      />
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors, isDark: boolean) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },
  scroll: { paddingBottom: spacing.xxl },
  headerGradient: {
    alignItems: 'center',
    paddingTop: spacing.md,
    paddingBottom: 46,
    paddingHorizontal: spacing.lg,
    borderBottomLeftRadius: 30,
    borderBottomRightRadius: 30,
    overflow: 'hidden',
  },
  heroOrbLarge: {
    position: 'absolute',
    width: 220,
    height: 220,
    borderRadius: 110,
    backgroundColor: 'rgba(255,255,255,0.06)',
    top: -70,
    right: -50,
  },
  heroOrbSmall: {
    position: 'absolute',
    width: 140,
    height: 140,
    borderRadius: 70,
    backgroundColor: 'rgba(94,234,212,0.08)',
    bottom: -40,
    left: -30,
  },
  headerTopRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
  },
  verifiedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(6, 78, 59, 0.45)',
    borderWidth: 1,
    borderColor: 'rgba(167, 243, 208, 0.28)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
  },
  verifiedBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#A7F3D0',
  },
  editPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(255,255,255,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
  },
  editPillText: { fontSize: 12, color: '#FFFFFF', fontWeight: '700' },
  avatarTouch: { position: 'relative', marginBottom: 12 },
  avatar: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: 'rgba(255,255,255,0.38)',
  },
  avatarText: { fontSize: 36, color: '#FFFFFF', fontWeight: '800' },
  avatarEdit: {
    position: 'absolute',
    right: -2,
    bottom: 0,
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#14B8A6',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2.5,
    borderColor: '#FFFFFF',
  },
  userName: { ...typography.h2, color: '#FFFFFF', fontWeight: '800' },
  userPhone: {
    fontSize: 14,
    color: 'rgba(255,255,255,0.8)',
    marginTop: 3,
    fontVariant: ['tabular-nums'],
  },
  body: { paddingHorizontal: 18, marginTop: -28 },
  balanceCardShadow: {
    borderRadius: 22,
    marginBottom: 14,
    shadowColor: '#064E3B',
    shadowOpacity: isDark ? 0.35 : 0.2,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
  balanceCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 18,
    borderRadius: 22,
    gap: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(94, 234, 212, 0.18)',
  },
  balanceOrb: {
    position: 'absolute',
    width: 120,
    height: 120,
    borderRadius: 60,
    backgroundColor: 'rgba(20, 184, 166, 0.14)',
    right: -24,
    top: -36,
  },
  balanceIconTile: {
    width: 46,
    height: 46,
    borderRadius: 15,
    backgroundColor: 'rgba(20, 184, 166, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(94, 234, 212, 0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  balanceLabel: { fontSize: 12, fontWeight: '600', color: 'rgba(204, 251, 241, 0.78)' },
  balanceValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 5,
    marginTop: 2,
    flexWrap: 'wrap',
  },
  balanceValue: {
    fontSize: 22,
    fontWeight: '800',
    color: '#FFFFFF',
    fontVariant: ['tabular-nums'],
  },
  balanceCurrency: {
    fontSize: 13,
    fontWeight: '700',
    color: '#5EEAD4',
  },
  balanceWarningRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  balanceWarning: { fontSize: 11.5, color: '#FCA5A5', fontWeight: '700' },
  topUpBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#5EEAD4',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
  },
  topUpBtnText: { fontSize: 13.5, fontWeight: '800', color: '#042F2E' },
  statsRow: { flexDirection: 'row', gap: 12, marginBottom: 14 },
  statBox: {
    flex: 1,
    backgroundColor: colors.card,
    paddingVertical: 16,
    paddingHorizontal: 14,
    borderRadius: 20,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: '#064E3B',
    shadowOpacity: isDark ? 0.2 : 0.05,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
  statIconTile: {
    width: 42,
    height: 42,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  statValue: {
    fontSize: 22,
    fontWeight: '800',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  statLabel: { fontSize: 12.5, color: colors.textSecondary, marginTop: 3, fontWeight: '500' },
  carCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.card,
    padding: 14,
    borderRadius: 20,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: '#064E3B',
    shadowOpacity: isDark ? 0.2 : 0.05,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
  carIconTile: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: isDark ? 'rgba(20, 184, 166, 0.16)' : '#ECFDF5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: { fontSize: 12, color: colors.textSecondary, fontWeight: '600' },
  cardValue: { fontSize: 15, fontWeight: '700', color: colors.text, marginTop: 2 },
  plateChip: {
    backgroundColor: isDark ? colors.elevated : '#F1F5F9',
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
  },
  plateChipText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: colors.text,
    letterSpacing: 0.5,
    fontVariant: ['tabular-nums'],
  },
  menuGroup: {
    backgroundColor: colors.card,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 14,
    overflow: 'hidden',
    shadowColor: '#064E3B',
    shadowOpacity: isDark ? 0.18 : 0.04,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 1,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 13,
    paddingHorizontal: 14,
  },
  menuItemBorder: {
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  menuIcon: {
    width: 42,
    height: 42,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  menuText: { flex: 1 },
  menuTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  menuSub: { fontSize: 12.5, color: colors.textSecondary, marginTop: 2 },
  logoutBtn: {
    paddingVertical: 15,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.errorLight,
    borderRadius: 18,
    marginTop: 2,
  },
  logoutText: { fontSize: 15, fontWeight: '700', color: colors.error },
  version: {
    fontSize: 12,
    color: colors.textMuted,
    textAlign: 'center',
    marginTop: 14,
  },
  // Floating Bottom Sheets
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
    marginBottom: 16,
  },
  sheetTitle: {
    ...typography.h3,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'center',
    marginBottom: 16,
  },
  sheetTitleLeft: {
    ...typography.h3,
    fontWeight: '800',
    color: colors.text,
  },
  sheetOptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 10,
  },
  sheetOptionIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetOptionText: {
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
  },
  sheetCancelBtn: {
    marginTop: 4,
    paddingVertical: 14,
    borderRadius: 16,
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  sheetCancelText: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  carSheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 16,
  },
  carSheetIcon: {
    width: 48,
    height: 48,
    borderRadius: 16,
    backgroundColor: isDark ? 'rgba(20, 184, 166, 0.18)' : '#ECFDF5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  carSheetStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 2,
  },
  carSheetStatusText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  detailGrid: {
    backgroundColor: colors.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
    marginBottom: 16,
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  detailLabel: {
    fontSize: 13.5,
    color: colors.textSecondary,
    fontWeight: '500',
  },
  detailValue: {
    fontSize: 14.5,
    color: colors.text,
    fontWeight: '700',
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
  sheetPrimaryBtnText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  modalAvatarWrap: {
    alignSelf: 'center',
    position: 'relative',
    marginBottom: 16,
  },
  modalAvatar: {
    width: 82,
    height: 82,
    borderRadius: 41,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalAvatarBadge: {
    position: 'absolute',
    right: -2,
    bottom: 0,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#14B8A6',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.card,
  },
  modalLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.textSecondary,
    marginBottom: 6,
  },
  modalInput: {
    fontSize: 15,
    color: colors.text,
    width: '100%',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 14,
  },
  modalActions: { flexDirection: 'row', gap: 12, width: '100%', marginTop: 4 },
  modalBtn: {
    flex: 1,
    paddingVertical: 15,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBtnCancel: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  modalBtnCancelText: { fontSize: 15, fontWeight: '700', color: colors.textSecondary },
  modalBtnSave: { backgroundColor: colors.primary },
  modalBtnSaveText: { fontSize: 15, fontWeight: '700', color: '#FFFFFF' },
});
