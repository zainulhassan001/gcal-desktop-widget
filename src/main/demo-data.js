const {
  formatLocalDateYYYYMMDD,
  addDaysYYYYMMDD,
  parseLocalDate,
  parseEventTimestampMs,
} = require('./google-api');

function isoInMinutes(offsetMinutes) {
  return new Date(Date.now() + offsetMinutes * 60_000).toISOString();
}

function isoAtLocalTime(dateStr, timeStr) {
  return new Date(parseLocalDate(dateStr, timeStr)).toISOString();
}

function createInitialDemoData() {
  const now = new Date();
  const todayStr = formatLocalDateYYYYMMDD(now);
  const tomorrowStr = addDaysYYYYMMDD(todayStr, 1);
  const twoDaysStr = addDaysYYYYMMDD(todayStr, 2);

  const calendars = [
    {
      id: 'primary',
      summary: 'Personal & Work',
      primary: true,
      backgroundColor: '#6366f1',
      accessRole: 'owner',
      defaultReminders: [{ method: 'popup', minutes: 10 }],
    },
    {
      id: 'demo-focus',
      summary: 'Focus Blocks',
      primary: false,
      backgroundColor: '#06b6d4',
      accessRole: 'owner',
      defaultReminders: [{ method: 'popup', minutes: 5 }],
    },
  ];

  const events = [
    {
      id: 'demo-evt-1',
      calendarId: 'primary',
      calendarSummary: 'Personal & Work',
      color: '#6366f1',
      title: 'Sprint Planning & Standup',
      description: 'Quick sync on priorities for the week.',
      location: 'Google Meet',
      htmlLink: 'https://calendar.google.com',
      meetLink: 'https://meet.google.com/new',
      isAllDay: false,
      startIso: isoInMinutes(25),
      endIso: isoInMinutes(55),
      reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }] },
      defaultReminders: [{ method: 'popup', minutes: 10 }],
      canEdit: true,
    },
    {
      id: 'demo-evt-2',
      calendarId: 'demo-focus',
      calendarSummary: 'Focus Blocks',
      color: '#06b6d4',
      title: 'Focus Block: Deep Work',
      description: 'Heads-down maker time — notifications muted.',
      location: 'Desk',
      htmlLink: 'https://calendar.google.com',
      meetLink: '',
      isAllDay: false,
      startIso: isoInMinutes(120),
      endIso: isoInMinutes(210),
      reminders: { useDefault: true },
      defaultReminders: [{ method: 'popup', minutes: 5 }],
      canEdit: true,
    },
    {
      id: 'demo-evt-3',
      calendarId: 'primary',
      calendarSummary: 'Personal & Work',
      color: '#6366f1',
      title: 'Design Review Sync',
      description: 'Walk through the updated dashboard layouts.',
      location: 'Conference Room B',
      htmlLink: 'https://calendar.google.com',
      meetLink: 'https://meet.google.com/new',
      isAllDay: false,
      startIso: isoAtLocalTime(tomorrowStr, '11:00'),
      endIso: isoAtLocalTime(tomorrowStr, '11:45'),
      reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] },
      defaultReminders: [{ method: 'popup', minutes: 10 }],
      canEdit: true,
    },
    {
      id: 'demo-evt-4',
      calendarId: 'primary',
      calendarSummary: 'Personal & Work',
      color: '#10b981',
      title: 'Project Milestone Check-in',
      description: 'All-day reminder for upcoming milestone deadline.',
      location: '',
      htmlLink: 'https://calendar.google.com',
      meetLink: '',
      isAllDay: true,
      startIso: twoDaysStr,
      endIso: addDaysYYYYMMDD(twoDaysStr, 1),
      reminders: { useDefault: true },
      defaultReminders: [{ method: 'popup', minutes: 10 }],
      canEdit: true,
    },
  ];

  const taskLists = [
    { id: '@default', title: 'My Tasks' },
    { id: 'demo-personal', title: 'Personal' },
  ];

  const tasks = [
    {
      id: 'demo-tsk-1',
      taskListId: '@default',
      taskListTitle: 'My Tasks',
      title: 'Review weekly goals & priorities',
      notes: 'Double check deadlines for upcoming week.',
      dueDate: todayStr,
      reminderTime: '09:00',
      completed: false,
      completedAt: null,
      position: '00001',
    },
    {
      id: 'demo-tsk-2',
      taskListId: '@default',
      taskListTitle: 'My Tasks',
      title: 'Submit project report',
      notes: 'Send final PDF summary before evening.',
      dueDate: todayStr,
      reminderTime: '17:00',
      completed: false,
      completedAt: null,
      position: '00002',
    },
    {
      id: 'demo-tsk-3',
      taskListId: 'demo-personal',
      taskListTitle: 'Personal',
      title: 'Pay electricity bill',
      notes: '',
      dueDate: tomorrowStr,
      reminderTime: '10:30',
      completed: false,
      completedAt: null,
      position: '00003',
    },
    {
      id: 'demo-tsk-4',
      taskListId: '@default',
      taskListTitle: 'My Tasks',
      title: 'Backup desktop project files',
      notes: '',
      dueDate: todayStr,
      reminderTime: null,
      completed: true,
      completedAt: new Date().toISOString(),
      position: '00004',
    },
  ];

  return {
    lastSyncedAt: new Date().toISOString(),
    calendars,
    events: sortEvents(events),
    taskLists,
    tasks,
  };
}

function sortEvents(events) {
  return [...events].sort((a, b) => {
    const tA = parseEventTimestampMs(a.startIso, a.isAllDay);
    const tB = parseEventTimestampMs(b.startIso, b.isAllDay);
    if (tA !== tB) return tA - tB;
    if (a.isAllDay !== b.isAllDay) return a.isAllDay ? -1 : 1;
    return a.title.localeCompare(b.title);
  });
}

class DemoDataManager {
  constructor(initialData = null) {
    this.data = initialData || createInitialDemoData();
    this.seq = 100;
  }

  getData() {
    return {
      ...this.data,
      lastSyncedAt: this.data.lastSyncedAt || new Date().toISOString(),
    };
  }

  refresh() {
    this.data.lastSyncedAt = new Date().toISOString();
    return this.getData();
  }

  createEvent(payload) {
    const title = String(payload.title || '').trim();
    if (!title) throw new Error('Event title is required.');
    const date = payload.date || formatLocalDateYYYYMMDD(new Date());
    const calendar = this.data.calendars.find((c) => c.id === payload.calendarId) || this.data.calendars[0];

    let startIso;
    let endIso;
    if (payload.isAllDay) {
      startIso = date;
      endIso = addDaysYYYYMMDD(date, 1);
    } else {
      const startMs = parseLocalDate(date, payload.startTime || '09:00');
      let endMs = payload.endTime ? parseLocalDate(date, payload.endTime) : startMs + 60 * 60_000;
      if (!Number.isFinite(endMs) || endMs <= startMs) endMs = startMs + 60 * 60_000;
      startIso = new Date(startMs).toISOString();
      endIso = new Date(endMs).toISOString();
    }

    const evt = {
      id: `demo-evt-${++this.seq}`,
      calendarId: calendar.id,
      calendarSummary: calendar.summary,
      color: calendar.backgroundColor || '#6366f1',
      title,
      description: payload.description || '',
      location: payload.location || '',
      htmlLink: 'https://calendar.google.com',
      meetLink: '',
      isAllDay: Boolean(payload.isAllDay),
      startIso,
      endIso,
      reminders: typeof payload.reminderMinutes === 'number' && payload.reminderMinutes >= 0
        ? { useDefault: false, overrides: [{ method: 'popup', minutes: payload.reminderMinutes }] }
        : { useDefault: true },
      defaultReminders: calendar.defaultReminders || [{ method: 'popup', minutes: 10 }],
      canEdit: true,
    };

    this.data.events = sortEvents([...this.data.events, evt]);
    this.data.lastSyncedAt = new Date().toISOString();
    return evt;
  }

  updateEvent(eventId, payload) {
    const idx = this.data.events.findIndex((e) => e.id === eventId);
    if (idx === -1) throw new Error('Event not found.');
    const existing = this.data.events[idx];
    const title = String(payload.title || '').trim();
    if (!title) throw new Error('Event title is required.');
    const date = payload.date || formatLocalDateYYYYMMDD(new Date());
    const calendar = this.data.calendars.find((c) => c.id === payload.calendarId) || this.data.calendars[0];

    let startIso;
    let endIso;
    if (payload.isAllDay) {
      startIso = date;
      endIso = addDaysYYYYMMDD(date, 1);
    } else {
      const startMs = parseLocalDate(date, payload.startTime || '09:00');
      let endMs = payload.endTime ? parseLocalDate(date, payload.endTime) : startMs + 60 * 60_000;
      if (!Number.isFinite(endMs) || endMs <= startMs) endMs = startMs + 60 * 60_000;
      startIso = new Date(startMs).toISOString();
      endIso = new Date(endMs).toISOString();
    }

    const updated = {
      ...existing,
      calendarId: calendar.id,
      calendarSummary: calendar.summary,
      color: calendar.backgroundColor || existing.color,
      title,
      description: payload.description !== undefined ? payload.description : existing.description,
      location: payload.location !== undefined ? payload.location : existing.location,
      isAllDay: Boolean(payload.isAllDay),
      startIso,
      endIso,
      reminders: typeof payload.reminderMinutes === 'number' && payload.reminderMinutes >= 0
        ? { useDefault: false, overrides: [{ method: 'popup', minutes: payload.reminderMinutes }] }
        : existing.reminders,
    };

    const next = [...this.data.events];
    next[idx] = updated;
    this.data.events = sortEvents(next);
    this.data.lastSyncedAt = new Date().toISOString();
    return updated;
  }

  deleteEvent(eventId) {
    this.data.events = this.data.events.filter((e) => e.id !== eventId);
    this.data.lastSyncedAt = new Date().toISOString();
  }

  createTask(taskListId, { title, notes, dueDate, reminderTime }) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) throw new Error('Task title is required.');
    const resolvedList = this.data.taskLists.find((l) => l.id === taskListId) || this.data.taskLists[0];
    const task = {
      id: `demo-tsk-${++this.seq}`,
      taskListId: resolvedList.id,
      taskListTitle: resolvedList.title,
      title: cleanTitle,
      notes: notes || '',
      dueDate: dueDate || null,
      reminderTime: reminderTime || null,
      completed: false,
      completedAt: null,
      position: String(this.seq).padStart(5, '0'),
    };
    this.data.tasks = [task, ...this.data.tasks];
    this.data.lastSyncedAt = new Date().toISOString();
    return task;
  }

  updateTask(taskId, { title, notes, dueDate, reminderTime, taskListId }) {
    const found = this.data.tasks.find((t) => t.id === taskId);
    if (!found) throw new Error('Task not found.');
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) throw new Error('Task title is required.');
    const resolvedList = taskListId
      ? this.data.taskLists.find((l) => l.id === taskListId)
      : this.data.taskLists.find((l) => l.id === found.taskListId);

    found.title = cleanTitle;
    found.notes = notes !== undefined ? notes : found.notes;
    found.dueDate = dueDate !== undefined ? (dueDate || null) : found.dueDate;
    found.reminderTime = reminderTime !== undefined ? (reminderTime || null) : found.reminderTime;
    if (resolvedList) {
      found.taskListId = resolvedList.id;
      found.taskListTitle = resolvedList.title;
    }
    this.data.lastSyncedAt = new Date().toISOString();
    return found;
  }

  toggleTask(taskId, completed) {
    const found = this.data.tasks.find((t) => t.id === taskId);
    if (!found) throw new Error('Task not found.');
    found.completed = Boolean(completed);
    found.completedAt = found.completed ? new Date().toISOString() : null;
    this.data.lastSyncedAt = new Date().toISOString();
    return found;
  }

  deleteTask(taskId) {
    this.data.tasks = this.data.tasks.filter((t) => t.id !== taskId);
    this.data.lastSyncedAt = new Date().toISOString();
  }
}

module.exports = {
  createInitialDemoData,
  DemoDataManager,
};
