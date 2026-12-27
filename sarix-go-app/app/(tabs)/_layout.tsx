import React, { useMemo } from 'react';
import { Redirect, Tabs } from 'expo-router';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Icon, type IconName } from '../../src/components/Icon';
import { needsProfileCompletion, useAuthStore } from '../../src/store/auth';
import { useThemeStore } from '../../src/store/theme';
import { radius } from '../../src/theme';
import { TAB_BAR_HEIGHT } from '../../src/theme/tabBar';
import type { ThemeColors } from '../../src/theme/colors-themed';

/** Route name -> icon. Keyed by file name, which is what the navigator reports. */
const TAB_ICONS: Record<string, IconName> = {
  home: 'home',
  history: 'history',
  profile: 'profile',
};

interface AppTabBarProps {
  state: { index: number; routes: { key: string; name: string }[] };
  descriptors: Record<string, { options: { title?: string } }>;
  navigation: {
    emit: (event: any) => any;
    navigate: (name: any) => void;
  };
  insets: { bottom: number };
}

function AppTabBar({ state, descriptors, navigation, insets }: AppTabBarProps) {
  const colors = useThemeStore((s) => s.colors);
  const isDark = useThemeStore((s) => s.isDark);
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const activeColor = isDark ? '#2DD4BF' : colors.primary;
  const activePillBg = isDark ? 'rgba(20, 184, 166, 0.16)' : '#ECFDF5';

  return (
    <View
      style={[
        styles.bar,
        { height: TAB_BAR_HEIGHT + insets.bottom, paddingBottom: insets.bottom },
      ]}
      role="tablist"
    >
      {state.routes.map((route, index) => {
        const focused = index === state.index;
        const label = descriptors[route.key]?.options.title ?? route.name;
        const tint = focused ? activeColor : colors.textMuted;

        const onPress = () => {
          const event = navigation.emit({
            type: 'tabPress',
            target: route.key,
            canPreventDefault: true,
          });
          if (!focused && !event?.defaultPrevented) navigation.navigate(route.name);
        };

        return (
          <Pressable
            key={route.key}
            onPress={onPress}
            style={({ pressed }) => [styles.item, pressed && styles.itemPressed]}
            accessibilityRole="button"
            accessibilityState={{ selected: focused }}
            accessibilityLabel={label}
          >
            <View style={[styles.iconPill, focused && { backgroundColor: activePillBg }]}>
              <Icon name={TAB_ICONS[route.name] ?? 'home'} size={22} color={tint} />
            </View>
            <Text style={[styles.label, { color: tint }]} numberOfLines={1}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export default function TabsLayout() {
  const { t } = useTranslation();
  const isAuth = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);

  if (!isAuth) {
    return <Redirect href="/(auth)/telegram-login" />;
  }
  if (needsProfileCompletion(user)) {
    return <Redirect href="/(auth)/name" />;
  }

  return (
    <Tabs
      tabBar={(props) => <AppTabBar {...props} />}
      screenOptions={{ headerShown: false }}
    >
      <Tabs.Screen name="home" options={{ title: t('home.orderTaxi') }} />
      <Tabs.Screen name="history" options={{ title: t('profile.orderHistory') }} />
      <Tabs.Screen name="profile" options={{ title: t('profile.title') }} />
    </Tabs>
  );
}

const createStyles = (colors: ThemeColors, isDark: boolean) => StyleSheet.create({
  bar: {
    flexDirection: 'row',
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    backgroundColor: colors.card,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    shadowColor: '#064E3B',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: isDark ? 0.25 : 0.08,
    shadowRadius: 14,
    elevation: 12,
  },
  item: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    paddingHorizontal: 4,
  },
  itemPressed: { opacity: 0.65 },
  iconPill: {
    width: 48,
    height: 30,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: { fontSize: 11.5, lineHeight: 14, fontWeight: '700' },
});
