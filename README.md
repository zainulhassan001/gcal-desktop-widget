# Google Calendar & Tasks Desktop Widget

A desktop-pinned, frosted-glass Windows widget built with Electron that connects directly to **Google Calendar API v3** and **Google Tasks API v1** for two-way sync and native Windows toast notifications.

## Features
- **Desktop-Pinned Glassmorphic UI** — Frameless translucent window with 3 themes (**Midnight Indigo**, **Obsidian Slate**, **Frost Light**), opacity control, **Compact Shade Mode**, `Win+D` restore, and System Tray icon.
- **Two-Way Sync & Editing** — Syncs all Google Calendars (`-7` to `+45` days) and all Google Task lists; create, edit, move across calendars/lists, check off, search, and delete events & tasks.
- **Interactive Mini Month Calendar** — Browse months, spot event/task indicator dots (including multi-day spans), filter by day, and quick-add directly onto any date.
- **Native Windows Notifications with Snooze** — Honors Calendar reminder overrides/defaults and per-task PC alert times with **`Snooze 5m`**, **`Snooze 15m`**, and **`Done ✓`** actions.
- **Encrypted Local Storage & Demo Mode** — Direct-to-Google OAuth 2.0 PKCE loopback, tokens encrypted via Windows DPAPI (`safeStorage`), offline cache, and 1-click Demo Mode.

## Quick Launch
- **Silent launch (no console window):** Double-click `Launch Widget.vbs` (or create a Desktop shortcut from **Settings → System → Create Desktop Shortcut**).
- **From terminal:**
  ```powershell
  npm install
  npm start
  ```

## Connecting Your Google Account (One-Time, Free)
1. Create a project in [Google Cloud Console](https://console.cloud.google.com/projectcreate).
2. Enable **Google Calendar API** and **Google Tasks API** in **APIs & Services → Library**.
3. Configure **Google Auth Platform / OAuth Consent Screen** (External → add your Gmail under **Test Users**).
4. Create **OAuth Client ID → Desktop app**, download `credentials.json`, and drag & drop it into the widget's Setup Wizard.
5. Click **Sign in with Google** and approve access in your browser.

> **Never commit `credentials.json` or `auth.json` to Git.** They are excluded by `.gitignore`, and you can verify repository cleanliness at any time with `npm run audit:security`.

## Security Architecture
See [SECURITY.md](./SECURITY.md) for full details on DPAPI token encryption, PKCE loopback hardening, Electron sandboxing, CSP, IPC sender validation, and token revocation.

## Building a Standalone Windows `.exe`
To bundle a portable executable or installer with `electron-builder`:
```powershell
npm install --save-dev electron-builder
npm run pack:win    # Outputs portable .exe to dist/
npm run dist:win    # Outputs NSIS installer + portable .exe to dist/
```

## Clone & Push Updates
```powershell
git clone https://github.com/zainulhassan001/gcal-desktop-widget.git
cd gcal-desktop-widget
npm install
npm start
```

## Development & Tests
```powershell
npm run generate-icon   # Regenerate assets/icon.png and assets/icon.ico
npm run audit:security  # Scan for leaked secrets & Electron security flags
npm test                # Run unit tests + security audit
```
