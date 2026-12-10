/**
 * Sarix Go color system — Emerald-Teal Fintech design system.
 * Unified with the Driver app so both passenger and driver experiences share
 * a crisp, calm, high-contrast modern identity in both Light and Dark modes.
 *
 * NOTE: every key exists in BOTH light and dark so `darkColors: typeof lightColors`
 * holds and no screen loses a color it references.
 */

const primaryScale = {
  primary50: '#F0FDFA',
  primary100: '#CCFBF1',
  primary200: '#99F6E4',
  primary300: '#5EEAD4',
  primary400: '#2DD4BF',
  primary500: '#14B8A6',
  primary600: '#0D9488',
  primary700: '#0F766E', // brand base (deep emerald-teal)
  primary800: '#115E59',
  primary900: '#064E3B',
} as const;

const neutralScale = {
  neutral50: '#F8FAFC',
  neutral100: '#F3F7F6',
  neutral200: '#E2ECE9',
  neutral300: '#CBD5E1',
  neutral400: '#94A3B8',
  neutral500: '#64748B',
  neutral600: '#475569',
  neutral700: '#334155',
  neutral800: '#1E293B',
  neutral900: '#0F172A',
} as const;

const accentScale = {
  accent50: '#ECFDF5',
  accent100: '#D1FAE5',
  accent200: '#A7F3D0',
  accent300: '#6EE7B7',
  accent400: '#34D399',
  accent500: '#10B981',
  accent600: '#059669',
  accent700: '#047857',
  accent800: '#065F46',
  accent900: '#064E3B',
} as const;

const scales = { ...primaryScale, ...neutralScale, ...accentScale };

export const lightColors = {
  ...scales,

  // Brand (deep emerald-teal fintech identity)
  primary: '#0F766E',
  primaryLight: '#14B8A6',
  primaryDark: '#064E3B',
  accent: '#0D9488',
  accentLight: '#2DD4BF',
  accentDark: '#0F766E',
  accentSoft: '#ECFDF5',

  // Surfaces (crisp mint-neutral canvas + pure white cards)
  white: '#FFFFFF',
  background: '#FFFFFF',
  surface: '#F3F7F6',
  card: '#FFFFFF',
  elevated: '#FFFFFF',
  border: '#E2ECE9',
  outline: '#E2ECE9',
  divider: '#EAF1EF',
  backdrop: 'rgba(6, 30, 28, 0.52)',

  // Text — clear 3-step hierarchy, AA compliant
  text: '#0F172A',
  textSecondary: '#475569',
  textMuted: '#64748B',
  textOnPrimary: '#FFFFFF',
  textOnAccent: '#064E3B',

  // Semantic
  success: '#10B981',
  successLight: '#D1FAE5',
  error: '#EF4444',
  errorLight: '#FEE2E2',
  warning: '#F59E0B',
  warningLight: '#FEF3C7',
  info: '#0EA5E9',
  infoLight: '#E0F2FE',

  // Order statuses
  statusNew: '#0EA5E9',
  statusAccepted: '#F59E0B',
  statusInProgress: '#0F766E',
  statusCompleted: '#10B981',
  statusCancelled: '#EF4444',

  // Map
  mapMarker: '#0D9488',
  mapRoute: '#0F766E',
};

export const darkColors: typeof lightColors = {
  ...scales,

  // Brand — vibrant emerald-teal tuned for dark slate-teal surfaces
  primary: '#0D9488',
  primaryLight: '#2DD4BF',
  primaryDark: '#064E3B',
  accent: '#14B8A6',
  accentLight: '#5EEAD4',
  accentDark: '#0F766E',
  accentSoft: '#113B38',

  // Surfaces — layered dark slate-teal
  white: '#152328',
  background: '#0B1215',
  surface: '#101B1F',
  card: '#152328',
  elevated: '#1C2E34',
  border: '#243B42',
  outline: '#243B42',
  divider: '#1D3138',
  backdrop: 'rgba(0, 0, 0, 0.68)',

  // Text — AA compliant on dark slate-teal surfaces
  text: '#F8FAFC',
  textSecondary: '#CBD5E1',
  textMuted: '#94A3B8',
  textOnPrimary: '#FFFFFF',
  textOnAccent: '#CCFBF1',

  // Semantic
  success: '#10B981',
  successLight: '#064E3B',
  error: '#F87171',
  errorLight: '#451A1A',
  warning: '#FBBF24',
  warningLight: '#452C0A',
  info: '#38BDF8',
  infoLight: '#0C3547',

  // Order statuses
  statusNew: '#38BDF8',
  statusAccepted: '#FBBF24',
  statusInProgress: '#2DD4BF',
  statusCompleted: '#10B981',
  statusCancelled: '#F87171',

  // Map
  mapMarker: '#2DD4BF',
  mapRoute: '#14B8A6',
};

export type ThemeColors = typeof lightColors;
