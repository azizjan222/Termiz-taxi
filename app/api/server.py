"""Aiohttp API server setup."""
import logging

from aiohttp import web

from app import config
from app.api import addresses as addresses_api
from app.api import ai_assistant as ai_api
from app.api import app_config as app_config_api
from app.api import auth as auth_api
from app.api import driver_stats as driver_stats_api
from app.api import drivers as drivers_api
from app.api import notifications as notif_api
from app.api import orders as orders_api
from app.api import payments as payments_api
from app.api import promo as promo_api
from app.api import ratings as ratings_api
from app.api import routes_api as routes_api
from app.api import sos as sos_api
from app.api import uploads as uploads_api
from app.api import year_review as year_review_api
from app.api.websocket import websocket_handler

logger = logging.getLogger(__name__)


def _resolve_cors_origin(request: web.Request) -> str:
    """Return the value to use for Access-Control-Allow-Origin, or "" to deny.

    - If CORS_ALLOWED_ORIGINS is "*" (default) -> allow any origin ("*").
    - Otherwise -> only echo the request's Origin back when it is in the allowlist
      (proper per-origin CORS). Disallowed browser origins get no CORS header and are
      blocked by the browser. Native mobile apps are unaffected (no CORS enforcement).
    """
    allowed = config.CORS_ALLOWED_ORIGINS
    if not allowed or "*" in allowed:
        return "*"
    origin = request.headers.get("Origin", "")
    if origin and origin in allowed:
        return origin
    return ""


@web.middleware
async def security_headers_middleware(request: web.Request, handler):
    """Apply browser security headers, including redirects and error responses."""
    raised_exception = False
    try:
        response = await handler(request)
    except web.HTTPException as exc:
        response = exc
        raised_exception = True

    is_webapp_page = request.path in ("/webapp", "/webapp/")
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    if not is_webapp_page:
        response.headers.setdefault("X-Frame-Options", "DENY")
    # NOT "no-referrer". Per the Fetch standard, a `no-referrer` policy also blanks the
    # `Origin` header of every non-GET request that is not in CORS mode — i.e. exactly the
    # admin panel's own login form POST and its same-origin fetch() mutations, which
    # arrived as `Origin: null`. check_origin() correctly refuses an opaque origin, so the
    # panel answered every login attempt with "Sessiya eskirgan" (CSRF) and could not be
    # entered at all. `same-origin` is just as private towards other sites (they still get
    # no referrer whatsoever) while letting our own requests state who they are.
    response.headers.setdefault("Referrer-Policy", "same-origin")
    response.headers.setdefault(
        "Permissions-Policy",
        "camera=(), microphone=(), geolocation=(self), payment=()"
        if is_webapp_page
        else "camera=(), microphone=(), geolocation=(), payment=()",
    )
    if is_webapp_page:
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; base-uri 'self'; object-src 'none'; "
            "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org; "
            "form-action 'self'; img-src 'self' data: blob:; connect-src 'self' wss:; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com data:; "
            "script-src 'self' 'unsafe-inline' https://telegram.org",
        )
    else:
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; "
            "form-action 'self'; img-src 'self' data:; connect-src 'self' wss:; "
            "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
            "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
        )
    if request.path.startswith(("/admin", "/api/webapp/admin")):
        response.headers.setdefault("Cache-Control", "no-store")
    if request.secure or request.headers.get("X-Forwarded-Proto", "").lower() == "https":
        response.headers.setdefault(
            "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
        )
    if raised_exception:
        raise response
    return response


@web.middleware
async def cors_middleware(request: web.Request, handler):
    """Add CORS headers to all responses (origin controlled by CORS_ALLOWED_ORIGINS)."""
    allow_origin = _resolve_cors_origin(request)
    # Never advertise a cross-origin policy for the admin panel. CORS_ALLOWED_ORIGINS
    # defaults to "*" for the mobile apps, and that wildcard was being echoed on
    # /admin/* responses too. It is not directly exploitable (the session cookie is
    # SameSite=Strict and a browser will not attach credentials to a wildcard ACAO), but
    # the money panel has no business being readable from another origin at all.
    if request.path.startswith(("/admin", "/api/webapp/admin")):
        allow_origin = None

    if request.method == "OPTIONS":
        headers = {
            "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Authorization, X-CSRF-Token",
            "Access-Control-Max-Age": "3600",
        }
        if allow_origin:
            headers["Access-Control-Allow-Origin"] = allow_origin
        if allow_origin != "*":
            headers["Vary"] = "Origin"
        return web.Response(headers=headers)

    try:
        response = await handler(request)
    except web.HTTPException:
        raise
    except Exception as e:
        logger.exception(f"Unhandled error in {request.path}: {e}")
        # Report to Sentry (no-op unless SENTRY_DSN is configured). The exception is
        # swallowed here to return a clean 500, so capture it explicitly.
        from app.services.monitoring import capture_exception
        capture_exception(e)
        response = web.json_response(
            {"error": "Internal server error"}, status=500
        )
    if allow_origin:
        response.headers["Access-Control-Allow-Origin"] = allow_origin
        response.headers["Access-Control-Allow-Headers"] = (
            "Content-Type, Authorization, X-CSRF-Token"
        )
    if allow_origin != "*":
        response.headers["Vary"] = "Origin"
    return response


def _schema_check() -> str | None:
    """Return a reason string when the live schema is not usable, else None."""
    from sqlalchemy import inspect, text

    from app.database import engine
    from app.migrate import SCHEMA_VERSION

    required_tables = {"users", "drivers", "orders", "payments", "schema_migrations"}
    with engine.connect() as connection:
        connection.execute(text("SELECT 1"))
        tables = set(inspect(connection).get_table_names())
        if not required_tables.issubset(tables):
            return "database schema is incomplete"
        current = connection.execute(
            text("SELECT MAX(version) FROM schema_migrations")
        ).scalar()
        # Imported from app.migrate so this can never drift from the migration that
        # actually ships. These were two separate hard-coded numbers before, and they
        # had already fallen out of sync.
        if not current or int(current) < SCHEMA_VERSION:
            return "database migration is not current"
    return None


async def health(request: web.Request) -> web.Response:
    """Liveness + schema sanity.

    This used to return an unconditional 200, so an orchestrator wired to /health would
    happily keep serving traffic from an instance whose migration had failed (every
    Driver/User query 500ing). It now reports the schema state and answers 503 when the
    schema is behind, matching /ready.
    """
    try:
        reason = _schema_check()
    except Exception:
        logger.exception("Health database check failed")
        reason = "database is unreachable"

    if reason:
        return web.json_response({
            "status": "degraded",
            "service": "Sarix Go API",
            "version": "1.0.0",
            "reason": reason,
        }, status=503)

    return web.json_response({
        "status": "ok",
        "service": "Sarix Go API",
        "version": "1.0.0",
    })


async def readiness(request: web.Request) -> web.Response:
    """Readiness probe: require DB connectivity, core tables, and latest migration."""
    try:
        reason = _schema_check()
    except Exception:
        logger.exception("Readiness database check failed")
        return web.json_response({"status": "not_ready"}, status=503)
    if reason:
        logger.error("Readiness check failed: %s", reason)
        return web.json_response({"status": "not_ready", "reason": reason}, status=503)
    return web.json_response({"status": "ready"})


async def health_db(request: web.Request) -> web.Response:
    """Diagnostic: report whether the newer columns exist on the live DB.

    Lets us confirm (without DB shell access) that the schema migration ran. If any
    'missing' list is non-empty, Driver/User/Order queries will 500 and the apps will
    appear broken (orders/online/etc.) — re-deploy so run_migration() can add them.
    """
    from sqlalchemy import inspect

    from app.database import engine
    from app.models import Base

    # Derived from Base.metadata, NOT a hand-written list.
    #
    # This used to check 15 hardcoded columns and was the THIRD hand-maintained schema list
    # in the repo (after migrate.py's `migrations` and models.py itself). It had already
    # drifted: of the 34 columns the migration adds it verified only 15, so `schema_ok: true`
    # was returned on databases missing orders.bonus_used / promo_discount / promo_code,
    # users.loyalty_points / referral_* / push_token, drivers.contact_phone / language and
    # more. It also asserted two columns (documents_submitted, subscription_until) that the
    # migration list cannot add -- so if they were ever missing this reported a permanent
    # failure the migration could never clear.
    #
    # An endpoint whose whole job is "confirm the migration ran" must not be able to give
    # false assurance, so the expectation now comes from the same models the ORM queries.
    try:
        insp = inspect(engine)
        live_tables = set(insp.get_table_names())
        report = {}
        all_ok = True
        for table_name, table in Base.metadata.tables.items():
            if table_name not in live_tables:
                report[table_name] = {"missing_table": True, "missing": []}
                all_ok = False
                continue
            have = {c["name"] for c in insp.get_columns(table_name)}
            missing = sorted({c.name for c in table.columns} - have)
            if missing:
                all_ok = False
                report[table_name] = {"missing": missing}
        return web.json_response({
            "dialect": engine.dialect.name,
            "schema_ok": all_ok,
            # Only problem tables are listed; a healthy database returns an empty object
            # instead of every table in the schema.
            "tables": report,
        }, status=200 if all_ok else 500)
    except Exception as e:
        # /health/db is public (no auth), so the raw exception must not go out. A driver
        # or connection failure here stringifies to the SQLAlchemy URL — host, port, user
        # and password — handing anyone who curls the endpoint the database credentials.
        # Keep the detail in the server log where operators can still read it.
        logger.error("health/db inspection failed: %s", e)
        return web.json_response({"error": "schema_inspection_failed"}, status=500)


async def legacy_db(request: web.Request) -> web.Response:
    """Backward-compatible /db endpoint that returns aggregated data.

    Some old clients may rely on this. Keep it for safety; only return public stats.
    """
    from app.database import get_session
    from app.models import Driver, Order

    session = get_session()
    try:
        drivers_count = session.query(Driver).count()
        orders_count = session.query(Order).count()
        return web.json_response({
            "info": "Legacy endpoint - use /api/* endpoints instead",
            "stat_zakaslar": orders_count,
            "drivers_count": drivers_count,
        })
    finally:
        session.close()


async def driver_order_deeplink(request: web.Request) -> web.Response:
    """Smart deep-link bridge for Telegram group order buttons.

    - If Sarix Driver (uz.sarixgo.driver) is installed on the phone, Android's intent://
      URI immediately opens the Sarix Driver app on the orders screen for this order.
    - If Sarix Driver is NOT installed on the phone, Android's S.browser_fallback_url
      (and the on-page UI) shows the 'Sarix Driver ilovasini o'rnatish' install screen
      with a one-tap button to Google Play.
    """
    from html import escape
    from urllib.parse import quote

    from app.database import get_session
    from app.models import Order
    from app.services import notify_i18n as nt

    raw_id = request.match_info.get("id", "")
    order_id = int(raw_id) if raw_id.isdigit() else 0
    install_mode = request.query.get("install") == "1"

    route_str = "Termiz — Sariosiyo — Denov — Uzun"
    detail_str = ""
    order_active = True

    if order_id > 0:
        session = get_session()
        try:
            order = session.query(Order).filter_by(id=order_id).first()
            if order:
                from_c = escape(str(order.from_city or "—"))
                to_c = escape(str(order.to_city or "—"))
                route_str = f"{from_c} ➔ {to_c}"
                price_txt = escape(nt.price_text("uz", order.price))
                service_type = getattr(order, "service_type", "taxi") or "taxi"
                if service_type == "parcel":
                    subj = "📦 Pochta"
                elif service_type == "full_car":
                    subj = "🚗 Bo'sh mashina"
                else:
                    subj = f"👥 {int(order.person_count or 1)} kishi"
                dep = escape(str(order.departure_time or "Hozir"))
                detail_str = f"{subj} · ⏰ {dep} · 💰 {price_txt}"
                order_active = order.status == "new"
            else:
                order_active = False
        except Exception:
            pass
        finally:
            session.close()

    play_url = (
        config.DRIVER_APP_URL
        or "https://play.google.com/store/apps/details?id=uz.sarixgo.driver"
    )
    base_url = config.PUBLIC_BASE_URL or "https://termiz-taxi-production.up.railway.app"
    if order_id > 0:
        fallback_url = f"{base_url}/go/driver-order/{order_id}?install=1"
        deep_path = f"orders?order_id={order_id}"
        title_txt = f"Zakas #{order_id} — Sarix Driver"
    else:
        fallback_url = f"{base_url}/go/driver?install=1"
        deep_path = "orders"
        title_txt = "Sarix Driver"

    encoded_fallback = quote(fallback_url, safe="")
    intent_url = (
        f"intent://{deep_path}#Intent;"
        f"scheme=sarixgodriver;"
        f"package=uz.sarixgo.driver;"
        f"S.browser_fallback_url={encoded_fallback};"
        f"end"
    )
    scheme_url = f"sarixgodriver://{deep_path}"

    status_banner = ""
    if order_id > 0 and not order_active:
        status_banner = (
            "<div class='taken-banner'>"
            f"⚠️ Zakas #{order_id} allaqachon boshqa haydovchi tomonidan qabul qilingan yoki bekor bo'lgan. "
            "Boshqa yangi zakaslarni ko'rish uchun Sarix Driver ilovasiga kiring."
            "</div>"
        )

    auto_script = ""
    if not install_mode:
        auto_script = f"""
  <script>
    (function() {{
      var ua = navigator.userAgent || '';
      var isAndroid = /Android/i.test(ua);
      var intentUrl = {intent_url!r};
      var schemeUrl = {scheme_url!r};
      var installBox = document.getElementById('install-card');

      // Immediately attempt to launch Sarix Driver app
      if (isAndroid) {{
        window.location.href = intentUrl;
      }} else {{
        window.location.href = schemeUrl;
      }}

      // If the user is still on this page after 1100ms, they likely don't have the app installed
      setTimeout(function() {{
        if (!document.hidden && installBox) {{
          installBox.classList.add('highlight');
        }}
      }}, 1100);
    }})();
  </script>
"""

    html_body = f"""<!DOCTYPE html>
<html lang="uz">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{escape(title_txt)}</title>
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    body {{
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0b132b;
      color: #f8fafc;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 18px;
    }}
    .card {{
      width: 100%;
      max-width: 420px;
      background: #1c2541;
      border: 1px solid rgba(255,255,255,0.1);
      border-radius: 20px;
      padding: 24px 20px;
      text-align: center;
      box-shadow: 0 20px 50px rgba(0,0,0,0.45);
    }}
    .badge {{
      display: inline-block;
      background: rgba(245, 158, 11, 0.18);
      color: #fbbf24;
      font-weight: 700;
      font-size: 13px;
      padding: 6px 14px;
      border-radius: 999px;
      margin-bottom: 12px;
    }}
    h1 {{
      font-size: 22px;
      font-weight: 800;
      margin-bottom: 8px;
      color: #ffffff;
    }}
    .route {{
      font-size: 18px;
      font-weight: 700;
      color: #38bdf8;
      margin-bottom: 6px;
    }}
    .details {{
      font-size: 14px;
      color: #cbd5e1;
      margin-bottom: 18px;
    }}
    .taken-banner {{
      background: rgba(239, 68, 68, 0.18);
      border: 1px solid rgba(239, 68, 68, 0.45);
      color: #fecaca;
      border-radius: 12px;
      padding: 12px;
      font-size: 13.5px;
      margin-bottom: 16px;
      line-height: 1.45;
    }}
    .btn {{
      display: block;
      width: 100%;
      padding: 15px 16px;
      border-radius: 14px;
      font-size: 16px;
      font-weight: 700;
      text-decoration: none;
      margin-bottom: 12px;
      transition: transform 0.12s ease;
    }}
    .btn:active {{ transform: scale(0.98); }}
    .btn-open {{
      background: #f59e0b;
      color: #0f172a;
    }}
    .install-card {{
      margin-top: 16px;
      padding: 16px;
      border-radius: 16px;
      background: rgba(16, 185, 129, 0.12);
      border: 1.5px solid rgba(16, 185, 129, 0.4);
      text-align: left;
    }}
    .install-card.highlight {{
      background: rgba(16, 185, 129, 0.22);
      border-color: #10b981;
      box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.25);
    }}
    .install-title {{
      font-size: 15px;
      font-weight: 800;
      color: #34d399;
      margin-bottom: 6px;
    }}
    .install-sub {{
      font-size: 13.5px;
      color: #e2e8f0;
      line-height: 1.45;
      margin-bottom: 12px;
    }}
    .btn-install {{
      background: #10b981;
      color: #052e16;
      margin-bottom: 0;
      text-align: center;
    }}
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">🚖 SARIX DRIVER</div>
    <h1>{"Zakas #" + str(order_id) if order_id > 0 else "Haydovchi ilovasi"}</h1>
    <div class="route">{route_str}</div>
    {f'<div class="details">{detail_str}</div>' if detail_str else ''}
    {status_banner}

    <a class="btn btn-open" href="{escape(intent_url)}">
      🚖 Sarix Driver ilovasida ochish{f" (#{order_id})" if order_id > 0 else ""}
    </a>

    <div id="install-card" class="install-card{' highlight' if install_mode else ''}">
      <div class="install-title">📲 Sarix Driver o'rnatilmaganmi?</div>
      <div class="install-sub">
        Zakasni qabul qilish va mijoz telefon raqamini ko'rish uchun
        <b>Sarix Driver</b> ilovasini o'rnating.<br>
        🎁 Yangi haydovchilarga <b>30 kun komissiya 0% (bepul)</b>!
      </div>
      <a class="btn btn-install" href="{escape(play_url)}">
        📥 Sarix Driver ilovasini o'rnatish (Google Play)
      </a>
    </div>
  </div>
{auto_script}
</body>
</html>"""
    return web.Response(
        text=html_body,
        content_type="text/html",
        headers={"Cache-Control": "no-store"},
    )


# aiohttp defaults to a 1 MiB request body, which rejects ordinary phone
# screenshots before any handler runs — and does so with a plain-text 413 the
# apps cannot show a useful message for. Keep this above the per-handler 5 MB
# image limit so those handlers produce their own JSON error instead.
MAX_REQUEST_BODY_SIZE = 6 * 1024 * 1024


def create_app(bot=None) -> web.Application:
    """Create and configure the API application."""
    # Imported here rather than at module scope to keep the existing import order: the
    # admin package is already imported lazily further down, in setup_admin_routes.
    from app.admin.middleware import admin_auth_middleware

    # Order matters. admin_auth_middleware runs innermost of the three, so an
    # unauthenticated /admin request is still wrapped by the security headers and the
    # CORS handling above it — a 401 or a login redirect carries the same headers as a
    # normal page.
    app = web.Application(
        middlewares=[security_headers_middleware, cors_middleware, admin_auth_middleware],
        client_max_size=MAX_REQUEST_BODY_SIZE,
    )

    if bot is not None:
        app["bot"] = bot

    # Health & Deep-link bridges
    app.router.add_get("/", health)
    app.router.add_get("/health", health)
    app.router.add_get("/ready", readiness)
    app.router.add_get("/health/ready", readiness)
    app.router.add_get("/health/db", health_db)
    app.router.add_get(r"/go/driver-order/{id:\d+}", driver_order_deeplink)
    app.router.add_get("/go/driver", driver_order_deeplink)

    # Auth
    app.router.add_post("/api/auth/request-otp", auth_api.request_otp)
    app.router.add_post("/api/auth/verify-otp", auth_api.verify_otp_endpoint)
    app.router.add_post("/api/auth/telegram/start", auth_api.telegram_start)
    app.router.add_get("/api/auth/telegram/check", auth_api.telegram_check)
    app.router.add_post("/api/auth/telegram/verify-code", auth_api.telegram_verify_code)
    app.router.add_post("/api/auth/google", auth_api.google_login)
    app.router.add_post("/api/auth/google/start", auth_api.google_start)
    app.router.add_get("/api/auth/google/authorize", auth_api.google_authorize)
    app.router.add_get("/api/auth/google/callback", auth_api.google_callback)
    app.router.add_post("/api/auth/google/verify-code", auth_api.google_verify_code)
    app.router.add_post("/api/auth/google/confirm-link", auth_api.google_confirm_link)
    app.router.add_get("/api/auth/me", auth_api.me)
    app.router.add_patch("/api/auth/me", auth_api.update_profile)
    app.router.add_post("/api/auth/change-phone", auth_api.change_phone)

    # Routes (yo'nalishlar)
    app.router.add_get("/api/routes/cities", routes_api.list_cities)
    app.router.add_get("/api/routes", routes_api.list_routes)
    app.router.add_get("/api/routes/price", routes_api.get_route_price)
    app.router.add_get("/api/routes/live-stats", routes_api.get_route_live_stats)

    # Orders
    app.router.add_post("/api/orders", orders_api.create_order)
    app.router.add_get("/api/orders/my", orders_api.list_my_orders)
    app.router.add_get(r"/api/orders/{id:\d+}", orders_api.get_order)
    app.router.add_post(r"/api/orders/{id:\d+}/cancel", orders_api.cancel_order)
    app.router.add_get(r"/api/orders/{id:\d+}/messages", orders_api.list_order_messages)
    app.router.add_post(r"/api/orders/{id:\d+}/messages", orders_api.send_order_message)

    # Driver endpoints (haydovchi ilovasi)
    app.router.add_post("/api/driver/login", drivers_api.driver_login)  # always returns 410
    app.router.add_post("/api/driver/request-otp", drivers_api.driver_request_otp)
    app.router.add_post("/api/driver/verify-otp", drivers_api.driver_verify_otp)
    app.router.add_post("/api/driver/telegram/start", drivers_api.driver_telegram_start)
    app.router.add_get("/api/driver/telegram/check", drivers_api.driver_telegram_check)
    app.router.add_post(
        "/api/driver/telegram/verify-code", drivers_api.driver_telegram_verify_code
    )
    app.router.add_post("/api/driver/google", drivers_api.driver_google_login)
    app.router.add_post("/api/driver/google/start", drivers_api.driver_google_start)
    app.router.add_get("/api/driver/google/authorize", drivers_api.driver_google_authorize)
    app.router.add_get("/api/driver/google/callback", drivers_api.driver_google_callback)
    app.router.add_post(
        "/api/driver/google/verify-code", drivers_api.driver_google_verify_code
    )
    app.router.add_post(
        "/api/driver/google/request-link", drivers_api.driver_google_request_link
    )
    app.router.add_post(
        "/api/driver/google/confirm-link", drivers_api.driver_google_confirm_link
    )
    app.router.add_get("/api/driver/me", drivers_api.driver_me)
    app.router.add_patch("/api/driver/me", drivers_api.driver_update_me)
    app.router.add_post("/api/driver/documents/submit", drivers_api.submit_documents)
    app.router.add_get("/api/car-models", drivers_api.get_car_models)
    app.router.add_post("/api/driver/online", drivers_api.driver_set_online)
    app.router.add_post("/api/driver/location", drivers_api.driver_update_location)
    app.router.add_get("/api/driver/orders/available", drivers_api.list_available_orders)
    app.router.add_get("/api/driver/orders/active", drivers_api.list_my_active)
    app.router.add_get("/api/driver/orders/history", drivers_api.driver_orders_history)
    app.router.add_post(r"/api/driver/orders/{id:\d+}/accept", drivers_api.accept_order)
    app.router.add_post(r"/api/driver/orders/{id:\d+}/arrived", drivers_api.mark_arrived)
    app.router.add_post(r"/api/driver/orders/{id:\d+}/start", drivers_api.start_trip)
    app.router.add_post(r"/api/driver/orders/{id:\d+}/complete", drivers_api.complete_order)
    app.router.add_post(r"/api/driver/orders/{id:\d+}/cancel", drivers_api.cancel_by_driver)
    app.router.add_get(r"/api/driver/orders/{id:\d+}/messages", drivers_api.driver_list_order_messages)
    app.router.add_post(r"/api/driver/orders/{id:\d+}/messages", drivers_api.driver_send_order_message)
    app.router.add_get("/api/driver/balance/history", drivers_api.driver_balance_history)
    app.router.add_get("/api/drivers/recommendations", drivers_api.list_recommended_drivers)

    # AI Assistant + Support
    app.router.add_post("/api/ai/chat", ai_api.chat)
    app.router.add_get("/api/support", ai_api.get_support_info)

    # Payments (Atmos, Click Uz, Payme, manual card)
    app.router.add_get("/api/payments/methods", payments_api.list_methods)
    app.router.add_post("/api/payments/atmos/create", payments_api.create_atmos_payment)
    app.router.add_post("/api/payments/atmos/webhook", payments_api.atmos_webhook)
    app.router.add_post(
        r"/api/payments/atmos/{id:\d+}/verify", payments_api.verify_atmos_payment
    )
    # Click/Payme remain unrouted until their merchant flows are certified.
    app.router.add_get("/api/driver/payments", payments_api.list_driver_payments)
    app.router.add_post("/api/driver/payments/topup", payments_api.topup_with_screenshot)
    app.router.add_get(r"/api/payments/{id:\d+}/status", payments_api.get_payment_status)
    app.router.add_get(r"/api/payments/{id:\d+}/receipt", payments_api.get_payment_receipt)

    # Push Notifications
    app.router.add_post("/api/notifications/register-token", notif_api.register_token)
    app.router.add_post("/api/notifications/remove-token", notif_api.remove_token)
    # In-app inbox: lets a broadcast reach users who never got (or never could get) a push.
    app.router.add_get("/api/notifications", notif_api.list_notifications)
    app.router.add_post("/api/notifications/read", notif_api.mark_notifications_read)

    # Ratings (passenger ↔ driver)
    app.router.add_post(r"/api/orders/{id:\d+}/rate-driver", ratings_api.passenger_rate_driver)
    app.router.add_post(r"/api/driver/orders/{id:\d+}/rate-passenger", ratings_api.driver_rate_passenger)
    app.router.add_get(r"/api/orders/{id:\d+}/rating", ratings_api.get_order_rating_status)

    # Saved addresses (passenger)
    app.router.add_get("/api/addresses", addresses_api.list_addresses)
    app.router.add_post("/api/addresses", addresses_api.create_address)
    app.router.add_patch(r"/api/addresses/{id:\d+}", addresses_api.update_address)
    app.router.add_delete(r"/api/addresses/{id:\d+}", addresses_api.delete_address)

    # Promo codes, Referral & Loyalty (single bonus wallet)
    app.router.add_post("/api/promo/validate", promo_api.validate_promo)
    app.router.add_get("/api/referral", promo_api.get_referral_info)
    app.router.add_post("/api/referral/apply", promo_api.apply_referral_code)
    app.router.add_get("/api/loyalty", promo_api.get_loyalty_info)
    app.router.add_get("/api/bonus/transactions", promo_api.get_bonus_transactions)

    # Driver statistics & Year-in-review
    app.router.add_get("/api/driver/stats", driver_stats_api.driver_stats)
    app.router.add_get("/api/driver/year-in-review", year_review_api.driver_year_in_review)
    app.router.add_get("/api/user/year-in-review", year_review_api.passenger_year_in_review)

    # App config (version, features, force update)
    app.router.add_get("/api/config", app_config_api.get_app_config)

    # SOS / Emergency
    app.router.add_post("/api/sos", sos_api.trigger_sos)

    # File uploads
    app.router.add_post("/api/driver/upload/car-photo", uploads_api.upload_car_photo)
    app.router.add_post("/api/driver/upload/license", uploads_api.upload_license_photo)
    app.router.add_post("/api/driver/upload/license-back", uploads_api.upload_license_back)
    app.router.add_post("/api/driver/upload/tech-passport", uploads_api.upload_tech_passport)
    app.router.add_post("/api/driver/upload/tech-passport-back", uploads_api.upload_tech_passport_back)
    app.router.add_post("/api/driver/upload/profile-photo", uploads_api.upload_driver_profile_photo)
    app.router.add_post("/api/upload/profile-photo", uploads_api.upload_passenger_profile_photo)
    app.router.add_get("/api/driver/documents/{kind}", uploads_api.serve_driver_document)
    app.router.add_get("/uploads/{filename}", uploads_api.serve_upload)

    # WebSocket
    app.router.add_get("/ws", websocket_handler)

    # Legacy compatibility
    app.router.add_get("/db", legacy_db)

    # Admin panel
    from app.admin import setup_admin_routes
    setup_admin_routes(app)

    # Telegram Mini App (/webapp + /api/webapp/*)
    from app.api.webapp import setup_webapp_routes
    setup_webapp_routes(app)

    return app


async def start_api_server(bot=None, host: str = "0.0.0.0", port: int = 8080):
    """Start the API server (returns runner so it can be stopped)."""
    app = create_app(bot=bot)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, host, port)
    await site.start()
    logger.info(f"✅ API server started on {host}:{port}")
    return runner, app
