import { create } from 'zustand';
import { type DriverOrder, type OrderChatMessage } from '../api/driver';

export type RealtimeStatus =
  | 'connecting'
  | 'open'
  | 'closed'
  | 'reconnecting'
  /** The server rejected our token; reconnecting is pointless until the driver signs in. */
  | 'unauthorized';

export interface RealtimeEvent {
  kind: 'new_order' | 'order_cancelled' | 'order_taken' | 'order_message' | 'balance_updated';
  order?: DriverOrder;
  orderId?: number;
  message?: OrderChatMessage;
  balance?: number;
  amount?: number;
  bonus?: number;
  seq: number;
}

interface RealtimeState {
  status: RealtimeStatus;
  lastEvent: RealtimeEvent | null;

  pushNewOrder: (order: DriverOrder) => void;
  pushCancelled: (orderId: number) => void;
  /** Another driver accepted the order: drop it silently, with no alarm. */
  pushTaken: (orderId: number) => void;
  pushOrderMessage: (orderId: number, message: OrderChatMessage) => void;
  pushBalanceUpdated: (payload: { balance?: number; amount?: number; bonus?: number }) => void;
  setStatus: (status: RealtimeStatus) => void;
}

// Monotonically increasing sequence so consumers can process each event exactly
// once and never re-process an event on an unrelated re-render.
let seqCounter = 0;

export const useRealtimeStore = create<RealtimeState>((set) => ({
  status: 'closed',
  lastEvent: null,

  pushNewOrder: (order) =>
    set({ lastEvent: { kind: 'new_order', order, seq: ++seqCounter } }),

  pushCancelled: (orderId) =>
    set({ lastEvent: { kind: 'order_cancelled', orderId, seq: ++seqCounter } }),

  pushTaken: (orderId) =>
    set({ lastEvent: { kind: 'order_taken', orderId, seq: ++seqCounter } }),

  pushOrderMessage: (orderId, message) =>
    set({ lastEvent: { kind: 'order_message', orderId, message, seq: ++seqCounter } }),

  pushBalanceUpdated: ({ balance, amount, bonus }) =>
    set({
      lastEvent: {
        kind: 'balance_updated',
        balance,
        amount,
        bonus,
        seq: ++seqCounter,
      },
    }),

  setStatus: (status) => set({ status }),
}));

