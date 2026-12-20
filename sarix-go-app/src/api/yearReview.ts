import AsyncStorage from '@react-native-async-storage/async-storage';
import { api } from './client';

export interface YearReviewRoute {
  from_city: string;
  to_city: string;
  count: number;
}

export interface YearReviewBusiestMonth {
  month: number; // 1..12
  count: number;
}

export type PassengerYearTier = 'vip' | 'explorer' | 'regular' | 'traveler' | 'newcomer';

export interface PassengerYearInReview {
  year: number;
  user_name: string;
  days_with_app: number;
  joined_at: string | null;
  total_orders: number;
  completed_orders: number;
  cancelled_orders: number;
  taxi_orders: number;
  full_car_orders: number;
  parcel_orders: number;
  app_usage_count: number;
  active_days: number;
  total_seats_booked: number;
  total_distance_km: number;
  total_spent: number;
  total_saved: number;
  bonus_balance: number;
  referral_count: number;
  favorite_route: YearReviewRoute | null;
  busiest_month: YearReviewBusiestMonth | null;
  rating: number | null;
  rating_count: number;
  tier: PassengerYearTier;
}

export const PASSENGER_YEAR_REVIEW_SEEN_KEY = '@sarixgo/year_review_2026_v1_seen';

/**
 * Year-in-review home card and auto-popup stay visible through December 31
 * and automatically turn off starting January 1.
 */
export function isYearReviewActive(date: Date = new Date()): boolean {
  return date.getMonth() === 11;
}

const VISIT_STORAGE_PREFIX = '@sarixgo/app_visits_v1_';
const VISIT_DEBOUNCE_MS = 10 * 60 * 1000; // 10 minutes between distinct launches

interface LocalVisitRecord {
  count: number;
  lastTs: number;
}

/** Record an honest local app launch (debounced so rapid screen switches are not double-counted). */
export async function recordPassengerAppVisit(year: number = new Date().getFullYear()): Promise<number> {
  const key = `${VISIT_STORAGE_PREFIX}${year}`;
  const now = Date.now();
  try {
    const raw = await AsyncStorage.getItem(key);
    let rec: LocalVisitRecord = { count: 0, lastTs: 0 };
    if (raw) {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.count === 'number' && typeof parsed?.lastTs === 'number') {
        rec = parsed;
      }
    }
    if (rec.count === 0 || now - rec.lastTs >= VISIT_DEBOUNCE_MS) {
      rec = { count: rec.count + 1, lastTs: now };
      await AsyncStorage.setItem(key, JSON.stringify(rec));
    }
    return rec.count;
  } catch {
    return 1;
  }
}

export async function getLocalPassengerVisits(year: number = new Date().getFullYear()): Promise<number> {
  const key = `${VISIT_STORAGE_PREFIX}${year}`;
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    return typeof parsed?.count === 'number' && parsed.count > 0 ? parsed.count : 0;
  } catch {
    return 0;
  }
}

export async function getPassengerYearInReview(year?: number): Promise<PassengerYearInReview> {
  const { data } = await api.get<PassengerYearInReview>('/api/user/year-in-review', {
    params: year ? { year } : undefined,
  });
  return data;
}
