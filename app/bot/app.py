"""Assembles the Telegram Application, registers handlers, and runs the bot + API.

This is the thin wiring layer that used to be the bottom of the 900-line ``main.py``.
All behaviour lives in the ``app.bot.handlers.*`` modules; here we just connect them.
"""
import asyncio
import logging

from telegram.ext import (
    ApplicationBuilder,
    CallbackQueryHandler,
    CommandHandler,
    ContextTypes,
    ConversationHandler,
    MessageHandler,
    filters,
)

from app import admin_commands as admcmd
from app import config as app_config
from app.api.server import start_api_server
from app.bot import keyboards as kb
from app.bot.handlers import (
    admin_actions,
    driver_registration,
    menu,
    orders,
    passenger_order,
    payments,
)
from app.bot.notifications import notify_admin_order_cancelled
from app.bot.pdf import (
    cmd_driver_documents,
    driver_doc_review_callback,
    driver_pdf_callback,
)
from app.bot.state import BOT_TOKEN
from app.bot.store import store
from app.database import init_db
from app.migrate import run_migration
from app.services.monitoring import capture_exception, init_sentry

logger = logging.getLogger("sarixgo.bot")


def _build_order_conversation() -> ConversationHandler:
    from app.bot.state import (
        ASK_FROM,
        ASK_NAME,
        ASK_PERSON_COUNT,
        ASK_PHONE,
        ASK_TIME,
        ASK_TO,
    )
    text_only = filters.TEXT & ~filters.COMMAND
    return ConversationHandler(
        entry_points=[MessageHandler(
            filters.Regex(f"^{kb.BTN_ORDER_TAXI}$"), passenger_order.start_order)],
        states={
            ASK_NAME: [MessageHandler(text_only, passenger_order.ask_phone)],
            ASK_PHONE: [MessageHandler(filters.CONTACT | text_only, passenger_order.ask_from)],
            ASK_FROM: [MessageHandler(
                filters.LOCATION | text_only, passenger_order.ask_to)],
            ASK_TO: [MessageHandler(text_only, passenger_order.ask_person_count)],
            ASK_PERSON_COUNT: [MessageHandler(text_only, passenger_order.ask_time)],
            ASK_TIME: [MessageHandler(text_only, passenger_order.finish_order)],
            ConversationHandler.TIMEOUT: [
                MessageHandler(filters.ALL, passenger_order.order_timeout)],
        },
        fallbacks=[
            CommandHandler("start", passenger_order.restart_from_order),
            CommandHandler("cancel", passenger_order.cancel_order_form),
            MessageHandler(filters.Regex(f"^{kb.BTN_CANCEL}$"),
                           passenger_order.cancel_order_form),
        ],
        # Drop a half-filled form after 30 minutes of silence. Without this the passenger
        # stayed pinned in whatever state they abandoned, so their next message — hours or
        # days later — was consumed as the missing answer and a real order was created
        # from stale data. The TIMEOUT state above is only reachable once this is set.
        conversation_timeout=1800,
    )


def _build_driver_registration_conversation() -> ConversationHandler:
    from app.bot.state import (
        REG_CAR_MODEL,
        REG_CAR_NUMBER,
        REG_CAR_YEAR,
        REG_FIRST_NAME,
        REG_LAST_NAME,
        REG_PHONE,
        REG_PINFL,
    )
    dr = driver_registration
    text_only = filters.TEXT & ~filters.COMMAND
    return ConversationHandler(
        entry_points=[MessageHandler(
            filters.Regex(f"^{kb.BTN_BECOME_DRIVER}$"), dr.reg_start)],
        states={
            REG_PHONE: [MessageHandler(filters.CONTACT | text_only, dr.reg_phone)],
            REG_FIRST_NAME: [MessageHandler(text_only, dr.reg_first_name)],
            REG_LAST_NAME: [MessageHandler(text_only, dr.reg_last_name)],
            REG_PINFL: [MessageHandler(text_only, dr.reg_pinfl)],
            REG_CAR_NUMBER: [MessageHandler(text_only, dr.reg_car_number)],
            REG_CAR_MODEL: [MessageHandler(text_only, dr.reg_car_model)],
            REG_CAR_YEAR: [MessageHandler(text_only, dr.reg_car_year)],
        },
        fallbacks=[
            CommandHandler("cancel", dr.reg_cancel),
            MessageHandler(filters.Regex(f"^{kb.BTN_CANCEL}$"), dr.reg_cancel),
        ],
        name="driver_registration",
    )


async def _photo_router(update, context: ContextTypes.DEFAULT_TYPE):
    if update.effective_chat and update.effective_chat.type in ("group", "supergroup"):
        return
    if context.user_data.get("topup_step") == "receipt":
        await payments.receive_receipt(update, context)
        return

    # `broadcast_media` returns silently unless the sender is an admin *and* is mid
    # broadcast, so any other photo used to disappear without a word. The costly case is
    # a driver sending a top-up receipt when `topup_step` was never set or was lost to a
    # bot restart: they have already paid, they see no error, and nobody is notified.
    # Tell them how to submit it instead of swallowing the message.
    if await admin_actions.broadcast_media(update, context):
        return

    try:
        if update.effective_user and store.is_driver(update.effective_user.id):
            await update.message.reply_text(
                "📷 Rasm qabul qilindi, lekin to'lov jarayoni boshlanmagan.\n\n"
                f"Chekni yuborish uchun: «{kb.BTN_CABINET}» → summani tanlang → "
                "so'ngra chek rasmini yuboring.\n\n"
                "⚠️ To'lovni allaqachon amalga oshirgan bo'lsangiz, chekni saqlab turing "
                "va shu tartibda qayta yuboring — pulingiz yo'qolmaydi."
            )
    except Exception as e:  # pragma: no cover - defensive
        logger.warning("photo fallback failed: %s", e)


def _register_admin_commands(app) -> None:
    for name, handler in {
        "stats": admcmd.cmd_stats, "drivers": admcmd.cmd_drivers, "driver": admcmd.cmd_driver,
        "add_driver": admcmd.cmd_add_driver, "users": admcmd.cmd_users,
        "orders": admcmd.cmd_orders, "find": admcmd.cmd_find, "balance": admcmd.cmd_balance,
        "broadcast": admcmd.cmd_broadcast, "history": admcmd.cmd_history,
        "payments": admcmd.cmd_payments, "export": admcmd.cmd_export,
        "admin_help": admcmd.cmd_admin_help, "push_all": admcmd.cmd_push_all,
        "push_drivers": admcmd.cmd_push_drivers, "push_passengers": admcmd.cmd_push_passengers,
        "push_user": admcmd.cmd_push_user, "verify": admcmd.cmd_verify,
        "reject": admcmd.cmd_reject, "price": admcmd.cmd_price,
        "commission": admcmd.cmd_commission, "online_drivers": admcmd.cmd_online_drivers,
        "active_orders": admcmd.cmd_active_orders, "revenue": admcmd.cmd_revenue,
        "top_drivers": admcmd.cmd_top_drivers,
        "versiya": admcmd.cmd_min_version, "min_version": admcmd.cmd_min_version,
    }.items():
        app.add_handler(CommandHandler(name, handler))
    app.add_handler(CallbackQueryHandler(admcmd.admin_callback, pattern="^adm_"))


def _register_handlers(app) -> None:
    app.add_handler(CommandHandler("start", menu.start))
    app.add_handler(CommandHandler("admin", menu.admin_panel))
    app.add_handler(CommandHandler("pul", admin_actions.add_balance_command))
    app.add_handler(CommandHandler("guruh_post", admin_actions.cmd_group_post))
    app.add_handler(MessageHandler(
        filters.Regex(r"(?i)^\s*/?guruh_post(?:@\w+)?\s*$"),
        admin_actions.cmd_group_post,
    ))
    app.add_handler(MessageHandler(
        filters.ChatType.GROUPS, admin_actions.group_auto_reply))
    _register_admin_commands(app)

    app.add_handler(_build_order_conversation())
    app.add_handler(_build_driver_registration_conversation())
    app.add_handler(CommandHandler("hujjat", cmd_driver_documents))

    app.add_handler(MessageHandler(filters.CONTACT, driver_registration.save_shared_contact))
    app.add_handler(MessageHandler(filters.PHOTO, _photo_router))
    app.add_handler(MessageHandler(
        filters.VIDEO | filters.Document.ALL, admin_actions.broadcast_media))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, menu.text_router))

    app.add_handler(CallbackQueryHandler(payments.cabinet_topup, pattern="^cabinet_topup$"))
    app.add_handler(CallbackQueryHandler(payments.select_amount, pattern="^topup_amount_"))
    app.add_handler(CallbackQueryHandler(payments.approve_receipt, pattern="^topup_(ok|no)_"))
    app.add_handler(CallbackQueryHandler(payments.approve_app_topup, pattern="^apppay_(ok|no|amt)_"))
    app.add_handler(CallbackQueryHandler(payments.start_edit_payment_amount, pattern="^(apppay|topup)_edit_"))
    app.add_handler(CallbackQueryHandler(driver_pdf_callback, pattern="^drvpdf_"))
    app.add_handler(CallbackQueryHandler(driver_doc_review_callback, pattern="^drvdoc_(ok|no)_"))
    app.add_handler(CallbackQueryHandler(
        orders.order_action_callback,
        pattern="^(order_close|driver_cancel|passenger_cancel)_"))
    app.add_handler(CallbackQueryHandler(
        orders.admin_order_refund_callback,
        pattern="^ordref_(ok|no)_"))
    app.add_handler(CallbackQueryHandler(admin_actions.stats_callback, pattern="^stat_"))

    # Global error handler. Without one, any exception inside a handler was logged by PTB
    # and the user simply got NO reply -- indistinguishable from a dead bot.
    app.add_error_handler(_on_error)

    app.job_queue.run_repeating(admin_actions.group_reminder, interval=21600, first=10)


async def _on_error(update: object, context: ContextTypes.DEFAULT_TYPE) -> None:
    """Log the failure and tell the user something went wrong."""
    logger.exception("Unhandled error in bot handler", exc_info=context.error)
    message = getattr(update, "effective_message", None)
    if message is None:
        return
    try:
        await message.reply_text(
            "⚠️ Kutilmagan xatolik yuz berdi. Iltimos, qayta urinib ko'ring "
            "yoki /start bosing."
        )
    except Exception:
        # Never let the error handler raise.
        logger.debug("Could not deliver the error notice to the user", exc_info=True)


def _log_startup_advisories() -> None:
    if app_config.JWT_SECRET in ("dev-jwt-secret",
                                 "change_this_to_random_string_in_production"):
        logger.warning("⚠️ JWT_SECRET is using the default value. Set a strong, STABLE "
                       "JWT_SECRET so tokens stay valid across restarts.")
    if app_config.ADMIN_USERNAME == "admin" and app_config.ADMIN_PASSWORD == "admin123":
        logger.warning("⚠️ Admin panel is using default credentials (admin/admin123).")
    dburl = app_config.DATABASE_URL
    if dburl.startswith("sqlite"):
        db_display = dburl
    else:
        try:
            from urllib.parse import urlsplit
            s = urlsplit(dburl)
            db_display = f"{s.scheme}://***@{s.hostname or '?'}/{(s.path or '').lstrip('/')}"
        except Exception:
            db_display = dburl.split("://", 1)[0] + "://***"
    logger.info("🗄  Database: %s", db_display)


#: Live handles for the background scheduler tasks, so shutdown can cancel them.
_BACKGROUND_TASKS: list[asyncio.Task] = []

#: Seconds to wait before restarting a scheduler that exited on its own.
_SCHEDULER_RESTART_DELAY = 5

#: Give up after this many restarts of the SAME scheduler, to avoid a hot crash loop
#: hammering the DB. Reaching it is reported at CRITICAL and left dead deliberately.
_SCHEDULER_MAX_RESTARTS = 10

_scheduler_restarts: dict[str, int] = {}


def _start_supervised(name: str, factory) -> None:
    """Start a background scheduler and restart it if it ever exits by itself.

    The four schedulers each wrap their loop body in try/except and their task handles are
    cancelled on shutdown, but NOTHING restarted a task that actually exited -- a
    BaseException, an error raised inside the `finally`/stop-event path, or an unexpected
    return would end it silently and permanently. Commission collection simply stops, and
    the only symptom is revenue quietly not arriving; there is no alert, and /health only
    checks the schema.

    Restart is deliberately capped: an immediately-failing scheduler would otherwise spin
    against the database forever.
    """
    try:
        task = factory()
    except Exception as start_error:
        logger.critical("Scheduler '%s' failed to START", name, exc_info=True)
        capture_exception(start_error)
        return

    def _on_done(finished: asyncio.Task) -> None:
        if finished.cancelled():
            return  # orderly shutdown
        exc = finished.exception()
        attempts = _scheduler_restarts.get(name, 0) + 1
        _scheduler_restarts[name] = attempts
        if attempts > _SCHEDULER_MAX_RESTARTS:
            logger.critical(
                "Scheduler '%s' died %s times — giving up. It is now NOT running.",
                name, attempts, exc_info=exc,
            )
            if exc is not None:
                capture_exception(exc)
            return
        logger.error(
            "Scheduler '%s' exited unexpectedly (attempt %s/%s) — restarting in %ss",
            name, attempts, _SCHEDULER_MAX_RESTARTS, _SCHEDULER_RESTART_DELAY,
            exc_info=exc,
        )
        # A task that simply RETURNED has no exception to report, but exiting at all is
        # still a bug worth the restart -- these loops are meant to run forever.
        if exc is not None:
            capture_exception(exc)
        loop = asyncio.get_running_loop()
        loop.call_later(_SCHEDULER_RESTART_DELAY, _start_supervised, name, factory)

    task.add_done_callback(_on_done)
    _BACKGROUND_TASKS.append(task)
    logger.info("✅ Scheduler '%s' started", name)


async def run():
    init_sentry()
    _log_startup_advisories()

    logger.info("🔄 Initializing database...")
    init_db()
    # Fail FAST on a migration error.
    #
    # This used to log "Migration error (non-fatal)" and carry on serving, which meant an
    # instance whose schema was half-applied still accepted traffic: every Driver/User query
    # 500s and the apps look broken with no obvious cause. It also contradicted the process
    # itself -- /health and /ready already answer 503 when the migration is behind, so the
    # code both refused to be routed traffic AND kept running.
    #
    # Raising here lets the platform restart policy (railway.json: ON_FAILURE, 10 retries)
    # keep the PREVIOUS healthy release serving instead of promoting a broken one.
    try:
        run_migration()
    except Exception as migration_error:
        logger.critical(
            "Migration failed — refusing to start on a schema we cannot trust",
            exc_info=True,
        )
        capture_exception(migration_error)
        raise

    issues = app_config.validate()
    for issue in issues:
        logger.error("❌ Config issue: %s", issue)
    if issues and not BOT_TOKEN:
        raise SystemExit("BOT_TOKEN not configured. Set it in .env")
    app_config.log_security_status()

    app = ApplicationBuilder().token(BOT_TOKEN).build()
    _register_handlers(app)

    api_runner, api_app = await start_api_server(
        bot=app.bot, host=app_config.API_HOST, port=app_config.API_PORT)
    api_app["bot_notify_order_cancel"] = notify_admin_order_cancelled

    # Keep the task handles. Each start_* returns an asyncio.Task that used to be
    # discarded, so nothing could cancel the loops on shutdown and a task that died
    # from an exception was garbage-collected without its error ever being retrieved.
    _BACKGROUND_TASKS.clear()

    from app.api.payments import start_payment_cleanup_scheduler
    from app.services.commission_scheduler import start_commission_scheduler
    from app.services.order_expiry import start_order_expiry_scheduler
    from app.services.push import start_receipt_scheduler

    for name, factory in (
        ("commission", start_commission_scheduler),
        ("order_expiry", start_order_expiry_scheduler),
        ("push_receipts", start_receipt_scheduler),
        ("payment_cleanup", start_payment_cleanup_scheduler),
    ):
        _start_supervised(name, factory)

    await app.initialize()
    await app.start()
    if app_config.WEBAPP_URL:
        try:
            from telegram import MenuButtonWebApp, WebAppInfo
            await app.bot.set_chat_menu_button(
                menu_button=MenuButtonWebApp(
                    text="Sarix Go",
                    web_app=WebAppInfo(url=app_config.WEBAPP_URL),
                )
            )
            logger.info("✅ Telegram Mini App menu button configured: %s", app_config.WEBAPP_URL)
        except Exception as e:
            logger.warning("⚠️ Could not set Telegram Mini App menu button: %s", e)
    await app.updater.start_polling()
    logger.info("✅ Bot ishga tushdi (Sarix Go API + Telegram Bot)")

    try:
        from app.support_bot import start_support_bot
        await start_support_bot()
    except Exception as e:
        logger.error("Support bot failed to start: %s", e)

    # Orderly shutdown. Previously the coroutine just blocked forever, so on SIGTERM the
    # aiohttp site, the polling HTTP session and the scheduler tasks were torn down
    # abruptly -- leaking sockets and causing getUpdates conflicts on the next start.
    try:
        await asyncio.Event().wait()
    except (asyncio.CancelledError, KeyboardInterrupt):
        logger.info("Shutdown requested, stopping cleanly...")
        raise
    finally:
        for task in _BACKGROUND_TASKS:
            task.cancel()
        if _BACKGROUND_TASKS:
            await asyncio.gather(*_BACKGROUND_TASKS, return_exceptions=True)
            _BACKGROUND_TASKS.clear()
        try:
            if app.updater.running:
                await app.updater.stop()
        except Exception:
            logger.debug("Updater stop failed", exc_info=True)
        for shutdown_step in (app.stop, app.shutdown):
            try:
                await shutdown_step()
            except Exception:
                logger.debug("Bot shutdown step failed", exc_info=True)
        try:
            await api_runner.cleanup()
        except Exception:
            logger.debug("API runner cleanup failed", exc_info=True)
