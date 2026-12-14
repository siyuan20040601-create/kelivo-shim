# Where is AnAn

Private, manually confirmed location cards in the existing Telegram bot. Ordinary
chat, the resident Claude login/persona, native session selection and existing
sticker/note features use their current paths. No model turn is submitted by
opening, editing, locating, previewing or saving a card.

## Configuration

Set `OWNER_TELEGRAM_USER_ID` to the verified owner's positive **numeric from.id**.
The feature stays disabled unless the owner ID, existing `TG_BOT_TOKEN` and
`SHIM_KEY` are all configured. It never claims ownership from the first visitor.
Set `WHERE_ENABLED=0` to disable. Keep the existing Telegram poller; do not run
another bot process or switch to webhook for this feature.

Optional settings:

| Variable | Meaning |
| --- | --- |
| `WHERE_FILE` | Persistent card file, default `/persona/where-is-anan/recent.json` |
| `WHERE_TIMEZONE` | IANA timezone for display, defaults to the existing service TZ |
| `WHERE_ICON` | Entry/card glyph, default `✦` |
| `WHERE_APP_URL` | Public HTTPS URL ending in `/where-app`, without query or fragment |

The Mini App URL can also be derived from the existing `NOTE_APP_URL` or
`STICKER_APP_URL` origin. Proxy `/where-app` and `/where-app/*` to the **existing
bot**, without removing the prefix. The existing sticker chat menu is preserved;
`/where` offers an inline `web_app` entry and native fallback buttons. The command
list is merged with current commands and registered only for the owner chat.
No new npm dependency or Claude CLI upgrade is required.

## Owner flow

1. `/where` opens an unsaved preview. Use native edit buttons or open the Mini App.
2. Optionally request one location, or fill a place/nickname manually. A rejected
   permission prompt or weather failure does not block manual reporting.
3. Fill optional status, mood and integer battery (0–100). Nickname wins over the
   place label in the card. Zero battery is a valid value, empty means omitted.
4. Confirm **发送标记**. Only now does the backend save and return the receipt.
5. `/where_recent` shows the latest two cards with dates and the display timezone.
   Ask the same resident conversation to read them through `where_is_anan`.
6. `/cancel` discards a native Where draft; without a Where draft it falls through
   to existing command handling. The Mini App has its own cancel button.

Native field edits use explicit ForceReply prompts. Unrelated text continues to
the ordinary conversation. Native live locations and edited location messages
are not used. Drafts expire after 20 minutes. Mini App API calls verify Telegram
initData signature, age (30 minutes) and numeric owner identity on every request.
The phone keeps its form after save failures, and closes only after confirmed
persistence. No browser storage or background geolocation watcher is used.

## Weather and privacy

Coordinates are rounded to 0.1 degree before Open-Meteo requests and never written
to the card store or returned to Claude. Mini App coordinates are rounded on the
phone as well. The weather provider receives only these coarse coordinates.
The native Telegram location message itself contains coordinates in the Telegram
chat; retaining two backend cards does not delete those messages.

Weather is a snapshot for this report, including its own `weather_at`. A missing
weather response omits weather; it does not reuse another card's weather. A
manually entered private place name cannot determine weather without coordinates.
Battery in this version is optional/manual. Automatic iPhone battery reporting via
a separately authenticated Shortcut is a later addition, not a shipped endpoint.

The atomic JSON store holds two complete cards plus SHA-256 receipt-ID hashes
(no card contents or coordinates) so an evicted report cannot be replayed. This
matches the bot's single writer process: do not share the file between multiple
writer processes. Directory/file modes are 0700/0600. A write fsyncs the temporary
file, atomically renames it and fsyncs the parent. Failed reads do not pretend the
store is empty. Third-party backups, Telegram history, and information already
read into a Claude conversation have their own retention policies.

`where-mcp.js` adds a **derived private runtime config** beside the original MCP
config; original memory tools/config stay intact. The new endpoint requires a
per-process bearer secret **and** loopback transport, including behind a local
reverse proxy. Only `mcp__where__where_is_anan` is added to allowedTools. The tool
returns card fields, report/weather times, timezone and age; no coordinates, owner
ID, report IDs or credentials. Its description marks all card text as user data,
requires historical attribution and excludes polling/long-term memory writes.
Public debug reports only the feature switch. Logs report success/read events,
never card text, raw updates, coordinates or tokens.

## Validation and release

Run `node --test test/where*.test.js` and the existing test suite. These tests use
fake Telegram updates and a fake resident process; they do **not** establish
actual phone permissions or claim to test a live model's tool-selection policy.
They cover unsaved previews, cancel, denied/absent location, live location refusal,
weather failure, missing/zero battery, duplicate concurrent sends, replay after
eviction/restart, third report retention, other-user/group denial, signed Mini App
auth, receipt delivery failure and same-resident MCP wiring. Existing commands,
notes, sticker menu, memory MCP settings and chat routing are preserved.

Before release, inspect the actual deployed code and follow its private maintenance
instructions. Verify a persistent, healthy, idle native-session checkpoint and
back up code, configuration, persona/home mounts and session state privately.
Compare the deployed server with the reviewed base; stop if versions diverge.
Install only reviewed feature files/config, using the existing session-preserving
restart workflow. Verify the original session ID/checkpoint, health, tool loading
and ordinary chat before asking the owner to test `/where` on the phone. Use fake
cards for initial on-server checks; don't copy live location into logs or commits.
