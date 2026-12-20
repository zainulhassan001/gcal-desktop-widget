const fs = require('fs');
const path = require('path');

const DEFAULT_SETTINGS = {
  bounds: { x: null, y: null, width: 380, height: 600 },
  alwaysOnTop: false,
  lockPosition: false,
  opacity: 0.84,
  syncIntervalMinutes: 2,
  notificationsEnabled: true,
  notifyAtEventStart: true,
  defaultTaskReminderTime: '09:00',
  launchAtStartup: false,
  selectedCalendarIds: ['primary'],
  selectedTaskListId: '__all__',
  theme: 'midnight',
  compactMode: false,
  expandedHeight: 610,
  demoMode: false,
  taskReminderTimes: {},
  notifiedKeys: {},
  snoozedAlerts: [],
};

const DEFAULT_CACHE = {
  lastSyncedAt: null,
  calendars: [],
  events: [],
  taskLists: [],
  tasks: [],
};

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function safeReadJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Parses Google Cloud credentials.json ({ installed } or { web }) or direct { clientId, clientSecret }.
 * Returns { clientId, clientSecret } or throws an Error with a clear message.
 */
function parseCredentialsJson(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('Credentials JSON is empty.');
  }
  if (rawText.length > 64 * 1024) {
    throw new Error('Credentials file is too large.');
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Invalid JSON file. Please drop the credentials.json downloaded from Google Cloud Console.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid credentials JSON format.');
  }

  const section = parsed.installed || parsed.web || parsed;
  const clientId = String(section.client_id || section.clientId || '').trim();
  const clientSecret = String(section.client_secret || section.clientSecret || '').trim();

  if (!clientId) {
    throw new Error('Could not find client_id in JSON. Make sure you created a Desktop App OAuth Client ID.');
  }
  if (!clientId.includes('.googleusercontent.com') && clientId.length < 10) {
    throw new Error('That does not look like a valid Google OAuth Client ID.');
  }
  return { clientId, clientSecret };
}

function getSafeStorage() {
  try {
    const { safeStorage } = require('electron');
    if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function') {
      return safeStorage;
    }
  } catch {
    // Running outside Electron (e.g. unit tests)
  }
  return null;
}

class Store {
  constructor(userDataDir, options = {}) {
    this.dir = userDataDir;
    fs.mkdirSync(this.dir, { recursive: true });
    this.settingsPath = path.join(this.dir, 'settings.json');
    this.authPath = path.join(this.dir, 'auth.json');
    this.cachePath = path.join(this.dir, 'cache.json');
    this.safeStorage = options.safeStorage !== undefined ? options.safeStorage : getSafeStorage();

    this._settings = null;
    this._cache = null;
    this._auth = null;
  }

  getSettings() {
    if (!this._settings) {
      const loaded = safeReadJson(this.settingsPath, {});
      this._settings = {
        ...DEFAULT_SETTINGS,
        ...loaded,
        bounds: { ...DEFAULT_SETTINGS.bounds, ...(loaded.bounds || {}) },
        selectedCalendarIds: Array.isArray(loaded.selectedCalendarIds)
          ? loaded.selectedCalendarIds
          : [...DEFAULT_SETTINGS.selectedCalendarIds],
        taskReminderTimes: loaded.taskReminderTimes && typeof loaded.taskReminderTimes === 'object'
          ? { ...loaded.taskReminderTimes }
          : {},
        notifiedKeys: loaded.notifiedKeys && typeof loaded.notifiedKeys === 'object'
          ? { ...loaded.notifiedKeys }
          : {},
        snoozedAlerts: Array.isArray(loaded.snoozedAlerts) ? loaded.snoozedAlerts : [],
      };
    }
    return this._settings;
  }

  saveSettings(partial = {}) {
    const current = this.getSettings();
    const next = {
      ...current,
      ...partial,
      bounds: partial.bounds ? { ...current.bounds, ...partial.bounds } : current.bounds,
      taskReminderTimes: partial.taskReminderTimes
        ? { ...partial.taskReminderTimes }
        : current.taskReminderTimes,
      notifiedKeys: partial.notifiedKeys
        ? { ...partial.notifiedKeys }
        : current.notifiedKeys,
      snoozedAlerts: Array.isArray(partial.snoozedAlerts)
        ? partial.snoozedAlerts
        : current.snoozedAlerts,
    };

    // Prune notification keys older than 7 days
    const cutoff = Date.now() - SEVEN_DAYS_MS;
    const pruned = {};
    for (const [k, ts] of Object.entries(next.notifiedKeys)) {
      if (typeof ts === 'number' && ts >= cutoff) {
        pruned[k] = ts;
      }
    }
    next.notifiedKeys = pruned;

    // Clamp opacity
    const op = Number(next.opacity);
    next.opacity = Number.isFinite(op) ? Math.max(0.35, Math.min(0.98, op)) : DEFAULT_SETTINGS.opacity;

    this._settings = next;
    atomicWriteJson(this.settingsPath, next);
    return next;
  }

  getAuth() {
    if (this._auth !== null) return this._auth;
    const wrapper = safeReadJson(this.authPath, null);
    if (!wrapper) {
      this._auth = {};
      return this._auth;
    }
    if (wrapper.encrypted && typeof wrapper.payload === 'string') {
      try {
        if (this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
          const decrypted = this.safeStorage.decryptString(Buffer.from(wrapper.payload, 'base64'));
          this._auth = JSON.parse(decrypted) || {};
          return this._auth;
        }
      } catch {
        this._auth = {};
        return this._auth;
      }
      this._auth = {};
      return this._auth;
    }
    if (wrapper.data && typeof wrapper.data === 'object') {
      this._auth = wrapper.data;
      return this._auth;
    }
    this._auth = wrapper;
    return this._auth;
  }

  saveAuth(authObj) {
    this._auth = { ...(authObj || {}) };
    const serialized = JSON.stringify(this._auth);
    if (this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
      const encryptedBuf = this.safeStorage.encryptString(serialized);
      atomicWriteJson(this.authPath, {
        encrypted: true,
        payload: encryptedBuf.toString('base64'),
      });
    } else {
      atomicWriteJson(this.authPath, {
        encrypted: false,
        data: this._auth,
      });
    }
    return this._auth;
  }

  clearTokens({ keepCredentials = true } = {}) {
    const current = this.getAuth();
    if (keepCredentials) {
      this.saveAuth({
        clientId: current.clientId || '',
        clientSecret: current.clientSecret || '',
      });
    } else {
      this.saveAuth({});
    }
  }

  getAuthStatus() {
    const auth = this.getAuth();
    const clientId = auth.clientId || '';
    const clientIdPreview = clientId.length > 26
      ? `${clientId.slice(0, 14)}…${clientId.slice(-16)}`
      : clientId;
    return {
      connected: Boolean(auth.refresh_token || (auth.access_token && auth.expiry_date > Date.now())),
      email: auth.email || '',
      hasClientCredentials: Boolean(clientId),
      clientIdPreview,
      hasClientSecret: Boolean(auth.clientSecret),
      authExpired: Boolean(auth.authExpired),
      encryptionAvailable: Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable()),
    };
  }

  getCache() {
    if (!this._cache) {
      const loaded = safeReadJson(this.cachePath, {});
      this._cache = {
        ...DEFAULT_CACHE,
        ...loaded,
        calendars: Array.isArray(loaded.calendars) ? loaded.calendars : [],
        events: Array.isArray(loaded.events) ? loaded.events : [],
        taskLists: Array.isArray(loaded.taskLists) ? loaded.taskLists : [],
        tasks: Array.isArray(loaded.tasks) ? loaded.tasks : [],
      };
    }
    return this._cache;
  }

  saveCache(partial = {}) {
    const next = { ...this.getCache(), ...partial };
    this._cache = next;
    atomicWriteJson(this.cachePath, next);
    return next;
  }

  clearCache() {
    this._cache = { ...DEFAULT_CACHE };
    atomicWriteJson(this.cachePath, this._cache);
    return this._cache;
  }
}

module.exports = {
  Store,
  DEFAULT_SETTINGS,
  DEFAULT_CACHE,
  parseCredentialsJson,
};
