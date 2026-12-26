import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Linking,
  AppState,
  TouchableOpacity,
  Animated,
  Easing,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import * as ExpoLinking from 'expo-linking';
import { useTranslation } from 'react-i18next';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { Icon } from '../../src/components/Icon';
import { SUPPORTED_LANGUAGES } from '../../src/i18n';
import {
  googleStart,
  googleVerifyCode,
  telegramStart,
  telegramVerifyCode,
  type TelegramCheckResponse,
} from '../../src/api/auth';
import { useAuthStore } from '../../src/store/auth';
import { useThemeStore } from '../../src/store/theme';
import { typography, spacing, radius } from '../../src/theme';
import type { ThemeColors } from '../../src/theme/colors-themed';

// Unified Emerald-Teal Fintech hero gradient.
const BLUE_GRADIENT: [string, string, string] = ['#064E3B', '#0F766E', '#0D9488'];

// Must match LOGIN_CODE_LENGTH in app/services/telegram_auth.py.
const CODE_LENGTH = 6;
const PENDING_GOOGLE_TOKEN_KEY = '@sarixgo/pending_google_token';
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

export default function TelegramLoginScreen() {
  const { t, i18n } = useTranslation();
  const params = useLocalSearchParams<{
    google_token?: string | string[];
    code?: string | string[];
    'amp;code'?: string | string[];
  }>();
  const incomingUrl = ExpoLinking.useURL();
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => createStyles(colors), [colors]);
  const setUser = useAuthStore((s) => s.setUser);
  const currentLang =
    SUPPORTED_LANGUAGES.find((l) => l.code === i18n.language) || SUPPORTED_LANGUAGES[0];
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [authProvider, setAuthProvider] = useState<AuthProvider>('telegram');
  // `waiting` means "external auth opened, waiting for Telegram code or Google redirect".
  const [waiting, setWaiting] = useState(false);
  const [deepLink, setDeepLink] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState('');

  // Keep the Google session token started on THIS device in a ref so deep-link callbacks
  // can only auto-complete sessions initiated locally (blocks login-CSRF deep links).
  const pendingGoogleTokenRef = useRef<string | null>(null);
  const verifyingRef = useRef(false);
  const handledGoogleKeyRef = useRef<string | null>(null);

  // Entrance fade + slide animation.
  const [fade] = useState(() => new Animated.Value(0));
  const [slide] = useState(() => new Animated.Value(30));
  useEffect(() => {
    Animated.parallel([
      Animated.timing(fade, { toValue: 1, duration: 650, useNativeDriver: true }),
      Animated.timing(slide, {
        toValue: 0,
        duration: 650,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();
  }, [fade, slide]);

  const handleVerifiedResult = useCallback(
    (res: TelegramCheckResponse) => {
      if (res.status === 'verified' && res.user) {
        pendingGoogleTokenRef.current = null;
        void clearPendingGoogleToken();
        setUser(res.user);
        const hasValidPhone =
          Boolean(res.user.contact_phone) ||
          (Boolean(res.user.phone) && !res.user.phone.startsWith('google:'));
        if (res.is_new || !res.user.first_name || !hasValidPhone) {
          router.replace('/(auth)/name');
        } else {
          router.replace('/(tabs)/home');
        }
        return true;
      }
      return false;
    },
    [setUser]
  );

  const verifyCodeWithProvider = useCallback(
    async (provider: AuthProvider, sessionToken: string, rawCode: string) => {
      const c = rawCode.trim();
      if (c.length < CODE_LENGTH || !sessionToken || verifyingRef.current) return;
      verifyingRef.current = true;
      setVerifying(true);
      setError('');
      try {
        const res =
          provider === 'google'
            ? await googleVerifyCode(sessionToken, c)
            : await telegramVerifyCode(sessionToken, c);
        if (handleVerifiedResult(res)) return;
        handledGoogleKeyRef.current = null;
        setError(t('telegramLogin.expired'));
      } catch (e: any) {
        handledGoogleKeyRef.current = null;
        const status = e?.response?.data?.status;
        if (status === 'bad_code') {
          setError(t('telegramLogin.badCode'));
          setCode('');
        } else if (status === 'too_many_attempts') {
          setError(t('telegramLogin.tooManyAttempts'));
          setWaiting(false);
          setToken(null);
          pendingGoogleTokenRef.current = null;
          void clearPendingGoogleToken();
        } else if (status === 'pending') {
          setError(
            provider === 'google'
              ? t('telegramLogin.googleCodeHint')
              : t('telegramLogin.notSharedYet')
          );
        } else if (status === 'expired' || status === 'not_found') {
          setError(t('telegramLogin.expired'));
          setWaiting(false);
          setToken(null);
          pendingGoogleTokenRef.current = null;
          void clearPendingGoogleToken();
        } else {
          setError(t('errors.networkError'));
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
      setToken(incomingToken);
      setCode(incomingCode);
      setWaiting(true);
      verifyCodeWithProvider('google', incomingToken, incomingCode);
    },
    [verifyCodeWithProvider]
  );

  // Auto-complete Google login when the browser redirects back to sarixgo://telegram-login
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

  // Safety net: if the user returns from the browser without a callback deep link
  // (e.g. cancelled Google login or browser blocked redirect), stop spinning after 8s.
  useEffect(() => {
    if (!waiting || authProvider !== 'google' || verifying || Boolean(error)) return;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let lastState = AppState.currentState;
    const armTimer = () => {
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        if (!verifyingRef.current) {
          setError(t('telegramLogin.timeout'));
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
  }, [waiting, authProvider, verifying, error, t]);

  const startLogin = async () => {
    setError('');
    setCode('');
    setLoading(true);
    try {
      const res = await telegramStart();
      pendingGoogleTokenRef.current = null;
      void clearPendingGoogleToken();
      setAuthProvider('telegram');
      setDeepLink(res.deep_link);
      setToken(res.token);
      setWaiting(true);
      try {
        if (res.deep_link && /^(https?:|tg:)/i.test(res.deep_link)) {
          await Linking.openURL(res.deep_link);
        }
      } catch {
        setError(t('telegramLogin.cannotOpenTelegram'));
      }
    } catch {
      setError(t('errors.networkError'));
    } finally {
      setLoading(false);
    }
  };

  const startGoogleLogin = async () => {
    setError('');
    setCode('');
    handledGoogleKeyRef.current = null;
    setGoogleLoading(true);
    try {
      const res = await googleStart();
      if (!res.configured) {
        setError(t('telegramLogin.googleNotConfigured'));
        return;
      }
      pendingGoogleTokenRef.current = res.token;
      await savePendingGoogleToken(res.token);
      setAuthProvider('google');
      setDeepLink(res.auth_url);
      setToken(res.token);
      setWaiting(true);
      if (res.auth_url && /^https?:\/\//i.test(res.auth_url)) {
        try {
          await Linking.openURL(res.auth_url);
        } catch {
          setError(t('errors.networkError'));
        }
      }
    } catch {
      setError(t('errors.networkError'));
    } finally {
      setGoogleLoading(false);
    }
  };

  const submitCode = () => {
    if (!token) return;
    verifyCodeWithProvider(authProvider, token, code);
  };

  const canVerify = code.trim().length >= CODE_LENGTH && !verifying;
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
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <ScrollView
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.topLangRow}>
              <TouchableOpacity
                style={styles.langPill}
                onPress={() => router.push('/(auth)/language?from=login')}
                activeOpacity={0.8}
              >
                <Text style={styles.langPillFlag}>{currentLang.flag}</Text>
                <Text style={styles.langPillText}>{currentLang.label}</Text>
              </TouchableOpacity>
            </View>

            <Animated.View style={[styles.header, { opacity: fade, transform: [{ translateY: slide }] }]}>
              <View style={styles.logoBox}>
                <Icon name="taxi" size={40} color="#FFFFFF" />
              </View>
              <Text style={styles.title}>Sarix Go</Text>
              <Text style={styles.subtitle}>{t('telegramLogin.subtitle')}</Text>
            </Animated.View>

            <Animated.View style={[styles.body, { opacity: fade, transform: [{ translateY: slide }] }]}>
              {waiting && authProvider === 'google' ? (
                <View style={styles.waitingBox}>
                  {!error ? <ActivityIndicator size="large" color="#FFFFFF" /> : null}
                  <Text style={styles.waitingText}>{t('telegramLogin.googleButton')}</Text>
                  {error ? <Text style={styles.errorText}>{error}</Text> : null}
                  {(deepLink || error) && (
                    <TouchableOpacity
                      onPress={() => {
                        if (error || !deepLink) {
                          void startGoogleLogin();
                        } else if (/^https?:\/\//i.test(deepLink)) {
                          Linking.openURL(deepLink).catch(() => {
                            setError(t('errors.networkError'));
                          });
                        }
                      }}
                    >
                      <Text style={styles.linkText}>{t('telegramLogin.reopenGoogle')}</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    onPress={() => {
                      setWaiting(false);
                      setToken(null);
                      pendingGoogleTokenRef.current = null;
                      handledGoogleKeyRef.current = null;
                      void clearPendingGoogleToken();
                      setCode('');
                      setError('');
                    }}
                  >
                    <Text style={styles.backText}>{`\u2190 ${t('telegramLogin.restart')}`}</Text>
                  </TouchableOpacity>
                </View>
              ) : waiting ? (
                <View style={styles.waitingBox}>
                  <Text style={styles.waitingText}>{t('telegramLogin.codeTitle')}</Text>
                  <Text style={styles.waitingHint}>{t('telegramLogin.codeHint')}</Text>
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
                  {deepLink && (
                    <TouchableOpacity
                      onPress={() => {
                        if (/^(https?:|tg:)/i.test(deepLink)) {
                          Linking.openURL(deepLink).catch(() => {
                            setError(t('telegramLogin.cannotOpenTelegram'));
                          });
                        }
                      }}
                    >
                      <Text style={styles.linkText}>{t('telegramLogin.openAgain')}</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    onPress={() => {
                      setWaiting(false);
                      setToken(null);
                      pendingGoogleTokenRef.current = null;
                      void clearPendingGoogleToken();
                      setCode('');
                      setError('');
                    }}
                  >
                    <Text style={styles.backText}>{`\u2190 ${t('telegramLogin.restart')}`}</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View style={styles.steps}>
                  <Step n="1" text={t('telegramLogin.step1')} />
                  <Step n="2" text={t('telegramLogin.step2')} />
                  <Step n="3" text={t('telegramLogin.step3')} />
                  <Step n="4" text={t('telegramLogin.step4')} />
                  {error ? <Text style={styles.errorText}>{error}</Text> : null}
                </View>
              )}
            </Animated.View>

            <Animated.View style={[styles.footer, { opacity: fade }]}>
              {waiting && authProvider === 'google' ? null : waiting ? (
                <TouchableOpacity
                  style={[styles.telegramBtn, !canVerify && styles.btnDisabled]}
                  onPress={submitCode}
                  disabled={!canVerify}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel={t('telegramLogin.verify')}
                >
                  {verifying ? (
                    <ActivityIndicator color="#1565E0" />
                  ) : (
                    <Text style={styles.telegramBtnText}>{t('telegramLogin.verify')}</Text>
                  )}
                </TouchableOpacity>
              ) : (
                <>
                  <TouchableOpacity
                    style={[styles.telegramBtn, anyLoading && styles.btnDisabled]}
                    onPress={startLogin}
                    disabled={anyLoading}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    accessibilityLabel={t('telegramLogin.button')}
                  >
                    {loading ? (
                      <ActivityIndicator color="#1565E0" />
                    ) : (
                      <>
                        <Icon name="telegram" size={20} color="#1565E0" />
                        <Text style={styles.telegramBtnText}>
                          {t('telegramLogin.button').replace(/^📲\s*/, '')}
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>

                  <View style={styles.dividerRow}>
                    <View style={styles.dividerLine} />
                    <Text style={styles.dividerText}>{t('telegramLogin.orDivider')}</Text>
                    <View style={styles.dividerLine} />
                  </View>

                  <TouchableOpacity
                    style={[styles.googleBtn, anyLoading && styles.btnDisabled]}
                    onPress={startGoogleLogin}
                    disabled={anyLoading}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    accessibilityLabel={t('telegramLogin.googleButton')}
                  >
                    {googleLoading ? (
                      <ActivityIndicator color="#FFFFFF" />
                    ) : (
                      <>
                        <View style={styles.googleIconBadge}>
                          <Icon name="google" size={18} color="#EA4335" />
                        </View>
                        <Text style={styles.googleBtnText}>
                          {t('telegramLogin.googleButton')}
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                </>
              )}
            </Animated.View>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}

const Step: React.FC<{ n: string; text: string }> = ({ n, text }) => {
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.stepRow}>
      <View style={styles.stepNum}>
        <Text style={styles.stepNumText}>{n}</Text>
      </View>
      <Text style={styles.stepText}>{text}</Text>
    </View>
  );
};

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: 'transparent',
    paddingHorizontal: spacing.lg,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'space-between',
  },
  topLangRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingTop: spacing.sm,
  },
  langPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
  },
  langPillFlag: { fontSize: 15 },
  langPillText: {
    ...typography.caption,
    color: '#FFFFFF',
    fontWeight: '700',
  },
  header: {
    alignItems: 'center',
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
  },
  logoBox: {
    width: 88,
    height: 88,
    borderRadius: radius.lg,
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
  },
  title: { ...typography.h1, color: colors.textOnPrimary },
  subtitle: {
    ...typography.body,
    color: colors.textOnPrimary,
    opacity: 0.85,
    marginTop: spacing.xs,
    textAlign: 'center',
  },
  body: {
    flex: 1,
    justifyContent: 'center',
  },
  steps: {
    gap: spacing.md,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  stepNum: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.2)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepNumText: {
    ...typography.bodyBold,
    color: '#FFFFFF',
    fontWeight: '800',
  },
  stepText: {
    flex: 1,
    ...typography.body,
    color: colors.textOnPrimary,
  },
  waitingBox: {
    alignItems: 'center',
    gap: spacing.md,
  },
  codeInput: {
    width: '100%',
    ...typography.h1,
    color: colors.textOnPrimary,
    letterSpacing: 12,
    paddingVertical: spacing.md,
    borderBottomWidth: 2,
    borderBottomColor: '#FFFFFF',
  },
  waitingText: {
    ...typography.h3,
    color: colors.textOnPrimary,
    textAlign: 'center',
  },
  waitingHint: {
    ...typography.body,
    color: 'rgba(255,255,255,0.85)',
    textAlign: 'center',
  },
  linkText: {
    ...typography.body,
    color: colors.textOnPrimary,
    textDecorationLine: 'underline',
    marginTop: spacing.sm,
  },
  backText: {
    ...typography.caption,
    color: 'rgba(255,255,255,0.75)',
    marginTop: spacing.xs,
  },
  errorText: {
    ...typography.caption,
    color: '#FCA5A5',
    textAlign: 'center',
    marginTop: spacing.md,
  },
  footer: {
    paddingBottom: spacing.lg,
  },
  telegramBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: '#FFFFFF',
    paddingVertical: 18,
    paddingHorizontal: 24,
    borderRadius: radius.md,
    shadowColor: '#000000',
    shadowOpacity: 0.14,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 2,
  },
  telegramBtnText: {
    ...typography.button,
    fontSize: 16,
    fontWeight: '700',
    color: '#1565E0',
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
  googleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: 'rgba(255,255,255,0.16)',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.42)',
    paddingVertical: 15,
    paddingHorizontal: 24,
    borderRadius: radius.md,
  },
  googleIconBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  googleBtnText: {
    ...typography.button,
    fontSize: 16,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  btnDisabled: {
    opacity: 0.5,
  },
});


