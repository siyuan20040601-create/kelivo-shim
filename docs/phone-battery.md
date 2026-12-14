# Automatic iPhone battery reports

Battery reports are independent from the two confirmed location cards. Only the
latest battery percentage and server receipt time are stored. Existing cards,
notes, chat history, model/persona and authentication are not rewritten.

Configure a separate random `BATTERY_WRITE_TOKEN` of at least 32 characters (use
32 random bytes as hex), keep `OWNER_TELEGRAM_USER_ID` and `WHERE_APP_URL` set,
and optionally configure `BATTERY_FILE` (default
`/persona/phone-battery/latest.json`). The upload token is write-only. It is not
the shim key, Telegram bot token or MCP read credential. It has no expiry until
rotated. Never put actual credentials or deployment URLs in this repository.

`POST /phone-battery` accepts only JSON `{ "battery_percent": 75 }` with an
`Authorization: Bearer <BATTERY_WRITE_TOKEN>` header. Percentages are numeric,
finite and between 0 and 100; fractional device values are rounded. Only the
latest sample is kept, using server time and an atomic file replacement with
0600 permissions. GET never reads samples, including with the write token.
Uploads are limited to 30 successful writes per minute. They do not submit a
model turn or send a chat message. Logs contain only a success event.

`/battery` in the existing private owner chat shows the latest percentage and
sync time, plus a signed Mini App setup button. `/where` also offers the setup
button. The public setup page contains instructions but no credentials. Its
config API verifies Telegram initData signature, age and owner ID before
returning the upload-only credential to that owner's phone. Credentials use
headers, not URLs, and are never stored in browser storage or returned by MCP.

The owner creates one iPhone Shortcut named “同步电量”: get battery level, then
Get Contents of URL with POST, the private upload URL/header, and a numeric JSON
battery_percent field using the battery variable. Run once and allow its network
access. Create automations to run this Shortcut immediately when Telegram opens,
when a charger connects, and when it disconnects. Configure these automations on
the actual phone; the backend cannot install phone automations itself.

The existing read-only `where_is_anan` tool also returns `phone_battery` with
reported_at, reported_local, age_minutes and is_stale. Its description directs the
model to use this tool for phone battery questions and distinguish sample time
from current time. Samples older than 30 minutes are explicitly stale. This is
event-triggered synchronization, not continuous or on-demand remote polling of
the iPhone. Location-card battery fields remain snapshots entered for that card;
no old card is silently refreshed when a new battery sample arrives.

Validation uses fake data and signed test identities: upload auth and payload
bounds, private setup auth, stale/zero readings, overwrite/retention, rate limits,
no location-card eviction, and the real server's existing resident MCP wiring.
A deployment must preserve the current native checkpoint and all location data.
A physical-phone Shortcut/automation test is the final acceptance step.
