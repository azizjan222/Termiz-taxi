import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Linking,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useTranslation } from 'react-i18next';

import { useOtaUpdateStore } from '../store/otaUpdate';
import { useThemeStore } from '../store/theme';
import { typography, spacing, radius } from '../theme';
import type { ThemeColors } from '../theme/colors-themed';

interface Props {
  visible: boolean;
  playUrl: string;
  message?: string;
  onRetry?: () => Promise<boolean>;
}

export const ForceUpdateModal: React.FC<Props> = ({
  visible,
  playUrl,
  message,
  onRetry,
}) => {
  const { t } = useTranslation();
  const colors = useThemeStore((s) => s.colors);
  const isDark = useThemeStore((s) => s.isDark);
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const [checking, setChecking] = useState(false);

  const otaStatus = useOtaUpdateStore((s) => s.status);
  const otaSource = useOtaUpdateStore((s) => s.source);
  const otaProgress = useOtaUpdateStore((s) => s.progress);
  const checkForUpdate = useOtaUpdateStore((s) => s.checkForUpdate);
  const downloadAndInstall = useOtaUpdateStore((s) => s.downloadAndInstall);
  const restartNow = useOtaUpdateStore((s) => s.restartNow);

  const progressAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (visible) {
      checkForUpdate({ manual: true, openModalIfAvailable: false }).catch(() => {});
    }
  }, [visible, checkForUpdate]);

  useEffect(() => {
    Animated.timing(progressAnim, {
      toValue: otaProgress,
      duration: 240,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [otaProgress, progressAnim]);

  const canUpdateInApp =
    otaStatus === 'available' || otaStatus === 'downloading' || otaStatus === 'ready';
  const isDownloading = otaStatus === 'downloading';
  const isReady = otaStatus === 'ready';

  const handleRetry = async () => {
    if (!onRetry || checking) return;
    setChecking(true);
    try {
      await onRetry();
    } catch {
      // Never reject unhandled
    } finally {
      setChecking(false);
    }
  };

  const progressWidth = progressAnim.interpolate({
    inputRange: [0, 100],
    outputRange: ['0%', '100%'],
  });

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent>
      <View style={styles.container}>
        <View style={styles.card}>
          <LinearGradient
            colors={isReady ? ['#065F46', '#059669', '#10B981'] : ['#064E3B', '#0F766E', '#0D9488']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.hero}
          >
            <View style={styles.iconHalo}>
              <MaterialCommunityIcons
                name={
                  isReady
                    ? 'check-decagram'
                    : isDownloading
                      ? 'cloud-download-outline'
                      : 'rocket-launch-outline'
                }
                size={34}
                color="#FFFFFF"
              />
            </View>
            <Text style={styles.kicker}>
              {canUpdateInApp ? t('inAppUpdate.kickerAvailable') : t('inAppUpdate.kickerRequired')}
            </Text>
            <Text style={styles.title}>{t('forceUpdate.title')}</Text>
          </LinearGradient>

          <View style={styles.body}>
            <Text style={styles.message}>
              {canUpdateInApp ? t('inAppUpdate.subtitle') : message || t('forceUpdate.message')}
            </Text>

            {isDownloading || isReady ? (
              <View style={styles.progressBox}>
                <View style={styles.progressHeader}>
                  <Text style={styles.progressLabel}>
                    {isReady ? t('inAppUpdate.stepRestarting') : t('inAppUpdate.stepDownloading')}
                  </Text>
                  <Text style={styles.progressPct}>{Math.round(otaProgress)}%</Text>
                </View>
                <View style={styles.progressTrack}>
                  <Animated.View style={[styles.progressFill, { width: progressWidth }]} />
                </View>
              </View>
            ) : null}

            {canUpdateInApp ? (
              <TouchableOpacity
                style={styles.primaryWrap}
                onPress={
                  isReady
                    ? restartNow
                    : () => downloadAndInstall({ immediate: otaSource === 'play' })
                }
                disabled={isDownloading}
                activeOpacity={0.86}
              >
                <LinearGradient
                  colors={['#0F766E', '#0D9488']}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 0 }}
                  style={[styles.primaryBtn, isDownloading && styles.buttonDisabled]}
                >
                  {isDownloading ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <MaterialCommunityIcons
                      name={isReady ? 'restart' : 'download'}
                      size={20}
                      color="#FFFFFF"
                    />
                  )}
                  <Text style={styles.primaryBtnText}>
                    {isReady
                      ? t('inAppUpdate.restartNow')
                      : isDownloading
                        ? t('inAppUpdate.downloadingTitle')
                        : t('inAppUpdate.updateNow')}
                  </Text>
                </LinearGradient>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                style={styles.primaryWrap}
                onPress={() => {
                  if (/^(https?:|market:)/i.test(playUrl)) {
                    Linking.openURL(playUrl).catch(() => {});
                  }
                }}
                activeOpacity={0.86}
              >
                <LinearGradient
                  colors={['#0F766E', '#0D9488']}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 0 }}
                  style={styles.primaryBtn}
                >
                  <MaterialCommunityIcons name="download" size={20} color="#FFFFFF" />
                  <Text style={styles.primaryBtnText}>{t('forceUpdate.button')}</Text>
                </LinearGradient>
              </TouchableOpacity>
            )}

            {onRetry && !isDownloading ? (
              <TouchableOpacity
                style={[styles.retryButton, checking && styles.buttonDisabled]}
                onPress={handleRetry}
                disabled={checking}
                activeOpacity={0.8}
              >
                {checking ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <Text style={styles.retryButtonText}>{t('common.retry')}</Text>
                )}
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
    container: {
      flex: 1,
      backgroundColor: 'rgba(2, 6, 23, 0.82)',
      alignItems: 'center',
      justifyContent: 'center',
      padding: spacing.lg,
    },
    card: {
      backgroundColor: colors.background,
      borderRadius: 24,
      maxWidth: 400,
      width: '100%',
      overflow: 'hidden',
      borderWidth: 1,
      borderColor: colors.border,
    },
    hero: {
      paddingVertical: spacing.lg + 4,
      paddingHorizontal: spacing.lg,
      alignItems: 'center',
    },
    iconHalo: {
      width: 64,
      height: 64,
      borderRadius: 32,
      backgroundColor: 'rgba(255, 255, 255, 0.18)',
      borderWidth: 1.5,
      borderColor: 'rgba(255, 255, 255, 0.34)',
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: spacing.sm + 2,
    },
    kicker: {
      color: '#FDE68A',
      fontSize: 11,
      fontWeight: '800',
      letterSpacing: 1.2,
      textTransform: 'uppercase',
      marginBottom: 4,
    },
    title: {
      ...typography.h2,
      color: '#FFFFFF',
      fontWeight: '800',
      textAlign: 'center',
    },
    body: {
      padding: spacing.lg,
    },
    message: {
      ...typography.body,
      color: colors.textSecondary,
      textAlign: 'center',
      marginBottom: spacing.lg,
      lineHeight: 21,
    },
    progressBox: {
      padding: spacing.md,
      borderRadius: radius.md,
      backgroundColor: isDark ? 'rgba(255, 255, 255, 0.05)' : colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      marginBottom: spacing.md,
    },
    progressHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      marginBottom: 8,
    },
    progressLabel: {
      ...typography.small,
      color: colors.text,
      fontWeight: '700',
    },
    progressPct: {
      ...typography.small,
      color: colors.primary,
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
    },
    progressTrack: {
      height: 8,
      borderRadius: 4,
      backgroundColor: isDark ? 'rgba(255, 255, 255, 0.12)' : '#E2E8F0',
      overflow: 'hidden',
    },
    progressFill: {
      height: '100%',
      borderRadius: 4,
      backgroundColor: '#10B981',
    },
    primaryWrap: {
      borderRadius: radius.lg,
      overflow: 'hidden',
    },
    primaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      minHeight: 50,
      paddingHorizontal: spacing.lg,
    },
    primaryBtnText: {
      color: '#FFFFFF',
      fontSize: 15.5,
      fontWeight: '800',
    },
    retryButton: {
      marginTop: spacing.md,
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.border,
      width: '100%',
      minHeight: 46,
      alignItems: 'center',
      justifyContent: 'center',
    },
    retryButtonText: {
      ...typography.body,
      color: colors.primary,
      fontWeight: '700',
    },
    buttonDisabled: { opacity: 0.65 },
  });
