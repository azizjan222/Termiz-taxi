import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  View, Text, StyleSheet, Alert, Animated, Easing, ScrollView, AppState,
  KeyboardAvoidingView, Platform, Linking, TouchableOpacity, TextInput, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import * as ExpoLinking from 'expo-linking';
import { useTranslation } from 'react-i18next';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { Icon } from '../src/components/Icon';
import {
  googleStart,
  googleVerifyCode,
  telegramStart,
  telegramVerifyCode,
  type TgCheckResponse,
} from '../src/api/driver';
import i18n, { SUPPORTED_LANGUAGES } from '../src/i18n';
import { useDriverStore } from '../src/store/driver';
import { BOT_USERNAME } from '../src/api/client';
import { useThemeStore } from '../src/store/theme';
import { typography, spacing, radius } from '../src/theme';
import type { ThemeColors } from '../src/theme/colors-themed';

// Unified Emerald-Teal Fintech hero gradient.
const BLUE_GRADIENT: [string, string, string] = ['#064E3B', '#0F766E', '#0D9488'];

// Must match LOGIN_CODE_LENGTH in app/services/telegram_auth.py.
const CODE_LENGTH = 6;
const PENDING_GOOGLE_TOKEN_KEY = '@sarixgo-driver/pending_google_token';
const PENDING_GOOGLE_TOKEN_TTL_MS = 10 * 60 * 1000;

type AuthProvider = 'telegram' | 'google';

async function savePendingGoogleToken(sessionToken: string): Promise<void> {
  try {
    await AsyncStorage.setItem(
      PENDING_GOOGLE_TOKEN_KEY,
      JSON.stringify({ token: sessionToken, createdAt: Date.now() })
    );
  } catch {}
}

async function clearPendingGoogleToken(): Promise<void> {
  try {
    await AsyncStorage.removeItem(PENDING_GOOGLE_TOKEN_KEY);
  } catch {}
}

async function matchesStoredGoogleToken(incomingToken: string): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(PENDING_GOOGLE_TOKEN_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { token?: string; createdAt?: number };
    if (
      typeof parsed?.token !== 'string' ||
      typeof parsed?.createdAt !== 'number' ||
      Date.now() - parsed.createdAt > PENDING_GOOGLE_TOKEN_TTL_MS
    ) {
      await clearPendingGoogleToken();
      return false;
    }
    return parsed.token === incomingToken;
  } catch {
    return false;
  }
}

function firstParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : '';
  return typeof value === 'string' ? value : '';
}

// Hermes/React Native's URLSearchParams.get() throws "not implemented", so parse
// query parameters directly without relying on URLSearchParams.
function parseGoogleCallbackParams(url: string): { token: string; code: string } | null {
  try {
    const queryIdx = url.indexOf('?');
    if (queryIdx === -1) return null;
    const hashIdx = url.indexOf('#', queryIdx);
    const rawQuery = (
      hashIdx === -1 ? url.slice(queryIdx + 1) : url.slice(queryIdx + 1, hashIdx)
    ).replace(/&amp;/gi, '&');
    let googleToken = '';
    let code = '';
    for (const pair of rawQuery.split('&')) {
      const eqIdx = pair.indexOf('=');
      if (eqIdx === -1) continue;
      const key = decodeURIComponent(pair.slice(0, eqIdx)).trim();
      const val = decodeURIComponent(pair.slice(eqIdx + 1).replace(/\+/g, ' '));
      if (key === 'google_token') googleToken = val.trim();
      else if (key === 'code') code = val.replace(/\D/g, '');
    }
    if (!googleToken || code.length !== CODE_LENGTH) return null;
    return { token: googleToken, code };
  } catch {
    return null;
  }
}

export default function LoginScreen() {
  const { t } = useTranslation();
  const params = useLocalSearchParams<{
    google_token?: string | string[];
    code?: string | string[];
    'amp;code'?: string | string[];
  }>();
  const incomingUrl = ExpoLinking.useURL();
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => createStyles(colors), [colors]);
  const setDriver = useDriverStore((s) => s.setDriver);

  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [authProvider, setAuthProvider] = useState<AuthProvider>('telegram');
  const [error, setError] = useState('');
  // `tgWaiting` means "external auth opened, waiting for Telegram code or Google redirect".
  const [tgWaiting, setTgWaiting] = useState(false);
  const [tgToken, setTgToken] = useState<string | null>(null);
  const [tgDeepLink, setTgDeepLink] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [verifying, setVerifying] = useState(false);

  // Track the locally-started Google auth session token to prevent login-CSRF via crafted deep links.
  const pendingGoogleTokenRef = useRef<string | null>(null);
  const verifyingRef = useRef(false);
  const handledGoogleKeyRef = useRef<string | null>(null);

  const currentLang =
    SUPPORTED_LANGUAGES.find((l) => l.code === i18n.language) || SUPPORTED_LANGUAGES[0];

  // Entrance animation for the content.
  const [fade] = useState(() => new Animated.Value(0));
  const [slide] = useState(() => new Animated.Value(24));
  useEffect(() => {
    Animated.parallel([
      Animated.timing(fade, { toValue: 1, duration: 550, useNativeDriver: true }),
      Animated.timing(slide, { toValue: 0, duration: 550, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
    ]).start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openBot = useCallback(() => {
    Linking.openURL(`https://t.me/${BOT_USERNAME}`).catch(() => {});
  }, []);

  const handleVerifiedResult = useCallback(
    (r: TgCheckResponse) => {
      if (r.status === 'verified' && r.driver) {
        pendingGoogleTokenRef.current = null;
        void clearPendingGoogleToken();
        setDriver(r.driver);
        router.replace('/(main)/orders');
        return true;
      }
      if (r.status === 'documents_required') {
        pendingGoogleTokenRef.current = null;
        void clearPendingGoogleToken();
        if (r.driver) setDriver(r.driver);
        router.replace('/driver-documents');
        return true;
      }
      if (r.status === 'blocked') {
        setError(r.message || t('auth.errBlocked'));
        return true;
      }
      if (r.status === 'not_registered') {
        setTgWaiting(false);
        Alert.alert(
          `⚠️ ${t('auth.notRegisteredTitle')}`,
          r.message || t('auth.notRegisteredBody'),
          [
            { text: t('common.cancel'), style: 'cancel' },
            { text: t('auth.botStart'), onPress: openBot },
          ]
        );
        return true;
      }
      return false;
    },
    [openBot, setDriver, t]
  );

  const verifyCodeWithProvider = useCallback(
    async (provider: AuthProvider, sessionToken: string, rawCode: string) => {
      const c = rawCode.trim();
      if (c.length < CODE_LENGTH || !sessionToken || verifyingRef.current) return;
      verifyingRef.current = true;
      setVerifying(true);
      setError('');
      try {
        const r =
          provider === 'google'
            ? await googleVerifyCode(sessionToken, c)
            : await telegramVerifyCode(sessionToken, c);
        if (handleVerifiedResult(r)) return;
        handledGoogleKeyRef.current = null;
        setError(t('auth.errExpired'));
      } catch (e: any) {
        handledGoogleKeyRef.current = null;
        const status = e?.response?.data?.status;
        if (status === 'bad_code') {
          setError(t('auth.errBadCode'));
          setCode('');
        } else if (status === 'too_many_attempts') {
          setError(t('auth.errTooManyAttempts'));
          setTgWaiting(false);
          setTgToken(null);
          setTgDeepLink(null);
          pendingGoogleTokenRef.current = null;
          void clearPendingGoogleToken();
        } else if (status === 'pending') {
          setError(
            provider === 'google'
              ? t('auth.googleEnterCodeHint')
              : t('auth.errPendingContact')
          );
        } else if (status === 'expired' || status === 'not_found') {
          setError(t('auth.errExpired'));
          setTgWaiting(false);
          setTgToken(null);
          setTgDeepLink(null);
          pendingGoogleTokenRef.current = null;
          void clearPendingGoogleToken();
        } else {
          setError(t('auth.errRetry'));
        }
      } finally {
        verifyingRef.current = false;
        setVerifying(false);
      }
    },
    [handleVerifiedResult, t]
  );

  const handleGoogleDeepLink = useCallback(
    async (incomingToken: string, incomingCode: string) => {
      const dedupeKey = `${incomingToken}:${incomingCode}`;
      if (handledGoogleKeyRef.current === dedupeKey) {
        return;
      }
      const matchesMemory =
        Boolean(pendingGoogleTokenRef.current) &&
        incomingToken === pendingGoogleTokenRef.current;
      const matchesStorage = matchesMemory
        ? true
        : await matchesStoredGoogleToken(incomingToken);
      if (!matchesStorage) {
        return;
      }
      if (handledGoogleKeyRef.current === dedupeKey) {
        return;
      }
      handledGoogleKeyRef.current = dedupeKey;
      pendingGoogleTokenRef.current = incomingToken;
      setAuthProvider('google');
      setTgToken(incomingToken);
      setCode(incomingCode);
      setTgWaiting(true);
      verifyCodeWithProvider('google', incomingToken, incomingCode);
    },
    [verifyCodeWithProvider]
  );

  // Auto-complete Google login when the browser redirects back to sarixgodriver://login
  const ampCodeParam = params['amp;code'];
  useEffect(() => {
    const incomingToken = firstParam(params.google_token).trim();
    const incomingCode = firstParam(params.code ?? ampCodeParam).replace(/\D/g, '');
    if (incomingToken && incomingCode.length === CODE_LENGTH) {
      void handleGoogleDeepLink(incomingToken, incomingCode);
    }
  }, [params.google_token, params.code, ampCodeParam, handleGoogleDeepLink]);

  useEffect(() => {
    if (!incomingUrl) return;
    const parsed = parseGoogleCallbackParams(incomingUrl);
    if (parsed) {
      void handleGoogleDeepLink(parsed.token, parsed.code);
    }
  }, [incomingUrl, handleGoogleDeepLink]);

  useEffect(() => {
    Linking.getInitialURL()
      .then((initialUrl) => {
        if (!initialUrl) return;
        const parsed = parseGoogleCallbackParams(initialUrl);
        if (parsed) {
          void handleGoogleDeepLink(parsed.token, parsed.code);
        }
      })
      .catch(() => {});

    const sub = Linking.addEventListener('url', ({ url }) => {
      const parsed = parseGoogleCallbackParams(url);
      if (parsed) {
        void handleGoogleDeepLink(parsed.token, parsed.code);
      }
    });
    return () => sub.remove();
  }, [handleGoogleDeepLink]);

  // Safety net: if the driver returns from the browser without a callback deep link,
  // stop spinning after 8s and surface a retry prompt instead of spinning indefinitely.
  useEffect(() => {
    if (!tgWaiting || authProvider !== 'google' || verifying || Boolean(error)) return;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let lastState = AppState.currentState;
    const armTimer = () => {
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        if (!verifyingRef.current) {
          setError(t('auth.errRetry'));
        }
      }, 8000);
    };
    const sub = AppState.addEventListener('change', (nextState) => {
      if (lastState !== 'active' && nextState === 'active') {
        armTimer();
      } else if (nextState !== 'active' && timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      lastState = nextState;
    });
    return () => {
      sub.remove();
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [tgWaiting, authProvider, verifying, error, t]);

  const startTelegram = async () => {
    setError('');
    setCode('');
    setLoading(true);
    try {
      const res = await telegramStart();
      pendingGoogleTokenRef.current = null;
      void clearPendingGoogleToken();
      setAuthProvider('telegram');
      setTgToken(res.token);
      setTgDeepLink(res.deep_link || null);
      // Transition to the 6-digit code input BEFORE opening the external link so that
      // devices without the Telegram app installed still reach the code-entry state.
      setTgWaiting(true);
      try {
        if (res.deep_link && /^(https?:|tg:)/i.test(res.deep_link)) {
          await Linking.openURL(res.deep_link);
        }
      } catch {}
    } catch {
      setError(t('auth.errRetry'));
    } finally {
      setLoading(false);
    }
  };

  const startGoogle = async () => {
    setError('');
    setCode('');
    handledGoogleKeyRef.current = null;
    setGoogleLoading(true);
    try {
      const res = await googleStart();
      if (!res.configured) {
        setError(t('auth.googleNotConfigured'));
        return;
      }
      pendingGoogleTokenRef.current = res.token;
      await savePendingGoogleToken(res.token);
      setAuthProvider('google');
      setTgToken(res.token);
      setTgDeepLink(res.auth_url || null);
      setTgWaiting(true);
      try {
        if (res.auth_url && /^https?:\/\//i.test(res.auth_url)) {
          await Linking.openURL(res.auth_url);
        }
      } catch {
        setError(t('auth.errRetry'));
      }
    } catch {
      setError(t('auth.errRetry'));
    } finally {
      setGoogleLoading(false);
    }
  };

  const submitCode = () => {
    if (!tgToken) return;
    verifyCodeWithProvider(authProvider, tgToken, code);
  };

  const anyLoading = loading || googleLoading;

  return (
    <View style={{ flex: 1 }}>
      <LinearGradient
        colors={BLUE_GRADIENT}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {/* Top bar with Language switcher */}
            <View style={styles.topRow}>
              <View style={{ width: 40 }} />
              <TouchableOpacity
                style={styles.langPill}
                onPress={() => router.push('/language?from=login')}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel={t('settings.language')}
              >
                <Text style={styles.langPillFlag}>{currentLang.flag}</Text>
                <Text style={styles.langPillText}>{currentLang.label}</Text>
              </TouchableOpacity>
            </View>

            <Animated.View style={[styles.header, { opacity: fade, transform: [{ translateY: slide }] }]}>
              <View style={styles.logoBox}>
                <Icon name="taxi" size={40} color="#FFFFFF" />
              </View>
              <Text style={styles.title}>{t('auth.title')}</Text>
              <Text style={styles.subtitle}>{t('auth.subtitle')}</Text>
            </Animated.View>

            <Animated.View style={[styles.body, { opacity: fade, transform: [{ translateY: slide }] }]}>
              {tgWaiting && authProvider === 'google' ? (
                <View style={styles.waitingBox}>
                  {!error ? <ActivityIndicator size="large" color="#FFFFFF" /> : null}
                  <Text style={styles.waitingText}>{t('auth.googleLogin')}</Text>
                  {error ? <Text style={styles.errorText}>{error}</Text> : null}
                  {(tgDeepLink || error) && (
                    <TouchableOpacity
                      onPress={() => {
                        if (error || !tgDeepLink) {
                          void startGoogle();
                        } else if (/^https?:\/\//i.test(tgDeepLink)) {
                          Linking.openURL(tgDeepLink).catch(() => {});
                        }
                      }}
                    >
                      <Text style={styles.linkText}>{t('auth.reopenGoogle')}</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    onPress={() => {
                      setTgWaiting(false);
                      setTgToken(null);
                      setTgDeepLink(null);
                      pendingGoogleTokenRef.current = null;
                      handledGoogleKeyRef.current = null;
                      void clearPendingGoogleToken();
                      setCode('');
                      setError('');
                    }}
                  >
                    <Text style={styles.backText}>{`\u2190 ${t('common.back')}`}</Text>
                  </TouchableOpacity>
                </View>
              ) : tgWaiting ? (
                <View style={styles.waitingBox}>
                  <Text style={styles.waitingText}>{t('auth.enterCode')}</Text>
                  <Text style={styles.waitingHint}>{t('auth.enterCodeHint')}</Text>
                  <TextInput
                    style={styles.codeInput}
                    value={code}
                    onChangeText={(v) => {
                      setCode(v.replace(/\D/g, '').slice(0, CODE_LENGTH));
                      setError('');
                    }}
                    keyboardType="number-pad"
                    maxLength={CODE_LENGTH}
                    autoFocus
                    editable={!verifying}
                    placeholder="——————"
                    placeholderTextColor="rgba(255,255,255,0.35)"
                    textAlign="center"
                    returnKeyType="done"
                    onSubmitEditing={submitCode}
                  />
                  {error ? <Text style={styles.errorText}>{error}</Text> : null}
                  <TouchableOpacity
                    onPress={() => {
                      const url =
                        tgDeepLink || (tgToken ? `https://t.me/${BOT_USERNAME}?start=auth_${tgToken}` : '');
                      if (url && /^(https?:|tg:)/i.test(url)) {
                        Linking.openURL(url).catch(() => {});
                      }
                    }}
                  >
                    <Text style={styles.linkText}>{t('auth.reopenTelegram')}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => {
                      setTgWaiting(false);
                      setTgToken(null);
                      setTgDeepLink(null);
                      pendingGoogleTokenRef.current = null;
                      void clearPendingGoogleToken();
                      setCode('');
                      setError('');
                    }}
                  >
                    <Text style={styles.backText}>{`\u2190 ${t('common.back')}`}</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View style={styles.stepsCard}>
                  <Step n="1" text={t('auth.step1')} styles={styles} />
                  <Step n="2" text={t('auth.step2')} styles={styles} />
                  <Step n="3" text={t('auth.step3')} styles={styles} />
                  <Step n="4" text={t('auth.step4')} styles={styles} />
                  {error ? <Text style={styles.errorText}>{error}</Text> : null}
                </View>
              )}
            </Animated.View>

            <Animated.View style={[styles.footer, { opacity: fade }]}>
              {tgWaiting && authProvider === 'google' ? null : tgWaiting ? (
                <TouchableOpacity
                  style={[styles.primaryCtaBtn, (code.length < CODE_LENGTH || verifying) && { opacity: 0.55 }]}
                  onPress={submitCode}
                  disabled={code.length < CODE_LENGTH || verifying}
                  activeOpacity={0.88}
                  accessibilityRole="button"
                  accessibilityLabel={t('auth.loginWithCode')}
                >
                  {verifying ? (
                    <ActivityIndicator color="#1D4ED8" />
                  ) : (
                    <Text style={styles.primaryCtaText}>{t('auth.login')}</Text>
                  )}
                </TouchableOpacity>
              ) : (
                <>
                  <TouchableOpacity
                    style={[styles.primaryCtaBtn, anyLoading && { opacity: 0.6 }]}
                    onPress={startTelegram}
                    disabled={anyLoading}
                    activeOpacity={0.88}
                    accessibilityRole="button"
                    accessibilityLabel={t('auth.telegramLogin')}
                    accessibilityHint={t('auth.telegramHint')}
                  >
                    {loading ? (
                      <ActivityIndicator color="#1D4ED8" />
                    ) : (
                      <>
                        <Icon name="telegram" size={22} color="#1D4ED8" />
                        <Text style={styles.primaryCtaText}>{t('auth.telegramLogin')}</Text>
                      </>
                    )}
                  </TouchableOpacity>

                  <View style={styles.dividerRow}>
                    <View style={styles.dividerLine} />
                    <Text style={styles.dividerText}>{t('auth.orDivider')}</Text>
                    <View style={styles.dividerLine} />
                  </View>

                  <TouchableOpacity
                    style={[styles.googleCtaBtn, anyLoading && { opacity: 0.6 }]}
                    onPress={startGoogle}
                    disabled={anyLoading}
                    activeOpacity={0.88}
                    accessibilityRole="button"
                    accessibilityLabel={t('auth.googleLogin')}
                    accessibilityHint={t('auth.googleHint')}
                  >
                    {googleLoading ? (
                      <ActivityIndicator color="#FFFFFF" />
                    ) : (
                      <>
                        <View style={styles.googleIconBadge}>
                          <Icon name="google" size={18} color="#EA4335" />
                        </View>
                        <Text style={styles.googleCtaText}>{t('auth.googleLogin')}</Text>
                      </>
                    )}
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.guideLinkBtn}
                    onPress={() => router.push('/guide')}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityLabel={t('guide.loginLink')}
                  >
                    <Icon name="book" size={16} color="#DBEAFE" />
                    <Text style={styles.guideLinkText}>{t('guide.loginLink')}</Text>
                  </TouchableOpacity>

                  <Text style={styles.note}>{t('auth.note')}</Text>
                </>
              )}
            </Animated.View>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}

function Step({ n, text, styles }: { n: string; text: string; styles: ReturnType<typeof createStyles> }) {
  return (
    <View style={styles.step}>
      <View style={styles.stepNum}>
        <Text style={styles.stepNumText}>{n}</Text>
      </View>
      <Text style={styles.stepText}>{text}</Text>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent', paddingHorizontal: spacing.lg },
  scrollContent: { flexGrow: 1, justifyContent: 'space-between' },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: spacing.sm,
  },
  langPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(255,255,255,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
    paddingHorizontal: spacing.md,
    paddingVertical: 7,
    borderRadius: radius.pill,
  },
  langPillFlag: { fontSize: 16 },
  langPillText: {
    ...typography.small,
    color: '#FFFFFF',
    fontWeight: '700',
  },
  header: { alignItems: 'center', paddingTop: spacing.md, paddingBottom: spacing.md },
  logoBox: {
    width: 82,
    height: 82,
    borderRadius: 24,
    backgroundColor: 'rgba(255,255,255,0.16)',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.32)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.sm,
  },
  title: { ...typography.h1, color: '#FFFFFF' },
  subtitle: { ...typography.body, color: 'rgba(255,255,255,0.85)', marginTop: 4 },
  body: { flex: 1, justifyContent: 'center', paddingVertical: spacing.sm },
  stepsCard: {
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderRadius: radius.xl,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    gap: spacing.md,
  },
  step: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  stepNum: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.20)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepNumText: { ...typography.bodyBold, color: '#FFFFFF' },
  stepText: { flex: 1, ...typography.body, color: '#FFFFFF', lineHeight: 22 },
  errorText: { ...typography.caption, color: '#FCA5A5', textAlign: 'center', marginTop: spacing.xs },
  waitingBox: {
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderRadius: radius.xl,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  codeInput: {
    width: '100%',
    ...typography.h1,
    color: '#FFFFFF',
    letterSpacing: 12,
    paddingVertical: spacing.md,
    borderBottomWidth: 2,
    borderBottomColor: 'rgba(255,255,255,0.6)',
  },
  waitingText: { ...typography.h3, color: '#FFFFFF', textAlign: 'center' },
  waitingHint: { ...typography.body, color: 'rgba(255,255,255,0.85)', textAlign: 'center' },
  linkText: { ...typography.body, color: '#FFFFFF', textDecorationLine: 'underline', marginTop: spacing.sm },
  backText: { ...typography.caption, color: 'rgba(255,255,255,0.75)', marginTop: spacing.xs },
  footer: { paddingBottom: spacing.lg },
  primaryCtaBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: '#FFFFFF',
    paddingVertical: 16,
    borderRadius: radius.lg,
    shadowColor: '#000000',
    shadowOpacity: 0.14,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 3,
  },
  primaryCtaText: {
    ...typography.bodyBold,
    color: '#1D4ED8',
    fontSize: 17,
  },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginVertical: spacing.sm,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.28)',
  },
  dividerText: {
    ...typography.caption,
    color: 'rgba(255,255,255,0.82)',
    fontWeight: '600',
    textTransform: 'lowercase',
  },
  googleCtaBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: 'rgba(255,255,255,0.16)',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.42)',
    paddingVertical: 14,
    paddingHorizontal: 20,
    borderRadius: radius.lg,
  },
  googleIconBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  googleCtaText: {
    ...typography.bodyBold,
    color: '#FFFFFF',
    fontSize: 16,
  },
  guideLinkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: spacing.md,
    paddingVertical: spacing.xs,
  },
  guideLinkText: {
    ...typography.caption,
    color: '#DBEAFE',
    fontWeight: '700',
    textDecorationLine: 'underline',
  },
  note: { ...typography.small, color: 'rgba(255,255,255,0.78)', textAlign: 'center', marginTop: spacing.xs },
});


