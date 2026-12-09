"""Run the pinned upstream MCP with only the first-stage music tools enabled."""
import importlib.util
import json
import os
from pathlib import Path

ALLOWED = frozenset({
    "search_song", "play_music", "get_play_history", "get_recent_plays",
    "daily_recommend", "list_my_playlists", "get_playlist_songs",
    "create_playlist", "add_to_playlist", "update_playlist_description",
    "get_song_lyrics", "get_song_details", "get_artist_hot_songs",
    "get_personal_fm", "get_liked_songs", "account_status",
    "get_listening_profile", "get_song_comments", "get_similar_songs",
})


def load_credentials(path):
    p = Path(path)
    if not p.exists():
        return ""
    if p.stat().st_mode & 0o077:
        raise RuntimeError("Music credentials must be private (chmod 600)")
    data = json.loads(p.read_text())
    cookie = data.get("cookie", "")
    if not isinstance(cookie, str) or "\n" in cookie or "\r" in cookie:
        raise RuntimeError("Invalid music credentials")
    return cookie


def configure(upstream):
    upstream.TOOLS[:] = [t for t in upstream.TOOLS if t["name"] in ALLOWED]
    upstream.TOOL_DISPATCH = {k: v for k, v in upstream.TOOL_DISPATCH.items() if k in ALLOWED}
    # A newly created shared playlist is private unless the caller chooses otherwise.
    create = upstream.TOOL_DISPATCH["create_playlist"]
    upstream.TOOL_DISPATCH["create_playlist"] = lambda args: create({"privacy": 10, **args})


def main():
    credentials = os.environ.get("NETEASE_CREDENTIALS_FILE", "/private/account.json")
    os.environ["NETEASE_COOKIE"] = load_credentials(credentials)
    os.environ["NETEASE_TZ_OFFSET"] = "8"
    token = Path(os.environ.get("NETEASE_TOKEN_FILE", "/private/mcp-token")).read_text().strip()
    if len(token) < 32:
        raise RuntimeError("A private MCP access token is required")
    os.environ["MCP_AUTH_TOKEN"] = token
    os.environ["TOGETHER_ENABLED"] = "false"
    os.environ["SKETCH_ENABLED"] = "false"
    spec = importlib.util.spec_from_file_location("music_upstream", "/app/upstream/server/mcp-server/server.py")
    upstream = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(upstream)
    configure(upstream)
    upstream._startup_checks()
    upstream.ThreadedHTTPServer((upstream.HOST, upstream.PORT), upstream.MCPHandler).serve_forever()


if __name__ == "__main__":
    main()
