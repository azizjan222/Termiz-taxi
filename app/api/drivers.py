"""Driver-side API endpoints (used by driver mobile app)."""
import html
import logging
from datetime import datetime, timedelta, timezone

import jwt
from aiohttp import web
from sqlalchemy import or_

from app import config
from app.api.websocket import ws_manager
from app.database import get_session
from app.models import (
    BalanceTransaction,
    Driver,
    Order,
    OrderHistory,
    OrderMessage,
    Setting,
    User,
)
from app.services.dynamic_settings import (
    get_free_trial_days,
    get_free_trial_limit,
    get_min_driver_balance,
)
from app.services.rewards import effective_commission, passenger_payable
from app.utils.timefmt import iso_utc, local_day_str

logger = logging.getLogger(__name__)


# ============= FREE TRIAL / SUBSCRIPTION =============
_FREE_TRIAL_SETTING_KEY = "free_trial_granted_count"


def _subscription_active(driver: Driver, now: datetime | None = None) -> bool:
    now = now or datetime.utcnow()
    return bool(driver.subscription_until and driver.subscription_until > now)


def _subscription_days_left(driver: Driver, now: datetime | None = None) -> int:
    now = now or datetime.utcnow()
    if not driver.subscription_until or driver.subscription_until <= now:
        return 0
    return (driver.subscription_until - now).days + 1


def driver_can_accept(
    driver: Driver, now: datetime | None = None, min_balance: int | None = None
) -> bool:
    """A verified driver may receive/accept orders while on the free trial or funded.

    Document submission alone is not approval: an administrator must set
    ``is_verified`` before the driver can receive or claim new work.
    """
    if not driver.is_verified:
        return False
    if _subscription_active(driver, now):
        return True
    if min_balance is None:
        min_balance = config.MIN_DRIVER_BALANCE
    return (driver.balance or 0) >= min_balance


def _driver_verification_issue(driver: Driver) -> tuple[str, str] | None:
    """Describe why a driver is not yet allowed to receive new work."""
    if driver.is_verified:
        return None
    if driver.documents_submitted:
        return (
            "Hujjatlaringiz administrator tekshiruvida. Tasdiqlanishini kuting.",
            "verification_pending",
        )
    return "Avval barcha haydovchi hujjatlarini yuboring.", "documents_required"


def _driver_verification_denied(driver: Driver) -> web.Response | None:
    """Return a fail-closed response until an administrator approves documents."""
    issue = _driver_verification_issue(driver)
    if not issue:
        return None
    message, code = issue
    return web.json_response({"error": message, "code": code}, status=403)


def missing_driver_approval_requirements(driver: Driver) -> list[str]:
    """Return evidence missing before an administrator may approve a driver.

    Legacy Telegram registrations may have one file ID per document. Current app
    registrations must provide both private front/back images.
    """
    missing: list[str] = []
    if not driver.documents_submitted:
        missing.append("hujjatlar yuborilgani tasdig'i")
    if not (driver.car_model or "").strip():
        missing.append("mashina markasi")
    if not (driver.car_year or "").strip():
        missing.append("mashina yili")
    if not (driver.car_number or "").strip():
        missing.append("mashina davlat raqami")
    if not (driver.license_file_id or driver.license_photo_url):
        missing.append("guvohnoma (old tomoni)")
    if not driver.license_file_id and not driver.license_back_url:
        missing.append("guvohnoma (orqa tomoni)")
    if not (driver.tech_passport_file_id or driver.tech_passport_url):
        missing.append("texpasport (old tomoni)")
    if not driver.tech_passport_file_id and not driver.tech_passport_back_url:
        missing.append("texpasport (orqa tomoni)")
    return missing


def _today_str(now: datetime | None = None) -> str:
    """LOCAL calendar day of a stored naive-UTC instant.

    Used to decide whether `online_since` belongs to "today". With the previous UTC
    formatting a driver's online-time counter reset at 05:00 Tashkent instead of
    midnight.
    """
    return local_day_str(now or datetime.utcnow()) or ""


def compute_online_seconds_today(driver: Driver, now: datetime | None = None) -> int:
    """Total seconds the driver has been online TODAY, including the current session.

    `online_seconds_today` holds completed-session time for `online_day`. If the driver
    is currently online (`online_since` set) and it's still the same day, add the
    in-progress segment. Automatically returns 0 when the stored day is in the past.
    """
    now = now or datetime.utcnow()
    today = _today_str(now)
    base = driver.online_seconds_today or 0
    # Accumulator belongs to a previous day -> today starts fresh.
    if driver.online_day and driver.online_day != today:
        base = 0
    elif not driver.online_day:
        base = base if driver.online_seconds_today else 0
    extra = 0
    if driver.online_since:
        # Only count the live segment if it started today.
        if _today_str(driver.online_since) == today:
            extra = max(0, int((now - driver.online_since).total_seconds()))
    return base + extra


def _norm_phone(phone: str | None) -> str:
    """Normalize a phone to '+<digits>' for comparison."""
    digits = "".join(ch for ch in (phone or "") if ch.isdigit())
    return ("+" + digits) if digits else ""


def _is_test_driver(phone: str | None) -> bool:
    """Whitelisted test phone -> can use the app without documents."""
    if not phone:
        return False
    target = _norm_phone(phone)
    return any(_norm_phone(p) == target for p in config.TEST_DRIVER_PHONES)


def _ensure_test_driver(session, phone: str, telegram_id: int | None = None,
                        first_name: str = "") -> Driver | None:
    """Find or create a Driver row for a whitelisted test phone (no documents needed)."""
    norm = _norm_phone(phone)
    driver = None
    if telegram_id:
        driver = session.query(Driver).filter_by(telegram_id=telegram_id).first()
    if not driver:
        for d in session.query(Driver).all():
            if _norm_phone(d.phone) == norm:
                driver = d
                break
    if not driver:
        # telegram_id is required & unique; fall back to the phone digits if absent.
        tg = telegram_id or int(norm.lstrip("+") or "0")
        driver = Driver(
            telegram_id=tg,
            phone=norm,
            first_name=first_name or "Test Haydovchi",
            car_model="Chevrolet Cobalt",
            car_number="75 A 777 AA",
            car_year="2024",
            balance=100000,
            documents_submitted=True,
            is_verified=True,
        )
        session.add(driver)
        session.commit()
        session.refresh(driver)
    else:
        changed = False
        if not driver.documents_submitted:
            driver.documents_submitted = True
            changed = True
        if not driver.is_verified:
            driver.is_verified = True
            changed = True
        if not driver.car_model:
            driver.car_model = "Chevrolet Cobalt"
            changed = True
        if not driver.car_number:
            driver.car_number = "75 A 777 AA"
            changed = True
        if not driver.car_year:
            driver.car_year = "2024"
            changed = True
        if (driver.balance or 0) < 50000:
            driver.balance = 100000
            changed = True
        if telegram_id and not driver.telegram_id:
            driver.telegram_id = telegram_id
            changed = True
        if changed:
            session.commit()
            session.refresh(driver)

    # Ensure the test driver has at least one active order so Google Play reviewers
    # can test both the active-order map/tracking screen and available orders.
    try:
        has_active = (
            session.query(Order)
            .filter(
                Order.driver_id == driver.id,
                Order.status.in_(["accepted", "in_progress"]),
            )
            .first()
        )
        if not has_active:
            demo_order = Order(
                passenger_phone="+998901234567",
                passenger_name="Test Yo'lovchi",
                service_type="taxi",
                from_city="Termiz",
                to_city="Denov",
                from_address="Termiz, Markaziy avtovokzal",
                to_address="Denov, Марказий бозор",
                from_lat=37.2242,
                from_lon=67.2783,
                to_lat=38.2675,
                to_lon=67.8989,
                person_count=1,
                price=60000,
                commission=6000,
                departure_time="Hozir",
                status="accepted",
                driver_id=driver.id,
                accepted_at=datetime.utcnow(),
                source="app",
            )
            session.add(demo_order)
            session.commit()
    except Exception:
        session.rollback()

    return driver


def _grant_free_trial_if_eligible(session, driver: Driver) -> None:
    """Give the first `FREE_TRIAL_DRIVER_LIMIT` drivers `FREE_TRIAL_DAYS` of free service.

    Launch terms are the first 50 drivers for 30 days; both numbers are admin-editable, so
    this deliberately reads them at call time rather than baking a duration into the name.

    Called at login. Idempotent per driver (only acts when subscription_until is None).
    The global cap is enforced with an ATOMIC conditional UPDATE on the Setting counter,
    so concurrent first-logins can't exceed the limit (works on SQLite and Postgres).
    """
    # Admin-configurable limit/length (Settings page), falling back to env constants.
    trial_limit = get_free_trial_limit(session)
    trial_days = get_free_trial_days(session)
    if trial_limit <= 0 or trial_days <= 0:
        return
    # Already decided for this driver (granted before, or trial already used/expired).
    if driver.subscription_until is not None:
        return

    from sqlalchemy import text
    try:
        # Ensure the counter row exists and holds a clean integer. If it was somehow
        # written with a non-numeric value, reset it to a safe numeric value so the
        # CAST(value AS INTEGER) in the atomic UPDATE below can never raise.
        row = session.query(Setting).filter_by(key=_FREE_TRIAL_SETTING_KEY).first()
        if not row:
            try:
                session.add(Setting(key=_FREE_TRIAL_SETTING_KEY, value="0"))
                session.commit()
            except Exception:
                session.rollback()
        else:
            try:
                int(str(row.value).strip())
            except (TypeError, ValueError):
                row.value = "0"
                try:
                    session.commit()
                except Exception:
                    session.rollback()

        # Atomically claim a slot only if we're still under the limit.
        result = session.execute(
            text(
                "UPDATE settings SET value = CAST(value AS INTEGER) + 1 "
                "WHERE key = :k AND CAST(value AS INTEGER) < :lim"
            ),
            {"k": _FREE_TRIAL_SETTING_KEY, "lim": trial_limit},
        )
        session.commit()

        if (result.rowcount or 0) > 0:
            driver.subscription_until = datetime.utcnow() + timedelta(days=trial_days)
            session.commit()
    except Exception:
        session.rollback()


def _create_driver_token(driver: Driver) -> str:
    """Create JWT token for driver. `sub` MUST be a string (PyJWT >= 2.10)."""
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(driver.id),
        "telegram_id": driver.telegram_id,
        "phone": driver.phone,
        "role": "driver",
        "iat": now,
        "exp": now + timedelta(days=config.JWT_EXPIRES_DAYS),
    }
    return jwt.encode(payload, config.JWT_SECRET, algorithm=config.JWT_ALGORITHM)


def _decode_driver_token(token: str) -> dict | None:
    try:
        try:
            payload = jwt.decode(
                token, config.JWT_SECRET, algorithms=[config.JWT_ALGORITHM],
                leeway=60,
                options={"verify_sub": False},
            )
        except TypeError:
            # Older PyJWT without verify_sub option.
            payload = jwt.decode(
                token, config.JWT_SECRET, algorithms=[config.JWT_ALGORITHM], leeway=60
            )
        if payload.get("role") != "driver":
            logger.warning("Driver JWT rejected: unexpected role=%r", payload.get("role"))
            return None
        return payload
    except jwt.ExpiredSignatureError:
        logger.warning("Driver JWT rejected: token expired")
        return None
    except Exception as e:
        logger.warning("Driver JWT rejected: %s", type(e).__name__)
        return None


def _get_driver_from_request(request: web.Request) -> Driver | None:
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("Bearer "):
        logger.warning("Driver auth missing Bearer header (path=%s)", request.path)
        return None
    payload = _decode_driver_token(auth[7:])
    if not payload:
        return None

    try:
        driver_id = int(payload["sub"])
    except (KeyError, TypeError, ValueError):
        return None

    session = get_session()
    try:
        driver = session.query(Driver).filter_by(id=driver_id).first()
        if driver and not driver.is_blocked:
            return driver
        logger.warning(
            "Driver auth rejected for id=%s (exists=%s blocked=%s path=%s)",
            driver_id, bool(driver), bool(driver and driver.is_blocked), request.path,
        )
    finally:
        session.close()
    return None


def _is_incomplete_driver_profile(driver: Driver) -> bool:
    """Return True if a Google driver shell has not yet saved a real phone number."""
    effective_phone = (driver.contact_phone or driver.phone or "").strip()
    return not effective_phone or effective_phone.startswith("google:")


def require_driver(handler=None, *, allow_incomplete_profile: bool = False):
    """Decorator: require valid driver JWT and attach driver to request.

    Rejects incomplete Google driver shells with 401 on every endpoint unless
    `allow_incomplete_profile=True` is explicitly set on onboarding/linking routes.
    """
    def decorator(fn):
        async def wrapper(request: web.Request):
            driver = _get_driver_from_request(request)
            if not driver:
                return web.json_response(
                    {"error": "Avtorizatsiya talab qilinadi"}, status=401
                )
            if not allow_incomplete_profile and _is_incomplete_driver_profile(driver):
                return web.json_response(
                    {
                        "error": "Ro'yxatdan o'tish yakunlanmagan",
                        "code": "profile_incomplete",
                    },
                    status=401,
                )
            request["driver"] = driver
            return await fn(request)
        return wrapper

    if handler is not None:
        return decorator(handler)
    return decorator


async def get_car_models(request: web.Request) -> web.Response:
    """GET /api/car-models - the same car-model list the bot offers at registration.

    Public (no auth) so the driver app's model picker matches the bot exactly.
    Returns {"models": [...all...], "popular": [...popular...]}.
    """
    from app import car_models as _cm
    return web.json_response({
        "models": _cm.get_all_models(),
        "popular": _cm.get_popular_models(),
    })


async def driver_login(request: web.Request) -> web.Response:
    """Reject the removed telegram-id-only login flow.

    Telegram IDs are public identifiers, not authentication credentials. Keeping this
    endpoint as an explicit 410 gives old app versions a useful upgrade message without
    ever issuing a token. Current clients use OTP or signed Telegram auth.
    """
    return web.json_response(
        {
            "error": "Bu kirish usuli xavfsizlik sababli o'chirilgan. Ilovani yangilang.",
            "code": "legacy_login_removed",
        },
        status=410,
    )


async def driver_request_otp(request: web.Request) -> web.Response:
    """POST /api/driver/request-otp
    Body: {"phone": "+998901234567"}
    Sends OTP via SMS or Telegram bot. Driver must be already registered.
    """
    from app.services.otp import create_and_send_otp, normalize_phone

    try:
        data = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON"}, status=400)

    phone_raw = (data.get("phone") or "").strip()
    if not phone_raw:
        return web.json_response({"error": "Telefon raqam kerak"}, status=400)

    phone = normalize_phone(phone_raw)
    if not phone.startswith("+998") or len(phone) != 13:
        return web.json_response(
            {"error": "Telefon formati: +998XXXXXXXXX"},
            status=400,
        )

    session = get_session()
    try:
        # Check that driver exists
        driver = session.query(Driver).filter(
            Driver.phone.in_([phone, phone.lstrip("+"), "+" + phone.lstrip("+")])
        ).first()

        if _is_test_driver(phone):
            driver = _ensure_test_driver(session, phone)

        if not driver:
            # If the user already started the Telegram bot as a passenger (User row with telegram_id)
            # or if SMS/mock OTP provider is active, create the unverified Driver row right here
            # so they can complete Rizo Go-style document onboarding directly inside the app.
            existing_user = (
                session.query(User)
                .filter(User.phone.in_([phone, phone.lstrip("+"), "+" + phone.lstrip("+")]))
                .first()
            )
            if existing_user and existing_user.telegram_id:
                driver = Driver(
                    telegram_id=existing_user.telegram_id,
                    phone=phone,
                    first_name=existing_user.first_name,
                    last_name=existing_user.last_name,
                    documents_submitted=False,
                    is_verified=False,
                )
                session.add(driver)
                session.commit()
                session.refresh(driver)
            elif config.OTP_PROVIDER != "telegram":
                synthetic_tg = -abs(int(phone.lstrip("+") or "0"))
                driver = Driver(
                    telegram_id=synthetic_tg,
                    phone=phone,
                    documents_submitted=False,
                    is_verified=False,
                )
                session.add(driver)
                session.commit()
                session.refresh(driver)

        if not driver:
            return web.json_response({
                "error": (
                    "Bu telefon raqam ro'yxatda yo'q. "
                    "Avval botga (@termizsariosiyotaxi_bot) /start yuborib raqamingizni ulashing, "
                    "so'ng ilovada hujjatlaringizni yuklang"
                ),
                "code": "not_registered",
            }, status=404)

        if driver.is_blocked:
            return web.json_response({"error": "Akkauntingiz bloklangan"}, status=403)

        bot = request.app.get("bot")
        result = await create_and_send_otp(
            session, phone, bot=bot, recipient_type="driver"
        )
        # For whitelisted test phones (e.g. Google Play Review), ensure a predictable
        # OTP code is always active even when Telegram/SMS delivery is unavailable on
        # the reviewer's test device.
        if _is_test_driver(phone) and config.TEST_DRIVER_OTP_CODE:
            from app.models import OtpCode
            session.query(OtpCode).filter(
                OtpCode.phone == phone,
                OtpCode.is_used == False,  # noqa: E712
            ).update({"is_used": True})
            session.add(
                OtpCode(
                    phone=phone,
                    code=config.TEST_DRIVER_OTP_CODE,
                    purpose="driver",
                    expires_at=datetime.utcnow() + timedelta(minutes=config.OTP_EXPIRES_MINUTES),
                )
            )
            session.commit()
            result = {
                "success": True,
                "message": "Tasdiqlash kodi tayyor",
                "dev_code": config.TEST_DRIVER_OTP_CODE if config.OTP_EXPOSE_DEV_CODE else None,
            }
    finally:
        session.close()

    response = {
        "success": result["success"],
        "message": result["message"],
        "phone": phone,
    }
    if not result["success"]:
        response["error"] = result["message"]
    if result.get("dev_code"):
        response["dev_code"] = result["dev_code"]

    return web.json_response(response, status=200 if result["success"] else 400)


async def driver_verify_otp(request: web.Request) -> web.Response:
    """POST /api/driver/verify-otp
    Body: {"phone": "+998...", "code": "123456"}
    Returns: JWT token for driver.
    """
    import hmac

    from app.services.otp import normalize_phone
    from app.services.otp import verify_otp as verify_otp_fn

    try:
        data = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON"}, status=400)

    phone_raw = data.get("phone", "")
    code = str(data.get("code", "")).strip()

    if not phone_raw or not code:
        return web.json_response({"error": "Telefon va kod kerak"}, status=400)

    phone = normalize_phone(phone_raw)

    session = get_session()
    try:
        # Only a code issued by the DRIVER flow may mint driver credentials.
        ok, msg = verify_otp_fn(session, phone, code, purpose="driver")
        if (
            not ok
            and _is_test_driver(phone)
            and config.TEST_DRIVER_OTP_CODE
            and hmac.compare_digest(code.encode(), config.TEST_DRIVER_OTP_CODE.encode())
        ):
            ok = True

        if not ok:
            return web.json_response({"error": msg}, status=400)

        driver = session.query(Driver).filter(
            Driver.phone.in_([phone, phone.lstrip("+"), "+" + phone.lstrip("+")])
        ).first()

        if _is_test_driver(phone):
            driver = _ensure_test_driver(session, phone)

        if not driver:
            return web.json_response(
                {"error": "Haydovchi topilmadi. Botga /start yuboring"},
                status=404,
            )
        if driver.is_blocked:
            return web.json_response({"error": "Akkauntingiz bloklangan"}, status=403)

        if (config.REQUIRE_DRIVER_DOCUMENTS and not driver.documents_submitted
                and not _is_test_driver(driver.phone)):
            # Documents are still required. Instead of locking the driver out (and
            # sending them to the bot), authenticate them anyway — issue a token —
            # and flag the response so the app opens the in-app document upload
            # screen. The driver can finish onboarding entirely inside the app.
            # Grant the free trial even while documents are still pending, so drivers
            # who pre-registered in the bot receive their 1-month bonus on first app
            # entry (previously this early-return skipped the grant entirely).
            _grant_free_trial_if_eligible(session, driver)
            token = _create_driver_token(driver)
            return web.json_response({
                "success": True,
                "documents_required": True,
                "token": token,
                "driver": _serialize_driver(driver),
            })

        from datetime import datetime
        driver.last_active = datetime.utcnow()
        session.commit()
        _grant_free_trial_if_eligible(session, driver)
        session.refresh(driver)

        token = _create_driver_token(driver)
        return web.json_response({
            "success": True,
            "token": token,
            "driver": _serialize_driver(driver),
        })
    finally:
        session.close()


def _serialize_driver(d: Driver) -> dict:
    return {
        "id": d.id,
        "telegram_id": d.telegram_id,
        "phone": d.phone,
        "contact_phone": d.contact_phone,
        "first_name": d.first_name,
        "last_name": d.last_name,
        "pinfl": d.pinfl,
        "car_model": d.car_model,
        "car_number": d.car_number,
        "car_color": d.car_color,
        "car_year": d.car_year,
        "profile_photo_url": d.profile_photo_url,
        # Identity documents are exposed only through authenticated owner endpoints.
        "license_photo_url": "/api/driver/documents/license" if d.license_photo_url else None,
        "license_back_url": "/api/driver/documents/license-back" if d.license_back_url else None,
        "tech_passport_url": "/api/driver/documents/tech-passport" if d.tech_passport_url else None,
        "tech_passport_back_url": (
            "/api/driver/documents/tech-passport-back" if d.tech_passport_back_url else None
        ),
        "car_photo_url": d.car_photo_url,
        # Whether the registration documents/photos collected by the bot are present.
        "has_license_doc": bool(d.license_file_id or d.license_photo_url),
        "has_tech_passport_doc": bool(d.tech_passport_file_id or d.tech_passport_url),
        "seats": d.seats or 4,
        "balance": d.balance,
        "rating": d.rating,
        # How many passengers have actually rated this driver. Without it the app cannot
        # tell "5.0 because nobody has rated yet" (the DB default) from "5.0 earned across
        # 40 rides", so the profile screen had no honest way to show a rating at all.
        "rating_count": d.rating_count or 0,
        "total_orders": d.total_orders,
        "is_online": d.is_online,
        "documents_submitted": bool(d.documents_submitted),
        # True when the app must show the in-app document upload screen before
        # granting access (config gate, not yet submitted, not a test driver).
        "documents_required": bool(
            config.REQUIRE_DRIVER_DOCUMENTS
            and not d.documents_submitted
            and not _is_test_driver(d.phone)
        ),
        "is_verified": bool(d.is_verified),
        "has_push_token": bool(d.push_token),
        "subscription_until": iso_utc(d.subscription_until),
        "has_active_subscription": _subscription_active(d),
        "subscription_days_left": _subscription_days_left(d),
    }


async def _notify_admin_documents_ready(request: web.Request, payload: dict) -> None:
    """Best-effort admin ping. Deliberately cannot fail the driver's submission.

    Runs after the commit and outside the DB session, and swallows everything: a Telegram
    outage or a missing bot must never turn a successful document submission into an error
    the driver sees. `app["bot"]` is absent on an API-only deployment.
    """
    bot = request.app.get("bot")
    if not bot or not config.ADMIN_ID:
        return
    try:
        from app.bot.notifications import notify_admin_driver_documents

        await notify_admin_driver_documents(bot, **payload)
    except Exception as e:
        logger.error("Could not notify admin about submitted documents: %s", e)


@require_driver(allow_incomplete_profile=True)
async def submit_documents(request: web.Request) -> web.Response:
    """POST /api/driver/documents/submit

    Marks the driver's documents as submitted AFTER they've uploaded the required
    photos in the app (license + tech passport + car photo). This replaces the old
    bot-only document flow: the driver can now finish onboarding inside the app.
    """
    driver: Driver = request["driver"]
    session = get_session()
    notify_payload = None
    try:
        d = session.query(Driver).filter_by(id=driver.id).first()
        if not d:
            return web.json_response({"error": "Haydovchi topilmadi"}, status=404)
        # Require car info + the key document photos (both sides) before unlocking.
        missing = missing_driver_approval_requirements(d)
        # Submission itself is what sets this flag, so it cannot be a prerequisite here.
        missing = [item for item in missing if item != "hujjatlar yuborilgani tasdig'i"]
        if missing:
            return web.json_response(
                {"error": "Avval quyidagilarni to'ldiring: " + ", ".join(missing)},
                status=400,
            )
        # Read the flag BEFORE setting it: this endpoint can be called again (a retry, a
        # re-upload, a second tap) and the admin should be told once, not once per call.
        already_submitted = bool(d.documents_submitted)
        d.documents_submitted = True
        d.last_active = datetime.utcnow()
        session.commit()
        # Ensure the 1-month bonus is granted once onboarding completes — covers
        # bot-registered drivers who may have entered before the grant ran at login.
        _grant_free_trial_if_eligible(session, d)
        session.refresh(d)
        if not already_submitted:
            # Collected while the session is open; the notification is sent after it closes.
            notify_payload = {
                "driver_id": d.id,
                "telegram_id": d.telegram_id,
                "phone": d.phone,
                "data": {
                    "first_name": d.first_name,
                    "last_name": d.last_name,
                    "car_model": d.car_model,
                    "car_color": d.car_color,
                    "car_number": d.car_number,
                    "car_year": d.car_year,
                },
            }
        payload = _serialize_driver(d)
    finally:
        session.close()

    if notify_payload:
        await _notify_admin_documents_ready(request, notify_payload)
    return web.json_response({"success": True, "driver": payload})


def _serialize_order(o: Order, include_passenger: bool = False) -> dict:
    """Serialize an order for the driver app.

    Privacy: the passenger PHONE is only included when include_passenger=True, which
    happens AFTER the driver accepts the order (active/detail views). In the available
    list the driver sees the passenger NAME, the route and the departure time only.
    """
    data = {
        "id": o.id,
        "service_type": o.service_type,
        "from_city": o.from_city,
        "to_city": o.to_city,
        "from_address": o.from_address,
        "to_address": o.to_address,
        "from_lat": o.from_lat,
        "from_lon": o.from_lon,
        "to_lat": o.to_lat,
        "to_lon": o.to_lon,
        "person_count": o.person_count,
        "price": o.price,
        "commission": o.commission,
        # Discounts applied and the cash the driver should COLLECT. Must match the figure
        # the passenger app shows, so it comes from the shared helper -- a promo discount
        # is cash the driver must NOT ask for.
        "bonus_used": o.bonus_used or 0,
        "promo_discount": o.promo_discount or 0,
        "payable": passenger_payable(o),
        # Whether the passenger opted to spend bonus. The discount itself is only computed
        # when a driver accepts, so BEFORE acceptance `bonus_used` is still 0 and `payable`
        # equals the price: the app needs this flag to warn that the amount to collect may
        # drop, instead of the figure appearing to change by itself after accepting.
        "use_bonus": bool(o.use_bonus),
        # Commission net of those discounts -- what the scheduler actually deducts. Exposed
        # separately from gross `commission` because the two differ on a discounted ride and
        # the driver was being shown the gross figure while being charged the net one.
        "commission_effective": effective_commission(o),
        "departure_time": o.departure_time,
        "status": o.status,
        "note": o.note,
        "payment_method": (
            "card"
            if "karta" in f"{o.note or ''} {o.parcel_note or ''}".lower()
            else "cash"
        ),
        "passenger_name": o.passenger_name,
        "passenger_photo_url": (o.passenger.profile_photo_url if o.passenger else None),
        # Whether this ride's passenger can be rated at all. rate-passenger requires
        # Order.passenger_id, and bot-placed orders frequently carry only a Telegram id
        # with no User row behind it. A boolean rather than the raw id: the app only needs
        # to know whether to offer the rating, not who the passenger is internally.
        "can_rate_passenger": bool(o.passenger_id),
        "has_roof_rack": bool(o.has_roof_rack),
        "female_only": bool(o.female_only),
        "front_seat": bool(getattr(o, "front_seat", False)),
        "pickup_type": getattr(o, "pickup_type", None) or "door",
        "landmark": getattr(o, "landmark", None),
        "source": o.source,
        "target_driver_id": o.target_driver_id,
        "commission_charged": bool(o.commission_charged),
        "created_at": iso_utc(o.created_at),
        "accepted_at": iso_utc(o.accepted_at),
    }
    if o.service_type == "parcel":
        data["parcel_recipient_name"] = o.parcel_recipient_name
        data["parcel_payer"] = o.parcel_payer
        data["parcel_type"] = o.parcel_type
        data["parcel_note"] = o.parcel_note
        if include_passenger:
            data["parcel_recipient_phone"] = o.parcel_recipient_phone
    if include_passenger:
        data["passenger_phone"] = o.passenger_phone
    return data


@require_driver
async def driver_me(request: web.Request) -> web.Response:
    driver: Driver = request["driver"]
    effective_phone = (driver.contact_phone or driver.phone or "").strip()
    if not effective_phone or effective_phone.startswith("google:"):
        return web.json_response(
            {
                "error": "Ro'yxatdan o'tish yakunlanmagan",
                "code": "profile_incomplete",
            },
            status=401,
        )
    payload = _serialize_driver(driver)
    # The order-accept floor, so the app stops hardcoding it. Three screens had their own
    # `20000` literal, which meant changing the threshold — here or in the admin panel's
    # `min_balance` setting — left the app enforcing and displaying the old number.
    # Added here rather than in _serialize_driver because that serializer is also used for
    # admin driver LISTS, where this would cost one settings query per row.
    payload["min_balance"] = get_min_driver_balance()
    return web.json_response(payload)


@require_driver(allow_incomplete_profile=True)
async def driver_update_me(request: web.Request) -> web.Response:
    """PATCH /api/driver/me - update the driver's own registration details.

    Used by the in-app driver-info form (filled after bot registration). Accepts any of:
    first_name, last_name, pinfl, car_number, car_model, car_year. The car photo is NOT
    handled here (driver photo / tech-passport / license are separate upload endpoints).
    Saving never locks the driver out: documents_submitted is left untouched.
    """
    driver: Driver = request["driver"]
    try:
        data = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON"}, status=400)

    from app import car_models as _cm

    session = get_session()
    try:
        d = session.query(Driver).filter_by(id=driver.id).first()
        if not d:
            return web.json_response({"error": "Haydovchi topilmadi"}, status=404)

        if "first_name" in data:
            d.first_name = (str(data.get("first_name") or "")).strip() or None
        if "last_name" in data:
            d.last_name = (str(data.get("last_name") or "")).strip() or None
        if "contact_phone" in data:
            from app.services.otp import create_and_send_otp, normalize_phone
            cp = normalize_phone(str(data.get("contact_phone") or "")) if data.get("contact_phone") else ""
            if cp and not (cp.startswith("+998") and len(cp) == 13):
                return web.json_response({"error": "Telefon raqam noto'g'ri"}, status=400)
            if cp and (d.phone or "").startswith("google:"):
                existing_phone = (
                    session.query(Driver)
                    .filter(
                        or_(Driver.phone == cp, Driver.contact_phone == cp),
                        Driver.id != d.id,
                    )
                    .first()
                )
                if existing_phone:
                    if existing_phone.is_blocked:
                        return web.json_response(
                            {"error": "Bu raqamga tegishli haydovchi hisobi bloklangan"},
                            status=403,
                        )
                    g_id = d.google_id or (d.telegram_id if (d.telegram_id or 0) < 0 else None)
                    existing_g_id = existing_phone.google_id or (
                        existing_phone.telegram_id
                        if (existing_phone.telegram_id or 0) < 0
                        else None
                    )
                    if existing_g_id and g_id and existing_g_id != g_id:
                        return web.json_response(
                            {"error": "Bu telefon raqami boshqa Google akkauntga ulangan"},
                            status=409,
                        )
                    target_phone = (
                        existing_phone.phone
                        if existing_phone.phone and not existing_phone.phone.startswith("google:")
                        else cp
                    )
                    bot = request.app.get("bot")
                    otp_res = await create_and_send_otp(
                        session,
                        target_phone,
                        bot=bot,
                        recipient_type="driver",
                        purpose="driver",
                    )
                    if not otp_res.get("success"):
                        return web.json_response(
                            {
                                "success": False,
                                "error": otp_res.get("message")
                                or "Bu raqamda eski haydovchi hisobi bor. Uni ulash uchun avval Telegram botga /start yuboring.",
                                "code": "link_otp_failed",
                                **(
                                    {"retry_after": otp_res["retry_after"]}
                                    if otp_res.get("retry_after")
                                    else {}
                                ),
                            },
                            status=400,
                        )
                    bot_username = (getattr(config, "BOT_USERNAME", "") or "termizsariosiyotaxi_bot").lstrip("@")
                    delivery = config.OTP_PROVIDER
                    if delivery == "telegram":
                        link_msg = (
                            f"Bu raqamda eski haydovchi hisobingiz topildi. Tasdiqlash kodi Telegram bot "
                            f"(@{bot_username}) orqali yuborildi. Ma'lumotlaringizni saqlab qolish "
                            f"uchun botga kelgan 6 xonali kodni kiriting."
                        )
                    elif delivery in ("eskiz", "twilio"):
                        link_msg = (
                            f"Bu raqamda eski haydovchi hisobingiz topildi. Tasdiqlash kodi {target_phone} "
                            f"raqamiga SMS orqali yuborildi. Ma'lumotlaringizni saqlab qolish "
                            f"uchun kelgan 6 xonali kodni kiriting."
                        )
                    else:
                        link_msg = (
                            "Bu raqamda eski haydovchi hisobingiz topildi. Ma'lumotlaringizni saqlab "
                            "qolish uchun yuborilgan 6 xonali tasdiqlash kodini kiriting."
                        )
                    return web.json_response(
                        {
                            "success": False,
                            "link_verification_required": True,
                            "phone": target_phone,
                            "delivery": delivery,
                            "bot_username": bot_username if delivery == "telegram" else None,
                            "retry_after": int(getattr(config, "OTP_RESEND_COOLDOWN_SECONDS", 60) or 60),
                            "message": link_msg,
                            **(
                                {"dev_code": otp_res["dev_code"]}
                                if otp_res.get("dev_code")
                                else {}
                            ),
                        }
                    )
                d.phone = cp
            d.contact_phone = cp or None
        if "pinfl" in data:
            pinfl = "".join(ch for ch in str(data.get("pinfl") or "") if ch.isdigit())
            if pinfl and len(pinfl) != 14:
                return web.json_response(
                    {"error": "JSHSHIR 14 ta raqamdan iborat bo'lishi kerak"}, status=400
                )
            d.pinfl = pinfl or None
        if "car_number" in data:
            d.car_number = (str(data.get("car_number") or "")).strip().upper() or None
        if "car_model" in data:
            model = (str(data.get("car_model") or "")).strip()
            if model and not _cm.is_valid_model(model):
                return web.json_response(
                    {"error": "Bu model qabul qilinmaydi"}, status=400
                )
            d.car_model = model or None
        if "car_color" in data:
            d.car_color = (str(data.get("car_color") or "")).strip()[:50] or None
        if "car_year" in data:
            year = (str(data.get("car_year") or "")).strip()
            if year:
                if not (year.isdigit() and 1980 <= int(year) <= datetime.utcnow().year + 1):
                    return web.json_response({"error": "Yilni to'g'ri kiriting"}, status=400)
            d.car_year = year or None

        from sqlalchemy.exc import IntegrityError

        d.last_active = datetime.utcnow()
        try:
            session.commit()
        except IntegrityError:
            session.rollback()
            return web.json_response(
                {"error": "Bu telefon raqami allaqachon ro'yxatdan o'tgan"}, status=409
            )
        session.refresh(d)
        return web.json_response({"success": True, "driver": _serialize_driver(d)})
    except Exception:
        session.rollback()
        logger.exception("Failed to update driver profile")
        return web.json_response(
            {"error": "Ma'lumotlarni saqlashda xatolik yuz berdi"}, status=500
        )
    finally:
        session.close()


@require_driver
async def driver_set_online(request: web.Request) -> web.Response:
    """POST /api/driver/online  Body: {"online": true}

    Also tracks today's online time: when going online we record `online_since`;
    when going offline we add the elapsed seconds to `online_seconds_today` (resetting
    the accumulator if the day rolled over)."""
    driver: Driver = request["driver"]
    try:
        data = await request.json()
    except Exception:
        data = {}

    online = bool(data.get("online", True))

    session = get_session()
    try:
        d = session.query(Driver).filter_by(id=driver.id).first()
        if d:
            if online:
                denied = _driver_verification_denied(d)
                if denied:
                    d.is_online = False
                    d.online_since = None
                    session.commit()
                    return denied
            now = datetime.utcnow()
            today = _today_str(now)

            # Roll over the accumulator at the start of a new day.
            if d.online_day != today:
                d.online_seconds_today = 0
                d.online_day = today

            if online:
                # Starting (or refreshing) an online session.
                if not d.online_since:
                    d.online_since = now
            else:
                # Going offline -> bank the elapsed segment.
                if d.online_since:
                    if _today_str(d.online_since) == today:
                        elapsed = max(0, int((now - d.online_since).total_seconds()))
                        d.online_seconds_today = (d.online_seconds_today or 0) + elapsed
                    d.online_since = None

            d.is_online = online
            d.last_active = now
            session.commit()
            return web.json_response({
                "success": True,
                "is_online": online,
                "online_seconds_today": compute_online_seconds_today(d, now),
            })
        return web.json_response({"success": True, "is_online": online})
    finally:
        session.close()


@require_driver
async def driver_update_location(request: web.Request) -> web.Response:
    """POST /api/driver/location  Body: {"lat": .., "lon": ..}

    Called periodically by the driver app while on an active order. Stores the driver's
    current position and broadcasts it over WebSocket to the passenger(s) of the
    driver's active orders so they can watch the car move on the map in real time.
    """
    driver: Driver = request["driver"]
    try:
        data = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON"}, status=400)

    try:
        lat = float(data.get("lat"))
        lon = float(data.get("lon"))
    except (TypeError, ValueError):
        return web.json_response({"error": "lat/lon kerak"}, status=400)

    session = get_session()
    active_orders = []
    # Captured inside the session and returned to the caller; see the response comment.
    active_count = 0
    try:
        d = session.query(Driver).filter_by(id=driver.id).first()
        if not d:
            return web.json_response({"error": "Haydovchi topilmadi"}, status=404)
        d.current_lat = lat
        d.current_lon = lon
        d.location_updated_at = datetime.utcnow()
        d.last_active = datetime.utcnow()
        session.commit()

        # Find this driver's active orders so we know which passengers to notify.
        active_orders = (
            session.query(Order)
            .filter(
                Order.driver_id == d.id,
                Order.status.in_(["accepted", "in_progress"]),
            )
            .all()
        )
        # Build (order_id, passenger_id) pairs together so they stay aligned even
        # when some orders have no passenger_id (a plain zip of two separately
        # filtered lists could misalign and notify the wrong passenger).
        order_passenger_pairs = [
            (o.id, o.passenger_id) for o in active_orders if o.passenger_id
        ]
        active_count = len(active_orders)
    finally:
        session.close()

    # Broadcast outside the DB session.
    for o_id, p_id in order_passenger_pairs:
        try:
            await ws_manager.send_to_passenger(p_id, {
                "type": "driver_location",
                "order_id": o_id,
                "lat": lat,
                "lon": lon,
            })
        except Exception:
            pass

    # `active_orders` lets the driver app's background-location task stop itself once the
    # trip is over. That task outlives the app process by design (the Android foreground
    # service is started with killServiceOnDestroy: false), so if the driver force-quits
    # mid-trip no app code ever runs again to shut it down -- this count is what tells it to.
    # Purely additive: older clients ignore the field.
    return web.json_response({"success": True, "active_orders": active_count})


@require_driver
async def driver_orders_history(request: web.Request) -> web.Response:
    """GET /api/driver/orders/history?status=all|completed|cancelled&page=1&page_size=20

    Paginated list of the driver's finished trips (completed + cancelled) for the
    Order-history screen.
    """
    driver: Driver = request["driver"]
    status_filter = request.query.get("status", "all")
    try:
        page = max(1, int(request.query.get("page", "1")))
    except ValueError:
        page = 1
    try:
        page_size = min(50, max(1, int(request.query.get("page_size", "20"))))
    except ValueError:
        page_size = 20

    if status_filter == "completed":
        statuses = ["completed"]
    elif status_filter == "cancelled":
        statuses = ["cancelled"]
    else:
        statuses = ["completed", "cancelled"]

    session = get_session()
    try:
        q = (
            session.query(Order)
            .filter(Order.driver_id == driver.id, Order.status.in_(statuses))
        )
        total = q.count()
        orders = (
            q.order_by(Order.completed_at.desc(), Order.cancelled_at.desc(), Order.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
            .all()
        )

        # Discount reimbursements for this page, in one query (see the helper's docstring).
        from app.services.rewards import net_reimbursements_by_order
        reimbursements = net_reimbursements_by_order(session, [o.id for o in orders])

        def _hist(o: Order) -> dict:
            data = _serialize_order(o, include_passenger=True)
            data["completed_at"] = iso_utc(o.completed_at)
            data["cancelled_at"] = iso_utc(o.cancelled_at)
            # Net earnings, on the SAME basis as /api/driver/stats and
            # /api/driver/balance/history: the cash actually collected (which excludes any
            # bonus/promo discount), plus a discount reimbursement where the platform funded
            # the discount directly, minus the commission actually deducted.
            #
            # This was `price - commission`, i.e. gross on gross. On a discounted ride that
            # overstated the per-ride figure while the stats screen showed the correct
            # (lower) total, so the driver's two earnings screens contradicted each other.
            data["earned"] = (
                (
                    passenger_payable(o)
                    + reimbursements.get(o.id, 0)
                    - (effective_commission(o) if o.commission_collected else 0)
                )
                if o.status == "completed"
                else 0
            )
            return data

        return web.json_response({
            "orders": [_hist(o) for o in orders],
            "page": page,
            "page_size": page_size,
            "total": total,
            "has_more": page * page_size < total,
        })
    finally:
        session.close()


@require_driver
async def list_available_orders(request: web.Request) -> web.Response:
    """GET /api/driver/orders/available - new orders waiting for driver.

    Drivers with no balance (and no active free trial) receive NO orders and instead get
    a reminder to top up.
    """
    driver: Driver = request["driver"]
    session = get_session()
    try:
        d = session.query(Driver).filter_by(id=driver.id).first() or driver
        issue = _driver_verification_issue(d)
        if issue:
            message, code = issue
            return web.json_response({
                "orders": [],
                "can_receive": False,
                "is_online": False,
                "message": message,
                "code": code,
                "is_verified": bool(d.is_verified),
                "documents_submitted": bool(d.documents_submitted),
            })
        # Offline drivers receive NO new orders — they toggled themselves off. This
        # mirrors the create_order broadcast filter so the polled list can't leak
        # new orders to an offline driver.
        if not d.is_online:
            return web.json_response({
                "orders": [],
                "can_receive": True,
                "is_online": False,
                "is_verified": True,
                "documents_submitted": bool(d.documents_submitted),
                "message": "🔴 Siz oflayn rejimdasiz. Yangi zakaslarni olish uchun onlayn rejimni yoqing.",
            })
        min_balance = get_min_driver_balance(session)
        if not driver_can_accept(d, min_balance=min_balance):
            return web.json_response({
                "orders": [],
                "can_receive": False,
                "balance": d.balance or 0,
                "min_required": min_balance,
                "is_online": bool(d.is_online),
                "is_verified": True,
                "documents_submitted": bool(d.documents_submitted),
                "message": (
                    "⚠️ Balansingizda mablag' yetarli emas. Yangi zakaslarni olish uchun "
                    f"balansni kamida {min_balance:,} so'mga to'ldiring."
                ).replace(",", " "),
            })

        orders = (
            session.query(Order)
            .filter(Order.status == "new")
            .order_by(Order.created_at.desc())
            .limit(50)
            .all()
        )

        # Compute driver's current cabin state + active corridor from active non-parcel rides
        capacity = d.seats or 4
        active_nonparcel = (
            session.query(Order)
            .filter(
                Order.driver_id == d.id,
                Order.status.in_(["accepted", "in_progress"]),
                Order.service_type != "parcel",
            )
            .order_by(Order.accepted_at.desc())
            .all()
        )
        occupied = sum(
            capacity if ao.service_type == "full_car" else (ao.person_count or 1)
            for ao in active_nonparcel
        )
        occupied = min(capacity, max(0, occupied))
        active_corridor = (
            {
                "from_city": active_nonparcel[0].from_city,
                "to_city": active_nonparcel[0].to_city,
            }
            if active_nonparcel
            else None
        )

        corridor_from = request.query.get("corridor_from", "").strip()
        corridor_to = request.query.get("corridor_to", "").strip()
        include_transit = request.query.get("include_transit", "true").lower() != "false"

        from app.services.corridor import match_corridor_order

        ref_from = corridor_from or (active_corridor["from_city"] if active_corridor else "")
        ref_to = corridor_to or (active_corridor["to_city"] if active_corridor else "")

        serialized_orders = []
        for o in orders:
            item = _serialize_order(o)
            if ref_from and ref_to:
                kind = match_corridor_order(
                    ref_from, ref_to, o.from_city, o.to_city, include_transit=include_transit
                )
                item["corridor_match"] = kind
                # If the client explicitly requested corridor filtering, skip non-matches
                if corridor_from and corridor_to and kind is None:
                    continue
            serialized_orders.append(item)

        return web.json_response({
            "orders": serialized_orders,
            "can_receive": True,
            "is_online": bool(d.is_online),
            "has_push_token": bool(d.push_token),
            "is_verified": True,
            "documents_submitted": bool(d.documents_submitted),
            "cabin_occupied": occupied,
            "cabin_capacity": capacity,
            "active_corridor": active_corridor,
        })
    finally:
        session.close()


@require_driver
async def list_my_active(request: web.Request) -> web.Response:
    """GET /api/driver/orders/active - orders accepted by this driver."""
    driver: Driver = request["driver"]
    session = get_session()
    try:
        orders = (
            session.query(Order)
            .filter(
                Order.driver_id == driver.id,
                Order.status.in_(["accepted", "in_progress"]),
            )
            .order_by(Order.accepted_at.desc())
            .all()
        )
        return web.json_response({
            "orders": [_serialize_order(o, include_passenger=True) for o in orders],
        })
    finally:
        session.close()


@require_driver
async def accept_order(request: web.Request) -> web.Response:
    """POST /api/driver/orders/{id}/accept"""
    driver: Driver = request["driver"]
    order_id = int(request.match_info["id"])

    session = get_session()
    try:
        order = session.query(Order).filter_by(id=order_id).first()
        if not order:
            return web.json_response({"error": "Buyurtma topilmadi"}, status=404)
        if order.status != "new":
            return web.json_response({"error": "Buyurtma allaqachon olindi"}, status=400)

        # Lock the driver while checking active-order limits and balance so two
        # concurrent accepts by the same driver are serialized on PostgreSQL.
        d = (
            session.query(Driver)
            .filter_by(id=driver.id)
            .with_for_update()
            .first()
        )
        if not d:
            return web.json_response({"error": "Haydovchi topilmadi"}, status=404)
        denied = _driver_verification_denied(d)
        if denied:
            return denied

        from app.services.anti_fraud import get_driver_cancel_cooldown_remaining
        cooldown_min = get_driver_cancel_cooldown_remaining(session, d.id)
        if cooldown_min > 0:
            return web.json_response({
                "error": (
                    f"Oxirgi 24 soatda bir nechta zakasni bekor qilganingiz uchun "
                    f"yangi zakas olish vaqtincha cheklangan. Qolgan vaqt: {cooldown_min} daqiqa."
                ),
                "code": "cancel_cooldown",
                "cooldown_minutes": cooldown_min,
            }, status=429)

        # Active-order limit: a driver may hold up to MAX_ACTIVE_NONPARCEL_ORDERS active
        # taxi/full-car orders at once. Parcel (pochta) orders are UNLIMITED and don't
        # count toward the limit. The driver must close (complete) some orders before
        # taking more non-parcel ones.
        if order.service_type != "parcel":
            active_nonparcel_orders = (
                session.query(Order)
                .filter(
                    Order.driver_id == d.id,
                    Order.status.in_(["accepted", "in_progress"]),
                    Order.service_type != "parcel",
                )
                .all()
            )
            if len(active_nonparcel_orders) >= config.MAX_ACTIVE_NONPARCEL_ORDERS:
                return web.json_response({
                    "error": (
                        f"Sizda {config.MAX_ACTIVE_NONPARCEL_ORDERS} ta faol zakas bor. "
                        f"Yangi zakas olish uchun avval ularni yoping. "
                        f"(Pochta zakaslari cheklanmagan)"
                    ),
                    "code": "max_active",
                }, status=400)

            capacity = max(4, d.seats or 4)
            occupied_seats = sum(
                capacity if ao.service_type == "full_car" else (ao.person_count or 1)
                for ao in active_nonparcel_orders
            )
            needed_seats = (
                capacity if order.service_type == "full_car" else (order.person_count or 1)
            )
            if occupied_seats + needed_seats > capacity:
                return web.json_response({
                    "error": (
                        f"Mashinangizda bo'sh joy yetarli emas "
                        f"({occupied_seats}/{capacity} joy band, zakas uchun {needed_seats} ta joy kerak)."
                    ),
                    "code": "cabin_full",
                }, status=400)

            if getattr(order, "front_seat", False) and any(
                getattr(ao, "front_seat", False) for ao in active_nonparcel_orders
            ):
                return web.json_response({
                    "error": "Oldingi o'rindiq allaqachon boshqa yo'lovchi tomonidan band qilingan.",
                    "code": "front_seat_taken",
                }, status=400)

        now = datetime.utcnow()
        on_free_trial = _subscription_active(d, now)

        if not on_free_trial:
            # Minimum balance check (driver must have at least this much to accept any order)
            min_balance = get_min_driver_balance(session)
            if (d.balance or 0) < min_balance:
                return web.json_response({
                    "error": (
                        f"Zakas qabul qilish uchun balansingizda kamida "
                        f"{min_balance:,} so'm bo'lishi kerak. "
                        f"Hozir: {d.balance or 0:,} so'm"
                    ).replace(",", " "),
                    "balance": d.balance,
                    "min_required": min_balance,
                    "code": "min_balance",
                }, status=400)

            if (d.balance or 0) < (order.commission or 0):
                return web.json_response({
                    "error": f"Balans yetarli emas. Kerak: {order.commission} so'm",
                    "balance": d.balance,
                    "commission": order.commission,
                    "code": "insufficient",
                }, status=400)

        # Deferred commission (group C): we DO NOT deduct the commission now. A
        # background task charges it 15 minutes after acceptance (whether or not the
        # ride is completed), unless the driver is on the free trial. We still require
        # the minimum balance above so the driver can cover the upcoming charge.
        #
        # Atomic claim: only ONE driver can win the order. The UPDATE ... WHERE
        # status='new' guard prevents a check-then-commit race where two drivers
        # both pass the `status != "new"` check above before either commits.
        accepted_at = datetime.utcnow()
        claimed = (
            session.query(Order)
            .filter(Order.id == order_id, Order.status == "new")
            .update(
                {
                    "driver_id": d.id,
                    "driver_telegram_id": d.telegram_id,
                    "status": "accepted",
                    "accepted_at": accepted_at,
                    "commission_charged": False,
                },
                synchronize_session=False,
            )
        )
        if not claimed:
            session.rollback()
            return web.json_response({"error": "Buyurtma allaqachon olindi"}, status=400)

        # Keep order claim and bonus reservation in one transaction. PostgreSQL row locks
        # serialize wallet mutations; SQLite serializes the write transaction itself.
        session.refresh(order)
        if order.passenger_id:
            passenger = (
                session.query(User)
                .filter_by(id=order.passenger_id)
                .with_for_update()
                .first()
            )
            from app.services import rewards
            rewards.reserve_bonus_for_order(session, order, d, passenger)
        session.commit()
        session.refresh(order)
        session.refresh(d)

        # Notify passenger via WebSocket
        if order.passenger_id:
            driver_payload = _serialize_driver(d)
            # Passenger must see the driver's chosen contact number, not the raw
            # Telegram/identity phone (consistent with GET /api/orders/{id}).
            driver_payload["phone"] = d.contact_phone or d.phone
            # Deliberately carries no discount fields. The discount IS decided here, at
            # accept time, but the passenger app navigates to the order screen on this
            # event and fetches GET /api/orders/{id}, which already returns the
            # authoritative `payable`/`bonus_used`. Duplicating them in the event would add
            # a second source of truth that the bot accept path does not send at all.
            await ws_manager.send_to_passenger(order.passenger_id, {
                "type": "order_accepted",
                "order_id": order.id,
                "driver": driver_payload,
            })

        # Tell every OTHER driver the order is gone, so their incoming-order popup and
        # available list drop it immediately. Without this event a competing driver's
        # modal ran its full countdown on a dead order and the card lingered until the
        # next poll, ending in "Buyurtma allaqachon olindi" when they tapped accept.
        try:
            await ws_manager.broadcast_to_drivers({
                "type": "order_taken",
                "order_id": order.id,
                # So the winning driver's own client can ignore its own event.
                "driver_telegram_id": d.telegram_id,
            })
        except Exception as e:
            logger.debug("WS order_taken broadcast failed for order %s: %s", order.id, e)

        # Push notification
        try:
            from app.services.push import notify_passenger_order_accepted
            await notify_passenger_order_accepted(session, order, d)
        except Exception as e:
            # Best-effort push; the passenger also gets the WS event above.
            logger.debug("Push order_accepted to passenger %s failed: %s", order.passenger_id, e)

        # Remove the order's vitrina card from the Telegram group(s) now that it's accepted.
        try:
            from app.bot.notifications import delete_group_order_messages
            await delete_group_order_messages(request.app.get("bot"), order.id)
        except Exception:
            pass

        # Notify the admin via the Telegram bot that a driver accepted the order.
        try:
            bot = request.app.get("bot")
            if bot and config.ADMIN_ID:
                service_label = {
                    "parcel": "📦 Pochta",
                    "full_car": "🚗 To'liq mashina",
                }.get(order.service_type, "🚕 Taksi")
                driver_name = (d.first_name or "Haydovchi").strip()
                car = " · ".join(
                    p for p in [d.car_model, d.car_number] if p
                ) or "—"
                price_txt = (
                    f"{order.price:,}".replace(",", " ") + " so'm"
                    if order.price else "Kelishiladi"
                )
                admin_text = (
                    "✅ <b>Zakas qabul qilindi</b>\n\n"
                    f"🆔 Zakas #{order.id}\n"
                    f"👨‍✈️ Haydovchi: <b>{driver_name}</b> ({d.phone or '—'})\n"
                    f"🚗 {car}\n"
                    f"📍 {order.from_city or '—'} → {order.to_city or '—'}\n"
                    f"{service_label} · 💰 {price_txt}"
                )
                await bot.send_message(
                    config.ADMIN_ID, admin_text, parse_mode="HTML"
                )
        except Exception as e:
            logger.error(f"Admin accept notify failed: {e}")

        # If the order was created via the Telegram bot (or has passenger_telegram_id),
        # notify the passenger directly on Telegram with the driver & car details!
        if order.passenger_telegram_id:
            try:
                bot = request.app.get("bot")
                if bot:
                    from html import escape

                    from app.bot import keyboards as kb
                    driver_name = escape((" ".join(
                        p for p in [d.first_name, d.last_name] if p
                    ) or "Haydovchi").strip())
                    driver_phone = escape(str(d.contact_phone or d.phone or "—"))
                    car_info = escape(" · ".join(
                        p for p in [d.car_model, d.car_color, d.car_number] if p
                    ) or "—")
                    pax_msg = (
                        f"✅ <b>Haydovchi topildi! (Zakas #{order.id})</b>\n\n"
                        f"👨‍✈️ Haydovchi: <b>{driver_name}</b>\n"
                        f"📞 Telefon: <code>{driver_phone}</code>\n"
                        f"🚗 Mashina: <b>{car_info}</b>\n"
                        f"📍 Yo'nalish: <b>{escape(str(order.from_city or '—'))} ➔ {escape(str(order.to_city or '—'))}</b>\n\n"
                        "Haydovchi tez orada siz bilan bog'lanadi! 🚕"
                    )
                    await bot.send_message(
                        order.passenger_telegram_id,
                        pax_msg,
                        parse_mode="HTML",
                        reply_markup=kb.passenger_cancel(order.id),
                    )
            except Exception as e:
                logger.debug("Bot passenger accept notify failed for order %s: %s", order.id, e)

        # Reveal the passenger phone now that the driver accepted, and tell the app the
        # 15-minute contact window has started (countdown shown to the driver).
        return web.json_response({
            "success": True,
            "order": _serialize_order(order, include_passenger=True),
            "balance": d.balance,
            "commission_window_minutes": config.COMMISSION_WINDOW_MINUTES,
            "accepted_at": iso_utc(order.accepted_at),
        })
    finally:
        session.close()


@require_driver
async def mark_arrived(request: web.Request) -> web.Response:
    """POST /api/driver/orders/{id}/arrived

    The driver reached the pickup point and is waiting for the passenger.
    Sends a real-time WebSocket event, localized push notification, and
    Telegram bot alert (for bot orders) without mutating order status.
    """
    driver: Driver = request["driver"]
    order_id = int(request.match_info["id"])

    session = get_session()
    try:
        order = (
            session.query(Order)
            .filter_by(id=order_id, driver_id=driver.id)
            .first()
        )
        if not order:
            return web.json_response({"error": "Buyurtma topilmadi"}, status=404)
        if order.status != "accepted":
            return web.json_response(
                {"error": "Faqat qabul qilingan buyurtmada yetib kelganlikni bildirish mumkin"},
                status=400,
            )

        arrived_at = datetime.utcnow()
        arrived_iso = iso_utc(arrived_at)

        if order.passenger_id:
            await ws_manager.send_to_passenger(order.passenger_id, {
                "type": "driver_arrived",
                "order_id": order.id,
                "arrived_at": arrived_iso,
            })

        try:
            from app.services.push import notify_passenger_driver_arrived
            await notify_passenger_driver_arrived(session, order, driver)
        except Exception as e:
            logger.debug("Driver arrived push failed (order %s): %s", order.id, e)

        if order.passenger_telegram_id and (order.source or "bot") == "bot":
            try:
                bot = request.app.get("bot")
                if bot:
                    driver_label = html.escape(driver.first_name or "Haydovchi")
                    car_parts = [p for p in [driver.car_model, driver.car_number] if p]
                    car_line = f"\n🚗 {html.escape(' · '.join(car_parts))}" if car_parts else ""
                    await bot.send_message(
                        order.passenger_telegram_id,
                        f"📍 <b>Haydovchi yetib keldi! (Zakas #{order.id})</b>\n"
                        f"👤 {driver_label} sizni kutmoqda.{car_line}",
                        parse_mode="HTML",
                    )
            except Exception:
                pass

        return web.json_response({
            "success": True,
            "order_id": order.id,
            "arrived_at": arrived_iso,
        })
    finally:
        session.close()


@require_driver
async def start_trip(request: web.Request) -> web.Response:
    """POST /api/driver/orders/{id}/start

    The driver has reached the passenger and picked them up. Transitions the
    order accepted -> in_progress so the driver app switches its map/navigation
    from the pickup location (where the passenger waits) to the destination.
    """
    driver: Driver = request["driver"]
    order_id = int(request.match_info["id"])

    session = get_session()
    try:
        order = (
            session.query(Order)
            .filter_by(id=order_id, driver_id=driver.id)
            .first()
        )
        if not order:
            return web.json_response({"error": "Buyurtma topilmadi"}, status=404)
        # Idempotent: starting an already-started trip is a no-op success.
        if order.status == "in_progress":
            return web.json_response({
                "success": True,
                "order": _serialize_order(order, include_passenger=True),
            })
        if order.status != "accepted":
            return web.json_response({"error": "Safarni boshlab bo'lmaydi"}, status=400)

        started = (
            session.query(Order)
            .filter(
                Order.id == order_id,
                Order.driver_id == driver.id,
                Order.status == "accepted",
            )
            .update({"status": "in_progress"}, synchronize_session=False)
        )
        if not started:
            session.rollback()
            return web.json_response({"error": "Safarni boshlab bo'lmaydi"}, status=409)
        session.commit()
        session.refresh(order)

        # Let the passenger know the driver picked them up and the trip started.
        if order.passenger_id:
            await ws_manager.send_to_passenger(order.passenger_id, {
                "type": "order_started",
                "order_id": order.id,
            })
        if order.passenger_telegram_id and (order.source or "bot") == "bot":
            try:
                bot = request.app.get("bot")
                if bot:
                    await bot.send_message(
                        order.passenger_telegram_id,
                        f"🚗 <b>Safar boshlandi! (Zakas #{order.id})</b>\nOq yo'l tilaymiz!",
                        parse_mode="HTML",
                    )
            except Exception:
                pass

        return web.json_response({
            "success": True,
            "order": _serialize_order(order, include_passenger=True),
        })
    finally:
        session.close()


@require_driver
async def complete_order(request: web.Request) -> web.Response:
    """POST /api/driver/orders/{id}/complete"""
    driver: Driver = request["driver"]
    order_id = int(request.match_info["id"])

    session = get_session()
    try:
        order = (
            session.query(Order)
            .filter_by(id=order_id, driver_id=driver.id)
            .first()
        )
        if not order:
            return web.json_response({"error": "Buyurtma topilmadi"}, status=404)
        if order.status not in ("accepted", "in_progress"):
            return web.json_response({"error": "Yopib bo'lmaydi"}, status=400)

        completed_at = datetime.utcnow()
        claimed = (
            session.query(Order)
            .filter(
                Order.id == order_id,
                Order.driver_id == driver.id,
                Order.status.in_(["accepted", "in_progress"]),
            )
            .update(
                {"status": "completed", "completed_at": completed_at},
                synchronize_session=False,
            )
        )
        if not claimed:
            session.rollback()
            return web.json_response({"error": "Buyurtma holati o'zgargan"}, status=409)
        session.refresh(order)

        d = (
            session.query(Driver)
            .filter_by(id=driver.id)
            .with_for_update()
            .first()
        )
        if d:
            d.total_orders = (d.total_orders or 0) + 1

        # Lock the passenger wallet before applying the durable rewards guard and credits.
        passenger = (
            session.query(User)
            .filter_by(id=order.passenger_id)
            .with_for_update()
            .first()
            if order.passenger_id else None
        )
        # Keep the summary: it names the referrer, who is not otherwise part of this
        # request and has no other way to learn they were just paid. Discarding it left
        # every referral payout completely silent.
        rewards_result = {}
        if passenger:
            from app.services import rewards
            rewards_result = rewards.apply_ride_rewards(session, order, passenger)

        session.add(OrderHistory(
            order_id=order.id,
            action="completed",
            from_city=order.from_city,
            to_city=order.to_city,
            person_count=order.person_count,
            commission=order.commission,
            actor=f"Haydovchi: {d.first_name or d.phone}",
            actor_phone=d.phone,
        ))
        session.commit()

        # Notify passenger
        if order.passenger_id:
            await ws_manager.send_to_passenger(order.passenger_id, {
                "type": "order_completed",
                "order_id": order.id,
            })
        if order.passenger_telegram_id and (order.source or "bot") == "bot":
            try:
                bot = request.app.get("bot")
                if bot:
                    await bot.send_message(
                        order.passenger_telegram_id,
                        f"✅ <b>Manzilga yetib keldingiz! (Zakas #{order.id})</b>\n"
                        "Xizmatimizdan foydalanganingiz uchun rahmat! 🙌",
                        parse_mode="HTML",
                    )
            except Exception:
                pass

        # Push
        try:
            from app.services.push import notify_order_completed
            await notify_order_completed(session, order)
        except Exception:
            pass

        # Bonus payouts earned by this ride. Best-effort and each in its own try/except:
        # the money is already committed, so a failed push must never fail the request or
        # block the other recipient.
        passenger_earned = (
            (rewards_result.get("loyalty_reward") or 0)
            + (rewards_result.get("new_user_bonus") or 0)
        )
        #
        # Push only, no WebSocket twin. The passenger app's foreground handler displays
        # pushes as alerts, so the notification lands whether or not the app is open, and a
        # WS event would need a handler on every screen to not be dead weight. The
        # authoritative record is the wallet ledger (GET /api/bonus/transactions).
        if passenger_earned > 0 and order.passenger_id:
            try:
                from app.services.push import notify_bonus_earned
                await notify_bonus_earned(
                    session,
                    order.passenger_id,
                    passenger_earned,
                    rewards_result.get("passenger_balance") or 0,
                )
            except Exception as e:
                logger.debug("Bonus earned push failed (order %s): %s", order.id, e)

        referrer_bonus = rewards_result.get("referrer_bonus") or 0
        referrer_id = rewards_result.get("referrer_user_id")
        if referrer_bonus > 0 and referrer_id:
            try:
                from app.services.push import notify_referral_reward
                await notify_referral_reward(
                    session,
                    referrer_id,
                    referrer_bonus,
                    rewards_result.get("referrer_balance") or 0,
                )
            except Exception as e:
                logger.debug("Referral reward push failed (order %s): %s", order.id, e)

        return web.json_response({"success": True})
    finally:
        session.close()


@require_driver
async def cancel_by_driver(request: web.Request) -> web.Response:
    """POST /api/driver/orders/{id}/cancel"""
    driver: Driver = request["driver"]
    order_id = int(request.match_info["id"])

    cancel_reason = ""
    try:
        if request.can_read_body:
            body = await request.json()
            if isinstance(body, dict) and isinstance(body.get("reason"), str):
                cancel_reason = " ".join(body["reason"].split())[:140]
    except Exception:
        cancel_reason = ""

    session = get_session()
    try:
        order = (
            session.query(Order)
            .filter_by(id=order_id, driver_id=driver.id)
            .first()
        )
        if not order:
            return web.json_response({"error": "Buyurtma topilmadi"}, status=404)
        if order.status not in ("accepted", "in_progress"):
            return web.json_response({"error": "Bekor qilib bo'lmaydi"}, status=400)

        # Whether the trip had already STARTED decides what happens to the discounts
        # below, so capture it before the claim overwrites the status. A driver keeps the
        # ability to cancel a started trip (they need an escape hatch when a ride falls
        # apart mid-way), but such a ride physically happened and the passenger already
        # handed over the discounted fare in cash.
        ride_started = order.status == "in_progress"

        now = datetime.utcnow()
        claimed = (
            session.query(Order)
            .filter(
                Order.id == order_id,
                Order.driver_id == driver.id,
                Order.status.in_(["accepted", "in_progress"]),
            )
            .update(
                {
                    "status": "cancelled",
                    "cancelled_at": now,
                    "cancelled_by": "driver",
                    "cancel_reason": cancel_reason or None,
                },
                synchronize_session=False,
            )
        )
        if not claimed:
            session.rollback()
            return web.json_response({"error": "Buyurtma holati o'zgargan"}, status=409)
        session.refresh(order)

        passenger = (
            session.query(User)
            .filter_by(id=order.passenger_id)
            .with_for_update()
            .first()
            if order.passenger_id else None
        )
        # Capture what the driver actually owes BEFORE the discounts are released.
        #
        # Discounts are funded out of commission, so releasing first and then charging
        # `order.commission` billed the driver the GROSS amount — making it more expensive
        # to cancel a discounted ride than to complete it (the scheduler takes the net).
        # It also double-granted the discount when the scheduler had already collected the
        # net: the passenger got their bonus back in the wallet AND kept the reusable promo
        # code, while the platform had already absorbed the same amount as forgone
        # commission. The passenger-cancel path in app/api/orders.py already computes the
        # refund before releasing; this path now matches it.
        from app.services.rewards import (
            effective_commission,
            release_bonus_for_order,
            reverse_discount_reimbursement,
        )
        commission_owed = effective_commission(order)

        # Discounts are only returned when the ride did NOT happen.
        #
        # A driver may cancel a trip they already STARTED, and for that ride the passenger
        # has paid the discounted fare in cash. Returning the bonus and un-burning the
        # promo there pays the passenger the same money twice, and — now that a free-trial
        # ride's discount is reimbursed to the driver — reversing that credit would leave
        # the driver short the cash they had already handed over. app/api/orders.py refuses
        # a passenger cancel of an in_progress ride for exactly this reason; the driver
        # keeps the escape hatch, but the money is settled as if the ride completed.
        if not ride_started:
            release_bonus_for_order(session, order, passenger)
            # The driver cancelled, so the passenger keeps their promo code for another ride.
            from app.services.promo import release_promo_for_order
            release_promo_for_order(session, order)

        # Claiming the cancellation first prevents the background scheduler from racing
        # this charge. Lock the driver while changing money and write the same immutable
        # ledger key the scheduler uses, so a commission can be collected only once.
        d = (
            session.query(Driver)
            .filter_by(id=driver.id)
            .with_for_update()
            .first()
        )
        # Same rule the scheduler uses: honour the terms the ride was accepted under, so a
        # trial that lapsed after acceptance doesn't retroactively make the ride chargeable.
        subscription_active = bool(
            d
            and d.subscription_until
            and (
                d.subscription_until > now
                or (order.accepted_at and d.subscription_until > order.accepted_at)
            )
        )
        charged = False
        if d and not subscription_active:
            # CLAIM the commission with a conditional UPDATE instead of reading
            # `order.commission_charged` and writing the flag ~30 lines later.
            #
            # The deferred-commission scheduler writes the SAME ledger key
            # (order:<id>:commission) and can commit in the window between the
            # session.refresh(order) above and the flag write below. Under Postgres READ
            # COMMITTED the old read-then-write therefore inserted a DUPLICATE idempotency
            # key -> IntegrityError at commit -> 500 -> the ENTIRE cancellation rolled back,
            # so the driver's "Bekor qilish" button appeared broken. Reachable exactly at
            # the COMMISSION_WINDOW_MINUTES boundary, which is when a driver is most likely
            # to give up on a ride.
            #
            # This is the same atomic-claim pattern the other 8 order transitions already
            # use; only this path still did check-then-act.
            commission_claimed = bool(
                session.query(Order)
                .filter(Order.id == order.id, Order.commission_charged == False)  # noqa: E712
                .update({"commission_charged": True}, synchronize_session=False)
            )
            if commission_claimed:
                # synchronize_session=False leaves the in-memory copy stale.
                session.refresh(order)
                commission = commission_owed
                if commission > 0:
                    # Shared with the scheduler so both paths floor the debit identically
                    # and neither can drive the balance negative
                    # (ck_driver_balance_nonnegative).
                    from app.services.rewards import debit_commission
                    charged_now, _debt = debit_commission(
                        session, d, order, commission,
                        note="Driver-cancelled order commission",
                    )
                    if charged_now:
                        order.commission_collected = True
                    charged = True
            # claim failed => the scheduler already charged this order. Nothing to do; this
            # is a normal outcome, not an error.
        # The scheduler reimburses a free-trial ride's discount 15 minutes after
        # acceptance, which can land BEFORE this cancellation. When the discounts have just
        # been released back to the passenger, leaving that credit in place would pay the
        # driver for a ride that never happened while the passenger keeps their bonus.
        # Reads the amount from the ledger, since bonus_used/promo_discount are now 0.
        #
        # Skipped for a started ride: the passenger really did pay less cash, so the
        # reimbursement is money the driver is genuinely owed.
        reimbursement_reversed = 0
        if not ride_started:
            reimbursement_reversed = reverse_discount_reimbursement(session, order, d)
        # Still needed, and NOT redundant with the conditional claim above: the claim is
        # skipped entirely for a subscription/trial ride, and this is what stops the
        # scheduler from charging that ride 15 minutes later. When the claim did succeed, or
        # when the scheduler won the race, the flag is already True and this is a no-op.
        order.commission_charged = True

        actor_base = f"Haydovchi: {(d.first_name or d.phone) if d else driver.id}"
        actor_value = (
            f"{actor_base} ({cancel_reason})"[:100]
            if cancel_reason
            else actor_base[:100]
        )
        session.add(OrderHistory(
            order_id=order.id,
            action="cancelled",
            from_city=order.from_city,
            to_city=order.to_city,
            person_count=order.person_count,
            commission=order.commission,
            # `d` is re-queried above and can in principle be None; it was dereferenced
            # unguarded here, which would have raised after the status claim was already
            # applied and rolled the whole cancellation back behind a 500.
            actor=actor_value,
            actor_phone=d.phone if d else None,
        ))
        session.commit()

        if order.passenger_id:
            ws_payload = {
                "type": "order_cancelled",
                "order_id": order.id,
                "by": "driver",
            }
            if cancel_reason:
                ws_payload["reason"] = cancel_reason
            await ws_manager.send_to_passenger(order.passenger_id, ws_payload)
        if order.passenger_telegram_id and (order.source or "bot") == "bot":
            try:
                bot = request.app.get("bot")
                if bot:
                    reason_line = (
                        f"\n📝 Sabab: {html.escape(cancel_reason)}"
                        if cancel_reason
                        else ""
                    )
                    await bot.send_message(
                        order.passenger_telegram_id,
                        f"❌ <b>Haydovchi zakasni (#{order.id}) bekor qildi.</b>"
                        f"{reason_line}\nIltimos, qaytadan buyurtma bering.",
                        parse_mode="HTML",
                    )
            except Exception:
                pass

        # A reversal is a DEBIT on a cash-carrying account. The credit it undoes was
        # announced with "you lose nothing", so staying silent here would leave the driver
        # with exactly the unexplained deduction that push exists to prevent.
        if reimbursement_reversed > 0 and d:
            try:
                from app.services.push import notify_driver_reimbursement_reversed
                await notify_driver_reimbursement_reversed(
                    session, d.id, reimbursement_reversed, order.id,
                )
            except Exception as e:
                logger.debug(
                    "Reimbursement reversal push failed (order %s): %s", order.id, e,
                )

        try:
            from app.bot.notifications import (
                delete_group_order_messages,
                notify_admin_order_cancelled,
            )
            bot_instance = request.app.get("bot")
            await delete_group_order_messages(bot_instance, order.id)
            await notify_admin_order_cancelled(
                d.telegram_id if d else driver.telegram_id,
                order.id,
                False,
                cancelled_by="driver",
                reason=cancel_reason,
                offer_refund_buttons=bool(order.commission_collected),
                bot=bot_instance,
            )
        except Exception:
            pass

        try:
            from app.services.anti_fraud import evaluate_and_alert_driver_cancellations
            await evaluate_and_alert_driver_cancellations(
                d.id if d else driver.id,
                trigger_order_id=order.id,
                cancelled_by="driver",
                reason=cancel_reason,
                bot=request.app.get("bot"),
            )
        except Exception:
            pass

        return web.json_response({
            "success": True,
            "balance": d.balance if d else 0,
            "commission_charged": charged,
        })
    finally:
        session.close()


@require_driver
async def driver_balance_history(request: web.Request) -> web.Response:
    """GET /api/driver/balance/history - last completed orders for stats."""
    driver: Driver = request["driver"]

    session = get_session()
    try:
        orders = (
            session.query(Order)
            .filter(
                Order.driver_id == driver.id,
                Order.status == "completed",
            )
            .order_by(Order.completed_at.desc())
            .limit(50)
            .all()
        )
        # Driver net = cash ACTUALLY collected minus commission ACTUALLY charged.
        #
        # The cash side must be `passenger_payable`, not `price`: a bonus/promo discount is
        # never handed over in cash. Pairing gross `price` with net `effective_commission`
        # added the discount to the driver's earnings twice over, and disagreed with
        # /api/driver/stats, which reports payable - effective_commission for the same rides.
        #
        # Trial/subscription rides collect no commission (commission_collected stays False).
        # On those rides a passenger discount is instead reimbursed to the driver's balance,
        # so that credit is part of what they earned — without it the total is short the
        # discount on every discounted trial ride. Fetched in one aggregate query.
        from app.services.rewards import effective_commission, net_reimbursements_by_order
        reimbursements = net_reimbursements_by_order(session, [o.id for o in orders])
        total_earned = sum(
            passenger_payable(o)
            + reimbursements.get(o.id, 0)
            - (effective_commission(o) if o.commission_collected else 0)
            for o in orders
            if o.price
        )
        txns = (
            session.query(BalanceTransaction)
            .filter(BalanceTransaction.driver_id == driver.id)
            .order_by(BalanceTransaction.created_at.desc(), BalanceTransaction.id.desc())
            .limit(100)
            .all()
        )
        transactions = [
            {
                "id": t.id,
                "amount": t.amount,
                "balance_after": t.balance_after,
                "source": t.source,
                "reference_type": t.reference_type,
                "reference_id": t.reference_id,
                "note": t.note,
                "created_at": iso_utc(t.created_at),
            }
            for t in txns
        ]
        return web.json_response({
            "orders": [_serialize_order(o, include_passenger=True) for o in orders],
            "transactions": transactions,
            "total_earned": total_earned,
            "balance": driver.balance,
        })
    finally:
        session.close()


# ============= DRIVER RECOMMENDATIONS (group D) =============
from app.models import Route as _Route
from app.utils.auth import get_current_user as _get_passenger


async def list_recommended_drivers(request: web.Request) -> web.Response:
    """GET /api/drivers/recommendations?from=&to=&persons=

    Pragmatic recommendation model: a "recommendation" is an online + eligible driver
    (can_accept). Returns the driver's profile photo, name, car model, seat capacity,
    a "Hozir" departure label and the price per person for the requested route.
    The passenger can then create an order with target_driver_id to ping that driver.
    """
    # Passenger auth (reuse the user JWT). Recommendations are public-ish but we still
    # require a logged-in passenger to avoid leaking the driver roster anonymously.
    user = _get_passenger(request)
    if not user:
        return web.json_response({"error": "Avtorizatsiya talab qilinadi"}, status=401)

    from_city = (request.query.get("from") or "").strip()
    to_city = (request.query.get("to") or "").strip()

    session = get_session()
    try:
        price_per_person = 0
        if from_city and to_city:
            route = (
                session.query(_Route)
                .filter_by(from_city=from_city, to_city=to_city, is_active=True)
                .first()
            )
            if route:
                price_per_person = route.price_per_person or 0

        now = datetime.utcnow()
        drivers = (
            session.query(Driver)
            .filter(
                Driver.is_blocked == False,  # noqa
                Driver.is_online == True,  # noqa
            )
            .all()
        )

        recommendations = []
        min_balance = get_min_driver_balance(session)
        for d in drivers:
            if not driver_can_accept(d, now, min_balance=min_balance):
                continue
            recommendations.append({
                "id": d.id,
                "first_name": d.first_name,
                "car_model": d.car_model,
                "car_number": d.car_number,
                "car_color": d.car_color,
                "profile_photo_url": d.profile_photo_url,
                "seats": d.seats or 4,
                "rating": d.rating or 5.0,
                "departure_time": "Hozir",
                "price_per_person": price_per_person,
            })

        # Most relevant first: highest rating, then most experienced.
        recommendations.sort(
            key=lambda r: (r.get("rating") or 0), reverse=True
        )
        return web.json_response({
            "drivers": recommendations[:30],
            "price_per_person": price_per_person,
        })
    finally:
        session.close()



# ============= TELEGRAM AUTH (driver) =============
from app import config as _cfg
from app.services import telegram_auth as _tg
from app.services.otp import normalize_phone as _normalize


async def driver_telegram_start(request: web.Request) -> web.Response:
    """POST /api/driver/telegram/start - create Telegram auth session for driver."""
    db = get_session()
    try:
        sess = _tg.create_session(db, role="driver")
        deep_link = f"https://t.me/{_cfg.BOT_USERNAME}?start=auth_{sess.token}"
        return web.json_response({
            "token": sess.token,
            "deep_link": deep_link,
            "bot_username": _cfg.BOT_USERNAME,
            "expires_in": _tg.SESSION_TTL_MINUTES * 60,
        })
    finally:
        db.close()


async def driver_telegram_check(request: web.Request) -> web.Response:
    """Reject the removed token-minting poll endpoint.

    This used to mint a full 30-day driver JWT for anyone holding the auth session token,
    with no proof of control over the Telegram account — so a deep link the attacker
    generated and tricked a driver into opening became a driver-account takeover (balance,
    order history, the passenger phone numbers on active orders).

    ``/api/driver/telegram/verify-code`` is the only login path now; see
    ``app.api.auth.telegram_check`` for the full rationale. Kept as an explicit 410 so old
    builds get an upgrade message rather than a silent failure.
    """
    return web.json_response(
        {
            "status": "gone",
            "error": "Bu kirish usuli xavfsizlik sababli o'chirilgan. Ilovani yangilang.",
            "code": "telegram_check_removed",
        },
        status=410,
    )


async def driver_telegram_verify_code(request: web.Request) -> web.Response:
    """POST /api/driver/telegram/verify-code
    Body: {"token": "...", "code": "123456"}

    The driver shared their contact with the bot, the bot replied with a one-time code,
    and the app posts that code here. The token proves the request comes from the device
    that started the login; the code proves control of the Telegram account.
    """
    try:
        data = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON"}, status=400)

    token = (data.get("token") or "").strip()
    code = (data.get("code") or "").strip()
    if not token:
        return web.json_response({"error": "token kerak"}, status=400)
    if not code:
        return web.json_response({"error": "Kod kerak"}, status=400)

    db = get_session()
    try:
        sess, claim_status = _tg.claim_by_login_code(db, token, code, "driver")
        if (
            claim_status == "pending"
            and config.TEST_DRIVER_OTP_CODE
            and config.TEST_DRIVER_PHONES
        ):
            import hmac
            if hmac.compare_digest(code.encode(), config.TEST_DRIVER_OTP_CODE.encode()):
                # Google Play Reviewer fallback: on test devices without Telegram
                # installed, entering TEST_DRIVER_OTP_CODE on a pending driver session
                # logs into the whitelisted test driver account.
                from types import SimpleNamespace

                from app.models import TelegramAuthSession
                raw_sess = db.query(TelegramAuthSession).filter_by(token=token).first()
                if raw_sess and raw_sess.role == "driver":
                    raw_sess.status = "used"
                    db.commit()
                test_phone = _norm_phone(config.TEST_DRIVER_PHONES[0])
                test_driver = _ensure_test_driver(db, test_phone)
                pseudo = SimpleNamespace(
                    telegram_id=test_driver.telegram_id if test_driver else int(test_phone.lstrip("+") or "0"),
                    phone=test_phone,
                    first_name=test_driver.first_name if test_driver else "Test Haydovchi",
                    last_name=test_driver.last_name if test_driver else "",
                )
                return _issue_driver_login(db, pseudo)
        if claim_status == "not_found":
            return web.json_response({"status": "not_found"}, status=404)
        if claim_status == "pending":
            return web.json_response(
                {"status": "pending", "error": "Avval botda raqamingizni ulashing"},
                status=400,
            )
        if claim_status == "role_mismatch":
            return web.json_response({"status": "role_mismatch"}, status=403)
        if claim_status == "bad_code":
            return web.json_response(
                {"status": "bad_code", "error": "Kod noto'g'ri"}, status=400
            )
        if claim_status == "too_many_attempts":
            return web.json_response(
                {
                    "status": "too_many_attempts",
                    "error": "Juda ko'p urinish. Qaytadan boshlang.",
                },
                status=429,
            )
        if claim_status != "ok" or not sess:
            return web.json_response(
                {"status": "expired", "error": "Muddat tugagan. Qaytadan boshlang."},
                status=400,
            )

        return _issue_driver_login(db, sess)
    finally:
        db.close()


def _issue_driver_login(db, sess, profile_photo_url: str = "") -> web.Response:
    """Create/link the Driver for a consumed auth session and return its JWT.

    Used by ``driver_telegram_verify_code`` and the Google Sign-In endpoints once
    an auth session has been verified and consumed.
    """
    tg_id = sess.telegram_id
    raw_phone = (sess.phone or "").strip()
    is_google_phone = raw_phone.startswith("google:")
    phone = raw_phone if is_google_phone else (_normalize(raw_phone) if raw_phone else None)

    driver = None
    if is_google_phone and tg_id:
        driver = db.query(Driver).filter_by(google_id=tg_id).first()
    if not driver and tg_id:
        driver = db.query(Driver).filter_by(telegram_id=tg_id).first()
    if not driver and phone:
        if is_google_phone:
            driver = db.query(Driver).filter_by(phone=phone).first()
        else:
            for d in db.query(Driver).all():
                dp = (d.phone or "").replace("+", "").replace(" ", "")
                if dp and dp == phone.replace("+", ""):
                    driver = d
                    break

    if not driver and phone and not is_google_phone and _is_test_driver(phone):
        driver = _ensure_test_driver(db, phone, telegram_id=tg_id, first_name=sess.first_name or "")

    if not driver:
        # No existing driver record -> register the driver RIGHT HERE, in the app.
        # Previously this returned "not_registered" and pushed the user back to the
        # bot's "Haydovchi bo'lish" flow. Drivers now onboard entirely inside the app:
        # we create their account from the verified Telegram/Google session and let the
        # logic below route them to the in-app document-upload screen.
        if not tg_id:
            # Without a Telegram/Google id we cannot create a unique driver row.
            return web.json_response({"status": "expired"})
        new_phone = phone if is_google_phone else (_norm_phone(phone) if phone else "")
        driver = Driver(
            telegram_id=tg_id,
            google_id=tg_id if is_google_phone else None,
            phone=new_phone or f"+{abs(tg_id)}",
            first_name=(sess.first_name or "").strip() or None,
            last_name=(sess.last_name or "").strip() or None,
            profile_photo_url=profile_photo_url or None,
            documents_submitted=False,
        )
        db.add(driver)
        try:
            db.commit()
            db.refresh(driver)
        except Exception:
            # Race / unique-constraint conflict: another request may have just
            # created it. Roll back and re-fetch instead of failing the login.
            db.rollback()
            driver = db.query(Driver).filter_by(telegram_id=tg_id).first()
            if not driver and new_phone:
                for d in db.query(Driver).all():
                    dp = (d.phone or "").replace("+", "").replace(" ", "")
                    if dp and dp == new_phone.replace("+", ""):
                        driver = d
                        break
            if not driver:
                return web.json_response({"status": "expired"})
    else:
        if is_google_phone and tg_id and not driver.google_id:
            driver.google_id = tg_id
        elif not is_google_phone and tg_id and tg_id > 0:
            if driver.telegram_id and driver.telegram_id < 0 and not driver.google_id:
                driver.google_id = driver.telegram_id
            if not driver.telegram_id or driver.telegram_id < 0:
                driver.telegram_id = tg_id
        if profile_photo_url and not driver.profile_photo_url:
            driver.profile_photo_url = profile_photo_url

    if driver.is_blocked:
        return web.json_response({"status": "blocked", "message": "Akkauntingiz bloklangan"})

    if (config.REQUIRE_DRIVER_DOCUMENTS and not driver.documents_submitted
            and not _is_test_driver(driver.phone)):
        # Issue a token so the driver can upload documents inside the app
        # (instead of being redirected to the bot).
        if not is_google_phone and tg_id and (not driver.telegram_id or driver.telegram_id < 0):
            driver.telegram_id = tg_id
        driver.last_active = datetime.utcnow()
        db.commit()
        db.refresh(driver)
        # Grant the free trial even while documents are pending (bot-registered
        # drivers must still get their 1-month bonus on first app entry).
        _grant_free_trial_if_eligible(db, driver)
        jwt_token = _create_driver_token(driver)
        return web.json_response({
            "status": "documents_required",
            "token": jwt_token,
            "driver": _serialize_driver(driver),
            "message": "Ilovada hujjatlaringizni yuklang.",
        })

    # Link telegram_id if missing or still synthetic
    if not is_google_phone and tg_id and (not driver.telegram_id or driver.telegram_id < 0):
        driver.telegram_id = tg_id
    driver.last_active = datetime.utcnow()
    db.commit()
    _grant_free_trial_if_eligible(db, driver)
    db.refresh(driver)

    jwt_token = _create_driver_token(driver)
    return web.json_response({
        "status": "verified",
        "token": jwt_token,
        "driver": _serialize_driver(driver),
    })


# ============================================================
# Google Sign-In for drivers
# ============================================================

def _driver_google_callback_uri() -> str:
    base = config.PUBLIC_BASE_URL or config.DEFAULT_PUBLIC_BASE_URL
    return f"{base.rstrip('/')}/api/driver/google/callback"


async def driver_google_login(request: web.Request) -> web.Response:
    """POST /api/driver/google

    Body: { "id_token": "...", "access_token": "..." }
    Verifies the Google token directly and issues a driver JWT.
    """
    from types import SimpleNamespace

    from app.services import google_auth as _gauth

    try:
        data = await request.json()
        if not isinstance(data, dict):
            return web.json_response({"error": "Invalid JSON"}, status=400)
    except Exception:
        return web.json_response({"error": "Invalid JSON"}, status=400)

    id_token = (data.get("id_token") or "").strip() if isinstance(data.get("id_token"), str) else ""
    access_token = (data.get("access_token") or "").strip() if isinstance(data.get("access_token"), str) else ""
    if not id_token and not access_token:
        return web.json_response(
            {"error": "Google token kiritilmagan", "status": "bad_token"},
            status=400,
        )

    profile = await _gauth.verify_google_token(id_token=id_token, access_token=access_token)
    if not profile:
        return web.json_response(
            {"error": "Google tasdiqlash muvaffaqiyatsiz tugadi", "status": "invalid_token"},
            status=401,
        )

    db = get_session()
    try:
        sub = profile["sub"]
        pseudo_sess = SimpleNamespace(
            telegram_id=_gauth.synthetic_telegram_id_for_google(sub),
            phone=_gauth.synthetic_phone_for_google(sub),
            first_name=profile.get("first_name") or profile.get("given_name") or profile.get("name") or "",
            last_name=profile.get("last_name") or profile.get("family_name") or "",
        )
        return _issue_driver_login(db, pseudo_sess, profile_photo_url=profile.get("picture") or "")
    finally:
        db.close()


async def driver_google_start(request: web.Request) -> web.Response:
    """POST /api/driver/google/start

    Creates a short-lived auth session for browser-based Google Sign-In and returns
    the authorization URL + session token.
    """
    from app.services import google_auth as _gauth
    from app.services import telegram_auth as _tg

    base = config.PUBLIC_BASE_URL or config.DEFAULT_PUBLIC_BASE_URL
    db = get_session()
    try:
        sess = _tg.create_session(db, role="driver")
        auth_url = f"{base.rstrip('/')}/api/driver/google/authorize?token={sess.token}"
        return web.json_response({
            "token": sess.token,
            "auth_url": auth_url,
            "configured": _gauth.is_google_oauth_configured(),
            "expires_in": _tg.SESSION_TTL_MINUTES * 60,
        })
    finally:
        db.close()


async def driver_google_authorize(request: web.Request) -> web.Response:
    """GET /api/driver/google/authorize?token=<session_token>"""
    from app.services import google_auth as _gauth

    token = (request.query.get("token") or "").strip()
    if not token:
        return web.json_response({"error": "token kerak"}, status=400)

    url = _gauth.build_google_authorize_url(
        redirect_uri=_driver_google_callback_uri(),
        state=token,
    )
    if not url:
        return web.json_response(
            {
                "error": "Google orqali kirish serverda hali sozlanmagan (GOOGLE_CLIENT_ID).",
                "code": "google_not_configured",
            },
            status=503,
        )
    raise web.HTTPFound(location=url)


async def driver_google_callback(request: web.Request) -> web.Response:
    """GET /api/driver/google/callback?code=...&state=<token>"""
    from app.services import google_auth as _gauth
    from app.services import telegram_auth as _tg

    code = (request.query.get("code") or "").strip()
    state = (request.query.get("state") or "").strip()
    if not code or not state:
        return web.json_response(
            {"error": "Google avtorizatsiya bekor qilindi yoki xato"}, status=400
        )

    profile = await _gauth.exchange_google_code(
        code=code, redirect_uri=_driver_google_callback_uri()
    )
    if not profile:
        return web.json_response(
            {"error": "Google kodini tekshirishda xatolik yuz berdi"}, status=400
        )

    sub = profile["sub"]
    db = get_session()
    try:
        sess = _tg.mark_verified(
            db,
            token=state,
            telegram_id=_gauth.synthetic_telegram_id_for_google(sub),
            phone=_gauth.synthetic_phone_for_google(sub),
            first_name=profile.get("first_name") or profile.get("given_name") or "",
            last_name=profile.get("last_name") or profile.get("family_name") or "",
        )
        if not sess or not sess.login_code:
            return web.json_response(
                {"error": "Sessiya muddati tugagan. Ilovadan qaytadan urinib ko'ring."},
                status=400,
            )
        deep_link = (
            f"sarixgodriver://login?google_token={sess.token}&code={sess.login_code}"
        )
        page = _gauth.render_google_code_page(
            login_code=sess.login_code,
            deep_link=deep_link,
            email=profile.get("email") or "",
            app_title="Sarix Go Driver",
        )
        return web.Response(
            text=page,
            content_type="text/html",
            headers={"Cache-Control": "no-store"},
        )
    finally:
        db.close()


async def driver_google_verify_code(request: web.Request) -> web.Response:
    """POST /api/driver/google/verify-code"""
    return await driver_telegram_verify_code(request)


@require_driver(allow_incomplete_profile=True)
async def driver_google_request_link(request: web.Request) -> web.Response:
    """POST /api/driver/google/request-link

    Body: {"phone": "+998901234567"}
    Checks if an existing driver account owns `phone` and sends an ownership OTP to
    link the caller's Google account onto that existing driver account.
    """
    from app.services.otp import create_and_send_otp, normalize_phone

    driver: Driver = request["driver"]
    try:
        data = await request.json()
        if not isinstance(data, dict):
            return web.json_response({"error": "Invalid JSON"}, status=400)
    except Exception:
        return web.json_response({"error": "Invalid JSON"}, status=400)

    cp = normalize_phone(str(data.get("phone") or "")) if data.get("phone") else ""
    if not (cp.startswith("+998") and len(cp) == 13):
        return web.json_response({"error": "Telefon raqam noto'g'ri"}, status=400)

    session = get_session()
    try:
        d = session.query(Driver).filter_by(id=driver.id).first()
        if not d:
            return web.json_response({"error": "Haydovchi topilmadi"}, status=404)

        g_id = d.google_id or (d.telegram_id if (d.telegram_id or 0) < 0 else None)
        if not g_id:
            return web.json_response(
                {"error": "Faqat Google akkauntini ulash mumkin"}, status=400
            )

        existing = (
            session.query(Driver)
            .filter(
                or_(Driver.phone == cp, Driver.contact_phone == cp),
                Driver.id != d.id,
            )
            .first()
        )
        if not existing:
            return web.json_response({"found": False, "link_verification_required": False})
        if existing.is_blocked:
            return web.json_response(
                {"error": "Bu raqamga tegishli haydovchi hisobi bloklangan"}, status=403
            )
        existing_g_id = existing.google_id or (
            existing.telegram_id if (existing.telegram_id or 0) < 0 else None
        )
        if existing_g_id and existing_g_id != g_id:
            return web.json_response(
                {"error": "Bu telefon raqami boshqa Google akkauntga ulangan"}, status=409
            )

        target_phone = (
            existing.phone
            if existing.phone and not existing.phone.startswith("google:")
            else cp
        )
        bot = request.app.get("bot")
        otp_res = await create_and_send_otp(
            session,
            target_phone,
            bot=bot,
            recipient_type="driver",
            purpose="driver",
        )
        if not otp_res.get("success"):
            return web.json_response(
                {
                    "error": otp_res.get("message")
                    or "Bu raqamda eski haydovchi hisobi bor. Uni ulash uchun avval Telegram botga /start yuboring.",
                    "code": "link_otp_failed",
                    **(
                        {"retry_after": otp_res["retry_after"]}
                        if otp_res.get("retry_after")
                        else {}
                    ),
                },
                status=400,
            )
        bot_username = (getattr(config, "BOT_USERNAME", "") or "termizsariosiyotaxi_bot").lstrip("@")
        delivery = config.OTP_PROVIDER
        if delivery == "telegram":
            link_msg = (
                f"Bu raqamda eski haydovchi hisobingiz topildi. Tasdiqlash kodi Telegram bot "
                f"(@{bot_username}) orqali yuborildi. Ma'lumotlaringizni saqlab qolish "
                f"uchun botga kelgan 6 xonali kodni kiriting."
            )
        elif delivery in ("eskiz", "twilio"):
            link_msg = (
                f"Bu raqamda eski haydovchi hisobingiz topildi. Tasdiqlash kodi {target_phone} "
                f"raqamiga SMS orqali yuborildi. Ma'lumotlaringizni saqlab qolish "
                f"uchun kelgan 6 xonali kodni kiriting."
            )
        else:
            link_msg = (
                "Bu raqamda eski haydovchi hisobingiz topildi. Ma'lumotlaringizni saqlab "
                "qolish uchun yuborilgan 6 xonali tasdiqlash kodini kiriting."
            )
        return web.json_response(
            {
                "found": True,
                "link_verification_required": True,
                "phone": target_phone,
                "delivery": delivery,
                "bot_username": bot_username if delivery == "telegram" else None,
                "retry_after": int(getattr(config, "OTP_RESEND_COOLDOWN_SECONDS", 60) or 60),
                "message": link_msg,
                **({"dev_code": otp_res["dev_code"]} if otp_res.get("dev_code") else {}),
            }
        )
    finally:
        session.close()


@require_driver(allow_incomplete_profile=True)
async def driver_google_confirm_link(request: web.Request) -> web.Response:
    """POST /api/driver/google/confirm-link

    Body: {"phone": "+998901234567", "code": "123456"}
    Verifies OTP ownership of an existing driver phone account and attaches the
    caller's Google identity to that existing driver account without losing data.
    """
    from app.models import BalanceTransaction, DriverDocumentImage, NotificationLog, Payment
    from app.services.otp import normalize_phone, verify_otp

    driver: Driver = request["driver"]
    try:
        data = await request.json()
        if not isinstance(data, dict):
            return web.json_response({"error": "Invalid JSON"}, status=400)
    except Exception:
        return web.json_response({"error": "Invalid JSON"}, status=400)

    cp = normalize_phone(str(data.get("phone") or "")) if data.get("phone") else ""
    code = str(data.get("code") or "").strip()
    if not (cp.startswith("+998") and len(cp) == 13) or not code:
        return web.json_response({"error": "Telefon raqam va kod kerak"}, status=400)

    session = get_session()
    try:
        d = session.query(Driver).filter_by(id=driver.id).first()
        if not d:
            return web.json_response({"error": "Haydovchi topilmadi"}, status=404)

        g_id = d.google_id or (d.telegram_id if (d.telegram_id or 0) < 0 else None)
        if not g_id:
            return web.json_response(
                {"error": "Faqat Google akkauntini ulash mumkin"}, status=400
            )

        target = (
            session.query(Driver)
            .filter(
                or_(Driver.phone == cp, Driver.contact_phone == cp),
                Driver.id != d.id,
            )
            .first()
        )
        if not target:
            return web.json_response({"error": "Eski haydovchi hisobi topilmadi"}, status=404)
        if target.is_blocked:
            return web.json_response(
                {"error": "Bu raqamga tegishli haydovchi hisobi bloklangan"}, status=403
            )
        existing_g_id = target.google_id or (
            target.telegram_id if (target.telegram_id or 0) < 0 else None
        )
        if existing_g_id and existing_g_id != g_id:
            return web.json_response(
                {"error": "Bu telefon raqami boshqa Google akkauntga ulangan"}, status=409
            )

        target_phone = (
            target.phone
            if target.phone and not target.phone.startswith("google:")
            else cp
        )
        ok, msg = verify_otp(session, target_phone, code, purpose="driver")
        if not ok:
            return web.json_response({"error": msg}, status=400)

        d.google_id = None
        session.flush()

        target.google_id = g_id
        if not target.first_name and d.first_name:
            target.first_name = d.first_name
        if not target.last_name and d.last_name:
            target.last_name = d.last_name
        if not target.profile_photo_url and d.profile_photo_url:
            target.profile_photo_url = d.profile_photo_url
        target.last_active = datetime.utcnow()

        if (d.phone or "").startswith("google:"):
            from app.models import SosAlert

            has_orders = (
                session.query(Order.id)
                .filter(or_(Order.driver_id == d.id, Order.target_driver_id == d.id))
                .first()
                is not None
            )
            has_payments = session.query(Payment.id).filter_by(driver_id=d.id).first() is not None
            has_tx = (
                session.query(BalanceTransaction.id).filter_by(driver_id=d.id).first() is not None
            )
            has_docs = (
                session.query(DriverDocumentImage.id).filter_by(driver_id=d.id).first() is not None
            )
            has_sos = session.query(SosAlert.id).filter_by(driver_id=d.id).first() is not None
            has_notif = (
                session.query(NotificationLog.id)
                .filter_by(recipient_type="driver", recipient_id=d.id)
                .first()
                is not None
            )
            if not (has_orders or has_payments or has_tx or has_docs or has_sos or has_notif):
                try:
                    with session.begin_nested():
                        session.delete(d)
                        session.flush()
                except Exception:
                    logger.warning("Skipped deleting temporary Google driver shell id=%s", d.id)

        session.commit()
        session.refresh(target)

        status = (
            "documents_required"
            if (
                config.REQUIRE_DRIVER_DOCUMENTS
                and not target.documents_submitted
                and not _is_test_driver(target.phone)
            )
            else "verified"
        )
        jwt_token = _create_driver_token(target)
        return web.json_response(
            {
                "success": True,
                "linked": True,
                "status": status,
                "token": jwt_token,
                "driver": _serialize_driver(target),
            }
        )
    except Exception:
        session.rollback()
        logger.exception("Failed to confirm driver Google account link")
        return web.json_response({"error": "Hisobni ulashda xatolik yuz berdi"}, status=500)
    finally:
        session.close()


def _serialize_driver_order_message(msg: OrderMessage) -> dict:
    return {
        "id": msg.id,
        "order_id": msg.order_id,
        "sender_role": msg.sender_role,
        "sender_id": msg.sender_id,
        "text": msg.text,
        "created_at": iso_utc(msg.created_at),
    }


@require_driver
async def driver_list_order_messages(request: web.Request) -> web.Response:
    """GET /api/driver/orders/{id}/messages — driver fetches order chat history."""
    driver: Driver = request["driver"]
    order_id = int(request.match_info["id"])

    session = get_session()
    try:
        order = (
            session.query(Order)
            .filter_by(id=order_id, driver_id=driver.id)
            .first()
        )
        if not order:
            return web.json_response({"error": "Buyurtma topilmadi"}, status=404)

        messages = (
            session.query(OrderMessage)
            .filter(OrderMessage.order_id == order.id)
            .order_by(OrderMessage.id.asc())
            .limit(200)
            .all()
        )
        chat_open = order.status in ("accepted", "in_progress")
        return web.json_response({
            "messages": [_serialize_driver_order_message(m) for m in messages],
            "chat_open": chat_open,
            "order_status": order.status,
        })
    finally:
        session.close()


@require_driver
async def driver_send_order_message(request: web.Request) -> web.Response:
    """POST /api/driver/orders/{id}/messages — driver sends message while order is active."""
    driver: Driver = request["driver"]
    order_id = int(request.match_info["id"])

    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON"}, status=400)

    text = str(body.get("text") or "").strip()
    if not text:
        return web.json_response({"error": "Xabar matni bo'sh bo'lishi mumkin emas"}, status=400)
    if len(text) > 500:
        text = text[:500]

    session = get_session()
    try:
        order = (
            session.query(Order)
            .filter_by(id=order_id, driver_id=driver.id)
            .first()
        )
        if not order:
            return web.json_response({"error": "Buyurtma topilmadi"}, status=404)

        if order.status not in ("accepted", "in_progress"):
            return web.json_response(
                {
                    "error": "Zakas yopilgan — chatda yozishish to'xtatilgan",
                    "code": "chat_closed",
                },
                status=409,
            )

        msg = OrderMessage(
            order_id=order.id,
            sender_role="driver",
            sender_id=driver.id,
            text=text,
        )
        session.add(msg)
        session.commit()
        session.refresh(msg)

        serialized = _serialize_driver_order_message(msg)

        if order.passenger_id:
            await ws_manager.send_to_passenger(
                order.passenger_id,
                {
                    "type": "order_message",
                    "order_id": order.id,
                    "message": serialized,
                },
            )
            try:
                from app.services.push import notify_order_message
                sender_label = driver.first_name or "Haydovchi"
                await notify_order_message(
                    session,
                    order,
                    recipient_type="user",
                    recipient_id=order.passenger_id,
                    sender_name=sender_label,
                    text=text,
                    message_id=msg.id,
                )
            except Exception as e:
                logger.error("Chat push to passenger failed: %s", e)

        return web.json_response({"message": serialized, "chat_open": True}, status=201)
    finally:
        session.close()



