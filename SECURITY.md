# Security Architecture & Policy

## Local-Only, Direct-to-Google Design
- This widget has **no backend server** and sends **zero telemetry**.
- All Calendar & Tasks traffic goes directly from your PC to `https://www.googleapis.com` and `https://oauth2.googleapis.com` using your own Google Cloud OAuth Desktop Client ID.

## How Secrets & Tokens Are Protected
- **Encrypted at rest:** OAuth credentials (`clientId`, `clientSecret`) and tokens (`access_token`, `refresh_token`) are stored in your OS user data directory (`%APPDATA%\gcal-desktop-widget\auth.json`) encrypted with **Windows DPAPI** via Electron's `safeStorage` API and written with restrictive file permissions (`0600`).
- **PKCE OAuth 2.0 Loopback:** Sign-in binds ephemerally to `127.0.0.1` on an OS-assigned random port, validates OAuth `state` with constant-time comparison (`crypto.timingSafeEqual`), enforces `GET`-only callback requests, sets strict CSP/security headers, and HTML-escapes every dynamic value on the callback page.
- **Session Revocation & Credential Purge:** Signing out performs best-effort revocation against Google's `/revoke` endpoint and deletes cached tokens. **Settings → Forget Credentials** wipes your saved Client ID and Client Secret from disk as well.
- **Never Commit Secrets:** `.gitignore` blocks `credentials.json`, `client_secret*.json`, `auth.json`, `settings.json`, `cache.json`, and `.env*`. Run `npm run audit:security` before pushing to GitHub.

## Electron Hardening
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`.
- Strict `Content-Security-Policy` in `src/renderer/index.html`.
- All top-level navigations blocked (`will-navigate`), all Chromium permission requests denied (`setPermissionRequestHandler`), external links strictly validated as `https://` URLs via `new URL(...)`, and every IPC handler verifies `event.sender === mainWindow.webContents`.
- Calendar colors rendered in inline styles are validated against strict hex patterns to prevent style injection.

## Reporting a Vulnerability
If you find a security issue, please open a private security advisory in GitHub (or avoid posting live tokens/credentials in public issues).
