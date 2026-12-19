"""App → bot notifications (registered as callbacks on the API app).

These let the mobile app tell the bot to post into the drivers group or notify the admin.
"""
import asyncio
import logging
import time
from collections import Counter
from html import escape

from telegram import Bot, ChatPermissions, InlineKeyboardButton, InlineKeyboardMarkup
from telegram.error import Forbidden, RetryAfter

from app import config
from app.bot.state import ADMIN_ID, BOT_TOKEN

logger = logging.getLogger("sarixgo.bot.notifications")


async def notify_admin_new_driver(bot, telegram_id: int, phone: str, data: dict):
    # Escape the driver-supplied fields: unescaped "<" or "&" makes Telegram reject the
    # message, and the send below only logs the failure -- so the admin would never learn
    # a new driver had registered while the driver was told registration succeeded.
    caption = (
        "🆕 <b>Yangi haydovchi ro'yxatdan o'tdi</b>\n\n"
        f"👤 {escape(str(data.get('first_name', '') or ''))} "
        f"{escape(str(data.get('last_name', '') or ''))}\n"
        f"🆔 JSHSHIR: <code>{escape(str(data.get('pinfl', '') or ''))}</code>\n"
        f"📞 {escape(str(phone or ''))}\n"
        f"🚗 {escape(str(data.get('car_model', '') or ''))} · "
        f"{escape(str(data.get('car_number', '') or ''))} · "
        f"{escape(str(data.get('car_year', '') or ''))}\n"
        f"TG ID: <code>{telegram_id}</code>"
    )
    keyboard = InlineKeyboardMarkup(
        [[InlineKeyboardButton("📄 PDF yuklab olish", callback_data=f"drvpdf_{telegram_id}")]])
    try:
        await bot.send_message(ADMIN_ID, caption, parse_mode="HTML", reply_markup=keyboard)
    except Exception as e:
        logger.error("Admin new-driver notify error: %s", e)


async def notify_admin_driver_documents(
    bot,
    *,
    driver_id: int,
    telegram_id: int | None,
    phone: str | None,
    data: dict,
):
    """Tell the admin a driver has finished uploading documents and needs reviewing.

    Distinct from :func:`notify_admin_new_driver`, which fires when a driver REGISTERS in
    the bot — at that point no documents exist yet. Nothing announced the moment they
    actually arrived, so a driver could sit waiting for approval indefinitely while the
    admin had no idea there was anything to look at.

    The message carries a link into the web panel rather than the documents themselves:
    the images are identity documents, and the panel endpoint that serves them is
    authenticated and sends ``Cache-Control: private, no-store`` — pushing them into a chat
    would copy them into Telegram's storage instead. The PINFL is likewise not included.
    """
    if not ADMIN_ID:
        return

    # Escape every driver-supplied field: an unescaped "<" or "&" makes Telegram reject the
    # whole message, and the send below only logs — so the admin would silently never hear
    # that documents were waiting, which is the exact failure this function exists to fix.
    text = (
        "🆕 <b>Yangi haydovchi qo'shildi</b>\n"
        "📎 Hujjatlar yuborildi — tekshirish kerak\n\n"
        f"👤 {escape(str(data.get('first_name', '') or ''))} "
        f"{escape(str(data.get('last_name', '') or ''))}\n"
        f"📞 {escape(str(phone or ''))}\n"
        f"🚗 {escape(str(data.get('car_model', '') or ''))} · "
        f"{escape(str(data.get('car_number', '') or ''))} · "
        f"{escape(str(data.get('car_year', '') or ''))}\n"
        f"🆔 Panelda ID: <code>{int(driver_id)}</code>"
    )

    buttons = [
        [
            InlineKeyboardButton(
                "✅ Tasdiqlash", callback_data=f"drvdoc_ok_{int(driver_id)}"
            ),
            InlineKeyboardButton(
                "❌ Rad etish", callback_data=f"drvdoc_no_{int(driver_id)}"
            ),
        ]
    ]
    panel_url = config.ADMIN_PANEL_URL
    if panel_url:
        # Straight to the drivers list, where the pending review queue appears at the top.
        buttons.append([InlineKeyboardButton("🔍 Panelda tekshirish", url=f"{panel_url}drivers")])
    if telegram_id:
        buttons.append(
            [InlineKeyboardButton("📄 PDF yuklab olish", callback_data=f"drvpdf_{telegram_id}")]
        )

    try:
        await bot.send_message(
            ADMIN_ID,
            text,
            parse_mode="HTML",
            reply_markup=InlineKeyboardMarkup(buttons) if buttons else None,
        )
    except Exception as e:
        logger.error("Admin driver-documents notify error: %s", e)


async def notify_admin_new_passenger(
    bot=None,
    *,
    name: str = "",
    phone: str = "",
    source: str = "app",
    user_id: int | None = None,
    telegram_id: int | None = None,
) -> None:
    """Send a live notification to ADMIN_ID when a new passenger registers."""
    if not ADMIN_ID:
        return
    own_bot = False
    if bot is None:
        if not BOT_TOKEN:
            return
        bot = Bot(token=BOT_TOKEN)
        own_bot = True

    source_label = "Sarix Go ilovasi" if source == "app" else "Telegram bot"
    lines = [
        "🆕 👤 <b>Yangi yo'lovchi ro'yxatdan o'tdi!</b>",
        "",
        f"👤 Ism: <b>{escape(str(name or 'Nomalum'))}</b>",
    ]
    if phone:
        lines.append(f"📞 Tel: <code>{escape(str(phone))}</code>")
    if user_id:
        lines.append(f"🆔 Ilova ID: <code>{user_id}</code>")
    if telegram_id:
        lines.append(f"💬 Telegram ID: <code>{telegram_id}</code>")
    lines.append(f"📲 Manba: <b>{source_label}</b>")

    try:
        if own_bot:
            await bot.initialize()
        await bot.send_message(chat_id=ADMIN_ID, text="\n".join(lines), parse_mode="HTML")
    except Exception as e:
        logger.error("Failed to notify admin about new passenger: %s", e)
    finally:
        if own_bot:
            try:
                await bot.shutdown()
            except Exception:
                pass


async def notify_admin_new_app_order(bot, order, eligible_drivers_count: int = 0) -> None:
    """Send a live notification to ADMIN_ID when a new order is placed in the Sarix Go app."""
    if not ADMIN_ID:
        return
    from app.services import notify_i18n as nt

    own_bot = False
    if bot is None:
        if not BOT_TOKEN:
            return
        bot = Bot(token=BOT_TOKEN)
        own_bot = True

    service_type = getattr(order, "service_type", "taxi") or "taxi"
    if service_type == "parcel":
        service_label = "📦 Pochta (posilka)"
    elif service_type == "full_car":
        service_label = "🚗 Bo'sh mashina (salon to'liq)"
    else:
        service_label = f"🚕 Taksi ({getattr(order, 'person_count', 1) or 1} kishi)"

    price_str = nt.price_text("uz", getattr(order, "price", 0))
    text = (
        f"🆕 🚕 <b>Yangi zakas #{order.id} (Sarix Go ilovasi)</b>\n\n"
        f"👤 Yo'lovchi: <b>{escape(str(getattr(order, 'passenger_name', '') or '—'))}</b>\n"
        f"📞 Tel: <code>{escape(str(getattr(order, 'passenger_phone', '') or '—'))}</code>\n"
        f"📍 Yo'nalish: <b>{escape(str(getattr(order, 'from_city', '') or '—'))} ➔ "
        f"{escape(str(getattr(order, 'to_city', '') or '—'))}</b>\n"
        f"👥 Xizmat: <b>{service_label}</b>\n"
        f"⏰ Vaqt: <b>{escape(str(getattr(order, 'departure_time', '') or 'Hozir'))}</b>\n"
        f"💰 Narxi: <b>{price_str}</b>\n"
        f"📡 Online haydovchilarga ({eligible_drivers_count} ta) va guruhga yuborildi."
    )
    try:
        if own_bot:
            await bot.initialize()
        await bot.send_message(chat_id=ADMIN_ID, text=text, parse_mode="HTML")
    except Exception as e:
        logger.error("Failed to notify admin about new app order #%s: %s", getattr(order, "id", "?"), e)
    finally:
        if own_bot:
            try:
                await bot.shutdown()
            except Exception:
                pass


async def notify_admin_order_cancelled(
    driver_telegram_id=None,
    order_id: int = 0,
    refunded: bool = False,
    *,
    cancelled_by: str = "passenger",
    reason: str = "",
    offer_refund_buttons: bool = False,
    urgent_fraud: bool = False,
    bot=None,
):
    """Notify ADMIN_ID in real time whenever any order is cancelled or expires."""
    if not ADMIN_ID:
        return
    from app.database import get_session
    from app.models import Driver, Order

    from_city = to_city = passenger_name = passenger_phone = driver_label = source = None
    stored_reason = ""
    commission_collected = False
    commission_amount = 0
    has_driver = False
    session = get_session()
    try:
        order = session.query(Order).filter_by(id=order_id).first()
        if order:
            from_city = order.from_city
            to_city = order.to_city
            passenger_name = order.passenger_name
            passenger_phone = order.passenger_phone
            source = order.source or "app"
            stored_reason = order.cancel_reason or ""
            commission_collected = bool(order.commission_collected)
            commission_amount = int(order.commission or 0)
            has_driver = bool(order.driver_id)
            if not driver_telegram_id and order.driver_telegram_id:
                driver_telegram_id = order.driver_telegram_id
            if not cancelled_by and order.cancelled_by:
                cancelled_by = order.cancelled_by
        if driver_telegram_id:
            drv = session.query(Driver).filter_by(telegram_id=driver_telegram_id).first()
            if drv:
                name = " ".join(p for p in [drv.first_name, drv.last_name] if p) or "—"
                driver_label = f"{name} ({drv.phone or '—'})"
    except Exception as e:
        logger.error("Cancel-notify context lookup failed: %s", e)
    finally:
        session.close()

    if urgent_fraud:
        header = "🚨 <b>DIQQAT: Yo'lovchi «Haydovchi bekor qilishni so'radi» deb belgiladi!</b>"
    elif cancelled_by == "driver":
        header = "🚫 <b>Haydovchi zakasni bekor qildi (Otkaz)</b>"
    elif cancelled_by in ("system", "expired"):
        header = "⌛ <b>Zakas vaqti tugadi (Otkaz — haydovchi topilmadi)</b>"
    else:
        header = "🚫 <b>Yo'lovchi zakasni bekor qildi (Otkaz)</b>"

    source_tag = "Telegram bot" if source == "bot" else "Sarix Go ilovasi"
    lines = [
        header,
        f"🧷 Zakas: <b>#{int(order_id)}</b> <i>({source_tag})</i>",
    ]
    if from_city or to_city:
        lines.append(f"📍 Yo'nalish: <b>{escape(str(from_city or '—'))} ➔ {escape(str(to_city or '—'))}</b>")
    if passenger_name or passenger_phone:
        pax_str = escape(str(passenger_name or "—"))
        if passenger_phone:
            pax_str += f" (<code>{escape(str(passenger_phone))}</code>)"
        lines.append(f"👤 Yo'lovchi: {pax_str}")
    if driver_label:
        lines.append(f"🚖 Haydovchi: {escape(driver_label)}")
    elif driver_telegram_id:
        lines.append(f"🚖 Haydovchi ID: <code>{driver_telegram_id}</code>")

    effective_reason = (reason or stored_reason or "").strip()
    if effective_reason:
        lines.append(f"📝 Sabab: <i>{escape(effective_reason[:140])}</i>")

    if refunded:
        lines.append("💰 Komissiya haydovchiga qaytarildi.")
    elif offer_refund_buttons and commission_collected and has_driver:
        amt_str = f"{commission_amount:,}".replace(",", " ")
        lines.append(
            f"🔒 Komissiya (<b>{amt_str} so'm</b>) ushlab qolindi — "
            "qaytarish kerak bo'lsa pastdagi tugmani bosing:"
        )

    reply_markup = None
    if offer_refund_buttons and commission_collected and has_driver and not refunded:
        reply_markup = InlineKeyboardMarkup([[
            InlineKeyboardButton(
                "💰 Komissiyani qaytarish",
                callback_data=f"ordref_ok_{int(order_id)}",
            ),
            InlineKeyboardButton(
                "❌ Qaytarilmasin",
                callback_data=f"ordref_no_{int(order_id)}",
            ),
        ]])

    own_bot = False
    if bot is None:
        if not BOT_TOKEN:
            return
        bot = Bot(token=BOT_TOKEN)
        own_bot = True
    try:
        if own_bot:
            await bot.initialize()
        await bot.send_message(
            chat_id=ADMIN_ID,
            text="\n".join(lines),
            parse_mode="HTML",
            reply_markup=reply_markup,
        )
    except Exception as e:
        logger.error("Failed to notify admin about cancel: %s", e)
    finally:
        if own_bot:
            try:
                await bot.shutdown()
            except Exception:
                pass


async def broadcast_telegram(chat_ids, text: str, *, rate: int = 25) -> dict:
    """Send one plain-text message to many Telegram chats.

    Used as the FALLBACK for the admin broadcast. Push can only reach someone who has
    opened the mobile app while logged in on a real device, so drivers and passengers who
    joined through the bot have no push token at all and a push-only broadcast reached
    literally nobody. Every driver has a ``telegram_id`` (the column is NOT NULL), so the
    bot can always get the message through.

    ``rate`` caps how many messages are started per second (Telegram's limit is ~30/s).

    Returns ``{"sent", "failed", "errors": {reason: count}, "sent_ids": [...]}``.

    Sent as plain text on purpose: the admin types this message freely, and an unescaped
    "<" or "&" would make Telegram reject an HTML-parsed message for every recipient.
    """
    ids = [int(c) for c in dict.fromkeys(chat_ids) if c]  # de-duplicate, keep order
    # `sent_ids` lets the caller attribute deliveries back to specific recipients, so a
    # person who is both a driver and a passenger isn't reported as unreached.
    result = {"sent": 0, "failed": 0, "errors": {}, "sent_ids": []}
    if not ids or not text.strip() or not BOT_TOKEN:
        if ids and not BOT_TOKEN:
            result["failed"] = len(ids)
            result["errors"] = {"BOT_TOKEN sozlanmagan": len(ids)}
        return result

    failures = Counter()
    bot = Bot(token=BOT_TOKEN)

    async def _send_one(chat_id):
        """Deliver to one chat. Returns (chat_id_or_None, error_or_None)."""
        try:
            await bot.send_message(chat_id=chat_id, text=text)
            return chat_id, None
        except Forbidden:
            # User blocked the bot or never started it — expected, not a bug.
            return None, "Bot bloklangan / start bosilmagan"
        except RetryAfter as e:
            # Respect the exact backoff Telegram asks for, then retry this chat once.
            await asyncio.sleep(float(getattr(e, "retry_after", 1)) + 0.5)
            try:
                await bot.send_message(chat_id=chat_id, text=text)
                return chat_id, None
            except Exception as e2:
                return None, str(e2)[:120] or "Unknown"
        except Exception as e:
            return None, str(e)[:120] or "Unknown"

    try:
        await bot.initialize()
        # Telegram allows roughly 30 messages/second to distinct chats. Send each block
        # concurrently but start at most one block per second: sending strictly one at a
        # time is latency-bound (~10/s), which turns a few thousand recipients into a
        # multi-minute request the admin's browser gives up on.
        for start in range(0, len(ids), rate):
            block = ids[start:start + rate]
            began = time.monotonic()
            for chat_id, error in await asyncio.gather(*(_send_one(c) for c in block)):
                if error is None:
                    result["sent"] += 1
                    result["sent_ids"].append(chat_id)
                else:
                    result["failed"] += 1
                    failures[error] += 1
            if start + rate < len(ids):
                spent = time.monotonic() - began
                if spent < 1.0:
                    await asyncio.sleep(1.0 - spent)
    except Exception as e:
        logger.error("Telegram broadcast could not start: %s", e)
        remaining = len(ids) - result["sent"] - result["failed"]
        if remaining > 0:
            result["failed"] += remaining
            failures[str(e)[:120] or "Unknown"] += remaining
    finally:
        try:
            await bot.shutdown()
        except Exception:
            pass

    result["errors"] = dict(failures)
    logger.info(
        "Telegram broadcast: %d sent, %d failed (of %d chats)",
        result["sent"], result["failed"], len(ids),
    )
    return result


def mask_phone_for_group(phone: str | None) -> str:
    """Mask a phone number for public group display (e.g. '+998 90 *** ** **')."""
    digits = "".join(ch for ch in (phone or "") if ch.isdigit())
    if len(digits) >= 9:
        tail9 = digits[-9:]
        prefix2 = tail9[:2]
        return f"+998 {prefix2} *** ** **"
    return "+998 9* *** ** **"


def format_group_order_vitrina(order) -> tuple[str, InlineKeyboardMarkup]:
    """Build the HTML text and inline buttons for posting a new order into the Telegram group."""
    from app.services import notify_i18n as nt

    service_type = getattr(order, "service_type", "taxi") or "taxi"
    if service_type == "parcel":
        header_icon = "📦"
        service_label = "Pochta (posilka)"
    elif service_type == "full_car":
        header_icon = "🚗"
        service_label = "Bo'sh mashina (salon to'liq)"
    else:
        header_icon = "🚕"
        person_count = int(getattr(order, "person_count", 1) or 1)
        service_label = f"{person_count} kishi"

    from_city = escape(str(getattr(order, "from_city", "") or "—"))
    to_city = escape(str(getattr(order, "to_city", "") or "—"))
    dep_time = escape(str(getattr(order, "departure_time", "") or "Hozir"))
    price_str = nt.price_text("uz", getattr(order, "price", 0))
    masked_phone = mask_phone_for_group(getattr(order, "passenger_phone", None))

    badges: list[str] = []
    if getattr(order, "female_only", False) or int(getattr(order, "female_count", 0) or 0) > 0:
        badges.append("👩 Ayol yo'lovchi bor")
    if getattr(order, "front_seat", False) and service_type != "parcel":
        badges.append("💺 Old o'rindiq")
    if getattr(order, "has_roof_rack", False):
        badges.append("🧳 Yukxona (bagaj) kerak")
    pickup_type = getattr(order, "pickup_type", None)
    if pickup_type == "pitak":
        badges.append("🅿️ Pitakdan chiqadi")
    elif pickup_type == "door":
        badges.append("🏠 Uy oldidan olish")

    lines = [
        f"{header_icon} <b>YANGI ZAKAS #{order.id}</b>",
        "",
        f"📍 <b>Yo'nalish:</b> {from_city} ➔ {to_city}",
        f"👥 <b>Buyurtma:</b> {service_label}",
        f"⏰ <b>Vaqt:</b> {dep_time}",
        f"💰 <b>Narxi:</b> {price_str}",
    ]
    if badges:
        lines.append("✨ <b>Qo'shimcha:</b> " + " · ".join(badges))
    landmark = getattr(order, "landmark", None)
    if landmark:
        lines.append(f"🧭 <b>Mo'ljal:</b> {escape(str(landmark))}")
    if getattr(order, "from_lat", None) is not None and getattr(order, "from_lon", None) is not None:
        lines.append("📌 <b>Lokatsiya:</b> biriktirilgan <i>(Sarix Driver ilovasida xaritada ochiladi)</i>")
    lines.extend([
        f"📞 <b>Telefon:</b> <code>{masked_phone}</code> <i>(ilovada qabul qilganda ochiladi)</i>",
        "",
        "📲 <i>Zakasni qabul qilish va mijoz raqamini ko'rish uchun <b>Sarix Driver</b> ilovasiga kiring "
        "(Yangi haydovchilarga <b>30 kun komissiya 0%</b>!):</i>",
        "🔒 <i>Zakas qabul qilinmaguncha guruhga yozish vaqtincha yopilgan.</i>",
    ])

    bot_username = (getattr(config, "BOT_USERNAME", "") or "termizsariosiyotaxi_bot").lstrip("@")
    # Smart deep-link URL: opens Sarix Driver directly to the order if installed,
    # or shows the Sarix Driver install page (Google Play) if not installed.
    if config.PUBLIC_BASE_URL:
        driver_order_url = f"{config.PUBLIC_BASE_URL}/go/driver-order/{order.id}"
    else:
        driver_order_url = config.DRIVER_APP_URL or f"https://t.me/{bot_username}?start=driver"

    rows = [
        [InlineKeyboardButton(f"🚖 Ilova orqali qabul qilish (#{order.id})", url=driver_order_url)],
    ]
    second_row = []
    if config.PASSENGER_APP_URL:
        second_row.append(InlineKeyboardButton("📱 Yo'lovchi ilovasi (Sarix Go)", url=config.PASSENGER_APP_URL))
    second_row.append(InlineKeyboardButton("🚕 Botda zakas berish", url=f"https://t.me/{bot_username}?start=order"))
    rows.append(second_row)

    return "\n".join(lines), InlineKeyboardMarkup(rows)


_GROUP_ORDER_MSGS_KEY = "group_order_msgs"


_GROUP_PRESERVED_PERMISSION_FIELDS = (
    "can_send_audios",
    "can_send_documents",
    "can_send_photos",
    "can_send_videos",
    "can_send_video_notes",
    "can_send_voice_notes",
    "can_send_polls",
    "can_send_other_messages",
    "can_add_web_page_previews",
    "can_change_info",
    "can_pin_messages",
    "can_manage_topics",
)

_last_group_permissions: dict[int, ChatPermissions] = {}


def _build_group_chat_permissions(
    can_write: bool,
    current_permissions: ChatPermissions | None = None,
) -> ChatPermissions:
    """Build Telegram ChatPermissions for locking (can_write=False) or unlocking (can_write=True) a group.

    Only toggles `can_send_messages` (and keeps `can_invite_users=True` so members can still add
    people to the group). All media permissions (photos, videos, stickers/GIFs, audio, files,
    voice/video notes, link previews, polls) and admin-configured flags are copied verbatim from
    `current_permissions` so nothing in the group's Media settings is modified on order lock/unlock.
    """
    kwargs: dict[str, bool] = {
        "can_send_messages": can_write,
        "can_invite_users": True,
    }
    for field in _GROUP_PRESERVED_PERMISSION_FIELDS:
        if current_permissions is not None:
            val = getattr(current_permissions, field, None)
            kwargs[field] = bool(val) if val is not None else False
        else:
            kwargs[field] = False

    try:
        return ChatPermissions(**kwargs)
    except TypeError:
        return ChatPermissions(
            can_send_messages=can_write,
            can_invite_users=True,
        )


async def _set_group_write_lock(bot, chat_id: int, *, locked: bool) -> None:
    """Lock or unlock member text messaging in a Telegram group/supergroup without altering media permissions."""
    if not chat_id or int(chat_id) >= 0:
        return
    cid = int(chat_id)
    current_perms: ChatPermissions | None = None
    try:
        chat = await bot.get_chat(chat_id=cid)
        fetched = getattr(chat, "permissions", None)
        if fetched is not None:
            current_perms = fetched
            _last_group_permissions[cid] = fetched
    except Exception as fetch_err:
        logger.debug("Could not fetch current permissions for group %s: %s", cid, fetch_err)

    if current_perms is None:
        current_perms = _last_group_permissions.get(cid)

    desired_write = not locked
    if (
        current_perms is not None
        and getattr(current_perms, "can_send_messages", None) is desired_write
        and getattr(current_perms, "can_invite_users", None) is True
    ):
        return

    perms = _build_group_chat_permissions(
        can_write=desired_write,
        current_permissions=current_perms,
    )
    try:
        try:
            await bot.set_chat_permissions(
                chat_id=cid,
                permissions=perms,
                use_independent_chat_permissions=True,
            )
        except TypeError:
            await bot.set_chat_permissions(
                chat_id=cid,
                permissions=perms,
            )
    except Exception as e:
        logger.debug(
            "Could not %s group %s chat permissions: %s",
            "lock" if locked else "unlock",
            cid,
            e,
        )


def has_pending_group_orders(
    chat_id: int | None = None,
    *,
    exclude_order_id: int | None = None,
) -> bool:
    """Return True if there is at least one unaccepted ('new') order currently posted in the group."""
    import json

    from app.database import get_session
    from app.models import Order, Setting

    session = get_session()
    try:
        row = session.query(Setting).filter_by(key=_GROUP_ORDER_MSGS_KEY).first()
        if not row or not row.value:
            return False
        try:
            mapping = json.loads(row.value)
        except Exception:
            return False
        if not isinstance(mapping, dict) or not mapping:
            return False

        all_tracked_ids: set[int] = set()
        candidate_ids: set[int] = set()
        for k, pairs in list(mapping.items()):
            try:
                oid = int(k)
            except (TypeError, ValueError):
                continue
            all_tracked_ids.add(oid)
            if exclude_order_id is not None and oid == int(exclude_order_id):
                continue
            if not isinstance(pairs, list):
                continue
            has_group_pair = False
            for item in pairs:
                if isinstance(item, (list, tuple)) and len(item) == 2:
                    try:
                        cid = int(item[0])
                    except (TypeError, ValueError):
                        continue
                    if cid < 0 and (chat_id is None or cid == int(chat_id)):
                        has_group_pair = True
                        break
            if has_group_pair:
                candidate_ids.add(oid)

        if not all_tracked_ids:
            return False

        active_new_ids = {
            int(r[0])
            for r in session.query(Order.id)
            .filter(Order.id.in_(list(all_tracked_ids)), Order.status == "new")
            .all()
        }

        # Self-heal: prune any tracked order IDs that are no longer in 'new' status
        stale_keys = [
            str(oid)
            for oid in all_tracked_ids
            if oid not in active_new_ids and (exclude_order_id is None or oid != int(exclude_order_id))
        ]
        if stale_keys:
            for sk in stale_keys:
                mapping.pop(sk, None)
            row.value = json.dumps(mapping)
            session.commit()

        return bool(candidate_ids & active_new_ids)
    except Exception as e:
        session.rollback()
        logger.debug("has_pending_group_orders check failed: %s", e)
        return False
    finally:
        session.close()


def _save_group_order_messages(order_id: int, sent_pairs: list[tuple[int, int]]) -> None:
    """Persist [(chat_id, message_id), ...] for an order so it can be deleted when accepted/cancelled."""
    if not sent_pairs:
        return
    import json

    from app.database import get_session
    from app.models import Setting

    session = get_session()
    try:
        row = session.query(Setting).filter_by(key=_GROUP_ORDER_MSGS_KEY).first()
        mapping: dict[str, list[list[int]]] = {}
        if row and row.value:
            try:
                loaded = json.loads(row.value)
                if isinstance(loaded, dict):
                    mapping = loaded
            except Exception:
                mapping = {}
        key = str(order_id)
        existing = mapping.get(key, [])
        for cid, mid in sent_pairs:
            pair = [int(cid), int(mid)]
            if pair not in existing:
                existing.append(pair)
        mapping[key] = existing
        # Keep only the most recent 200 orders to keep the Setting value compact
        if len(mapping) > 200:
            sorted_keys = sorted(mapping.keys(), key=lambda k: int(k) if k.isdigit() else 0)
            for old_k in sorted_keys[:-200]:
                mapping.pop(old_k, None)
        raw = json.dumps(mapping)
        if row:
            row.value = raw
        else:
            session.add(Setting(key=_GROUP_ORDER_MSGS_KEY, value=raw))
        session.commit()
    except Exception as e:
        session.rollback()
        logger.debug("Failed to save group order message ids for #%s: %s", order_id, e)
    finally:
        session.close()


def _pop_group_order_messages(order_id: int) -> list[tuple[int, int]]:
    """Retrieve and remove stored [(chat_id, message_id), ...] for an order."""
    import json

    from app.database import get_session
    from app.models import Setting

    session = get_session()
    try:
        row = session.query(Setting).filter_by(key=_GROUP_ORDER_MSGS_KEY).first()
        if not row or not row.value:
            return []
        try:
            mapping = json.loads(row.value)
        except Exception:
            return []
        if not isinstance(mapping, dict):
            return []
        pairs = mapping.pop(str(order_id), None)
        if not pairs:
            return []
        row.value = json.dumps(mapping)
        session.commit()
        result: list[tuple[int, int]] = []
        for item in pairs:
            if isinstance(item, (list, tuple)) and len(item) == 2:
                try:
                    result.append((int(item[0]), int(item[1])))
                except (TypeError, ValueError):
                    pass
        return result
    except Exception as e:
        session.rollback()
        logger.debug("Failed to pop group order message ids for #%s: %s", order_id, e)
        return []
    finally:
        session.close()


async def delete_group_order_messages(bot, order_id: int) -> None:
    """Delete (and unpin) the group vitrina message(s) for an order once it is accepted, cancelled, or expired,
    and re-open group writing permissions if no other unaccepted orders remain."""
    pairs = _pop_group_order_messages(order_id)

    group_ids: list[int] = []
    for cid, _ in pairs:
        if int(cid) < 0 and int(cid) not in group_ids:
            group_ids.append(int(cid))
    try:
        from app.bot.handlers.admin_actions import _get_known_group_ids
        for gid in _get_known_group_ids():
            if gid and int(gid) < 0 and int(gid) not in group_ids:
                group_ids.append(int(gid))
    except Exception:
        pass
    if config.DRIVERS_GROUP_ID and int(config.DRIVERS_GROUP_ID) < 0 and int(config.DRIVERS_GROUP_ID) not in group_ids:
        group_ids.append(int(config.DRIVERS_GROUP_ID))

    if not pairs and not group_ids:
        return

    own_bot = False
    if bot is None:
        if not BOT_TOKEN:
            return
        bot = Bot(token=BOT_TOKEN)
        own_bot = True

    try:
        if own_bot:
            await bot.initialize()
        for chat_id, message_id in pairs:
            if int(chat_id) < 0:
                try:
                    await bot.unpin_chat_message(chat_id=chat_id, message_id=message_id)
                except Exception:
                    pass
            try:
                await bot.delete_message(chat_id=chat_id, message_id=message_id)
            except Exception as e:
                logger.debug(
                    "Could not delete group message %s in chat %s for order #%s: %s",
                    message_id, chat_id, order_id, e,
                )
        for gid in group_ids:
            if not has_pending_group_orders(chat_id=gid, exclude_order_id=order_id):
                await _set_group_write_lock(bot, gid, locked=False)
    finally:
        if own_bot:
            try:
                await bot.shutdown()
            except Exception:
                pass


async def notify_group_new_order(bot, order) -> None:
    """Post a masked order card ('vitrina') to known active Telegram group(s), pin it,
    lock group writing until the order is accepted, and save message_id."""
    target_groups: list[int] = []
    try:
        from app.bot.handlers.admin_actions import _get_known_group_ids
        for gid in _get_known_group_ids():
            if gid and gid not in target_groups:
                target_groups.append(int(gid))
    except Exception:
        pass
    if config.DRIVERS_GROUP_ID and config.DRIVERS_GROUP_ID not in target_groups:
        target_groups.append(int(config.DRIVERS_GROUP_ID))

    if not target_groups:
        return

    text, markup = format_group_order_vitrina(order)
    own_bot = False
    if bot is None:
        if not BOT_TOKEN:
            return
        bot = Bot(token=BOT_TOKEN)
        own_bot = True

    sent_pairs: list[tuple[int, int]] = []
    try:
        if own_bot:
            await bot.initialize()
        for gid in target_groups:
            try:
                sent_msg = await bot.send_message(
                    chat_id=gid,
                    text=text,
                    parse_mode="HTML",
                    reply_markup=markup,
                    disable_web_page_preview=True,
                )
                if sent_msg and getattr(sent_msg, "message_id", None):
                    sent_pairs.append((int(gid), int(sent_msg.message_id)))
                    try:
                        await bot.pin_chat_message(
                            chat_id=gid,
                            message_id=sent_msg.message_id,
                            disable_notification=False,
                        )
                    except Exception as pin_err:
                        logger.warning(
                            "Could not pin order #%s message %s in group %s: %s",
                            getattr(order, "id", "?"), sent_msg.message_id, gid, pin_err,
                        )
                    if int(gid) < 0:
                        await _set_group_write_lock(bot, int(gid), locked=True)
            except Exception as e:
                logger.warning(
                    "Failed to post new order #%s to group %s: %s",
                    getattr(order, "id", "?"), gid, e,
                )
    finally:
        if own_bot:
            try:
                await bot.shutdown()
            except Exception:
                pass

    if sent_pairs and getattr(order, "id", None):
        _save_group_order_messages(int(order.id), sent_pairs)


async def notify_online_drivers_telegram_order(bot, order, drivers: list) -> None:
    """Send direct Telegram notification to all online drivers with a valid Telegram chat ID.

    Even when a driver has a mobile push_token stored in the database, OEM battery savers,
    background restrictions, or FCM credential mismatches can prevent remote push delivery
    when the app is closed. Sending the direct Telegram alert to every online driver
    guarantees instant background notification, and tapping 'Ilova orqali qabul qilish'
    deep-links straight into Sarix Driver. Sent messages are tracked in
    _save_group_order_messages so they are automatically deleted when the order is
    accepted, cancelled, or expires.
    """
    online_drivers = [d for d in drivers if getattr(d, "is_online", False)]
    if not online_drivers:
        return

    chat_ids: list[int] = []
    missing_tg_phones: list[str] = []
    for d in online_drivers:
        tg = getattr(d, "telegram_id", None)
        try:
            tg_int = int(tg) if tg is not None else 0
        except (TypeError, ValueError):
            tg_int = 0
        if tg_int > 0:
            if tg_int not in chat_ids:
                chat_ids.append(tg_int)
        else:
            ph = str(getattr(d, "phone", "") or "").strip()
            if ph and not ph.startswith("google:"):
                digits = "".join(ch for ch in ph if ch.isdigit())
                if digits:
                    missing_tg_phones.extend([f"+{digits}", digits])

    if missing_tg_phones:
        try:
            from app.database import get_session
            from app.models import User

            session = get_session()
            try:
                rows = (
                    session.query(User.telegram_id)
                    .filter(
                        User.phone.in_(list(dict.fromkeys(missing_tg_phones))),
                        User.telegram_id.isnot(None),
                        User.telegram_id > 0,
                    )
                    .all()
                )
                for (u_tg,) in rows:
                    if u_tg and int(u_tg) > 0 and int(u_tg) not in chat_ids:
                        chat_ids.append(int(u_tg))
            finally:
                session.close()
        except Exception:
            pass

    if not chat_ids:
        return

    text, markup = format_group_order_vitrina(order)
    own_bot = False
    if bot is None:
        if not BOT_TOKEN:
            return
        bot = Bot(token=BOT_TOKEN)
        own_bot = True

    sent_pairs: list[tuple[int, int]] = []
    try:
        if own_bot:
            await bot.initialize()
        for cid in chat_ids:
            try:
                sent_msg = await bot.send_message(
                    chat_id=cid,
                    text=text,
                    parse_mode="HTML",
                    reply_markup=markup,
                    disable_web_page_preview=True,
                )
                if sent_msg and getattr(sent_msg, "message_id", None):
                    sent_pairs.append((cid, int(sent_msg.message_id)))
            except Exception as e:
                logger.debug("Telegram fallback to online driver %s failed: %s", cid, e)
    finally:
        if own_bot:
            try:
                await bot.shutdown()
            except Exception:
                pass

    if sent_pairs and getattr(order, "id", None):
        _save_group_order_messages(int(order.id), sent_pairs)


async def broadcast_bot_order_to_app(bot, order) -> None:
    """Broadcast a bot-created order to the Sarix Driver mobile app (WebSocket + Push) and notify Admin."""
    from datetime import datetime

    from sqlalchemy import or_

    from app.api.drivers import get_min_driver_balance
    from app.api.orders import _serialize_order
    from app.api.websocket import ws_manager
    from app.database import get_session
    from app.models import Driver, Order
    from app.services import notify_i18n as nt

    session = get_session()
    try:
        db_order = session.query(Order).filter_by(id=order.id).first()
        if not db_order:
            return

        now = datetime.utcnow()
        min_balance = get_min_driver_balance(session)
        eligible_drivers = (
            session.query(Driver)
            .filter(
                Driver.is_blocked == False,  # noqa: E712
                Driver.is_verified == True,  # noqa: E712
                Driver.is_online == True,  # noqa: E712
                or_(
                    Driver.subscription_until > now,
                    Driver.balance >= min_balance,
                ),
            )
            .all()
        )

        order_payload = {
            "type": "new_order",
            "order": _serialize_order(db_order, include_passenger=False),
        }

        for d in eligible_drivers:
            if d.telegram_id:
                try:
                    await ws_manager.send_to_driver(d.telegram_id, order_payload)
                except Exception as e:
                    logger.debug("WS new_order (bot) to driver %s failed: %s", d.telegram_id, e)

        try:
            from app.services.push import notify_driver_new_order
            online_drivers = [d for d in eligible_drivers if d.is_online and d.push_token]
            if online_drivers:
                await notify_driver_new_order(session, db_order, online_drivers)
        except Exception as e:
            logger.error("Push notify drivers for bot order #%s failed: %s", db_order.id, e)

        try:
            await notify_online_drivers_telegram_order(bot, db_order, eligible_drivers)
        except Exception as e:
            logger.debug("Telegram fallback for bot order #%s failed: %s", db_order.id, e)

        if bot and ADMIN_ID:
            try:
                price_str = nt.price_text("uz", db_order.price)
                loc_line = ""
                if db_order.from_lat is not None and db_order.from_lon is not None:
                    loc_line = (
                        f"🗺 <a href=\"https://yandex.com/maps/?pt={db_order.from_lon},{db_order.from_lat}&z=16&l=map\">"
                        f"Lokatsiyani xaritada ochish</a>\n"
                    )
                admin_text = (
                    f"🆕 <b>Yangi zakas #{db_order.id} (Telegram bot orqali)</b>\n\n"
                    f"👤 Yo'lovchi: <b>{escape(str(db_order.passenger_name or '—'))}</b>\n"
                    f"📞 Tel: <code>{escape(str(db_order.passenger_phone or '—'))}</code>\n"
                    f"📍 Yo'nalish: <b>{escape(str(db_order.from_city or '—'))} ➔ {escape(str(db_order.to_city or '—'))}</b>\n"
                    f"{loc_line}"
                    f"👥 Soni: <b>{db_order.person_count or 1} kishi</b>\n"
                    f"⏰ Vaqt: <b>{escape(str(db_order.departure_time or 'Hozir'))}</b>\n"
                    f"💰 Komissiya: <b>{price_str}</b>\n"
                    f"📡 Online haydovchilarga ({len(eligible_drivers)} ta) va guruhga yuborildi."
                )
                await bot.send_message(ADMIN_ID, admin_text, parse_mode="HTML", disable_web_page_preview=True)
            except Exception as e:
                logger.debug("Admin notify for bot order #%s failed: %s", db_order.id, e)
    except Exception as e:
        logger.error("broadcast_bot_order_to_app error for order #%s: %s", getattr(order, "id", "?"), e)
    finally:
        session.close()



