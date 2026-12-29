/**
 * Pure, side-effect-free helpers for the passenger live order tracking map.
 * Mirrors sarix-go-driver/src/components/driverMap.helpers.ts so both apps
 * calculate and display the exact same distance & ETA.
 */

export type Coords = { lat: number; lon: number };

const EARTH_RADIUS_M = 6371000;

/** Average speed (km/h) used for the coarse ETA hint — matches driver app. */
export const ETA_AVG_SPEED_KMH = 30;

/** True only when both coordinates are finite real numbers. */
export function isFiniteCoord(lat: unknown, lon: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon)
  );
}

/**
 * Active target point for the passenger map:
 *  - 'in_progress' (passenger on board) -> destination (to_lat, to_lon)
 *  - 'accepted' (driver heading to pickup) -> pickup (from_lat, from_lon)
 * Returns null if coordinates are missing or order is not in an active tracking state.
 */
export function derivePassengerTarget(
  order: {
    status?: string | null;
    from_lat?: number | null;
    from_lon?: number | null;
    to_lat?: number | null;
    to_lon?: number | null;
  } | null
): Coords | null {
  if (!order) return null;
  if (order.status === 'in_progress') {
    return isFiniteCoord(order.to_lat, order.to_lon)
      ? { lat: order.to_lat as number, lon: order.to_lon as number }
      : null;
  }
  if (order.status === 'accepted') {
    return isFiniteCoord(order.from_lat, order.from_lon)
      ? { lat: order.from_lat as number, lon: order.from_lon as number }
      : null;
  }
  return null;
}

/** Great-circle distance in meters between two points (haversine formula). */
export function haversineMeters(a: Coords | null, b: Coords | null): number {
  if (!a || !b) return NaN;
  if (!isFiniteCoord(a.lat, a.lon) || !isFiniteCoord(b.lat, b.lon)) return NaN;

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));

  const meters = EARTH_RADIUS_M * c;
  return meters < 0 ? 0 : meters;
}

/** Human-friendly distance label ("3.1 km" or "450 m"). */
export function formatDistance(
  meters: number,
  units: { km: string; m: string } = { km: 'km', m: 'm' }
): string {
  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters < 0) {
    return '—';
  }
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(1)} ${units.km}`;
  }
  return `${Math.round(meters)} ${units.m}`;
}

/** Coarse ETA label derived from distance and assumed average speed. */
export function formatEta(
  meters: number,
  avgSpeedKmh: number = ETA_AVG_SPEED_KMH,
  minuteLabel = 'daqiqa'
): string {
  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters < 0) {
    return '—';
  }
  if (typeof avgSpeedKmh !== 'number' || !Number.isFinite(avgSpeedKmh) || avgSpeedKmh <= 0) {
    return '—';
  }
  const minutes = Math.round(((meters / 1000) / avgSpeedKmh) * 60);
  return `${minutes} ${minuteLabel}`;
}
