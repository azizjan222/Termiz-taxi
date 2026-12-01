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
import { isWinterSeason } from './WinterSnowOverlay';
import { radius, spacing, typography } from '../theme';

const DISMISS_STORAGE_KEY = '@sarixdriver/winter_2026_banner_dismissed';

interface WinterHolidayBannerProps {
  style?: StyleProp<ViewStyle>;
}

/**
 * Compact, dismissible Winter & New Year greeting card for the driver Orders screen.
 * Automatically hidden outside Dec–Feb or after the driver dismisses it for the season.
 */
export const WinterHolidayBanner: React.FC<WinterHolidayBannerProps> = ({ style }) => {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!isWinterSeason()) return;
    let active = true;
    AsyncStorage.getItem(DISMISS_STORAGE_KEY)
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
  }, []);

  const handleDismiss = () => {
    setVisible(false);
    AsyncStorage.setItem(DISMISS_STORAGE_KEY, '1').catch(() => {});
  };

  if (!visible) return null;

  return (
    <View style={[styles.shadowWrap, style]}>
      <LinearGradient
        colors={['#062A6B', '#0E4299', '#1D5FD1']}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.card}
      >
        {/* Subtle frost watermark on the right edge */}
        <View style={styles.watermark} pointerEvents="none" accessibilityElementsHidden>
          <MaterialCommunityIcons name="snowflake" size={82} color="#BFDBFE" />
        </View>

        <View style={styles.row}>
          <View style={styles.emblem}>
            <MaterialCommunityIcons name="snowflake" size={20} color="#E0F2FE" />
            <View style={styles.sparkleDot} />
          </View>

          <View style={styles.copy}>
            <Text style={styles.kicker} numberOfLines={1}>
              {t('winter.kicker')}
            </Text>
            <Text style={styles.title} numberOfLines={1}>
              {t('winter.title')}
            </Text>
            <Text style={styles.subtitle} numberOfLines={2}>
              {t('winter.subtitle')}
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
            <Icon name="close" size={16} color="#DBEAFE" />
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
