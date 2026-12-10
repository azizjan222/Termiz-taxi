export const colors = {
  // Brand (deep emerald-teal fintech identity)
  primary: '#0F766E',
  primaryLight: '#14B8A6',
  primaryDark: '#064E3B',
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
  textOnAccent: '#FFFFFF',

  // Semantic
  success: '#10B981',
  successLight: '#D1FAE5',
  error: '#EF4444',
  errorLight: '#FEE2E2',
  warning: '#F59E0B',
  warningLight: '#FEF3C7',
  info: '#0EA5E9',
  infoLight: '#E0F2FE',
} as const;

export const typography = {
  h1: { fontSize: 28, fontWeight: '800' as const, lineHeight: 36 },
  h2: { fontSize: 22, fontWeight: '800' as const, lineHeight: 30 },
  h3: { fontSize: 18, fontWeight: '600' as const, lineHeight: 26 },
  body: { fontSize: 16, fontWeight: '400' as const, lineHeight: 24 },
  bodyBold: { fontSize: 16, fontWeight: '600' as const, lineHeight: 24 },
  caption: { fontSize: 14, fontWeight: '400' as const, lineHeight: 20 },
  captionBold: { fontSize: 14, fontWeight: '600' as const, lineHeight: 20 },
  small: { fontSize: 12, fontWeight: '400' as const, lineHeight: 16 },
  button: { fontSize: 16, fontWeight: '600' as const, lineHeight: 22 },
};

export const spacing = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 };
export const radius = { sm: 8, md: 12, lg: 16, xl: 24, pill: 999, full: 999 };

export const gradients = {
  // Unified Emerald-Teal Fintech gradients across the driver app.
  purple: ['#0F766E', '#064E3B'] as const,
  gold: ['#14B8A6', '#0F766E'] as const,
  navy: ['#064E3B', '#0F766E', '#0D9488'] as const,
};
