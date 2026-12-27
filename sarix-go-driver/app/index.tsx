import React, { useEffect, useState } from 'react';
import { Redirect, useLocalSearchParams } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { needsDriverProfileCompletion, useDriverStore } from '../src/store/driver';

const ONBOARDED_KEY = '@sarixgo-driver/onboarded';

export default function Index() {
  const isAuth = useDriverStore((s) => s.isAuthenticated);
  const isLoading = useDriverStore((s) => s.isLoading);
  const driver = useDriverStore((s) => s.driver);
  const expireSession = useDriverStore((s) => s.expireSession);
  const params = useLocalSearchParams<{
    google_token?: string | string[];
    code?: string | string[];
    'amp;code'?: string | string[];
  }>();
  const [onboarded, setOnboarded] = useState<boolean | null>(null);
  const incompleteSession = isAuth && needsDriverProfileCompletion(driver);

  useEffect(() => {
    let alive = true;
    AsyncStorage.getItem(ONBOARDED_KEY)
      .then((val) => {
        if (alive) setOnboarded(val === 'true');
      })
      .catch(() => {
        if (alive) setOnboarded(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!isLoading && incompleteSession) {
      expireSession();
    }
  }, [isLoading, incompleteSession, expireSession]);

  if (isLoading) return null;
  if (incompleteSession) {
    return <Redirect href="/login" />;
  }
  if (isAuth) {
    return <Redirect href="/(main)/orders" />;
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
          pathname: '/login',
          params: { google_token: googleToken, code },
        }}
      />
    );
  }

  if (onboarded === null) return null;
  if (!onboarded) return <Redirect href="/language" />;
  return <Redirect href="/login" />;
}
