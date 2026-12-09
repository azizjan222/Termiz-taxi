"""Anti-fraud cancellation controls, cooldown enforcement, and admin-approved refunds.

Protects platform commission integrity across both mobile apps and the Telegram bot:
1. Driver self-cancel cooldown: 3+ driver-initiated cancels within 24h triggers a
   30-minute pause before accepting new orders.
2. Automatic anti-fraud alerts to ADMIN_ID when:
   - A passenger reports "driver_asked_cancel" (immediate urgent alert), OR
   - A driver accumulates 3+ cancellations on their accepted orders in 24h, OR
   - A driver's cancellation rate over their last 10 assigned orders reaches >= 30%
     (with at least 5 assigned orders).
3. Admin-only 1-tap idempotent commission refund for cancelled orders where commission
   was retained pending review.
"""
from __future__ import annotations

import logging
import math
import time
from datetime import datetime, timedelta
from html import escape

from telegram import Bot

from app import config
from app.bot.state import ADMIN_ID, BOT_TOKEN
from app.database import get_session
from app.models import BalanceTransaction, Driver, Order

logger = logging.getLogger("sarixgo.anti_fraud")

DRIVER_CANCEL_COOLDOWN_LIMIT = 3
DRIVER_CANCEL_COOLDOWN_MINUTES = 30

FRAUD_ALERT_24H_THRESHOLD = 3
FRAUD_ALERT_RECENT_WINDOW = 10
FRAUD_ALERT_RECENT_MIN_ORDERS = 5
FRAUD_ALERT_RECENT_RATE = 0.30
FRAUD_ALERT_THROTTLE_SECONDS = 1800  # 30 minutes per driver for non-urgent alerts

PASSENGER_CANCEL_REASON_CODES = frozenset({
    "driver_asked_cancel",
    "driver_too_far",
    "plans_changed",
    "found_another",
})

_last_alert_by_driver: dict[int, float] = {}


def get_driver_cancel_cooldown_remaining(
    session,
    driver_id: int,
    now: datetime | None = None,
) -> int:
    """Return remaining cooldown minutes (>0) if driver hit 24h self-cancel limit, else 0."""
    now = now or datetime.utcnow()
    window_start = now - timedelta(hours=24)

    recent_self_cancels = (
        session.query(Order.cancelled_at)
        .filter(
            Order.driver_id == driver_id,
            Order.status == "cancelled",
            Order.cancelled_by == "driver",
            Order.cancelled_at != None,  # noqa: E711
            Order.cancelled_at >= window_start,
        )
        .order_by(Order.cancelled_at.desc())
        .limit(DRIVER_CANCEL_COOLDOWN_LIMIT + 1)
        .all()
    )
    if len(recent_self_cancels) < DRIVER_CANCEL_COOLDOWN_LIMIT:
        return 0

    latest_cancel_at = recent_self_cancels[0][0]
    if not latest_cancel_at:
        return 0
    unlock_at = latest_cancel_at + timedelta(minutes=DRIVER_CANCEL_COOLDOWN_MINUTES)
    remaining_sec = (unlock_at - now).total_seconds()
    if remaining_sec <= 0:
        return 0
    return max(1, int(math.ceil(remaining_sec / 60.0)))


def admin_refund_order_commission(order_id: int) -> tuple[bool, str, int, int | None]:
    """Atomically refund a cancelled order's collected commission (admin-approved).

    Returns ``(ok, code, refunded_amount, driver_telegram_id)``.
    Protected against double refunds via both ``order.commission_collected`` and
    the unique ``order:<id>:commission_refund`` ledger idempotency key.
    """
    from app.services.rewards import effective_commission

    session = get_session()
    try:
        order = session.query(Order).filter_by(id=order_id).first()
        if not order:
            return False, "not_found", 0, None
        if order.status != "cancelled":
            return False, "not_cancelled", 0, None
        if not order.driver_id:
            return False, "no_driver", 0, None

        driver = (
            session.query(Driver)
            .filter_by(id=order.driver_id)
            .with_for_update()
            .first()
        )
        if not driver:
            return False, "no_driver", 0, None

        refund_key = f"order:{order.id}:commission_refund"
        existing_refund = (
            session.query(BalanceTransaction)
            .filter_by(idempotency_key=refund_key)
            .first()
        )
        if existing_refund is not None or not order.commission_collected:
            return False, "already_refunded", 0, driver.telegram_id

        charged_row = (
            session.query(BalanceTransaction)
            .filter_by(idempotency_key=f"order:{order.id}:commission")
            .first()
        )
        if charged_row is not None and charged_row.amount:
            refund_amount = abs(int(charged_row.amount))
        else:
            refund_amount = int(effective_commission(order) or order.commission or 0)

        if refund_amount <= 0:
            order.commission_collected = False
            session.commit()
            return False, "zero_amount", 0, driver.telegram_id

        driver.balance = int(driver.balance or 0) + refund_amount
        order.commission_collected = False
        session.add(BalanceTransaction(
            driver_id=driver.id,
            amount=refund_amount,
            balance_after=driver.balance,
            source="commission_refund",
            reference_type="order",
            reference_id=order.id,
            idempotency_key=refund_key,
            note="Admin approved commission refund",
        ))
        session.commit()
        return True, "refunded", refund_amount, driver.telegram_id
    except Exception as e:
        session.rollback()
        logger.error("admin_refund_order_commission failed for order %s: %s", order_id, e)
        return False, "error", 0, None
    finally:
        session.close()


async def evaluate_and_alert_driver_cancellations(
    driver_id: int,
    *,
    trigger_order_id: int,
    cancelled_by: str,
    reason: str = "",
    reason_code: str = "",
    bot=None,
) -> bool:
    """Inspect a driver's recent cancellation pattern and alert ADMIN_ID if suspicious."""
    if not ADMIN_ID or not driver_id:
        return False

    urgent = reason_code == "driver_asked_cancel"
    now = datetime.utcnow()
    window_start = now - timedelta(hours=24)

    session = get_session()
    try:
        driver = session.query(Driver).filter_by(id=driver_id).first()
        if not driver:
            return False

        cancels_24h = (
            session.query(Order.cancelled_by)
            .filter(
                Order.driver_id == driver_id,
                Order.status == "cancelled",
                Order.cancelled_at != None,  # noqa: E711
                Order.cancelled_at >= window_start,
            )
            .all()
        )
        driver_cancels_24h = sum(1 for (cb,) in cancels_24h if cb == "driver")
        passenger_cancels_24h = sum(1 for (cb,) in cancels_24h if cb == "passenger")
        total_cancels_24h = len(cancels_24h)

        recent_assigned = (
            session.query(Order.status)
            .filter(
                Order.driver_id == driver_id,
                Order.status.in_(["completed", "cancelled"]),
            )
            .order_by(Order.created_at.desc(), Order.id.desc())
            .limit(FRAUD_ALERT_RECENT_WINDOW)
            .all()
        )
        recent_total = len(recent_assigned)
        recent_cancelled = sum(1 for (st,) in recent_assigned if st == "cancelled")
        cancel_rate = (recent_cancelled / recent_total) if recent_total else 0.0

        cooldown_min = get_driver_cancel_cooldown_remaining(session, driver_id, now)

        driver_name = " ".join(p for p in [driver.first_name, driver.last_name] if p) or "Haydovchi"
        driver_phone = driver.phone or "—"
        driver_car = " · ".join(p for p in [driver.car_model, driver.car_number] if p) or "—"
    except Exception as e:
        logger.error("Anti-fraud stats lookup failed (driver %s): %s", driver_id, e)
        return False
    finally:
        session.close()

    high_24h = total_cancels_24h >= FRAUD_ALERT_24H_THRESHOLD
    high_rate = (
        recent_total >= FRAUD_ALERT_RECENT_MIN_ORDERS
        and cancel_rate >= FRAUD_ALERT_RECENT_RATE
    )
    if not (urgent or high_24h or high_rate):
        return False

    now_mono = time.monotonic()
    last_sent = _last_alert_by_driver.get(driver_id, 0.0)
    if not urgent and (now_mono - last_sent) < FRAUD_ALERT_THROTTLE_SECONDS:
        return False
    _last_alert_by_driver[driver_id] = now_mono

    rate_pct = int(round(cancel_rate * 100))
    header = (
        "🚨 <b>ANTI-FRAUD: HAYDOVCHI BEKOR QILISHNI SO'RAGAN!</b>"
        if urgent
        else "🚨 <b>ANTI-FRAUD: SHUBHALI BEKOR QILISHLAR</b>"
    )
    lines = [
        header,
        "",
        f"👨‍✈️ Haydovchi: <b>{escape(driver_name)}</b> (<code>{escape(str(driver_phone))}</code>)",
        f"🚗 Mashina: {escape(driver_car)}",
        f"🆔 So'nggi zakas: <b>#{int(trigger_order_id)}</b> ({'Haydovchi' if cancelled_by == 'driver' else 'Yoʻlovchi'} bekor qildi)",
    ]
    if reason:
        lines.append(f"📝 Sabab: <i>{escape(reason[:140])}</i>")
    lines.extend([
        "",
        f"📊 <b>Oxirgi 24 soat:</b> {total_cancels_24h} ta bekor "
        f"(haydovchi: {driver_cancels_24h}, yo'lovchi: {passenger_cancels_24h})",
        f"📉 <b>Oxirgi {recent_total} zakasda:</b> {recent_cancelled} ta bekor ({rate_pct}%)",
    ])
    if cooldown_min > 0:
        lines.append(
            f"⏸ <b>Tanaffus (cooldown):</b> {cooldown_min} daqiqa yangi zakas ololmaydi"
        )

    own_bot = False
    if bot is None:
        if not BOT_TOKEN:
            return False
        bot = Bot(token=BOT_TOKEN)
        own_bot = True
    try:
        if own_bot:
            await bot.initialize()
        await bot.send_message(chat_id=ADMIN_ID, text="\n".join(lines), parse_mode="HTML")
        return True
    except Exception as e:
        logger.error("Failed to send anti-fraud alert for driver %s: %s", driver_id, e)
        return False
    finally:
        if own_bot:
            try:
                await bot.shutdown()
            except Exception:
                pass
