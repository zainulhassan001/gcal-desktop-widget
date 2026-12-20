const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  screen,
  shell,
  Notification,
  nativeImage,
  session,
} = require('electron');

const { Store, parseCredentialsJson } = require('./store');
const {
  startInteractiveSignIn,
  cancelSignIn,
  getValidAccessToken,
  revokeTokens,
  isSafeHttpsUrl,
} = require('./google-auth');
const googleApi = require('./google-api');
const { evaluateDueReminders, evaluateSnoozedAlerts } = require('./reminders');
const { DemoDataManager } = require('./demo-data');

const APP_USER_MODEL_ID = 'com.antigravity.gcal-desktop-widget';
const APP_ROOT = path.join(__dirname, '..', '..');
const ICON_PNG_PATH = path.join(APP_ROOT, 'assets', 'icon.png');
const ICON_ICO_PATH = path.join(APP_ROOT, 'assets', 'icon.ico');
const ICON_PATH = (process.platform === 'win32' && fs.existsSync(ICON_ICO_PATH)) ? ICON_ICO_PATH : ICON_PNG_PATH;
const LAUNCH_VBS_PATH = path.join(APP_ROOT, 'Launch Widget.vbs');
const IS_SMOKE_TEST = process.argv.includes('--smoke-test');

app.setAppUserModelId(APP_USER_MODEL_ID);

let mainWindow = null;
let tray = null;
let store = null;
let demoManager = null;
let syncTimer = null;
let reminderTimer = null;
let boundsSaveTimer = null;
let explicitlyHidden = false;
let isQuitting = false;
let isSyncing = false;
let lastSyncError = null;

function assertTrustedSender(event) {
  if (!mainWindow || mainWindow.isDestroyed() || event?.sender !== mainWindow.webContents) {
    throw new Error('Untrusted IPC sender blocked.');
  }
}

function resolveTaskListId(explicitListId, taskId) {
  if (explicitListId && explicitListId !== '__all__') {
    return explicitListId;
  }
  if (taskId) {
    const found = (getActiveData().tasks || []).find((t) => t.id === taskId);
    if (found?.taskListId && found.taskListId !== '__all__') {
      return found.taskListId;
    }
  }
  const selected = store.getSettings().selectedTaskListId;
  if (selected && selected !== '__all__') {
    return selected;
  }
  return '@default';
}

function clearSnoozedForItem(itemId) {
  if (!itemId) return;
  const settings = store.getSettings();
  const current = Array.isArray(settings.snoozedAlerts) ? settings.snoozedAlerts : [];
  const filtered = current.filter((s) => s.itemId !== itemId);
  if (filtered.length !== current.length) {
    store.saveSettings({ snoozedAlerts: filtered });
  }
}

function buildAppIcon() {
  const tryPath = fs.existsSync(ICON_PATH) ? ICON_PATH : ICON_PNG_PATH;
  const img = nativeImage.createFromPath(tryPath);
  return img.isEmpty() ? undefined : img;
}

function getSafeWorkAreaBounds(savedBounds, compactMode = false) {
  const width = Math.max(320, Math.min(720, Number(savedBounds?.width) || 380));
  const height = compactMode
    ? 128
    : Math.max(420, Math.min(1000, Number(savedBounds?.height) || 610));
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();

  const x = savedBounds?.x;
  const y = savedBounds?.y;
  if (typeof x === 'number' && typeof y === 'number') {
    const intersects = displays.some((disp) => {
      const wa = disp.workArea;
      const overlapX = Math.min(x + width, wa.x + wa.width) - Math.max(x, wa.x);
      const overlapY = Math.min(y + height, wa.y + wa.height) - Math.max(y, wa.y);
      return overlapX >= 80 && overlapY >= 80;
    });
    if (intersects) {
      return { x, y, width, height };
    }
  }

  const wa = primary.workArea;
  return {
    x: wa.x + wa.width - width - 24,
    y: wa.y + 24,
    width,
    height,
  };
}

function getActiveData() {
  const settings = store.getSettings();
  if (settings.demoMode) {
    if (!demoManager) demoManager = new DemoDataManager();
    return demoManager.getData();
  }
  return store.getCache();
}

function getFullState() {
  return {
    settings: store.getSettings(),
    authStatus: store.getAuthStatus(),
    data: getActiveData(),
    syncing: isSyncing,
    lastSyncError,
  };
}

function emitStateUpdate() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('state:updated', getFullState());
  }
}

function sendReminderToast(title, body, extra = {}) {
  if (Notification.isSupported()) {
    try {
      const toast = new Notification({
        title,
        body,
        icon: ICON_PNG_PATH,
        silent: false,
      });
      toast.on('click', () => {
        showWidget();
      });
      toast.show();
    } catch {
      // ignore toast errors on restricted environments
    }
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('reminder:fired', { title, body, ...extra });
  }
}

function checkDueReminders() {
  if (!store) return;
  const settings = store.getSettings();
  if (!settings.notificationsEnabled) return;
  const authStatus = store.getAuthStatus();
  if (!authStatus.connected && !settings.demoMode) return;

  const now = Date.now();
  const data = getActiveData();
  const notifiedKeys = { ...(settings.notifiedKeys || {}) };
  const alerts = evaluateDueReminders({
    events: data.events,
    tasks: data.tasks,
    settings,
    notifiedKeys,
    nowMs: now,
  });

  const { due: dueSnoozed, pending: pendingSnoozed } = evaluateSnoozedAlerts(settings.snoozedAlerts, now);
  let settingsDirty = false;

  if (alerts.length > 0) {
    settingsDirty = true;
    for (const alert of alerts) {
      notifiedKeys[alert.key] = now;
      sendReminderToast(alert.title, alert.body, {
        type: alert.type,
        itemId: alert.item?.id || null,
        taskListId: alert.item?.taskListId || null,
      });
    }
  }

  if (dueSnoozed.length > 0) {
    settingsDirty = true;
    for (const s of dueSnoozed) {
      sendReminderToast(s.title, s.body || 'Snoozed reminder', {
        type: s.type || 'snoozed',
        itemId: s.itemId || null,
        taskListId: s.taskListId || null,
      });
    }
  }

  if (settingsDirty) {
    store.saveSettings({ notifiedKeys, snoozedAlerts: pendingSnoozed });
  }
}

function restartSyncTimer() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
  const mins = Math.max(1, Number(store.getSettings().syncIntervalMinutes) || 2);
  syncTimer = setInterval(() => {
    const settings = store.getSettings();
    const authStatus = store.getAuthStatus();
    if (!settings.demoMode && authStatus.connected) {
      syncNow({ silent: true }).catch(() => {});
    }
  }, mins * 60_000);
}

function applyWindowSettings(settings) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const onTop = Boolean(settings.alwaysOnTop);
  mainWindow.setAlwaysOnTop(onTop, onTop ? 'floating' : 'normal');
  mainWindow.setMovable(!settings.lockPosition);
  mainWindow.setResizable(!settings.lockPosition);

  if (process.platform === 'win32') {
    if (app.isPackaged) {
      app.setLoginItemSettings({
        openAtLogin: Boolean(settings.launchAtStartup),
        path: process.execPath,
        args: [],
      });
    } else if (fs.existsSync(LAUNCH_VBS_PATH)) {
      const wscriptExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
      app.setLoginItemSettings({
        openAtLogin: Boolean(settings.launchAtStartup),
        path: wscriptExe,
        args: [`"${LAUNCH_VBS_PATH}"`],
      });
    } else {
      app.setLoginItemSettings({
        openAtLogin: Boolean(settings.launchAtStartup),
        path: process.execPath,
        args: [APP_ROOT],
      });
    }
  }
  rebuildTrayMenu();
}

function applyCompactMode(compact) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const settings = store.getSettings();
  const currentBounds = mainWindow.getBounds();
  if (compact) {
    const expandedHeight = currentBounds.height >= 360 ? currentBounds.height : (settings.expandedHeight || 610);
    mainWindow.setMinimumSize(320, 118);
    mainWindow.setSize(currentBounds.width, 128);
    store.saveSettings({ compactMode: true, expandedHeight });
  } else {
    const restoreHeight = Math.max(420, Number(settings.expandedHeight) || 610);
    mainWindow.setMinimumSize(320, 420);
    mainWindow.setSize(currentBounds.width, restoreHeight);
    store.saveSettings({ compactMode: false, bounds: { ...currentBounds, height: restoreHeight } });
  }
  emitStateUpdate();
}

function createDesktopShortcut() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, error: 'Desktop shortcut helper is only available on Windows.' });
      return;
    }
    const desktopDir = app.getPath('desktop');
    const shortcutPath = path.join(desktopDir, 'Google Calendar Widget.lnk');
    const psEscape = (s) => String(s).replace(/'/g, "''");

    let targetPath;
    let argsStr;
    let workDir;
    let iconLoc;

    if (app.isPackaged) {
      targetPath = process.execPath;
      argsStr = '';
      workDir = path.dirname(process.execPath);
      iconLoc = `${process.execPath},0`;
    } else {
      const wscriptExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
      if (fs.existsSync(LAUNCH_VBS_PATH)) {
        targetPath = wscriptExe;
        argsStr = `"${psEscape(LAUNCH_VBS_PATH)}"`;
      } else {
        targetPath = process.execPath;
        argsStr = `"${psEscape(APP_ROOT)}"`;
      }
      workDir = APP_ROOT;
      iconLoc = fs.existsSync(ICON_ICO_PATH) ? `${ICON_ICO_PATH},0` : '';
    }

    const psScript = [
      '$ws = New-Object -ComObject WScript.Shell',
      `$s = $ws.CreateShortcut('${psEscape(shortcutPath)}')`,
      `$s.TargetPath = '${psEscape(targetPath)}'`,
      `$s.Arguments = '${argsStr}'`,
      `$s.WorkingDirectory = '${psEscape(workDir)}'`,
      iconLoc ? `$s.IconLocation = '${psEscape(iconLoc)}'` : '',
      `$s.Description = 'Google Calendar & Tasks Desktop Widget'`,
      '$s.Save()',
    ].filter(Boolean).join('; ');

    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], (err) => {
      if (err) {
        resolve({ ok: false, error: err.message });
      } else {
        resolve({ ok: true, shortcutPath });
      }
    });
  });
}

function showWidget() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  explicitlyHidden = false;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function hideWidget() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  explicitlyHidden = true;
  mainWindow.hide();
}

function rebuildTrayMenu() {
  if (!tray || !store) return;
  const settings = store.getSettings();
  const menu = Menu.buildFromTemplate([
    { label: 'Show Widget', click: () => showWidget() },
    {
      label: 'Sync Now',
      click: () => {
        syncNow({ silent: false }).catch(() => {});
      },
    },
    { type: 'separator' },
    {
      label: 'Always on Top',
      type: 'checkbox',
      checked: Boolean(settings.alwaysOnTop),
      click: (item) => {
        const next = store.saveSettings({ alwaysOnTop: item.checked });
        applyWindowSettings(next);
        emitStateUpdate();
      },
    },
    {
      label: 'Lock Desktop Position',
      type: 'checkbox',
      checked: Boolean(settings.lockPosition),
      click: (item) => {
        const next = store.saveSettings({ lockPosition: item.checked });
        applyWindowSettings(next);
        emitStateUpdate();
      },
    },
    {
      label: 'Launch at Windows Startup',
      type: 'checkbox',
      checked: Boolean(settings.launchAtStartup),
      click: (item) => {
        const next = store.saveSettings({ launchAtStartup: item.checked });
        applyWindowSettings(next);
        emitStateUpdate();
      },
    },
    { type: 'separator' },
    {
      label: 'Quit Widget',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  const icon = buildAppIcon();
  tray = new Tray(icon || ICON_PATH);
  tray.setToolTip('Google Calendar & Tasks Widget');
  tray.on('click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isVisible() && !explicitlyHidden) {
      mainWindow.focus();
    } else {
      showWidget();
    }
  });
  rebuildTrayMenu();
}

function scheduleSaveBounds() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  clearTimeout(boundsSaveTimer);
  boundsSaveTimer = setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized() || !mainWindow.isVisible()) return;
    const bounds = mainWindow.getBounds();
    const settings = store.getSettings();
    if (settings.compactMode) {
      store.saveSettings({ bounds: { ...settings.bounds, x: bounds.x, y: bounds.y, width: bounds.width } });
    } else {
      store.saveSettings({ bounds, expandedHeight: bounds.height >= 420 ? bounds.height : settings.expandedHeight });
    }
  }, 350);
}

function createMainWindow() {
  const settings = store.getSettings();
  const isCompact = Boolean(settings.compactMode);
  const bounds = getSafeWorkAreaBounds(settings.bounds, isCompact);
  const icon = buildAppIcon();

  mainWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: 320,
    minHeight: isCompact ? 118 : 420,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: Boolean(settings.alwaysOnTop),
    movable: !settings.lockPosition,
    resizable: !settings.lockPosition,
    show: !IS_SMOKE_TEST,
    icon,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });

  if (settings.alwaysOnTop) {
    mainWindow.setAlwaysOnTop(true, 'floating');
  }

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // Win+D resilience: restore automatically unless explicitly hidden to tray
  mainWindow.on('minimize', () => {
    if (!explicitlyHidden && !isQuitting) {
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed() && !explicitlyHidden && !isQuitting) {
          mainWindow.restore();
        }
      }, 120);
    }
  });

  mainWindow.on('move', scheduleSaveBounds);
  mainWindow.on('resize', scheduleSaveBounds);

  mainWindow.on('close', (event) => {
    if (!isQuitting && !IS_SMOKE_TEST) {
      event.preventDefault();
      hideWidget();
    }
  });

  // Never allow navigation outside our local widget HTML
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeHttpsUrl(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (IS_SMOKE_TEST) {
    let finished = false;
    const smokeTimeout = setTimeout(() => {
      if (finished) return;
      finished = true;
      console.error('SMOKE_TEST_FAILED: Timeout waiting for renderer ready');
      isQuitting = true;
      app.exit(1);
    }, 15_000);

    mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
      if (finished) return;
      finished = true;
      clearTimeout(smokeTimeout);
      console.error(`SMOKE_TEST_FAILED: did-fail-load (${code}): ${desc}`);
      isQuitting = true;
      app.exit(1);
    });

    mainWindow.webContents.on('render-process-gone', (_e, details) => {
      if (finished) return;
      finished = true;
      clearTimeout(smokeTimeout);
      console.error(`SMOKE_TEST_FAILED: render-process-gone (${details.reason})`);
      isQuitting = true;
      app.exit(1);
    });

    mainWindow.webContents.on('did-finish-load', async () => {
      try {
        const probe = await mainWindow.webContents.executeJavaScript(`
          new Promise((resolve) => {
            const check = () => {
              const shellEl = document.querySelector('.widget-shell');
              const api = window.widgetAPI;
              const apiOk = typeof api === 'object'
                && typeof api.getState === 'function'
                && typeof api.updateEvent === 'function'
                && typeof api.updateTask === 'function'
                && typeof api.setCompactMode === 'function'
                && typeof api.snoozeReminder === 'function'
                && typeof api.createDesktopShortcut === 'function';
              if (shellEl && apiOk) {
                resolve({ ok: true, hasTitle: Boolean(document.title) });
              } else {
                resolve({ ok: false, shellEl: Boolean(shellEl), apiOk });
              }
            };
            if (document.readyState === 'complete' || document.readyState === 'interactive') {
              setTimeout(check, 250);
            } else {
              document.addEventListener('DOMContentLoaded', () => setTimeout(check, 250), { once: true });
            }
          });
        `);
        if (finished) return;
        finished = true;
        clearTimeout(smokeTimeout);
        if (probe && probe.ok) {
          console.log('SMOKE_TEST_OK');
          isQuitting = true;
          app.exit(0);
        } else {
          console.error(`SMOKE_TEST_FAILED: DOM check failed ${JSON.stringify(probe)}`);
          isQuitting = true;
          app.exit(1);
        }
      } catch (err) {
        if (finished) return;
        finished = true;
        clearTimeout(smokeTimeout);
        console.error(`SMOKE_TEST_FAILED: ${err.message}`);
        isQuitting = true;
        app.exit(1);
      }
    });
  }
}

async function syncNow({ silent = false } = {}) {
  const settings = store.getSettings();
  if (settings.demoMode) {
    if (!demoManager) demoManager = new DemoDataManager();
    demoManager.refresh();
    lastSyncError = null;
    checkDueReminders();
    emitStateUpdate();
    return getFullState();
  }

  const authStatus = store.getAuthStatus();
  if (!authStatus.connected) {
    return getFullState();
  }
  if (isSyncing) {
    return getFullState();
  }

  isSyncing = true;
  lastSyncError = null;
  emitStateUpdate();

  try {
    const accessToken = await getValidAccessToken(store);
    const [calendars, taskLists] = await Promise.all([
      googleApi.listCalendars(accessToken),
      googleApi.listTaskLists(accessToken),
    ]);

    const calendarMap = new Map(calendars.map((c) => [c.id, c]));
    let selectedCalendarIds = settings.selectedCalendarIds;
    if (!Array.isArray(selectedCalendarIds) || selectedCalendarIds.length === 0) {
      selectedCalendarIds = calendars.filter((c) => c.primary || c.accessRole === 'owner').map((c) => c.id);
      if (selectedCalendarIds.length === 0 && calendars[0]) selectedCalendarIds = [calendars[0].id];
      store.saveSettings({ selectedCalendarIds });
    } else {
      // Keep only valid IDs or 'primary'
      const validIds = selectedCalendarIds.filter((id) => id === 'primary' || calendarMap.has(id));
      if (validIds.length === 0 && calendars[0]) {
        selectedCalendarIds = [calendars.find((c) => c.primary)?.id || calendars[0].id];
        store.saveSettings({ selectedCalendarIds });
      }
    }

    let selectedTaskListId = settings.selectedTaskListId || '__all__';
    if (
      taskLists.length > 0 &&
      selectedTaskListId !== '__all__' &&
      selectedTaskListId !== '@default' &&
      !taskLists.some((l) => l.id === selectedTaskListId)
    ) {
      selectedTaskListId = '__all__';
      store.saveSettings({ selectedTaskListId });
    }

    const [events, tasks] = await Promise.all([
      googleApi.listEvents(accessToken, selectedCalendarIds, calendarMap),
      googleApi.listAllTasks(accessToken, taskLists, settings.taskReminderTimes || {}),
    ]);

    store.saveCache({
      lastSyncedAt: new Date().toISOString(),
      calendars,
      events,
      taskLists,
      tasks,
    });
    lastSyncError = null;
    checkDueReminders();
  } catch (err) {
    lastSyncError = err.message || 'Sync failed.';
    if (!silent) {
      throw err;
    }
  } finally {
    isSyncing = false;
    emitStateUpdate();
  }

  return getFullState();
}

function registerIpcHandlers() {
  ipcMain.handle('state:get', () => getFullState());

  ipcMain.handle('sync:now', async () => {
    try {
      const state = await syncNow({ silent: false });
      return { ok: true, state };
    } catch (err) {
      return { ok: false, error: err.message, state: getFullState() };
    }
  });

  ipcMain.handle('auth:saveCredentials', (event, input) => {
    try {
      assertTrustedSender(event);
      let creds;
      if (input && typeof input.jsonText === 'string') {
        creds = parseCredentialsJson(input.jsonText);
      } else if (input && input.clientId) {
        creds = {
          clientId: String(input.clientId).trim(),
          clientSecret: String(input.clientSecret || '').trim(),
        };
      } else {
        throw new Error('Please provide a credentials.json file or Client ID.');
      }

      const current = store.getAuth();
      store.saveAuth({
        ...current,
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
      });
      emitStateUpdate();
      return { ok: true, authStatus: store.getAuthStatus() };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('auth:clearCredentials', async (event) => {
    assertTrustedSender(event);
    cancelSignIn();
    await revokeTokens(store.getAuth());
    store.clearTokens({ keepCredentials: false });
    store.clearCache();
    store.saveSettings({ demoMode: false, snoozedAlerts: [] });
    lastSyncError = null;
    emitStateUpdate();
    return { ok: true, state: getFullState() };
  });

  ipcMain.handle('auth:startSignIn', async (event) => {
    try {
      assertTrustedSender(event);
      const auth = store.getAuth();
      if (!auth.clientId) {
        throw new Error('Please add your Google OAuth credentials first.');
      }
      await startInteractiveSignIn({
        clientId: auth.clientId,
        clientSecret: auth.clientSecret || '',
        openExternal: (url) => {
          if (isSafeHttpsUrl(url)) shell.openExternal(url);
        },
        onSuccess: async (tokenData) => {
          store.saveAuth(tokenData);
          store.saveSettings({ demoMode: false });
          demoManager = null;
        },
      });
      emitStateUpdate();
      await syncNow({ silent: true });
      return { ok: true, state: getFullState() };
    } catch (err) {
      return { ok: false, error: err.message, state: getFullState() };
    }
  });

  ipcMain.handle('auth:cancelSignIn', (event) => {
    assertTrustedSender(event);
    cancelSignIn();
    return { ok: true };
  });

  ipcMain.handle('auth:signOut', async (event) => {
    assertTrustedSender(event);
    cancelSignIn();
    await revokeTokens(store.getAuth());
    store.clearTokens({ keepCredentials: true });
    store.clearCache();
    store.saveSettings({ demoMode: false, snoozedAlerts: [] });
    lastSyncError = null;
    emitStateUpdate();
    return { ok: true, state: getFullState() };
  });

  ipcMain.handle('demo:setMode', async (event, enabled) => {
    assertTrustedSender(event);
    const flag = Boolean(enabled);
    if (flag) {
      demoManager = new DemoDataManager();
    } else {
      demoManager = null;
    }
    store.saveSettings({ demoMode: flag });
    emitStateUpdate();
    return { ok: true, state: getFullState() };
  });

  ipcMain.handle('settings:update', async (event, partial) => {
    assertTrustedSender(event);
    const prev = store.getSettings();
    const next = store.saveSettings(partial || {});
    applyWindowSettings(next);
    if (partial && partial.syncIntervalMinutes !== undefined && partial.syncIntervalMinutes !== prev.syncIntervalMinutes) {
      restartSyncTimer();
    }
    const needResync = partial && partial.selectedCalendarIds !== undefined;
    emitStateUpdate();
    if (needResync && !next.demoMode && store.getAuthStatus().connected) {
      await syncNow({ silent: true });
    }
    return { ok: true, state: getFullState() };
  });

  ipcMain.handle('events:create', async (event, payload) => {
    try {
      assertTrustedSender(event);
      const settings = store.getSettings();
      if (settings.demoMode) {
        if (!demoManager) demoManager = new DemoDataManager();
        demoManager.createEvent(payload);
        checkDueReminders();
        emitStateUpdate();
        return { ok: true, state: getFullState() };
      }
      const accessToken = await getValidAccessToken(store);
      await googleApi.createEvent(accessToken, payload);
      await syncNow({ silent: true });
      return { ok: true, state: getFullState() };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('events:update', async (event, payload) => {
    try {
      assertTrustedSender(event);
      const settings = store.getSettings();
      if (settings.demoMode) {
        if (!demoManager) demoManager = new DemoDataManager();
        demoManager.updateEvent(payload.eventId, payload);
        checkDueReminders();
        emitStateUpdate();
        return { ok: true, state: getFullState() };
      }
      const accessToken = await getValidAccessToken(store);
      await googleApi.updateEvent(accessToken, payload.calendarId, payload.eventId, payload);
      await syncNow({ silent: true });
      return { ok: true, state: getFullState() };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('events:delete', async (event, { calendarId, eventId }) => {
    try {
      assertTrustedSender(event);
      const settings = store.getSettings();
      clearSnoozedForItem(eventId);
      if (settings.demoMode) {
        if (!demoManager) demoManager = new DemoDataManager();
        demoManager.deleteEvent(eventId);
        emitStateUpdate();
        return { ok: true, state: getFullState() };
      }
      const accessToken = await getValidAccessToken(store);
      await googleApi.deleteEvent(accessToken, calendarId, eventId);
      await syncNow({ silent: true });
      return { ok: true, state: getFullState() };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('tasks:create', async (event, payload) => {
    try {
      assertTrustedSender(event);
      const settings = store.getSettings();
      const rawListId = payload.taskListId || settings.selectedTaskListId;
      const taskListId = (!rawListId || rawListId === '__all__') ? '@default' : rawListId;
      if (settings.demoMode) {
        if (!demoManager) demoManager = new DemoDataManager();
        demoManager.createTask(taskListId, payload);
        checkDueReminders();
        emitStateUpdate();
        return { ok: true, state: getFullState() };
      }

      const accessToken = await getValidAccessToken(store);
      const created = await googleApi.createTask(accessToken, taskListId, payload);
      if (created?.id && payload.reminderTime) {
        const updatedTimes = {
          ...(settings.taskReminderTimes || {}),
          [created.id]: payload.reminderTime,
        };
        store.saveSettings({ taskReminderTimes: updatedTimes });
      }
      await syncNow({ silent: true });
      return { ok: true, state: getFullState() };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('tasks:update', async (event, payload) => {
    try {
      assertTrustedSender(event);
      const settings = store.getSettings();
      const prevListId = resolveTaskListId(payload.previousTaskListId, payload.taskId);
      const targetListId = (!payload.taskListId || payload.taskListId === '__all__') ? prevListId : payload.taskListId;

      if (settings.demoMode) {
        if (!demoManager) demoManager = new DemoDataManager();
        demoManager.updateTask(payload.taskId, { ...payload, taskListId: targetListId });
        checkDueReminders();
        emitStateUpdate();
        return { ok: true, state: getFullState() };
      }

      const accessToken = await getValidAccessToken(store);
      let activeTaskId = payload.taskId;
      if (prevListId !== targetListId) {
        const created = await googleApi.createTask(accessToken, targetListId, payload);
        await googleApi.deleteTask(accessToken, prevListId, payload.taskId);
        activeTaskId = created?.id || payload.taskId;
      } else {
        await googleApi.updateTask(accessToken, targetListId, payload.taskId, payload);
      }

      const nextTimes = { ...(settings.taskReminderTimes || {}) };
      if (activeTaskId !== payload.taskId) {
        delete nextTimes[payload.taskId];
      }
      if (payload.reminderTime) {
        nextTimes[activeTaskId] = payload.reminderTime;
      } else {
        delete nextTimes[activeTaskId];
      }
      store.saveSettings({ taskReminderTimes: nextTimes });

      await syncNow({ silent: true });
      return { ok: true, state: getFullState() };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('tasks:toggle', async (event, { taskListId, taskId, completed }) => {
    try {
      assertTrustedSender(event);
      const settings = store.getSettings();
      const resolvedListId = resolveTaskListId(taskListId, taskId);
      if (completed) clearSnoozedForItem(taskId);
      if (settings.demoMode) {
        if (!demoManager) demoManager = new DemoDataManager();
        demoManager.toggleTask(taskId, completed);
        emitStateUpdate();
        return { ok: true, state: getFullState() };
      }

      // Optimistic cache update
      const cache = store.getCache();
      const updatedTasks = cache.tasks.map((t) =>
        t.id === taskId
          ? { ...t, completed: Boolean(completed), completedAt: completed ? new Date().toISOString() : null }
          : t
      );
      store.saveCache({ tasks: updatedTasks });
      emitStateUpdate();

      const accessToken = await getValidAccessToken(store);
      await googleApi.toggleTask(accessToken, resolvedListId, taskId, completed);
      await syncNow({ silent: true });
      return { ok: true, state: getFullState() };
    } catch (err) {
      // Revert via resync on failure
      await syncNow({ silent: true });
      return { ok: false, error: err.message, state: getFullState() };
    }
  });

  ipcMain.handle('tasks:delete', async (event, { taskListId, taskId }) => {
    try {
      assertTrustedSender(event);
      const settings = store.getSettings();
      const resolvedListId = resolveTaskListId(taskListId, taskId);
      clearSnoozedForItem(taskId);
      if (settings.demoMode) {
        if (!demoManager) demoManager = new DemoDataManager();
        demoManager.deleteTask(taskId);
        emitStateUpdate();
        return { ok: true, state: getFullState() };
      }

      const accessToken = await getValidAccessToken(store);
      await googleApi.deleteTask(accessToken, resolvedListId, taskId);
      if (settings.taskReminderTimes && settings.taskReminderTimes[taskId]) {
        const nextTimes = { ...settings.taskReminderTimes };
        delete nextTimes[taskId];
        store.saveSettings({ taskReminderTimes: nextTimes });
      }
      await syncNow({ silent: true });
      return { ok: true, state: getFullState() };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('notifications:test', (event) => {
    assertTrustedSender(event);
    sendReminderToast(
      'Calendar & Tasks Widget',
      'Windows toast notifications are working! Upcoming events and tasks will alert you here.',
      { type: 'test' }
    );
    return { ok: true };
  });

  ipcMain.handle('reminders:snooze', (event, payload) => {
    assertTrustedSender(event);
    const minutes = Math.max(1, Math.min(240, Number(payload?.minutes) || 5));
    const settings = store.getSettings();
    const snoozedAlerts = [
      ...(settings.snoozedAlerts || []),
      {
        id: `snz-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: payload?.type || 'snoozed',
        title: String(payload?.title || 'Reminder'),
        body: `Snoozed (${minutes} min)`,
        itemId: payload?.itemId || null,
        taskListId: payload?.taskListId || null,
        fireAtMs: Date.now() + minutes * 60_000,
      },
    ];
    store.saveSettings({ snoozedAlerts });
    return { ok: true, minutes };
  });

  ipcMain.handle('window:setCompact', (event, compact) => {
    assertTrustedSender(event);
    applyCompactMode(Boolean(compact));
    return { ok: true, state: getFullState() };
  });

  ipcMain.handle('system:createDesktopShortcut', async (event) => {
    assertTrustedSender(event);
    return createDesktopShortcut();
  });

  ipcMain.handle('shell:openExternal', (event, url) => {
    assertTrustedSender(event);
    if (isSafeHttpsUrl(url)) {
      shell.openExternal(url);
      return { ok: true };
    }
    return { ok: false, error: 'Only valid https:// links are allowed.' };
  });

  ipcMain.handle('window:control', (event, action) => {
    assertTrustedSender(event);
    if (action === 'hide') {
      hideWidget();
    } else if (action === 'quit') {
      isQuitting = true;
      app.quit();
    }
    return { ok: true };
  });
}

// Enforce single instance (skipped during smoke-test so it can verify cleanly even if running)
const gotLock = IS_SMOKE_TEST ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showWidget();
  });

  app.whenReady().then(() => {
    // Deny all Chromium permission prompts (camera, mic, geolocation, etc.)
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
      callback(false);
    });

    store = new Store(app.getPath('userData'));
    if (store.getSettings().demoMode) {
      demoManager = new DemoDataManager();
    }

    registerIpcHandlers();
    createMainWindow();
    if (!IS_SMOKE_TEST) {
      createTray();
      restartSyncTimer();
      reminderTimer = setInterval(checkDueReminders, 20_000);
      if (!store.getSettings().demoMode && store.getAuthStatus().connected) {
        syncNow({ silent: true }).catch(() => {});
      }
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
    clearInterval(syncTimer);
    clearInterval(reminderTimer);
    clearTimeout(boundsSaveTimer);
    cancelSignIn();
  });

  app.on('window-all-closed', () => {
    // Keep alive in tray on Windows unless explicitly quitting
    if (isQuitting || IS_SMOKE_TEST) {
      app.quit();
    }
  });
}
