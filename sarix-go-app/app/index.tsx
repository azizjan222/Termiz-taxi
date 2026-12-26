import React, { useEffect, useState } from 'react';
import { Redirect, useLocalSearchParams } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { useAuthStore } from '../src/store/auth';

const ONBOARDING_KEY = '@sarixgo/onboarded';

/**
 * Entry point. Decides where to navigate based on auth and onboarding state.
 */
export default function Index() {
  const isAuth = useAuthStore((s) => s.isAuthenticated);
  const isLoading = useAuthStore((s) => s.isLoading);
  const params = useLocalSearchParams<{ google_token?: string; code?: string }>();
  const [onboarded, setOnboarded] = useState<boolean | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(ONBOARDING_KEY)
      .then((value) => setOnboarded(value === 'true'))
      .catch(() => setOnboarded(false));
  }, []);

  if (isLoading || onboarded === null) return null;

  if (isAuth) {
    return <Redirect href="/(tabs)/home" />;
  }

  const googleToken = typeof params.google_token === 'string' ? params.google_token.trim() : '';
  const code = typeof params.code === 'string' ? params.code.replace(/\D/g, '') : '';
  if (googleToken && code.length === 6) {
    return (
      <Redirect
        href={{
          pathname: '/(auth)/telegram-login',
          params: { google_token: googleToken, code },
        }}
      />
    );
  }

  if (!onboarded) {
    return <Redirect href="/(auth)/language" />;
  }

  return <Redirect href="/(auth)/telegram-login" />;
}
