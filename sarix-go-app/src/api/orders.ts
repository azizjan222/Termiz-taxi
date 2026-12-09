import { api } from './client';

export type ServiceType = 'taxi' | 'parcel' | 'full_car';
export type OrderStatus = 'new' | 'accepted' | 'in_progress' | 'completed' | 'cancelled' | 'expired';

export interface Route {
  id: number;
  from_city: string;
  to_city: string;
  price_per_person: number;
  full_car_price: number;
  parcel_price: number;
  distance_km?: number;
}

export interface PriceQuote {
  from_city: string;
  to_city: string;
  service_type: ServiceType;
  persons: number;
  price: number;
  commission: number;
  price_per_person: number;
  negotiable?: boolean;
}

export interface Order {
  id: number;
  service_type: ServiceType;
  from_city: string;
  to_city: string;
  from_address?: string | null;
  to_address?: string | null;
  from_lat?: number | null;
  from_lon?: number | null;
  to_lat?: number | null;
  to_lon?: number | null;
  person_count: number;
  price: number;
  commission: number;
  /** Bonus wallet amount applied to this ride (server-authoritative). */
  bonus_used?: number;
  /** Promo code redeemed on this ride, if any. */
  promo_code?: string | null;
  /** Discount from the promo code (server-authoritative). */
  promo_discount?: number;
  /** What the passenger actually hands the driver: price - bonus_used - promo_discount. */
  payable?: number;
  /**
   * The passenger asked to spend bonus, but the amount is only fixed when a driver accepts.
   * Until then `bonus_used` is 0 and `payable` equals `price`, so the order screen needs
   * this to say "the discount applies once a driver accepts" instead of showing a total
   * that silently drops later.
   */
  use_bonus?: boolean;
  departure_time: string;
  status: OrderStatus;
  note?: string | null;
  payment_method?: 'cash' | 'card' | string;
  has_roof_rack: boolean;
  female_only: boolean;
  front_seat?: boolean;
  pickup_type?: 'door' | 'pitak';
  landmark?: string | null;
  parcel_recipient_name?: string | null;
  parcel_recipient_phone?: string | null;
  parcel_payer?: 'sender' | 'recipient' | string | null;
  parcel_type?: string | null;
  parcel_note?: string | null;
  source: string;
  created_at: string;
  accepted_at?: string | null;
  passenger_phone?: string;
  passenger_name?: string;
  driver?: {
    first_name: string | null;
    phone: string;
    car_model: string | null;
    car_number: string | null;
    car_color?: string | null;
    profile_photo_url?: string | null;
    seats?: number;
    rating: number;
    current_lat?: number | null;
    current_lon?: number | null;
    location_updated_at?: string | null;
    cabin_occupied?: number;
    cabin_capacity?: number;
    cabin_has_female?: boolean;
    cabin_front_taken?: boolean;
  };
}

export interface CreateOrderInput {
  service_type: ServiceType;
  from_city: string;
  to_city: string;
  from_address?: string;
  to_address?: string;
  from_lat?: number;
  from_lon?: number;
  to_lat?: number;
  to_lon?: number;
  person_count?: number;
  departure_time?: string;
  male_count?: number;
  female_count?: number;
  note?: string;
  has_roof_rack?: boolean;
  female_only?: boolean;
  front_seat?: boolean;
  pickup_type?: 'door' | 'pitak';
  landmark?: string;
  target_driver_id?: number;
  /**
   * Promo code to redeem with this order. The server recomputes the discount from the
   * fare and returns it as `promo_discount`, so never trust a client-side amount.
   * Omit (undefined) when no code was entered -- an invalid code rejects the order.
   */
  promo_code?: string;
  /**
   * Spend the passenger's bonus wallet on this ride.
   *
   * Opt-in per order, and only a request: the server decides the actual amount when a driver
   * accepts, capped at that ride's commission (the discount is funded from forgone commission,
   * never from the driver's earnings). So the final figure is `order.bonus_used`, which can be
   * less than the wallet balance or zero — never present a client-side amount as final.
   */
  use_bonus?: boolean;
  parcel_recipient_name?: string;
  parcel_recipient_phone?: string;
  parcel_payer?: 'sender' | 'recipient';
  parcel_type?: string;
  parcel_note?: string;
}

export interface RecommendedDriver {
  id: number;
  first_name: string | null;
  car_model: string | null;
  car_number?: string | null;
  car_color?: string | null;
  profile_photo_url?: string | null;
  seats: number;
  rating: number;
  departure_time: string;
  price_per_person: number;
}

export async function listCities(): Promise<string[]> {
  const response = await api.get<{ cities: string[] }>('/api/routes/cities');
  return response.data.cities;
}

export async function listRoutes(): Promise<{ routes: Route[]; settings: any }> {
  const response = await api.get('/api/routes');
  return response.data;
}

export async function getPriceQuote(
  from: string,
  to: string,
  type: ServiceType = 'taxi',
  persons: number = 1
): Promise<PriceQuote> {
  const response = await api.get<PriceQuote>('/api/routes/price', {
    params: { from, to, type, persons },
  });
  return response.data;
}

export async function createOrder(data: CreateOrderInput): Promise<{ order: Order; success: boolean }> {
  const response = await api.post('/api/orders', data);
  return response.data;
}

export async function listMyOrders(
  status: 'all' | 'active' | 'completed' | 'cancelled' = 'all'
): Promise<Order[]> {
  const response = await api.get<{ orders: Order[] }>('/api/orders/my', {
    params: { status },
  });
  return response.data.orders;
}

export async function getOrder(id: number): Promise<Order> {
  const response = await api.get<Order>(`/api/orders/${id}`);
  return response.data;
}

export type PassengerCancelReasonCode =
  | 'driver_asked_cancel'
  | 'driver_too_far'
  | 'plans_changed'
  | 'found_another';

export async function cancelOrder(
  id: number,
  payload?: { reason?: string; reason_code?: PassengerCancelReasonCode }
): Promise<{ success: boolean; refunded: boolean }> {
  const response = await api.post(`/api/orders/${id}/cancel`, payload ?? {});
  return response.data;
}

export async function getRecommendedDrivers(
  from: string,
  to: string,
  persons: number = 1
): Promise<RecommendedDriver[]> {
  const response = await api.get<{ drivers: RecommendedDriver[] }>(
    '/api/drivers/recommendations',
    { params: { from, to, persons } }
  );
  return response.data.drivers || [];
}

export interface RouteLiveStats {
  from_city: string;
  to_city: string;
  online_drivers: number;
  filling_cars: number;
  free_seats_in_filling_cars: number;
  front_seat_available: boolean;
  waiting_passengers: number;
}

export async function getRouteLiveStats(
  from: string,
  to: string
): Promise<RouteLiveStats> {
  const response = await api.get<RouteLiveStats>('/api/routes/live-stats', {
    params: { from, to },
  });
  return response.data;
}

export interface OrderChatMessage {
  id: number;
  order_id: number;
  sender_role: 'passenger' | 'driver';
  sender_id: number;
  text: string;
  created_at: string;
}

export interface OrderMessagesResponse {
  messages: OrderChatMessage[];
  chat_open: boolean;
  order_status: OrderStatus;
}

export async function listOrderMessages(orderId: number): Promise<OrderMessagesResponse> {
  const response = await api.get<OrderMessagesResponse>(`/api/orders/${orderId}/messages`);
  return response.data;
}

export async function sendOrderMessage(
  orderId: number,
  text: string
): Promise<{ message: OrderChatMessage; chat_open: boolean }> {
  const response = await api.post<{ message: OrderChatMessage; chat_open: boolean }>(
    `/api/orders/${orderId}/messages`,
    { text }
  );
  return response.data;
}

