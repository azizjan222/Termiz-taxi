import { api } from './client';

export interface PaymentMethod {
  id: 'card' | 'atmos';
  name: string;
  icon: string;
  description: string;
  card_number?: string;
  card_holder?: string;
  instant: boolean;
  disabled?: boolean;
}

export interface PaymentCreateResponse {
  payment_id: number;
  url: string;
  amount: number;
  transaction_id?: string | null;
}

export interface PaymentStatus {
  id: number;
  amount: number;
  bonus_amount: number;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'processing';
  balance?: number;
  created_at: string;
  processed_at?: string | null;
}

export async function listMethods(): Promise<PaymentMethod[]> {
  const response = await api.get<{ methods: PaymentMethod[] }>('/api/payments/methods');
  return response.data.methods;
}

export async function createAtmosPayment(amount: number): Promise<PaymentCreateResponse> {
  const response = await api.post('/api/payments/atmos/create', { amount });
  return response.data;
}

export async function verifyAtmosPayment(id: number): Promise<PaymentStatus> {
  const response = await api.post<PaymentStatus>(`/api/payments/atmos/${id}/verify`);
  return response.data;
}

export async function getPaymentStatus(id: number): Promise<PaymentStatus> {
  const response = await api.get<PaymentStatus>(`/api/payments/${id}/status`);
  return response.data;
}

export interface TopupScreenshotResponse {
  success: boolean;
  payment_id: number;
  amount: number;
  detected_amount?: number | null;
  status: 'pending' | 'approved' | 'rejected';
  auto_approved?: boolean;
  balance?: number;
  screenshot_url?: string;
  message: string;
}

/**
 * In-app manual top-up: upload a payment screenshot for automatic amount OCR +
 * admin approval. When `amount` is omitted, the backend reads the exact transfer
 * amount from the receipt image and sends it to the admin along with the screenshot.
 */
export async function submitTopupScreenshot(
  imageUri: string,
  amount?: number
): Promise<TopupScreenshotResponse> {
  const form = new FormData();
  if (typeof amount === 'number' && Number.isFinite(amount) && amount > 0) {
    form.append('amount', String(Math.round(amount)));
  }

  // Only trust an extension from the final path segment: Android's photo-picker
  // URIs (content://com.android.providers.media.photopicker/...) contain dots in
  // the authority, so a naive split('.') yields a filename with slashes in it.
  const lastSegment = imageUri.split('?')[0].split('/').pop() || '';
  const rawExt = lastSegment.includes('.')
    ? lastSegment.split('.').pop()!.toLowerCase()
    : '';
  const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
  const mime =
    ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  // React Native FormData file shape. The server re-detects the real type from
  // the file's magic bytes, so this name/type pair is only a hint.
  form.append('file', {
    uri: imageUri,
    name: `topup.${ext || 'jpg'}`,
    type: mime,
  } as any);

  const response = await api.post<TopupScreenshotResponse>(
    '/api/driver/payments/topup',
    form,
    { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 60000 }
  );
  return response.data;
}

export interface DriverPaymentItem {
  id: number;
  amount: number;
  bonus_amount: number;
  provider: string;
  status: 'pending' | 'processing' | 'approved' | 'rejected' | 'cancelled' | string;
  created_at: string | null;
  processed_at: string | null;
}

export interface DriverPaymentsSummary {
  total_approved_amount: number;
  approved_count: number;
  pending_count: number;
  rejected_count: number;
}

export interface DriverPaymentsResponse {
  payments: DriverPaymentItem[];
  summary: DriverPaymentsSummary;
}

export async function listMyPayments(
  status?: 'pending' | 'approved' | 'rejected' | 'cancelled'
): Promise<DriverPaymentsResponse> {
  const response = await api.get<DriverPaymentsResponse>('/api/driver/payments', {
    params: status ? { status } : undefined,
  });
  return response.data;
}
