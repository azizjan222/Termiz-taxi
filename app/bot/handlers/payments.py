"""Balance top-up: driver receipt flow + admin approval, and in-app payment approval.

Note: unlike the old code, approving an in-app payment no longer has to "keep the legacy
JSON balances in sync" — there is only the DB balance now, so that fragile dual-write is
gone entirely.
"""
import html
import logging
import re
from datetime import datetime

from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.ext import ContextTypes

from app import config
from app.admin.audit import add_actor_audit
from app.bot import keyboards as kb
from app.bot.access import is_admin, money
from app.bot.state import ADMIN_ID
from app.bot.store import store
from app.services.dynamic_settings import get_topup_card_number

logger = logging.getLogger("sarixgo.bot.payments")


def _audit_payment_admin(session, update: Update, action: str, payment, **details):
    """Attach a Telegram-admin payment event to the money transaction."""
    details.update({
        "telegram_update_id": update.update_id,
        "provider": payment.provider,
        "driver_id": payment.driver_id,
    })
    return add_actor_audit(
        session,
        actor=f"telegram:{update.effective_user.id}",
        action=action,
        target_type="payment",
        target_id=payment.id,
        details=details,
    )


async def cabinet_topup(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    if not get_topup_card_number():
        await query.message.reply_text(
            "To'lov kartasi hozircha sozlanmagan. Administratorga murojaat qiling."
        )
        return
    await query.message.reply_text("💰 Summani tanlang:", reply_markup=kb.topup_amounts())


async def select_amount(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    value = query.data.split("_")[-1]
    if value == "other":
        context.user_data["topup_step"] = "amount"
        await query.message.reply_text("✏️ Summani raqamda yozing (masalan: 35000)")
        return
    await _prompt_receipt(query.message, context, int(value))


async def handle_custom_amount(update: Update, context: ContextTypes.DEFAULT_TYPE):
    text = update.message.text
    if not text.isdigit():
        await update.message.reply_text("❗ Faqat raqam kiriting")
        return
    await _prompt_receipt(update.message, context, int(text))


async def _prompt_receipt(message, context, amount: int):
    card_number = get_topup_card_number()
    if not card_number:
        await message.reply_text("To'lov kartasi sozlanmagan.")
        return
    if amount < config.TOPUP_MIN_AMOUNT or amount > config.TOPUP_MAX_AMOUNT:
        await message.reply_text(
            f"Summa {money(config.TOPUP_MIN_AMOUNT)} dan "
            f"{money(config.TOPUP_MAX_AMOUNT)} so'mgacha bo'lishi kerak."
        )
        return
    context.user_data["topup_amount"] = amount
    context.user_data["topup_step"] = "receipt"
    formatted_card = " ".join(card_number[i:i + 4] for i in range(0, len(card_number), 4))
    await message.reply_text(
        f"Summa: <b>{money(amount)} so'm</b>\n\n"
        f"💳 Karta:\n<code>{formatted_card}</code>\n\n"
        "📸 To'lab, chekni yuboring.",
        parse_mode="HTML")


async def receive_receipt(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Persist a receipt as a pending payment before notifying the admin."""
    if context.user_data.get("topup_step") != "receipt":
        return
    uid = update.effective_user.id
    amount = int(context.user_data["topup_amount"])
    photo = update.message.photo[-1].file_id

    from app.database import get_session
    from app.models import Driver, Payment

    session = get_session()
    try:
        driver = session.query(Driver).filter_by(telegram_id=uid).first()
        if not driver:
            await update.message.reply_text("Haydovchi akkaunti topilmadi.")
            return
        existing = session.query(Payment).filter_by(
            provider="manual_bot", provider_transaction_id=photo
        ).first()
        if existing:
            await update.message.reply_text("Bu chek avval yuborilgan.")
            return
        payment = Payment(
            driver_id=driver.id,
            provider="manual_bot",
            provider_transaction_id=photo,
            amount=amount,
            photo_file_id=photo,
            status="pending",
        )
        session.add(payment)
        session.commit()
        session.refresh(payment)
        payment_id = payment.id
        first_bonus = not bool(driver.first_payment_bonus_granted)
    finally:
        session.close()

    bonus_note = "🎁 BIRINCHI TO'LOV!" if first_bonus else ""
    safe_first = html.escape(update.effective_user.first_name or "Haydovchi")
    caption = (
        f"🧾 <b>YANGI TO'LOV</b> {bonus_note}\n"
        f"👤 <a href='tg://user?id={uid}'>{safe_first}</a>\n"
        f"🆔 <code>{uid}</code>\n"
        f"📞 {html.escape(store.get_driver_phone(uid) or '')}\n"
        f"💰 So'ralgan summa: <b>{money(amount)} so'm</b>\n"
        f"🧷 Payment #{payment_id}"
    )
    buttons = InlineKeyboardMarkup([
        [InlineKeyboardButton(f"✅ {money(amount)} so'mni tasdiqlash", callback_data=f"topup_ok_{payment_id}")],
        [InlineKeyboardButton("✏️ Boshqa summa bilan tasdiqlash", callback_data=f"topup_edit_{payment_id}")],
        [InlineKeyboardButton("❌ Rad etish", callback_data=f"topup_no_{payment_id}")],
    ])
    try:
        await context.bot.send_photo(
            ADMIN_ID, photo=photo, caption=caption, reply_markup=buttons, parse_mode="HTML"
        )
    except Exception:
        # Atomically delete only while this request still owns the pending state. An
        # ambiguous Telegram timeout may race an admin callback, so never delete a row
        # that approval/rejection has already claimed.
        session = get_session()
        try:
            deleted = session.query(Payment).filter_by(
                id=payment_id, status="pending"
            ).delete(synchronize_session=False)
            session.commit()
        finally:
            session.close()
        logger.exception("Could not deliver payment %s to admin", payment_id)
        if deleted == 1:
            await update.message.reply_text(
                "Chek yuborilmadi. Keyinroq qayta urinib ko'ring."
            )
        else:
            await update.message.reply_text("To'lov allaqachon qayta ishlanmoqda.")
        return

    await update.message.reply_text("✅ Chek yuborildi. Tez orada to'ldiriladi.")
    context.user_data.pop("topup_step", None)
    context.user_data.pop("topup_amount", None)


async def approve_receipt(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Approve/reject a persisted manual-bot payment exactly once."""
    query = update.callback_query
    if not is_admin(update.effective_user.id):
        await query.answer("Faqat admin uchun", show_alert=True)
        return
    await query.answer()

    parts = query.data.split("_")
    if len(parts) != 3 or parts[1] not in {"ok", "no"}:
        await _safe_caption(query, "⚠️ Eski yoki noto'g'ri tasdiqlash tugmasi")
        return
    action = parts[1]
    try:
        payment_id = int(parts[2])
    except (TypeError, ValueError):
        return

    from app.api.payments import credit_driver_payment
    from app.database import get_session
    from app.models import Payment

    session = get_session()
    try:
        payment = session.query(Payment).filter_by(
            id=payment_id, provider="manual_bot"
        ).first()
        if not payment:
            await _safe_caption(query, f"⚠️ To'lov topilmadi (#{payment_id})")
            return
        if payment.status != "pending":
            await _safe_caption(query, f"ℹ️ Allaqachon: {payment.status}")
            return

        if action == "ok":
            credited = credit_driver_payment(session, payment)
            if not credited:
                await _safe_caption(query, "ℹ️ To'lov boshqa so'rovda qayta ishlangan")
                return
            amount, bonus, driver = credited
            _audit_payment_admin(
                session,
                update,
                "payment.approve",
                payment,
                amount=amount,
                bonus=bonus,
                balance_after=driver.balance if driver else None,
            )
            session.commit()
            total = amount + bonus
            extra = " (+50% BONUS)" if bonus else ""
            await _safe_caption(query, f"✅ TASDIQLANDI{extra}")
            if driver and driver.telegram_id:
                try:
                    await context.bot.send_message(
                        driver.telegram_id,
                        f"✅ Balansingizga {money(total)} so'm tushdi!{extra}",
                        parse_mode="HTML",
                    )
                except Exception:
                    pass
        else:
            claimed = session.query(Payment).filter_by(
                id=payment_id, provider="manual_bot", status="pending"
            ).update(
                {"status": "rejected", "processed_at": datetime.utcnow()},
                synchronize_session=False,
            )
            if claimed != 1:
                session.rollback()
                await _safe_caption(query, "ℹ️ To'lov boshqa so'rovda qayta ishlangan")
                return
            driver_id = payment.driver_id
            _audit_payment_admin(
                session,
                update,
                "payment.reject",
                payment,
                amount=payment.amount,
            )
            session.commit()
            await _safe_caption(query, "❌ RAD ETILDI")
            from app.models import Driver
            driver = session.query(Driver).filter_by(id=driver_id).first()
            if driver and driver.telegram_id:
                try:
                    await context.bot.send_message(
                        driver.telegram_id, "❌ To'lovingiz rad etildi."
                    )
                except Exception:
                    pass
    finally:
        session.close()


async def approve_app_topup(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Admin approval for IN-APP top-ups.

    Handles:
      - apppay_ok_<id>: approve requested amount
      - apppay_amt_<id>_<amount>: approve AI-detected receipt amount in 1 tap
      - apppay_no_<id>: reject
    """
    query = update.callback_query
    if not is_admin(update.effective_user.id):
        await query.answer("Faqat admin uchun", show_alert=True)
        return
    await query.answer()

    data = query.data or ""
    override_amount: int | None = None
    if data.startswith("apppay_amt_"):
        parts = data.split("_")
        if len(parts) != 4:
            await _safe_caption(query, "⚠️ Noto'g'ri tasdiqlash tugmasi")
            return
        try:
            payment_id = int(parts[2])
            override_amount = int(parts[3])
        except ValueError:
            return
        approve = True
    elif data.startswith("apppay_ok_") or data.startswith("apppay_no_"):
        approve = data.startswith("apppay_ok_")
        try:
            payment_id = int(data.rsplit("_", 1)[1])
        except (ValueError, IndexError):
            return
    else:
        return

    from app.api.payments import _notify_driver_topup_credited, credit_driver_payment
    from app.database import get_session
    from app.models import Payment
    from app.services.push import notify_balance_topup, send_push

    session = get_session()
    try:
        payment = session.query(Payment).filter_by(
            id=payment_id, provider="manual_app"
        ).first()
        if not payment:
            await _safe_caption(query, f"⚠️ To'lov topilmadi (#{payment_id})")
            return
        if payment.status != "pending":
            label = "✅ Tasdiqlangan" if payment.status == "approved" else "❌ Rad etilgan"
            await _safe_caption(query, f"ℹ️ Allaqachon: {label}")
            return

        if approve:
            requested_amount = int(payment.amount or 0)
            if override_amount is None and requested_amount < config.TOPUP_MIN_AMOUNT:
                await query.message.reply_text(
                    "⚠️ Chek summasi aniqlanmagan. Avval «✏️ Summani kiritib tasdiqlash» tugmasini bosing."
                )
                return
            credited = credit_driver_payment(session, payment, override_amount=override_amount)
            if not credited:
                await _safe_caption(query, "ℹ️ To'lov boshqa so'rovda qayta ishlangan yoki summa noto'g'ri")
                return
            amount, bonus, driver = credited
            drv_id = driver.id if driver else None
            _audit_payment_admin(
                session,
                update,
                "payment.approve",
                payment,
                amount=amount,
                requested_amount=requested_amount,
                bonus=bonus,
                balance_after=driver.balance if driver else None,
            )
            session.commit()
            if driver is not None:
                try:
                    await _notify_driver_topup_credited(driver, amount, bonus)
                except Exception:
                    pass
            try:
                if drv_id:
                    await notify_balance_topup(session, drv_id, amount, bonus)
            except Exception:
                pass
            extra = f" (+50% bonus: {money(bonus)} so'm)" if bonus else ""
            if (
                override_amount is not None
                and override_amount != requested_amount
                and requested_amount >= config.TOPUP_MIN_AMOUNT
            ):
                await _safe_caption(
                    query,
                    f"✅ Tasdiqlandi (tuzatildi: +{money(amount)} so'm{extra} — avval {money(requested_amount)} so'm so'ralgan)",
                )
            else:
                await _safe_caption(query, f"✅ Tasdiqlandi (+{money(amount)} so'm{extra})")
        else:
            drv_id = payment.driver_id
            claimed = session.query(Payment).filter_by(
                id=payment_id, provider="manual_app", status="pending"
            ).update(
                {
                    "status": "rejected",
                    "processed_at": datetime.utcnow(),
                    "receipt_sha256": None,
                },
                synchronize_session=False,
            )
            if claimed != 1:
                session.rollback()
                await _safe_caption(query, "ℹ️ To'lov boshqa so'rovda qayta ishlangan")
                return
            _audit_payment_admin(
                session,
                update,
                "payment.reject",
                payment,
                amount=payment.amount,
            )
            session.commit()
            try:
                if drv_id:
                    await send_push(
                        session, recipient_type="driver", recipient_id=drv_id,
                        title="❌ To'lov rad etildi",
                        body="To'lov skrinshotingiz admin tomonidan rad etildi.",
                        data={"type": "balance_topup_rejected", "payment_id": payment_id},
                        channel_id="balance")
            except Exception:
                pass
            await _safe_caption(query, "❌ Rad etildi")
    finally:
        session.close()


async def start_edit_payment_amount(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Prompt admin to enter the actual receipt amount for a pending manual payment."""
    query = update.callback_query
    if not is_admin(update.effective_user.id):
        await query.answer("Faqat admin uchun", show_alert=True)
        return

    data = query.data or ""
    if data.startswith("apppay_edit_"):
        provider = "manual_app"
    elif data.startswith("topup_edit_"):
        provider = "manual_bot"
    else:
        await query.answer("Noto'g'ri tugma", show_alert=True)
        return

    try:
        payment_id = int(data.rsplit("_", 1)[1])
    except (ValueError, IndexError):
        await query.answer("To'lov topilmadi", show_alert=True)
        return

    from app.database import get_session
    from app.models import Driver, Payment

    session = get_session()
    try:
        payment = session.query(Payment).filter_by(id=payment_id, provider=provider).first()
        if not payment:
            await query.answer("To'lov topilmadi", show_alert=True)
            return
        if payment.status != "pending":
            await query.answer(f"Allaqachon: {payment.status}", show_alert=True)
            return
        driver = session.query(Driver).filter_by(id=payment.driver_id).first()
        driver_name = html.escape((driver.first_name if driver else None) or "Haydovchi")
        requested_amount = int(payment.amount or 0)
    finally:
        session.close()

    await query.answer()
    context.user_data["admin_state"] = f"edit_payment:{provider}:{payment_id}"
    if query.message:
        context.user_data["edit_payment_caption_meta"] = {
            "chat_id": query.message.chat_id,
            "message_id": query.message.message_id,
            "caption": query.message.caption or "",
        }
    amount_hint = (
        f"Aniqlangan summa: <b>{money(requested_amount)} so'm</b>\n\n"
        if requested_amount >= config.TOPUP_MIN_AMOUNT
        else "Chek summasi avtomatik aniqlanmadi.\n\n"
    )
    await query.message.reply_text(
        f"✏️ <b>Payment #{payment_id}</b> ({driver_name})\n"
        f"{amount_hint}"
        "Chekda ko'rsatilgan aniq summani raqamda yuboring (masalan: <code>20000</code>).\n"
        "Bekor qilish uchun /start bosing.",
        parse_mode="HTML",
    )


async def handle_admin_edit_payment_amount(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Approve a pending manual payment using the exact receipt amount entered by admin."""
    if not is_admin(update.effective_user.id):
        return

    state = str(context.user_data.get("admin_state") or "")
    parts = state.split(":")
    if len(parts) != 3 or parts[0] != "edit_payment":
        context.user_data.pop("admin_state", None)
        context.user_data.pop("edit_payment_caption_meta", None)
        return

    provider = parts[1]
    try:
        payment_id = int(parts[2])
    except ValueError:
        context.user_data.pop("admin_state", None)
        context.user_data.pop("edit_payment_caption_meta", None)
        return

    raw_text = (update.message.text or "").strip()
    cleaned_digits = re.sub(r"[\s,_]", "", raw_text)
    if not cleaned_digits.isdigit():
        await update.message.reply_text(
            "❗ Faqat butun raqam kiriting (masalan: 20000) yoki bekor qilish uchun /start bosing."
        )
        return

    new_amount = int(cleaned_digits)
    if new_amount < config.TOPUP_MIN_AMOUNT or new_amount > config.TOPUP_MAX_AMOUNT:
        await update.message.reply_text(
            f"❗ Summa {money(config.TOPUP_MIN_AMOUNT)} dan "
            f"{money(config.TOPUP_MAX_AMOUNT)} so'mgacha bo'lishi kerak."
        )
        return

    from app.api.payments import _notify_driver_topup_credited, credit_driver_payment
    from app.database import get_session
    from app.models import Payment
    from app.services.push import notify_balance_topup

    session = get_session()
    try:
        payment = session.query(Payment).filter_by(id=payment_id, provider=provider).first()
        if not payment:
            context.user_data.pop("admin_state", None)
            context.user_data.pop("edit_payment_caption_meta", None)
            await update.message.reply_text(f"⚠️ To'lov topilmadi (#{payment_id}).")
            return
        if payment.status != "pending":
            context.user_data.pop("admin_state", None)
            context.user_data.pop("edit_payment_caption_meta", None)
            await update.message.reply_text(f"ℹ️ Payment #{payment_id} allaqachon: {payment.status}")
            return

        requested_amount = int(payment.amount or 0)
        credited = credit_driver_payment(session, payment, override_amount=new_amount)
        if not credited:
            context.user_data.pop("admin_state", None)
            context.user_data.pop("edit_payment_caption_meta", None)
            await update.message.reply_text("ℹ️ To'lov boshqa so'rovda qayta ishlangan.")
            return

        amount, bonus, driver = credited
        drv_id = driver.id if driver else None
        _audit_payment_admin(
            session,
            update,
            "payment.approve_adjusted",
            payment,
            amount=amount,
            requested_amount=requested_amount,
            bonus=bonus,
            balance_after=driver.balance if driver else None,
        )
        session.commit()

        # Notify driver over WebSocket + Push + Telegram (best-effort)
        if driver is not None:
            try:
                await _notify_driver_topup_credited(driver, amount, bonus)
            except Exception:
                pass
        if drv_id:
            try:
                await notify_balance_topup(session, drv_id, amount, bonus)
            except Exception:
                pass
        if provider == "manual_bot" and driver and driver.telegram_id:
            total = amount + bonus
            extra = " (+50% BONUS)" if bonus else ""
            try:
                await context.bot.send_message(
                    driver.telegram_id,
                    f"✅ Balansingizga {money(total)} so'm tushdi!{extra}",
                    parse_mode="HTML",
                )
            except Exception:
                pass

        # Update original receipt photo caption so the inline buttons are removed
        caption_meta = context.user_data.pop("edit_payment_caption_meta", None)
        context.user_data.pop("admin_state", None)
        extra_str = f" (+50% bonus: {money(bonus)} so'm)" if bonus else ""
        suffix = (
            f"✅ Tasdiqlandi (tuzatildi: +{money(amount)} so'm{extra_str} — avval {money(requested_amount)} so'm)"
            if requested_amount > 0 and amount != requested_amount
            else f"✅ Tasdiqlandi (+{money(amount)} so'm{extra_str})"
        )
        if isinstance(caption_meta, dict) and caption_meta.get("chat_id") and caption_meta.get("message_id"):
            try:
                old_cap = caption_meta.get("caption") or ""
                await context.bot.edit_message_caption(
                    chat_id=caption_meta["chat_id"],
                    message_id=caption_meta["message_id"],
                    caption=f"{old_cap}\n\n{suffix}",
                    parse_mode="HTML",
                )
            except Exception:
                pass

        bal_str = money(driver.balance or 0) if driver else "—"
        await update.message.reply_text(
            f"✅ <b>Payment #{payment_id} tasdiqlandi!</b>\n"
            f"💰 Qo'shildi: <b>+{money(amount)} so'm</b>{extra_str}\n"
            f"📊 Yangi balans: <b>{bal_str} so'm</b>",
            parse_mode="HTML",
        )
    finally:
        session.close()


async def _safe_caption(query, suffix: str):
    try:
        await query.edit_message_caption(
            caption=f"{query.message.caption}\n\n{suffix}", parse_mode="HTML")
    except Exception:
        pass
