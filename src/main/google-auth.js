const http = require('http');
const crypto = require('crypto');

const SCOPES = [
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/userinfo.email',
];

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v2/userinfo';
const SIGNIN_TIMEOUT_MS = 180_000;

let activeSignIn = null;
let inFlightRefreshPromise = null;

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function timingSafeEqualsStr(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const CALLBACK_SECURITY_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
};

function base64Url(buf) {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function renderCallbackPage({ success, title, message, highlight = '' }) {
  const accent = success ? '#22c55e' : '#ef4444';
  const badge = success ? '✓' : '!';
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  const safeHighlight = highlight
    ? `<p style="margin-bottom:8px;"><strong>${escapeHtml(highlight)}</strong></p>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${safeTitle}</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
      background: radial-gradient(circle at top right, #1e1b4b, #0f172a 60%, #090d16);
      color: #f8fafc;
    }
    .card {
      max-width: 420px;
      padding: 36px 32px;
      border-radius: 20px;
      background: rgba(15, 23, 42, 0.78);
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
      text-align: center;
    }
    .badge {
      width: 56px;
      height: 56px;
      border-radius: 50%;
      margin: 0 auto 18px;
      display: grid;
      place-items: center;
      font-size: 28px;
      font-weight: 700;
      color: #fff;
      background: ${accent};
      box-shadow: 0 0 24px ${accent}66;
    }
    h1 { margin: 0 0 10px; font-size: 22px; font-weight: 600; }
    p { margin: 0; color: #cbd5e1; font-size: 14px; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${badge}</div>
    <h1>${safeTitle}</h1>
    ${safeHighlight}
    <p>${safeMessage}</p>
  </div>
</body>
</html>`;
}

function cancelSignIn() {
  if (!activeSignIn) return;
  const current = activeSignIn;
  activeSignIn = null;
  clearTimeout(current.timeoutId);
  try {
    current.server.close();
  } catch {
    // ignore
  }
  current.reject(new Error('Sign-in was cancelled.'));
}

async function exchangeCodeForTokens({ code, clientId, clientSecret, redirectUri, codeVerifier }) {
  const params = new URLSearchParams({
    code,
    client_id: clientId,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
  });
  if (clientSecret) params.set('client_secret', clientSecret);

  const res = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json.error_description || json.error || `Token exchange failed (${res.status}).`);
  }
  return json;
}

async function fetchUserEmail(accessToken) {
  try {
    const res = await fetch(USERINFO_ENDPOINT, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return '';
    const json = await res.json().catch(() => ({}));
    return json.email || '';
  } catch {
    return '';
  }
}

/**
 * Starts OAuth 2.0 PKCE loopback sign-in in the user's default browser.
 */
function startInteractiveSignIn({ clientId, clientSecret, openExternal, onSuccess }) {
  if (!clientId) {
    return Promise.reject(new Error('Please add your Google OAuth Client ID first.'));
  }

  // Cancel any existing attempt silently
  if (activeSignIn) {
    const prev = activeSignIn;
    activeSignIn = null;
    clearTimeout(prev.timeoutId);
    try { prev.server.close(); } catch { /* ignore */ }
    prev.reject(new Error('Superseded by a new sign-in attempt.'));
  }

  const codeVerifier = base64Url(crypto.randomBytes(32));
  const codeChallenge = base64Url(crypto.createHash('sha256').update(codeVerifier).digest());
  const state = crypto.randomBytes(16).toString('hex');

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (activeSignIn && activeSignIn.server === server) {
        clearTimeout(activeSignIn.timeoutId);
        activeSignIn = null;
      }
      try { server.close(); } catch { /* ignore */ }
      fn(value);
    };

    const server = http.createServer(async (req, res) => {
      if (req.method !== 'GET') {
        res.writeHead(405, {
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end('Method Not Allowed');
        return;
      }

      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname !== '/oauth2callback') {
        res.writeHead(404, {
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end('Not found');
        return;
      }

      const returnedError = reqUrl.searchParams.get('error');
      const returnedState = reqUrl.searchParams.get('state');
      const code = reqUrl.searchParams.get('code');

      if (returnedError) {
        res.writeHead(400, CALLBACK_SECURITY_HEADERS);
        res.end(renderCallbackPage({
          success: false,
          title: 'Sign-In Cancelled',
          message: `Google returned: ${returnedError}. You can close this tab and try again from the widget.`,
        }));
        finish(reject, new Error(`Google sign-in failed: ${returnedError}`));
        return;
      }

      if (!code || !timingSafeEqualsStr(returnedState, state)) {
        res.writeHead(400, CALLBACK_SECURITY_HEADERS);
        res.end(renderCallbackPage({
          success: false,
          title: 'Security Check Failed',
          message: 'Invalid OAuth state received. Please try signing in again from the widget.',
        }));
        finish(reject, new Error('OAuth state validation failed.'));
        return;
      }

      try {
        const addr = server.address();
        const redirectUri = `http://127.0.0.1:${addr.port}/oauth2callback`;
        const tokens = await exchangeCodeForTokens({
          code,
          clientId,
          clientSecret,
          redirectUri,
          codeVerifier,
        });
        const email = await fetchUserEmail(tokens.access_token);
        const tokenData = {
          clientId,
          clientSecret: clientSecret || '',
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token || '',
          expiry_date: Date.now() + Number(tokens.expires_in || 3600) * 1000,
          email,
          authExpired: false,
        };

        if (typeof onSuccess === 'function') {
          await onSuccess(tokenData);
        }

        res.writeHead(200, CALLBACK_SECURITY_HEADERS);
        res.end(renderCallbackPage({
          success: true,
          title: 'Google Calendar & Tasks Connected!',
          highlight: email ? `Signed in as ${email}` : '',
          message: 'You can close this window and return to your desktop widget.',
        }));
        finish(resolve, tokenData);
      } catch (err) {
        res.writeHead(500, CALLBACK_SECURITY_HEADERS);
        res.end(renderCallbackPage({
          success: false,
          title: 'Connection Error',
          message: err.message || 'Could not complete sign-in.',
        }));
        finish(reject, err);
      }
    });

    const timeoutId = setTimeout(() => {
      finish(reject, new Error('Sign-in timed out after 3 minutes. Please try again.'));
    }, SIGNIN_TIMEOUT_MS);

    server.on('error', (err) => {
      finish(reject, new Error(`Could not start local OAuth listener: ${err.message}`));
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const redirectUri = `http://127.0.0.1:${addr.port}/oauth2callback`;
      const authParams = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: SCOPES.join(' '),
        access_type: 'offline',
        prompt: 'consent',
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      const authUrl = `${AUTH_ENDPOINT}?${authParams.toString()}`;
      try {
        openExternal(authUrl);
      } catch (err) {
        finish(reject, new Error(`Could not open browser: ${err.message}`));
      }
    });

    activeSignIn = { server, timeoutId, reject };
  });
}

async function performTokenRefresh(store) {
  const auth = store.getAuth();
  if (!auth.refresh_token) {
    const err = new Error('No refresh token available. Please sign in with Google again.');
    err.code = 'AUTH_EXPIRED';
    store.saveAuth({ ...auth, authExpired: true });
    throw err;
  }

  const params = new URLSearchParams({
    client_id: auth.clientId || '',
    refresh_token: auth.refresh_token,
    grant_type: 'refresh_token',
  });
  if (auth.clientSecret) params.set('client_secret', auth.clientSecret);

  const res = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  const json = await res.json().catch(() => ({}));

  if (!res.ok) {
    if (json.error === 'invalid_grant' || res.status === 400 || res.status === 401) {
      store.saveAuth({
        clientId: auth.clientId || '',
        clientSecret: auth.clientSecret || '',
        email: auth.email || '',
        authExpired: true,
      });
      const err = new Error('Your Google session expired. Please sign in again.');
      err.code = 'AUTH_EXPIRED';
      throw err;
    }
    throw new Error(json.error_description || json.error || `Token refresh failed (${res.status}).`);
  }

  const updated = {
    ...auth,
    access_token: json.access_token,
    refresh_token: json.refresh_token || auth.refresh_token,
    expiry_date: Date.now() + Number(json.expires_in || 3600) * 1000,
    authExpired: false,
  };
  store.saveAuth(updated);
  return updated.access_token;
}

/**
 * Returns a valid access token, refreshing safely behind a shared lock.
 */
async function getValidAccessToken(store) {
  const auth = store.getAuth();
  if (auth.access_token && Number(auth.expiry_date) > Date.now() + 60_000) {
    return auth.access_token;
  }
  if (!inFlightRefreshPromise) {
    inFlightRefreshPromise = performTokenRefresh(store).finally(() => {
      inFlightRefreshPromise = null;
    });
  }
  return inFlightRefreshPromise;
}

/**
 * Best-effort token revocation on Google OAuth servers when signing out.
 */
async function revokeTokens(auth = {}) {
  const token = auth?.refresh_token || auth?.access_token;
  if (!token) return;
  try {
    const params = new URLSearchParams({ token });
    await fetch(REVOKE_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    // Ignore network failures so offline sign-out always succeeds
  }
}

function isSafeHttpsUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

module.exports = {
  SCOPES,
  escapeHtml,
  isSafeHttpsUrl,
  renderCallbackPage,
  startInteractiveSignIn,
  cancelSignIn,
  getValidAccessToken,
  revokeTokens,
};
