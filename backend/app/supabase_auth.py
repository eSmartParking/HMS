"""Configuration and server-side verification for Supabase staff sessions."""

import base64
import binascii
import json
import os
from datetime import datetime
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import UUID

from fastapi import HTTPException


DEFAULT_SECRET = "development-only-change-this-secret"


def _is_secret_key(key):
    if key.startswith("sb_secret_"):
        return True
    try:
        parts = key.split(".")
        if len(parts) != 3:
            return False
        payload = base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4))
        return json.loads(payload).get("role") == "service_role"
    except (ValueError, TypeError, UnicodeError, binascii.Error, AttributeError):
        return False


def load_config():
    mode = os.getenv("HMS_AUTH_MODE", "password")
    if mode not in ("password", "supabase"):
        raise RuntimeError("Invalid HMS_AUTH_MODE: expected password or supabase")
    secret = os.getenv("HMS_SECRET", DEFAULT_SECRET)
    url = os.getenv("SUPABASE_URL", "")
    key = os.getenv("SUPABASE_ANON_KEY", "")
    if mode == "supabase":
        if (len(secret) < 32 or len(set(secret)) < 16 or secret == DEFAULT_SECRET
                or not secret.isascii() or any(c.isspace() or ord(c) < 33 or ord(c) == 127 for c in secret)):
            raise RuntimeError("Invalid HMS_SECRET: use a strong, nondefault secret of at least 32 characters")
    if mode == "supabase" or url or key:
        try:
            parts = urlsplit(url)
            valid_url = (parts.scheme == "https" and bool(parts.hostname) and parts.username is None
                         and parts.password is None and parts.path in ("", "/")
                         and not parts.query and not parts.fragment and parts.port in (None, 443)
                         and url.isascii() and "\\" not in url
                         and all(33 <= ord(c) < 127 for c in url))
        except ValueError:
            valid_url = False
        if not valid_url:
            raise RuntimeError("Invalid SUPABASE_URL: expected an HTTPS project origin")
        if not key or _is_secret_key(key) or not key.isascii() or any(ord(c) < 33 or ord(c) >= 127 for c in key):
            raise RuntimeError("Invalid SUPABASE_ANON_KEY: expected a publishable or anon key")
    return mode, secret, url.rstrip("/"), key


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def verified_subject(access_token: str, url: str, key: str) -> str:
    """Return the confirmed Supabase UUID; never expose tokens or upstream bodies."""
    return verified_identity(access_token, url, key)[0]


def verified_identity(access_token: str, url: str, key: str) -> tuple:
    """Return (Supabase UUID, confirmed lowercase email) for an OTP-authenticated session."""
    if (not access_token or len(access_token) > 16384 or not access_token.isascii()
            or any(ord(c) < 33 or ord(c) >= 127 for c in access_token)):
        raise HTTPException(401, "Invalid Supabase session")
    request = Request(url + "/auth/v1/user", headers={
        "apikey": key, "Authorization": "Bearer " + access_token,
        "Accept": "application/json",
    }, method="GET")
    try:
        with build_opener(_NoRedirect()).open(request, timeout=5) as response:
            body = response.read(65537)
    except HTTPError as exc:
        if exc.code in (401, 403):
            raise HTTPException(401, "Invalid Supabase session") from None
        raise HTTPException(502, "Supabase authentication service failed") from None
    except (URLError, TimeoutError, OSError):
        raise HTTPException(503, "Supabase authentication service unavailable") from None

    try:
        if len(body) > 65536:
            raise ValueError("Response too large")
        data = json.loads(body)
        if not isinstance(data, dict):
            raise ValueError("Invalid response")
        subject = str(UUID(data["id"]))
    except (ValueError, KeyError, TypeError, UnicodeError, OverflowError):
        raise HTTPException(502, "Invalid Supabase authentication response") from None

    try:
        email = data.get("email")
        confirmed = data.get("email_confirmed_at")
        if not isinstance(email, str) or not email.strip() or not isinstance(confirmed, str):
            raise ValueError("Unconfirmed email")
        timestamp = datetime.fromisoformat(confirmed.replace("Z", "+00:00"))
        if timestamp.tzinfo is None:
            raise ValueError("Invalid confirmation timestamp")
        # /user has authenticated this exact token. Inspect its claims only after
        # that check, and bind the claims to the UUID returned by /user.
        parts = access_token.split(".")
        if len(parts) != 3:
            raise ValueError("Invalid token format")
        payload = base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4))
        claims = json.loads(payload)
        methods = claims["amr"]
        if (str(UUID(claims["sub"])) != subject or not isinstance(methods, list)
                or not methods or not all(isinstance(item, dict) for item in methods)
            or not any(item.get("method") == "otp" for item in methods)
                or any(item.get("method") not in ("otp", "totp") for item in methods)):
            raise ValueError("OTP authentication required")
        return subject, email.strip().lower()
    except (ValueError, KeyError, TypeError, UnicodeError, OverflowError, binascii.Error, AttributeError):
        raise HTTPException(401, "Invalid or unconfirmed Supabase identity") from None
