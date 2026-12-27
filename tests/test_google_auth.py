"""Tests for Google Sign-In endpoints (driver and passenger apps)."""
from aiohttp.test_utils import TestClient, TestServer

from app.api.server import create_app
from app.models import Driver, User
from app.services import google_auth as gauth
from app.services import telegram_auth as tg


async def _client():
    client = TestClient(TestServer(create_app()))
    await client.start_server()
    return client


def test_google_sub_mapping_is_deterministic_and_negative():
    tg_id_1 = gauth.google_sub_to_telegram_id("google-sub-12345")
    tg_id_2 = gauth.google_sub_to_telegram_id("google-sub-12345")
    tg_id_other = gauth.google_sub_to_telegram_id("google-sub-99999")
    assert tg_id_1 == tg_id_2
    assert tg_id_1 < 0
    assert tg_id_1 != tg_id_other

    phone = gauth.google_sub_to_phone("google-sub-12345")
    assert phone.startswith("google:")
    assert phone == f"google:{abs(tg_id_1)}"


async def test_driver_google_start_and_verify_code_creates_driver_account(db):
    client = await _client()
    try:
        start_res = await client.post("/api/driver/google/start", json={})
        assert start_res.status == 200
        start_body = await start_res.json()
        token = start_body["token"]
        assert token
        assert "/api/driver/google/authorize?token=" in start_body["auth_url"]

        # Simulate the Google OAuth callback marking the session verified
        sub = "google-driver-sub-001"
        tg_id = gauth.google_sub_to_telegram_id(sub)
        synthetic_phone = gauth.google_sub_to_phone(sub)
        sess = tg.mark_verified(
            db,
            token=token,
            telegram_id=tg_id,
            phone=synthetic_phone,
            first_name="Sardor",
            last_name="Karimov",
        )
        assert sess is not None and sess.login_code and len(sess.login_code) == 6

        verify_res = await client.post(
            "/api/driver/google/verify-code",
            json={"token": token, "code": sess.login_code},
        )
        assert verify_res.status == 200
        verify_body = await verify_res.json()
        assert verify_body["status"] == "documents_required"
        assert verify_body["token"]
        assert verify_body["driver"]["first_name"] == "Sardor"
        assert verify_body["driver"]["phone"] == synthetic_phone

        # Updating contact_phone on a Google driver promotes the primary phone too
        jwt_token = verify_body["token"]
        patch_res = await client.patch(
            "/api/driver/me",
            json={"contact_phone": "+998901234567", "first_name": "Sardor"},
            headers={"Authorization": f"Bearer {jwt_token}"},
        )
        assert patch_res.status == 200
        patch_body = await patch_res.json()
        assert patch_body["driver"]["contact_phone"] == "+998901234567"
        assert patch_body["driver"]["phone"] == "+998901234567"
    finally:
        await client.close()

    driver_row = db.query(Driver).filter_by(telegram_id=tg_id).first()
    assert driver_row is not None
    assert driver_row.phone == "+998901234567"


async def test_driver_direct_google_token_login(db, monkeypatch):
    async def fake_verify_google_token(*, id_token="", access_token=""):
        if id_token == "valid-google-id-token":
            return {
                "sub": "google-driver-direct-777",
                "email": "driver777@example.com",
                "first_name": "Jasur",
                "last_name": "Tursunov",
                "picture": "https://example.com/avatar.jpg",
            }
        return None

    monkeypatch.setattr(gauth, "verify_google_token", fake_verify_google_token)

    client = await _client()
    try:
        res = await client.post(
            "/api/driver/google",
            json={"id_token": "valid-google-id-token"},
        )
        assert res.status == 200
        body = await res.json()
        assert body["status"] == "documents_required"
        assert body["token"]
        assert body["driver"]["first_name"] == "Jasur"
        assert body["driver"]["profile_photo_url"] == "https://example.com/avatar.jpg"
    finally:
        await client.close()


async def test_passenger_google_start_and_verify_code(db):
    client = await _client()
    try:
        start_res = await client.post("/api/auth/google/start", json={})
        assert start_res.status == 200
        start_body = await start_res.json()
        token = start_body["token"]
        assert token

        sub = "google-passenger-sub-002"
        tg_id = gauth.google_sub_to_telegram_id(sub)
        synthetic_phone = gauth.google_sub_to_phone(sub)
        sess = tg.mark_verified(
            db,
            token=token,
            telegram_id=tg_id,
            phone=synthetic_phone,
            first_name="Malika",
            last_name="Aliyeva",
        )
        assert sess is not None and sess.login_code and len(sess.login_code) == 6

        verify_res = await client.post(
            "/api/auth/google/verify-code",
            json={"token": token, "code": sess.login_code},
        )
        assert verify_res.status == 200
        verify_body = await verify_res.json()
        assert verify_body["status"] == "verified"
        assert verify_body["token"]
        assert verify_body["user"]["first_name"] == "Malika"

        # Incomplete Google account must NOT restore a session via GET /api/auth/me
        jwt_token = verify_body["token"]
        me_before = await client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {jwt_token}"},
        )
        assert me_before.status == 401

        # Updating contact_phone on a Google passenger promotes the primary phone too
        patch_res = await client.patch(
            "/api/auth/me",
            json={"contact_phone": "+998912345678", "first_name": "Malika"},
            headers={"Authorization": f"Bearer {jwt_token}"},
        )
        assert patch_res.status == 200
        patch_body = await patch_res.json()
        assert patch_body["user"]["contact_phone"] == "+998912345678"
        assert patch_body["user"]["phone"] == "+998912345678"

        me_after = await client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {jwt_token}"},
        )
        assert me_after.status == 200
    finally:
        await client.close()

    user_row = db.query(User).filter_by(telegram_id=tg_id).first()
    assert user_row is not None
    assert user_row.phone == "+998912345678"


async def test_passenger_google_links_existing_telegram_account_preserving_data(db, monkeypatch):
    from app import config
    from app.models import OtpCode

    monkeypatch.setattr(config, "OTP_PROVIDER", "mock")
    monkeypatch.setattr(config, "OTP_RESEND_COOLDOWN_SECONDS", 0)

    # 1. Existing Telegram passenger with bonus balance and real positive telegram_id
    existing = User(
        phone="+998901112233",
        telegram_id=555111222,
        first_name="Aziz",
        bonus_balance=15000,
    )
    db.add(existing)
    db.commit()
    db.refresh(existing)
    existing_id = existing.id

    # 2. Same user signs in via Google
    async def fake_verify(*, id_token="", access_token=""):
        return {
            "sub": "google-link-passenger-999",
            "email": "aziz@example.com",
            "first_name": "Aziz",
            "last_name": "",
            "picture": "https://example.com/p.jpg",
        }

    monkeypatch.setattr(gauth, "verify_google_token", fake_verify)
    client = await _client()
    try:
        login_res = await client.post("/api/auth/google", json={"id_token": "tok"})
        assert login_res.status == 200
        login_body = await login_res.json()
        shell_token = login_body["token"]
        shell_id = login_body["user"]["id"]
        assert shell_id != existing_id

        # 3. User enters their old phone number on profile/name screen -> triggers OTP link
        patch_res = await client.patch(
            "/api/auth/me",
            json={"first_name": "Aziz", "contact_phone": "+998901112233"},
            headers={"Authorization": f"Bearer {shell_token}"},
        )
        assert patch_res.status == 200
        patch_body = await patch_res.json()
        assert patch_body["link_verification_required"] is True
        assert patch_body["phone"] == "+998901112233"

        otp_row = (
            db.query(OtpCode)
            .filter_by(phone="+998901112233", purpose="passenger", is_used=False)
            .first()
        )
        assert otp_row is not None

        # 4. Confirm link with OTP -> switches to OLD account & preserves bonus_balance
        confirm_res = await client.post(
            "/api/auth/google/confirm-link",
            json={"phone": "+998901112233", "code": otp_row.code},
            headers={"Authorization": f"Bearer {shell_token}"},
        )
        assert confirm_res.status == 200
        confirm_body = await confirm_res.json()
        assert confirm_body["linked"] is True
        assert confirm_body["token"]
        assert confirm_body["user"]["id"] == existing_id
        assert confirm_body["user"]["bonus_balance"] == 15000

        # 5. Future Google logins go directly into the OLD account
        again_res = await client.post("/api/auth/google", json={"id_token": "tok"})
        assert again_res.status == 200
        again_body = await again_res.json()
        assert again_body["user"]["id"] == existing_id
        assert again_body["user"]["bonus_balance"] == 15000
    finally:
        await client.close()

    # Empty temporary Google shell row was cleaned up
    assert db.query(User).filter_by(id=shell_id).first() is None
    db.expire_all()
    refreshed = db.query(User).filter_by(id=existing_id).first()
    assert refreshed is not None
    assert refreshed.telegram_id == 555111222
    assert refreshed.google_id == gauth.google_sub_to_telegram_id("google-link-passenger-999")


async def test_driver_google_links_existing_telegram_driver_preserving_balance(db, monkeypatch):
    from app import config
    from app.models import OtpCode

    monkeypatch.setattr(config, "OTP_PROVIDER", "mock")
    monkeypatch.setattr(config, "OTP_RESEND_COOLDOWN_SECONDS", 0)

    # 1. Existing verified Telegram driver with balance & car info
    existing = Driver(
        phone="+998909998877",
        telegram_id=777888999,
        first_name="Bobur",
        car_model="Cobalt",
        car_number="75A123BC",
        balance=85000,
        documents_submitted=True,
        is_verified=True,
    )
    db.add(existing)
    db.commit()
    db.refresh(existing)
    existing_id = existing.id

    async def fake_verify(*, id_token="", access_token=""):
        return {
            "sub": "google-link-driver-888",
            "email": "bobur@example.com",
            "first_name": "Bobur",
            "last_name": "",
            "picture": "",
        }

    monkeypatch.setattr(gauth, "verify_google_token", fake_verify)
    client = await _client()
    try:
        login_res = await client.post("/api/driver/google", json={"id_token": "dtok"})
        assert login_res.status == 200
        login_body = await login_res.json()
        shell_token = login_body["token"]
        shell_id = login_body["driver"]["id"]
        assert shell_id != existing_id

        req_res = await client.post(
            "/api/driver/google/request-link",
            json={"phone": "+998909998877"},
            headers={"Authorization": f"Bearer {shell_token}"},
        )
        assert req_res.status == 200
        req_body = await req_res.json()
        assert req_body["link_verification_required"] is True

        otp_row = (
            db.query(OtpCode)
            .filter_by(phone="+998909998877", purpose="driver", is_used=False)
            .first()
        )
        assert otp_row is not None

        confirm_res = await client.post(
            "/api/driver/google/confirm-link",
            json={"phone": "+998909998877", "code": otp_row.code},
            headers={"Authorization": f"Bearer {shell_token}"},
        )
        assert confirm_res.status == 200
        confirm_body = await confirm_res.json()
        assert confirm_body["linked"] is True
        assert confirm_body["status"] == "verified"
        assert confirm_body["driver"]["id"] == existing_id
        assert confirm_body["driver"]["balance"] == 85000
        assert confirm_body["driver"]["car_model"] == "Cobalt"

        # Future Google logins go directly into verified OLD driver account
        again_res = await client.post("/api/driver/google", json={"id_token": "dtok"})
        assert again_res.status == 200
        again_body = await again_res.json()
        assert again_body["status"] == "verified"
        assert again_body["driver"]["id"] == existing_id
    finally:
        await client.close()

    assert db.query(Driver).filter_by(id=shell_id).first() is None


def test_render_google_code_page_preserves_ampersand_in_script_and_blocks_unsafe_schemes():
    import pytest

    deep_link = "sarixgo://telegram-login?google_token=tok_abc&code=123456"
    html_body = gauth.render_google_code_page(
        deep_link=deep_link,
        email="user@example.com",
        app_title="Sarix Go",
    )
    assert 'window.location.replace("sarixgo://telegram-login?google_token=tok_abc&code=123456");' in html_body
    assert 'href="sarixgo://telegram-login?google_token=tok_abc&amp;code=123456"' in html_body
    assert "window.location.replace(\"sarixgo://telegram-login?google_token=tok_abc&amp;code=123456\")" not in html_body

    with pytest.raises(ValueError):
        gauth.render_google_code_page(
            deep_link="javascript:alert(1)",
            email="user@example.com",
            app_title="Sarix Go",
        )


async def test_second_gmail_entering_phone_owned_by_another_google_returns_409(db, monkeypatch):
    # Legacy Google account: only negative telegram_id stored (google_id is NULL)
    existing = User(
        phone="+998905554433",
        telegram_id=-471131956248,
        google_id=None,
        first_name="FirstGmail",
    )
    db.add(existing)
    db.commit()

    async def fake_verify(*, id_token="", access_token=""):
        return {
            "sub": "second-gmail-sub-222",
            "email": "second@gmail.com",
            "first_name": "Second",
            "last_name": "Gmail",
            "picture": "",
        }

    monkeypatch.setattr(gauth, "verify_google_token", fake_verify)
    client = await _client()
    try:
        login_res = await client.post("/api/auth/google", json={"id_token": "tok2"})
        assert login_res.status == 200
        shell_token = (await login_res.json())["token"]

        patch_res = await client.patch(
            "/api/auth/me",
            json={"first_name": "Azizoff", "last_name": "29", "contact_phone": "+998905554433"},
            headers={"Authorization": f"Bearer {shell_token}"},
        )
        assert patch_res.status == 409
        body = await patch_res.json()
        assert "boshqa Google akkauntga ulangan" in body.get("error", "")
    finally:
        await client.close()



