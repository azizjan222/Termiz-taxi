import React, { useEffect, useMemo, useState } from 'react';
import {
  Animated,
  Easing,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useTranslation } from 'react-i18next';

import { useOtaUpdateStore } from '../store/otaUpdate';
import { useThemeStore } from '../store/theme';
import { radius, spacing, typography } from '../theme';
import type { ThemeColors } from '../theme/colors-themed';

interface InAppUpdateModalProps {
  /** Suppress when a higher-priority full-screen blocker (force update / maintenance) is active. */
  suppressed?: boolean;
}

const HERO_GRADIENT_DEFAULT = ['#064E3B', '#0F766E', '#0D9488'] as const;
const HERO_GRADIENT_READY = ['#065F46', '#059669', '#10B981'] as const;
const HERO_GRADIENT_ERROR = ['#7F1D1D', '#B91C1C', '#DC2626'] as const;

export const InAppUpdateModal: React.FC<InAppUpdateModalProps> = ({ suppressed = false }) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const colors = useThemeStore((s) => s.colors);
  const isDark = useThemeStore((s) => s.isDark);
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);

  const status = useOtaUpdateStore((s) => s.status);
  const source = useOtaUpdateStore((s) => s.source);
  const visible = useOtaUpdateStore((s) => s.visible);
  const progress = useOtaUpdateStore((s) => s.progress);
  const bytesDownloaded = useOtaUpdateStore((s) => s.bytesDownloaded);
  const totalBytesToDownload = useOtaUpdateStore((s) => s.totalBytesToDownload);
  const downloadAndInstall = useOtaUpdateStore((s) => s.downloadAndInstall);
  const restartNow = useOtaUpdateStore((s) => s.restartNow);
  const dismissModal = useOtaUpdateStore((s) => s.dismissModal);

  const shouldShow =
    !suppressed &&
    visible &&
    (status === 'available' || status === 'downloading' || status === 'ready' || status === 'error');

  const [progressAnim] = useState(() => new Animated.Value(0));
  const [pulseAnim] = useState(() => new Animated.Value(1));

  useEffect(() => {
    Animated.timing(progressAnim, {
      toValue: progress,
      duration: 240,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [progress, progressAnim]);

  useEffect(() => {
    if (status !== 'downloading') {
      pulseAnim.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.08,
          duration: 650,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 650,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [status, pulseAnim]);

  const isDownloading = status === 'downloading';
  const isReady = status === 'ready';
  const isError = status === 'error';

  const heroColors = isError
    ? HERO_GRADIENT_ERROR
    : isReady
      ? HERO_GRADIENT_READY
      : HERO_GRADIENT_DEFAULT;

  const iconName = isError
    ? 'cloud-alert-outline'
    : isReady
      ? 'check-decagram'
      : isDownloading
        ? 'cloud-download-outline'
        : 'rocket-launch-outline';

  const progressWidth = progressAnim.interpolate({
    inputRange: [0, 100],
    outputRange: ['0%', '100%'],
  });

  const canDismiss = !isDownloading || source === 'play';
  const showSizeProgress = source === 'play' && totalBytesToDownload > 0;
  const formattedSize = showSizeProgress
    ? `${(bytesDownloaded / (1024 * 1024)).toFixed(1)} / ${(totalBytesToDownload / (1024 * 1024)).toFixed(1)} MB`
    : null;

  return (
    <Modal
      visible={shouldShow}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        if (canDismiss) dismissModal();
      }}
    >
      <View style={styles.overlay}>
        <Pressable
          style={styles.backdrop}
          onPress={() => {
            if (canDismiss) dismissModal();
          }}
        />
        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) + 12 }]}>
          <View style={styles.handle} />

          {/* Modern gradient hero banner */}
          <LinearGradient
            colors={heroColors}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.hero}
          >
            <View style={styles.heroWatermark} pointerEvents="none">
              <MaterialCommunityIcons name="star-four-points" size={96} color="#FFFFFF" />
            </View>
            <Animated.View style={[styles.iconHalo, { transform: [{ scale: pulseAnim }] }]}>
              <MaterialCommunityIcons name={iconName} size={34} color="#FFFFFF" />
            </Animated.View>
            <Text style={styles.heroKicker}>
              {isReady
                ? t('inAppUpdate.kickerReady')
                : isDownloading
                  ? t('inAppUpdate.kickerDownloading')
                  : isError
                    ? t('inAppUpdate.kickerError')
                    : t('inAppUpdate.kickerAvailable')}
            </Text>
            <Text style={styles.heroTitle}>
              {isReady
                ? t('inAppUpdate.readyTitle')
                : isDownloading
                  ? t('inAppUpdate.downloadingTitle')
                  : isError
                    ? t('inAppUpdate.errorTitle')
                    : t('inAppUpdate.title')}
            </Text>
            <Text style={styles.heroSub}>
              {isReady
                ? t('inAppUpdate.readySub')
                : isDownloading
                  ? t('inAppUpdate.downloadingSub')
                  : isError
                    ? t('inAppUpdate.errorSub')
                    : t('inAppUpdate.subtitle')}
            </Text>
          </LinearGradient>

          {/* Body: either live progress bar OR concise update highlights */}
          <View style={styles.body}>
            {isDownloading || isReady ? (
              <View style={styles.progressCard}>
                <View style={styles.progressHeader}>
                  <Text style={styles.progressLabel}>
                    {isReady
                      ? t('inAppUpdate.stepRestarting')
                      : progress < 45
                        ? t('inAppUpdate.stepDownloading')
                        : t('inAppUpdate.stepApplying')}
                  </Text>
                  <Text style={styles.progressPercent}>{Math.round(progress)}%</Text>
                </View>
                <View style={styles.progressTrack}>
                  <Animated.View style={[styles.progressFill, { width: progressWidth }]} />
                </View>
                <Text style={styles.progressHint}>
                  {formattedSize
                    ? `${formattedSize} • ${t('inAppUpdate.keepOpenHint')}`
                    : t('inAppUpdate.keepOpenHint')}
                </Text>
              </View>
            ) : (
              <View style={styles.highlights}>
                <View style={styles.highlightRow}>
                  <View style={styles.highlightIcon}>
                    <MaterialCommunityIcons name="lightning-bolt" size={18} color={colors.primary} />
                  </View>
                  <Text style={styles.highlightText}>{t('inAppUpdate.benefitNoStore')}</Text>
                </View>
                <View style={styles.highlightRow}>
                  <View style={styles.highlightIcon}>
                    <MaterialCommunityIcons name="shield-check-outline" size={18} color={colors.primary} />
                  </View>
                  <Text style={styles.highlightText}>{t('inAppUpdate.benefitSafeData')}</Text>
                </View>
                <View style={styles.highlightRow}>
                  <View style={styles.highlightIcon}>
                    <MaterialCommunityIcons name="clock-fast" size={18} color={colors.primary} />
                  </View>
                  <Text style={styles.highlightText}>{t('inAppUpdate.benefitFast')}</Text>
                </View>
              </View>
            )}

            {/* Action buttons */}
            {isReady ? (
              <TouchableOpacity
                style={styles.primaryBtnWrap}
                onPress={restartNow}
                activeOpacity={0.88}
                accessibilityRole="button"
              >
                <LinearGradient
                  colors={['#059669', '#10B981']}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 0 }}
                  style={styles.primaryBtn}
                >
                  <MaterialCommunityIcons name="restart" size={20} color="#FFFFFF" />
                  <Text style={styles.primaryBtnText}>{t('inAppUpdate.restartNow')}</Text>
                </LinearGradient>
              </TouchableOpacity>
            ) : !isDownloading ? (
              <>
                <TouchableOpacity
                  style={styles.primaryBtnWrap}
                  onPress={() => downloadAndInstall({ immediate: false })}
                  activeOpacity={0.88}
                  accessibilityRole="button"
                >
                  <LinearGradient
                    colors={isError ? ['#DC2626', '#B91C1C'] : ['#0F766E', '#0D9488']}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                    style={styles.primaryBtn}
                  >
                    <MaterialCommunityIcons
                      name={isError ? 'refresh' : 'download'}
                      size={20}
                      color="#FFFFFF"
                    />
                    <Text style={styles.primaryBtnText}>
                      {isError ? t('common.retry') : t('inAppUpdate.updateNow')}
                    </Text>
                  </LinearGradient>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.laterBtn}
                  onPress={dismissModal}
                  activeOpacity={0.75}
                  accessibilityRole="button"
                >
                  <Text style={styles.laterBtnText}>{t('inAppUpdate.later')}</Text>
                </TouchableOpacity>
              </>
            ) : source === 'play' ? (
              <TouchableOpacity
                style={styles.laterBtn}
                onPress={dismissModal}
                activeOpacity={0.75}
                accessibilityRole="button"
              >
                <Text style={styles.laterBtnText}>{t('inAppUpdate.continueInBackground')}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
};

const createStyles = (colors: ThemeColors, isDark: boolean) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: 'rgba(2, 6, 23, 0.68)',
    },
    backdrop: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    },
    sheet: {
      backgroundColor: colors.background,
      borderTopLeftRadius: 28,
      borderTopRightRadius: 28,
      paddingTop: 10,
      paddingHorizontal: spacing.lg,
      shadowColor: '#000000',
      shadowOffset: { width: 0, height: -8 },
      shadowOpacity: 0.25,
      shadowRadius: 20,
      elevation: 16,
    },
    handle: {
      width: 44,
      height: 4.5,
      borderRadius: 3,
      backgroundColor: colors.border,
      alignSelf: 'center',
      marginBottom: spacing.md,
    },
    hero: {
      borderRadius: 22,
      paddingVertical: spacing.lg,
      paddingHorizontal: spacing.lg,
      alignItems: 'center',
      overflow: 'hidden',
    },
    heroWatermark: {
      position: 'absolute',
      right: -18,
      top: -14,
      opacity: 0.1,
    },
    iconHalo: {
      width: 66,
      height: 66,
      borderRadius: 33,
      backgroundColor: 'rgba(255, 255, 255, 0.18)',
      borderWidth: 1.5,
      borderColor: 'rgba(255, 255, 255, 0.32)',
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: spacing.sm + 2,
    },
    heroKicker: {
      color: '#FDE68A',
      fontSize: 11,
      fontWeight: '800',
      letterSpacing: 1.2,
      textTransform: 'uppercase',
      marginBottom: 4,
    },
    heroTitle: {
      ...typography.h2,
      color: '#FFFFFF',
      fontWeight: '800',
      textAlign: 'center',
    },
    heroSub: {
      ...typography.small,
      color: 'rgba(255, 255, 255, 0.88)',
      textAlign: 'center',
      marginTop: 6,
      lineHeight: 19,
    },
    body: {
      paddingTop: spacing.md + 4,
    },
    highlights: {
      gap: 10,
      marginBottom: spacing.lg,
    },
    highlightRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 10,
      paddingHorizontal: 12,
      borderRadius: radius.md,
      backgroundColor: isDark ? 'rgba(255, 255, 255, 0.05)' : colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    highlightIcon: {
      width: 34,
      height: 34,
      borderRadius: 10,
      backgroundColor: isDark ? 'rgba(20, 184, 166, 0.16)' : '#CCFBF1',
      alignItems: 'center',
      justifyContent: 'center',
    },
    highlightText: {
      ...typography.body,
      fontSize: 14,
      color: colors.text,
      fontWeight: '600',
      flex: 1,
    },
    progressCard: {
      padding: spacing.md,
      borderRadius: radius.lg,
      backgroundColor: isDark ? 'rgba(255, 255, 255, 0.05)' : colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      marginBottom: spacing.md,
    },
    progressHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 10,
    },
    progressLabel: {
      ...typography.bodyBold,
      fontSize: 14,
      color: colors.text,
    },
    progressPercent: {
      ...typography.bodyBold,
      fontSize: 15,
      color: colors.primary,
      fontVariant: ['tabular-nums'],
    },
    progressTrack: {
      height: 10,
      borderRadius: 5,
      backgroundColor: isDark ? 'rgba(255, 255, 255, 0.12)' : '#E2E8F0',
      overflow: 'hidden',
    },
    progressFill: {
      height: '100%',
      borderRadius: 5,
      backgroundColor: '#10B981',
    },
    progressHint: {
      ...typography.small,
      color: colors.textMuted,
      marginTop: 10,
      textAlign: 'center',
    },
    primaryBtnWrap: {
      borderRadius: radius.lg,
      overflow: 'hidden',
    },
    primaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      minHeight: 52,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.lg,
    },
    primaryBtnText: {
      color: '#FFFFFF',
      fontSize: 16,
      fontWeight: '800',
    },
    laterBtn: {
      minHeight: 46,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: spacing.xs + 2,
    },
    laterBtnText: {
      ...typography.body,
      color: colors.textSecondary,
      fontWeight: '600',
    },
  });
