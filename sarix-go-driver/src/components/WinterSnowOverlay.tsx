import React, { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Dimensions,
  Easing,
  StyleSheet,
  View,
} from 'react-native';

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');

/**
 * Returns true during winter & New Year months (December, January, February).
 * Automatically turns off starting March 1 without requiring a manual code revert.
 */
export function isWinterSeason(date: Date = new Date()): boolean {
  const month = date.getMonth();
  return month === 11 || month === 0 || month === 1;
}

interface FlakeConfig {
  id: number;
  xPct: number;
  size: number;
  duration: number;
  delay: number;
  sway: number;
  opacity: number;
}

// Deterministic snowflake layout — no Math.random() during render.
const FLAKES: FlakeConfig[] = [
  { id: 0, xPct: 0.06, size: 5, duration: 7200, delay: 0, sway: 14, opacity: 0.72 },
  { id: 1, xPct: 0.14, size: 3.5, duration: 9100, delay: 1100, sway: -12, opacity: 0.55 },
  { id: 2, xPct: 0.22, size: 6.5, duration: 6800, delay: 400, sway: 18, opacity: 0.78 },
  { id: 3, xPct: 0.31, size: 4, duration: 8400, delay: 1800, sway: -16, opacity: 0.58 },
  { id: 4, xPct: 0.39, size: 5.5, duration: 7600, delay: 750, sway: 12, opacity: 0.7 },
  { id: 5, xPct: 0.48, size: 3, duration: 9600, delay: 2300, sway: -10, opacity: 0.48 },
  { id: 6, xPct: 0.56, size: 6, duration: 7000, delay: 250, sway: 16, opacity: 0.75 },
  { id: 7, xPct: 0.64, size: 4, duration: 8700, delay: 1450, sway: -14, opacity: 0.6 },
  { id: 8, xPct: 0.73, size: 5.5, duration: 7400, delay: 600, sway: 15, opacity: 0.72 },
  { id: 9, xPct: 0.81, size: 3.5, duration: 9200, delay: 2000, sway: -12, opacity: 0.54 },
  { id: 10, xPct: 0.89, size: 6, duration: 6900, delay: 900, sway: 14, opacity: 0.74 },
  { id: 11, xPct: 0.94, size: 4, duration: 8300, delay: 1600, sway: -11, opacity: 0.56 },
  { id: 12, xPct: 0.19, size: 4.5, duration: 8000, delay: 2700, sway: 13, opacity: 0.62 },
  { id: 13, xPct: 0.44, size: 5, duration: 7500, delay: 3100, sway: -15, opacity: 0.66 },
  { id: 14, xPct: 0.69, size: 4.5, duration: 8200, delay: 2500, sway: 11, opacity: 0.6 },
  { id: 15, xPct: 0.86, size: 3.5, duration: 9000, delay: 3400, sway: -13, opacity: 0.5 },
];

interface WinterSnowOverlayProps {
  /** Height of the snowfall zone; defaults to full window height. */
  height?: number;
  /** Number of flakes (up to 16). */
  count?: number;
  /** Visual contrast preset depending on the underlying surface. */
  variant?: 'splash' | 'light' | 'dark';
  /** Set false to stop all loops cleanly (e.g. during splash exit). */
  active?: boolean;
}

/**
 * Lightweight, native-driver-only seasonal snowfall overlay.
 * Respects OS Reduce Motion, never intercepts touches, and cleans up every loop on unmount.
 */
export const WinterSnowOverlay: React.FC<WinterSnowOverlayProps> = ({
  height = SCREEN_HEIGHT,
  count = 14,
  variant = 'splash',
  active = true,
}) => {
  const seasonal = isWinterSeason();
  const [reduceMotion, setReduceMotion] = useState(false);
  const [progress] = useState(() => FLAKES.map(() => new Animated.Value(0)));

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (mounted) setReduceMotion(enabled);
      })
      .catch(() => {});

    const sub = AccessibilityInfo.addEventListener?.('reduceMotionChanged', (enabled) => {
      if (mounted) setReduceMotion(enabled);
    });

    return () => {
      mounted = false;
      sub?.remove?.();
    };
  }, []);

  const visibleCount = Math.min(Math.max(count, 0), FLAKES.length);

  useEffect(() => {
    if (!seasonal || !active || reduceMotion || visibleCount === 0) return;

    const loops: Animated.CompositeAnimation[] = [];

    for (let i = 0; i < visibleCount; i += 1) {
      const flake = FLAKES[i];
      const val = progress[i];
      val.setValue(0);

      // Scale duration proportionally when constrained to a short header strip.
      const heightRatio = Math.max(0.45, Math.min(1, height / SCREEN_HEIGHT));
      const duration = Math.round(flake.duration * heightRatio);

      const loop = Animated.loop(
        Animated.sequence([
          Animated.delay(flake.delay % duration),
          Animated.timing(val, {
            toValue: 1,
            duration,
            easing: Easing.linear,
            useNativeDriver: true,
          }),
          Animated.timing(val, {
            toValue: 0,
            duration: 0,
            useNativeDriver: true,
          }),
        ])
      );
      loops.push(loop);
      loop.start();
    }

    return () => {
      loops.forEach((loop) => loop.stop());
    };
  }, [seasonal, active, reduceMotion, visibleCount, height, progress]);

  if (!seasonal || !active || reduceMotion || visibleCount === 0) {
    return null;
  }

  const flakeColor =
    variant === 'light'
      ? '#60A5FA'
      : variant === 'dark'
        ? '#BAE6FD'
        : '#FFFFFF';

  const opacityMultiplier =
    variant === 'light' ? 0.55 : variant === 'dark' ? 0.6 : 0.85;

  return (
    <View
      style={[styles.container, { height }]}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {FLAKES.slice(0, visibleCount).map((flake, index) => {
        const val = progress[index];
        const translateY = val.interpolate({
          inputRange: [0, 1],
          outputRange: [-16, height + 16],
        });
        const translateX = val.interpolate({
          inputRange: [0, 0.25, 0.5, 0.75, 1],
          outputRange: [0, flake.sway, 0, -flake.sway * 0.8, 0],
        });
        const opacity = val.interpolate({
          inputRange: [0, 0.1, 0.82, 1],
          outputRange: [
            0,
            flake.opacity * opacityMultiplier,
            flake.opacity * opacityMultiplier,
            0,
          ],
        });

        return (
          <Animated.View
            key={flake.id}
            style={[
              styles.flake,
              {
                left: flake.xPct * SCREEN_WIDTH,
                width: flake.size,
                height: flake.size,
                borderRadius: flake.size / 2,
                backgroundColor: flakeColor,
                opacity,
                transform: [{ translateY }, { translateX }],
              },
            ]}
          />
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    overflow: 'hidden',
    zIndex: 2,
  },
  flake: {
    position: 'absolute',
    top: 0,
  },
});
