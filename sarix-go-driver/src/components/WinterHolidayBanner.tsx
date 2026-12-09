import React, { useEffect, useState } from 'react';
import {
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { LinearGradient } from 'expo-linear-gradient';
import { useTranslation } from 'react-i18next';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';

import { Icon } from './Icon';
import { radius, spacing, typography } from '../theme';

type SeasonKey = 'winter' | 'spring' | 'summer' | 'autumn';

function getCurrentSeason(date: Date = new Date()): SeasonKey {
  const m = date.getMonth();
  if (m === 11 || m === 0 || m === 1) return 'winter';
  if (m >= 2 && m <= 4) return 'spring';
  if (m >= 5 && m <= 7) return 'summer';
  return 'autumn';
}

interface SeasonBannerTheme {
  gradient: readonly [string, string, string];
  icon: 'snowflake' | 'flower' | 'weather-sunny' | 'leaf';
  watermarkColor: string;
  emblemIconColor: string;
  kickerColor: string;
  subtitleColor: string;
  closeIconColor: string;
  borderColor: string;
  kickerKey: string;
  titleKey: string;
  subtitleKey: string;
}

const SEASON_THEMES: Record<SeasonKey, SeasonBannerTheme> = {
  winter: {
    gradient: ['#062A6B', '#0E4299', '#1D5FD1'],
    icon: 'snowflake',
    watermarkColor: '#BFDBFE',
    emblemIconColor: '#E0F2FE',
    kickerColor: '#FCD34D',
    subtitleColor: '#E0F2FE',
    closeIconColor: '#DBEAFE',
    borderColor: 'rgba(191, 219, 254, 0.32)',
    kickerKey: 'winter.kicker',
    titleKey: 'winter.title',
    subtitleKey: 'winter.subtitle',
  },
  spring: {
    gradient: ['#064E3B', '#047857', '#059669'],
    icon: 'flower',
    watermarkColor: '#A7F3D0',
    emblemIconColor: '#ECFDF5',
    kickerColor: '#FDE68A',
    subtitleColor: '#D1FAE5',
    closeIconColor: '#A7F3D0',
    borderColor: 'rgba(167, 243, 208, 0.32)',
    kickerKey: 'seasonal.springKicker',
    titleKey: 'seasonal.springTitle',
    subtitleKey: 'seasonal.springSubtitle',
  },
  summer: {
    gradient: ['#9A3412', '#C2410C', '#EA580C'],
    icon: 'weather-sunny',
    watermarkColor: '#FDE68A',
    emblemIconColor: '#FEF3C7',
    kickerColor: '#FEF08A',
    subtitleColor: '#FFEDD5',
    closeIconColor: '#FED7AA',
    borderColor: 'rgba(253, 230, 138, 0.34)',
    kickerKey: 'seasonal.summerKicker',
    titleKey: 'seasonal.summerTitle',
    subtitleKey: 'seasonal.summerSubtitle',
  },
  autumn: {
    gradient: ['#451A03', '#78350F', '#B45309'],
    icon: 'leaf',
    watermarkColor: '#FCD34D',
    emblemIconColor: '#FEF3C7',
    kickerColor: '#FDE68A',
    subtitleColor: '#FEF3C7',
    closeIconColor: '#FDE68A',
    borderColor: 'rgba(252, 211, 77, 0.32)',
    kickerKey: 'seasonal.autumnKicker',
    titleKey: 'seasonal.autumnTitle',
    subtitleKey: 'seasonal.autumnSubtitle',
  },
};

interface WinterHolidayBannerProps {
  style?: StyleProp<ViewStyle>;
}

/**
 * Compact, dismissible 4-season greeting card for the driver Orders screen.
 * Automatically adapts to winter, spring, summer, and autumn with per-season dismissal.
 */
export const WinterHolidayBanner: React.FC<WinterHolidayBannerProps> = ({ style }) => {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  const now = new Date();
  const season = getCurrentSeason(now);
  const theme = SEASON_THEMES[season];
  const dismissKey = `@sarixdriver/seasonal_banner_${now.getFullYear()}_${season}_dismissed`;

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(dismissKey)
      .then((dismissed) => {
        if (active && dismissed !== '1') {
          setVisible(true);
        }
      })
      .catch(() => {
        if (active) setVisible(true);
      });
    return () => {
      active = false;
    };
  }, [dismissKey]);

  const handleDismiss = () => {
    setVisible(false);
    AsyncStorage.setItem(dismissKey, '1').catch(() => {});
  };

  if (!visible) return null;

  return (
    <View style={[styles.shadowWrap, style]}>
      <LinearGradient
        colors={theme.gradient}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.card, { borderColor: theme.borderColor }]}
      >
        <View style={styles.watermark} pointerEvents="none" accessibilityElementsHidden>
          <MaterialCommunityIcons name={theme.icon} size={82} color={theme.watermarkColor} />
        </View>

        <View style={styles.row}>
          <View style={[styles.emblem, { borderColor: theme.borderColor }]}>
            <MaterialCommunityIcons name={theme.icon} size={20} color={theme.emblemIconColor} />
            <View style={styles.sparkleDot} />
          </View>

          <View style={styles.copy}>
            <Text style={[styles.kicker, { color: theme.kickerColor }]} numberOfLines={1}>
              {t(theme.kickerKey)}
            </Text>
            <Text style={styles.title} numberOfLines={1}>
              {t(theme.titleKey)}
            </Text>
            <Text style={[styles.subtitle, { color: theme.subtitleColor }]} numberOfLines={2}>
              {t(theme.subtitleKey)}
            </Text>
          </View>

          <TouchableOpacity
            style={styles.closeBtn}
            onPress={handleDismiss}
            activeOpacity={0.7}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel={t('winter.dismiss')}
          >
            <Icon name="close" size={16} color={theme.closeIconColor} />
          </TouchableOpacity>
        </View>
      </LinearGradient>
    </View>
  );
};

const styles = StyleSheet.create({
  shadowWrap: {
    borderRadius: radius.lg,
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm,
    shadowColor: '#03173D',
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.16,
    shadowRadius: 10,
    elevation: 3,
  },
  card: {
    borderRadius: radius.lg,
    paddingVertical: spacing.sm + 2,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: 'rgba(191, 219, 254, 0.32)',
    overflow: 'hidden',
  },
  watermark: {
    position: 'absolute',
    right: -16,
    bottom: -20,
    opacity: 0.13,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  emblem: {
    width: 38,
    height: 38,
    borderRadius: radius.md,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(191, 219, 254, 0.3)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.sm + 2,
    marginTop: 2,
  },
  sparkleDot: {
    position: 'absolute',
    top: 5,
    right: 5,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#FBBF24',
  },
  copy: {
    flex: 1,
    marginRight: spacing.xs,
  },
  kicker: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
    color: '#FCD34D',
    textTransform: 'uppercase',
    marginBottom: 1,
  },
  title: {
    ...typography.bodyBold,
    color: '#FFFFFF',
    fontWeight: '800',
  },
  subtitle: {
    ...typography.small,
    color: '#E0F2FE',
    marginTop: 2,
    lineHeight: 16,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
