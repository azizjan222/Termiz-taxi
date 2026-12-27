import React from 'react';
import { Redirect, Tabs } from 'expo-router';
import { View, StyleSheet, type ColorValue } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, type IconName } from '../../src/components/Icon';
import { needsDriverProfileCompletion, useDriverStore } from '../../src/store/driver';
import { useThemeStore } from '../../src/store/theme';

const TabIcon: React.FC<{
  name: IconName;
  color: ColorValue;
  focused: boolean;
  pillBg: string;
}> = ({ name, color, focused, pillBg }) => (
  <View style={[styles.iconWrapper, focused && { backgroundColor: pillBg }]}>
    <Icon name={name} size={22} color={color} />
  </View>
);

export default function MainLayout() {
  const { t } = useTranslation();
  const colors = useThemeStore((s) => s.colors);
  const isDark = useThemeStore((s) => s.isDark);
  const isAuthenticated = useDriverStore((s) => s.isAuthenticated);
  const isLoading = useDriverStore((s) => s.isLoading);
  const driver = useDriverStore((s) => s.driver);
  const insets = useSafeAreaInsets();

  if (!isLoading && !isAuthenticated) {
    return <Redirect href="/login" />;
  }
  if (!isLoading && needsDriverProfileCompletion(driver)) {
    return <Redirect href="/driver-documents" />;
  }

  const activePillBg = isDark ? 'rgba(20, 184, 166, 0.16)' : '#ECFDF5';
  const activeColor = isDark ? '#2DD4BF' : colors.primary;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: activeColor,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: {
          backgroundColor: colors.card,
          borderTopWidth: 1,
          borderTopColor: colors.border,
          borderTopLeftRadius: 24,
          borderTopRightRadius: 24,
          height: 74 + insets.bottom,
          paddingTop: 8,
          paddingBottom: 12 + insets.bottom,
          shadowColor: '#064E3B',
          shadowOffset: { width: 0, height: -4 },
          shadowOpacity: isDark ? 0.25 : 0.07,
          shadowRadius: 14,
          elevation: 12,
        },
        tabBarLabelStyle: { fontSize: 11.5, fontWeight: '700', marginTop: 2 },
      }}
    >
      <Tabs.Screen
        name="orders"
        options={{
          title: t('home.available'),
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name="taxi" color={color} focused={focused} pillBg={activePillBg} />
          ),
        }}
      />
      <Tabs.Screen
        name="active"
        options={{
          title: t('home.active'),
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name="active" color={color} focused={focused} pillBg={activePillBg} />
          ),
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: t('profile.title'),
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name="profile" color={color} focused={focused} pillBg={activePillBg} />
          ),
        }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  iconWrapper: {
    width: 48,
    height: 32,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
