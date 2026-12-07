"""Push notification service via Expo Push API.

All user-facing push text is localized to the recipient's language
(``User.language`` / ``Driver.language``) via :mod:`app.services.notify_i18n`,
with an Uzbek fallback.
"""
import asyncio
import json
import logging
from collections import Counter
from typing import Optional

import aiohttp
from sqlalchemy.orm import Session

from app.database import get_session
from app.models import Driver, NotificationLog, User
from app.services import notify_i18n as nt

logger = logging.getLogger(__name__)

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
# How often the background loop resolves pending receipts. Expo needs a short while to
# produce one, so there is no value in polling faster.
_RECEIPT_POLL_SECONDS = 300
# Delivery outcomes live behind a second call: the send response is only an acceptance
# ticket. See check_push_receipts().
EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts"

# Localized fallback words used when a name/field is missing.
_DRIVER_W = {"uz": "Haydovchi", "uz-cyrl": "Ҳайдовчи", "ru": "Водитель", "en": "Driver"}
_CAR_W = {"uz": "Mashina", "uz-cyrl": "Машина", "ru": "Машина", "en": "Car"}
_NOW_W = {"uz": "Hozir", "uz-cyrl": "Ҳозир", "ru": "Сейчас", "en": "Now"}


def _fmt_amount(value: int) -> str:
    """Format a so'm amount with spaces as thousands separators."""
    return f"{value:,}".replace(",", " ")


def _lang_of(recipient) -> str:
    """Recipient's language (uz fallback)."""
    return nt.norm_lang(getattr(recipient, "language", None))


def _lang(session: Session, recipient_type: str, recipient_id: int) -> str:
    """Look up a recipient's language by type + id."""
    if recipient_type == "driver":
        r = session.query(Driver).filter_by(id=recipient_id).first()
    else:
        r = session.query(User).filter_by(id=recipient_id).first()
    return _lang_of(r) if r else "uz"


async def send_push(
    session: Session,
    *,
    recipient_type: str,  # 'user' or 'driver'
    recipient_id: int,
    title: str,
    body: str,
    data: Optional[dict] = None,
    sound: str = "default",
    priority: str = "high",
    channel_id: Optional[str] = None,
) -> bool:
    """Send a single push notification.

    Returns True if delivered to Expo (not necessarily to device).
    """
    if recipient_type == "user":
        recipient = session.query(User).filter_by(id=recipient_id).first()
    elif recipient_type == "driver":
        recipient = session.query(Driver).filter_by(id=recipient_id).first()
    else:
        return False

    if not recipient or not recipient.push_token:
        return False

    token = recipient.push_token

    # Refuse a token Expo cannot parse instead of spending a request to be told so. The
    # stored value is cleared, otherwise every future send repeats the same failure and
    # counts against the project's rate limit.
    if not looks_like_expo_token(token):
        logger.warning(
            "Malformed push token on %s %s — clearing it", recipient_type, recipient_id
        )
        recipient.push_token = None
        session.commit()
        return False

    # Expo Push API's `sound` field only officially accepts "default" or null; on Android 8+
    # the custom sound (e.g. new_order.wav) is defined on the NotificationChannel referenced
    # by `channelId` ("orders_v2", "alerts_v2", "balance"). Passing "default" ensures Expo
    # triggers the channel's sound reliably when the app is completely closed.
    expo_sound = "default" if sound else None
    payload = {
        "to": token,
        "title": title,
        "body": body,
        "sound": expo_sound,
        "priority": priority,
        "ttl": 300,
        "data": data or {},
    }
    # Always pin a HIGH/MAX-importance Android channel. Without a channelId (or with one
    # the app never registered) Android demotes the push to a low-importance fallback,
    # which Doze then delays on a closed app -> the notification arrives late. Defaulting
    # to the registered "orders_v2" (MAX) channel keeps closed-app delivery real-time.
    payload["channelId"] = channel_id or "orders_v2"

    log_entry = NotificationLog(
        recipient_type=recipient_type,
        recipient_id=recipient_id,
        title=title,
        body=body,
        data=json.dumps(data or {}),
    )

    try:
        async with aiohttp.ClientSession() as http:
            async with http.post(
                EXPO_PUSH_URL,
                json=payload,
                headers={
                    "Accept": "application/json",
                    "Accept-Encoding": "gzip, deflate",
                    "Content-Type": "application/json",
                },
                timeout=aiohttp.ClientTimeout(total=10),
            ) as resp:
                result = await resp.json()
                receipts = result.get("data", {})

                # A wholesale rejection puts the reason in a top-level `errors` array and
                # leaves `data` absent. That case used to fall straight through to
                # status="sent": rejected pushes were counted as successful, so the
                # dashboard showed healthy numbers for notifications nobody received.
                if result.get("errors") or not isinstance(receipts, dict) or not receipts:
                    reason = (
                        _describe_expo_errors(result["errors"])
                        if result.get("errors")
                        else "Expo javobida ticket yo'q"
                    )
                    logger.error("Expo rejected push to %s %s: %s",
                                 recipient_type, recipient_id, reason)
                    log_entry.status = "failed"
                    log_entry.error = reason
                    session.add(log_entry)
                    session.commit()
                    return False

                if receipts.get("status") == "error":
                    log_entry.status = "failed"
                    log_entry.error = receipts.get("message", "Unknown")
                    # Stale/uninstalled device -> drop the dead token so we stop wasting
                    # sends on it (repeated invalid tokens also get the app throttled by Expo).
                    if (receipts.get("details") or {}).get("error") == "DeviceNotRegistered":
                        recipient.push_token = None
                    session.add(log_entry)
                    session.commit()
                    return False

                log_entry.status = "sent"
                # Keep the receipt id: "sent" only means Expo accepted the message, and
                # FCM can still reject it later. check_push_receipts() resolves these.
                if isinstance(receipts, dict) and receipts.get("id"):
                    log_entry.ticket_id = str(receipts["id"])
                session.add(log_entry)
                session.commit()
                return True
    except Exception as e:
        logger.error(f"Push send error: {e}")
        log_entry.status = "failed"
        log_entry.error = str(e)
        try:
            session.add(log_entry)
            session.commit()
        except Exception:
            session.rollback()
        return False


def looks_like_expo_token(token) -> bool:
    """Whether a stored value can plausibly be sent to Expo.

    Worth checking before sending because Expo validates every token in a batch and
    rejects the WHOLE request if one of them is malformed. A single junk value — a test
    row, a hand-edited record — therefore used to silence every real driver in the same
    batch, and each of them was logged with the opaque error "No ticket".
    """
    if not isinstance(token, str):
        return False
    t = token.strip()
    return t.startswith("ExponentPushToken[") or t.startswith("ExpoPushToken[")


def _describe_expo_errors(errors) -> str:
    """Flatten Expo's top-level `errors` array into one readable line."""
    if not isinstance(errors, list):
        return str(errors)
    parts = []
    for err in errors:
        if isinstance(err, dict):
            code = err.get("code") or ""
            msg = err.get("message") or ""
            parts.append(f"{code}: {msg}".strip(": ").strip())
        else:
            parts.append(str(err))
    return " | ".join(p for p in parts if p) or "Expo rejected the request"


async def _expo_send_batch(messages: list) -> tuple:
    """POST a batch of Expo push messages in ONE request.

    Returns ``(tickets, error)``. ``tickets`` is aligned to `messages`; ``error`` is a
    readable reason when Expo rejected the request as a whole.

    The error used to be thrown away: the response's top-level `errors` array was never
    read, so a wholesale rejection surfaced only as an empty ticket list and every
    recipient was logged as "No ticket" with no way to find out why.
    """
    if not messages:
        return [], None
    try:
        async with aiohttp.ClientSession() as http:
            async with http.post(
                EXPO_PUSH_URL,
                json=messages,
                headers={
                    "Accept": "application/json",
                    "Accept-Encoding": "gzip, deflate",
                    "Content-Type": "application/json",
                },
                timeout=aiohttp.ClientTimeout(total=15),
            ) as resp:
                result = await resp.json()
                if result.get("errors"):
                    reason = _describe_expo_errors(result["errors"])
                    logger.error(
                        "Expo rejected a batch of %d message(s): %s", len(messages), reason
                    )
                    return [], reason
                data = result.get("data", [])
                if isinstance(data, dict):  # single-message response shape
                    data = [data]
                if not isinstance(data, list):
                    return [], f"Unexpected Expo response shape: {type(data).__name__}"
                return data, None
    except Exception as e:
        logger.error(f"Expo batch send error: {e}")
        return [], str(e)


async def send_push_bulk_stats(
    session: Session,
    items: list,
    *,
    sound: str = "default",
    channel_id: str = "orders_v2",
) -> dict:
    """Same as :func:`send_push_bulk` but reports WHY sends failed.

    Returns ``{"total", "sent", "failed", "errors": {reason: count},
    "failed_recipients": [(recipient_type, id), ...]}``.

    The plain count alone is not actionable: an admin broadcast that reaches nobody
    reports "0" whether the recipients had no token, the tokens were malformed, or Expo
    refused the whole request because the FCM credential is missing. The caller needs the
    reasons to tell the operator what to actually fix.
    """
    def _clear_token(item):
        model = Driver if item["recipient_type"] == "driver" else User
        dead = session.query(model).filter_by(id=item["recipient_id"]).first()
        if dead:
            dead.push_token = None

    failures = Counter()

    def _log(item, *, status, error=None, ticket_id=None):
        entry = NotificationLog(
            recipient_type=item["recipient_type"],
            recipient_id=item["recipient_id"],
            title=item["title"],
            body=item["body"],
            data=json.dumps(item.get("data") or {}),
        )
        entry.status = status
        entry.error = error
        entry.ticket_id = ticket_id
        session.add(entry)
        if status == "failed":
            failures[error or "Unknown"] += 1

    expo_sound = "default" if sound else None

    def _message(item):
        return {
            "to": item["token"],
            "title": item["title"],
            "body": item["body"],
            "sound": expo_sound,
            "priority": "high",
            "ttl": 300,
            "channelId": item.get("channel_id", channel_id),
            "data": item.get("data") or {},
        }

    # Who Expo would not take, so the caller can reach them another way (the admin
    # broadcast falls back to Telegram) instead of leaving them silently uninformed.
    failed_recipients = []

    def _record(item, ticket, fallback_error):
        """Log one recipient's outcome. Returns True when Expo accepted the message."""
        if isinstance(ticket, dict) and ticket.get("status") == "ok":
            # See check_push_receipts(): acceptance is not delivery.
            _log(item, status="sent", ticket_id=str(ticket["id"]) if ticket.get("id") else None)
            return True
        failed_recipients.append((item["recipient_type"], item["recipient_id"]))
        if isinstance(ticket, dict):
            detail = (ticket.get("details") or {}).get("error")
            _log(item, status="failed", error=ticket.get("message") or detail or "Unknown")
            if detail == "DeviceNotRegistered":
                _clear_token(item)
        else:
            _log(item, status="failed", error=fallback_error or "No ticket")
        return False

    sent = 0

    # Drop unusable tokens BEFORE sending: one malformed value makes Expo reject the whole
    # batch, which is how a handful of junk rows silenced every real driver alongside them.
    usable = []
    for it in items:
        if looks_like_expo_token(it.get("token")):
            usable.append(it)
        else:
            _log(it, status="failed", error="Token Expo push token formatida emas")
            _clear_token(it)
            failed_recipients.append((it["recipient_type"], it["recipient_id"]))
    if len(usable) != len(items):
        logger.warning(
            "Dropped %d push recipient(s) with a malformed token", len(items) - len(usable)
        )
        session.commit()

    for start in range(0, len(usable), 100):
        chunk = usable[start:start + 100]
        tickets, batch_error = await _expo_send_batch([_message(it) for it in chunk])

        # Expo refused the request as a whole. Retry each message on its own so one bad
        # recipient cannot keep the rest of the batch from being delivered, and so the
        # per-recipient reason is recorded instead of a blanket failure.
        if not tickets and batch_error and len(chunk) > 1:
            logger.warning("Batch rejected (%s); retrying %d individually", batch_error, len(chunk))
            for it in chunk:
                one, one_error = await _expo_send_batch([_message(it)])
                if _record(it, one[0] if one else None, one_error or batch_error):
                    sent += 1
            session.commit()
            continue

        for i, it in enumerate(chunk):
            if _record(it, tickets[i] if i < len(tickets) else None, batch_error):
                sent += 1
        session.commit()

    return {
        "total": len(items),
        "sent": sent,
        "failed": len(items) - sent,
        "errors": dict(failures),
        "failed_recipients": failed_recipients,
    }


async def send_push_bulk(
    session: Session,
    items: list,
    *,
    sound: str = "default",
    channel_id: str = "orders_v2",
) -> int:
    """Send many (possibly DIFFERENT) messages in batched Expo requests.

    `items` is a list of dicts: {recipient_type, recipient_id, token, title, body, data}.
    Each item may carry its own already-localized title/body. Logs every send and clears
    DeviceNotRegistered tokens. Returns how many Expo accepted. Used for the admin
    broadcast and the new-order fan-out so the last recipient isn't alerted late.
    """
    stats = await send_push_bulk_stats(
        session, items, sound=sound, channel_id=channel_id
    )
    return stats["sent"]


async def check_push_receipts(session: Session, limit: int = 300) -> dict:
    """Resolve whether pushes marked "sent" were actually DELIVERED.

    Expo's send call returns a ticket, which only confirms Expo accepted the message. The
    real outcome lives in a receipt fetched separately by ticket id, and that is where the
    failures that matter show up:

      * MismatchSenderId   - the app's google-services.json belongs to a different Firebase
                             project than the FCM key uploaded to Expo. Sends look perfect
                             and nothing is ever delivered.
      * DeviceNotRegistered- the token is stale (app uninstalled/reinstalled).

    Nothing read receipts before, so every one of those failures was invisible: the log
    said "sent", the operator saw a healthy zero-error dashboard, and the notification
    still never arrived. Rows are updated in place to `delivered` or `failed`.
    """
    pending = (
        session.query(NotificationLog)
        .filter(NotificationLog.status == "sent")
        .filter(NotificationLog.ticket_id.isnot(None))
        .order_by(NotificationLog.id.desc())
        .limit(limit)
        .all()
    )
    if not pending:
        return {"checked": 0, "delivered": 0, "failed": 0, "pending": 0}

    by_ticket = {log.ticket_id: log for log in pending}
    delivered = failed = still_pending = 0

    ids = list(by_ticket.keys())
    for start in range(0, len(ids), 300):  # Expo accepts up to 300 ids per call
        chunk = ids[start:start + 300]
        try:
            async with aiohttp.ClientSession() as http:
                async with http.post(
                    EXPO_RECEIPTS_URL,
                    json={"ids": chunk},
                    headers={"Accept": "application/json", "Content-Type": "application/json"},
                    timeout=aiohttp.ClientTimeout(total=15),
                ) as resp:
                    result = await resp.json()
        except Exception as e:
            logger.error(f"Expo receipt fetch error: {e}")
            continue

        receipts = result.get("data") or {}
        if not isinstance(receipts, dict):
            continue

        for ticket_id, receipt in receipts.items():
            log = by_ticket.get(ticket_id)
            if not log or not isinstance(receipt, dict):
                continue
            status = receipt.get("status")
            if status == "ok":
                log.status = "delivered"
                delivered += 1
            elif status == "error":
                log.status = "failed"
                detail = (receipt.get("details") or {}).get("error")
                log.error = detail or receipt.get("message") or "Unknown receipt error"
                failed += 1
                # A stale token wastes every future send and gets the project throttled.
                if detail == "DeviceNotRegistered":
                    model = Driver if log.recipient_type == "driver" else User
                    dead = session.query(model).filter_by(id=log.recipient_id).first()
                    if dead:
                        dead.push_token = None
            else:
                still_pending += 1

    session.commit()
    return {
        "checked": len(ids),
        "delivered": delivered,
        "failed": failed,
        "pending": still_pending,
    }


async def _receipt_loop():
    """Periodically resolve pending push receipts.

    Receipt checking started as a button in the admin panel, which meant the truth about
    delivery was only known when somebody remembered to look. Since this is the only place
    a silent delivery failure is visible at all, it runs on its own now: statuses settle to
    `delivered`/`failed` by themselves and dead tokens are cleared without intervention.

    Expo needs a moment to resolve a receipt, hence the first wait before the first pass.
    """
    while True:
        try:
            await asyncio.sleep(_RECEIPT_POLL_SECONDS)
            session = get_session()
            try:
                result = await check_push_receipts(session)
                if result["delivered"] or result["failed"]:
                    logger.info(
                        "Push receipts: %d delivered, %d failed, %d still pending",
                        result["delivered"], result["failed"], result["pending"],
                    )
            finally:
                session.close()
        except asyncio.CancelledError:
            raise
        except Exception as e:
            # Never let one bad pass kill the loop: the next tick should still run.
            logger.error("Receipt loop error: %s", e)


def start_receipt_scheduler() -> asyncio.Task:
    """Create and return the background task (call from the running event loop)."""
    return asyncio.create_task(_receipt_loop())


async def notify_driver_new_order(session: Session, order, drivers: list):
    """Notify all online drivers about a new order — localized per driver and sent as ONE
    batched Expo request (instead of N sequential HTTP calls), so every driver is alerted
    at the same instant. Dead tokens are cleared as a side effect.
    """
    targets = [d for d in drivers if d.push_token and d.is_online]
    if not targets:
        return

    data = {"type": "new_order", "order_id": order.id}
    items = []
    for d in targets:
        lang = _lang_of(d)
        title, body = nt.new_order(
            lang,
            service_type=order.service_type,
            from_city=order.from_city,
            to_city=order.to_city,
            subject_str=nt.subject(lang, order.service_type, order.person_count),
            # Raw amount, not a pre-formatted string: nt.price_text() owns the
            # "0 means to be agreed" rule so no caller can drop it.
            price=order.price,
        )
        items.append({
            "recipient_type": "driver",
            "recipient_id": d.id,
            "token": d.push_token,
            "title": title,
            "body": body,
            "data": data,
        })
    await send_push_bulk(session, items, sound="new_order.wav", channel_id="orders_v2")


async def notify_passenger_order_accepted(session: Session, order, driver):
    """Notify passenger that driver was found (localized)."""
    if not order.passenger_id:
        return
    lang = _lang(session, "user", order.passenger_id)
    title, body = nt.order_accepted(
        lang,
        driver_name=driver.first_name or _DRIVER_W[lang],
        car=driver.car_model or _CAR_W[lang],
    )
    await send_push(
        session,
        recipient_type="user",
        recipient_id=order.passenger_id,
        title=title,
        body=body,
        data={"type": "order_accepted", "order_id": order.id},
        sound="order_accepted.wav",
        channel_id="orders_v2",
    )


async def notify_passenger_driver_arrived(session: Session, order, driver):
    """Notify passenger that the driver has arrived at pickup (localized)."""
    if not order.passenger_id:
        return
    lang = _lang(session, "user", order.passenger_id)
    title, body = nt.driver_arrived(
        lang,
        driver_name=driver.first_name or _DRIVER_W[lang],
        car=driver.car_model or _CAR_W[lang],
        car_number=(driver.car_number or "").strip(),
    )
    await send_push(
        session,
        recipient_type="user",
        recipient_id=order.passenger_id,
        title=title,
        body=body,
        data={"type": "driver_arrived", "order_id": order.id},
        sound="driver_arrived.wav",
        channel_id="driver_arrived_v1",
    )


async def notify_driver_recommended_order(session: Session, order, driver):
    """Direct notification to a driver the passenger picked from recommendations (localized)."""
    if not driver or not driver.push_token:
        return
    lang = _lang_of(driver)
    title, body = nt.recommended_order(
        lang,
        from_city=order.from_city,
        to_city=order.to_city,
        subject_str=nt.subject(lang, order.service_type, order.person_count),
        time_str=order.departure_time or _NOW_W[lang],
    )
    await send_push(
        session,
        recipient_type="driver",
        recipient_id=driver.id,
        title=title,
        body=body,
        data={"type": "new_order", "order_id": order.id, "direct": True},
        sound="new_order.wav",
        channel_id="orders_v2",
    )


async def notify_order_cancelled(
    session: Session, order, by: str, recipient_type: str, recipient_id: int
):
    """Notify when order is cancelled (localized to the recipient)."""
    lang = _lang(session, recipient_type, recipient_id)
    title, body = nt.order_cancelled(
        lang, by=by, from_city=order.from_city, to_city=order.to_city
    )
    await send_push(
        session,
        recipient_type=recipient_type,
        recipient_id=recipient_id,
        title=title,
        body=body,
        data={"type": "order_cancelled", "order_id": order.id, "by": by},
        # NOT "orders_v2": on Android the sound is a per-CHANNEL setting, and the
        # orders_v2 channel is pinned to the loud new_order.wav. Sending the cancel
        # there made a cancellation sound identical to a new order. Route it to a
        # dedicated HIGH-importance channel that plays its own distinct sound
        # (order_cancelled.wav) so the two events are clearly distinguishable.
        #
        # "alerts_v2", not "alerts_v1": the v1 channel was created on devices before
        # order_cancelled.wav was attached to it, and Android refuses to change a
        # channel's sound after creation, so v1 is stuck on the default tone. Both
        # clients now create v2 (sarix-go-driver and sarix-go-app,
        # src/services/notifications.ts -> ALERTS_CHANNEL) — keep all three in sync,
        # a channel id present here but absent on the device gets demoted to a
        # low-importance fallback.
        sound="order_cancelled.wav",
        channel_id="alerts_v2",
    )


async def notify_order_completed(session: Session, order):
    """Notify passenger that ride is complete (localized)."""
    if not order.passenger_id:
        return
    lang = _lang(session, "user", order.passenger_id)
    title, body = nt.order_completed(lang)
    await send_push(
        session,
        recipient_type="user",
        recipient_id=order.passenger_id,
        title=title,
        body=body,
        data={"type": "order_completed", "order_id": order.id},
        sound="order_completed.wav",
        channel_id="orders_v2",
    )


async def notify_passenger_no_driver(session: Session, order):
    """Notify passenger that no driver accepted in time (localized)."""
    if not order.passenger_id:
        return
    lang = _lang(session, "user", order.passenger_id)
    title, body = nt.no_driver(lang, from_city=order.from_city, to_city=order.to_city)
    await send_push(
        session,
        recipient_type="user",
        recipient_id=order.passenger_id,
        title=title,
        body=body,
        data={"type": "order_expired", "order_id": order.id},
        sound="order_cancelled.wav",
        channel_id="alerts_v2",
    )


async def notify_bonus_earned(session: Session, user_id: int, amount: int, balance: int):
    """Tell a passenger their wallet grew (loyalty + invited-passenger referral bonus).

    Called after a ride completes. ``amount`` is the total credited by that ride, so a ride
    that triggers both programmes produces ONE push rather than two competing ones.
    """
    if not user_id or amount <= 0:
        return
    lang = _lang(session, "user", user_id)
    title, body = nt.bonus_earned(
        lang, amount_str=_fmt_amount(amount), balance_str=_fmt_amount(balance),
    )
    await send_push(
        session,
        recipient_type="user",
        recipient_id=user_id,
        title=title,
        body=body,
        data={"type": "bonus_earned", "amount": amount, "balance": balance},
        sound="balance_bonus.wav",
        channel_id="balance",
    )


async def notify_referral_reward(session: Session, user_id: int, amount: int, balance: int):
    """Tell a REFERRER that an invited friend's first ride just paid out.

    Deliberately a separate helper from :func:`notify_bonus_earned`: the recipient did not
    take the ride, so "your friend completed a ride" is the only wording that explains
    where the money came from.
    """
    if not user_id or amount <= 0:
        return
    lang = _lang(session, "user", user_id)
    title, body = nt.referral_reward(
        lang, amount_str=_fmt_amount(amount), balance_str=_fmt_amount(balance),
    )
    await send_push(
        session,
        recipient_type="user",
        recipient_id=user_id,
        title=title,
        body=body,
        data={"type": "referral_reward", "amount": amount, "balance": balance},
        sound="balance_bonus.wav",
        channel_id="balance",
    )


async def notify_driver_discount_reimbursed(
    session: Session, driver_id: int, amount: int, order_id: int
):
    """Tell a free-trial driver why their balance just went UP.

    They collected less cash because the passenger spent bonus, and no commission was
    charged to compensate, so the platform credited the difference. An unexplained balance
    change on a money-carrying account is exactly the kind of thing drivers call support
    about.
    """
    if not driver_id or amount <= 0:
        return
    lang = _lang(session, "driver", driver_id)
    title, body = nt.discount_reimbursed(
        lang, amount_str=_fmt_amount(amount), order_id=order_id,
    )
    await send_push(
        session,
        recipient_type="driver",
        recipient_id=driver_id,
        title=title,
        body=body,
        data={"type": "discount_reimbursed", "order_id": order_id, "amount": amount},
        sound="balance_bonus.wav",
        channel_id="balance",
    )


async def notify_driver_reimbursement_reversed(
    session: Session, driver_id: int, amount: int, order_id: int
):
    """Explain the debit when a cancelled ride's discount reimbursement is taken back."""
    if not driver_id or amount <= 0:
        return
    lang = _lang(session, "driver", driver_id)
    title, body = nt.reimbursement_reversed(
        lang, amount_str=_fmt_amount(amount), order_id=order_id,
    )
    await send_push(
        session,
        recipient_type="driver",
        recipient_id=driver_id,
        title=title,
        body=body,
        data={"type": "reimbursement_reversed", "order_id": order_id, "amount": amount},
        sound="balance_bonus.wav",
        channel_id="balance",
    )


async def notify_driver_commission_soon(session: Session, order, minutes_left: int):
    """Heads-up to the driver that the deferred commission is about to be charged.

    Sent ~COMMISSION_WARN_MINUTES before the deduction so the driver can complete or
    cancel the order knowingly, instead of being surprised by the balance change.
    """
    if not getattr(order, "driver_id", None):
        return
    lang = _lang(session, "driver", order.driver_id)
    # Quote the NET amount that will actually be deducted. Using gross `order.commission`
    # here promised a bigger deduction than the scheduler makes whenever the passenger
    # spent bonus or a promo code on the ride.
    from app.services.rewards import effective_commission
    title, body = nt.commission_soon(
        lang,
        from_city=order.from_city,
        to_city=order.to_city,
        minutes=minutes_left,
        amount_str=_fmt_amount(effective_commission(order)),
    )
    await send_push(
        session,
        recipient_type="driver",
        recipient_id=order.driver_id,
        title=title,
        body=body,
        data={
            "type": "commission_warning",
            "order_id": order.id,
            "minutes_left": minutes_left,
        },
        sound="balance_bonus.wav",
        channel_id="balance",
    )


async def notify_balance_topup(session: Session, driver_id: int, amount: int, bonus: int = 0):
    """Notify driver about balance top-up (localized)."""
    lang = _lang(session, "driver", driver_id)
    title, body = nt.balance_topup(
        lang,
        amount_str=_fmt_amount(amount),
        bonus_str=_fmt_amount(bonus) if bonus > 0 else None,
    )
    await send_push(
        session,
        recipient_type="driver",
        recipient_id=driver_id,
        title=title,
        body=body,
        data={"type": "balance_topup", "amount": amount, "bonus": bonus},
        sound="balance_bonus.wav",
        channel_id="balance",
    )


ORDERS_CHANNEL = "orders_v2"


async def notify_order_message(
    session: Session,
    order,
    *,
    recipient_type: str,  # 'user' or 'driver'
    recipient_id: int,
    sender_name: str,
    text: str,
    message_id: int = 0,
):
    """Send push notification when a chat message is sent between driver and passenger."""
    if not recipient_id:
        return
    await send_push(
        session,
        recipient_type=recipient_type,
        recipient_id=recipient_id,
        title=f"💬 {sender_name} (#{order.id})",
        body=text,
        data={
            "type": "order_message",
            "order_id": order.id,
            "message_id": message_id,
            "sender_name": sender_name,
        },
        sound="order_accepted.wav",
        channel_id=ORDERS_CHANNEL,
    )

