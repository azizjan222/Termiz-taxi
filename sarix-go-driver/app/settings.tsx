import React, { useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, Linking, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';

import { Icon, IconText, type IconName } from '../src/components/Icon';
import { changeLanguage, SUPPORTED_LANGUAGES, SupportedLanguage } from '../src/i18n';
import { playNewOrderAlert } from '../src/services/notifications';
import { useThemeStore, type ThemeMode } from '../src/store/theme';
import { useOtaUpdateStore } from '../src/store/otaUpdate';
import { typography, spacing, radius } from '../src/theme';

export default function SettingsScreen() {
  const { t, i18n } = useTranslation();
  const colors = useThemeStore((s) => s.colors);
  const themeMode = useThemeStore((s) => s.mode);
  const setThemeMode = useThemeStore((s) => s.setMode);
  const [currentLang, setCurrentLang] = useState<SupportedLanguage>(
    (i18n.language as SupportedLanguage) || 'uz'
  );
  const [testingSound, setTestingSound] = useState(false);
  const [soundTestState, setSoundTestState] = useState<'idle' | 'ok' | 'denied'>('idle');
  const otaStatus = useOtaUpdateStore((s) => s.status);
  const checkForUpdate = useOtaUpdateStore((s) => s.checkForUpdate);
  const openUpdateModal = useOtaUpdateStore((s) => s.openModal);
  const appVersion = Constants.expoConfig?.version || '1.0.59';

  const THEMES: { mode: ThemeMode; label: string; icon: IconName }[] = [
    { mode: 'auto', label: t('settings.themeAuto'), icon: 'themeAuto' },
    { mode: 'light', label: t('settings.themeLight'), icon: 'sun' },
    { mode: 'dark', label: t('settings.themeDark'), icon: 'moon' },
  ];

  const handleLanguageChange = async (code: SupportedLanguage) => {
    await changeLanguage(code);
    setCurrentLang(code);
  };

  const handleTestNotificationSound = async () => {
    if (testingSound) return;
    setTestingSound(true);
    try {
      const perm = await Notifications.getPermissionsAsync();
      let granted = perm.status === 'granted';
      if (!granted && perm.canAskAgain !== false) {
        const req = await Notifications.requestPermissionsAsync();
        granted = req.status === 'granted';
      }
      if (!granted) {
        setSoundTestState('denied');
        return;
      }
      await playNewOrderAlert();
      setSoundTestState('ok');
    } catch {
      setSoundTestState('denied');
    } finally {
      setTestingSound(false);
    }
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.surface }]} edges={['top']}>
      <View style={[styles.header, { backgroundColor: colors.background }]}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <Icon name="back" size={26} color={colors.primary} />
        </TouchableOpacity>
        <Text style={[styles.title, { color: colors.text }]}>{t('settings.title')}</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView contentContainerStyle={styles.scroll}>
        <IconText
          name="language"
          size={14}
          color={colors.textSecondary}
          textStyle={[styles.sectionTitle, { color: colors.textSecondary }]}
        >
          {t('settings.language')}
        </IconText>
        <View style={[styles.card, { backgroundColor: colors.background }]}>
          {SUPPORTED_LANGUAGES.map((lang) => {
            const selected = currentLang === lang.code;
            return (
              <TouchableOpacity
                key={lang.code}
                style={[styles.option, { borderBottomColor: colors.divider }]}
                onPress={() => handleLanguageChange(lang.code)}
                activeOpacity={0.7}
              >
                <Text style={styles.optionFlag}>{lang.flag}</Text>
                <Text style={[styles.optionLabel, { color: colors.text }, selected && styles.bold]}>
                  {lang.label}
                </Text>
                {selected && <Icon name="check" size={16} color={colors.success} />}
              </TouchableOpacity>
            );
          })}
        </View>

        <IconText
          name="palette"
          size={14}
          color={colors.textSecondary}
          textStyle={[styles.sectionTitle, { color: colors.textSecondary }]}
        >
          {t('settings.theme')}
        </IconText>
        <View style={[styles.card, { backgroundColor: colors.background }]}>
          {THEMES.map((theme) => {
            const selected = themeMode === theme.mode;
            return (
              <TouchableOpacity
                key={theme.mode}
                style={[styles.option, { borderBottomColor: colors.divider }]}
                onPress={() => setThemeMode(theme.mode)}
                activeOpacity={0.7}
              >
                <Icon name={theme.icon} size={22} color={colors.textSecondary} style={styles.optionFlag} />
                <Text style={[styles.optionLabel, { color: colors.text }, selected && styles.bold]}>
                  {theme.label}
                </Text>
                {selected && <Icon name="check" size={16} color={colors.success} />}
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Order sound & notification self-test */}
        <IconText
          name="notification"
          size={14}
          color={colors.textSecondary}
          textStyle={[styles.sectionTitle, { color: colors.textSecondary }]}
        >
          {t('settings.soundTestSection')}
        </IconText>
        <View style={[styles.card, { backgroundColor: colors.background, padding: spacing.md }]}>
          <Text style={[styles.soundDesc, { color: colors.textSecondary }]}>
            {t('settings.soundTestDesc')}
          </Text>
          <TouchableOpacity
            style={[styles.soundTestBtn, { backgroundColor: colors.primary }]}
            onPress={handleTestNotificationSound}
            disabled={testingSound}
            activeOpacity={0.85}
          >
            {testingSound ? (
              <ActivityIndicator size="small" color={colors.textOnPrimary} />
            ) : (
              <>
                <Icon name="notification" size={18} color={colors.textOnPrimary} />
                <Text style={[styles.soundTestBtnText, { color: colors.textOnPrimary }]}>
                  {t('settings.soundTestBtn')}
                </Text>
              </>
            )}
          </TouchableOpacity>
          {soundTestState === 'ok' && (
            <View style={[styles.soundFeedback, { backgroundColor: colors.successLight }]}>
              <Icon name="accepted" size={16} color={colors.success} />
              <Text style={[styles.soundFeedbackText, { color: colors.success }]}>
                {t('settings.soundTestOk')}
              </Text>
            </View>
          )}
          {soundTestState === 'denied' && (
            <View style={[styles.soundFeedback, { backgroundColor: colors.errorLight }]}>
              <Icon name="warning" size={16} color={colors.error} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.soundFeedbackText, { color: colors.error }]}>
                  {t('settings.soundTestDenied')}
                </Text>
                <TouchableOpacity
                  onPress={() => Linking.openSettings().catch(() => {})}
                  style={{ marginTop: 6 }}
                >
                  <Text style={[styles.openSettingsLink, { color: colors.primary }]}>
                    {t('settings.openPhoneSettings')} →
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>

        {/* In-App Update Check */}
        <IconText
          name="refresh"
          size={14}
          color={colors.textSecondary}
          textStyle={[styles.sectionTitle, { color: colors.textSecondary }]}
        >
          {t('inAppUpdate.settingsSection')}
        </IconText>
        <View style={[styles.card, { backgroundColor: colors.background }]}>
          <TouchableOpacity
            style={[styles.option, { borderBottomWidth: 0 }]}
            onPress={() => {
              if (otaStatus === 'available' || otaStatus === 'ready') {
                openUpdateModal();
              } else {
                checkForUpdate({ manual: true, openModalIfAvailable: true });
              }
            }}
            disabled={otaStatus === 'checking' || otaStatus === 'downloading'}
            activeOpacity={0.75}
          >
            <Icon name="refresh" size={20} color={colors.primary} style={styles.optionFlag} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.optionLabel, { color: colors.text }]}>
                {otaStatus === 'available'
                  ? t('inAppUpdate.updateNow')
                  : t('inAppUpdate.checkBtn')}
              </Text>
              <Text style={[styles.updateSub, { color: colors.textSecondary }]}>
                {otaStatus === 'checking'
                  ? t('inAppUpdate.checking')
                  : otaStatus === 'upToDate'
                    ? t('inAppUpdate.upToDate', { version: appVersion })
                    : otaStatus === 'available'
                      ? t('inAppUpdate.availableInline')
                      : otaStatus === 'error'
                        ? t('inAppUpdate.checkErrorInline')
                        : t('inAppUpdate.currentVersion', { version: appVersion })}
              </Text>
            </View>
            {otaStatus === 'checking' || otaStatus === 'downloading' ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : otaStatus === 'upToDate' ? (
              <Icon name="check" size={18} color={colors.success} />
            ) : (
              <Icon name="chevronRight" size={18} color={colors.textMuted} />
            )}
          </TouchableOpacity>
        </View>

        {/* Qo'llanma + Yordam / FAQ + Foydalanish shartlari — reference screens, grouped
            together at the bottom. */}
        <View style={[styles.card, { backgroundColor: colors.background, marginTop: spacing.lg }]}>
          <TouchableOpacity
            style={[styles.option, { borderBottomColor: colors.divider }]}
            onPress={() => router.push('/guide')}
            activeOpacity={0.7}
          >
            <Icon name="book" size={20} color={colors.textSecondary} style={styles.optionFlag} />
            <Text style={[styles.optionLabel, { color: colors.text }]}>{t('settings.guide')}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.option, { borderBottomColor: colors.divider }]}
            onPress={() => router.push('/faq')}
            activeOpacity={0.7}
          >
            <Icon name="help" size={20} color={colors.textSecondary} style={styles.optionFlag} />
            <Text style={[styles.optionLabel, { color: colors.text }]}>{t('settings.faq')}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.option, { borderBottomWidth: 0 }]}
            onPress={() => router.push('/terms')}
            activeOpacity={0.7}
          >
            <Icon name="document" size={20} color={colors.textSecondary} style={styles.optionFlag} />
            <Text style={[styles.optionLabel, { color: colors.text }]}>{t('settings.terms')}</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  backBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  backIcon: { fontSize: 28 },
  title: { ...typography.h3 },
  scroll: { padding: spacing.lg },
  sectionTitle: { ...typography.bodyBold, marginBottom: spacing.sm, marginTop: spacing.md },
  card: { borderRadius: radius.md, overflow: 'hidden' },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    borderBottomWidth: 1,
  },
  optionFlag: { fontSize: 24, marginRight: spacing.md, width: 32 },
  optionLabel: { flex: 1, ...typography.body },
  updateSub: { ...typography.small, marginTop: 2 },
  bold: { fontWeight: '700' },
  check: { ...typography.h3, fontWeight: '700' },
  soundDesc: { ...typography.caption, marginBottom: spacing.md, lineHeight: 19 },
  soundTestBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: radius.md,
  },
  soundTestBtnText: { ...typography.bodyBold, fontSize: 14 },
  soundFeedback: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: spacing.sm + 2,
    borderRadius: radius.md,
    marginTop: spacing.sm + 2,
  },
  soundFeedbackText: { ...typography.small, fontWeight: '700', flex: 1, lineHeight: 18 },
  openSettingsLink: { ...typography.small, fontWeight: '800' },
});
