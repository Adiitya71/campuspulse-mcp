# API reference

Three surfaces share one database and one set of services. The browser pages, the chat host and any MCP client all
end up in the same code (`eventsService.ts`, `waitlist.ts`, `tickets.ts`), so a rule is written once.

| Surface | Base | Auth | Used by |
|---|---|---|---|
| MCP (Streamable HTTP) | `POST /mcp` | `Authorization: Bearer` API key **or** account access token | chat host, Claude Desktop, any MCP client |
| Accounts | `/auth/*` | none, or access token; cookie flows need the CSRF header | login, sign-up, 2FA, sessions |
| Portal and admin REST | `/api/*` | access token only (never cookies) | the portal and admin console pages |
| Operational | `/healthz`, `/readyz`, `/metrics`, `/calendar/:token.ics` | see notes | probes, Prometheus, calendar apps |

Every response carries `X-Request-Id`. Errors are `{ "error": { "code", "message", "requestId" } }`. Lists are
paged (`page`, `pageSize` up to 100). Unknown body fields are rejected (zod `.strict()`).

## Accounts: `/auth`

| Method and path | Purpose |
|---|---|
| `GET /config` | public sign-up options (phone verification on or off) |
| `POST /signup`, `/verify-email`, `/verify-email/resend` | create account, confirm with a 6-digit code (5 tries, 10 minutes) |
| `POST /login`, `/login/2fa` | password, then TOTP for admins and users who enabled it |
| `GET /csrf`, `POST /refresh`, `POST /logout` | rotating httpOnly refresh cookie; refresh needs the CSRF header |
| `POST /forgot`, `/reset` | password reset by code; identical answers whether the account exists or not |
| `GET /me`, `PATCH /me`, `POST /password` | profile and password change (revokes other sessions) |
| `POST /verify-phone/send`, `/verify-phone/confirm` | optional SMS check |
| `GET /sessions`, `DELETE /sessions/:id` | list and revoke devices (scoped to the caller) |
| `POST /2fa/setup`, `/2fa/enable`, `/2fa/disable` | TOTP management |

## Portal: `/api` (any signed-in user)

| Method and path | Purpose |
|---|---|
| `GET /me`, `/events`, `/events/:id`, `/venues` | profile, browse with filters, detail, venues |
| `POST /events/:id/register`, `DELETE /events/:id/registration` | register and cancel; a cancel promotes the first waitlisted student in the same transaction |
| `GET /me/registrations`, `/me/notifications` | own data only; no route takes a user id |
| `POST /me/notifications/read-all`, `/me/notifications/:id/read` | mark read |
| `GET`/`POST /me/role-request` | ask to become an organizer |
| `POST`/`DELETE /events/:id/waitlist`, `GET /events/:id/waitlist-size`, `GET /me/waitlist` | waitlist with position |
| `GET /events/:id/ticket` | signed ticket token plus QR SVG (registered users only) |
| `GET`/`PUT /me/notification-prefs` | channels per kind, quiet hours |
| `GET /me/recommendations` | suggestions with a reason for each |
| `GET /events/:id/ics`, `/me/calendar.ics`, `GET`/`POST`/`DELETE /me/calendar-feed` | calendar files and a secret feed link (only its hash is stored) |
| `GET /me/export`, `DELETE /me` | data export; account deletion needs the password and the word DELETE |
| `GET /stream` | server-sent events (seat counts, waitlist, notifications), fetched with a bearer header |

## Organizer: `/api` (role organizer or admin)

| Method and path | Purpose |
|---|---|
| `POST /events`, `PATCH /events/:id`, `POST /events/:id/cancel` | create, edit (with `expected_version`), cancel |
| `POST /suggest-slots`, `GET /organizer/events`, `GET /organizer/analytics` | scheduling help, own events, numbers |
| `GET /events/:id/attendees`, `/attendees.csv` | attendee list (CSV cells are formula-safe) |
| `POST /events/:id/check-in`, `GET /events/:id/check-in` | check in by ticket token or by student; second scan is refused |

## Admin: `/api/admin` (role admin **and** a session that completed 2FA)

`GET /ping`, `/dashboard`, `/metrics`, `/health`, `/settings`; `PUT /settings`; users: `GET /users`, `GET /users/:id`,
`POST /users/:id/suspend|unsuspend|role|force-logout|resend-verification`; `GET /role-requests`,
`POST /role-requests/:id/decision`; `GET /events`, `GET /registrations`, `DELETE /registrations/:id`;
venues: `GET`/`POST /venues`, `PUT /venues/:id`; `GET /audit`, `/audit.csv`.
Any other caller gets 403 and an `admin_access_denied` audit row.

## Operational

| Path | Notes |
|---|---|
| `GET /healthz` | process is up |
| `GET /readyz` | database answers |
| `GET /metrics` | Prometheus text; loopback only, or `Authorization: Bearer $METRICS_TOKEN` |
| `GET /calendar/:token.ics` | public by design, guarded by the unguessable token; revoke from settings |

## MCP tools (13; students see 7)

| Tool | Roles | Notes |
|---|---|---|
| `search_events`, `get_event_details` | all | `ui://` views |
| `register_for_event`, `cancel_registration`, `my_registrations` | all | idempotency key supported |
| `join_waitlist`, `leave_waitlist` | all | position returned |
| `create_event`, `update_event`, `cancel_event` | organizer, admin | `cancel_event` is two-step (preview, then confirm); `update_event` takes `expected_version` |
| `check_in` | organizer, admin | ticket token or student id |
| `suggest_best_slot`, `event_analytics` | organizer, admin | |

Write tools accept an optional `idempotency_key`: the same key with the same arguments returns the first result;
the same key with different arguments is refused. The list a client sees from `tools/list` is filtered by role,
and `tools/call` checks the same policy again.
