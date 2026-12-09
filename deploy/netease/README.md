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

`bind_web.py` offers a separate HTTPS binding page at `/music-bind`. Run it
in its own container using the pinned source image and a writable private
directory, with `BIND_ORIGIN` set to the exact frontend origin. Route only
`/music-bind*` through the existing TLS proxy. It must not expose the MCP API.
The owner gets a short-lived random binding token through their existing
private channel. Store only its SHA-256 digest, expiry and consumed flag in
`binding-grant.json`; put the actual token in the link fragment, not a query.
The page removes the fragment immediately and never returns account cookies.
Binding checks the exact Origin, allows at most four upstream attempts per
grant, and consumes the grant after a successful account check. Existing saved
accounts cannot be overwritten. This page does not grant the model any tools
or restart the chat; those steps follow successful owner binding separately.

Local adapter validation: `python3 -m unittest discover -s deploy/netease -p 'test_*.py'`.
The upstream tests must also pass before deployment.
