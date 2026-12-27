import React, { useEffect, useState } from 'react';
import { Redirect, useLocalSearchParams } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { needsProfileCompletion, useAuthStore } from '../src/store/auth';

const ONBOARDING_KEY = '@sarixgo/onboarded';

/**
 * Entry point. Decides where to navigate based on auth and onboarding state.
 */
export default function Index() {
  const isAuth = useAuthStore((s) => s.isAuthenticated);
  const isLoading = useAuthStore((s) => s.isLoading);
  const user = useAuthStore((s) => s.user);
  const expireSession = useAuthStore((s) => s.expireSession);
  const params = useLocalSearchParams<{
    google_token?: string | string[];
    code?: string | string[];
    'amp;code'?: string | string[];
  }>();
  const [onboarded, setOnboarded] = useState<boolean | null>(null);
  const incompleteSession = isAuth && needsProfileCompletion(user);

  useEffect(() => {
    AsyncStorage.getItem(ONBOARDING_KEY)
      .then((value) => setOnboarded(value === 'true'))
      .catch(() => setOnboarded(false));
  }, []);

  useEffect(() => {
    if (!isLoading && incompleteSession) {
      expireSession();
    }
  }, [isLoading, incompleteSession, expireSession]);

  if (isLoading || onboarded === null) return null;

  if (incompleteSession) {
    return <Redirect href="/(auth)/telegram-login" />;
  }

  if (isAuth) {
    return <Redirect href="/(tabs)/home" />;
  }

  const rawToken = Array.isArray(params.google_token) ? params.google_token[0] : params.google_token;
  const rawCodeParam = params.code ?? params['amp;code'];
  const rawCode = Array.isArray(rawCodeParam) ? rawCodeParam[0] : rawCodeParam;
  const googleToken = typeof rawToken === 'string' ? rawToken.trim() : '';
  const code = typeof rawCode === 'string' ? rawCode.replace(/\D/g, '') : '';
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
