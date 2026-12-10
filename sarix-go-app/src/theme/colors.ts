/**
 * Sarix Go static brand colors (light) — Emerald-Teal Fintech palette.
 * Mirrors `lightColors` in colors-themed.ts.
 */
export const colors = {
  // Primary brand (deep emerald-teal)
  primary: '#0F766E',
  primaryLight: '#14B8A6',
  primaryDark: '#064E3B',

  // Accent (fresh teal)
  accent: '#0D9488',
  accentLight: '#2DD4BF',
  accentDark: '#0F766E',
  accentSoft: '#ECFDF5',

  // Brand tonal scale (50 -> 900)
  primary50: '#F0FDFA',
  primary100: '#CCFBF1',
  primary200: '#99F6E4',
  primary300: '#5EEAD4',
  primary400: '#2DD4BF',
  primary500: '#14B8A6',
  primary600: '#0D9488',
  primary700: '#0F766E',
  primary800: '#115E59',
  primary900: '#064E3B',

  // Neutrals
  white: '#FFFFFF',
  background: '#FFFFFF',
  surface: '#F3F7F6',
  card: '#FFFFFF',
  elevated: '#FFFFFF',
  border: '#E2ECE9',
  outline: '#E2ECE9',
  divider: '#EAF1EF',

  // Neutral tonal scale (50 -> 900)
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

  // Text — AA compliant hierarchy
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

  // Status (for orders)
  statusNew: '#0EA5E9',
  statusAccepted: '#F59E0B',
  statusInProgress: '#0F766E',
  statusCompleted: '#10B981',
  statusCancelled: '#EF4444',

  // Map
  mapMarker: '#0D9488',
  mapRoute: '#0F766E',
} as const;

export type ColorKey = keyof typeof colors;

export const gradients = {
  // Unified Emerald-Teal Fintech gradients across the passenger app.
  purple: ['#064E3B', '#0F766E', '#0D9488'] as const,
  gold: ['#14B8A6', '#0F766E'] as const,
  header: ['#064E3B', '#0F766E', '#0D9488'] as const,
};
