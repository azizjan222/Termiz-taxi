"""Year-in-review ("Yil yakuni hisobi") analytics endpoints for passengers and drivers.

Every number returned by this module is computed directly from real persisted database
records (orders, notification logs, ratings, routes, addresses, messages, announcements).
Nothing is fabricated or estimated: a brand-new account honestly receives 0 orders and
1 day / 1 usage session.
"""
import json
from collections import Counter
from datetime import datetime, timedelta
from typing import Iterable, Optional

from aiohttp import web
from sqlalchemy import or_

from app.api.driver_stats import commission_paid
from app.api.drivers import _get_driver_from_request
from app.database import get_session
from app.models import (
    AnnouncementRead,
    BonusTransaction,
    NotificationLog,
    Order,
    OrderMessage,
    Rating,
    Route,
    SavedAddress,
)
from app.services.rewards import net_reimbursements_by_order, passenger_payable
from app.utils.auth import get_current_user
from app.utils.timefmt import UZ_TZ_OFFSET, local_day_str, local_now

SESSION_GAP = timedelta(minutes=30)


def _resolve_review_year(request: web.Request, now_utc: datetime) -> int:
    """Resolve the calendar year to summarize (in Uzbekistan local time).

    During the first 20 days of January, defaults to the just-finished year so users
    opening the New Year recap in early January still see their completed-year summary.
    Accepts an optional ``?year=YYYY`` query parameter constrained to [2024, current_year].
    """
    loc = local_now(now_utc)
    current_year = loc.year
    default_year = current_year - 1 if (loc.month == 1 and loc.day <= 20) else current_year

    raw = request.query.get("year")
    if raw is not None:
        try:
            parsed = int(raw)
            if 2024 <= parsed <= current_year:
                return parsed
        except (ValueError, TypeError):
            pass
    return default_year


def _year_bounds_utc(year: int) -> tuple[datetime, datetime]:
    """Naive-UTC [start, end) bounds corresponding to Jan 1..Dec 31 in Uzbekistan time."""
    start_utc = datetime(year, 1, 1, 0, 0, 0) - UZ_TZ_OFFSET
    end_utc = datetime(year + 1, 1, 1, 0, 0, 0) - UZ_TZ_OFFSET
    return start_utc, end_utc


def _days_since_created(created_at: Optional[datetime], now_utc: datetime) -> tuple[int, Optional[str]]:
    """Return (days_with_app >= 1, joined_at 'DD.MM.YYYY' or None) on the local calendar."""
    if not created_at:
        return 1, None
    joined_local = created_at + UZ_TZ_OFFSET
    today_local = local_now(now_utc)
    delta_days = (today_local.date() - joined_local.date()).days
    return max(1, delta_days + 1), joined_local.strftime("%d.%m.%Y")


def _load_route_distances(session) -> dict[tuple[str, str], int]:
    """Map normalized (from_city, to_city) pairs to real configured distance_km."""
    distances: dict[tuple[str, str], int] = {}
    for route in session.query(Route.from_city, Route.to_city, Route.distance_km).all():
        km = int(route.distance_km or 0)
        if km <= 0 or not route.from_city or not route.to_city:
            continue
        k1 = (route.from_city.strip().lower(), route.to_city.strip().lower())
        k2 = (route.to_city.strip().lower(), route.from_city.strip().lower())
        distances[k1] = km
        distances.setdefault(k2, km)
    return distances


def _order_distance_km(order: Order, distances: dict[tuple[str, str], int]) -> int:
    if not order.from_city or not order.to_city:
        return 0
    key = (order.from_city.strip().lower(), order.to_city.strip().lower())
    return distances.get(key, 0)


def _favorite_route(orders: Iterable[Order]) -> Optional[dict]:
    counts: Counter[tuple[str, str]] = Counter()
    display: dict[tuple[str, str], tuple[str, str]] = {}
    for o in orders:
        if not o.from_city or not o.to_city:
            continue
        f_clean = o.from_city.strip()
        t_clean = o.to_city.strip()
        key = (f_clean.lower(), t_clean.lower())
        counts[key] += 1
        display.setdefault(key, (f_clean, t_clean))
    if not counts:
        return None
    top_key, top_count = counts.most_common(1)[0]
    from_city, to_city = display[top_key]
    return {"from_city": from_city, "to_city": to_city, "count": top_count}


def _busiest_month(timestamps: Iterable[Optional[datetime]]) -> Optional[dict]:
    counts: Counter[int] = Counter()
    for ts in timestamps:
        if ts is None:
            continue
        counts[(ts + UZ_TZ_OFFSET).month] += 1
    if not counts:
        return None
    month, count = counts.most_common(1)[0]
    return {"month": month, "count": count}


def _cluster_usage_sessions(timestamps: Iterable[Optional[datetime]]) -> tuple[int, int]:
    """Group real user timestamps into distinct app sessions (>=30 min gap) and active days."""
    valid = sorted(ts for ts in timestamps if ts is not None)
    if not valid:
        return 1, 1

    sessions = 1
    prev = valid[0]
    days = {local_day_str(prev)}
    for ts in valid[1:]:
        days.add(local_day_str(ts))
        if (ts - prev) >= SESSION_GAP:
            sessions += 1
        prev = ts
    days.discard(None)
    return max(1, sessions), max(1, len(days))


def _driver_tier(completed_orders: int) -> str:
    if completed_orders >= 150:
        return "legend"
    if completed_orders >= 60:
        return "master"
    if completed_orders >= 20:
        return "pro"
    if completed_orders >= 5:
        return "active"
    return "starter"


def _passenger_tier(completed_orders: int) -> str:
    if completed_orders >= 30:
        return "vip"
    if completed_orders >= 15:
        return "explorer"
    if completed_orders >= 5:
        return "regular"
    if completed_orders >= 1:
        return "traveler"
    return "newcomer"


async def driver_year_in_review(request: web.Request) -> web.Response:
    """GET /api/driver/year-in-review
    Returns honest, database-backed year-end summary statistics for the signed-in driver.
    """
    driver = _get_driver_from_request(request)
    if not driver:
        return web.json_response({"error": "Avtorizatsiya kerak"}, status=401)
    effective_driver_phone = (driver.contact_phone or driver.phone or "").strip()
    if not effective_driver_phone or effective_driver_phone.startswith("google:"):
        return web.json_response(
            {"error": "Ro'yxatdan o'tish yakunlanmagan", "code": "profile_incomplete"},
            status=401,
        )

    now_utc = datetime.utcnow()
    year = _resolve_review_year(request, now_utc)
    start_utc, end_utc = _year_bounds_utc(year)
    days_with_app, joined_at = _days_since_created(driver.created_at, now_utc)

    session = get_session()
    try:
        # Orders assigned to this driver (match by driver_id or legacy driver_telegram_id)
        driver_filters = [Order.driver_id == driver.id]
        if driver.telegram_id is not None:
            driver_filters.append(Order.driver_telegram_id == driver.telegram_id)

        all_assigned = (
            session.query(Order)
            .filter(or_(*driver_filters))
            .filter(
                or_(
                    Order.accepted_at.between(start_utc, end_utc),
                    Order.completed_at.between(start_utc, end_utc),
                    Order.created_at.between(start_utc, end_utc),
                )
            )
            .all()
        )

        # Keep orders whose primary event timestamp actually falls in [start_utc, end_utc)
        year_orders: list[Order] = []
        seen_ids: set[int] = set()
        for o in all_assigned:
            if o.id in seen_ids:
                continue
            ref_ts = o.accepted_at or o.completed_at or o.created_at
            if ref_ts is None or not (start_utc <= ref_ts < end_utc):
                continue
            seen_ids.add(o.id)
            year_orders.append(o)

        taken_orders = len(year_orders)
        completed = [o for o in year_orders if o.status == "completed"]
        active_orders = [o for o in year_orders if o.status in ("accepted", "in_progress")]
        driver_cancelled = [
            o for o in year_orders if o.status == "cancelled" and o.cancelled_by == "driver"
        ]
        passenger_cancelled = [
            o for o in year_orders if o.status == "cancelled" and o.cancelled_by != "driver"
        ]

        # Honest missed/passed-up orders: distinct new_order offers logged for this driver
        # (via push notifications or direct passenger recommendations) that this driver did not take.
        offered_order_ids: set[int] = set()
        notif_rows = (
            session.query(NotificationLog.data)
            .filter(
                NotificationLog.recipient_type == "driver",
                NotificationLog.recipient_id == driver.id,
                NotificationLog.created_at >= start_utc,
                NotificationLog.created_at < end_utc,
            )
            .all()
        )
        for (raw_data,) in notif_rows:
            if not raw_data:
                continue
            try:
                payload = json.loads(raw_data)
            except (ValueError, TypeError):
                continue
            if isinstance(payload, dict) and payload.get("type") == "new_order":
                oid = payload.get("order_id")
                if isinstance(oid, int):
                    offered_order_ids.add(oid)
                elif isinstance(oid, str) and oid.isdigit():
                    offered_order_ids.add(int(oid))

        direct_rows = (
            session.query(Order.id)
            .filter(
                Order.target_driver_id == driver.id,
                Order.created_at >= start_utc,
                Order.created_at < end_utc,
            )
            .all()
        )
        for (oid,) in direct_rows:
            if oid is not None:
                offered_order_ids.add(int(oid))

        taken_order_ids = {o.id for o in year_orders}
        missed_orders = len(offered_order_ids - taken_order_ids)
        total_offered_orders = len(offered_order_ids | taken_order_ids)
        acceptance_rate = (
            round((taken_orders / total_offered_orders) * 100)
            if total_offered_orders > 0
            else None
        )

        # Earnings (exact same accounting as /api/driver/stats)
        reimbursements = net_reimbursements_by_order(session, [o.id for o in completed])
        total_revenue = sum(
            passenger_payable(o) + reimbursements.get(o.id, 0) for o in completed
        )
        total_commission = sum(commission_paid(o) for o in completed)
        net_earnings = total_revenue - total_commission

        # Passengers carried, parcels delivered, distance traveled
        passengers_carried = sum(
            int(o.person_count or 1) for o in completed if o.service_type != "parcel"
        )
        parcels_delivered = sum(1 for o in completed if o.service_type == "parcel")
        full_car_orders = sum(1 for o in completed if o.service_type == "full_car")

        distances = _load_route_distances(session)
        total_distance_km = sum(_order_distance_km(o, distances) for o in completed)

        active_days_set = {
            local_day_str(o.completed_at or o.accepted_at or o.created_at)
            for o in year_orders
        }
        active_days_set.discard(None)

        fav_route = _favorite_route(completed if completed else year_orders)
        busiest = _busiest_month(
            (o.completed_at or o.accepted_at or o.created_at) for o in completed
        )

        rating_count = int(driver.rating_count or 0)
        rating_val = round(float(driver.rating), 2) if (rating_count > 0 and driver.rating) else None
        driver_name = " ".join(
            p for p in [(driver.first_name or "").strip(), (driver.last_name or "").strip()] if p
        )

        return web.json_response({
            "year": year,
            "driver_name": driver_name,
            "car_model": driver.car_model or "",
            "car_number": driver.car_number or "",
            "days_with_app": days_with_app,
            "joined_at": joined_at,
            "taken_orders": taken_orders,
            "completed_orders": len(completed),
            "active_orders": len(active_orders),
            "missed_orders": missed_orders,
            "driver_cancelled_orders": len(driver_cancelled),
            "passenger_cancelled_orders": len(passenger_cancelled),
            "total_skipped_or_cancelled": missed_orders + len(driver_cancelled),
            "offered_orders": total_offered_orders,
            "acceptance_rate": acceptance_rate,
            "passengers_carried": passengers_carried,
            "parcels_delivered": parcels_delivered,
            "full_car_orders": full_car_orders,
            "total_distance_km": total_distance_km,
            "net_earnings": net_earnings,
            "total_revenue": total_revenue,
            "active_days": len(active_days_set),
            "favorite_route": fav_route,
            "busiest_month": busiest,
            "rating": rating_val,
            "rating_count": rating_count,
            "lifetime_orders": max(int(driver.total_orders or 0), len(completed)),
            "tier": _driver_tier(len(completed)),
        })
    finally:
        session.close()


async def passenger_year_in_review(request: web.Request) -> web.Response:
    """GET /api/user/year-in-review
    Returns honest, database-backed year-end summary statistics for the signed-in passenger.
    """
    user = get_current_user(request)
    if not user:
        return web.json_response({"error": "Avtorizatsiya kerak"}, status=401)
    effective_user_phone = (user.contact_phone or user.phone or "").strip()
    if not effective_user_phone or effective_user_phone.startswith("google:"):
        return web.json_response(
            {"error": "Ro'yxatdan o'tish yakunlanmagan", "code": "profile_incomplete"},
            status=401,
        )

    now_utc = datetime.utcnow()
    year = _resolve_review_year(request, now_utc)
    start_utc, end_utc = _year_bounds_utc(year)
    days_with_app, joined_at = _days_since_created(user.created_at, now_utc)

    session = get_session()
    try:
        user_filters = [Order.passenger_id == user.id]
        if user.telegram_id is not None:
            user_filters.append(Order.passenger_telegram_id == user.telegram_id)

        year_orders = (
            session.query(Order)
            .filter(or_(*user_filters))
            .filter(Order.created_at >= start_utc, Order.created_at < end_utc)
            .all()
        )

        # Deduplicate defensively by Order.id
        unique_orders: list[Order] = []
        seen_ids: set[int] = set()
        for o in year_orders:
            if o.id not in seen_ids:
                seen_ids.add(o.id)
                unique_orders.append(o)

        total_orders = len(unique_orders)
        completed = [o for o in unique_orders if o.status == "completed"]
        cancelled = [o for o in unique_orders if o.status == "cancelled"]
        taxi_orders = sum(1 for o in unique_orders if o.service_type == "taxi")
        full_car_orders = sum(1 for o in unique_orders if o.service_type == "full_car")
        parcel_orders = sum(1 for o in unique_orders if o.service_type == "parcel")

        total_seats_booked = sum(
            int(o.person_count or 1) for o in completed if o.service_type != "parcel"
        )
        total_spent = sum(
            max(0, int(o.price or 0) - int(o.bonus_used or 0) - int(o.promo_discount or 0))
            for o in completed
        )
        total_saved = sum(
            int(o.bonus_used or 0) + int(o.promo_discount or 0) for o in completed
        )

        distances = _load_route_distances(session)
        total_distance_km = sum(_order_distance_km(o, distances) for o in completed)

        # Honest app usage sessions & active days computed strictly from persisted timestamps.
        activity_timestamps: list[Optional[datetime]] = []
        if user.created_at and start_utc <= user.created_at < end_utc:
            activity_timestamps.append(user.created_at)
        if user.last_active and start_utc <= user.last_active < end_utc:
            activity_timestamps.append(user.last_active)
        if start_utc <= now_utc < end_utc:
            activity_timestamps.append(now_utc)

        for o in unique_orders:
            activity_timestamps.append(o.created_at)
            if o.completed_at and start_utc <= o.completed_at < end_utc:
                activity_timestamps.append(o.completed_at)

        for (ts,) in (
            session.query(Rating.created_at)
            .filter(
                Rating.rater_type == "passenger",
                Rating.rater_id == user.id,
                Rating.created_at >= start_utc,
                Rating.created_at < end_utc,
            )
            .all()
        ):
            activity_timestamps.append(ts)

        for (ts,) in (
            session.query(SavedAddress.created_at)
            .filter(
                SavedAddress.user_id == user.id,
                SavedAddress.created_at >= start_utc,
                SavedAddress.created_at < end_utc,
            )
            .all()
        ):
            activity_timestamps.append(ts)

        for (ts,) in (
            session.query(BonusTransaction.created_at)
            .filter(
                BonusTransaction.user_id == user.id,
                BonusTransaction.created_at >= start_utc,
                BonusTransaction.created_at < end_utc,
            )
            .all()
        ):
            activity_timestamps.append(ts)

        for (ts,) in (
            session.query(AnnouncementRead.read_at)
            .filter(
                AnnouncementRead.recipient_type == "user",
                AnnouncementRead.recipient_id == user.id,
                AnnouncementRead.read_at >= start_utc,
                AnnouncementRead.read_at < end_utc,
            )
            .all()
        ):
            activity_timestamps.append(ts)

        for (ts,) in (
            session.query(OrderMessage.created_at)
            .filter(
                OrderMessage.sender_role == "passenger",
                OrderMessage.sender_id == user.id,
                OrderMessage.created_at >= start_utc,
                OrderMessage.created_at < end_utc,
            )
            .all()
        ):
            activity_timestamps.append(ts)

        app_usage_count, active_days = _cluster_usage_sessions(activity_timestamps)

        fav_route = _favorite_route(completed if completed else unique_orders)
        busiest = _busiest_month(o.created_at for o in unique_orders)

        rating_count = int(user.rating_count or 0)
        rating_val = round(float(user.rating), 2) if (rating_count > 0 and user.rating) else None
        user_name = " ".join(
            p for p in [(user.first_name or "").strip(), (user.last_name or "").strip()] if p
        )

        return web.json_response({
            "year": year,
            "user_name": user_name,
            "days_with_app": days_with_app,
            "joined_at": joined_at,
            "total_orders": total_orders,
            "completed_orders": len(completed),
            "cancelled_orders": len(cancelled),
            "taxi_orders": taxi_orders,
            "full_car_orders": full_car_orders,
            "parcel_orders": parcel_orders,
            "app_usage_count": app_usage_count,
            "active_days": active_days,
            "total_seats_booked": total_seats_booked,
            "total_distance_km": total_distance_km,
            "total_spent": total_spent,
            "total_saved": total_saved,
            "bonus_balance": int(user.bonus_balance or 0),
            "referral_count": int(user.referral_count or 0),
            "favorite_route": fav_route,
            "busiest_month": busiest,
            "rating": rating_val,
            "rating_count": rating_count,
            "tier": _passenger_tier(len(completed)),
        })
    finally:
        session.close()
