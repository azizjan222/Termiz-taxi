"""Live, admin-editable settings.

The web admin Settings page (and the bot) write these values into the ``Setting`` table.
The rest of the backend must READ them from here — with the ``config.*`` environment
values as a fallback — so a change made in the admin panel takes effect immediately.

Previously only ``commission_percent`` was wired up this way. ``min_balance``,
``free_trial_days`` and ``free_trial_limit`` were saved by the Settings page but IGNORED
(the code kept using the env constants), so editing them in the panel did nothing.
"""
from app import config
from app.database import get_session
from app.models import Setting


def get_int_setting(session, key: str, default: int, *, lo=None, hi=None) -> int:
    """Read an integer Setting by key, falling back to ``default``.

    Ignores missing/blank/out-of-range/non-numeric values (returns ``default`` for
    those) so a bad row in the table can never break the caller.
    """
    try:
        row = session.query(Setting).filter_by(key=key).first()
        if row and row.value is not None and str(row.value).strip() != "":
            val = int(float(str(row.value).strip()))
            if (lo is None or val >= lo) and (hi is None or val <= hi):
                return val
    except Exception:
        pass
    return default


def get_min_driver_balance(session=None) -> int:
    """Minimum balance a driver needs to accept orders (admin key ``min_balance``)."""
    if session is not None:
        return get_int_setting(session, "min_balance", config.MIN_DRIVER_BALANCE, lo=0)
    s = get_session()
    try:
        return get_int_setting(s, "min_balance", config.MIN_DRIVER_BALANCE, lo=0)
    finally:
        s.close()


def get_free_trial_days(session) -> int:
    """Free-trial length in days (admin key ``free_trial_days``)."""
    return get_int_setting(session, "free_trial_days", config.FREE_TRIAL_DAYS, lo=0)


def get_free_trial_limit(session) -> int:
    """How many drivers get the free trial (admin key ``free_trial_limit``)."""
    return get_int_setting(session, "free_trial_limit", config.FREE_TRIAL_DRIVER_LIMIT, lo=0)


# ============= Loyalty & referral (admin-editable) =============

def get_loyalty_points_per_ride(session) -> int:
    """Points earned per completed ride (admin key ``loyalty_points_per_ride``)."""
    return get_int_setting(session, "loyalty_points_per_ride", config.LOYALTY_POINTS_PER_RIDE, lo=0)


def get_loyalty_threshold(session) -> int:
    """Points needed before they convert to bonus (admin key ``loyalty_reward_threshold``)."""
    return get_int_setting(session, "loyalty_reward_threshold", config.LOYALTY_REWARD_THRESHOLD, lo=1)


def get_loyalty_reward(session) -> int:
    """Bonus granted each time the threshold is reached (admin key ``loyalty_reward_bonus``)."""
    return get_int_setting(session, "loyalty_reward_bonus", config.LOYALTY_REWARD_BONUS, lo=0)


def get_referral_referrer_bonus(session) -> int:
    """Bonus paid to the referrer (admin key ``referral_referrer_bonus``)."""
    return get_int_setting(session, "referral_referrer_bonus", config.REFERRAL_REFERRER_BONUS, lo=0)


def get_referral_new_user_bonus(session) -> int:
    """Bonus paid to an invited passenger per qualifying ride (``referral_new_user_bonus``)."""
    return get_int_setting(session, "referral_new_user_bonus", config.REFERRAL_NEW_USER_BONUS, lo=0)


def get_referral_new_user_max_rides(session) -> int:
    """How many of the invited passenger's first rides earn the new-user bonus
    (admin key ``referral_new_user_max_rides``)."""
    return get_int_setting(session, "referral_new_user_max_rides", config.REFERRAL_NEW_USER_MAX_RIDES, lo=0)


def get_bonus_max_per_ride(session) -> int:
    """Max bonus applied to a single ride (admin key ``bonus_max_per_ride``)."""
    return get_int_setting(session, "bonus_max_per_ride", config.BONUS_MAX_PER_RIDE, lo=0)


def get_referral_max_rewarded(session) -> int:
    """Max referrals one user can be rewarded for; 0 = unlimited
    (admin key ``referral_max_rewarded``). Fraud guard against mass fake invites."""
    return get_int_setting(session, "referral_max_rewarded", config.REFERRAL_MAX_REWARDED, lo=0)



# ============= Maintenance switches =============
#
# There are TWO independent maintenance flags, and the split is deliberate.
#
# ``maintenance_mode`` pauses the Telegram bot. It is the original key, read by
# ``app/bot/store.py:is_maintenance`` and written by both the bot's admin command and the web
# panel, so it keeps its name — renaming it would silently un-pause a bot that an operator had
# deliberately paused, which is the one failure mode this feature must not have.
#
# ``maintenance_mode_apps`` pauses the two mobile apps, via ``GET /api/config``. It is new.
# Before it existed the panel showed a single "Texnik xizmat rejimi" checkbox that stopped the
# bot only, while ``app_config.py`` returned a HARDCODED ``maintenance_mode: False`` — so both
# apps kept taking orders and the operator had no way to tell. Enabling both switches is what
# "pause everything" means; either one alone is a legitimate state.
#
# Truthiness is deliberately permissive on read: the bot writes "true"/"false", the web panel
# writes "1"/"0", and a human poking at the table might type "yes". All three must work.
_TRUTHY = ("1", "true", "yes", "on")


def get_bool_setting(session, key: str, default: bool = False) -> bool:
    """Read a boolean ``Setting`` by key, falling back to ``default``.

    A missing row means "not configured" -> ``default``. Anything present but unrecognised
    reads as False rather than raising, so a malformed row cannot take the service down; the
    cost of that choice is that a typo reads as "off", which for a maintenance switch is the
    safer direction (the service stays up rather than going dark unexpectedly).
    """
    try:
        row = session.query(Setting).filter_by(key=key).first()
        if row is None or row.value is None or str(row.value).strip() == "":
            return default
        return str(row.value).strip().lower() in _TRUTHY
    except Exception:
        return default


def is_apps_maintenance(session=None) -> bool:
    """Whether the mobile apps should show their maintenance screen.

    Accepts an optional session so request handlers that already have one do not open a
    second; ``app_config.py`` has none, hence the fallback.
    """
    if session is not None:
        return get_bool_setting(session, "maintenance_mode_apps", False)
    s = get_session()
    try:
        return get_bool_setting(s, "maintenance_mode_apps", False)
    finally:
        s.close()


def is_bot_maintenance(session=None) -> bool:
    """Whether the Telegram bot should refuse to serve non-admin users.

    ``app/bot/store.py`` has its own reader for this key (it predates this module and owns the
    write path too). This exists so the admin API and any future caller can read the same flag
    without importing the bot package, which pulls in telegram libraries.
    """
    if session is not None:
        return get_bool_setting(session, "maintenance_mode", False)
    s = get_session()
    try:
        return get_bool_setting(s, "maintenance_mode", False)
    finally:
        s.close()


def get_str_setting(session, key: str, default: str = "") -> str:
    """Read a non-empty string ``Setting`` by key, falling back to ``default``."""
    try:
        row = session.query(Setting).filter_by(key=key).first()
        if row and row.value is not None:
            val = str(row.value).strip()
            if val:
                return val
    except Exception:
        pass
    return default


def get_passenger_tutorial_url(session=None) -> str:
    """URL to the passenger onboarding video tutorial (admin key ``passenger_tutorial_url``)."""
    default = config.PASSENGER_TUTORIAL_VIDEO_URL or f"https://t.me/{config.SUPPORT_TELEGRAM}"
    if session is not None:
        val = get_str_setting(session, "passenger_tutorial_url", default)
        return val if val.startswith("https://") else default
    s = get_session()
    try:
        val = get_str_setting(s, "passenger_tutorial_url", default)
        return val if val.startswith("https://") else default
    finally:
        s.close()


def get_driver_tutorial_url(session=None) -> str:
    """URL to the driver onboarding video tutorial (admin key ``driver_tutorial_url``)."""
    default = config.DRIVER_TUTORIAL_VIDEO_URL or f"https://t.me/{config.SUPPORT_TELEGRAM}"
    if session is not None:
        val = get_str_setting(session, "driver_tutorial_url", default)
        return val if val.startswith("https://") else default
    s = get_session()
    try:
        val = get_str_setting(s, "driver_tutorial_url", default)
        return val if val.startswith("https://") else default
    finally:
        s.close()


def _read_version(key: str, default: str, session=None) -> str:
    """Read a semantic version string (e.g. '1.0.3') from Setting, or return `default`."""
    import re
    own_session = session is None
    if own_session:
        session = get_session()
    try:
        val = get_str_setting(session, key, default).strip().lstrip("vV")
        if re.match(r"^\d+\.\d+\.\d+$", val):
            return val
    except Exception:
        pass
    finally:
        if own_session:
            session.close()
    return default


def get_passenger_min_version(session=None) -> str:
    """Minimum required version for the passenger app (Sarix Go)."""
    default = getattr(config, "_get", lambda k, d: d)("PASSENGER_MIN_VERSION", "1.0.0")
    return _read_version("passenger_min_version", default, session=session)


def get_driver_min_version(session=None) -> str:
    """Minimum required version for the driver app (Sarix Driver)."""
    default = getattr(config, "_get", lambda k, d: d)("DRIVER_MIN_VERSION", "1.0.0")
    return _read_version("driver_min_version", default, session=session)


# ============= Top-up card & AI receipt verification (admin-editable) =============

def _normalize_card_digits(raw: str) -> str:
    return "".join(ch for ch in str(raw or "") if ch.isdigit())


def get_topup_card_number(session=None) -> str:
    """Active 16-digit card number for driver balance top-ups.

    Priority:
      1. Live Admin Panel Setting (`topup_card_number`) if valid 16 digits and not retired.
      2. Env / config default (`config.TOPUP_CARD_NUMBER`).
    """
    retired = getattr(config, "RETIRED_TOPUP_CARD_NUMBERS", frozenset())
    fallback = _normalize_card_digits(getattr(config, "TOPUP_CARD_NUMBER", ""))
    if not fallback or fallback in retired:
        fallback = _normalize_card_digits(getattr(config, "DEFAULT_TOPUP_CARD_NUMBER", ""))
    own_session = session is None
    if own_session:
        session = get_session()
    try:
        raw = get_str_setting(session, "topup_card_number", "")
        digits = _normalize_card_digits(raw)
        if len(digits) == 16 and digits not in retired:
            return digits
    except Exception:
        pass
    finally:
        if own_session:
            session.close()
    return fallback


def get_topup_card_holder(session=None) -> str:
    """Optional card holder display name (admin key `topup_card_holder`)."""
    fallback = str(getattr(config, "TOPUP_CARD_HOLDER", "") or "").strip()
    own_session = session is None
    if own_session:
        session = get_session()
    try:
        row = session.query(Setting).filter_by(key="topup_card_holder").first()
        if row is not None and row.value is not None:
            return str(row.value).strip()
    except Exception:
        pass
    finally:
        if own_session:
            session.close()
    return fallback


def is_ai_topup_auto_approve_enabled(session=None) -> bool:
    """Whether verified receipt screenshots may be auto-credited (fail-safe False)."""
    default = bool(getattr(config, "AI_TOPUP_AUTO_APPROVE", False))
    if session is not None:
        return get_bool_setting(session, "ai_topup_auto_approve", default)
    s = get_session()
    try:
        return get_bool_setting(s, "ai_topup_auto_approve", default)
    finally:
        s.close()


def get_ai_topup_auto_max_amount(session=None) -> int:
    """Upper cap (UZS) for a single AI auto-approved receipt top-up."""
    default = int(getattr(config, "AI_TOPUP_AUTO_MAX_AMOUNT", 200_000))
    if session is not None:
        return get_int_setting(session, "ai_topup_auto_max_amount", default, lo=1000, hi=5_000_000)
    s = get_session()
    try:
        return get_int_setting(s, "ai_topup_auto_max_amount", default, lo=1000, hi=5_000_000)
    finally:
        s.close()



