# Basic NetEase integration

Upstream: https://github.com/Vael-KY/netease-music-mcp

Pinned source: `e1316618753e00a0d4308683bc2572ca92416eb7` (MIT).

Build with `upstream/` containing that exact checkout and this directory's
`basic.py` and `Dockerfile` in the build context. Run a separate container on
the chat container's internal Docker network, without publishing a host port.
Mount a private directory read-only at `/private`. It contains `mcp-token`
(a long random token) and, after the owner completes binding, `account.json`
with a `cookie` string. Credentials must be mode 600 and never enter Git.

Only 19 music tools are advertised and callable. Private messages, removal,
reordering, liking/unliking, Together and song-sketch extensions are excluded.
New playlists default to private; explicitly requested public visibility is
still supported. Playback results are links; Telegram is not automatically
turned into a synchronized music player.

Before enabling account access, validate `account_status` against the owner's
account. Validate reading without dumping listening history or cookies into
logs. Only add the MCP entry after a valid binding. Preserve the current
session using its existing safe restart mechanism; never create a fresh
session or replace the running chat source from a public checkout.

The cookie remains on the owner's server. It is sent only to the NetEase
endpoints used by the upstream service. Renew it when account validation fails.

Local adapter validation: `python3 -m unittest discover -s deploy/netease -p 'test_*.py'`.
The upstream tests must also pass before deployment.
