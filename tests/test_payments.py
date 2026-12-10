"""Security and money-integrity tests for driver balance top-ups."""
import json

import pytest
from sqlalchemy.exc import IntegrityError

from app import config
from app.api.payments import (
    _verify_click_signature,
    create_payme_payment,
    credit_driver_payment,
    payme_webhook,
)
from app.api.server import create_app
from app.models import BalanceTransaction, Driver, Payment


def _driver(db, telegram_id=7001):
    driver = Driver(
        telegram_id=telegram_id,
        phone=f"+99890{telegram_id:07d}"[-13:],
        balance=0,
    )
    db.add(driver)
    db.commit()
    db.refresh(driver)
    return driver


def _payment(db, driver, amount=10_000, provider="manual_app", receipt=None):
    payment = Payment(
        driver_id=driver.id,
        provider=provider,
        amount=amount,
        status="pending",
        receipt_sha256=receipt,
    )
    db.add(payment)
    db.commit()
    db.refresh(payment)
    return payment


def test_manual_payment_credit_is_idempotent_and_audited(db):
    driver = _driver(db)
    payment = _payment(db, driver, amount=10_000)

    amount, bonus, credited_driver = credit_driver_payment(db, payment)
    db.commit()

    assert amount == 10_000
    assert bonus == 0
    assert credited_driver.balance == 10_000
    assert payment.status == "approved"
    ledger = db.query(BalanceTransaction).one()
    assert ledger.amount == 10_000
    assert ledger.balance_after == 10_000
    assert ledger.idempotency_key == f"payment:{payment.id}:approved"

    # Replaying the same callback cannot credit money or create another ledger row.
    assert credit_driver_payment(db, payment) is None
    db.expire_all()
    assert db.query(Driver).filter_by(id=driver.id).one().balance == 10_000
    assert db.query(BalanceTransaction).count() == 1


def test_first_payment_bonus_is_granted_only_once_across_payments(db):
    driver = _driver(db)
    first = _payment(db, driver, amount=10_000, receipt="a" * 64)
    _, first_bonus, _ = credit_driver_payment(db, first)
    db.commit()

    second = _payment(db, driver, amount=20_000, receipt="b" * 64)
    _, second_bonus, _ = credit_driver_payment(db, second)
    db.commit()

    db.expire_all()
    saved = db.query(Driver).filter_by(id=driver.id).one()
    assert first_bonus == 0
    assert second_bonus == 0
    assert saved.first_payment_bonus_granted is True
    assert saved.balance == 30_000
    assert db.query(BalanceTransaction).count() == 2


def test_receipt_hash_cannot_be_reused(db):
    driver = _driver(db)
    _payment(db, driver, receipt="c" * 64)
    db.add(Payment(
        driver_id=driver.id,
        provider="manual_app",
        amount=10_000,
        status="pending",
        receipt_sha256="c" * 64,
    ))

    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()


def test_click_signature_fails_closed_when_provider_disabled(monkeypatch):
    monkeypatch.setattr(config, "CLICK_ENABLED", False)
    monkeypatch.setattr(config, "CLICK_SECRET_KEY", "")
    assert _verify_click_signature({"sign_string": "anything"}, "0") is False


async def test_payme_handlers_fail_closed_even_when_called_directly():
    create_response = await create_payme_payment(object())
    webhook_response = await payme_webhook(object())

    assert create_response.status == 503
    assert webhook_response.status == 503
    assert "disabled" in json.loads(webhook_response.text)["error"]["message"].lower()


def test_automated_payment_routes_are_not_registered():
    app = create_app()
    paths = {resource.canonical for resource in app.router.resources()}

    assert "/api/driver/payments/topup" in paths
    assert "/api/payments/atmos/create" in paths
    assert "/api/payments/atmos/webhook" in paths
    assert "/api/payments/atmos/{id}/verify" in paths
    assert "/api/payments/click/create" not in paths
    assert "/api/payments/click/prepare" not in paths
    assert "/api/payments/click/complete" not in paths
    assert "/api/payments/payme/create" not in paths
    assert "/api/payments/payme/webhook" not in paths


def test_atmos_signature_fails_closed_and_verifies_valid_md5(monkeypatch):
    import hashlib

    from app.api.payments import _verify_atmos_signature

    monkeypatch.setattr(config, "ATMOS_ENABLED", False)
    monkeypatch.setattr(config, "ATMOS_SECRET_KEY", "")
    assert _verify_atmos_signature({"sign": "anything"}) is False

    monkeypatch.setattr(config, "ATMOS_ENABLED", True)
    monkeypatch.setattr(config, "ATMOS_STORE_ID", "1050")
    monkeypatch.setattr(config, "ATMOS_SECRET_KEY", "super-secret-atmos")

    payload = {
        "store_id": "1050",
        "transaction_id": "998877",
        "invoice": "42",
        "amount": "5000000",
    }
    valid_sign = hashlib.md5(b"1050998877425000000super-secret-atmos").hexdigest()
    assert _verify_atmos_signature({**payload, "sign": valid_sign}) is True
    assert _verify_atmos_signature({**payload, "sign": "0" * 32}) is False


def test_request_body_limit_admits_a_full_size_screenshot():
    """aiohttp's 1 MiB default would reject ordinary screenshots before the
    handler's own 5 MB check could answer with a readable JSON error."""
    from app.api.payments import TOPUP_MAX_FILE_SIZE

    app = create_app()

    assert app._client_max_size > TOPUP_MAX_FILE_SIZE


def test_default_topup_card_is_configured():
    assert config.DEFAULT_TOPUP_CARD_NUMBER == "4916990302514895"
    assert len(config.DEFAULT_TOPUP_CARD_NUMBER) == 16
    assert config.DEFAULT_TOPUP_CARD_NUMBER.isdigit()
    assert "9860130147785443" in config.RETIRED_TOPUP_CARD_NUMBERS
    assert config.TOPUP_CARD_NUMBER != "9860130147785443"


def test_receipt_verifier_auto_approve_enforces_strict_guards():
    from app.services.receipt_verifier import (
        ReceiptVerification,
        can_auto_approve,
        format_ai_admin_note,
    )

    valid = ReceiptVerification(
        is_receipt=True,
        status_success=True,
        detected_amount=50_000,
        card_last4="4895",
        transaction_ref="TX123456",
        confidence=0.96,
        reason="ok",
    )
    assert can_auto_approve(valid, 50_000, "4916990302514895", 200_000) is True
    # Amount mismatch must fail closed.
    assert can_auto_approve(valid, 100_000, "4916990302514895", 200_000) is False
    # Different target card last4 must fail closed.
    assert can_auto_approve(valid, 50_000, "8600000000001234", 200_000) is False
    # Over max auto-approve cap must fail closed.
    assert can_auto_approve(valid, 50_000, "4916990302514895", 30_000) is False
    # Low confidence must fail closed.
    low_conf = ReceiptVerification(**{**valid.__dict__, "confidence": 0.85})
    assert can_auto_approve(low_conf, 50_000, "4916990302514895", 200_000) is False
    # Failed transfer status must fail closed.
    failed = ReceiptVerification(**{**valid.__dict__, "status_success": False})
    assert can_auto_approve(failed, 50_000, "4916990302514895", 200_000) is False
    # Admin note must escape HTML tags from untrusted AI output.
    injected = ReceiptVerification(**{**low_conf.__dict__, "reason": "<b>Evil</b>"})
    note = format_ai_admin_note(injected, 50_000, "4916990302514895")
    assert "<b>Evil</b>" not in note
    assert "&lt;b&gt;Evil&lt;/b&gt;" in note


def test_unknown_amount_sentinel_cannot_be_credited_without_override(db):
    from app.api.payments import PENDING_UNKNOWN_AMOUNT

    driver = _driver(db, telegram_id=7011)
    payment = _payment(db, driver, amount=PENDING_UNKNOWN_AMOUNT, receipt="d" * 64)

    # Without an explicit admin override amount, sentinel (1 so'm) must NEVER be credited.
    assert credit_driver_payment(db, payment) is None
    db.expire_all()
    assert db.query(Payment).filter_by(id=payment.id).one().status == "pending"
    assert db.query(Driver).filter_by(id=driver.id).one().balance == 0

    # Once admin supplies the actual amount from the receipt, it credits cleanly.
    credited = credit_driver_payment(db, payment, override_amount=10_000)
    db.commit()
    assert credited is not None
    amount, bonus, credited_driver = credited
    assert amount == 10_000
    assert bonus == 0
    assert credited_driver.balance == 10_000
    assert db.query(Payment).filter_by(id=payment.id).one().amount == 10_000


async def test_screenshot_only_topup_without_ocr_does_not_fail_as_duplicate(db, monkeypatch, tmp_path):
    """Regression test: when a driver uploads a receipt screenshot without typing an amount
    and Vision OCR returns None, the DB CHECK (amount > 0) constraint must NOT trigger an
    IntegrityError misclassified as 409 duplicate_receipt. Also verifies that a rejected
    receipt can be resubmitted cleanly while a live pending receipt still returns 409."""
    from aiohttp import MultipartWriter
    from aiohttp.test_utils import TestClient, TestServer

    from app.api import payments as payments_api
    from app.api.auth import create_token

    driver = _driver(db, telegram_id=7012)
    token = create_token("driver", driver.id)

    monkeypatch.setattr(payments_api, "TOPUP_UPLOAD_DIR", tmp_path)
    monkeypatch.setattr(payments_api, "verify_receipt_image", lambda **kwargs: _async_none())
    monkeypatch.setattr(config, "ADMIN_ID", 999999)

    sent_photos = []

    class FakeBot:
        async def send_photo(self, chat_id, photo, caption="", reply_markup=None, parse_mode=None):
            sent_photos.append({"chat_id": chat_id, "caption": caption})

    app = create_app()
    app["bot"] = FakeBot()

    # Valid minimal 1x1 PNG bytes
    png_bytes = (
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
        b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0"
        b"\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0\x00\x00\x00\x00IEND\xaeB`\x82"
    )

    async def _post_receipt(client, img_bytes):
        with MultipartWriter("form-data") as mp:
            part = mp.append(img_bytes, {"Content-Type": "image/png"})
            part.set_content_disposition("form-data", name="file", filename="receipt.png")
            return await client.post(
                "/api/driver/payments/topup",
                data=mp,
                headers={"Authorization": f"Bearer {token}"},
            )

    async with TestClient(TestServer(app)) as client:
        # 1. Fresh screenshot without amount & without OCR must succeed (200), never 409!
        resp1 = await _post_receipt(client, png_bytes)
        body1 = await resp1.json()
        assert resp1.status == 200, body1
        assert body1["success"] is True
        assert body1["amount"] == 0
        assert body1["status"] == "pending"
        assert len(sent_photos) == 1

        # 2. Same screenshot while still pending MUST return 409 duplicate_receipt.
        resp2 = await _post_receipt(client, png_bytes)
        body2 = await resp2.json()
        assert resp2.status == 409, body2
        assert body2["code"] == "duplicate_receipt"

        # 3. Simulate admin rejecting that payment (even if an older code path left receipt_sha256 set).
        db.query(Payment).filter_by(id=body1["payment_id"]).update({"status": "rejected"})
        db.commit()

        # 4. Resubmitting the rejected receipt MUST now succeed cleanly (200).
        resp3 = await _post_receipt(client, png_bytes)
        body3 = await resp3.json()
        assert resp3.status == 200, body3
        assert body3["success"] is True


async def _async_none():
    return None



