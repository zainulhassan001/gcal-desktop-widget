const { parseLocalDate, parseEventTimestampMs } = require('./google-api');

const GRACE_WINDOW_MS = 15 * 60 * 1000;

function formatFriendlyTime(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return '9:00 AM';
  const [hRaw, mRaw] = timeStr.split(':').map(Number);
  if (!Number.isFinite(hRaw) || !Number.isFinite(mRaw)) return timeStr;
  const suffix = hRaw >= 12 ? 'PM' : 'AM';
  const h12 = hRaw % 12 === 0 ? 12 : hRaw % 12;
  return `${h12}:${String(mRaw).padStart(2, '0')} ${suffix}`;
}

/**
 * Pure deterministic function that evaluates which event & task reminders should fire at `nowMs`.
 */
function evaluateDueReminders({ events = [], tasks = [], settings = {}, notifiedKeys = {}, nowMs = Date.now() }) {
  if (!settings.notificationsEnabled) return [];

  const alerts = [];
  const notifyAtEventStart = settings.notifyAtEventStart !== false;
  const defaultTaskTime = settings.defaultTaskReminderTime || '09:00';

  for (const event of events) {
    if (!event || !event.startIso) continue;

    let startMs;
    let endMs;
    let popupOffsets = [];

    if (event.isAllDay) {
      // Skip all-day midnight spam; only fire if explicit popup overrides exist (anchored to 09:00 local)
      const explicitOverrides = event.reminders?.useDefault === false && Array.isArray(event.reminders?.overrides)
        ? event.reminders.overrides.filter((o) => o && o.method === 'popup' && Number.isFinite(o.minutes))
        : [];
      if (explicitOverrides.length === 0) continue;
      startMs = parseLocalDate(event.startIso, '09:00');
      endMs = startMs + 60 * 60_000;
      popupOffsets = explicitOverrides.map((o) => o.minutes);
    } else {
      startMs = parseEventTimestampMs(event.startIso, false);
      endMs = event.endIso ? parseEventTimestampMs(event.endIso, false) : startMs + 60 * 60_000;
      if (!Number.isFinite(startMs) || (Number.isFinite(endMs) && nowMs > endMs)) continue;

      if (event.reminders?.useDefault === false) {
        const overrides = Array.isArray(event.reminders.overrides) ? event.reminders.overrides : [];
        popupOffsets = overrides
          .filter((o) => o && o.method === 'popup' && Number.isFinite(o.minutes))
          .map((o) => o.minutes);
      } else {
        const defaults = Array.isArray(event.defaultReminders) ? event.defaultReminders : [];
        popupOffsets = defaults
          .filter((o) => o && o.method === 'popup' && Number.isFinite(o.minutes))
          .map((o) => o.minutes);
        if (popupOffsets.length === 0) {
          popupOffsets = [10];
        }
      }

      if (notifyAtEventStart) {
        popupOffsets.push(0);
      }
    }

    const uniqueOffsets = [...new Set(popupOffsets.filter((m) => m >= 0))];
    for (const m of uniqueOffsets) {
      const fireAt = startMs - m * 60_000;
      const key = `evt:${event.id}:${event.startIso}:${m}`;
      if (notifiedKeys[key]) continue;
      if (nowMs >= fireAt && nowMs - fireAt <= GRACE_WINDOW_MS) {
        const body = m === 0
          ? 'Starting now'
          : m >= 60 && m % 60 === 0
            ? `Starts in ${m / 60} hour${m / 60 > 1 ? 's' : ''}`
            : `Starts in ${m} min`;
        alerts.push({
          key,
          type: 'event',
          title: event.title || 'Calendar Event',
          body,
          item: event,
        });
      }
    }
  }

  for (const task of tasks) {
    if (!task || task.completed || !task.dueDate) continue;
    const timeStr = task.reminderTime || defaultTaskTime;
    const fireAt = parseLocalDate(task.dueDate, timeStr);
    if (!Number.isFinite(fireAt)) continue;

    const key = `tsk:${task.id}:${task.dueDate}:${timeStr}`;
    if (notifiedKeys[key]) continue;
    if (nowMs >= fireAt && nowMs - fireAt <= GRACE_WINDOW_MS) {
      alerts.push({
        key,
        type: 'task',
        title: `Task Due: ${task.title}`,
        body: `Scheduled for ${formatFriendlyTime(timeStr)}`,
        item: task,
      });
    }
  }

  return alerts;
}

/**
 * Splits snoozed alerts into those due now vs still pending.
 */
function evaluateSnoozedAlerts(snoozedAlerts = [], nowMs = Date.now()) {
  const due = [];
  const pending = [];
  for (const item of Array.isArray(snoozedAlerts) ? snoozedAlerts : []) {
    if (!item || !Number.isFinite(Number(item.fireAtMs))) continue;
    if (nowMs >= Number(item.fireAtMs)) {
      due.push(item);
    } else {
      pending.push(item);
    }
  }
  return { due, pending };
}

module.exports = {
  GRACE_WINDOW_MS,
  formatFriendlyTime,
  evaluateDueReminders,
  evaluateSnoozedAlerts,
};
