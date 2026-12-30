import base64
import json
import unittest
from unittest.mock import MagicMock, Mock, patch
from urllib.error import HTTPError, URLError
from uuid import uuid4

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

# Importing the application creates tables, so force a disposable database.
ENV = {
    "DATABASE_URL": "sqlite:///:memory:",
    "HMS_AUTH_MODE": "supabase",
    "HMS_SECRET": "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
    "SUPABASE_URL": "https://example.supabase.co",
    "SUPABASE_ANON_KEY": "sb_publishable_test_key",
}
with patch.dict("os.environ", ENV):
    from app import main, supabase_auth
    from app.database import Base
    from app.models import Clinic, StaffIdentity, User


def jwt(subject, methods=None):
    claims = {"sub": subject, "amr": [{"method": method} for method in (methods or ["otp"])]}
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return "header." + payload + ".signature"


def response(data):
    result = MagicMock()
    result.__enter__ = Mock(return_value=result)
    result.__exit__ = Mock(return_value=False)
    result.read.return_value = json.dumps(data).encode()
    return result


class ConfigTests(unittest.TestCase):
    def test_password_defaults_and_bad_mode(self):
        with patch.dict("os.environ", {}, clear=True):
            self.assertEqual(supabase_auth.load_config()[0], "password")
        with patch.dict("os.environ", {"HMS_AUTH_MODE": "typo"}, clear=True):
            with self.assertRaises(RuntimeError):
                supabase_auth.load_config()

    def test_supabase_rejects_bad_config(self):
        legacy_payload = base64.urlsafe_b64encode(b'{"role":"service_role"}').decode().rstrip("=")
        bad_settings = [
            {"HMS_SECRET": "development-only-change-this-secret"},
            {"HMS_SECRET": "a" * 64},
            {"SUPABASE_URL": "http://example.supabase.co"},
            {"SUPABASE_URL": "https://example.supabase.co/other"},
            {"SUPABASE_URL": "https://user@example.supabase.co"},
            {"SUPABASE_URL": "https://example.supabase.co?x=y"},
            {"SUPABASE_ANON_KEY": ""},
            {"SUPABASE_ANON_KEY": "sb_secret_test"},
            {"SUPABASE_ANON_KEY": "header." + legacy_payload + ".signature"},
            {"SUPABASE_ANON_KEY": "bad\nheader"},
        ]
        for setting in bad_settings:
            with self.subTest(setting=setting), patch.dict("os.environ", {**ENV, **setting}, clear=True):
                with self.assertRaises(RuntimeError):
                    supabase_auth.load_config()

    def test_supabase_valid_config(self):
        with patch.dict("os.environ", ENV, clear=True):
            self.assertEqual(supabase_auth.load_config()[2:], (ENV["SUPABASE_URL"], ENV["SUPABASE_ANON_KEY"]))


class VerificationTests(unittest.TestCase):
    def setUp(self):
        self.subject = str(uuid4())
        self.data = {"id": self.subject, "email": "staff@example.org", "email_confirmed_at": "2026-01-01T00:00:00Z"}

    def verify(self, token=None, result=None, error=None):
        opener = Mock()
        if error:
            opener.open.side_effect = error
        else:
            opener.open.return_value = result or response(self.data)
        with patch.object(supabase_auth, "build_opener", return_value=opener):
            value = supabase_auth.verified_subject(token or jwt(self.subject), ENV["SUPABASE_URL"], ENV["SUPABASE_ANON_KEY"])
        return value, opener

    def test_verified_request_and_subject(self):
        token = jwt(self.subject)
        value, opener = self.verify(token)
        self.assertEqual(value, self.subject)
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, ENV["SUPABASE_URL"] + "/auth/v1/user")
        self.assertEqual(request.method, "GET")
        self.assertEqual(request.get_header("Apikey"), ENV["SUPABASE_ANON_KEY"])
        self.assertEqual(request.get_header("Authorization"), "Bearer " + token)
        self.assertEqual(opener.open.call_args.kwargs["timeout"], 5)
        self.assertEqual(self.verify(jwt(self.subject, ["totp", "otp"]))[0], self.subject)

    def test_rejects_unconfirmed_mismatched_and_password_sessions(self):
        cases = [
            (jwt(self.subject), {**self.data, "email_confirmed_at": None}),
            (jwt(self.subject), {**self.data, "email": ""}),
            (jwt(str(uuid4())), self.data),
            (jwt(self.subject, ["password"]), self.data),
            (jwt(self.subject, ["oauth"]), self.data),
        ]
        for token, data in cases:
            with self.subTest(data=data), self.assertRaises(HTTPException) as caught:
                self.verify(token, response(data))
            self.assertEqual(caught.exception.status_code, 401)

    def test_remote_errors_are_sanitized(self):
        for error, status in [
            (HTTPError("https://example/secret", 401, "secret", {}, None), 401),
            (HTTPError("https://example/secret", 302, "secret", {}, None), 502),
            (HTTPError("https://example/secret", 500, "secret", {}, None), 502),
            (URLError("secret"), 503),
            (TimeoutError("secret"), 503),
        ]:
            with self.subTest(status=status), self.assertRaises(HTTPException) as caught:
                self.verify(error=error)
            self.assertEqual(caught.exception.status_code, status)
            self.assertNotIn("secret", caught.exception.detail)

    def test_bad_upstream_response_is_502(self):
        with self.assertRaises(HTTPException) as caught:
            self.verify(result=response({"id": "invalid"}))
        self.assertEqual(caught.exception.status_code, 502)

    def test_rejects_header_injection_before_network(self):
        with patch.object(supabase_auth, "build_opener") as opener:
            with self.assertRaises(HTTPException) as caught:
                supabase_auth.verified_subject("token\r\nAuthorization: x", ENV["SUPABASE_URL"], ENV["SUPABASE_ANON_KEY"])
            self.assertEqual(caught.exception.status_code, 401)
            opener.assert_not_called()


class ExchangeTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()
        self.clinic = Clinic(code="test", name="Test", subdomain="test", is_active=True)
        self.db.add(self.clinic)
        self.db.flush()
        self.user = User(clinic_id=self.clinic.id, username="staff", password_hash="unused", display_name="Staff", role="doctor", is_active=True)
        self.db.add(self.user)
        self.db.flush()
        self.subject = str(uuid4())
        self.identity = StaffIdentity(supabase_user_id=self.subject, user_id=self.user.id)
        self.db.add(self.identity)
        self.db.commit()
        self.mode = patch.object(main, "AUTH_MODE", "supabase")
        self.mode.start()
        self.verify = patch.object(main, "verified_subject", return_value=self.subject)
        self.verify.start()

    def tearDown(self):
        self.verify.stop()
        self.mode.stop()
        self.db.close()
        self.engine.dispose()

    def exchange(self):
        return main.supabase_login(main.SupabaseLogin(access_token="opaque-input"), self.db)

    def test_exchange_uses_mapping_and_local_clinic(self):
        result = self.exchange()
        self.assertEqual(result["user"]["id"], self.user.id)
        self.assertNotIn("password_hash", result["user"])
        self.assertEqual(result["clinic"]["id"], self.clinic.id)
        self.assertEqual(result["token_type"], "bearer")
        self.assertEqual(main.current_user("Bearer " + result["access_token"], self.db).id, self.user.id)

    def test_end_to_end_exchange_with_mocked_upstream(self):
        data = {"id": self.subject, "email": "staff@example.org", "email_confirmed_at": "2026-01-01T00:00:00Z"}
        opener = Mock()
        opener.open.return_value = response(data)
        with patch.object(main, "verified_subject", supabase_auth.verified_subject), patch.object(supabase_auth, "build_opener", return_value=opener):
            result = main.supabase_login(main.SupabaseLogin(access_token=jwt(self.subject)), self.db)
        self.assertEqual(result["user"]["id"], self.user.id)

    def test_client_identity_fields_are_rejected(self):
        with self.assertRaises(ValidationError):
            main.SupabaseLogin(access_token="x", email="staff@example.org", clinic_id=self.clinic.id)

    def test_unknown_inactive_user_or_clinic_are_rejected(self):
        for field in ("unknown", "user", "clinic", "missing_clinic"):
            with self.subTest(field=field):
                if field == "unknown":
                    with patch.object(main, "verified_subject", return_value=str(uuid4())):
                        with self.assertRaises(HTTPException) as caught:
                            self.exchange()
                else:
                    if field == "user": self.user.is_active = False
                    if field == "clinic": self.clinic.is_active = False
                    if field == "missing_clinic": self.user.clinic_id = None
                    self.db.flush()
                    with self.assertRaises(HTTPException) as caught:
                        self.exchange()
                    self.user.is_active = True
                    self.clinic.is_active = True
                    self.user.clinic_id = self.clinic.id
                    self.db.flush()
                self.assertEqual(caught.exception.status_code, 403)

    def test_password_sessions_and_disabled_paths(self):
        with patch.object(main, "AUTH_MODE", "password"):
            old_token = main.make_token(self.user.id)
            with self.assertRaises(HTTPException):
                self.exchange()
        with self.assertRaises(HTTPException):
            main.current_user("Bearer " + old_token, self.db)
        with self.assertRaises(HTTPException) as caught:
            main.login(main.Login(username="staff", password="anything"), self.db)
        self.assertEqual(caught.exception.status_code, 403)
        with self.assertRaises(HTTPException):
            main.seed_demo(self.db, self.user)
        with patch("app.database.SessionLocal", side_effect=AssertionError("database accessed")):
            main.startup_seed()

    def test_active_clinic_and_identity_checked_for_existing_session(self):
        token = self.exchange()["access_token"]
        self.clinic.is_active = False
        self.db.flush()
        with self.assertRaises(HTTPException):
            main.current_user("Bearer " + token, self.db)
        self.clinic.is_active = True
        self.db.delete(self.identity)
        self.db.flush()
        with self.assertRaises(HTTPException):
            main.current_user("Bearer " + token, self.db)
        self.db.add(StaffIdentity(supabase_user_id=str(uuid4()), user_id=self.user.id))
        self.db.flush()
        with self.assertRaises(HTTPException):
            main.current_user("Bearer " + token, self.db)


if __name__ == "__main__":
    unittest.main()
