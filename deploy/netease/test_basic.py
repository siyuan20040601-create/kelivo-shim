import importlib.util
import os
from pathlib import Path
import tempfile
import types
import unittest

from basic import ALLOWED, configure, load_credentials


class BasicMusicTests(unittest.TestCase):
    def test_disallowed_tools_are_not_callable(self):
        calls = []
        names = ["create_playlist", "search_song", "send_private_message", "get_private_messages", "remove_from_playlist", "reorder_playlist_tracks"]
        upstream = types.SimpleNamespace(TOOLS=[{"name": n} for n in names],
            TOOL_DISPATCH={n: (lambda args: calls.append(args)) for n in names})
        configure(upstream)
        self.assertEqual(set(upstream.TOOL_DISPATCH), {"create_playlist", "search_song"})
        self.assertEqual({t["name"] for t in upstream.TOOLS}, set(upstream.TOOL_DISPATCH))
        upstream.TOOL_DISPATCH["create_playlist"]({"name": "shared"})
        self.assertEqual(calls[-1]["privacy"], 10)
        upstream.TOOL_DISPATCH["create_playlist"]({"privacy": 0})
        self.assertEqual(calls[-1]["privacy"], 0)

    def test_credentials_are_private_and_never_in_errors(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "account.json"
            self.assertEqual(load_credentials(p), "")
            p.write_text('{"cookie":"MUSIC_U=secret"}')
            p.chmod(0o644)
            with self.assertRaisesRegex(RuntimeError, "private"):
                load_credentials(p)
            p.chmod(0o600)
            self.assertEqual(load_credentials(p), "MUSIC_U=secret")
            p.write_text('{"cookie":"bad\\nheader"}')
            with self.assertRaisesRegex(RuntimeError, "Invalid music credentials"):
                load_credentials(p)


if __name__ == "__main__":
    unittest.main()
