import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from bind_web import Binder, atomic_private_json, normalize_cookie


class BindingTests(unittest.TestCase):
    def test_encoding_preserves_authentication(self):
        self.assertEqual(normalize_cookie("Cookie: MUSIC_U=abc%2Bdef; __csrf=x; name=安安"),
                         "MUSIC_U=abc%2Bdef; __csrf=x; name=%E5%AE%89%E5%AE%89")
        for bad in ("", "MUSIC_U=中文", "MUSIC_U=", "MUSIC_U=a; MUSIC_U=b", "Cookie: hello"):
            with self.assertRaises(ValueError):
                normalize_cookie(bad)

    def test_one_time_origin_and_expiry_guard(self):
        with tempfile.TemporaryDirectory() as temp:
            p = Path(temp)
            grant = {"digest": hashlib.sha256(b"test-token").hexdigest(), "expires": 100}
            atomic_private_json(p / "binding-grant.json", grant)
            calls = []
            def verify(cookie):
                calls.append(cookie)
                return {"logged_in": True, "nickname": "Test"}
            binder = Binder(p, "https://test.example", verify, now=lambda: 50)
            self.assertEqual(binder.bind("wrong", "MUSIC_U=test", "https://test.example")[0], 403)
            self.assertEqual(binder.bind("test-token", "MUSIC_U=test", "https://other.example")[0], 403)
            self.assertEqual(calls, [])
            self.assertEqual(binder.bind("test-token", "MUSIC_U=test", "https://test.example")[0], 200)
            self.assertEqual(json.loads((p / "account.json").read_text()), {"cookie": "MUSIC_U=test"})
            self.assertEqual((p / "account.json").stat().st_mode & 0o777, 0o600)
            self.assertEqual(binder.bind("test-token", "MUSIC_U=test", "https://test.example")[0], 403)
            self.assertEqual(len(calls), 1)
            grant["expires"] = 40
            atomic_private_json(p / "binding-grant.json", grant)
            self.assertEqual(binder.bind("test-token", "MUSIC_U=test", "https://test.example")[0], 403)

    def test_failures_do_not_save_and_do_not_claim_logged_out(self):
        with tempfile.TemporaryDirectory() as temp:
            p = Path(temp)
            atomic_private_json(p / "binding-grant.json", {"digest": hashlib.sha256(b"token").hexdigest(), "expires": 100})
            binder = Binder(p, "https://test.example", lambda c: {"logged_in": False, "detail": {"code": -1}}, now=lambda: 50)
            for _ in range(4):
                code, result = binder.bind("token", "MUSIC_U=test", "https://test.example")
                self.assertEqual(code, 422)
                self.assertIn("网络或编码", result["message"])
            self.assertEqual(binder.bind("token", "MUSIC_U=test", "https://test.example")[0], 429)
            self.assertFalse((p / "account.json").exists())


if __name__ == "__main__":
    unittest.main()
