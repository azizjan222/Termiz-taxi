"""Admin Telegram commands for managing apps via bot."""
import logging
import math
from datetime import datetime, timedelta
from html import escape

from sqlalchemy import func
from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.error import BadRequest
from telegram.ext import ContextTypes

from app import config
from app.admin.audit import add_actor_audit
from app.database import DbContext
from app.models import (
    BalanceTransaction,
    Driver,
    Order,
    OrderHistory,
    Payment,
    Route,
    Setting,
    User,
)
from app.services import notify_i18n as nt
from app.services import rewards
from app.services.driver_presence import (
    get_driver_online_snapshot,
    get_live_ws_driver_telegram_ids,
)
from app.services.push import send_push, send_push_bulk
from app.utils.timefmt import (
    UZ_TZ_OFFSET,
    local_day_start_utc,
    local_month_start_utc,
)

logger = logging.getLogger("sarixgo.admin_commands")


def is_admin(uid: int) -> bool:
    return uid == config.ADMIN_ID


def fmt(n: int) -> str:
    return f"{int(n or 0):,}".replace(",", " ")


def _fmt_uz_dt(dt: datetime | None) -> str:
    if not dt:
        return "—"
    return (dt + UZ_TZ_OFFSET).strftime("%d.%m.%Y %H:%M")


def _fmt_uz_short(dt: datetime | None) -> str:
    if not dt:
        return "—"
    return (dt + UZ_TZ_OFFSET).strftime("%d.%m %H:%M")



def _audit_telegram_admin(session, update: Update, action: str, **kwargs):
    details = dict(kwargs.pop("details", {}) or {})
    details["telegram_update_id"] = update.update_id
    return add_actor_audit(
        session,
        actor=f"telegram:{update.effective_user.id}",
        action=action,
        details=details,
        **kwargs,
    )


# ============ /stats - Umumiy statistika ============
async def cmd_stats(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_admin(update.effective_user.id):
        return

    now = datetime.utcnow()
    week_start = now - timedelta(days=7)
    month_start = now - timedelta(days=30)

    with DbContext() as session:
        presence = get_driver_online_snapshot(session)
        drivers_count = presence["total_drivers"]
        users_count = session.query(User).count()
        total_orders = session.query(Order).count()
        completed = session.query(Order).filter_by(status="completed").count()
        cancelled = session.query(Order).filter(
            Order.status.in_(["cancelled", "expired"])
        ).count()
        active_orders = session.query(Order).filter(
            Order.status.in_(["new", "accepted", "in_progress"])
        ).count()

        # Today, on the LOCAL calendar (UTC midnight is 05:00 Tashkent).
        today_start = local_day_start_utc()
        today_orders = session.query(Order).filter(Order.created_at >= today_start).count()
        today_completed = session.query(Order).filter(
            Order.status == "completed",
            Order.completed_at >= today_start
        ).count()
        today_cancelled = session.query(Order).filter(
            Order.status.in_(["cancelled", "expired"]),
            Order.created_at >= today_start,
        ).count()

        # Last 7 days (1 week)
        week_orders = session.query(Order).filter(Order.created_at >= week_start).count()
        week_completed = session.query(Order).filter(
            Order.status == "completed",
            Order.created_at >= week_start,
        ).count()
        week_cancelled = session.query(Order).filter(
            Order.status.in_(["cancelled", "expired"]),
            Order.created_at >= week_start,
        ).count()

        # Last 30 days (1 month)
        month_orders = session.query(Order).filter(Order.created_at >= month_start).count()
        month_completed = session.query(Order).filter(
            Order.status == "completed",
            Order.created_at >= month_start,
        ).count()
        month_cancelled = session.query(Order).filter(
            Order.status.in_(["cancelled", "expired"]),
            Order.created_at >= month_start,
        ).count()

        balance_sum = int(
            session.query(func.coalesce(func.sum(Driver.balance), 0)).scalar() or 0
        )

    text = (
        f"📊 <b>UMUMIY STATISTIKA</b>\n\n"
        f"👨‍✈️ Haydovchilar: <b>{drivers_count}</b> ta (✅ {presence['verified_active_total']} tasdiqlangan)\n"
        f"   🟢 Onlayn yoqilgan: <b>{presence['verified_online']}</b> ta "
        f"(⚡ Ilova ochiq: <b>{presence['live_ws_online']}</b> · 🔔 Push: <b>{presence['online_push_ready']}</b>)\n"
        f"   ⚪ Onlayn yoqilmagan: <b>{presence['verified_offline']}</b> ta "
        f"(barchasi oflayn: {presence['all_offline']} ta)\n"
        f"👤 Yo'lovchilar (ilova): <b>{users_count}</b> ta\n\n"
        f"📅 <b>BUGUN</b>\n"
        f"   🚕 Jami zakas: <b>{today_orders}</b> ta\n"
        f"   ✅ Yakunlandi: <b>{today_completed}</b> ta | ❌ Otkaz: <b>{today_cancelled}</b> ta\n\n"
        f"📆 <b>OXIRGI 1 HAFTA (7 kun)</b>\n"
        f"   🚕 Jami zakas: <b>{week_orders}</b> ta\n"
        f"   ✅ Yakunlandi: <b>{week_completed}</b> ta | ❌ Otkaz: <b>{week_cancelled}</b> ta\n\n"
        f"🗓 <b>OXIRGI 1 OY (30 kun)</b>\n"
        f"   🚕 Jami zakas: <b>{month_orders}</b> ta\n"
        f"   ✅ Yakunlandi: <b>{month_completed}</b> ta | ❌ Otkaz: <b>{month_cancelled}</b> ta\n\n"
        f"📊 <b>UMUMIY (Barcha vaqt)</b>\n"
        f"   🚕 Jami: <b>{total_orders}</b> | ✅ Yakunlangan: <b>{completed}</b>\n"
        f"   ❌ Otkaz (bekor): <b>{cancelled}</b> | 🟡 Faol: <b>{active_orders}</b>\n\n"
        f"💰 <b>Umumiy balans:</b> {fmt(balance_sum)} so'm\n"
        f"🕒 <i>Jonli holat: {presence['as_of_local']}</i>"
    )

    keyboard = InlineKeyboardMarkup([
        [
            InlineKeyboardButton("🟢 Onlayn / Oflayn", callback_data="adm_onl:online:1"),
            InlineKeyboardButton("💳 To'lovlar arxivi", callback_data="adm_pay:all:1"),
        ],
        [
            InlineKeyboardButton("👨‍✈️ Haydovchilar", callback_data="adm_drivers"),
            InlineKeyboardButton("👤 Yo'lovchilar", callback_data="adm_users"),
        ],
        [
            InlineKeyboardButton("🚕 Faol zakaslar", callback_data="adm_active"),
            InlineKeyboardButton("📦 Tarix", callback_data="adm_history"),
        ],
        [InlineKeyboardButton("🔄 Yangilash", callback_data="adm_stats")],
    ])
    await update.effective_message.reply_text(text, parse_mode="HTML", reply_markup=keyboard)


# ============ /drivers - Haydovchilar ro'yxati ============
async def cmd_drivers(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_admin(update.effective_user.id):
        return

    with DbContext() as session:
        drivers = session.query(Driver).order_by(Driver.balance.desc()).limit(20).all()

    if not drivers:
        await update.effective_message.reply_text("Hech qanday haydovchi yo'q")
        return

    text = "👨‍✈️ <b>HAYDOVCHILAR (TOP 20)</b>\n\n"
    for d in drivers:
        status = "🟢" if d.is_online else "⚪"
        block = " 🚫" if d.is_blocked else ""
        # Names/phones are free text the driver typed at registration. Unescaped, a
        # single driver named "<b" makes Telegram reject the WHOLE message, so this
        # command (and every other admin listing) silently died for the admin.
        text += (
            f"{status} <b>{escape(d.first_name or 'Nomalum')}</b>{block}\n"
            f"   📞 {escape(str(d.phone or '-'))}\n"
            f"   💰 {fmt(d.balance or 0)} so'm\n"
            f"   🚕 {d.total_orders or 0} zakas | ⭐ {d.rating or 5.0:.1f}\n"
            f"   ID: <code>{d.telegram_id}</code>\n\n"
        )

    text += "\n💡 Balans qo'shish: <code>/pul ID summa</code>"
    await update.effective_message.reply_text(text, parse_mode="HTML")


# ============ /users - Yo'lovchilar ro'yxati ============
async def cmd_users(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_admin(update.effective_user.id):
        return

    with DbContext() as session:
        users = session.query(User).order_by(User.created_at.desc()).limit(20).all()
        total = session.query(User).count()

    if not users:
        await update.effective_message.reply_text("Yo'lovchilar yo'q")
        return

    text = f"👤 <b>YO'LOVCHILAR (oxirgi 20 / {total} ta)</b>\n\n"
    for u in users:
        block = " 🚫" if u.is_blocked else ""
        text += (
            f"<b>{escape(u.first_name or 'Nomalum')}</b>{block}\n"
            f"   📞 {escape(str(u.phone or '-'))}\n"
            f"   🌐 {escape(str(u.language or '-'))}\n"
            f"   📅 {u.created_at.strftime('%Y-%m-%d') if u.created_at else '?'}\n\n"
        )

    await update.effective_message.reply_text(text, parse_mode="HTML")


# ============ /orders - Faol buyurtmalar ============
async def cmd_orders(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_admin(update.effective_user.id):
        return

    with DbContext() as session:
        orders = session.query(Order).filter(
            Order.status.in_(["new", "accepted", "in_progress"])
        ).order_by(Order.created_at.desc()).limit(15).all()

    if not orders:
        await update.effective_message.reply_text("✅ Faol zakaslar yo'q")
        return

    text = "🚕 <b>FAOL ZAKASLAR</b>\n\n"
    for o in orders:
        status_emoji = {"new": "🆕", "accepted": "✅", "in_progress": "🚕"}.get(o.status, "🟡")
        service = {"taxi": "🚕", "parcel": "📦", "full_car": "🚗"}.get(o.service_type, "🚕")

        text += (
            f"{status_emoji}{service} <b>#{o.id}</b>\n"
            f"   📍 {escape(str(o.from_city or '-'))} → {escape(str(o.to_city or '-'))}\n"
            f"   👥 {o.person_count} kishi · {nt.price_text('uz', o.price)}\n"
            f"   📞 {escape(str(o.passenger_phone or '-'))}\n"
        )
        if o.driver_id:
            text += f"   👨‍✈️ Haydovchi: {o.driver_telegram_id}\n"
        text += f"   📅 {o.created_at.strftime('%H:%M %d.%m') if o.created_at else '?'}\n\n"

    await update.effective_message.reply_text(text, parse_mode="HTML")


# ============ /find <phone> - Foydalanuvchi qidirish ============
async def cmd_find(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_admin(update.effective_user.id):
        return

    args = context.args
    if not args:
        await update.effective_message.reply_text(
            "📋 Foydalanish: <code>/find +998901234567</code> yoki <code>/find 901234567</code>",
            parse_mode="HTML",
        )
        return

    query = args[0].strip().replace("+", "").replace(" ", "")
    text = "🔍 <b>QIDIRUV NATIJALARI</b>\n\n"
    found = False

    with DbContext() as session:
        # Search drivers
        drivers = session.query(Driver).all()
        for d in drivers:
            phone_clean = (d.phone or "").replace("+", "").replace(" ", "")
            if query in phone_clean or phone_clean.endswith(query):
                found = True
                status = "🟢" if d.is_online else "⚪"
                block = " 🚫" if d.is_blocked else ""
                text += (
                    f"👨‍✈️ <b>HAYDOVCHI</b>{block}\n"
                    f"   {status} {d.first_name or 'Nomalum'}\n"
                    f"   📞 {d.phone}\n"
                    f"   💰 {fmt(d.balance or 0)} so'm\n"
                    f"   🚕 {d.total_orders or 0} zakas\n"
                    f"   ID: <code>{d.telegram_id}</code>\n\n"
                )

        # Search passengers
        users = session.query(User).all()
        for u in users:
            phone_clean = (u.phone or "").replace("+", "").replace(" ", "")
            if query in phone_clean or phone_clean.endswith(query):
                found = True
                block = " 🚫" if u.is_blocked else ""
                text += (
                    f"👤 <b>YO'LOVCHI</b>{block}\n"
                    f"   {escape(u.first_name or 'Nomalum')}\n"
                    f"   📞 {escape(str(u.phone or '-'))}\n"
                    f"   🌐 {escape(str(u.language or '-'))}\n"
                    f"   ID: <code>{u.id}</code>\n\n"
                )

    if not found:
        text += "❌ Hech narsa topilmadi"

    await update.effective_message.reply_text(text, parse_mode="HTML")


# ============ /balance <id_or_phone> <amount> - Balans qo'shish ============
async def cmd_balance(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Add balance to driver. Usage: /balance ID_or_phone amount [bonus%]"""
    if not is_admin(update.effective_user.id):
        return

    args = context.args
    if len(args) < 2:
        await update.effective_message.reply_text(
            "📋 Foydalanish:\n"
            "<code>/balance ID_yoki_telefon SUMMA</code>\n\n"
            "Masalan:\n"
            "<code>/balance 123456789 50000</code>\n"
            "<code>/balance +998901234567 100000</code>",
            parse_mode="HTML",
        )
        return

    identifier = args[0]
    try:
        amount = int(args[1])
    except ValueError:
        await update.effective_message.reply_text("❌ Summa raqam bo'lishi kerak")
        return

    if amount == 0:
        await update.effective_message.reply_text("❌ Summa 0 bo'lmasligi kerak")
        return

    with DbContext() as session:
        driver = None
        # Try as Telegram ID
        if identifier.isdigit():
            driver = session.query(Driver).filter_by(telegram_id=int(identifier)).first()
        # Try as phone
        if not driver:
            phone_q = identifier.replace("+", "").replace(" ", "")
            for d in session.query(Driver).all():
                phone_clean = (d.phone or "").replace("+", "").replace(" ", "")
                if phone_clean == phone_q or phone_clean.endswith(phone_q):
                    driver = d
                    break

        if not driver:
            await update.effective_message.reply_text(
                f"❌ Haydovchi topilmadi: {identifier}\n\n"
                f"💡 <code>/find {identifier}</code> orqali qidiring",
                parse_mode="HTML",
            )
            return

        # Re-load with a row lock before changing money. The Telegram update ID is a
        # stable idempotency key, so webhook retries cannot apply the command twice.
        driver = (
            session.query(Driver)
            .filter_by(id=driver.id)
            .with_for_update()
            .one()
        )
        key = f"telegram-command:{update.update_id}:balance"
        existing = session.query(BalanceTransaction).filter_by(
            idempotency_key=key
        ).first()
        old_balance = driver.balance or 0
        already_applied = existing is not None
        # A deduction below zero would violate ck_driver_balance_nonnegative and blow up the
        # command handler. Say so instead, with the amount that is actually available.
        if not already_applied and amount < 0 and old_balance + amount < 0:
            await update.message.reply_text(
                f"❌ {abs(amount):,} so'm yechib bo'lmaydi.\n"
                f"Hozirgi balans: {old_balance:,} so'm.\n"
                f"Balans manfiy bo'lishi mumkin emas.".replace(",", " "),
            )
            return
        if existing:
            new_balance = old_balance
            amount = 0
        else:
            driver.balance = old_balance + amount
            new_balance = driver.balance
            session.add(BalanceTransaction(
                driver_id=driver.id,
                amount=amount,
                balance_after=new_balance,
                source="telegram_admin_adjustment",
                reference_type="telegram_update",
                idempotency_key=key,
                note="/balance admin command",
            ))
            _audit_telegram_admin(
                session,
                update,
                "driver.balance_adjust",
                target_type="driver",
                target_id=driver.id,
                details={"amount": amount, "balance_after": new_balance},
            )

    op = "qo'shildi" if amount > 0 else "yechildi"
    sign = "+" if amount > 0 else ""

    if already_applied:
        # Idempotent replay: `amount` was forced to 0 above, and the generic wording below
        # then reported "0 so'm yechildi" (withdrawn) to the admin and DM'd the driver the
        # same nonsense, even though nothing had changed.
        await update.effective_message.reply_text(
            f"ℹ️ <b>Bu buyruq allaqachon bajarilgan</b>\n\n"
            f"👨‍✈️ {escape(driver.first_name or 'Haydovchi')}\n"
            f"📞 {escape(str(driver.phone or '-'))}\n"
            f"🆔 <code>{driver.telegram_id}</code>\n\n"
            f"💵 <b>Balans o'zgarmadi: {fmt(new_balance)} so'm</b>",
            parse_mode="HTML",
        )
        return

    response = (
        f"✅ <b>Balans yangilandi</b>\n\n"
        f"👨‍✈️ {escape(driver.first_name or 'Haydovchi')}\n"
        f"📞 {escape(str(driver.phone or '-'))}\n"
        f"🆔 <code>{driver.telegram_id}</code>\n\n"
        f"💰 Eski balans: {fmt(old_balance)} so'm\n"
        f"💸 {sign}{fmt(abs(amount))} so'm {op}\n"
        f"💵 <b>Yangi balans: {fmt(new_balance)} so'm</b>"
    )

    await update.effective_message.reply_text(response, parse_mode="HTML")

    # Notify the driver
    try:
        await context.bot.send_message(
            driver.telegram_id,
            f"💰 Sizning balansingiz yangilandi!\n\n"
            f"{sign}{fmt(abs(amount))} so'm {op}\n"
            f"Yangi balans: <b>{fmt(new_balance)} so'm</b>",
            parse_mode="HTML",
        )
    except Exception:
        pass


# ============ /broadcast - Hammaga xabar ============
async def cmd_broadcast(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Send broadcast to all drivers and/or passengers."""
    if not is_admin(update.effective_user.id):
        return

    args = context.args
    if not args:
        await update.effective_message.reply_text(
            "📢 <b>Reklama yuborish</b>\n\n"
            "Foydalanish:\n"
            "<code>/broadcast all Salom hammaga!</code>\n"
            "<code>/broadcast drivers Yangi yangiliklar</code>\n"
            "<code>/broadcast users Aksiya bor!</code>",
            parse_mode="HTML",
        )
        return

    target = args[0].lower()
    message = " ".join(args[1:])

    if not message:
        await update.effective_message.reply_text("❌ Xabar matnini yozing")
        return

    if target not in ("all", "drivers", "users"):
        await update.effective_message.reply_text(
            "❌ Maqsad: all / drivers / users"
        )
        return

    with DbContext() as session:
        recipients = []
        if target in ("all", "drivers"):
            drivers = session.query(Driver).filter_by(is_blocked=False).all()
            recipients.extend([d.telegram_id for d in drivers if d.telegram_id])
        if target in ("all", "users"):
            users = session.query(User).filter(
                User.is_blocked == False,  # noqa
                User.telegram_id.isnot(None)
            ).all()
            recipients.extend([u.telegram_id for u in users if u.telegram_id])

    recipients = list(set(recipients))
    success = 0
    failed = 0

    progress_msg = await update.effective_message.reply_text(
        f"📤 {len(recipients)} ta foydalanuvchiga yuborilmoqda..."
    )

    import asyncio
    for tid in recipients:
        try:
            await context.bot.send_message(tid, message)
            success += 1
            await asyncio.sleep(0.05)
        except Exception:
            failed += 1

    await progress_msg.edit_text(
        f"✅ <b>Yuborildi!</b>\n\n"
        f"📤 Muvaffaqiyatli: {success}\n"
        f"❌ Xato: {failed}",
        parse_mode="HTML",
    )


# ============ /history - Oxirgi yakunlangan zakaslar ============
async def cmd_history(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_admin(update.effective_user.id):
        return

    with DbContext() as session:
        history = session.query(OrderHistory).order_by(
            OrderHistory.timestamp.desc()
        ).limit(15).all()

    if not history:
        await update.effective_message.reply_text("Tarix bo'sh")
        return

    text = "📚 <b>OXIRGI 15 ta YAKUN/BEKOR</b>\n\n"
    for h in history:
        emoji = "✅" if h.action == "completed" else "❌"
        text += (
            f"{emoji} {h.from_city or '?'} → {h.to_city or '?'}\n"
            f"   👤 {h.actor or 'Nomalum'}\n"
            f"   📅 {h.timestamp.strftime('%H:%M %d.%m') if h.timestamp else '?'}\n\n"
        )

    await update.effective_message.reply_text(text, parse_mode="HTML")


# ============ /payments - To'lovlar tarixi va cheklar arxivi ============
_PAYMENT_STATUS_LABELS = {
    "pending": ("⏳", "Kutilmoqda"),
    "approved": ("✅", "Tasdiqlangan"),
    "rejected": ("❌", "Rad etilgan"),
}

_PAYMENT_PROVIDER_LABELS = {
    "manual_app": "📱 Ilova",
    "manual_bot": "🤖 Telegram",
    "atmos": "💳 Atmos",
    "click": "💳 Click",
}

_PAYMENTS_PER_PAGE = 6


def _payment_has_receipt(payment: Payment) -> bool:
    return bool((payment.telegram_file_id or "").strip() or (payment.photo_file_id or "").strip())


def _render_payments_archive(
    status_filter: str = "all",
    page: int = 1,
) -> tuple[str, InlineKeyboardMarkup]:
    """Render paginated payment history + receipt archive summary for Telegram admin."""
    if status_filter not in ("all", "pending", "approved", "rejected"):
        status_filter = "all"
    page = max(1, int(page or 1))

    today_start = local_day_start_utc()
    week_start = datetime.utcnow() - timedelta(days=7)
    month_start = local_month_start_utc()

    with DbContext() as session:
        total_all = int(session.query(func.count(Payment.id)).scalar() or 0)
        pending_count = int(
            session.query(func.count(Payment.id)).filter(Payment.status == "pending").scalar() or 0
        )
        approved_count = int(
            session.query(func.count(Payment.id)).filter(Payment.status == "approved").scalar() or 0
        )
        rejected_count = int(
            session.query(func.count(Payment.id)).filter(Payment.status == "rejected").scalar() or 0
        )

        def _approved_sum_since(since: datetime | None) -> tuple[int, int]:
            q = session.query(
                func.count(Payment.id),
                func.coalesce(func.sum(Payment.amount), 0),
            ).filter(Payment.status == "approved")
            if since is not None:
                q = q.filter(
                    func.coalesce(Payment.processed_at, Payment.created_at) >= since
                )
            cnt, total = q.first() or (0, 0)
            return int(cnt or 0), int(total or 0)

        today_cnt, today_sum = _approved_sum_since(today_start)
        week_cnt, week_sum = _approved_sum_since(week_start)
        month_cnt, month_sum = _approved_sum_since(month_start)
        _, all_approved_sum = _approved_sum_since(None)

        q = session.query(Payment)
        if status_filter != "all":
            q = q.filter(Payment.status == status_filter)

        filtered_total = int(q.count() or 0)
        total_pages = max(1, math.ceil(filtered_total / _PAYMENTS_PER_PAGE))
        if page > total_pages:
            page = total_pages
        offset = (page - 1) * _PAYMENTS_PER_PAGE

        rows = (
            q.order_by(Payment.created_at.desc(), Payment.id.desc())
            .offset(offset)
            .limit(_PAYMENTS_PER_PAGE)
            .all()
        )

        driver_ids = {p.driver_id for p in rows if p.driver_id}
        drivers_by_id = {}
        if driver_ids:
            for drv in session.query(Driver).filter(Driver.id.in_(driver_ids)).all():
                drivers_by_id[drv.id] = drv

        items = []
        for p in rows:
            drv = drivers_by_id.get(p.driver_id)
            driver_name = " ".join(
                part for part in (getattr(drv, "first_name", None), getattr(drv, "last_name", None)) if part
            ).strip() or f"Haydovchi #{p.driver_id}"
            raw_amount = int(p.amount or 0)
            display_amount = (
                0
                if (p.status == "pending" and raw_amount < config.TOPUP_MIN_AMOUNT)
                else raw_amount
            )
            items.append({
                "id": p.id,
                "amount": display_amount,
                "status": p.status or "pending",
                "provider": p.provider or "manual_app",
                "created_at": p.created_at,
                "processed_at": p.processed_at,
                "has_receipt": _payment_has_receipt(p),
                "driver_name": driver_name,
                "driver_phone": getattr(drv, "phone", None) or "—",
                "driver_car": getattr(drv, "car_number", None) or "",
            })

    filter_titles = {
        "all": "Barchasi",
        "pending": "⏳ Kutilmoqda",
        "approved": "✅ Tasdiqlangan",
        "rejected": "❌ Rad etilgan",
    }

    lines = [
        "💳 <b>TO'LOVLAR TARIXI VA CHEKLAR ARXIVI</b>",
        "",
        f"📅 Bugun: <b>{fmt(today_sum)} so'm</b> ({today_cnt} ta)",
        f"📆 Oxirgi 7 kun: <b>{fmt(week_sum)} so'm</b> ({week_cnt} ta)",
        f"🗓 Bu oy: <b>{fmt(month_sum)} so'm</b> ({month_cnt} ta)",
        f"🏦 Jami arxiv: <b>{fmt(all_approved_sum)} so'm</b> (✅ {approved_count} · ⏳ {pending_count} · ❌ {rejected_count})",
        "",
        f"📂 <b>Filtr:</b> {filter_titles[status_filter]} ({filtered_total} ta) · Sahifa {page}/{total_pages}",
        "",
    ]

    if not items:
        lines.append("<i>Bu filtr bo'yicha to'lovlar topilmadi.</i>")
    else:
        for it in items:
            st_icon, st_label = _PAYMENT_STATUS_LABELS.get(it["status"], ("•", it["status"]))
            src_label = _PAYMENT_PROVIDER_LABELS.get(it["provider"], escape(str(it["provider"])))
            amt_str = f"<b>{fmt(it['amount'])} so'm</b>" if it["amount"] > 0 else "<i>Summa kiritilmagan</i>"
            car_part = f" · 🚗 {escape(it['driver_car'])}" if it["driver_car"] else ""
            rcpt_tag = " · 🧾 Chek bor" if it["has_receipt"] else ""
            lines.append(
                f"{st_icon} <b>#{it['id']}</b> — {amt_str} ({src_label}){rcpt_tag}\n"
                f"   👨‍✈️ {escape(it['driver_name'])} · 📞 {escape(str(it['driver_phone']))}{car_part}\n"
                f"   🕒 Yuborilgan: <code>{_fmt_uz_dt(it['created_at'])}</code>"
            )
            if it["processed_at"]:
                lines.append(
                    f"   {st_icon} {st_label}: <code>{_fmt_uz_dt(it['processed_at'])}</code>"
                )
            lines.append("")

    # Build inline keyboard
    def _tab_label(key: str, label: str, count: int) -> str:
        prefix = "• " if status_filter == key else ""
        return f"{prefix}{label} ({count})"

    kb_rows = [
        [
            InlineKeyboardButton(_tab_label("all", "Barchasi", total_all), callback_data="adm_pay:all:1"),
            InlineKeyboardButton(_tab_label("pending", "⏳ Kutilmoqda", pending_count), callback_data="adm_pay:pending:1"),
        ],
        [
            InlineKeyboardButton(_tab_label("approved", "✅ Tasdiqlangan", approved_count), callback_data="adm_pay:approved:1"),
            InlineKeyboardButton(_tab_label("rejected", "❌ Rad", rejected_count), callback_data="adm_pay:rejected:1"),
        ],
    ]

    # Receipt preview buttons for items on this page
    rcpt_buttons = [
        InlineKeyboardButton(f"🧾 Chek #{it['id']}", callback_data=f"adm_rcpt:{it['id']}")
        for it in items
        if it["has_receipt"]
    ]
    for i in range(0, len(rcpt_buttons), 2):
        kb_rows.append(rcpt_buttons[i:i + 2])

    # Pagination row
    nav_row = []
    if page > 1:
        nav_row.append(InlineKeyboardButton("◀️ Oldingi", callback_data=f"adm_pay:{status_filter}:{page - 1}"))
    nav_row.append(InlineKeyboardButton(f"🔄 Yangilash ({page}/{total_pages})", callback_data=f"adm_pay:{status_filter}:{page}"))
    if page < total_pages:
        nav_row.append(InlineKeyboardButton("Keyingi ▶️", callback_data=f"adm_pay:{status_filter}:{page + 1}"))
    kb_rows.append(nav_row)

    return "\n".join(lines).strip(), InlineKeyboardMarkup(kb_rows)


async def _send_archived_receipt(
    update: Update,
    context: ContextTypes.DEFAULT_TYPE,
    payment_id: int,
) -> None:
    """Send archived payment receipt photo + full metadata to admin."""
    if not update.effective_user or not is_admin(update.effective_user.id):
        return

    with DbContext() as session:
        p = session.query(Payment).filter_by(id=payment_id).first()
        if not p:
            await update.effective_message.reply_text(f"❌ To'lov #{payment_id} topilmadi.")
            return
        drv = session.query(Driver).filter_by(id=p.driver_id).first()
        driver_name = " ".join(
            part for part in (getattr(drv, "first_name", None), getattr(drv, "last_name", None)) if part
        ).strip() or f"Haydovchi #{p.driver_id}"
        driver_phone = getattr(drv, "phone", None) or "—"
        driver_car = getattr(drv, "car_number", None) or "—"
        driver_tg = getattr(drv, "telegram_id", None)
        p_id = p.id
        raw_amount = int(p.amount or 0)
        p_status = p.status or "pending"
        p_amount = (
            0
            if (p_status == "pending" and raw_amount < config.TOPUP_MIN_AMOUNT)
            else raw_amount
        )
        p_provider = p.provider or "manual_app"
        p_created = p.created_at
        p_processed = p.processed_at
        p_tg_file_id = (p.telegram_file_id or "").strip()
        p_photo_ref = (p.photo_file_id or "").strip()

    st_icon, st_label = _PAYMENT_STATUS_LABELS.get(p_status, ("•", p_status))
    src_label = _PAYMENT_PROVIDER_LABELS.get(p_provider, escape(str(p_provider)))
    amt_str = f"{fmt(p_amount)} so'm" if p_amount > 0 else "Summa kiritilmagan"

    caption = (
        f"🧾 <b>ARXIV CHEK #{p_id}</b>\n\n"
        f"👨‍✈️ Haydovchi: <b>{escape(driver_name)}</b>\n"
        f"📞 Telefon: <code>{escape(str(driver_phone))}</code>\n"
        f"🚗 Mashina: {escape(str(driver_car))}\n"
        f"🆔 Telegram ID: <code>{driver_tg or '—'}</code>\n\n"
        f"💰 Summa: <b>{amt_str}</b>\n"
        f"📌 Holat: {st_icon} <b>{st_label}</b>\n"
        f"📲 Manba: {src_label}\n"
        f"🕒 Yuborilgan: <code>{_fmt_uz_dt(p_created)}</code>\n"
        f"📅 Qayta ishlangan: <code>{_fmt_uz_dt(p_processed)}</code>"
    )

    chat_id = update.effective_chat.id

    # 1. Try permanent Telegram cloud file_id first
    if p_tg_file_id:
        try:
            await context.bot.send_photo(
                chat_id=chat_id,
                photo=p_tg_file_id,
                caption=caption,
                parse_mode="HTML",
            )
            return
        except Exception as err:
            logger.warning("Archived receipt #%s telegram_file_id send failed: %s", p_id, err)

    # 2. Try local confined receipt path or legacy Telegram file_id in photo_file_id
    if p_photo_ref:
        is_local_ref = (
            p_photo_ref.startswith("/")
            or p_photo_ref.startswith("private/")
            or p_photo_ref.startswith("uploads/")
            or "/" in p_photo_ref
        )
        if not is_local_ref:
            try:
                sent = await context.bot.send_photo(
                    chat_id=chat_id,
                    photo=p_photo_ref,
                    caption=caption,
                    parse_mode="HTML",
                )
                if sent and sent.photo:
                    with DbContext() as session:
                        row = session.query(Payment).filter_by(id=p_id).first()
                        if row and not row.telegram_file_id:
                            row.telegram_file_id = sent.photo[-1].file_id
                return
            except Exception as err:
                logger.warning("Archived receipt #%s photo_file_id send failed: %s", p_id, err)
        else:
            from app.api.uploads import resolve_upload_path
            fpath = resolve_upload_path(p_photo_ref)
            if fpath and fpath.is_file():
                try:
                    with open(fpath, "rb") as fh:
                        sent = await context.bot.send_photo(
                            chat_id=chat_id,
                            photo=fh,
                            caption=caption,
                            parse_mode="HTML",
                        )
                    # Backfill permanent Telegram cloud archive ID
                    if sent and sent.photo:
                        with DbContext() as session:
                            row = session.query(Payment).filter_by(id=p_id).first()
                            if row and not row.telegram_file_id:
                                row.telegram_file_id = sent.photo[-1].file_id
                    return
                except Exception as err:
                    logger.warning("Archived receipt #%s local file send failed: %s", p_id, err)

    await context.bot.send_message(
        chat_id=chat_id,
        text=caption + "\n\n⚠️ <i>Chek rasmi fayli topilmadi (eski to'lov yoki cheksiz usul).</i>",
        parse_mode="HTML",
    )


async def cmd_payments(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_admin(update.effective_user.id):
        return

    text, markup = _render_payments_archive("all", 1)
    await update.effective_message.reply_text(text, parse_mode="HTML", reply_markup=markup)


# ============ /versiya - Majburiy yangilash versiyasi ============
async def cmd_min_version(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """View or update passenger_min_version and driver_min_version in Setting table."""
    if not is_admin(update.effective_user.id):
        return

    import re
    from datetime import datetime

    from app.models import Setting
    from app.services.dynamic_settings import get_driver_min_version, get_passenger_min_version

    args = context.args
    if not args or len(args) < 2:
        p_ver = get_passenger_min_version()
        d_ver = get_driver_min_version()
        await update.effective_message.reply_text(
            "📲 <b>Majburiy yangilash (Force Update — Play Market)</b>\n\n"
            f"📱 Yo'lovchi ilovasi (Sarix Go): <code>{p_ver}</code>\n"
            f"🚖 Haydovchi ilovasi (Sarix Driver): <code>{d_ver}</code>\n\n"
            "O'zgartirish uchun:\n"
            "<code>/versiya passenger 1.0.3</code> — Yo'lovchi ilovasini majburiy yangilash\n"
            "<code>/versiya driver 1.0.3</code> — Haydovchi ilovasini majburiy yangilash\n"
            "<code>/versiya all 1.0.3</code> — Ikkala ilovani ham 1.0.3 ga o'rnatish",
            parse_mode="HTML",
        )
        return

    target = args[0].strip().lower()
    raw_ver = args[1].strip().lstrip("vV")
    if not re.match(r"^\d+\.\d+\.\d+$", raw_ver):
        await update.effective_message.reply_text(
            "❌ Versiya formati xato! Masalan: <code>1.0.3</code> ko'rinishida yozing.",
            parse_mode="HTML",
        )
        return

    keys = []
    if target in ("passenger", "yolovchi", "user", "go"):
        keys = ["passenger_min_version"]
    elif target in ("driver", "haydovchi"):
        keys = ["driver_min_version"]
    elif target in ("all", "hammasi", "both"):
        keys = ["passenger_min_version", "driver_min_version"]
    else:
        await update.effective_message.reply_text(
            "❌ Maqsad noto'g'ri: <code>passenger</code>, <code>driver</code> yoki <code>all</code> yozing.",
            parse_mode="HTML",
        )
        return

    with DbContext() as session:
        for key in keys:
            existing = session.query(Setting).filter_by(key=key).first()
            if existing:
                existing.value = raw_ver
                existing.updated_at = datetime.utcnow()
            else:
                session.add(Setting(key=key, value=raw_ver))

    p_ver = get_passenger_min_version()
    d_ver = get_driver_min_version()
    await update.effective_message.reply_text(
        "✅ <b>Minimal versiya yangilandi!</b>\n\n"
        f"📱 Yo'lovchi ilovasi (Sarix Go): <code>{p_ver}</code>\n"
        f"🚖 Haydovchi ilovasi (Sarix Driver): <code>{d_ver}</code>\n\n"
        "Eski versiyadagi foydalanuvchilarda ilova ochilganda Play Marketdan yangilash oynasi chiqadi.",
        parse_mode="HTML",
    )


# ============ /admin_help - Yordam ============
async def cmd_admin_help(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_admin(update.effective_user.id):
        return

    text = (
        "👑 <b>ADMIN KOMANDALAR</b>\n\n"
        "📊 <b>Statistika</b>\n"
        "/stats - Umumiy statistika\n"
        "/drivers - Haydovchilar (top 20)\n"
        "/driver ID|telefon - Bitta haydovchining to'liq ma'lumoti\n"
        "/users - Yo'lovchilar\n"
        "/orders - Faol zakaslar\n"
        "/history - Oxirgi tarix\n"
        "/payments - To'lovlar tarixi va cheklar arxivi\n"
        "/export - Haydovchilar + balans PDF yuklab olish\n"
        "/online_drivers - Jonli Onlayn / Oflayn haydovchilar\n"
        "/active_orders - Faol zakaslar (new/accepted)\n"
        "/revenue - Bugungi va oylik daromad\n"
        "/top_drivers - Top 10 haydovchilar\n\n"
        "💰 <b>Boshqaruv</b>\n"
        "/balance ID SUMMA - Balans qo'shish/ayirish\n"
        "/pul ID SUMMA - (eski versiya, ishlaydi)\n"
        "/add_driver telefon Ism [raqam] [model] - Yangi haydovchi qo'shish\n"
        "/find phone - Foydalanuvchini qidirish\n"
        "/verify telegram_id - Haydovchini tasdiqlash\n"
        "/reject telegram_id - Haydovchini rad etish\n"
        "/price shahar1 shahar2 narx - Yo'nalish narxini o'zgartirish\n"
        "/commission foiz - Komissiya foizini belgilash\n"
        "/versiya [passenger|driver|all] [1.0.3] - Majburiy yangilash versiyasi\n\n"
        "📢 <b>Push xabarlar</b>\n"
        "/push_all matn - Hammaga push yuborish\n"
        "/push_drivers matn - Haydovchilarga push\n"
        "/push_passengers matn - Yo'lovchilarga push\n"
        "/push_user ID matn - Bitta foydalanuvchiga push\n\n"
        "📢 <b>Aloqa</b>\n"
        "/broadcast all|drivers|users matn - Telegram xabar yuborish\n\n"
        "🛠 <b>Boshqa</b>\n"
        "/admin - Admin paneli\n"
        "/admin_help - Bu yordam\n"
    )
    await update.effective_message.reply_text(text, parse_mode="HTML")


# ============ Callback handlers for inline keyboard ============
async def admin_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Handle adm_* callback queries."""
    query = update.callback_query
    if not query or not query.from_user or not is_admin(query.from_user.id):
        if query:
            await query.answer("⛔ Faqat admin", show_alert=True)
        return

    data = query.data or ""

    # Paginated payment history & receipt archive
    if data.startswith("adm_pay:"):
        parts = data.split(":")
        status_filter = parts[1] if len(parts) > 1 else "all"
        try:
            page = int(parts[2]) if len(parts) > 2 else 1
        except ValueError:
            page = 1
        text, markup = _render_payments_archive(status_filter, page)
        await query.answer("🔄 Yangilandi")
        try:
            await query.edit_message_text(text, parse_mode="HTML", reply_markup=markup)
        except BadRequest as err:
            if "not modified" not in str(err).lower():
                logger.warning("adm_pay edit failed: %s", err)
        return

    # Send archived receipt image + full metadata
    if data.startswith("adm_rcpt:"):
        raw_id = data.split(":", 1)[1]
        if not raw_id.isdigit():
            await query.answer("❌ Noto'g'ri chek ID", show_alert=True)
            return
        await query.answer("🧾 Chek yuklanmoqda...")
        await _send_archived_receipt(update, context, int(raw_id))
        return

    # Live Online / Offline driver monitor
    if data.startswith("adm_onl:"):
        parts = data.split(":")
        tab = parts[1] if len(parts) > 1 else "online"
        try:
            page = int(parts[2]) if len(parts) > 2 else 1
        except ValueError:
            page = 1
        text, markup = _render_live_drivers(tab, page)
        await query.answer("🔄 Jonli yangilandi")
        try:
            await query.edit_message_text(text, parse_mode="HTML", reply_markup=markup)
        except BadRequest as err:
            if "not modified" not in str(err).lower():
                logger.warning("adm_onl edit failed: %s", err)
        return

    await query.answer()
    action = data.replace("adm_", "")

    if action == "stats":
        await cmd_stats(update, context)
    elif action == "drivers":
        await cmd_drivers(update, context)
    elif action == "users":
        await cmd_users(update, context)
    elif action == "active":
        await cmd_orders(update, context)
    elif action == "history":
        await cmd_history(update, context)



# ============ /export - Haydovchilar va to'lovlar PDF ============
import io
import os
from datetime import datetime as _dt

_FONT_PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "app", "fonts", "DejaVuSans.ttf")


def _build_drivers_pdf() -> bytes:
    """Build a PDF report of drivers + balances + payments. Returns PDF bytes."""
    from fpdf import FPDF

    with DbContext() as session:
        drivers = session.query(Driver).order_by(Driver.balance.desc()).all()
        total_balance = sum(d.balance or 0 for d in drivers)
        total_orders = sum(d.total_orders or 0 for d in drivers)
        try:
            approved = session.query(Payment).filter_by(status="approved").all()
            approved_total = sum(p.amount for p in approved)
            approved_count = len(approved)
        except Exception:
            approved_total = 0
            approved_count = 0

        rows = [
            (
                d.first_name or "Nomalum",
                d.phone or "-",
                d.balance or 0,
                d.total_orders or 0,
                round(d.rating or 5.0, 1),
                "Bloklangan" if d.is_blocked else ("Onlayn" if d.is_online else "Oflayn"),
            )
            for d in drivers
        ]

    pdf = FPDF(orientation="P", unit="mm", format="A4")
    pdf.add_page()
    if os.path.exists(_FONT_PATH):
        pdf.add_font("DejaVu", "", _FONT_PATH)
        pdf.add_font("DejaVu", "B", _FONT_PATH)
        font = "DejaVu"
    else:
        font = "Helvetica"

    pdf.set_font(font, "B", 16)
    pdf.cell(0, 10, "Sarix Go - Haydovchilar hisoboti", ln=True, align="C")
    pdf.set_font(font, "", 9)
    pdf.cell(0, 6, f"Sana: {_dt.utcnow().strftime('%Y-%m-%d %H:%M')} UTC", ln=True, align="C")
    pdf.ln(2)

    pdf.set_font(font, "B", 10)
    summary = (
        f"Jami haydovchilar: {len(rows)}   |   "
        f"Umumiy balans: {total_balance:,} so'm   |   "
        f"Jami zakaslar: {total_orders}"
    ).replace(",", " ")
    pdf.multi_cell(0, 6, summary)
    pdf.cell(0, 6, f"Tasdiqlangan to'lovlar: {approved_count} ta / {approved_total:,} so'm".replace(",", " "), ln=True)
    pdf.ln(3)

    headers = ["Ism", "Telefon", "Balans", "Zakas", "Reyting", "Holat"]
    widths = [40, 38, 30, 20, 22, 30]
    pdf.set_font(font, "B", 9)
    pdf.set_fill_color(14, 27, 61)
    pdf.set_text_color(255, 255, 255)
    for h, w in zip(headers, widths, strict=True):
        pdf.cell(w, 8, h, border=1, align="C", fill=True)
    pdf.ln()

    pdf.set_font(font, "", 8)
    pdf.set_text_color(0, 0, 0)
    fill = False
    for (name, phone, balance, orders, rating, status) in rows:
        if pdf.get_y() > 270:
            pdf.add_page()
        pdf.set_fill_color(245, 247, 250)
        pdf.cell(widths[0], 7, str(name)[:22], border=1, fill=fill)
        pdf.cell(widths[1], 7, str(phone)[:20], border=1, fill=fill)
        pdf.cell(widths[2], 7, f"{balance:,}".replace(",", " "), border=1, align="R", fill=fill)
        pdf.cell(widths[3], 7, str(orders), border=1, align="C", fill=fill)
        pdf.cell(widths[4], 7, str(rating), border=1, align="C", fill=fill)
        pdf.cell(widths[5], 7, status, border=1, align="C", fill=fill)
        pdf.ln()
        fill = not fill

    out = pdf.output()
    return bytes(out)


async def cmd_export(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Generate and send PDF report of drivers + balances."""
    if not is_admin(update.effective_user.id):
        return

    msg = await update.effective_message.reply_text("PDF tayyorlanmoqda...")
    try:
        pdf_bytes = _build_drivers_pdf()
        bio = io.BytesIO(pdf_bytes)
        bio.name = f"SarixGo_Haydovchilar_{_dt.utcnow().strftime('%Y%m%d_%H%M')}.pdf"
        await context.bot.send_document(
            chat_id=update.effective_chat.id,
            document=bio,
            filename=bio.name,
            caption="Haydovchilar va balans hisoboti (PDF)",
        )
        await msg.delete()
    except Exception as e:
        await msg.edit_text(f"Xatolik: {e}")


# ============ /push_all - Hammaga push xabar ============
async def cmd_push_all(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Send push notification to ALL users and drivers with push_token."""
    if not is_admin(update.effective_user.id):
        return

    text = " ".join(context.args) if context.args else ""
    if not text:
        await update.effective_message.reply_text(
            "Foydalanish: <code>/push_all Xabar matni</code>", parse_mode="HTML"
        )
        return

    with DbContext() as session:
        items = []
        for u in session.query(User).filter(User.push_token.isnot(None)).all():
            items.append({
                "recipient_type": "user", "recipient_id": u.id, "token": u.push_token,
                "title": nt.app_title("user"), "body": text,
                "data": {"type": "admin"},
            })
        for d in session.query(Driver).filter(Driver.push_token.isnot(None)).all():
            items.append({
                "recipient_type": "driver", "recipient_id": d.id, "token": d.push_token,
                "title": nt.app_title("driver"), "body": text,
                "data": {"type": "admin"},
            })
        total = len(items)
        success = await send_push_bulk(session, items)
        failed = total - success

    await update.effective_message.reply_text(
        f"\u2705 Push yuborildi!\n\n"
        f"\U0001f4e4 Muvaffaqiyatli: {success}\n"
        f"\u274c Xato: {failed}",
    )


# ============ /push_drivers - Haydovchilarga push ============
async def cmd_push_drivers(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Send push notification to all drivers with push_token."""
    if not is_admin(update.effective_user.id):
        return

    text = " ".join(context.args) if context.args else ""
    if not text:
        await update.effective_message.reply_text(
            "Foydalanish: <code>/push_drivers Xabar matni</code>", parse_mode="HTML"
        )
        return

    with DbContext() as session:
        items = []
        for d in session.query(Driver).filter(Driver.push_token.isnot(None)).all():
            items.append({
                "recipient_type": "driver", "recipient_id": d.id, "token": d.push_token,
                "title": nt.app_title("driver"), "body": text,
                "data": {"type": "admin"},
            })
        total = len(items)
        success = await send_push_bulk(session, items)
        failed = total - success

    await update.effective_message.reply_text(
        f"\u2705 Push yuborildi (haydovchilar)!\n\n"
        f"\U0001f4e4 Muvaffaqiyatli: {success}\n"
        f"\u274c Xato: {failed}",
    )


# ============ /push_passengers - Yo'lovchilarga push ============
async def cmd_push_passengers(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Send push notification to all passengers with push_token."""
    if not is_admin(update.effective_user.id):
        return

    text = " ".join(context.args) if context.args else ""
    if not text:
        await update.effective_message.reply_text(
            "Foydalanish: <code>/push_passengers Xabar matni</code>", parse_mode="HTML"
        )
        return

    with DbContext() as session:
        items = []
        for u in session.query(User).filter(User.push_token.isnot(None)).all():
            items.append({
                "recipient_type": "user", "recipient_id": u.id, "token": u.push_token,
                "title": nt.app_title("user"), "body": text,
                "data": {"type": "admin"},
            })
        total = len(items)
        success = await send_push_bulk(session, items)
        failed = total - success

    await update.effective_message.reply_text(
        f"\u2705 Push yuborildi (yo'lovchilar)!\n\n"
        f"\U0001f4e4 Muvaffaqiyatli: {success}\n"
        f"\u274c Xato: {failed}",
    )


# ============ /push_user - Bitta foydalanuvchiga push ============
async def cmd_push_user(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Send push to a single user/driver by ID or phone."""
    if not is_admin(update.effective_user.id):
        return

    args = context.args
    if not args or len(args) < 2:
        await update.effective_message.reply_text(
            "Foydalanish: <code>/push_user ID_yoki_telefon Xabar matni</code>",
            parse_mode="HTML",
        )
        return

    identifier = args[0]
    text = " ".join(args[1:])

    with DbContext() as session:
        recipient_type = None
        recipient_id = None

        # Try as telegram_id (check both User and Driver)
        if identifier.isdigit():
            tid = int(identifier)
            driver = session.query(Driver).filter_by(telegram_id=tid).first()
            if driver and driver.push_token:
                recipient_type = "driver"
                recipient_id = driver.id
            else:
                user = session.query(User).filter_by(telegram_id=tid).first()
                if user and user.push_token:
                    recipient_type = "user"
                    recipient_id = user.id
                # Try as user.id / driver.id
                if not recipient_id:
                    user = session.query(User).filter_by(id=tid).first()
                    if user and user.push_token:
                        recipient_type = "user"
                        recipient_id = user.id
                if not recipient_id:
                    driver = session.query(Driver).filter_by(id=tid).first()
                    if driver and driver.push_token:
                        recipient_type = "driver"
                        recipient_id = driver.id

        # Try as phone number
        if not recipient_id:
            phone_q = identifier.replace("+", "").replace(" ", "")
            user = session.query(User).all()
            for u in user:
                phone_clean = (u.phone or "").replace("+", "").replace(" ", "")
                if phone_clean == phone_q or phone_clean.endswith(phone_q):
                    if u.push_token:
                        recipient_type = "user"
                        recipient_id = u.id
                        break
            if not recipient_id:
                drivers = session.query(Driver).all()
                for d in drivers:
                    phone_clean = (d.phone or "").replace("+", "").replace(" ", "")
                    if phone_clean == phone_q or phone_clean.endswith(phone_q):
                        if d.push_token:
                            recipient_type = "driver"
                            recipient_id = d.id
                            break

        if not recipient_id or not recipient_type:
            await update.effective_message.reply_text(
                f"\u274c Foydalanuvchi topilmadi yoki push_token yo'q: {identifier}"
            )
            return

        result = await send_push(
            session,
            recipient_type=recipient_type,
            recipient_id=recipient_id,
            title=nt.app_title(recipient_type),
            body=text,
            data={"type": "admin"},
        )

    if result:
        await update.effective_message.reply_text("\u2705 Push yuborildi!")
    else:
        await update.effective_message.reply_text("\u274c Push yuborishda xatolik")


# ============ /verify - Haydovchini tasdiqlash ============
async def cmd_verify(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Verify a driver by telegram_id."""
    if not is_admin(update.effective_user.id):
        return

    args = context.args
    if not args:
        await update.effective_message.reply_text(
            "Foydalanish: <code>/verify telegram_id</code>", parse_mode="HTML"
        )
        return

    try:
        telegram_id = int(args[0])
    except ValueError:
        await update.effective_message.reply_text("\u274c telegram_id raqam bo'lishi kerak")
        return

    with DbContext() as session:
        driver = session.query(Driver).filter_by(telegram_id=telegram_id).first()
        if not driver:
            await update.effective_message.reply_text(
                f"\u274c Haydovchi topilmadi: {telegram_id}"
            )
            return
        from app.api.drivers import missing_driver_approval_requirements

        missing = missing_driver_approval_requirements(driver)
        if missing:
            await update.effective_message.reply_text(
                "❌ Tasdiqlash uchun yetishmaydi: " + ", ".join(missing)
            )
            return
        driver.is_verified = True
        _audit_telegram_admin(
            session,
            update,
            "driver.verify",
            target_type="driver",
            target_id=driver.id,
        )

    await update.effective_message.reply_text(
        f"\u2705 Haydovchi tasdiqlandi!\n"
        f"\U0001f464 {driver.first_name or 'Nomalum'}\n"
        f"\U0001f4de {driver.phone}\n"
        f"\U0001f194 <code>{telegram_id}</code>",
        parse_mode="HTML",
    )


# ============ /reject - Haydovchini rad etish ============
async def cmd_reject(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Reject a driver by telegram_id (unverify + reset documents)."""
    if not is_admin(update.effective_user.id):
        return

    args = context.args
    if not args:
        await update.effective_message.reply_text(
            "Foydalanish: <code>/reject telegram_id</code>", parse_mode="HTML"
        )
        return

    try:
        telegram_id = int(args[0])
    except ValueError:
        await update.effective_message.reply_text("\u274c telegram_id raqam bo'lishi kerak")
        return

    with DbContext() as session:
        driver = session.query(Driver).filter_by(telegram_id=telegram_id).first()
        if not driver:
            await update.effective_message.reply_text(
                f"\u274c Haydovchi topilmadi: {telegram_id}"
            )
            return
        driver.is_verified = False
        driver.documents_submitted = False
        driver.is_online = False
        driver.online_since = None
        _audit_telegram_admin(
            session,
            update,
            "driver.reject",
            target_type="driver",
            target_id=driver.id,
        )

    await update.effective_message.reply_text(
        f"\u274c Haydovchi rad etildi!\n"
        f"\U0001f464 {driver.first_name or 'Nomalum'}\n"
        f"\U0001f4de {driver.phone}\n"
        f"\U0001f194 <code>{telegram_id}</code>",
        parse_mode="HTML",
    )


# ============ /price - Yo'nalish narxini o'zgartirish ============
async def cmd_price(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Update route price. Usage: /price from_city to_city price"""
    if not is_admin(update.effective_user.id):
        return

    args = context.args
    if not args or len(args) < 3:
        await update.effective_message.reply_text(
            "Foydalanish: <code>/price shahar1 shahar2 narx</code>\n"
            "Masalan: <code>/price Termiz Sariosiyo 80000</code>",
            parse_mode="HTML",
        )
        return

    from_city = args[0]
    to_city = args[1]
    try:
        new_price = int(args[2])
    except ValueError:
        await update.effective_message.reply_text("\u274c Narx raqam bo'lishi kerak")
        return

    with DbContext() as session:
        route = session.query(Route).filter(
            func.lower(Route.from_city) == from_city.lower(),
            func.lower(Route.to_city) == to_city.lower(),
        ).first()

        if not route:
            await update.effective_message.reply_text(
                f"\u274c Yo'nalish topilmadi: {from_city} \u2192 {to_city}"
            )
            return

        old_price = route.price_per_person
        route.price_per_person = new_price
        _audit_telegram_admin(
            session,
            update,
            "route.update",
            target_type="route",
            target_id=route.id,
            details={"before": old_price, "after": new_price},
        )

    await update.effective_message.reply_text(
        f"\u2705 Narx yangilandi!\n\n"
        f"\U0001f4cd {from_city} \u2192 {to_city}\n"
        f"\U0001f4b0 Eski: {fmt(old_price)} so'm\n"
        f"\U0001f4b5 Yangi: {fmt(new_price)} so'm",
    )


# ============ /commission - Komissiya foizini belgilash ============
async def cmd_commission(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Set commission percent. Usage: /commission 10"""
    if not is_admin(update.effective_user.id):
        return

    args = context.args
    if not args:
        await update.effective_message.reply_text(
            "Foydalanish: <code>/commission foiz</code>\n"
            "Masalan: <code>/commission 10</code>",
            parse_mode="HTML",
        )
        return

    try:
        percent = int(args[0])
    except ValueError:
        await update.effective_message.reply_text("\u274c Foiz raqam bo'lishi kerak")
        return

    with DbContext() as session:
        setting = session.query(Setting).filter_by(key="commission_percent").first()
        if setting:
            setting.value = str(percent)
        else:
            setting = Setting(key="commission_percent", value=str(percent))
            session.add(setting)
        _audit_telegram_admin(
            session,
            update,
            "settings.commission_percent",
            target_type="setting",
            target_id="commission_percent",
            details={"value": percent},
        )

    await update.effective_message.reply_text(
        f"\u2705 Komissiya belgilandi: <b>{percent}%</b>", parse_mode="HTML"
    )


# ============ /online_drivers - Jonli Onlayn / Oflayn haydovchilar ============
_DRIVERS_PER_PAGE = 10


def _render_live_drivers(
    tab: str = "online",
    page: int = 1,
) -> tuple[str, InlineKeyboardMarkup]:
    """Render exact live Online vs Offline driver monitor for Telegram admin."""
    if tab not in ("online", "offline", "offline_all"):
        tab = "online"
    page = max(1, int(page or 1))

    ws_ids = get_live_ws_driver_telegram_ids()

    with DbContext() as session:
        presence = get_driver_online_snapshot(session)

        if tab == "online":
            rows = (
                session.query(Driver)
                .filter(
                    Driver.is_verified == True,  # noqa: E712
                    (Driver.is_blocked == False) | (Driver.is_blocked.is_(None)),  # noqa: E712
                    Driver.is_online == True,  # noqa: E712
                )
                .order_by(Driver.online_since.desc(), Driver.id.desc())
                .all()
            )
            # Sort live WebSocket-connected drivers first
            rows.sort(
                key=lambda d: (
                    0 if (d.telegram_id and d.telegram_id in ws_ids) else 1,
                    -(d.online_since.timestamp() if d.online_since else 0),
                )
            )
        elif tab == "offline":
            rows = (
                session.query(Driver)
                .filter(
                    Driver.is_verified == True,  # noqa: E712
                    (Driver.is_blocked == False) | (Driver.is_blocked.is_(None)),  # noqa: E712
                    (Driver.is_online == False) | (Driver.is_online.is_(None)),  # noqa: E712
                )
                .order_by(Driver.balance.desc(), Driver.id.desc())
                .all()
            )
        else:
            # offline_all: every driver not currently active online (exact match to all_offline)
            rows = (
                session.query(Driver)
                .filter(
                    (Driver.is_online == False)  # noqa: E712
                    | (Driver.is_online.is_(None))
                    | (Driver.is_blocked == True)  # noqa: E712
                )
                .order_by(Driver.is_verified.desc(), Driver.balance.desc(), Driver.id.desc())
                .all()
            )

        filtered_total = len(rows)
        total_pages = max(1, math.ceil(filtered_total / _DRIVERS_PER_PAGE))
        if page > total_pages:
            page = total_pages
        start = (page - 1) * _DRIVERS_PER_PAGE
        page_rows = rows[start:start + _DRIVERS_PER_PAGE]

        items = []
        for d in page_rows:
            name = " ".join(
                part for part in (d.first_name, d.last_name) if part
            ).strip() or "Nomalum"
            items.append({
                "id": d.id,
                "name": name,
                "phone": d.phone or "—",
                "car_number": d.car_number or "",
                "balance": int(d.balance or 0),
                "is_online": bool(d.is_online),
                "is_verified": bool(d.is_verified),
                "is_blocked": bool(d.is_blocked),
                "ws_live": bool(d.telegram_id and d.telegram_id in ws_ids),
                "has_push": bool((d.push_token or "").strip()),
                "online_since": d.online_since,
            })

    tab_titles = {
        "online": "🟢 ONLAYN YOQILGAN (tasdiqlangan)",
        "offline": "⚪ ONLAYN YOQILMAGAN (tasdiqlangan)",
        "offline_all": "⚪ BARCHA OFLAYN (butun baza)",
    }

    lines = [
        "📡 <b>HAYDOVCHILAR JONLI HOLATI (ONLAYN / OFLAYN)</b>",
        "",
        f"🟢 Onlayn yoqilgan: <b>{presence['verified_online']}</b> ta",
        f"   ⚡ Ilova ochiq (jonli): <b>{presence['live_ws_online']}</b> ta · 🔔 Push tayyor: <b>{presence['online_push_ready']}</b> ta",
        f"⚪ Onlayn yoqilmagan: <b>{presence['verified_offline']}</b> ta",
        f"✅ Jami tasdiqlangan faol: <b>{presence['verified_active_total']}</b> ta",
        f"👥 Barcha bazada: <b>{presence['total_drivers']}</b> ta (🟢 {presence['all_online']} onlayn · ⚪ {presence['all_offline']} oflayn)",
        f"🕒 Jonli tekshiruv: <code>{presence['as_of_local']}</code>",
        "",
        f"<b>{tab_titles[tab]}</b> — {filtered_total} ta (Sahifa {page}/{total_pages})",
        "",
    ]

    if not items:
        lines.append("<i>Bu bo'limda haydovchi yo'q.</i>")
    else:
        for idx, it in enumerate(items, start=start + 1):
            if it["is_online"] and not it["is_blocked"]:
                badge = "🟢⚡" if it["ws_live"] else "🟢"
            elif it["is_blocked"]:
                badge = "🚫"
            else:
                badge = "⚪"
            car_part = f" · {escape(it['car_number'])}" if it["car_number"] else ""
            ver_part = "" if it["is_verified"] else " <i>(tasdiqlanmagan)</i>"
            since_part = f" · 🕒 {_fmt_uz_short(it['online_since'])}" if (it["is_online"] and it["online_since"]) else ""
            lines.append(
                f"{idx}. {badge} <b>{escape(it['name'])}</b>{ver_part}\n"
                f"   📞 {escape(str(it['phone']))}{car_part} · 💰 {fmt(it['balance'])} so'm{since_part}"
            )

    def _btn(key: str, text_lbl: str) -> InlineKeyboardButton:
        prefix = "• " if tab == key else ""
        return InlineKeyboardButton(f"{prefix}{text_lbl}", callback_data=f"adm_onl:{key}:1")

    kb_rows = [
        [
            _btn("online", f"🟢 Onlayn ({presence['verified_online']})"),
            _btn("offline", f"⚪ Oflayn ({presence['verified_offline']})"),
        ],
        [
            _btn("offline_all", f"⚪ Barcha oflayn ({presence['all_offline']})"),
        ],
    ]

    nav_row = []
    if page > 1:
        nav_row.append(InlineKeyboardButton("◀️ Oldingi", callback_data=f"adm_onl:{tab}:{page - 1}"))
    nav_row.append(InlineKeyboardButton("🔄 Jonli yangilash", callback_data=f"adm_onl:{tab}:{page}"))
    if page < total_pages:
        nav_row.append(InlineKeyboardButton("Keyingi ▶️", callback_data=f"adm_onl:{tab}:{page + 1}"))
    kb_rows.append(nav_row)

    return "\n".join(lines).strip(), InlineKeyboardMarkup(kb_rows)


async def cmd_online_drivers(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Show exact live Online / Offline driver counts and paginated lists."""
    if not is_admin(update.effective_user.id):
        return

    text, markup = _render_live_drivers("online", 1)
    await update.effective_message.reply_text(text, parse_mode="HTML", reply_markup=markup)


# ============ /active_orders - Faol buyurtmalar ============
async def cmd_active_orders(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """List active orders (new/accepted)."""
    if not is_admin(update.effective_user.id):
        return

    with DbContext() as session:
        orders = session.query(Order).filter(
            Order.status.in_(["new", "accepted"])
        ).order_by(Order.created_at.desc()).limit(20).all()

    if not orders:
        await update.effective_message.reply_text("\u2705 Faol zakaslar yo'q")
        return

    text = f"\U0001f6d1 <b>FAOL ZAKASLAR ({len(orders)} ta)</b>\n\n"
    for o in orders:
        status_emoji = {"new": "\U0001f195", "accepted": "\u2705"}.get(o.status, "\U0001f7e1")
        created = o.created_at.strftime("%H:%M %d.%m") if o.created_at else "?"
        text += (
            f"{status_emoji} <b>#{o.id}</b> {escape(str(o.from_city or '-'))} \u2192 "
            f"{escape(str(o.to_city or '-'))}\n"
            f"   Status: {escape(str(o.status or '-'))} | {nt.price_text('uz', o.price)}\n"
            f"   \U0001f4c5 {created}\n\n"
        )

    await update.effective_message.reply_text(text, parse_mode="HTML")


# ============ /revenue - Daromad (komissiya) ============
async def cmd_revenue(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Show today's and this month's commission revenue."""
    if not is_admin(update.effective_user.id):
        return

    with DbContext() as session:
        # LOCAL day/month boundaries: with UTC ones the month total mis-assigned the
        # first five hours of the 1st, and "today" was shifted by five hours every day.
        today_start = local_day_start_utc()
        month_start = local_month_start_utc()

        # Read the immutable ledger rather than Order rows. Summing Order.commission gave
        # the GROSS figure, but what is actually taken from a driver is
        # commission - bonus_used, and the `status == "completed"` filter silently dropped
        # commission that WAS collected on accepted/in_progress orders and on orders the
        # driver cancelled. This now reconciles with the admin dashboard.
        def _collected(since):
            charged = session.query(
                func.coalesce(func.sum(BalanceTransaction.amount), 0)
            ).filter(
                BalanceTransaction.source == "order_commission",
                BalanceTransaction.created_at >= since,
            ).scalar() or 0
            refunded = session.query(
                func.coalesce(func.sum(BalanceTransaction.amount), 0)
            ).filter(
                BalanceTransaction.source.in_(("commission_refund", "bot_order_refund")),
                BalanceTransaction.created_at >= since,
            ).scalar() or 0
            # Passenger discounts on free-trial rides are paid straight to the driver's
            # balance instead of being taken off a commission, so they are a real cost that
            # no commission row reflects. Summing the credit together with its reversal
            # makes a cancelled-and-reversed order contribute 0. Credits are positive
            # (money reaching the driver), reversals negative.
            reimbursed = session.query(
                func.coalesce(func.sum(BalanceTransaction.amount), 0)
            ).filter(
                BalanceTransaction.source.in_(
                    (rewards.REIMBURSEMENT_SOURCE, rewards.REIMBURSEMENT_REVERSAL_SOURCE)
                ),
                BalanceTransaction.created_at >= since,
            ).scalar() or 0
            # Commission rows are negative (money leaving the driver), refunds positive.
            return max(0, int(-charged) - int(refunded) - int(reimbursed))

        today_revenue = _collected(today_start)
        month_revenue = _collected(month_start)

    await update.effective_message.reply_text(
        f"\U0001f4b0 <b>DAROMAD (Komissiya)</b>\n\n"
        f"\U0001f4c5 Bugun: <b>{fmt(int(today_revenue))} so'm</b>\n"
        f"\U0001f4c6 Bu oy: <b>{fmt(int(month_revenue))} so'm</b>",
        parse_mode="HTML",
    )


# ============ /top_drivers - Top haydovchilar ============
async def cmd_top_drivers(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Show top 10 drivers by total_orders."""
    if not is_admin(update.effective_user.id):
        return

    with DbContext() as session:
        drivers = session.query(Driver).order_by(
            Driver.total_orders.desc()
        ).limit(10).all()

    if not drivers:
        await update.effective_message.reply_text("Haydovchilar yo'q")
        return

    text = "\U0001f3c6 <b>TOP 10 HAYDOVCHILAR</b>\n\n"
    for i, d in enumerate(drivers, 1):
        text += (
            f"{i}. <b>{escape(d.first_name or 'Nomalum')}</b>\n"
            f"   \U0001f4de {escape(str(d.phone or '-'))}\n"
            f"   \U0001f697 {d.total_orders or 0} zakas | \u2b50 {d.rating or 5.0:.1f}\n\n"
        )

    await update.effective_message.reply_text(text, parse_mode="HTML")



# ============ /driver <id|phone> - Bitta haydovchining to'liq ma'lumoti ============
def _norm_phone_cmd(phone) -> str:
    digits = "".join(ch for ch in str(phone or "") if ch.isdigit())
    return ("+" + digits) if digits else ""


def _find_driver(session, identifier: str):
    """Find a driver by DB id, telegram_id, or phone (any format)."""
    ident = (identifier or "").strip()
    if not ident:
        return None
    if ident.isdigit():
        n = int(ident)
        d = session.query(Driver).filter_by(id=n).first()
        if d:
            return d
        d = session.query(Driver).filter_by(telegram_id=n).first()
        if d:
            return d
    target = _norm_phone_cmd(ident)
    if target:
        for d in session.query(Driver).all():
            dp = _norm_phone_cmd(d.phone)
            if dp == target or (len(target) >= 7 and dp.endswith(target.lstrip("+"))):
                return d
    return None



async def cmd_driver(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Show one driver's FULL info as text. Usage: /driver <id|telegram_id|phone>"""
    if not is_admin(update.effective_user.id):
        return

    args = context.args
    if not args:
        await update.effective_message.reply_text(
            "Foydalanish: <code>/driver ID_yoki_telefon</code>\n"
            "Masalan: <code>/driver 12</code> yoki <code>/driver +998901234567</code>",
            parse_mode="HTML",
        )
        return

    with DbContext() as session:
        d = _find_driver(session, args[0])
        if not d:
            await update.effective_message.reply_text(
                f"\u274c Haydovchi topilmadi: {args[0]}"
            )
            return

        sub = d.subscription_until.strftime("%Y-%m-%d") if d.subscription_until else "-"
        docs = []
        if d.license_file_id or d.license_photo_url:
            docs.append("guvohnoma")
        if d.tech_passport_file_id or d.tech_passport_url:
            docs.append("texpasport")
        if d.car_photo_file_id or d.car_photo_url:
            docs.append("mashina rasmi")
        docs_str = ", ".join(docs) if docs else "yo'q"

        text = (
            f"\U0001f468\u200d\u2708\ufe0f <b>HAYDOVCHI #{d.id}</b>\n\n"
            f"\U0001f464 Ism: <b>{escape(d.first_name or '-')} "
            f"{escape(d.last_name or '')}</b>\n"
            f"\U0001f194 JSHSHIR: <code>{escape(str(d.pinfl or '-'))}</code>\n"
            f"\U0001f4de Telefon: {escape(str(d.phone or '-'))}\n"
            f"\U0001f4f1 Telegram ID: <code>{d.telegram_id}</code>\n\n"
            f"\U0001f697 Mashina: {escape(str(d.car_model or '-'))} \u00b7 "
            f"{escape(str(d.car_number or '-'))}\n"
            f"\U0001f4c5 Yili: {escape(str(d.car_year or '-'))}\n"
            f"\U0001fa91 O'rindiqlar: {d.seats or 4}\n\n"
            f"\U0001f4b0 Balans: <b>{fmt(d.balance or 0)} so'm</b>\n"
            f"\u2b50 Reyting: {d.rating or 5.0:.1f} ({d.rating_count or 0})\n"
            f"\U0001f6d5 Zakaslar: {d.total_orders or 0}\n\n"
            f"\u2705 Tasdiqlangan: {'Ha' if d.is_verified else 'Yoq'}\n"
            f"\U0001f4c4 Hujjat yuborilgan: {'Ha' if d.documents_submitted else 'Yoq'} ({docs_str})\n"
            f"\U0001f7e2 Online: {'Ha' if d.is_online else 'Yoq'}\n"
            f"\U0001f6ab Bloklangan: {'Ha' if d.is_blocked else 'Yoq'}\n"
            f"\U0001f4c6 Obuna tugashi: {sub}\n"
        )
        tg_id = d.telegram_id

    kb = InlineKeyboardMarkup(
        [[InlineKeyboardButton("\U0001f4c4 PDF yuklab olish", callback_data=f"drvpdf_{tg_id}")]]
    )
    await update.effective_message.reply_text(text, parse_mode="HTML", reply_markup=kb)



# ============ /add_driver - Bot orqali haydovchi qo'shish ============
async def cmd_add_driver(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Create a pending driver row from the bot when app registration is difficult.

    Usage: /add_driver <phone> <first_name> [car_number] [car_model...]
    The driver must still upload complete evidence and receive separate approval.
    """
    if not is_admin(update.effective_user.id):
        return

    args = context.args
    if not args or len(args) < 2:
        await update.effective_message.reply_text(
            "Foydalanish:\n"
            "<code>/add_driver telefon Ism [mashina_raqami] [model...]</code>\n\n"
            "Masalan:\n"
            "<code>/add_driver +998901234567 Akmal 90A123BC Gentra</code>",
            parse_mode="HTML",
        )
        return

    phone = _norm_phone_cmd(args[0])
    if not phone or len(phone) < 9:
        await update.effective_message.reply_text("\u274c To'g'ri telefon raqam kerak")
        return

    first_name = args[1]
    car_number = args[2].upper() if len(args) >= 3 else None
    car_model = " ".join(args[3:]) if len(args) >= 4 else None

    with DbContext() as session:
        for existing in session.query(Driver).all():
            if _norm_phone_cmd(existing.phone) == phone:
                await update.effective_message.reply_text(
                    f"\u274c Bu telefon bilan haydovchi mavjud: "
                    f"{existing.first_name or '-'} (ID {existing.id})"
                )
                return

        # telegram_id is NOT NULL & unique; synthesize one from the phone digits.
        synth_tg = int(phone.lstrip("+") or "0")
        driver = Driver(
            telegram_id=synth_tg,
            phone=phone,
            first_name=first_name,
            car_number=car_number,
            car_model=car_model,
            documents_submitted=False,
            is_verified=False,
        )
        session.add(driver)
        session.flush()
        new_id = driver.id
        _audit_telegram_admin(
            session,
            update,
            "driver.create",
            target_type="driver",
            target_id=driver.id,
            details={"phone": phone, "is_verified": False},
        )

    await update.effective_message.reply_text(
        f"\u2705 <b>Haydovchi qo'shildi</b>\n\n"
        f"\U0001f464 {first_name}\n"
        f"\U0001f4de {phone}\n"
        f"\U0001f697 {car_model or '-'} \u00b7 {car_number or '-'}\n"
        f"\U0001f194 ID: <code>{new_id}</code>\n\n"
        f"Haydovchi ilovada hujjatlarni yuklashi va admin tasdig'ini kutishi kerak.",
        parse_mode="HTML",
    )
