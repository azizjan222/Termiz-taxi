"""Single source of truth for live driver online/offline presence statistics.

Shared by the Web Admin Panel (Dashboard, Drivers page, API) and the Telegram Bot
(/online_drivers, /stats, live inline panel) so both always show identical, exact counts.
"""
from __future__ import annotations

from datetime import datetime
from typing import Set

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import Driver
from app.utils.timefmt import iso_utc, local_now


def get_live_ws_driver_telegram_ids() -> Set[int]:
    """Return the set of driver telegram_ids with an open WebSocket right now."""
    try:
        from app.api.websocket import ws_manager

        return ws_manager.get_connected_driver_telegram_ids()
    except Exception:
        return set()


def get_driver_online_snapshot(session: Session) -> dict:
    """Compute exact, mutually exclusive online/offline driver counts.

    Separates:
      - Verified & unblocked drivers (those eligible to receive orders):
          verified_online + verified_offline == verified_active_total
      - All drivers in the database (excluding blocked from online):
          all_online + all_offline == total_drivers
      - Live WebSocket-connected online drivers (app open and actively connected right now)
      - Push-reachable online drivers (have an Expo push token for background alerts)
    """
    now_utc = datetime.utcnow()
    ws_ids = get_live_ws_driver_telegram_ids()

    total_drivers = int(session.query(func.count(Driver.id)).scalar() or 0)
    blocked_drivers = int(
        session.query(func.count(Driver.id))
        .filter(Driver.is_blocked == True)  # noqa: E712
        .scalar()
        or 0
    )

    verified_active_q = session.query(Driver).filter(
        Driver.is_verified == True,  # noqa: E712
        (Driver.is_blocked == False) | (Driver.is_blocked.is_(None)),  # noqa: E712
    )
    verified_active_total = int(verified_active_q.count() or 0)
    verified_online_rows = (
        verified_active_q.filter(Driver.is_online == True).all()  # noqa: E712
    )
    verified_online = len(verified_online_rows)
    verified_offline = max(0, verified_active_total - verified_online)

    live_ws_online = sum(
        1 for d in verified_online_rows if d.telegram_id and d.telegram_id in ws_ids
    )
    online_push_ready = sum(
        1 for d in verified_online_rows if bool((d.push_token or "").strip())
    )

    all_online = int(
        session.query(func.count(Driver.id))
        .filter(
            Driver.is_online == True,  # noqa: E712
            (Driver.is_blocked == False) | (Driver.is_blocked.is_(None)),  # noqa: E712
        )
        .scalar()
        or 0
    )
    all_offline = max(0, total_drivers - all_online)

    unverified_total = max(0, total_drivers - verified_active_total - blocked_drivers)

    return {
        "total_drivers": total_drivers,
        "blocked_drivers": blocked_drivers,
        "unverified_total": unverified_total,
        # Eligible (verified & not blocked) drivers
        "verified_active_total": verified_active_total,
        "verified_online": verified_online,
        "verified_offline": verified_offline,
        # Real-time reachability among verified online drivers
        "live_ws_online": live_ws_online,
        "online_push_ready": online_push_ready,
        # Global counts across all driver rows (exact sum == total_drivers)
        "all_online": all_online,
        "all_offline": all_offline,
        # Timestamps
        "as_of_utc": iso_utc(now_utc),
        "as_of_local": local_now(now_utc).strftime("%d.%m.%Y %H:%M:%S"),
    }
