# Accounts and sessions (v2, milestone M1)

CampusPulse has real accounts. The account API lives on the MCP server (`/auth/*`, code in
`server/src/accounts/`); the host serves the pages (`/login`, `/signup`, `/verify-email`, `/verify-phone`,
`/forgot`, `/reset`, `/profile`; code in `host/src/auth/`). MCP authorization with OAuth 2.1 is milestone M2
and is not built yet: today `/mcp` accepts either an API key (scripts, demo mode) or the signed access token
below.

## The flow

```mermaid
sequenceDiagram
  participant B as Browser (host page)
  participant S as MCP server (/auth, /mcp)
  participant M as Email / SMS provider
  B->>S: POST /auth/signup (name, email, +91 phone, password)
  S->>S: argon2id hash, create user (student) + account
  S->>M: 6-digit code (only its HMAC is stored)
  B->>S: POST /auth/verify-email {email, code}
  B->>S: POST /auth/login {email, password}
  alt admin, or 2FA turned on
    S-->>B: {mfa_required | mfa_setup_required, short token}
    B->>S: POST /auth/login/2fa {token, TOTP or backup code}
  end
  S-->>B: access JWT (15 min, in JSON) + refresh token (httpOnly cookie, rotating)
  B->>S: /mcp with Authorization: Bearer access JWT
  B->>S: POST /auth/refresh (cookie + X-CSRF-Token + Origin) every ~12 min
  S-->>B: new access JWT + NEW refresh cookie (old one is now "used")
```

## Rules, and where they are enforced

| Requirement | Implementation | Test |
| --- | --- | --- |
| Passwords: min 10 chars, strength meter, argon2id | `passwords.ts` (Node's built-in `crypto.argon2`, 19 MiB, 2 passes, PHC string); `strength.ts` is shared with the browser meter | `tests/unit/accounts.test.ts`, `auth.test.ts` (DB never holds the password) |
| Email / phone OTP: 6 digits, 10 min, max 5 attempts, resend cooldown, hashed | `otp.ts`: HMAC bound to account and purpose, 60 s cooldown, 5 sends/hour | unit + integration |
| Providers | `providers.ts`: `EmailProvider` (console, smtp/nodemailer), `SmsProvider` (console, twilio via fetch). Console only prints the code when `NODE_ENV` is not production, under a "DEV ONLY" banner | tests capture mail with an outbox |
| Access token 15 min | `jwt.ts`: HS256 only, checks `alg`, `iss`, `aud`, `exp`, `typ`; role is read from the DB, never from the token | unit (alg none, tamper, expiry, purpose) |
| Rotating refresh token, reuse detection | `service.ts#refresh`: each token works once; a used one revokes the whole family and the device, and kills the family's access tokens at once | integration |
| Brute force | 5 wrong passwords (or wrong 2FA codes) lock the account 15 min; 20 failures per IP in 10 min; per-IP rate limits on `/auth`; one generic error for unknown email, wrong password and locked | integration |
| No account enumeration | sign-up, resend and forgot answer the same for known and unknown emails; the owner of an existing email is told by mail | integration |
| TOTP 2FA, backup codes, mandatory for admins | `totp.ts` (RFC 6238, secret AES-256-GCM encrypted); admins get `mfa_setup_required` and no session until they enable it; 8 single-use backup codes | unit (RFC vectors) + integration + browser |
| CSRF | the cookie is only used by `/refresh` and `/logout`, which need an allowed `Origin` and `X-CSRF-Token` (HMAC of the session family, fetched from a CORS-protected endpoint); everything else uses the bearer token, which is not sent by the browser on its own | integration |
| Validation | zod `.strict()` on every endpoint; unknown fields (such as `role`) are rejected | integration |
| Tables | migration `server/src/db/migrations/001_accounts.sql`: `accounts`, `otp_codes`, `refresh_tokens`, `login_attempts`, `devices` (+ `totp_backup_codes`) | `data.test.ts` |
| Demo mode | `DEMO_MODE` (default on outside production). The role switcher is marked "DEMO MODE"; in production the host does not even load the seeded API keys | browser test |

## Where tokens live in the browser

The access token is a variable in `host/src/bridge/token.ts`: never in localStorage, a cookie or the URL.
The refresh token is an httpOnly, SameSite=Strict cookie scoped to `/auth`; scripts cannot read it. After a
reload the page asks `/auth/csrf`, then `/auth/refresh`, and is logged in again. `Secure` is added when the
app runs in production or on https (`COOKIE_SECURE=auto`); browsers do not accept it on plain http.

## Known limits (honest list)

- Two tabs refreshing at the same instant can trip reuse detection and log both out (strict by design).
- The access token is a bearer credential until it expires (15 min), except that logout, password reset and
  reuse detection revoke its session immediately (checked on every `/mcp` call).
- Organizer approval by an admin (M3) is not built: choosing "organizer" at sign-up only records a request.
- Twilio and SMTP adapters are written but only exercised against fakes and Mailpit, not a real provider.
