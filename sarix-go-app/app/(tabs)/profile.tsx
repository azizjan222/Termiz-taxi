import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Pressable,
  Alert,
  Linking,
  Platform,
  Image,
  Modal,
  TextInput,
  ActivityIndicator,
  KeyboardAvoidingView,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import * as ImagePicker from 'expo-image-picker';
import Constants from 'expo-constants';

import { Icon, type IconName } from '../../src/components/Icon';
import { LogoutConfirmModal } from '../../src/components/LogoutConfirmModal';
import { YearInReviewModal } from '../../src/components/YearInReviewModal';
import { useAuthStore } from '../../src/store/auth';
import { uploadProfilePhoto, updateProfile, changePhone } from '../../src/api/auth';
import { API_URL } from '../../src/api/client';
import { describeApiError } from '../../src/api/errors';
import { changeLanguage, SUPPORTED_LANGUAGES, type SupportedLanguage } from '../../src/i18n';
import { useThemeStore, type ThemeMode } from '../../src/store/theme';
import { typography, spacing, radius } from '../../src/theme';
import type { ThemeColors } from '../../src/theme/colors-themed';

// Driver app package on Play Market
const DRIVER_APP_PACKAGE = 'uz.sarixgo.driver';
const DRIVER_APP_PLAY_URL = `https://play.google.com/store/apps/details?id=${DRIVER_APP_PACKAGE}`;
const DRIVER_APP_INTENT = `market://details?id=${DRIVER_APP_PACKAGE}`;

const HERO_GRADIENT = ['#064E3B', '#0F766E', '#0D9488'] as const;
const DRIVER_CARD_GRADIENT = ['#0F172A', '#132A2E', '#0F4C45'] as const;

const THEMES: { mode: ThemeMode; labelKey: string; icon: IconName }[] = [
  { mode: 'auto', labelKey: 'settings.themeAuto', icon: 'themeAuto' },
  { mode: 'light', labelKey: 'settings.themeLight', icon: 'sun' },
  { mode: 'dark', labelKey: 'settings.themeDark', icon: 'moon' },
];

interface MenuItem {
  icon: IconName;
  labelKey: string;
  iconBg: string;
  iconColor: string;
  onPress: () => void;
}

function extractUzLocalDigits(raw?: string | null): string {
  const digits = (raw || '').replace(/\D/g, '');
  if (digits.startsWith('998') && digits.length >= 12) {
    return digits.slice(3, 12);
  }
  return digits.slice(0, 9);
}

function formatUzLocalPhone(local9: string): string {
  const d = local9.replace(/\D/g, '').slice(0, 9);
  const p1 = d.slice(0, 2);
  const p2 = d.slice(2, 5);
  const p3 = d.slice(5, 7);
  const p4 = d.slice(7, 9);
  return [p1, p2, p3, p4].filter(Boolean).join(' ');
}

export default function ProfileScreen() {
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const logout = useAuthStore((s) => s.logout);
  const colors = useThemeStore((s) => s.colors);
  const isDark = useThemeStore((s) => s.isDark);
  const themeMode = useThemeStore((s) => s.mode);
  const setThemeMode = useThemeStore((s) => s.setMode);
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);

  const [uploading, setUploading] = useState(false);
  const [editVisible, setEditVisible] = useState(false);
  const [photoSheetVisible, setPhotoSheetVisible] = useState(false);
  const [quickSettingsVisible, setQuickSettingsVisible] = useState(false);
  const [logoutVisible, setLogoutVisible] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [yearReviewVisible, setYearReviewVisible] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [phoneSheetVisible, setPhoneSheetVisible] = useState(false);
  const [phoneDigits, setPhoneDigits] = useState('');
  const [savingPhone, setSavingPhone] = useState(false);

  const aliveRef = useRef(true);
  useEffect(() => () => { aliveRef.current = false; }, []);
  const photoInFlightRef = useRef(false);
  const saveInFlightRef = useRef(false);
  const phoneSaveInFlightRef = useRef(false);

  const uploadFromSource = async (source: 'gallery' | 'camera') => {
    if (photoInFlightRef.current) return;
    photoInFlightRef.current = true;
    setPhotoSheetVisible(false);
    try {
      let result: ImagePicker.ImagePickerResult;
      if (source === 'camera') {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) {
          Alert.alert(t('common.error'), t('profile.cameraPermission'));
          return;
        }
        result = await ImagePicker.launchCameraAsync({
          mediaTypes: ['images'],
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.7,
        });
      } else {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) {
          Alert.alert(t('common.error'), t('profile.galleryPermission'));
          return;
        }
        result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.7,
        });
      }
      if (result.canceled || !result.assets?.[0]?.uri) return;
      setUploading(true);
      const { url } = await uploadProfilePhoto(result.assets[0].uri);
      const current = useAuthStore.getState().user;
      if (current) setUser({ ...current, profile_photo_url: url });
    } catch (e: any) {
      if (!aliveRef.current) return;
      Alert.alert(t('common.error'), describeApiError(e, t));
    } finally {
      photoInFlightRef.current = false;
      if (aliveRef.current) setUploading(false);
    }
  };

  const openEditModal = () => {
    setNameDraft(user?.first_name || '');
    setEditVisible(true);
  };

  const handleSaveProfile = async () => {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    try {
      const firstName = nameDraft.trim();
      if (!firstName) {
        Alert.alert(t('common.error'), t('profile.enterName'));
        return;
      }
      try {
        setSaving(true);
        const { user: updated } = await updateProfile({ first_name: firstName });
        const current = useAuthStore.getState().user;
        if (current) {
          setUser({ ...current, ...updated, first_name: updated?.first_name ?? firstName });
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

  const displayPhone =
    user?.contact_phone && !user.contact_phone.startsWith('google:')
      ? user.contact_phone
      : user?.phone && !user.phone.startsWith('google:')
      ? user.phone
      : '';

  const openChangePhoneModal = () => {
    setPhoneDigits(extractUzLocalDigits(displayPhone));
    setPhoneSheetVisible(true);
  };

  const handleSavePhone = async () => {
    if (phoneSaveInFlightRef.current) return;
    const local9 = extractUzLocalDigits(phoneDigits);
    if (local9.length !== 9) {
      Alert.alert(t('common.error'), t('profile.invalidPhone'));
      return;
    }
    const fullPhone = `+998${local9}`;
    phoneSaveInFlightRef.current = true;
    try {
      setSavingPhone(true);
      const res = await changePhone(fullPhone);
      const current = useAuthStore.getState().user;
      if (current) {
        setUser({
          ...current,
          ...(res.user || {}),
          phone: res.user?.phone ?? fullPhone,
          contact_phone: res.user?.contact_phone ?? fullPhone,
        });
      }
      if (aliveRef.current) {
        setPhoneSheetVisible(false);
        Alert.alert(t('common.done'), t('profile.phoneChangedSuccess'));
      }
    } catch (e: any) {
      if (!aliveRef.current) return;
      Alert.alert(t('common.error'), describeApiError(e, t));
    } finally {
      phoneSaveInFlightRef.current = false;
      if (aliveRef.current) setSavingPhone(false);
    }
  };

  const confirmLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logout();
      setLogoutVisible(false);
      router.replace('/(auth)/language');
    } finally {
      if (aliveRef.current) setLoggingOut(false);
    }
  };

  const openDriverApp = async () => {
    try {
      if (Platform.OS === 'android') {
        const supported = await Linking.canOpenURL(DRIVER_APP_INTENT);
        if (supported) {
          await Linking.openURL(DRIVER_APP_INTENT);
          return;
        }
      }
      await Linking.openURL(DRIVER_APP_PLAY_URL);
    } catch {
      await Linking.openURL(DRIVER_APP_PLAY_URL).catch(() => {});
    }
  };

  const avatarUri = user?.profile_photo_url
    ? (user.profile_photo_url.startsWith('http')
      ? user.profile_photo_url
      : `${API_URL}${user.profile_photo_url}`)
    : null;

  const menuGroups: MenuItem[][] = [
    [
      {
        icon: 'star',
        labelKey: 'yearReview.menuTitle',
        iconBg: isDark ? 'rgba(251, 191, 36, 0.2)' : '#FEF3C7',
        iconColor: isDark ? '#FDE68A' : '#D97706',
        onPress: () => setYearReviewVisible(true),
      },
      {
        icon: 'gift',
        labelKey: 'profile.inviteFriends',
        iconBg: isDark ? 'rgba(16, 185, 129, 0.18)' : '#ECFDF5',
        iconColor: isDark ? '#34D399' : '#059669',
        onPress: () => router.push('/referral'),
      },
      {
        icon: 'history',
        labelKey: 'profile.orderHistory',
        iconBg: isDark ? 'rgba(20, 184, 166, 0.18)' : '#F0FDFA',
        iconColor: isDark ? '#2DD4BF' : '#0F766E',
        onPress: () => router.push('/(tabs)/history'),
      },
      {
        icon: 'location',
        labelKey: 'profile.savedAddresses',
        iconBg: isDark ? 'rgba(14, 165, 233, 0.18)' : '#E0F2FE',
        iconColor: isDark ? '#38BDF8' : '#0284C7',
        onPress: () => router.push('/saved-addresses'),
      },
    ],
    [
      {
        icon: 'phone',
        labelKey: 'profile.changePhone',
        iconBg: isDark ? 'rgba(16, 185, 129, 0.18)' : '#ECFDF5',
        iconColor: isDark ? '#34D399' : '#059669',
        onPress: openChangePhoneModal,
      },
      {
        icon: 'card',
        labelKey: 'profile.paymentMethods',
        iconBg: isDark ? 'rgba(20, 184, 166, 0.18)' : '#CCFBF1',
        iconColor: isDark ? '#5EEAD4' : '#0F766E',
        onPress: () => Alert.alert(t('common.comingSoon')),
      },
      {
        icon: 'notification',
        labelKey: 'profile.notifications',
        iconBg: isDark ? 'rgba(245, 158, 11, 0.18)' : '#FEF3C7',
        iconColor: isDark ? '#FBBF24' : '#D97706',
        onPress: () => router.push('/notifications'),
      },
      {
        icon: 'tag',
        labelKey: 'profile.promoCodes',
        iconBg: isDark ? 'rgba(16, 185, 129, 0.18)' : '#D1FAE5',
        iconColor: isDark ? '#34D399' : '#047857',
        onPress: () => Alert.alert(t('common.comingSoon')),
      },
    ],
    [
      {
        icon: 'robot',
        labelKey: 'ai.title',
        iconBg: isDark ? 'rgba(20, 184, 166, 0.18)' : '#ECFDF5',
        iconColor: isDark ? '#2DD4BF' : '#0F766E',
        onPress: () => router.push('/ai-chat'),
      },
      {
        icon: 'chat',
        labelKey: 'profile.helpSupport',
        iconBg: isDark ? 'rgba(14, 165, 233, 0.18)' : '#E0F2FE',
        iconColor: isDark ? '#38BDF8' : '#0369A1',
        onPress: () => router.push('/support'),
      },
      {
        icon: 'settings',
        labelKey: 'profile.settings',
        iconBg: isDark ? 'rgba(148, 163, 184, 0.18)' : '#F1F5F9',
        iconColor: isDark ? '#CBD5E1' : '#475569',
        onPress: () => router.push('/settings'),
      },
    ],
  ];

  const currentLang = (i18n.language as SupportedLanguage) || 'uz';

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {/* Emerald-Teal Fintech Hero Header */}
        <LinearGradient
          colors={HERO_GRADIENT}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.headerBand}
        >
          <View style={styles.heroOrbLarge} pointerEvents="none" />
          <View style={styles.heroOrbSmall} pointerEvents="none" />

          <View style={styles.headerTopRow}>
            <TouchableOpacity
              style={styles.quickBtn}
              onPress={() => setQuickSettingsVisible(true)}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={t('profile.quickSettingsTitle')}
            >
              <Icon name="palette" size={16} color="#FFFFFF" />
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.editPill}
              onPress={openEditModal}
              activeOpacity={0.85}
            >
              <Icon name="edit" size={13} color="#FFFFFF" />
              <Text style={styles.editPillText}>{t('common.edit')}</Text>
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
                  {user?.first_name?.[0]?.toUpperCase() || '?'}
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

          <Text style={styles.userName} numberOfLines={1}>
            {user?.first_name || ''}
          </Text>
          <TouchableOpacity
            style={styles.userPhonePill}
            onPress={openChangePhoneModal}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={t('profile.changePhone')}
          >
            <Text style={styles.userPhone}>{displayPhone || 'Google'}</Text>
            <Icon name="edit" size={12} color="rgba(255,255,255,0.85)" />
          </TouchableOpacity>
        </LinearGradient>

        <View style={styles.body}>
          {/* Metallic Dark-Emerald Become Driver Card */}
          <TouchableOpacity
            onPress={openDriverApp}
            activeOpacity={0.92}
            style={styles.driverWrap}
          >
            <LinearGradient
              colors={DRIVER_CARD_GRADIENT}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.driverBanner}
            >
              <View style={styles.driverOrb} pointerEvents="none" />
              <View style={styles.driverIconTile}>
                <Icon name="driver" size={23} color="#5EEAD4" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.driverTitle}>{t('profile.becomeDriver')}</Text>
                <Text style={styles.driverSubtitle}>{t('becomeDriver.subtitle')}</Text>
              </View>
              <View style={styles.driverArrow}>
                <Icon name="arrowRight" size={16} color="#042F2E" />
              </View>
            </LinearGradient>
          </TouchableOpacity>

          {/* Grouped Clean Menu Cards */}
          {menuGroups.map((group, gIdx) => (
            <View key={gIdx} style={styles.menuGroup}>
              {group.map((item, idx) => (
                <TouchableOpacity
                  key={item.labelKey}
                  style={[
                    styles.menuItem,
                    idx < group.length - 1 && styles.menuItemBorder,
                  ]}
                  onPress={item.onPress}
                  activeOpacity={0.75}
                >
                  <View style={[styles.menuIconTile, { backgroundColor: item.iconBg }]}>
                    <Icon name={item.icon} size={20} color={item.iconColor} />
                  </View>
                  <Text style={styles.menuLabel}>{t(item.labelKey)}</Text>
                  <Icon name="chevronRight" size={18} color={colors.textMuted} />
                </TouchableOpacity>
              ))}
            </View>
          ))}

          {/* Logout */}
          <TouchableOpacity
            style={styles.logoutButton}
            onPress={() => setLogoutVisible(true)}
            activeOpacity={0.85}
          >
            <Icon name="logout" size={17} color={colors.error} />
            <Text style={styles.logoutText}>{t('profile.logout')}</Text>
          </TouchableOpacity>

          <Text style={styles.version}>
            {t('profile.version', { version: Constants.expoConfig?.version || '1.0.51' })}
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
            <Text style={styles.sheetTitle}>{t('profile.photoSheetTitle')}</Text>
            <TouchableOpacity
              style={styles.sheetOptionRow}
              onPress={() => uploadFromSource('gallery')}
              activeOpacity={0.8}
            >
              <View style={[styles.sheetOptionIcon, { backgroundColor: isDark ? 'rgba(20, 184, 166, 0.18)' : '#ECFDF5' }]}>
                <Icon name="image" size={20} color={isDark ? '#2DD4BF' : '#0F766E'} />
              </View>
              <Text style={styles.sheetOptionText}>{t('profile.pickGallery')}</Text>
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
              <Text style={styles.sheetOptionText}>{t('profile.takePhoto')}</Text>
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

      {/* Floating Bottom Sheet 2: Quick Settings (Theme + Language) */}
      <Modal
        visible={quickSettingsVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setQuickSettingsVisible(false)}
      >
        <View style={styles.sheetOverlay}>
          <Pressable
            style={styles.sheetBackdrop}
            onPress={() => setQuickSettingsVisible(false)}
          />
          <View style={[styles.sheetCard, { paddingBottom: Math.max(insets.bottom, 20) + 8 }]}>
            <View style={styles.sheetHandle} />
            <Text style={styles.sheetTitle}>{t('profile.quickSettingsTitle')}</Text>

            <Text style={styles.quickSectionLabel}>{t('settings.theme')}</Text>
            <View style={styles.themeRow}>
              {THEMES.map((item) => {
                const active = themeMode === item.mode;
                return (
                  <TouchableOpacity
                    key={item.mode}
                    style={[styles.themeChip, active && styles.themeChipActive]}
                    onPress={() => setThemeMode(item.mode)}
                    activeOpacity={0.8}
                  >
                    <Icon
                      name={item.icon}
                      size={18}
                      color={active ? '#FFFFFF' : colors.textSecondary}
                    />
                    <Text
                      style={[styles.themeChipText, active && styles.themeChipTextActive]}
                      numberOfLines={1}
                    >
                      {t(item.labelKey)}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={[styles.quickSectionLabel, { marginTop: 14 }]}>
              {t('settings.language')}
            </Text>
            <View style={styles.langGrid}>
              {SUPPORTED_LANGUAGES.map((lang) => {
                const active = currentLang === lang.code;
                return (
                  <TouchableOpacity
                    key={lang.code}
                    style={[styles.langChip, active && styles.langChipActive]}
                    onPress={() => {
                      changeLanguage(lang.code);
                    }}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.langFlag}>{lang.flag}</Text>
                    <Text
                      style={[styles.langLabel, active && styles.langLabelActive]}
                      numberOfLines={1}
                    >
                      {lang.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <TouchableOpacity
              style={[styles.sheetCancelBtn, { marginTop: 14 }]}
              onPress={() => setQuickSettingsVisible(false)}
              activeOpacity={0.8}
            >
              <Text style={styles.sheetCancelText}>{t('common.done')}</Text>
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
            <Text style={styles.sheetTitle}>{t('profile.editTitle')}</Text>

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
                    {user?.first_name?.[0]?.toUpperCase() || '?'}
                  </Text>
                </View>
              )}
              <View style={styles.modalAvatarBadge}>
                <Icon name="camera" size={13} color="#FFFFFF" />
              </View>
            </TouchableOpacity>

            <Text style={styles.modalLabel}>{t('common.name')}</Text>
            <TextInput
              style={styles.modalInput}
              value={nameDraft}
              onChangeText={setNameDraft}
              placeholder={t('common.name')}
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

      {/* Floating Bottom Sheet 4: Change Phone Number */}
      <Modal
        visible={phoneSheetVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => { if (!savingPhone) setPhoneSheetVisible(false); }}
      >
        <KeyboardAvoidingView
          style={styles.sheetOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Pressable
            style={styles.sheetBackdrop}
            onPress={() => { if (!savingPhone) setPhoneSheetVisible(false); }}
          />
          <View style={[styles.sheetCard, { paddingBottom: Math.max(insets.bottom, 20) + 8 }]}>
            <View style={styles.sheetHandle} />
            <Text style={styles.sheetTitle}>{t('profile.changePhoneTitle')}</Text>

            {!!displayPhone && (
              <View style={styles.currentPhoneRow}>
                <Text style={styles.currentPhoneLabel}>{t('profile.currentPhone')}</Text>
                <Text style={styles.currentPhoneValue}>{displayPhone}</Text>
              </View>
            )}

            <Text style={styles.modalLabel}>{t('profile.newPhoneLabel')}</Text>
            <View style={styles.phoneInputWrap}>
              <Text style={styles.phonePrefix}>+998</Text>
              <TextInput
                style={styles.phoneInput}
                value={formatUzLocalPhone(phoneDigits)}
                onChangeText={(txt) => setPhoneDigits(extractUzLocalDigits(txt))}
                placeholder="90 123 45 67"
                placeholderTextColor={colors.textMuted}
                keyboardType="phone-pad"
                maxLength={14}
                editable={!savingPhone}
              />
            </View>
            <Text style={styles.phoneHint}>{t('profile.changePhoneHint')}</Text>

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnCancel]}
                onPress={() => setPhoneSheetVisible(false)}
                disabled={savingPhone}
                activeOpacity={0.8}
              >
                <Text style={styles.modalBtnCancelText}>{t('common.cancel')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnSave]}
                onPress={handleSavePhone}
                disabled={savingPhone}
                activeOpacity={0.85}
              >
                {savingPhone ? (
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
  headerBand: {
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
  quickBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
    alignItems: 'center',
    justifyContent: 'center',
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
  userPhonePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 5,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  userPhone: {
    fontSize: 14,
    color: 'rgba(255,255,255,0.9)',
    fontVariant: ['tabular-nums'],
  },
  body: { paddingHorizontal: 18, marginTop: -28 },
  driverWrap: {
    borderRadius: 22,
    marginBottom: 14,
    shadowColor: '#064E3B',
    shadowOpacity: isDark ? 0.35 : 0.2,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 5,
  },
  driverBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    borderRadius: 22,
    gap: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(94, 234, 212, 0.18)',
  },
  driverOrb: {
    position: 'absolute',
    width: 110,
    height: 110,
    borderRadius: 55,
    backgroundColor: 'rgba(20, 184, 166, 0.14)',
    right: -24,
    top: -32,
  },
  driverIconTile: {
    width: 46,
    height: 46,
    borderRadius: 15,
    backgroundColor: 'rgba(20, 184, 166, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(94, 234, 212, 0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  driverTitle: { fontSize: 15.5, fontWeight: '800', color: '#FFFFFF' },
  driverSubtitle: {
    fontSize: 12.5,
    color: 'rgba(204, 251, 241, 0.82)',
    marginTop: 2,
  },
  driverArrow: {
    width: 32,
    height: 32,
    borderRadius: 12,
    backgroundColor: '#5EEAD4',
    alignItems: 'center',
    justifyContent: 'center',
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
  menuIconTile: {
    width: 40,
    height: 40,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  menuLabel: { fontSize: 15, fontWeight: '600', color: colors.text, flex: 1 },
  logoutButton: {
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
  quickSectionLabel: {
    fontSize: 12.5,
    fontWeight: '700',
    color: colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    marginBottom: 8,
  },
  themeRow: {
    flexDirection: 'row',
    gap: 8,
  },
  themeChip: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderRadius: 14,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  themeChipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  themeChipText: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  themeChipTextActive: {
    color: '#FFFFFF',
  },
  langGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  langChip: {
    width: '48.5%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: 14,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  langChipActive: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.primary,
  },
  langFlag: { fontSize: 17 },
  langLabel: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.text,
  },
  langLabelActive: {
    fontWeight: '800',
    color: isDark ? '#2DD4BF' : colors.primary,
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
    marginBottom: 16,
  },
  modalActions: { flexDirection: 'row', gap: 12, width: '100%' },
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
  currentPhoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: colors.border,
  },
  currentPhoneLabel: {
    fontSize: 13,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  currentPhoneValue: {
    fontSize: 14,
    color: colors.text,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  phoneInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    paddingHorizontal: 14,
    marginBottom: 8,
  },
  phonePrefix: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.text,
    marginRight: 8,
    fontVariant: ['tabular-nums'],
  },
  phoneInput: {
    flex: 1,
    fontSize: 16,
    fontWeight: '600',
    color: colors.text,
    paddingVertical: 12,
    fontVariant: ['tabular-nums'],
  },
  phoneHint: {
    fontSize: 12.5,
    color: colors.textSecondary,
    lineHeight: 18,
    marginBottom: 16,
  },
});
