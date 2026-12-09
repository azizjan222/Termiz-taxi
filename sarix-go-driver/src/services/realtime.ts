import * as Haptics from 'expo-haptics';

import i18n from '../i18n';

import { WS_URL, getAuthToken, notifyUnauthorized } from '../api/client';
import { type DriverOrder } from '../api/driver';
import { formatAmount } from '../api/errors';
import { useRealtimeStore } from '../store/realtime';
import { useDriverStore } from '../store/driver';
import {
  playNewOrderAlert,
  playOrderCancelledAlert,
  playChatMessageAlert,
  newOrderBody,
} from './notifications';
import { addNotification } from './notificationHistory';

// ---------------------------------------------------------------------------
// Single, app-wide realtime WebSocket manager.
//
// Owns exactly one WebSocket instance for the whole app, auto-reconnects with
// exponential backoff, sends a periodic keep-alive ping, detects a silently
// dead socket, and publishes incoming events into the realtime store. Living
// outside any one screen means real-time order delivery (and the loud alert)
// keeps working regardless of which screen is mounted.
//
// Every socket callback is guarded with an identity check (`socket !== ws`) so
// a superseded/stale socket can never drive reconnects or fire duplicate
// alerts, and connect() cancels any pending reconnect so we never end up with
// two concurrent connections.
// ---------------------------------------------------------------------------

let socket: WebSocket | null = null;
let currentId: string | null = null;
let intentionalClose = false;
// Auth token sent in the WS URL so the backend can verify this driver's identity
// (prevents impersonation). Re-read from secure storage before EVERY open, including
// backoff reconnects: it used to be cached from the first connect(), so once a 401 had
// wiped the stored token the socket reconnected forever with a stale/empty one.
let authToken: string | null = null;

// Reconnect (exponential backoff) state.
const BACKOFF_STEPS = [1000, 2000, 5000, 10000, 15000];
let backoffIndex = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

// Keep-alive state.
const PING_INTERVAL_MS = 25000;
const ACTIVITY_TIMEOUT_MS = 35000;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let lastActivity = 0;
let lastPingSentAt = 0;
let lastBgOrderCheckAt = 0;

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function clearPingTimer() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
}

function startKeepAlive() {
  clearPingTimer();
  lastActivity = Date.now();
  lastPingSentAt = 0;
  pingTimer = setInterval(() => {
    const now = Date.now();
    // Only treat the socket as half-open if we actively sent a ping recently and received
    // no traffic back. When Android pauses JS timers in the background for >35s, a huge
    // gap since lastActivity just means the timer was suspended, NOT that the TCP socket died.
    if (
      lastPingSentAt > lastActivity &&
      now - lastPingSentAt >= PING_INTERVAL_MS &&
      now - lastPingSentAt < ACTIVITY_TIMEOUT_MS * 2 &&
      now - lastActivity > ACTIVITY_TIMEOUT_MS
    ) {
      try {
        socket?.close();
      } catch {}
      clearPingTimer();
      return;
    }
    try {
      lastPingSentAt = now;
      socket?.send('ping');
    } catch {}
  }, PING_INTERVAL_MS);
}

function scheduleReconnect() {
  if (intentionalClose || currentId == null) return;
  clearReconnectTimer();
  const delay = BACKOFF_STEPS[Math.min(backoffIndex, BACKOFF_STEPS.length - 1)];
  backoffIndex += 1;
  useRealtimeStore.getState().setStatus('reconnecting');
  reconnectTimer = setTimeout(() => {
    if (intentionalClose || currentId == null) return;
    openWithFreshToken(currentId);
  }, delay);
}

/**
 * Read the current token, then open. Every connection attempt goes through here so a
 * reconnect never reuses a token that has since been invalidated or cleared.
 */
function openWithFreshToken(id: string) {
  getAuthToken()
    .then((tok) => {
      if (currentId !== id || socket || intentionalClose) return;
      if (!tok) {
        // Do NOT open the WebSocket with an empty token: the server would immediately reply
        // {"type":"error","error":"unauthorized"}, which would falsely fire the "session
        // expired" alert during logout or a transient SecureStore hiccup.
        authToken = null;
        useRealtimeStore.getState().setStatus('closed');
        return;
      }
      authToken = tok;
      open(id);
    })
    .catch(() => {
      // Transient storage error — retry later instead of connecting with an empty token.
      if (currentId === id && !socket && !intentionalClose) {
        scheduleReconnect();
      }
    });
}

/**
 * The backend rejected our identity. Stop the reconnect loop — retrying with the same
 * (bad) credentials just spins forever — and hand off to the app so it can sign the
 * driver out and show the login screen.
 */
function handleUnauthorized() {
  intentionalClose = true;
  currentId = null;
  authToken = null;
  clearReconnectTimer();
  clearPingTimer();
  useRealtimeStore.getState().setStatus('unauthorized');
  notifyUnauthorized();
}

function handleMessage(data: any) {
  // The backend replies to our keep-alive 'ping' with the literal string 'pong'.
  if (data === 'pong') return;

  let msg: any;
  try {
    msg = typeof data === 'string' ? JSON.parse(data) : data;
  } catch {
    return;
  }
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'heartbeat') {
    try {
      socket?.send('ping');
    } catch {}
    if (useDriverStore.getState().isOnline && Date.now() - lastBgOrderCheckAt > 10000) {
      lastBgOrderCheckAt = Date.now();
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const bgLoc = require('./backgroundLocation');
        if (typeof bgLoc?.checkNewOrdersInBackground === 'function') {
          bgLoc.checkNewOrdersInBackground().catch(() => {});
        }
      } catch {}
    }
    return;
  }

  if (msg.type === 'error') {
    // The backend sends {"type":"error","error":"unauthorized"} and then closes when the
    // token in the WS URL does not verify. This branch did not exist, so the frame was
    // parsed and dropped and onclose reconnect-looped at the 15s backoff cap forever.
    if (msg.error === 'unauthorized') handleUnauthorized();
    return;
  }

  if (msg.type === 'new_order' && msg.order) {
    // Never alert an OFFLINE driver about a new order. The backend already skips
    // offline drivers, but a direct/recommended order or a toggle race could still
    // deliver one here — so guard the loud alarm + list update on the online flag.
    if (!useDriverStore.getState().isOnline) return;
    const order = msg.order as DriverOrder;
    // Loud sound + strong vibration + haptic feedback for the new order. This
    // now fires globally (any screen) instead of only on the Orders tab.
    playNewOrderAlert({
      from: order.from_city,
      to: order.to_city,
      price: order.price,
      orderId: order.id,
    });
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    addNotification({
      title: i18n.t('notifications.newOrder'),
      body: newOrderBody({ from: order.from_city, to: order.to_city, price: order.price }),
      type: 'new_order',
      data: { order_id: order.id },
    });
    useRealtimeStore.getState().pushNewOrder(order);
  } else if (msg.type === 'order_cancelled') {
    // Passenger cancelled (taxi or parcel): one-time voice alert + vibration + a
    // notice in the history list, then publish the event so the active screen can
    // surface an on-screen message and navigate away.
    playOrderCancelledAlert();
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    addNotification({
      title: i18n.t('notifications.orderCancelled'),
      body: i18n.t('notifications.orderCancelledBody'),
      type: 'order_cancelled',
      data: { order_id: msg.order_id },
    });
    useRealtimeStore.getState().pushCancelled(msg.order_id);
  } else if (msg.type === 'order_taken') {
    // Another driver won the order. Deliberately silent: no sound, no vibration, no
    // notification entry -- losing a race is not an event worth interrupting a driver
    // for. Consumers just drop the order from the list and dismiss the popup.
    const myTelegramId = useDriverStore.getState().driver?.telegram_id;
    if (
      myTelegramId != null &&
      msg.driver_telegram_id != null &&
      String(msg.driver_telegram_id) === String(myTelegramId)
    ) {
      return; // our own accept: the screen already navigated
    }
    if (msg.order_id == null) return;
    useRealtimeStore.getState().pushTaken(msg.order_id);
  } else if (msg.type === 'order_message' && msg.order_id && msg.message) {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    if (msg.message.sender_role !== 'driver') {
      const msgId = Number(msg.message.id) || undefined;
      playChatMessageAlert({
        orderId: Number(msg.order_id),
        text: String(msg.message.text || ''),
        messageId: msgId,
      });
      addNotification({
        title: `💬 ${i18n.t('order.passengerLabel', "Yo'lovchi")} (#${msg.order_id})`,
        body: String(msg.message.text || ''),
        type: 'order_message',
        data: { order_id: msg.order_id, message_id: msgId },
      });
    }
    useRealtimeStore.getState().pushOrderMessage(msg.order_id, msg.message);
  } else if (msg.type === 'balance_updated' || msg.type === 'topup_credited') {
    const newBalance = typeof msg.balance === 'number' && Number.isFinite(msg.balance) ? msg.balance : undefined;
    const addedAmount = typeof msg.amount === 'number' && Number.isFinite(msg.amount) ? msg.amount : 0;
    const bonusAmount = typeof msg.bonus === 'number' && Number.isFinite(msg.bonus) ? msg.bonus : 0;

    const driverState = useDriverStore.getState();
    if (newBalance !== undefined && driverState.driver) {
      driverState.setDriver({ ...driverState.driver, balance: newBalance });
    }
    driverState.loadDriver().catch(() => {});

    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    const totalAdded = addedAmount + bonusAmount;
    addNotification({
      title: i18n.t('more.balanceUpdatedTitle'),
      body: i18n.t('more.balanceUpdatedBody', {
        amount: formatAmount(totalAdded),
        balance: formatAmount(newBalance ?? driverState.driver?.balance ?? 0),
      }),
      type: 'balance_updated',
      data: { balance: newBalance, amount: addedAmount, bonus: bonusAmount },
    });
    useRealtimeStore.getState().pushBalanceUpdated({
      balance: newBalance,
      amount: addedAmount,
      bonus: bonusAmount,
    });
  }
}

function open(telegramId: string) {
  intentionalClose = false;
  useRealtimeStore.getState().setStatus(backoffIndex > 0 ? 'reconnecting' : 'connecting');

  const ws = new WebSocket(
    `${WS_URL}?role=driver&id=${telegramId}&token=${encodeURIComponent(authToken || '')}`
  );
  socket = ws;

  ws.onopen = () => {
    if (socket !== ws) return; // superseded by a newer socket
    backoffIndex = 0;
    useRealtimeStore.getState().setStatus('open');
    startKeepAlive();
  };

  ws.onmessage = (event) => {
    if (socket !== ws) return; // ignore messages from a superseded socket
    lastActivity = Date.now();
    try {
      handleMessage(event.data);
    } catch {}
  };

  ws.onerror = () => {
    if (socket !== ws) return; // superseded; let the owner handle its own lifecycle
    clearPingTimer();
    // onclose normally follows and drives the reconnect.
  };

  ws.onclose = () => {
    if (socket !== ws) return; // superseded by a newer socket; do nothing
    clearPingTimer();
    socket = null;
    if (intentionalClose) {
      useRealtimeStore.getState().setStatus('closed');
      return;
    }
    scheduleReconnect();
  };
}

/**
 * Connect the app-wide socket for the given driver. Idempotent: if a socket is
 * already CONNECTING/OPEN for the same id this is a no-op. Otherwise it cancels
 * any pending reconnect, supersedes any existing socket, and opens a fresh one -
 * guaranteeing there is never more than one concurrent connection.
 */
export function connect(telegramId: number | string) {
  const id = String(telegramId);

  // Already connecting/open for the same driver -> nothing to do.
  if (
    socket &&
    currentId === id &&
    (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)
  ) {
    return;
  }

  // Cancel any pending backoff reconnect (e.g. AppState foreground racing a
  // scheduled reconnect) and supersede any existing socket. Setting `socket`
  // to null first makes the old socket's async onclose a no-op (identity guard),
  // so it cannot schedule its own reconnect.
  clearReconnectTimer();
  if (socket) {
    const old = socket;
    socket = null;
    try {
      old.close();
    } catch {}
  }
  clearPingTimer();

  currentId = id;
  backoffIndex = 0;
  // Clear the "stay closed" latch. `disconnect()` and `handleUnauthorized()` both set
  // intentionalClose = true and nothing ever cleared it, while openWithFreshToken() refuses
  // to open when it is set. So once a driver logged out, or once the backend rejected their
  // token, connect() could NEVER open a socket again for the rest of the process: logging
  // back in left the app showing "Onlayn" with a green indicator and delivering zero orders
  // until the app was force-killed. connect() is an explicit request to be connected, so it
  // is the right place to release the latch.
  intentionalClose = false;
  openWithFreshToken(id);
}

/** Cleanly close the socket and stop all timers (no reconnect). */
export function disconnect() {
  intentionalClose = true;
  currentId = null;
  backoffIndex = 0;
  // Drop the cached auth token as well: disconnect() runs on logout, and leaving the
  // previous driver's token in module state meant a later connect() could open a socket
  // authenticated as the account that just logged out.
  authToken = null;
  clearReconnectTimer();
  clearPingTimer();
  if (socket) {
    const old = socket;
    socket = null;
    try {
      old.close();
    } catch {}
  }
  useRealtimeStore.getState().setStatus('closed');
}

/** Read whether the single socket is currently OPEN. */
export function isOpen(): boolean {
  return !!socket && socket.readyState === WebSocket.OPEN;
}

/** Read the current connection status from the store. */
export function getStatus() {
  return useRealtimeStore.getState().status;
}
