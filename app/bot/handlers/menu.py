"""Top-level menu handlers: /start, admin panel entry, cabinet, guide, text router."""
import logging

from telegram import Update
from telegram.ext import ContextTypes

from app import config
from app.bot import keyboards as kb
from app.bot.access import check_access, is_admin, money
from app.bot.store import store

logger = logging.getLogger("sarixgo.bot.menu")

#: Where an invited passenger has to go to actually use the invite. The bonus lives in the
#: passenger app's wallet, so there is nothing for them to do inside the bot.
#: Now sourced from config so the store link has ONE definition — the admin "Saytlar" reply
#: shares it, and two hardcoded copies would drift the moment a listing URL changed.
PASSENGER_APP_URL = config.PASSENGER_APP_URL


async def _handle_referral_link(update: Update, telegram_id: int, raw_code: str) -> None:
    """Record a `?start=ref_CODE` invite and tell the invitee what happens next.

    The bot cannot link anything itself: ``User`` rows are created by the app's auth flow, and
    someone arriving from an invite link normally has no account yet. So the code is parked
    against their Telegram id and applied at signup (``app.services.referral.consume_pending``,
    called from ``app/api/auth.py``).

    Before this existed the bot ignored `ref_` entirely while the API happily generated links
    containing it — every shared invite silently did nothing.
    """
    from app.database import get_session
    from app.models import User
    from app.services.referral import normalize_code, remember_pending

    code = normalize_code(raw_code)
    session = get_session()
    try:
        # Validate now rather than at signup. A typo'd or expired link should say so while the
        # person is still looking at it, not fail invisibly days later.
        referrer = (
            session.query(User).filter_by(referral_code=code).first() if code else None
        )
        if not referrer:
            await update.message.reply_text(
                "❌ <b>Havola yaroqsiz</b>\n\n"
                "Taklif kodi topilmadi. Do'stingizdan havolani qayta so'rang.",
                parse_mode="HTML", reply_markup=kb.main_menu())
            return

        # Their own link: harmless, but saying so is clearer than silently accepting it and
        # dropping the code at signup.
        if referrer.telegram_id and referrer.telegram_id == telegram_id:
            await update.message.reply_text(
                "🙂 Bu sizning o'z taklif havolangiz. Uni do'stlaringizga yuboring.",
                parse_mode="HTML", reply_markup=kb.main_menu())
            return

        remember_pending(session, telegram_id, code)
        session.commit()
        logger.info("Pending referral stored: telegram_id=%s code=%s", telegram_id, code)
    except Exception:
        session.rollback()
        logger.exception("Failed to store pending referral for %s", telegram_id)
        await update.message.reply_text(
            "❌ Xatolik yuz berdi. Birozdan so'ng qayta urinib ko'ring.",
            reply_markup=kb.main_menu())
        return
    finally:
        session.close()

    name = referrer.first_name or "Do'stingiz"
    await update.message.reply_text(
        f"🎁 <b>Taklif qabul qilindi!</b>\n\n"
        f"{name} sizni Sarix Go ga taklif qildi.\n\n"
        f"Bonusni olish uchun:\n"
        f"1. Sarix Go ilovasini o'rnating\n"
        f"2. Shu Telegram akkauntingiz bilan ro'yxatdan o'ting\n"
        f"3. Birinchi safaringizni tugatganingizdan keyin bonus hisobingizga tushadi\n\n"
        f"📱 {PASSENGER_APP_URL}",
        parse_mode="HTML", reply_markup=kb.main_menu())


async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not await check_access(update, context):
        return
    context.user_data.pop("admin_state", None)
    context.user_data.pop("edit_payment_caption_meta", None)

    text = update.message.text
    user_id = update.effective_user.id

    # Deep-link parameters: /start <param>
    if text and len(text.split()) > 1:
        param = text.split()[1]
        if param.startswith("auth_"):
            context.user_data["tg_auth_token"] = param[len("auth_"):]
            await update.message.reply_text(
                "🔐 <b>Ilovaga kirish</b>\n\n"
                "Ilovaga kirish uchun telefon raqamingizni ulashing. "
                "Quyidagi tugmani bosing 👇",
                parse_mode="HTML", reply_markup=kb.share_contact_login())
            return
        if param.startswith("ref_"):
            await _handle_referral_link(update, user_id, param[len("ref_"):])
            return
        if param.startswith("apporder_") or param.startswith("olish_"):
            from telegram import InlineKeyboardButton, InlineKeyboardMarkup
            buttons = []
            if config.DRIVER_APP_URL:
                buttons.append([
                    InlineKeyboardButton(
                        "📲 Sarix Driver ilovasida qabul qilish",
                        url=config.DRIVER_APP_URL,
                    )
                ])
            await update.message.reply_text(
                "🚖 <b>Zakaslarni qabul qilish Sarix Driver ilovasi orqali amalga oshiriladi!</b>\n\n"
                "Mijoz telefon raqamini ko'rish va zakasni qabul qilish uchun "
                "<b>Sarix Driver</b> ilovasiga kiring.\n"
                "🎁 Yangi haydovchilarga <b>30 kun komissiya 0% (bepul)</b>!",
                parse_mode="HTML",
                reply_markup=InlineKeyboardMarkup(buttons) if buttons else kb.main_menu(),
            )
            return

        if param == "driver":
            from app.bot.handlers.driver_registration import send_driver_app_redirect
            await send_driver_app_redirect(update, context)
            return
        if param == "order":
            from telegram import InlineKeyboardButton, InlineKeyboardMarkup, WebAppInfo
            buttons = []
            if config.WEBAPP_URL:
                buttons.append([
                    InlineKeyboardButton(
                        "🚀 Telegram ichida buyurtma berish",
                        web_app=WebAppInfo(url=config.WEBAPP_URL),
                    )
                ])
            if config.PASSENGER_APP_URL:
                buttons.append([InlineKeyboardButton("📱 Sarix Go ilovasini yuklash", url=config.PASSENGER_APP_URL)])
            await update.message.reply_text(
                "🚕 <b>Sarix Go — Yo'lovchilar uchun qulay ilova!</b>\n\n"
                "✅ Telegram ichidan chiqmasdan 1 bosishda buyurtma bering (Mini App)\n"
                "✅ «Salonda ayol bor», «Old o'rindiq», «Konditsioner» yoki «Pochta»ni tanlang\n"
                "🎁 Har safardan bonus yig'ing!\n\n"
                "Mini App’ni oching yoki ilovani yuklab oling 👇",
                parse_mode="HTML",
                reply_markup=InlineKeyboardMarkup(buttons) if buttons else kb.main_menu(),
            )
            return

    await update.message.reply_text(
        "Assalomu alaykum! 🚕 <b>Termiz — Sariosiyo — Denov — Uzun</b> taksi xizmatiga xush kelibsiz.\n\n"
        "🚀 Endi <b>«Sarix Go Mini App»</b> orqali Telegram ichidan chiqmasdan zamonaviy ilovadek buyurtma berishingiz mumkin!\n\n"
        "Kerakli bo'limni tanlang:",
        parse_mode="HTML",
        reply_markup=kb.main_menu())


async def admin_panel(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_admin(update.effective_user.id):
        return
    await update.message.reply_text(
        "👑 <b>Admin Paneli</b>\n\n"
        "🛡 Zamonaviy jonli boshqaruv (cheklar, to'lovlar, online/offline haydovchilar, zakaslar) uchun "
        "<b>«Admin Mini App»</b> tugmasini bosing.",
        parse_mode="HTML",
        reply_markup=kb.admin_menu())


async def cabinet(update: Update, context: ContextTypes.DEFAULT_TYPE):
    uid = update.effective_user.id
    if not store.is_driver(uid):
        from app.bot.handlers.driver_registration import send_driver_app_redirect
        await send_driver_app_redirect(update, context)
        return
    balance = store.get_balance(uid)
    phone = store.get_driver_phone(uid) or ""
    text = f"💳 <b>KABINET</b>\n\n📞 {phone}\n💰 Balans: <b>{money(balance)} so'm</b>"
    await update.message.reply_text(
        text, reply_markup=kb.cabinet_topup_button(), parse_mode="HTML")


async def show_guide(update: Update, context: ContextTypes.DEFAULT_TYPE):
    from telegram import InlineKeyboardButton, InlineKeyboardMarkup
    rows = []
    if config.PASSENGER_APP_URL:
        rows.append([InlineKeyboardButton("📱 Yo'lovchi ilovasi (Sarix Go)", url=config.PASSENGER_APP_URL)])
    if config.DRIVER_APP_URL:
        rows.append([InlineKeyboardButton("🚖 Haydovchi ilovasi (Sarix Driver)", url=config.DRIVER_APP_URL)])
    await update.message.reply_text(
        "📚 <b>YO'RIQNOMA — SARIX GO & SARIX DRIVER</b>\n\n"
        "👤 <b>Yo'lovchilar uchun:</b>\n"
        "🔸 Botdagi «🚕 Taksi buyurtma qilish» tugmasini bosing yoki <b>Sarix Go</b> ilovasidan buyurtma bering.\n"
        "🔸 Buyurtmangiz darhol online haydovchilarga va guruhga yuboriladi.\n\n"
        "👨‍✈️ <b>Haydovchilar uchun:</b>\n"
        "🔸 <b>Sarix Driver</b> ilovasini yuklab olib, hujjatlaringizni ilova ichida yuboring.\n"
        "🔸 🎁 Yangi haydovchilarga <b>30 kun komissiya 0% (bepul sinov davri)</b>!\n"
        "🔸 Zakaslarni bevosita <b>Sarix Driver</b> ilovasi orqali qabul qiling.\n"
        "🔸 Hisobni to'ldirish: «💳 Kabinet (Balans)» → «💰 Hisobni to'ldirish».",
        parse_mode="HTML",
        reply_markup=InlineKeyboardMarkup(rows) if rows else None,
    )


async def text_router(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Route free-text messages that are not part of a conversation."""
    if not await check_access(update, context):
        return
    text = update.message.text
    uid = update.effective_user.id

    if text in {kb.BTN_BECOME_DRIVER, kb.BTN_CABINET, kb.BTN_GUIDE, kb.BTN_CANCEL}:
        context.user_data.pop("topup_step", None)
        context.user_data.pop("topup_amount", None)

    if text == kb.BTN_BECOME_DRIVER:
        from app.bot.handlers.driver_registration import send_driver_app_redirect
        await send_driver_app_redirect(update, context)
        return
    if text == kb.BTN_CABINET:
        await cabinet(update, context)
        return
    if text == kb.BTN_GUIDE:
        await show_guide(update, context)
        return
    if text == kb.BTN_CANCEL:
        await update.message.reply_text("❌ Bekor qilindi.", reply_markup=kb.main_menu())
        return

    # Custom top-up amount step (non-admin).
    if context.user_data.get("topup_step") == "amount" and not is_admin(uid):
        from app.bot.handlers.payments import handle_custom_amount
        await handle_custom_amount(update, context)
        return

    # Everything below is admin-only.
    if is_admin(uid):
        from app.bot.handlers.admin_actions import handle_admin_text
        await handle_admin_text(update, context)

