"""Telegram Mini App (WebApp) backend API and HTML host.

Authentication model:
- Telegram passes a signed `initData` query string to `window.Telegram.WebApp.initData`.
- `POST /api/webapp/auth` verifies the HMAC-SHA256 signature against `config.BOT_TOKEN`
  per Telegram's official specification and checks `auth_date` freshness (24h).
- Verified users receive:
  1. A standard passenger Bearer JWT (same token as mobile app, works with `/api/orders`,
     `/api/routes`, etc.).
  2. When `telegram_id == config.ADMIN_ID`, a separate short-lived `admin_token` JWT
     (`role: "webapp_admin"`, 12h expiry) required by all `/api/webapp/admin/*` routes.
"""
import asyncio
import hashlib
import hmac
import json
import logging
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qsl

import jwt
from aiohttp import web

from app import config
from app.admin import api as admin_api
from app.admin.audit import add_actor_audit
from app.admin.middleware import client_ip
from app.database import get_session
from app.models import BalanceTransaction, Driver, Payment, User
from app.services.otp import normalize_phone
from app.services.push import notify_balance_topup
from app.utils.auth import create_token, decode_token, get_token_from_request, require_auth

logger = logging.getLogger("sarixgo.webapp")

WEBAPP_HTML_PATH = Path(__file__).resolve().parent.parent / "webapp" / "index.html"
INIT_DATA_MAX_AGE_SECONDS = 86400  # 24 hours
ADMIN_WEBAPP_TOKEN_HOURS = 12


def verify_telegram_init_data(init_data: str, bot_token: str) -> dict | None:
    """Verify Telegram WebApp `initData` HMAC-SHA256 signature and freshness.

    Returns parsed payload dict (including parsed `user` dict) if valid, else None.
    """
    if not init_data or not bot_token:
        return None

    try:
        pairs = parse_qsl(init_data, keep_blank_values=True, strict_parsing=False)
    except Exception:
        return None

    data_map: dict[str, str] = {}
    received_hash = ""
    for k, v in pairs:
        if k == "hash":
            received_hash = v
        else:
            data_map[k] = v

    if not received_hash or not data_map:
        return None

    # Freshness check prevents replay of old leaked initData strings.
    try:
        auth_date = int(data_map.get("auth_date", "0"))
    except ValueError:
        return None
    now_ts = int(time.time())
    if auth_date <= 0 or (now_ts - auth_date) > INIT_DATA_MAX_AGE_SECONDS or (auth_date - now_ts) > 300:
        return None

    data_check_string = "\n".join(f"{k}={data_map[k]}" for k in sorted(data_map.keys()))
    secret_key = hmac.new(b"WebAppData", bot_token.encode("utf-8"), hashlib.sha256).digest()
    expected_hash = hmac.new(
        secret_key, data_check_string.encode("utf-8"), hashlib.sha256
    ).hexdigest()

    if not hmac.compare_digest(expected_hash, received_hash):
        return None

    user_raw = data_map.get("user")
    user_obj = None
    if user_raw:
        try:
            user_obj = json.loads(user_raw)
        except Exception:
            return None
    if not isinstance(user_obj, dict) or not user_obj.get("id"):
        return None

    return {
        "user": user_obj,
        "auth_date": auth_date,
        "start_param": data_map.get("start_param", ""),
    }


def _create_webapp_admin_token(telegram_id: int) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(telegram_id),
        "role": "webapp_admin",
        "iat": now,
        "exp": now + timedelta(hours=ADMIN_WEBAPP_TOKEN_HOURS),
    }
    return jwt.encode(payload, config.JWT_SECRET, algorithm=config.JWT_ALGORITHM)


def _get_webapp_admin_id(request: web.Request) -> int | None:
    token = get_token_from_request(request)
    if not token:
        return None
    payload = decode_token(token)
    if not payload or payload.get("role") != "webapp_admin":
        return None
    try:
        tg_id = int(payload.get("sub", "0"))
    except (TypeError, ValueError):
        return None
    if tg_id <= 0 or tg_id != config.ADMIN_ID:
        return None
    return tg_id


def require_webapp_admin(handler):
    """Decorator enforcing verified Telegram Admin Mini App Bearer token."""
    async def wrapper(request: web.Request):
        admin_tg_id = _get_webapp_admin_id(request)
        if not admin_tg_id:
            return web.json_response({"error": "Admin ruxsati talab qilinadi"}, status=403)
        request["webapp_admin_tg_id"] = admin_tg_id
        return await handler(request)
    return wrapper


def _upsert_passenger_for_telegram(tg_user: dict) -> dict:
    tg_id = int(tg_user["id"])
    first_name = str(tg_user.get("first_name") or "").strip()[:100]
    last_name = str(tg_user.get("last_name") or "").strip()[:100]
    lang_code = str(tg_user.get("language_code") or "uz").lower()[:10]
    mapped_lang = "ru" if lang_code.startswith("ru") else ("en" if lang_code.startswith("en") else "uz")

    session = get_session()
    try:
        user = session.query(User).filter_by(telegram_id=tg_id).first()
        if not user:
            # Also check if a driver record exists with this telegram_id to prefill phone
            drv = session.query(Driver).filter_by(telegram_id=tg_id).first()
            phone_val = (drv.phone if drv and drv.phone else f"tg_{tg_id}")
            # Avoid phone collision if another user already owns that real phone
            if drv and drv.phone:
                existing_by_phone = session.query(User).filter_by(phone=drv.phone).first()
                if existing_by_phone:
                    user = existing_by_phone
                    if not user.telegram_id:
                        user.telegram_id = tg_id
            if not user:
                user = User(
                    phone=phone_val,
                    telegram_id=tg_id,
                    first_name=first_name or "Yo'lovchi",
                    last_name=last_name or None,
                    language=mapped_lang,
                    created_at=datetime.utcnow(),
                    last_active=datetime.utcnow(),
                )
                session.add(user)
        else:
            if not user.first_name and first_name:
                user.first_name = first_name
            if not user.last_name and last_name:
                user.last_name = last_name
            user.last_active = datetime.utcnow()

        if user.is_blocked:
            return {"blocked": True}

        session.commit()
        session.refresh(user)

        has_real_phone = bool(user.phone and not str(user.phone).startswith("tg_"))
        token = create_token(user.id, user.phone)
        is_admin_user = bool(config.ADMIN_ID and tg_id == config.ADMIN_ID)
        admin_token = _create_webapp_admin_token(tg_id) if is_admin_user else None

        return {
            "blocked": False,
            "token": token,
            "admin_token": admin_token,
            "is_admin": is_admin_user,
            "user": {
                "id": user.id,
                "telegram_id": tg_id,
                "first_name": user.first_name or first_name or "",
                "last_name": user.last_name or last_name or "",
                "phone": user.phone if has_real_phone else "",
                "has_phone": has_real_phone,
                "language": user.language or mapped_lang,
                "bonus_balance": int(user.bonus_balance or 0),
                "loyalty_points": int(user.loyalty_points or 0),
            },
        }
    finally:
        session.close()


async def serve_webapp(request: web.Request) -> web.Response:
    """GET /webapp - serve the Telegram Mini App HTML shell."""
    if not WEBAPP_HTML_PATH.exists():
        return web.Response(text="Mini App is not available", status=404)
    html = await asyncio.to_thread(WEBAPP_HTML_PATH.read_text, "utf-8")
    return web.Response(
        text=html,
        content_type="text/html",
        charset="utf-8",
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
        },
    )


async def webapp_auth(request: web.Request) -> web.Response:
    """POST /api/webapp/auth - authenticate Telegram Mini App via signed initData."""
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON"}, status=400)

    init_data = str((body or {}).get("init_data") or "").strip()
    verified = verify_telegram_init_data(init_data, config.BOT_TOKEN)
    if not verified:
        return web.json_response(
            {"error": "Telegram orqali ochilishi kerak (imzo tasdiqlanmadi)"},
            status=401,
        )

    result = await asyncio.to_thread(_upsert_passenger_for_telegram, verified["user"])
    if result.get("blocked"):
        return web.json_response({"error": "Hisobingiz bloklangan"}, status=403)

    result["start_param"] = verified.get("start_param", "")
    result["support_telegram"] = config.SUPPORT_TELEGRAM
    result["passenger_app_url"] = config.PASSENGER_APP_URL
    result["driver_app_url"] = config.DRIVER_APP_URL
    return web.json_response(result)


@require_auth
async def webapp_save_phone(request: web.Request) -> web.Response:
    """POST /api/webapp/phone - save passenger's phone number for Mini App bookings."""
    user: User = request["user"]
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON"}, status=400)

    raw_phone = str((body or {}).get("phone") or "").strip()
    raw_name = str((body or {}).get("first_name") or "").strip()[:100]
    norm = normalize_phone(raw_phone)
    if not norm or len(norm) < 12:
        return web.json_response(
            {"error": "Telefon raqam noto'g'ri (+998 XX XXX XX XX)"},
            status=400,
        )

    def _update():
        session = get_session()
        try:
            u = session.query(User).filter_by(id=user.id).first()
            if not u:
                return None, "Foydalanuvchi topilmadi", 404

            # If another user row already has this phone (e.g. from mobile app), link telegram_id safely
            other = session.query(User).filter(User.phone == norm, User.id != u.id).first()
            if other:
                # Re-issue token for the existing real-phone account if it has no conflicting telegram_id
                if other.telegram_id and other.telegram_id != u.telegram_id:
                    return None, "Bu telefon raqam boshqa akkauntga biriktirilgan", 409
                tg_id = u.telegram_id
                if raw_name and not other.first_name:
                    other.first_name = raw_name
                other.telegram_id = tg_id
                other.last_active = datetime.utcnow()
                # Detach tg_id from placeholder account so unique constraint stays clean
                if str(u.phone).startswith("tg_"):
                    u.telegram_id = None
                session.commit()
                session.refresh(other)
                return {
                    "token": create_token(other.id, other.phone),
                    "user": {
                        "id": other.id,
                        "telegram_id": other.telegram_id,
                        "first_name": other.first_name or "",
                        "last_name": other.last_name or "",
                        "phone": other.phone,
                        "has_phone": True,
                        "bonus_balance": int(other.bonus_balance or 0),
                        "loyalty_points": int(other.loyalty_points or 0),
                    },
                }, None, 200

            u.phone = norm
            if raw_name:
                u.first_name = raw_name
            u.last_active = datetime.utcnow()
            session.commit()
            session.refresh(u)
            return {
                "token": create_token(u.id, u.phone),
                "user": {
                    "id": u.id,
                    "telegram_id": u.telegram_id,
                    "first_name": u.first_name or "",
                    "last_name": u.last_name or "",
                    "phone": u.phone,
                    "has_phone": True,
                    "bonus_balance": int(u.bonus_balance or 0),
                    "loyalty_points": int(u.loyalty_points or 0),
                },
            }, None, 200
        finally:
            session.close()

    data, err, status_code = await asyncio.to_thread(_update)
    if err:
        return web.json_response({"error": err}, status=status_code)
    return web.json_response(data)


# ===================== ADMIN MINI APP ENDPOINTS =====================


@require_webapp_admin
async def admin_overview(request: web.Request) -> web.Response:
    """GET /api/webapp/admin/overview - live KPIs for Admin Mini App."""
    stats = await asyncio.to_thread(admin_api._stats_payload)
    payments_summary = await asyncio.to_thread(
        admin_api._payments_payload, "pending", 1, 1, "", "all", "all"
    )
    drivers_summary = await asyncio.to_thread(
        admin_api._drivers_payload, 1, 1, "", "all"
    )
    presence = drivers_summary.get("presence") or {}
    d_counts = drivers_summary.get("counts") or {}
    return web.json_response({
        "stats": stats,
        "payments_summary": payments_summary.get("summary", {}),
        "payments_counts": payments_summary.get("counts", {}),
        "drivers_presence": presence,
        "drivers_counts": {
            "total": presence.get("total_drivers", d_counts.get("all", 0)),
            "online": presence.get("verified_online", d_counts.get("online", 0)),
            "offline": presence.get("verified_offline", d_counts.get("offline", 0)),
            "all_offline": presence.get("all_offline", d_counts.get("offline_all", 0)),
            "ws_live": presence.get("ws_connected_online", presence.get("ws_connected", 0)),
            "pending_docs": d_counts.get("pending", 0),
        },
    })


@require_webapp_admin
async def admin_payments(request: web.Request) -> web.Response:
    """GET /api/webapp/admin/payments - payment archive & pending receipts queue."""
    status_filter = (request.query.get("status") or "all").strip()
    q = (request.query.get("q") or "").strip()[:100]
    period = (request.query.get("period") or "all").strip()
    provider_filter = (request.query.get("provider") or "all").strip()
    page, per_page = admin_api._page_params(request)
    payload = await asyncio.to_thread(
        admin_api._payments_payload, status_filter, page, per_page, q, period, provider_filter
    )
    return web.json_response(payload)


@require_webapp_admin
async def admin_payment_receipt(request: web.Request) -> web.Response:
    """GET /api/webapp/admin/payments/{id}/receipt - private receipt image stream."""
    payment_id = int(request.match_info["id"])

    def _lookup():
        session = get_session()
        try:
            p = session.query(Payment).filter_by(id=payment_id).first()
            return (p.photo_file_id, p.telegram_file_id, p.provider) if p else None
        finally:
            session.close()

    found = await asyncio.to_thread(_lookup)
    if found is None:
        return web.json_response({"error": "To'lov topilmadi"}, status=404)
    stored, tg_file_id, provider = found
    if not stored and not tg_file_id:
        return web.json_response({"error": "Kvitansiya yo'q"}, status=404)

    headers = {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
    }
    if provider == "manual_app" and stored:
        from app.api.uploads import resolve_upload_path

        fpath = resolve_upload_path(stored)
        if fpath and fpath.exists() and fpath.is_file():
            return web.FileResponse(fpath, headers=headers)

    fallback_tg_id = tg_file_id or (stored if provider == "manual_bot" else None)
    if not fallback_tg_id:
        return web.json_response({"error": "Kvitansiya fayli topilmadi"}, status=404)

    bot = request.app.get("bot")
    if not bot:
        return web.json_response({"error": "Bot mavjud emas"}, status=503)
    try:
        tg_file = await bot.get_file(fallback_tg_id)
        raw = bytes(await tg_file.download_as_bytearray())
    except Exception:
        logger.warning("webapp admin receipt download failed for payment %s", payment_id)
        return web.json_response({"error": "Kvitansiya yuklab olinmadi"}, status=502)

    return web.Response(body=raw, content_type="image/jpeg", headers=headers)


@require_webapp_admin
async def admin_approve_payment(request: web.Request) -> web.Response:
    """POST /api/webapp/admin/payments/{id}/approve - approve receipt & credit driver."""
    payment_id = int(request.match_info["id"])
    override_amount: int | None = None
    if request.can_read_body:
        try:
            raw_body = await request.read()
            if raw_body:
                body = json.loads(raw_body.decode("utf-8"))
                if isinstance(body, dict) and body.get("amount") not in (None, ""):
                    override_amount = int(body["amount"])
        except (ValueError, TypeError, UnicodeDecodeError):
            return web.json_response({"error": "Summa noto'g'ri formatda"}, status=400)

    result = await asyncio.to_thread(
        admin_api._approve_payment_in_db,
        payment_id,
        client_ip(request),
        request.headers.get("User-Agent", "TelegramMiniApp"),
        override_amount,
    )
    if result.get("notify"):
        await admin_api._notify_payment_outcome(request, result["notify"])
    return web.json_response(result["body"], status=result["status"])


@require_webapp_admin
async def admin_reject_payment(request: web.Request) -> web.Response:
    """POST /api/webapp/admin/payments/{id}/reject - reject pending receipt."""
    payment_id = int(request.match_info["id"])
    result = await asyncio.to_thread(
        admin_api._reject_payment_in_db,
        payment_id,
        client_ip(request),
        request.headers.get("User-Agent", "TelegramMiniApp"),
    )
    if result.get("notify"):
        await admin_api._notify_payment_outcome(request, result["notify"])
    return web.json_response(result["body"], status=result["status"])


@require_webapp_admin
async def admin_drivers(request: web.Request) -> web.Response:
    """GET /api/webapp/admin/drivers - live online/offline drivers roster."""
    filt = (request.query.get("filter") or "online").strip()
    q = (request.query.get("q") or "").strip()[:100]
    page, per_page = admin_api._page_params(request)
    payload = await asyncio.to_thread(admin_api._drivers_payload, page, per_page, q, filt)
    return web.json_response(payload)


@require_webapp_admin
async def admin_driver_topup(request: web.Request) -> web.Response:
    """POST /api/webapp/admin/drivers/{id}/topup - quick driver balance credit/adjustment."""
    driver_id = int(request.match_info["id"])
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON"}, status=400)

    try:
        amount = int((body or {}).get("amount", 0))
    except (TypeError, ValueError):
        return web.json_response({"error": "Summa noto'g'ri"}, status=400)

    note = str((body or {}).get("note") or "Mini App admin to'ldirish").strip()[:200]
    if amount == 0 or abs(amount) > 50_000_000:
        return web.json_response({"error": "Summa 0 bo'lmasligi va chegaradan oshmasligi kerak"}, status=400)

    ip = client_ip(request)
    ua = request.headers.get("User-Agent", "TelegramMiniApp")

    def _apply():
        session = get_session()
        try:
            d = session.query(Driver).filter_by(id=driver_id).first()
            if not d:
                return {"error": "Haydovchi topilmadi"}, 404, None
            old_bal = int(d.balance or 0)
            new_bal = old_bal + amount
            d.balance = new_bal
            session.add(
                BalanceTransaction(
                    driver_id=d.id,
                    amount=amount,
                    balance_after=new_bal,
                    type="topup" if amount > 0 else "adjustment",
                    description=note,
                    created_at=datetime.utcnow(),
                )
            )
            add_actor_audit(
                session,
                actor=f"tg_admin:{config.ADMIN_ID}",
                action="driver.balance_adjust",
                target_type="driver",
                target_id=d.id,
                details={"amount": amount, "old_balance": old_bal, "new_balance": new_bal, "note": note},
                remote_ip=ip,
                user_agent=ua,
            )
            session.commit()
            return (
                {"ok": True, "driver_id": d.id, "balance": new_bal, "amount": amount},
                200,
                {"driver_id": d.id, "telegram_id": d.telegram_id, "amount": amount},
            )
        except Exception:
            session.rollback()
            logger.exception("webapp admin driver topup failed for %s", driver_id)
            return {"error": "Balansni yangilab bo'lmadi"}, 500, None
        finally:
            session.close()

    resp_body, status_code, notify = await asyncio.to_thread(_apply)
    if notify and notify["amount"] > 0:
        session = get_session()
        try:
            await notify_balance_topup(session, notify["driver_id"], notify["amount"], 0)
        except Exception:
            pass
        finally:
            session.close()
    return web.json_response(resp_body, status=status_code)


@require_webapp_admin
async def admin_orders(request: web.Request) -> web.Response:
    """GET /api/webapp/admin/orders - live & historical orders feed."""
    status_filter = (request.query.get("status") or "active").strip()
    q = (request.query.get("q") or "").strip()[:100]
    page, per_page = admin_api._page_params(request)
    payload = await asyncio.to_thread(admin_api._orders_payload, status_filter, page, per_page, q)
    return web.json_response(payload)


def setup_webapp_routes(app: web.Application) -> None:
    """Mount Telegram Mini App page and API routes on the aiohttp server."""
    app.router.add_get("/webapp", serve_webapp)
    app.router.add_get("/webapp/", serve_webapp)
    app.router.add_post("/api/webapp/auth", webapp_auth)
    app.router.add_post("/api/webapp/phone", webapp_save_phone)
    app.router.add_get("/api/webapp/admin/overview", admin_overview)
    app.router.add_get("/api/webapp/admin/payments", admin_payments)
    app.router.add_get(r"/api/webapp/admin/payments/{id:\d+}/receipt", admin_payment_receipt)
    app.router.add_post(r"/api/webapp/admin/payments/{id:\d+}/approve", admin_approve_payment)
    app.router.add_post(r"/api/webapp/admin/payments/{id:\d+}/reject", admin_reject_payment)
    app.router.add_get("/api/webapp/admin/drivers", admin_drivers)
    app.router.add_post(r"/api/webapp/admin/drivers/{id:\d+}/topup", admin_driver_topup)
    app.router.add_get("/api/webapp/admin/orders", admin_orders)
