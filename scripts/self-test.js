const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { Store, parseCredentialsJson } = require('../src/main/store');
const {
  parseLocalDate,
  parseEventTimestampMs,
  addDaysYYYYMMDD,
  extractTimeTagFromNotes,
  buildEventBody,
} = require('../src/main/google-api');
const { renderCallbackPage, isSafeHttpsUrl } = require('../src/main/google-auth');
const { evaluateDueReminders, evaluateSnoozedAlerts } = require('../src/main/reminders');
const { DemoDataManager } = require('../src/main/demo-data');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    console.error(`  FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log('Running gcal-desktop-widget self-tests...');

test('assets/icon.png exists and has valid PNG signature', () => {
  const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');
  assert.ok(fs.existsSync(iconPath), 'icon.png missing');
  const buf = fs.readFileSync(iconPath);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buf.length > 100, 'icon.png unexpectedly small');
  assert.ok(buf.subarray(0, 8).equals(sig), 'invalid PNG header signature');
});

test('parseCredentialsJson handles installed, web, and direct formats', () => {
  const installed = parseCredentialsJson(JSON.stringify({
    installed: {
      client_id: '123456-abc.apps.googleusercontent.com',
      client_secret: 'secret-xyz',
    },
  }));
  assert.strictEqual(installed.clientId, '123456-abc.apps.googleusercontent.com');
  assert.strictEqual(installed.clientSecret, 'secret-xyz');

  const web = parseCredentialsJson(JSON.stringify({
    web: {
      client_id: '987654-def.apps.googleusercontent.com',
      client_secret: 'web-secret',
    },
  }));
  assert.strictEqual(web.clientId, '987654-def.apps.googleusercontent.com');
  assert.strictEqual(web.clientSecret, 'web-secret');

  const direct = parseCredentialsJson(JSON.stringify({
    clientId: '555555-direct.apps.googleusercontent.com',
    clientSecret: '',
  }));
  assert.strictEqual(direct.clientId, '555555-direct.apps.googleusercontent.com');
  assert.strictEqual(direct.clientSecret, '');

  assert.throws(() => parseCredentialsJson('not json'));
  assert.throws(() => parseCredentialsJson(JSON.stringify({ hello: 'world' })));
});

test('local date parsing avoids UTC day-shift bugs for YYYY-MM-DD', () => {
  const ms = parseEventTimestampMs('2026-12-25', true);
  const d = new Date(ms);
  assert.strictEqual(d.getFullYear(), 2026);
  assert.strictEqual(d.getMonth(), 11);
  assert.strictEqual(d.getDate(), 25);
  assert.strictEqual(d.getHours(), 0);
  assert.strictEqual(d.getMinutes(), 0);

  assert.strictEqual(addDaysYYYYMMDD('2026-12-31', 1), '2027-01-01');
  assert.strictEqual(extractTimeTagFromNotes('Call bank [remind: 9:30] asap'), '09:30');
  assert.strictEqual(extractTimeTagFromNotes('No reminder tag here'), null);
});

test('evaluateDueReminders fires due events/tasks and deduplicates via notifiedKeys', () => {
  const eventStartMs = parseLocalDate('2026-12-20', '14:00');
  const events = [
    {
      id: 'evt-1',
      title: 'Team Sync',
      isAllDay: false,
      startIso: new Date(eventStartMs).toISOString(),
      endIso: new Date(eventStartMs + 30 * 60_000).toISOString(),
      reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }] },
      defaultReminders: [{ method: 'popup', minutes: 15 }],
    },
    {
      id: 'evt-all-day',
      title: 'Holiday',
      isAllDay: true,
      startIso: '2026-12-20',
      endIso: '2026-12-21',
      reminders: { useDefault: true },
    },
  ];

  const tasks = [
    {
      id: 'tsk-1',
      title: 'Send invoice',
      dueDate: '2026-12-20',
      reminderTime: '13:50',
      completed: false,
    },
    {
      id: 'tsk-done',
      title: 'Already done',
      dueDate: '2026-12-20',
      reminderTime: '13:50',
      completed: true,
    },
  ];

  const settings = {
    notificationsEnabled: true,
    notifyAtEventStart: true,
    defaultTaskReminderTime: '09:00',
  };

  // Exactly 10 min before event & at task time
  const nowMs = eventStartMs - 10 * 60_000;
  const firstAlerts = evaluateDueReminders({ events, tasks, settings, notifiedKeys: {}, nowMs });
  assert.strictEqual(firstAlerts.length, 2, `Expected 2 alerts, got ${firstAlerts.length}`);
  assert.ok(firstAlerts.some((a) => a.type === 'event' && a.title === 'Team Sync' && a.body === 'Starts in 10 min'));
  assert.ok(firstAlerts.some((a) => a.type === 'task' && a.title === 'Task Due: Send invoice'));

  // Mark notified -> should not fire again
  const notifiedKeys = {};
  for (const a of firstAlerts) notifiedKeys[a.key] = nowMs;
  const secondAlerts = evaluateDueReminders({ events, tasks, settings, notifiedKeys, nowMs });
  assert.strictEqual(secondAlerts.length, 0);

  // At event start time -> fires "Starting now"
  const startAlerts = evaluateDueReminders({ events, tasks, settings, notifiedKeys, nowMs: eventStartMs });
  assert.strictEqual(startAlerts.length, 1);
  assert.strictEqual(startAlerts[0].body, 'Starting now');
});

test('Store persists settings, clamps opacity, prunes old notifiedKeys, and round-trips auth', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gcal-widget-test-'));
  try {
    const store = new Store(tmpDir, { safeStorage: null });
    const oldTs = Date.now() - 10 * 24 * 60 * 60 * 1000;
    const recentTs = Date.now();
    store.saveSettings({
      opacity: 0.1,
      notifiedKeys: { old: oldTs, recent: recentTs },
    });
    const s = store.getSettings();
    assert.strictEqual(s.opacity, 0.35);
    assert.strictEqual(s.notifiedKeys.old, undefined);
    assert.strictEqual(s.notifiedKeys.recent, recentTs);

    store.saveAuth({ clientId: 'abc.apps.googleusercontent.com', email: 'test@example.com' });
    const storeReloaded = new Store(tmpDir, { safeStorage: null });
    assert.strictEqual(storeReloaded.getAuth().email, 'test@example.com');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('assets/icon.ico exists and has valid Windows ICO header', () => {
  const icoPath = path.join(__dirname, '..', 'assets', 'icon.ico');
  assert.ok(fs.existsSync(icoPath), 'icon.ico missing');
  const buf = fs.readFileSync(icoPath);
  const icoSig = Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
  assert.ok(buf.length > 100, 'icon.ico unexpectedly small');
  assert.ok(buf.subarray(0, 6).equals(icoSig), 'invalid ICO header signature');
});

test('evaluateSnoozedAlerts splits due and pending reminders accurately', () => {
  const nowMs = Date.now();
  const { due, pending } = evaluateSnoozedAlerts([
    { id: 's1', title: 'Past alert', fireAtMs: nowMs - 5_000 },
    { id: 's2', title: 'Future alert', fireAtMs: nowMs + 60_000 },
    { id: 's3', title: 'Exact alert', fireAtMs: nowMs },
  ], nowMs);
  assert.strictEqual(due.length, 2);
  assert.strictEqual(pending.length, 1);
  assert.strictEqual(pending[0].id, 's2');
});

test('DemoDataManager supports full task & event CRUD including updates', () => {
  const demo = new DemoDataManager();
  const initialEventCount = demo.getData().events.length;
  const initialTaskCount = demo.getData().tasks.length;

  const evt = demo.createEvent({ title: 'Demo Review', date: '2026-12-22', startTime: '15:00', endTime: '16:00' });
  assert.strictEqual(demo.getData().events.length, initialEventCount + 1);
  const updatedEvt = demo.updateEvent(evt.id, { title: 'Demo Review Updated', date: '2026-12-22', startTime: '16:00', endTime: '17:00', calendarId: 'demo-focus' });
  assert.strictEqual(updatedEvt.title, 'Demo Review Updated');
  assert.strictEqual(updatedEvt.calendarId, 'demo-focus');
  demo.deleteEvent(evt.id);
  assert.strictEqual(demo.getData().events.length, initialEventCount);

  const task = demo.createTask('@default', { title: 'Test Demo Task', dueDate: '2026-12-22', reminderTime: '12:00' });
  assert.strictEqual(demo.getData().tasks.length, initialTaskCount + 1);
  assert.strictEqual(task.completed, false);
  const updatedTask = demo.updateTask(task.id, { title: 'Test Demo Task Edited', taskListId: 'demo-personal', dueDate: '2026-12-23', reminderTime: '14:30' });
  assert.strictEqual(updatedTask.title, 'Test Demo Task Edited');
  assert.strictEqual(updatedTask.taskListId, 'demo-personal');
  assert.strictEqual(updatedTask.taskListTitle, 'Personal');
  assert.strictEqual(updatedTask.reminderTime, '14:30');
  demo.toggleTask(task.id, true);
  assert.strictEqual(demo.getData().tasks.find((t) => t.id === task.id).completed, true);
  demo.deleteTask(task.id);
  assert.strictEqual(demo.getData().tasks.length, initialTaskCount);
});

test('renderCallbackPage HTML-escapes XSS payloads in title, message, and highlight', () => {
  const html = renderCallbackPage({
    success: false,
    title: '<script>alert("t")</script>',
    highlight: '<img src=x onerror=alert("h")>',
    message: 'Google returned: <svg onload=alert(1)>',
  });
  assert.ok(!html.includes('<script>'), 'raw <script> leaked');
  assert.ok(!html.includes('<img src=x'), 'raw <img> leaked');
  assert.ok(!html.includes('<svg onload'), 'raw <svg> leaked');
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('&lt;img src=x'));
  assert.ok(html.includes('&lt;svg onload=alert(1)&gt;'));
});

test('Store.getAuthStatus never leaks tokens or clientSecret', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gcal-widget-sec-'));
  try {
    const store = new Store(tmpDir, { safeStorage: null });
    store.saveAuth({
      clientId: '1234567890-abcdef.apps.googleusercontent.com',
      clientSecret: 'super-secret-value',
      access_token: 'fake-access-token',
      refresh_token: 'fake-refresh-token',
      expiry_date: Date.now() + 3600_000,
      email: 'user@example.com',
    });
    const status = store.getAuthStatus();
    const serialized = JSON.stringify(status);
    assert.ok(!serialized.includes('super-secret-value'), 'clientSecret leaked');
    assert.ok(!serialized.includes('fake-access-token'), 'access_token leaked');
    assert.ok(!serialized.includes('fake-refresh-token'), 'refresh_token leaked');
    assert.strictEqual(status.hasClientSecret, true);
    assert.strictEqual(status.encryptionAvailable, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('isSafeHttpsUrl allows only valid https URLs', () => {
  assert.strictEqual(isSafeHttpsUrl('https://console.cloud.google.com/projectcreate'), true);
  assert.strictEqual(isSafeHttpsUrl('https://meet.google.com/abc-defg-hij'), true);
  assert.strictEqual(isSafeHttpsUrl('http://example.com'), false);
  assert.strictEqual(isSafeHttpsUrl('javascript:alert(1)'), false);
  assert.strictEqual(isSafeHttpsUrl('file:///C:/Windows/System32/calc.exe'), false);
  assert.strictEqual(isSafeHttpsUrl('https://'), false);
  assert.strictEqual(isSafeHttpsUrl(''), false);
  assert.strictEqual(isSafeHttpsUrl(null), false);
});

test('buildEventBody handles reminderMinutes -1 as calendar default', () => {
  const defaultBody = buildEventBody({
    title: 'Default Reminder Event',
    date: '2026-12-22',
    isAllDay: false,
    startTime: '10:00',
    endTime: '11:00',
    reminderMinutes: -1,
  });
  assert.deepStrictEqual(defaultBody.reminders, { useDefault: true });

  const customBody = buildEventBody({
    title: 'Custom Reminder Event',
    date: '2026-12-22',
    isAllDay: false,
    startTime: '10:00',
    endTime: '11:00',
    reminderMinutes: 30,
  });
  assert.deepStrictEqual(customBody.reminders, {
    useDefault: false,
    overrides: [{ method: 'popup', minutes: 30 }],
  });
});

test('parseCredentialsJson rejects oversized JSON files', () => {
  const huge = 'x'.repeat(70 * 1024);
  assert.throws(() => parseCredentialsJson(huge), /too large/i);
});

test('multi-day all-day event span excludes Google exclusive end date', () => {
  // Mirror getEventCoveredDateKeys exclusive end date logic from app.js
  const startMid = new Date(parseLocalDate('2026-12-20', '00:00'));
  const endMid = new Date(parseLocalDate('2026-12-23', '00:00'));
  endMid.setDate(endMid.getDate() - 1);
  const covered = [];
  const cursor = new Date(startMid);
  while (cursor.getTime() <= endMid.getTime()) {
    const y = cursor.getFullYear();
    const m = String(cursor.getMonth() + 1).padStart(2, '0');
    const d = String(cursor.getDate()).padStart(2, '0');
    covered.push(`${y}-${m}-${d}`);
    cursor.setDate(cursor.getDate() + 1);
  }
  assert.deepStrictEqual(covered, ['2026-12-20', '2026-12-21', '2026-12-22']);
  assert.ok(!covered.includes('2026-12-23'));
});

if (!process.exitCode) {
  console.log(`\nAll ${passed} self-tests passed!`);
}
