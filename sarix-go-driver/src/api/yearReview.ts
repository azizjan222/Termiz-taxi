import { api } from './client';

export interface DriverYearRoute {
  from_city: string;
  to_city: string;
  count: number;
}

export interface DriverYearBusiestMonth {
  month: number; // 1..12
  count: number;
}

export type DriverYearTier = 'legend' | 'master' | 'pro' | 'active' | 'starter';

export interface DriverYearInReview {
  year: number;
  driver_name: string;
  car_model: string;
  car_number: string;
  days_with_app: number;
  joined_at: string | null;
  taken_orders: number;
  completed_orders: number;
  active_orders: number;
  missed_orders: number;
  driver_cancelled_orders: number;
  passenger_cancelled_orders: number;
  total_skipped_or_cancelled: number;
  offered_orders: number;
  acceptance_rate: number | null;
  passengers_carried: number;
  parcels_delivered: number;
  full_car_orders: number;
  total_distance_km: number;
  net_earnings: number;
  total_revenue: number;
  active_days: number;
  favorite_route: DriverYearRoute | null;
  busiest_month: DriverYearBusiestMonth | null;
  rating: number | null;
  rating_count: number;
  lifetime_orders: number;
  tier: DriverYearTier;
}

export const DRIVER_YEAR_REVIEW_SEEN_KEY = '@sarixdriver/year_review_2026_v1_seen';

/**
 * Year-in-review home card and auto-popup stay visible through December 31
 * and automatically turn off starting January 1.
 */
export function isYearReviewActive(date: Date = new Date()): boolean {
  return date.getMonth() === 11;
}

export async function getDriverYearInReview(year?: number): Promise<DriverYearInReview> {
  const { data } = await api.get<DriverYearInReview>('/api/driver/year-in-review', {
    params: year ? { year } : undefined,
  });
  return data;
}
