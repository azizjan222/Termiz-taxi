import React, { useEffect, useRef, useState } from 'react';
import {
  AppState,
  StyleSheet,
  Animated,
  Easing,
  Dimensions,
  Pressable,
  Text,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

import { colors } from '../theme';
import { isWinterSeason } from './WinterSnowOverlay';

const { width } = Dimensions.get('window');

// Driver app entry palette — royal BLUE ("ko'k").
// The middle stop matches the native splash backgroundColor (#011D56 in app.json)
// so there is no visible colour jump when the JS splash takes over.
const WINTER_ACTIVE = isWinterSeason();
const GRADIENT: [string, string, string] = WINTER_ACTIVE
  ? ['#1248A8', '#011D56', '#021238']
  : ['#2E7BF0', '#194083', '#0B2A5E'];

const FONT_SIZE = Math.min(Math.round(width * 0.105), 44);
const GLOW_SIZE = width * 0.95;

/** Minimum time the wordmark stays on screen before it may fade out. */
const MIN_VISIBLE_MS = 1100;
/** Hard upper bound from mount: splash MUST finish by this point no matter what. */
const MAX_SPLASH_MS = 2800;
/** Duration of the exit fade. */
const EXIT_MS = 320;

interface Props {
  /**
   * When false the splash keeps showing (app bootstrap still running).
   * The exit animation only starts once this is true AND the minimum
   * visible time has elapsed — so the user never sees a blank frame.
   */
  ready?: boolean;
  onFinish: () => void;
}

/**
 * Lightweight, freeze-proof animated splash (driver app).
 *
 * Uses a single native-driver entrance + exit animation (instead of 30+ parallel
 * per-letter springs and snowfall loops, which could stall mid-wordmark on Android
 * Fabric after long background/Doze wakeups), backed by an AppState resume check,
 * a hard upper timer, and a tap-to-continue escape valve.
 */
export const AnimatedSplash: React.FC<Props> = ({ ready = true, onFinish }) => {
  const [screenOpacity] = useState(() => new Animated.Value(1));
  const [wordOpacity] = useState(() => new Animated.Value(0));
  const [wordTranslateY] = useState(() => new Animated.Value(14));
  const [glowScale] = useState(() => new Animated.Value(0.92));

  const [minElapsed, setMinElapsed] = useState(false);
  const mountedAtRef = useRef(Date.now());
  const readyRef = useRef(ready);
  readyRef.current = ready;

  const exitStartedRef = useRef(false);
  const finishedRef = useRef(false);
  const onFinishRef = useRef(onFinish);
  useEffect(() => {
    onFinishRef.current = onFinish;
  }, [onFinish]);

  const exitFallbackRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const finishOnce = () => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    if (exitFallbackRef.current) {
      clearTimeout(exitFallbackRef.current);
      exitFallbackRef.current = null;
    }
    onFinishRef.current();
  };

  useEffect(() => {
    // Single lightweight entrance animation — full "Sarix Driver" wordmark always appears cleanly.
    Animated.parallel([
      Animated.timing(wordOpacity, {
        toValue: 1,
        duration: 420,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(wordTranslateY, {
        toValue: 0,
        duration: 420,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(glowScale, {
        toValue: 1.04,
        duration: 950,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
    ]).start();

    const minTimer = setTimeout(() => setMinElapsed(true), MIN_VISIBLE_MS);
    const hardTimer = setTimeout(() => finishOnce(), MAX_SPLASH_MS);

    // If Android paused JS timers while backgrounded/dozing during mount, immediately
    // recover the instant the user brings the app into the foreground.
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') return;
      const age = Date.now() - mountedAtRef.current;
      if (age >= MAX_SPLASH_MS || (readyRef.current && age >= MIN_VISIBLE_MS)) {
        finishOnce();
      } else if (age >= MIN_VISIBLE_MS) {
        setMinElapsed(true);
      }
    });

    return () => {
      clearTimeout(minTimer);
      clearTimeout(hardTimer);
      appStateSub.remove();
      if (exitFallbackRef.current) {
        clearTimeout(exitFallbackRef.current);
        exitFallbackRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ready || !minElapsed || exitStartedRef.current) return;
    exitStartedRef.current = true;

    // Fallback in case Android disables animations (Animator duration scale = 0) or
    // Fabric drops the native animation completion callback.
    exitFallbackRef.current = setTimeout(() => finishOnce(), EXIT_MS + 250);

    Animated.timing(screenOpacity, {
      toValue: 0,
      duration: EXIT_MS,
      easing: Easing.in(Easing.quad),
      useNativeDriver: true,
    }).start(() => finishOnce());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, minElapsed]);

  const handlePress = () => {
    if (Date.now() - mountedAtRef.current >= MIN_VISIBLE_MS) {
      finishOnce();
    }
  };

  return (
    <Pressable style={StyleSheet.absoluteFill} onPress={handlePress}>
      <Animated.View style={[styles.container, { opacity: screenOpacity }]}>
        <LinearGradient
          colors={GRADIENT}
          start={{ x: 0.1, y: 0 }}
          end={{ x: 0.9, y: 1 }}
          style={StyleSheet.absoluteFill}
        />

        {/* Soft radial-ish glow (stacked faint circles) behind the wordmark */}
        <Animated.View
          style={[styles.glowWrap, { transform: [{ scale: glowScale }] }]}
          pointerEvents="none"
        >
          <View style={[styles.glowCircle, styles.glowOuter]} />
          <View style={[styles.glowCircle, styles.glowMid]} />
          <View style={[styles.glowCircle, styles.glowInner]} />
        </Animated.View>

        {/* Wordmark — rendered as one solid block so it can never stall mid-word */}
        <Animated.View
          style={[
            styles.wordRow,
            {
              opacity: wordOpacity,
              transform: [{ translateY: wordTranslateY }],
            },
          ]}
        >
          <Text style={styles.letter}>Sarix</Text>
          <View style={styles.wordGap} />
          <Text style={[styles.letter, styles.letterAccent]}>Driver</Text>
        </Animated.View>
      </Animated.View>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: GRADIENT[1],
    zIndex: 999,
  },
  glowWrap: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  glowCircle: {
    position: 'absolute',
    backgroundColor: 'rgba(255,255,255,0.055)',
  },
  glowOuter: {
    width: GLOW_SIZE,
    height: GLOW_SIZE,
    borderRadius: GLOW_SIZE / 2,
  },
  glowMid: {
    width: GLOW_SIZE * 0.72,
    height: GLOW_SIZE * 0.72,
    borderRadius: (GLOW_SIZE * 0.72) / 2,
  },
  glowInner: {
    width: GLOW_SIZE * 0.46,
    height: GLOW_SIZE * 0.46,
    borderRadius: (GLOW_SIZE * 0.46) / 2,
  },
  wordRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
  },
  letter: {
    fontSize: FONT_SIZE,
    lineHeight: Math.round(FONT_SIZE * 1.2),
    fontWeight: '800',
    color: colors.white,
    letterSpacing: 0.5,
    textShadowColor: 'rgba(0,0,0,0.3)',
    textShadowOffset: { width: 0, height: 3 },
    textShadowRadius: 10,
  },
  letterAccent: {
    color: WINTER_ACTIVE ? '#FBBF24' : '#93C5FD',
  },
  wordGap: {
    width: FONT_SIZE * 0.3,
  },
});
