"""AI-assisted payment receipt verification for driver balance top-ups.

Inspects uploaded Uzbekistan P2P transfer screenshots (Click, Payme, Uzum Bank,
Humo, Uzcard, Visa, bank apps) using the configured server-side Vision model.

Security model:
- Never auto-credits when OPENAI_API_KEY is unset or when the vision call fails/times out.
- Auto-approval requires ALL strict invariants simultaneously:
  1. Admin explicitly enabled `ai_topup_auto_approve` (off by default).
  2. Receipt is confirmed genuine and status is successful.
  3. Detected amount equals the driver's requested amount exactly.
  4. Detected recipient card last 4 digits match the active top-up card's last 4 digits.
  5. Model confidence >= 0.92.
  6. Requested amount <= configured max auto-approve cap.
- Even when auto-approval is OFF (default), the structured verdict is attached to the
  admin's Telegram notification so the admin can approve legitimate receipts in 1 second
  and spot mismatched amounts or wrong cards immediately.
"""
from __future__ import annotations

import base64
import html
import json
import logging
import os
import re
from dataclasses import dataclass

import aiohttp

from app import config

logger = logging.getLogger(__name__)

MIN_AUTO_APPROVE_CONFIDENCE = 0.92


@dataclass(frozen=True)
class ReceiptVerification:
    is_receipt: bool
    status_success: bool
    detected_amount: int | None
    card_last4: str | None
    transaction_ref: str | None
    confidence: float
    reason: str


def _mime_from_ext(file_ext: str) -> str:
    ext = (file_ext or "").lower().lstrip(".")
    if ext == "png":
        return "image/png"
    if ext == "webp":
        return "image/webp"
    return "image/jpeg"


def _clean_int_amount(raw) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        val = int(round(raw))
        return val if val > 0 else None
    text = str(raw).strip()
    if not text:
        return None
    # Strip trailing tiyin decimals like "20,000.00 UZS" or "20 000,00" so we
    # never multiply the receipt amount by 100 when removing separators.
    text = re.sub(r"[.,]\d{1,2}(?=\D*$)", "", text)
    digits = re.sub(r"[^\d]", "", text)
    if not digits:
        return None
    try:
        val = int(digits)
        return val if val > 0 else None
    except ValueError:
        return None


def _clean_last4(raw) -> str | None:
    if not raw:
        return None
    digits = re.sub(r"\D", "", str(raw))
    if len(digits) >= 4:
        return digits[-4:]
    return None


def _clean_tx_ref(raw) -> str | None:
    if not raw:
        return None
    cleaned = re.sub(r"[^A-Za-z0-9_\-:.]", "", str(raw).strip())
    if len(cleaned) < 4:
        return None
    return cleaned[:64]


def _extract_json_object(raw: str) -> dict | None:
    text = (raw or "").strip()
    if not text:
        return None
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        match = re.search(r"\{[\s\S]*\}", text)
        if not match:
            return None
        try:
            parsed = json.loads(match.group(0))
            return parsed if isinstance(parsed, dict) else None
        except Exception:
            return None


async def verify_receipt_image(
    file_bytes: bytes,
    file_ext: str,
    expected_amount: int | None = None,
    expected_card_number: str = "",
) -> ReceiptVerification | None:
    """Analyze a payment screenshot with OpenAI-compatible or Gemini Vision API.

    Returns ``None`` when no Vision API key is configured or the remote check fails
    (callers always fall back safely to standard admin review).
    """
    if not file_bytes:
        return None

    openai_key = (config.OPENAI_API_KEY or "").strip()
    gemini_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if not openai_key and not gemini_key:
        logger.info("AI receipt verifier skipped: neither OPENAI_API_KEY nor GEMINI_API_KEY is set")
        return None

    mime = _mime_from_ext(file_ext)
    b64 = base64.b64encode(file_bytes).decode("ascii")
    expected_last4 = _clean_last4(expected_card_number) or ""

    system_prompt = (
        "You verify Uzbekistan bank / P2P money transfer receipts (Click, Payme, "
        "Uzum Bank, Paynet, Humo, Uzcard, Visa, TBC, Kapitalbank, Ipak Yo'li, Agrobank, etc.). "
        "Inspect the image carefully for tampering, cropped/partial screenshots, failed transfers, "
        "or non-receipt photos. Return ONLY a strict JSON object with these exact keys:\n"
        '{"is_receipt": boolean, "status_success": boolean, "amount": integer_or_null, '
        '"recipient_card_last4": string_4_digits_or_null, "transaction_ref": string_or_null, '
        '"confidence": number_0_to_1, "reason": "very short Uzbek summary max 100 chars"}.\n'
        "Rules:\n"
        "- amount must be the exact NET amount received by the recipient in UZS (so'm) as an integer "
        "(prefer 'Qabul qiluvchi oladi' / 'Summa' / 'Сумма перевода' over gross total that includes 'Komissiya' / fee; ignore tiyin decimals like .00).\n"
        "- recipient_card_last4 must be the LAST 4 digits of the RECIPIENT (qabul qiluvchi / куда) card ONLY, never the sender card.\n"
        "- status_success is true ONLY if the receipt explicitly shows a completed/successful transfer.\n"
        "- If anything looks edited, blurry, ambiguous, or missing, lower confidence below 0.70."
    )

    if expected_last4:
        user_prompt = (
            f"Extract the exact transferred amount in UZS (so'm) and the recipient card's last 4 digits "
            f"visible in this receipt screenshot (expected recipient card ends in *{expected_last4}). "
            "Read the exact digits shown on the receipt without guessing."
        )
    else:
        user_prompt = (
            "Extract the exact transferred amount in UZS (so'm) and the recipient card's last 4 digits "
            "visible in this receipt screenshot. Read the exact digits shown on the receipt without guessing."
        )

    parsed: dict | None = None
    if openai_key:
        payload = {
            "model": config.AI_MODEL,
            "temperature": 0,
            "max_tokens": 260,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": system_prompt},
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": user_prompt},
                        {
                            "type": "image_url",
                            "image_url": {
                                "url": f"data:{mime};base64,{b64}",
                                "detail": "high",
                            },
                        },
                    ],
                },
            ],
        }
        url = f"{config.OPENAI_BASE_URL.rstrip('/')}/chat/completions"
        try:
            async with aiohttp.ClientSession() as http:
                async with http.post(
                    url,
                    json=payload,
                    headers={
                        "Authorization": f"Bearer {openai_key}",
                        "Content-Type": "application/json",
                    },
                    timeout=aiohttp.ClientTimeout(total=18),
                ) as resp:
                    if resp.status >= 400:
                        body_preview = (await resp.text())[:200]
                        logger.warning("AI receipt verifier (OpenAI) HTTP %s: %s", resp.status, body_preview)
                    else:
                        data = await resp.json(content_type=None)
                        content = data["choices"][0]["message"]["content"]
                        parsed = _extract_json_object(content)
        except Exception as exc:
            logger.warning("AI receipt verifier (OpenAI) request failed: %s", exc)

    if parsed is None and gemini_key:
        gemini_model = (os.getenv("GEMINI_VISION_MODEL") or "gemini-2.5-flash").strip()
        gemini_url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{gemini_model}:generateContent?key={gemini_key}"
        )
        gemini_payload = {
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"text": user_prompt},
                        {"inlineData": {"mimeType": mime, "data": b64}},
                    ],
                }
            ],
            "generationConfig": {
                "temperature": 0,
                "maxOutputTokens": 300,
                "responseMimeType": "application/json",
            },
        }
        try:
            async with aiohttp.ClientSession() as http:
                async with http.post(
                    gemini_url,
                    json=gemini_payload,
                    headers={"Content-Type": "application/json"},
                    timeout=aiohttp.ClientTimeout(total=18),
                ) as resp:
                    if resp.status >= 400:
                        body_preview = (await resp.text())[:200]
                        logger.warning("AI receipt verifier (Gemini) HTTP %s: %s", resp.status, body_preview)
                    else:
                        data = await resp.json(content_type=None)
                        parts = data["candidates"][0]["content"]["parts"]
                        content = "".join(p.get("text", "") for p in parts if isinstance(p, dict))
                        parsed = _extract_json_object(content)
        except Exception as exc:
            logger.warning("AI receipt verifier (Gemini) request failed: %s", exc)

    if not isinstance(parsed, dict):
        return None

    try:
        confidence = float(parsed.get("confidence", 0.0))
    except (TypeError, ValueError):
        confidence = 0.0
    confidence = max(0.0, min(1.0, confidence))

    reason = str(parsed.get("reason") or "").strip()[:140]

    return ReceiptVerification(
        is_receipt=bool(parsed.get("is_receipt")),
        status_success=bool(parsed.get("status_success")),
        detected_amount=_clean_int_amount(parsed.get("amount")),
        card_last4=_clean_last4(parsed.get("recipient_card_last4")),
        transaction_ref=_clean_tx_ref(parsed.get("transaction_ref")),
        confidence=confidence,
        reason=reason,
    )


def can_auto_approve(
    verification: ReceiptVerification | None,
    expected_amount: int,
    expected_card_number: str,
    max_auto_amount: int,
) -> bool:
    """Return True only when every strict fraud-prevention invariant passes."""
    if verification is None:
        return False
    expected_last4 = _clean_last4(expected_card_number)
    if not expected_last4 or expected_amount <= 0 or expected_amount > max_auto_amount:
        return False
    return (
        verification.is_receipt
        and verification.status_success
        and verification.detected_amount == expected_amount
        and verification.card_last4 == expected_last4
        and verification.confidence >= MIN_AUTO_APPROVE_CONFIDENCE
    )


def format_ai_admin_note(
    verification: ReceiptVerification | None,
    expected_amount: int | None,
    expected_card_number: str,
) -> str:
    """Format an HTML-escaped summary line for the admin Telegram caption."""
    if verification is None:
        return ""
    expected_last4 = _clean_last4(expected_card_number) or ""
    pct = int(round(verification.confidence * 100))

    if not verification.is_receipt:
        return f"\n🤖 AI: ⚠️ <b>Chek emasga o'xshaydi</b> ({pct}%)"

    issues = []
    if not verification.status_success:
        issues.append("holat tasdiqlanmagan")
    if verification.detected_amount is None:
        issues.append("summa o'qilmadi")
    elif expected_amount and expected_amount > 0 and verification.detected_amount != expected_amount:
        det_str = f"{verification.detected_amount:,}".replace(",", " ")
        issues.append(f"chekda {det_str} so'm")
    if expected_last4:
        if not verification.card_last4:
            issues.append("qabul karta ko'rinmadi")
        elif verification.card_last4 != expected_last4:
            issues.append(f"karta *{verification.card_last4} (!= *{expected_last4})")

    if not issues and verification.confidence >= MIN_AUTO_APPROVE_CONFIDENCE:
        card_tag = f"*{expected_last4}, " if expected_last4 else ""
        return f"\n🤖 AI: ✅ <b>Mos keldi</b> ({card_tag}{pct}%)"

    detail = html.escape("; ".join(issues) or verification.reason or "qo'lda tekshiring")
    return f"\n🤖 AI: ⚠️ <b>Tekshiring:</b> {detail} ({pct}%)"
