const CALENDAR_BASE = 'https://www.googleapis.com/calendar/v3';
const TASKS_BASE = 'https://tasks.googleapis.com/tasks/v1';

/**
 * Parses a YYYY-MM-DD date string strictly in the user's LOCAL timezone (no UTC shift).
 */
function parseLocalDate(dateStr, timeStr = '00:00') {
  if (!dateStr || typeof dateStr !== 'string') return NaN;
  const dateParts = dateStr.slice(0, 10).split('-').map(Number);
  if (dateParts.length !== 3 || dateParts.some((n) => !Number.isFinite(n))) return NaN;
  const [y, m, d] = dateParts;

  let hh = 0;
  let mm = 0;
  if (timeStr && typeof timeStr === 'string') {
    const tParts = timeStr.split(':').map(Number);
    if (Number.isFinite(tParts[0])) hh = tParts[0];
    if (Number.isFinite(tParts[1])) mm = tParts[1];
  }
  return new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
}

/**
 * Parses an event start/end string:
 * - Date-only (YYYY-MM-DD) -> local midnight timestamp
 * - Full ISO datetime -> standard timestamp
 */
function parseEventTimestampMs(isoStr, isAllDay = false) {
  if (!isoStr || typeof isoStr !== 'string') return NaN;
  if (isAllDay || /^\d{4}-\d{2}-\d{2}$/.test(isoStr)) {
    return parseLocalDate(isoStr, '00:00');
  }
  return Date.parse(isoStr);
}

function formatLocalDateYYYYMMDD(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysYYYYMMDD(dateStr, days) {
  const baseMs = parseLocalDate(dateStr, '12:00'); // noon avoids DST edge shifts
  const d = new Date(baseMs);
  d.setDate(d.getDate() + days);
  return formatLocalDateYYYYMMDD(d);
}

function extractConferenceUri(conferenceData) {
  const entries = conferenceData?.entryPoints;
  if (!Array.isArray(entries)) return '';
  const video = entries.find((e) => e.entryPointType === 'video' && e.uri);
  return video ? video.uri : '';
}

function extractTimeTagFromNotes(notes) {
  if (!notes || typeof notes !== 'string') return null;
  const match = notes.match(/\[remind:\s*(\d{1,2}:\d{2})\s*\]/i);
  if (!match) return null;
  const [h, m] = match[1].split(':').map(Number);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

async function apiFetch(url, options = {}, accessToken) {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers || {}),
  };

  const res = await fetch(url, { ...options, headers });
  if (res.status === 204) return null;

  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    const msg = json?.error?.message || json?.error_description || text || `Google API error (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return json;
}

async function listCalendars(accessToken) {
  const data = await apiFetch(`${CALENDAR_BASE}/users/me/calendarList?maxResults=100`, {}, accessToken);
  const items = Array.isArray(data?.items) ? data.items : [];
  return items.map((cal) => ({
    id: cal.id,
    summary: cal.summaryOverride || cal.summary || 'Calendar',
    primary: Boolean(cal.primary),
    backgroundColor: cal.backgroundColor || '#6366f1',
    accessRole: cal.accessRole || 'reader',
    defaultReminders: Array.isArray(cal.defaultReminders) ? cal.defaultReminders : [{ method: 'popup', minutes: 10 }],
  }));
}

async function listEvents(accessToken, calendarIds, calendarMap = new Map()) {
  const now = new Date();
  const timeMin = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7, 0, 0, 0, 0).toISOString();
  const timeMaxDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 45, 23, 59, 59, 999);
  const timeMax = timeMaxDate.toISOString();

  const ids = (Array.isArray(calendarIds) && calendarIds.length > 0) ? calendarIds : ['primary'];
  const allEvents = [];

  await Promise.all(
    ids.map(async (calId) => {
      try {
        const params = new URLSearchParams({
          timeMin,
          timeMax,
          singleEvents: 'true',
          orderBy: 'startTime',
          maxResults: '250',
        });
        const data = await apiFetch(
          `${CALENDAR_BASE}/calendars/${encodeURIComponent(calId)}/events?${params.toString()}`,
          {},
          accessToken
        );
        const cal = calendarMap.get(calId) || {
          id: calId,
          summary: calId === 'primary' ? 'Primary' : calId,
          backgroundColor: '#6366f1',
          accessRole: 'owner',
          defaultReminders: [{ method: 'popup', minutes: 10 }],
        };
        const items = Array.isArray(data?.items) ? data.items : [];
        for (const item of items) {
          if (item.status === 'cancelled') continue;
          const isAllDay = Boolean(item.start?.date && !item.start?.dateTime);
          const startIso = item.start?.dateTime || item.start?.date;
          const endIso = item.end?.dateTime || item.end?.date;
          if (!startIso) continue;
          allEvents.push({
            id: item.id,
            calendarId: calId,
            calendarSummary: cal.summary,
            color: cal.backgroundColor || '#6366f1',
            title: item.summary || '(No title)',
            description: item.description || '',
            location: item.location || '',
            htmlLink: item.htmlLink || '',
            meetLink: item.hangoutLink || extractConferenceUri(item.conferenceData) || '',
            isAllDay,
            startIso,
            endIso: endIso || startIso,
            reminders: item.reminders || { useDefault: true },
            defaultReminders: cal.defaultReminders || [{ method: 'popup', minutes: 10 }],
            canEdit: cal.accessRole === 'owner' || cal.accessRole === 'writer',
          });
        }
      } catch (err) {
        // Ignore single inaccessible secondary calendar, rethrow auth errors
        if (err.status === 401) throw err;
      }
    })
  );

  allEvents.sort((a, b) => {
    const tA = parseEventTimestampMs(a.startIso, a.isAllDay);
    const tB = parseEventTimestampMs(b.startIso, b.isAllDay);
    if (tA !== tB) return tA - tB;
    if (a.isAllDay !== b.isAllDay) return a.isAllDay ? -1 : 1;
    return a.title.localeCompare(b.title);
  });

  return allEvents;
}

function buildEventBody(payload) {
  const title = String(payload.title || '').trim();
  if (!title) throw new Error('Event title is required.');
  const date = payload.date || formatLocalDateYYYYMMDD(new Date());

  const body = {
    summary: title,
    description: payload.description || '',
    location: payload.location || '',
  };

  if (payload.isAllDay) {
    body.start = { date };
    body.end = { date: addDaysYYYYMMDD(date, 1) };
  } else {
    const startTime = payload.startTime || '09:00';
    const startMs = parseLocalDate(date, startTime);
    let endMs;
    if (payload.endTime) {
      endMs = parseLocalDate(date, payload.endTime);
      if (!Number.isFinite(endMs) || endMs <= startMs) {
        endMs = startMs + 60 * 60_000;
      }
    } else {
      endMs = startMs + 60 * 60_000;
    }
    body.start = { dateTime: new Date(startMs).toISOString() };
    body.end = { dateTime: new Date(endMs).toISOString() };
  }

  if (payload.reminderMinutes === -1) {
    body.reminders = { useDefault: true };
  } else if (typeof payload.reminderMinutes === 'number' && payload.reminderMinutes >= 0) {
    body.reminders = {
      useDefault: false,
      overrides: [{ method: 'popup', minutes: payload.reminderMinutes }],
    };
  }
  return body;
}

async function createEvent(accessToken, payload) {
  const calendarId = payload.calendarId || 'primary';
  const body = buildEventBody(payload);
  return apiFetch(
    `${CALENDAR_BASE}/calendars/${encodeURIComponent(calendarId)}/events`,
    { method: 'POST', body: JSON.stringify(body) },
    accessToken
  );
}

async function updateEvent(accessToken, calendarId, eventId, payload) {
  const sourceCalId = payload.previousCalendarId || calendarId || 'primary';
  const targetCalId = calendarId || sourceCalId;
  const body = buildEventBody(payload);
  const patched = await apiFetch(
    `${CALENDAR_BASE}/calendars/${encodeURIComponent(sourceCalId)}/events/${encodeURIComponent(eventId)}`,
    { method: 'PATCH', body: JSON.stringify(body) },
    accessToken
  );
  if (sourceCalId !== targetCalId) {
    return apiFetch(
      `${CALENDAR_BASE}/calendars/${encodeURIComponent(sourceCalId)}/events/${encodeURIComponent(eventId)}/move?destination=${encodeURIComponent(targetCalId)}`,
      { method: 'POST' },
      accessToken
    );
  }
  return patched;
}

async function deleteEvent(accessToken, calendarId, eventId) {
  return apiFetch(
    `${CALENDAR_BASE}/calendars/${encodeURIComponent(calendarId || 'primary')}/events/${encodeURIComponent(eventId)}`,
    { method: 'DELETE' },
    accessToken
  );
}

async function listTaskLists(accessToken) {
  const data = await apiFetch(`${TASKS_BASE}/users/@me/lists?maxResults=50`, {}, accessToken);
  const items = Array.isArray(data?.items) ? data.items : [];
  return items.map((list) => ({
    id: list.id,
    title: list.title || 'My Tasks',
  }));
}

async function listTasks(accessToken, taskListId = '@default', taskReminderTimes = {}, taskListTitle = '') {
  const params = new URLSearchParams({
    showCompleted: 'true',
    showHidden: 'true',
    maxResults: '100',
  });
  const data = await apiFetch(
    `${TASKS_BASE}/lists/${encodeURIComponent(taskListId)}/tasks?${params.toString()}`,
    {},
    accessToken
  );
  const items = Array.isArray(data?.items) ? data.items : [];
  const tasks = [];
  for (const item of items) {
    if (item.deleted) continue;
    const title = String(item.title || '').trim();
    if (!title) continue;
    const dueDate = item.due ? String(item.due).slice(0, 10) : null;
    const reminderTime = taskReminderTimes[item.id] || extractTimeTagFromNotes(item.notes) || null;
    tasks.push({
      id: item.id,
      taskListId,
      taskListTitle: taskListTitle || '',
      title,
      notes: item.notes || '',
      dueDate,
      reminderTime,
      completed: item.status === 'completed',
      completedAt: item.completed || null,
      position: item.position || '',
    });
  }
  return tasks;
}

async function listAllTasks(accessToken, taskLists = [], taskReminderTimes = {}) {
  const lists = Array.isArray(taskLists) && taskLists.length > 0
    ? taskLists
    : [{ id: '@default', title: 'My Tasks' }];

  const batches = await Promise.all(
    lists.map(async (list) => {
      try {
        return await listTasks(accessToken, list.id, taskReminderTimes, list.title);
      } catch (err) {
        if (err.status === 401) throw err;
        return [];
      }
    })
  );
  return batches.flat();
}

async function createTask(accessToken, taskListId = '@default', { title, notes, dueDate }) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) throw new Error('Task title is required.');
  const body = {
    title: cleanTitle,
    notes: notes || '',
  };
  if (dueDate) {
    body.due = `${dueDate.slice(0, 10)}T00:00:00.000Z`;
  }
  return apiFetch(
    `${TASKS_BASE}/lists/${encodeURIComponent(taskListId)}/tasks`,
    { method: 'POST', body: JSON.stringify(body) },
    accessToken
  );
}

async function updateTask(accessToken, taskListId = '@default', taskId, { title, notes, dueDate }) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) throw new Error('Task title is required.');
  const body = {
    title: cleanTitle,
    notes: notes || '',
    due: dueDate ? `${dueDate.slice(0, 10)}T00:00:00.000Z` : null,
  };
  return apiFetch(
    `${TASKS_BASE}/lists/${encodeURIComponent(taskListId)}/tasks/${encodeURIComponent(taskId)}`,
    { method: 'PATCH', body: JSON.stringify(body) },
    accessToken
  );
}

async function toggleTask(accessToken, taskListId = '@default', taskId, completed) {
  const body = completed
    ? { status: 'completed', completed: new Date().toISOString() }
    : { status: 'needsAction', completed: null };
  return apiFetch(
    `${TASKS_BASE}/lists/${encodeURIComponent(taskListId)}/tasks/${encodeURIComponent(taskId)}`,
    { method: 'PATCH', body: JSON.stringify(body) },
    accessToken
  );
}

async function deleteTask(accessToken, taskListId = '@default', taskId) {
  return apiFetch(
    `${TASKS_BASE}/lists/${encodeURIComponent(taskListId)}/tasks/${encodeURIComponent(taskId)}`,
    { method: 'DELETE' },
    accessToken
  );
}

module.exports = {
  parseLocalDate,
  parseEventTimestampMs,
  formatLocalDateYYYYMMDD,
  addDaysYYYYMMDD,
  extractTimeTagFromNotes,
  buildEventBody,
  listCalendars,
  listEvents,
  createEvent,
  updateEvent,
  deleteEvent,
  listTaskLists,
  listTasks,
  listAllTasks,
  createTask,
  updateTask,
  toggleTask,
  deleteTask,
};
