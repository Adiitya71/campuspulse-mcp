# 5-minute demo script

## Setup (before the room fills)

```bash
npm install            # once
npm run demo           # seeds a fresh database, starts everything, prints logins and URLs
```

`npm run demo` prints one admin, one organizer and two student logins with their passwords (demo data only) and
these URLs: portal `http://127.0.0.1:5173/`, admin console `/admin`, chat `/app/chat`, MCP `http://127.0.0.1:3001/mcp`.
Use `127.0.0.1`, not `localhost` (WebKit drops sessions on reload under `localhost`). No Gemini key is needed:
the chat uses the offline mock model. The admin sets up two-factor on first login (scan the QR with any authenticator app; backup codes show once).
If you skip the admin part, nothing else depends on it.

## Script

| Time | Do | Say |
|---|---|---|
| 0:00 | Open the landing page. Sign up a new student; read the 6-digit code from the server console (DEV-ONLY provider) and verify. | "Real accounts: argon2id passwords, email code, no OTP ever shown outside this dev console." |
| 0:45 | Browse. Filter by category. Register for an event with free seats. Open **Tickets**: show the QR. | "The ticket is HMAC-signed and expires. A forged or edited one fails." |
| 1:30 | Log in as the second student (private window). Register for the event that is **full**: it offers **Join waitlist**. Join. | "Seats can never go below zero. We load-tested 200 students racing for 10 seats." |
| 2:00 | Back as the first student, cancel the full event. Switch windows: the second student gets a live toast and now holds a ticket. | "Cancel and promotion happen in one database transaction. The toast arrived over server-sent events." |
| 2:45 | Open **Chat** as the student. Type `show me events this week`, then `cancel my registration for <title>`. The view card appears. | "The model only sees the tools my role allows. Seven for a student, thirteen for an organizer." |
| 3:30 | Log in as the organizer. Open **Check-in**, scan or paste a ticket, scan it again: refused. Edit an event; registrants get a notification. | "Second scan is rejected by a primary key, not by hope." |
| 4:15 | Log in as admin (password then TOTP). Dashboard, approve the pending organizer request, suspend a user, open the audit log. | "2FA is mandatory for admins; every admin action is audited; the last admin cannot be removed." |
| 4:50 | Show `GET /metrics` in a terminal and `npm run test:load` output (or the prepared screenshot). | "256 automated tests, plus browser suites in Chromium and WebKit." |

## If something goes wrong

- Port busy: `for p in 3001 5173 5174; do lsof -ti tcp:$p | xargs kill -9; done`, then `npm run demo` again.
- Want a clean slate: `npm run demo -- --fresh`.
- Mailpit is optional; without it, codes print to the server console.
- Real Gemini, Twilio and SMTP were not exercised in this repo's tests; do not promise them live.
