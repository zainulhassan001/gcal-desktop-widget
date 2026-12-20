(() => {
  const api = window.widgetAPI;

  let appState = null;
  let activeTab = 'all';
  let completedOpen = false;
  let wizardVisible = false;
  let bannerTimeout = null;
  let searchOpen = false;
  let searchQuery = '';

  // Mini calendar state
  const initNow = new Date();
  let calViewYear = initNow.getFullYear();
  let calViewMonth = initNow.getMonth();
  let selectedCalendarDate = null; // 'YYYY-MM-DD' or null (show all upcoming)

  // Quick-add / Edit state
  let editingEvent = null; // { eventId, calendarId }
  let editingTask = null;  // { taskId, previousTaskListId }

  const $ = (id) => document.getElementById(id);

  // Elements
  const liveDate = $('liveDate');
  const liveTime = $('liveTime');
  const statusDot = $('statusDot');
  const statusText = $('statusText');
  const searchToggleBtn = $('searchToggleBtn');
  const searchBar = $('searchBar');
  const searchInput = $('searchInput');
  const searchClearBtn = $('searchClearBtn');
  const syncBtn = $('syncBtn');
  const pinBtn = $('pinBtn');
  const addBtn = $('addBtn');
  const compactBtn = $('compactBtn');
  const compactIcon = $('compactIcon');
  const compactBar = $('compactBar');
  const settingsBtn = $('settingsBtn');
  const hideBtn = $('hideBtn');

  const banner = $('banner');
  const bannerText = $('bannerText');
  const bannerActions = $('bannerActions');
  const bannerClose = $('bannerClose');

  const setupView = $('setupView');
  const wizardPanel = $('wizardPanel');
  const setupHero = document.querySelector('.setup-hero');
  const mainView = $('mainView');
  const demoBar = $('demoBar');
  const expiredBar = $('expiredBar');

  const dropzone = $('dropzone');
  const credsFileInput = $('credsFileInput');
  const googleSignInBtn = $('googleSignInBtn');
  const cancelSignInBtn = $('cancelSignInBtn');

  const addDrawer = $('addDrawer');
  const settingsDrawer = $('settingsDrawer');

  // --- Utilities ---
  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function sanitizeHexColor(color, fallback = '#6366f1') {
    const val = String(color || '').trim();
    return /^#[0-9a-fA-F]{3,8}$/.test(val) ? val : fallback;
  }

  function getEventCoveredDateKeys(evt) {
    const start = eventStartDate(evt);
    const startMid = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0, 0);
    const end = eventEndDate(evt);
    let lastMid;
    if (evt.isAllDay) {
      // Google Calendar all-day end.date is exclusive
      const endMid = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 0, 0, 0, 0);
      endMid.setDate(endMid.getDate() - 1);
      lastMid = endMid.getTime() >= startMid.getTime() ? endMid : startMid;
    } else if (end.getTime() > start.getTime()) {
      const inclusiveEnd = new Date(end.getTime() - 1);
      lastMid = new Date(inclusiveEnd.getFullYear(), inclusiveEnd.getMonth(), inclusiveEnd.getDate(), 0, 0, 0, 0);
    } else {
      lastMid = startMid;
    }
    const keys = [];
    const cursor = new Date(startMid);
    for (let i = 0; i < 60 && cursor.getTime() <= lastMid.getTime(); i++) {
      keys.push(localDateKey(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
    return keys;
  }

  function localDateKey(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function parseLocalMidnight(dateStr) {
    const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
    return new Date(y, m - 1, d, 0, 0, 0, 0);
  }

  function toHHMM(dateObj) {
    return `${String(dateObj.getHours()).padStart(2, '0')}:${String(dateObj.getMinutes()).padStart(2, '0')}`;
  }

  function eventStartDate(evt) {
    if (evt.isAllDay || /^\d{4}-\d{2}-\d{2}$/.test(evt.startIso)) {
      return parseLocalMidnight(evt.startIso);
    }
    return new Date(evt.startIso);
  }

  function eventEndDate(evt) {
    if (evt.isAllDay || /^\d{4}-\d{2}-\d{2}$/.test(evt.endIso)) {
      return parseLocalMidnight(evt.endIso);
    }
    return new Date(evt.endIso);
  }

  function formatTime(dateObj) {
    return dateObj.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function formatHHMMFriendly(timeStr) {
    if (!timeStr) return '';
    const [h, m] = timeStr.split(':').map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return timeStr;
    const suffix = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
  }

  function formatDayLabel(dateKey) {
    const todayKey = localDateKey(new Date());
    const tom = new Date();
    tom.setDate(tom.getDate() + 1);
    const tomorrowKey = localDateKey(tom);
    if (dateKey === todayKey) return 'Today';
    if (dateKey === tomorrowKey) return 'Tomorrow';
    const d = parseLocalMidnight(dateKey);
    return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  }

  function formatCountdown(targetMs) {
    const diffMs = targetMs - Date.now();
    if (diffMs <= 0) return 'Now';
    const mins = Math.ceil(diffMs / 60_000);
    if (mins < 60) return `in ${mins}m`;
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    if (hrs < 24) return rem > 0 ? `in ${hrs}h ${rem}m` : `in ${hrs}h`;
    const days = Math.floor(hrs / 24);
    return `in ${days}d`;
  }

  function formatRelativeSynced(iso) {
    if (!iso) return 'Not synced yet';
    const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
    if (diffSec < 10) return 'Synced just now';
    if (diffSec < 60) return `Synced ${diffSec}s ago`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `Synced ${mins}m ago`;
    return `Synced ${new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  }

  function showBanner(message, type = 'info', durationMs = 4500, actions = null) {
    clearTimeout(bannerTimeout);
    bannerText.textContent = message;
    banner.className = `banner ${type}`;
    bannerActions.innerHTML = '';

    if (Array.isArray(actions) && actions.length > 0) {
      bannerActions.classList.remove('hidden');
      for (const act of actions) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `banner-pill-btn ${act.variant || ''}`;
        btn.textContent = act.label;
        btn.onclick = () => {
          banner.classList.add('hidden');
          act.onClick();
        };
        bannerActions.appendChild(btn);
      }
    } else {
      bannerActions.classList.add('hidden');
    }

    if (durationMs > 0) {
      bannerTimeout = setTimeout(() => banner.classList.add('hidden'), durationMs);
    }
  }

  function matchesSearch(textParts) {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return textParts.some((p) => String(p || '').toLowerCase().includes(q));
  }

  function updateClock() {
    const now = new Date();
    liveDate.textContent = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    liveTime.textContent = formatTime(now);
    if (appState?.data?.lastSyncedAt) {
      $('lastSyncedLabel').textContent = appState.settings.demoMode
        ? 'Demo Mode · Sample data'
        : formatRelativeSynced(appState.data.lastSyncedAt);
    }
    document.querySelectorAll('[data-countdown-ms]').forEach((cd) => {
      cd.textContent = formatCountdown(Number(cd.getAttribute('data-countdown-ms')));
    });
  }

  function applyAppearance(settings) {
    const opacity = Number(settings?.opacity ?? 0.84);
    const theme = settings?.theme || 'midnight';
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.style.setProperty('--glass-opacity', String(opacity));
    const onTop = Boolean(settings?.alwaysOnTop);
    pinBtn.classList.toggle('active', onTop);
    pinBtn.title = onTop
      ? 'Always on Top (click to pin to desktop)'
      : 'Desktop-Pinned (click for Always on Top)';
    const isCompact = Boolean(settings?.compactMode);
    compactBtn.title = isCompact ? 'Expand widget' : 'Collapse to compact shade mode';
    compactIcon.innerHTML = isCompact
      ? '<path d="m6 9 6 6 6-6" />'
      : '<path d="m18 15-6-6-6 6" />';
    $('footerHint').textContent = settings?.lockPosition
      ? 'Position Locked'
      : onTop
        ? 'Always on Top'
        : 'Desktop-Pinned';
  }

  // --- Render Helpers ---
  function renderEventCard(evt, { showDay = false } = {}) {
    const start = eventStartDate(evt);
    const end = eventEndDate(evt);
    const timeLabel = evt.isAllDay
      ? 'All day'
      : `${formatTime(start)} – ${formatTime(end)}`;
    const dayPrefix = showDay ? `${formatDayLabel(localDateKey(start))} · ` : '';

    return `
      <div class="event-card" data-event-id="${escapeHtml(evt.id)}" data-cal-id="${escapeHtml(evt.calendarId)}">
        <div class="event-accent" style="background:${sanitizeHexColor(evt.color)}"></div>
        <div class="event-body">
          <div class="event-title">${escapeHtml(evt.title)}</div>
          <div class="event-meta">
            <span>${escapeHtml(dayPrefix + timeLabel)}</span>
            ${evt.location ? `<span>· ${escapeHtml(evt.location)}</span>` : ''}
          </div>
          ${evt.meetLink ? `<div style="margin-top:5px"><button class="btn-join" data-open-url="${escapeHtml(evt.meetLink)}">Join Meet ↗</button></div>` : ''}
        </div>
        <div class="item-actions">
          ${evt.canEdit ? `<button class="mini-btn" title="Edit event" data-edit-event="${escapeHtml(evt.id)}" data-cal-id="${escapeHtml(evt.calendarId)}">✎</button>` : ''}
          ${evt.htmlLink ? `<button class="mini-btn" title="Open in Google Calendar" data-open-url="${escapeHtml(evt.htmlLink)}">↗</button>` : ''}
          ${evt.canEdit ? `<button class="mini-btn danger" title="Delete event" data-delete-event="${escapeHtml(evt.id)}" data-cal-id="${escapeHtml(evt.calendarId)}">×</button>` : ''}
        </div>
      </div>
    `;
  }

  function renderTaskCard(task, { showListPill = false } = {}) {
    const todayKey = localDateKey(new Date());
    let dueBadge = '';
    if (task.dueDate) {
      if (!task.completed && task.dueDate < todayKey) {
        dueBadge = `<span class="pill overdue">Overdue · ${escapeHtml(formatDayLabel(task.dueDate))}</span>`;
      } else if (task.dueDate === todayKey) {
        dueBadge = `<span class="pill today">Today</span>`;
      } else {
        dueBadge = `<span class="pill">${escapeHtml(formatDayLabel(task.dueDate))}</span>`;
      }
    }
    const alarmBadge = !task.completed && task.reminderTime
      ? `<span class="pill alarm">⏰ ${escapeHtml(formatHHMMFriendly(task.reminderTime))}</span>`
      : '';
    const listBadge = showListPill && task.taskListTitle
      ? `<span class="pill">${escapeHtml(task.taskListTitle)}</span>`
      : '';

    return `
      <div class="task-card ${task.completed ? 'completed' : ''}" data-task-id="${escapeHtml(task.id)}">
        <button
          class="task-check"
          type="button"
          title="${task.completed ? 'Mark incomplete' : 'Mark complete'}"
          data-toggle-task="${escapeHtml(task.id)}"
          data-task-list="${escapeHtml(task.taskListId)}"
          data-next-completed="${task.completed ? '0' : '1'}"
        >${task.completed ? '✓' : ''}</button>
        <div class="task-body">
          <div class="task-title">${escapeHtml(task.title)}</div>
          ${task.notes ? `<div class="task-notes">${escapeHtml(task.notes)}</div>` : ''}
          ${(dueBadge || alarmBadge || listBadge) ? `<div class="task-badges">${dueBadge}${alarmBadge}${listBadge}</div>` : ''}
        </div>
        <div class="item-actions">
          <button
            class="mini-btn"
            title="Edit task"
            data-edit-task="${escapeHtml(task.id)}"
            data-task-list="${escapeHtml(task.taskListId)}"
          >✎</button>
          <button
            class="mini-btn danger"
            title="Delete task"
            data-delete-task="${escapeHtml(task.id)}"
            data-task-list="${escapeHtml(task.taskListId)}"
          >×</button>
        </div>
      </div>
    `;
  }

  function findNextEvent(events) {
    const nowMs = Date.now();
    return events.find((e) => {
      if (e.isAllDay) return false;
      return eventEndDate(e).getTime() > nowMs;
    }) || null;
  }

  function renderUpNext(events) {
    const upcoming = findNextEvent(events);
    if (!upcoming) return '';
    const start = eventStartDate(upcoming);
    const startMs = start.getTime();
    const isNow = startMs <= Date.now();
    const pillText = isNow ? 'In progress' : formatCountdown(startMs);
    const attr = isNow ? '' : `data-countdown-ms="${startMs}"`;

    return `
      <div class="up-next-card">
        <div class="up-next-top">
          <span class="up-next-label">${isNow ? 'Happening Now' : 'Up Next'}</span>
          <span class="countdown-pill" ${attr}>${escapeHtml(pillText)}</span>
        </div>
        <div class="up-next-title">${escapeHtml(upcoming.title)}</div>
        <div class="up-next-meta">
          <span>${escapeHtml(formatDayLabel(localDateKey(start)))} · ${escapeHtml(formatTime(start))}</span>
          ${upcoming.meetLink ? `<button class="btn-join" data-open-url="${escapeHtml(upcoming.meetLink)}">Join ↗</button>` : ''}
        </div>
      </div>
    `;
  }

  function renderCompactBar(events, activeTasks) {
    const nextEvt = findNextEvent(events);
    if (nextEvt) {
      const start = eventStartDate(nextEvt);
      const startMs = start.getTime();
      const isNow = startMs <= Date.now();
      const pillText = isNow ? 'Now' : formatCountdown(startMs);
      const attr = isNow ? '' : `data-countdown-ms="${startMs}"`;
      compactBar.innerHTML = `
        <div class="compact-info">
          <div class="compact-kicker">${isNow ? 'Happening Now' : 'Up Next'} · ${escapeHtml(formatTime(start))}</div>
          <div class="compact-title">${escapeHtml(nextEvt.title)}</div>
        </div>
        <div class="compact-right">
          <span class="countdown-pill" ${attr}>${escapeHtml(pillText)}</span>
          ${nextEvt.meetLink ? `<button class="btn-join" data-open-url="${escapeHtml(nextEvt.meetLink)}">Join</button>` : ''}
        </div>
      `;
      return;
    }

    const topTask = activeTasks[0];
    if (topTask) {
      compactBar.innerHTML = `
        <div class="compact-info">
          <div class="compact-kicker">Top Task (${activeTasks.length} active)</div>
          <div class="compact-title">${escapeHtml(topTask.title)}</div>
        </div>
        <div class="compact-right">
          <button
            class="task-check"
            type="button"
            title="Mark complete"
            data-toggle-task="${escapeHtml(topTask.id)}"
            data-task-list="${escapeHtml(topTask.taskListId)}"
            data-next-completed="1"
          ></button>
        </div>
      `;
      return;
    }

    compactBar.innerHTML = `
      <div class="compact-info">
        <div class="compact-kicker">All Clear</div>
        <div class="compact-title">No upcoming events or active tasks</div>
      </div>
    `;
  }

  function renderMiniCalendar(events, tasks) {
    const eventDays = new Set();
    for (const evt of events) {
      for (const k of getEventCoveredDateKeys(evt)) {
        eventDays.add(k);
      }
    }
    const taskDays = new Set(tasks.filter((t) => !t.completed && t.dueDate).map((t) => t.dueDate));
    const todayKey = localDateKey(new Date());

    const firstOfMonth = new Date(calViewYear, calViewMonth, 1);
    const monthLabel = firstOfMonth.toLocaleDateString([], { month: 'long', year: 'numeric' });
    const startWeekday = firstOfMonth.getDay();
    const daysInMonth = new Date(calViewYear, calViewMonth + 1, 0).getDate();
    const daysInPrevMonth = new Date(calViewYear, calViewMonth, 0).getDate();

    const cells = [];
    // Leading days from previous month
    for (let i = startWeekday - 1; i >= 0; i--) {
      const d = new Date(calViewYear, calViewMonth - 1, daysInPrevMonth - i);
      cells.push({ dateKey: localDateKey(d), dayNum: d.getDate(), muted: true });
    }
    // Current month days
    for (let day = 1; day <= daysInMonth; day++) {
      const d = new Date(calViewYear, calViewMonth, day);
      cells.push({ dateKey: localDateKey(d), dayNum: day, muted: false });
    }
    // Trailing days to complete row
    const rem = cells.length % 7;
    if (rem !== 0) {
      for (let day = 1; day <= 7 - rem; day++) {
        const d = new Date(calViewYear, calViewMonth + 1, day);
        cells.push({ dateKey: localDateKey(d), dayNum: d.getDate(), muted: true });
      }
    }

    const dows = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
      .map((label) => `<div class="mini-cal-dow">${label}</div>`)
      .join('');

    const dayButtons = cells.map((c) => {
      const classes = ['mini-cal-day'];
      if (c.muted) classes.push('muted');
      if (c.dateKey === todayKey) classes.push('today');
      if (c.dateKey === selectedCalendarDate) classes.push('selected');
      const hasEvt = eventDays.has(c.dateKey);
      const hasTsk = taskDays.has(c.dateKey);
      const dots = (hasEvt || hasTsk)
        ? `<div class="cal-dots">${hasEvt ? '<span class="cal-dot evt"></span>' : ''}${hasTsk ? '<span class="cal-dot tsk"></span>' : ''}</div>`
        : '<div class="cal-dots"></div>';
      return `<button type="button" class="${classes.join(' ')}" data-select-date="${c.dateKey}">${c.dayNum}${dots}</button>`;
    }).join('');

    $('miniCalCard').innerHTML = `
      <div class="mini-cal-header">
        <button type="button" class="mini-cal-nav" id="calPrevMonth" title="Previous month">‹</button>
        <div class="mini-cal-title">${escapeHtml(monthLabel)}</div>
        <button type="button" class="mini-cal-today" id="calTodayBtn">Today</button>
        <button type="button" class="mini-cal-nav" id="calNextMonth" title="Next month">›</button>
      </div>
      <div class="mini-cal-grid">
        ${dows}
        ${dayButtons}
      </div>
    `;

    $('calPrevMonth').onclick = () => {
      calViewMonth -= 1;
      if (calViewMonth < 0) {
        calViewMonth = 11;
        calViewYear -= 1;
      }
      renderMiniCalendar(events, tasks);
    };
    $('calNextMonth').onclick = () => {
      calViewMonth += 1;
      if (calViewMonth > 11) {
        calViewMonth = 0;
        calViewYear += 1;
      }
      renderMiniCalendar(events, tasks);
    };
    $('calTodayBtn').onclick = () => {
      const now = new Date();
      calViewYear = now.getFullYear();
      calViewMonth = now.getMonth();
      selectedCalendarDate = localDateKey(now);
      renderAll();
    };
  }

  function renderAll() {
    if (!appState) return;
    const { settings, authStatus, data, syncing, lastSyncError } = appState;

    applyAppearance(settings);
    syncBtn.classList.toggle('spinning', Boolean(syncing));

    // Status indicator
    if (settings.demoMode) {
      statusDot.className = 'status-dot demo';
      statusText.textContent = 'Demo Mode';
    } else if (authStatus.connected && authStatus.authExpired) {
      statusDot.className = 'status-dot error';
      statusText.textContent = 'Session expired';
    } else if (authStatus.connected) {
      statusDot.className = lastSyncError ? 'status-dot error' : 'status-dot connected';
      statusText.textContent = lastSyncError ? 'Sync issue' : (authStatus.email || 'Connected');
    } else {
      statusDot.className = 'status-dot';
      statusText.textContent = 'Not connected';
    }

    const showMain = Boolean(authStatus.connected || settings.demoMode);
    const isCompact = Boolean(settings.compactMode && showMain);

    setupView.classList.toggle('hidden', showMain);
    mainView.classList.toggle('hidden', !showMain || isCompact);
    compactBar.classList.toggle('hidden', !isCompact);
    addBtn.classList.toggle('hidden', !showMain);
    searchToggleBtn.classList.toggle('hidden', !showMain || isCompact);
    compactBtn.classList.toggle('hidden', !showMain);

    if (!showMain) {
      setupHero.classList.toggle('hidden', wizardVisible);
      wizardPanel.classList.toggle('hidden', !wizardVisible);

      const hasCreds = Boolean(authStatus.hasClientCredentials);
      $('credsSavedBanner').classList.toggle('hidden', !hasCreds);
      if (hasCreds) {
        $('credsSavedText').textContent = `Ready: ${authStatus.clientIdPreview}`;
      }
      googleSignInBtn.disabled = !hasCreds;
      return;
    }

    const allEvents = Array.isArray(data.events) ? data.events : [];
    const allTasks = Array.isArray(data.tasks) ? data.tasks : [];

    if (isCompact) {
      renderCompactBar(allEvents, allTasks.filter((t) => !t.completed));
      return;
    }

    // Search filter
    const filteredEvents = allEvents.filter((e) => matchesSearch([e.title, e.description, e.location, e.calendarSummary]));
    const filteredTasks = allTasks.filter((t) => matchesSearch([t.title, t.notes, t.taskListTitle]));

    searchBar.classList.toggle('hidden', !searchOpen);
    searchToggleBtn.classList.toggle('active', searchOpen);

    demoBar.classList.toggle('hidden', !settings.demoMode);
    expiredBar.classList.toggle('hidden', settings.demoMode || !authStatus.authExpired);

    const activeTasksAll = filteredTasks.filter((t) => !t.completed);

    // ALL TAB
    $('upNextContainer').innerHTML = searchQuery ? '' : renderUpNext(allEvents);
    $('allTasksCount').textContent = String(activeTasksAll.length);
    $('allTasksList').innerHTML = activeTasksAll.length > 0
      ? activeTasksAll.slice(0, 6).map((t) => renderTaskCard(t, { showListPill: (data.taskLists || []).length > 1 })).join('')
      : `<div class="empty-state">${searchQuery ? 'No matching tasks.' : 'All caught up! Click + to add a task.'}</div>`;

    const futureOrTodayEvents = filteredEvents.filter((e) => {
      const endMs = e.isAllDay ? parseLocalMidnight(e.endIso).getTime() : eventEndDate(e).getTime();
      return endMs >= Date.now();
    });
    $('allEventsCount').textContent = String(futureOrTodayEvents.length);
    $('allEventsList').innerHTML = futureOrTodayEvents.length > 0
      ? futureOrTodayEvents.slice(0, 8).map((e) => renderEventCard(e, { showDay: true })).join('')
      : `<div class="empty-state">${searchQuery ? 'No matching events.' : 'No upcoming events.'}</div>`;

    // CALENDAR TAB (mini month grid + day filter or grouped agenda)
    renderMiniCalendar(filteredEvents, filteredTasks);
    const filterBar = $('calendarFilterBar');
    let calEventsToShow = filteredEvents;
    let calDayTasksHtml = '';

    if (selectedCalendarDate) {
      filterBar.classList.remove('hidden');
      filterBar.innerHTML = `
        <span><strong>${escapeHtml(formatDayLabel(selectedCalendarDate))}</strong></span>
        <div class="cal-filter-actions">
          <button type="button" class="btn btn-chip" id="addOnSelectedDateBtn">+ Add on day</button>
          <button type="button" class="text-link" id="resetDateFilterBtn">All Upcoming</button>
        </div>
      `;
      $('addOnSelectedDateBtn').onclick = () => openQuickAdd({ defaultDate: selectedCalendarDate, type: 'event' });
      $('resetDateFilterBtn').onclick = () => {
        selectedCalendarDate = null;
        renderAll();
      };

      calEventsToShow = filteredEvents.filter((e) => getEventCoveredDateKeys(e).includes(selectedCalendarDate));
      const dayTasks = filteredTasks.filter((t) => t.dueDate === selectedCalendarDate);
      if (dayTasks.length > 0) {
        calDayTasksHtml = `
          <div class="day-group">
            <div class="day-heading">Tasks due</div>
            <div class="item-list">${dayTasks.map((t) => renderTaskCard(t, { showListPill: (data.taskLists || []).length > 1 })).join('')}</div>
          </div>
        `;
      }
    } else {
      filterBar.classList.add('hidden');
    }

    if (calEventsToShow.length === 0 && !calDayTasksHtml) {
      $('calendarGroupedList').innerHTML = `<div class="empty-state">${selectedCalendarDate ? 'Nothing scheduled for this day.' : 'No calendar events found.'}</div>`;
    } else {
      const groups = new Map();
      for (const evt of calEventsToShow) {
        const key = localDateKey(eventStartDate(evt));
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(evt);
      }
      const html = [];
      for (const [dayKey, dayEvents] of groups.entries()) {
        html.push(`
          <div class="day-group">
            <div class="day-heading">${escapeHtml(formatDayLabel(dayKey))}</div>
            <div class="item-list">${dayEvents.map((e) => renderEventCard(e)).join('')}</div>
          </div>
        `);
      }
      if (calDayTasksHtml) html.push(calDayTasksHtml);
      $('calendarGroupedList').innerHTML = html.join('');
    }

    // TASKS TAB (with All Task Lists filtering)
    const taskLists = Array.isArray(data.taskLists) && data.taskLists.length > 0
      ? data.taskLists
      : [{ id: '@default', title: 'My Tasks' }];
    const currentListId = settings.selectedTaskListId || '__all__';

    $('taskListSelect').innerHTML = [
      `<option value="__all__" ${currentListId === '__all__' ? 'selected' : ''}>All Task Lists</option>`,
      ...taskLists.map((l) => `<option value="${escapeHtml(l.id)}" ${l.id === currentListId ? 'selected' : ''}>${escapeHtml(l.title)}</option>`),
    ].join('');

    $('taskFormListSelect').innerHTML = taskLists
      .map((l) => `<option value="${escapeHtml(l.id)}">${escapeHtml(l.title)}</option>`)
      .join('');

    const showAllLists = currentListId === '__all__';
    const listScopedTasks = showAllLists
      ? filteredTasks
      : filteredTasks.filter((t) => t.taskListId === currentListId);

    const activeTasks = listScopedTasks.filter((t) => !t.completed);
    const completedTasks = listScopedTasks.filter((t) => t.completed);

    $('tasksActiveList').innerHTML = activeTasks.length > 0
      ? activeTasks.map((t) => renderTaskCard(t, { showListPill: showAllLists && taskLists.length > 1 })).join('')
      : `<div class="empty-state">${searchQuery ? 'No matching tasks.' : 'No active tasks in this list.'}</div>`;

    $('completedSection').classList.toggle('hidden', completedTasks.length === 0);
    $('completedCount').textContent = String(completedTasks.length);
    $('completedChevron').classList.toggle('open', completedOpen);
    $('tasksCompletedList').classList.toggle('hidden', !completedOpen);
    $('tasksCompletedList').innerHTML = completedTasks.map((t) => renderTaskCard(t, { showListPill: showAllLists && taskLists.length > 1 })).join('');

    // Calendar select for Quick-Add / Edit
    const calendars = Array.isArray(data.calendars) && data.calendars.length > 0
      ? data.calendars.filter((c) => c.accessRole === 'owner' || c.accessRole === 'writer')
      : [{ id: 'primary', summary: 'Primary' }];
    $('eventCalendarSelect').innerHTML = calendars
      .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.summary)}</option>`)
      .join('');

    // Tabs visibility
    document.querySelectorAll('.tab').forEach((btn) => {
      const isActive = btn.dataset.tab === activeTab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });
    $('panelAll').classList.toggle('hidden', activeTab !== 'all');
    $('panelCalendar').classList.toggle('hidden', activeTab !== 'calendar');
    $('panelTasks').classList.toggle('hidden', activeTab !== 'tasks');

    $('lastSyncedLabel').textContent = settings.demoMode
      ? 'Demo Mode · Sample data'
      : formatRelativeSynced(data.lastSyncedAt);

    if (!settingsDrawer.classList.contains('hidden')) {
      renderSettingsContents();
    }
  }

  function renderSettingsContents() {
    if (!appState) return;
    const { settings, authStatus, data } = appState;

    const accountEl = $('settingsAccountBody');
    if (authStatus.connected) {
      accountEl.innerHTML = `
        <div class="account-card">
          <div class="account-email">${escapeHtml(authStatus.email || 'Connected Google Account')}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-secondary btn-sm" id="settingsSignOutBtn">Sign Out</button>
            <button type="button" class="btn btn-danger btn-sm" id="settingsClearCredsBtn">Forget Credentials</button>
          </div>
        </div>
      `;
      $('settingsSignOutBtn').onclick = async () => {
        await api.signOut();
        settingsDrawer.classList.add('hidden');
        wizardVisible = false;
        showBanner('Signed out and revoked session.', 'info');
      };
      $('settingsClearCredsBtn').onclick = async () => {
        await api.clearCredentials();
        settingsDrawer.classList.add('hidden');
        wizardVisible = false;
        showBanner('Signed out and removed saved OAuth credentials.', 'info');
      };
    } else if (settings.demoMode) {
      accountEl.innerHTML = `
        <div class="account-card">
          <div>Currently running in <strong>Demo Mode</strong>.</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-primary btn-sm" id="settingsExitDemoBtn">Connect Google Account</button>
            ${authStatus.hasClientCredentials ? '<button type="button" class="btn btn-danger btn-sm" id="settingsClearCredsBtn">Forget Credentials</button>' : ''}
          </div>
        </div>
      `;
      $('settingsExitDemoBtn').onclick = async () => {
        settingsDrawer.classList.add('hidden');
        wizardVisible = true;
        await api.setDemoMode(false);
      };
      const clrBtn = $('settingsClearCredsBtn');
      if (clrBtn) {
        clrBtn.onclick = async () => {
          await api.clearCredentials();
          showBanner('Removed saved OAuth credentials.', 'info');
        };
      }
    } else if (authStatus.hasClientCredentials) {
      accountEl.innerHTML = `
        <div class="account-card">
          <div>Credentials saved: <strong>${escapeHtml(authStatus.clientIdPreview)}</strong></div>
          <button type="button" class="btn btn-danger btn-sm" id="settingsClearCredsBtn">Forget Saved OAuth Credentials</button>
        </div>
      `;
      $('settingsClearCredsBtn').onclick = async () => {
        await api.clearCredentials();
        showBanner('Removed saved OAuth credentials.', 'info');
      };
    } else {
      accountEl.innerHTML = `<div class="account-card">Not connected yet.</div>`;
    }

    $('settingTheme').value = settings.theme || 'midnight';
    const pct = Math.round((Number(settings.opacity) || 0.84) * 100);
    $('opacityRange').value = String(pct);
    $('opacityValueLabel').textContent = `${pct}%`;
    $('settingAlwaysOnTop').checked = Boolean(settings.alwaysOnTop);
    $('settingLockPosition').checked = Boolean(settings.lockPosition);
    $('settingSyncInterval').value = String(settings.syncIntervalMinutes || 2);
    $('settingNotifications').checked = settings.notificationsEnabled !== false;
    $('settingNotifyAtStart').checked = settings.notifyAtEventStart !== false;
    $('settingDefaultTaskTime').value = settings.defaultTaskReminderTime || '09:00';
    $('settingLaunchStartup').checked = Boolean(settings.launchAtStartup);

    const calendars = Array.isArray(data.calendars) ? data.calendars : [];
    const selectedIds = new Set(settings.selectedCalendarIds || ['primary']);
    $('calendarChecks').innerHTML = calendars.map((cal) => {
      const checked = selectedIds.has(cal.id) || (cal.primary && selectedIds.has('primary'));
      return `
        <label class="cal-check-row">
          <input type="checkbox" data-cal-toggle="${escapeHtml(cal.id)}" ${checked ? 'checked' : ''} />
          <span class="cal-swatch" style="background:${sanitizeHexColor(cal.backgroundColor)}"></span>
          <span>${escapeHtml(cal.summary)}</span>
        </label>
      `;
    }).join('');
  }

  function setDrawerMode(type) {
    document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.addType === type));
    $('addTaskForm').classList.toggle('hidden', type !== 'task');
    $('addEventForm').classList.toggle('hidden', type !== 'event');
  }

  function openQuickAdd({ defaultDate = null, type = 'task' } = {}) {
    editingEvent = null;
    editingTask = null;
    const today = defaultDate || localDateKey(new Date());

    $('addDrawerTitle').textContent = 'Quick Add';
    $('addSegmented').classList.remove('hidden');
    $('addTaskForm').reset();
    $('addEventForm').reset();
    $('taskDueDate').value = today;
    $('eventDate').value = today;
    $('eventStartTime').value = '10:00';
    $('eventEndTime').value = '11:00';
    $('eventTimeRow').classList.remove('hidden');
    $('submitTaskBtn').textContent = 'Add Task';
    $('submitEventBtn').textContent = 'Create Event';
    const currentListId = appState?.settings?.selectedTaskListId;
    if (currentListId && currentListId !== '__all__') {
      $('taskFormListSelect').value = currentListId;
    }

    setDrawerMode(type);
    addDrawer.classList.remove('hidden');
    if (type === 'task') $('taskTitle').focus();
    else $('eventTitle').focus();
  }

  function openEditTask(task) {
    editingEvent = null;
    editingTask = { taskId: task.id, previousTaskListId: task.taskListId };

    $('addDrawerTitle').textContent = 'Edit Task';
    $('addSegmented').classList.add('hidden');
    $('taskTitle').value = task.title || '';
    $('taskDueDate').value = task.dueDate || '';
    $('taskReminderTime').value = task.reminderTime || '';
    $('taskFormListSelect').value = task.taskListId || '@default';
    $('taskNotes').value = task.notes || '';
    $('submitTaskBtn').textContent = 'Save Changes';

    setDrawerMode('task');
    addDrawer.classList.remove('hidden');
    $('taskTitle').focus();
  }

  function openEditEvent(evt) {
    editingTask = null;
    editingEvent = { eventId: evt.id, calendarId: evt.calendarId };

    const start = eventStartDate(evt);
    const end = eventEndDate(evt);

    $('addDrawerTitle').textContent = 'Edit Event';
    $('addSegmented').classList.add('hidden');
    $('eventTitle').value = evt.title || '';
    $('eventDate').value = localDateKey(start);
    $('eventAllDay').checked = Boolean(evt.isAllDay);
    $('eventTimeRow').classList.toggle('hidden', Boolean(evt.isAllDay));
    $('eventStartTime').value = evt.isAllDay ? '10:00' : toHHMM(start);
    $('eventEndTime').value = evt.isAllDay ? '11:00' : toHHMM(end);
    $('eventCalendarSelect').value = evt.calendarId || 'primary';
    $('eventDescription').value = evt.description || '';

    const remSelect = $('eventReminderSelect');
    if (evt.reminders?.useDefault !== false) {
      remSelect.value = '-1';
    } else {
      const overrideMins = Array.isArray(evt.reminders?.overrides)
        ? evt.reminders.overrides.find((o) => o.method === 'popup')?.minutes
        : undefined;
      if (typeof overrideMins === 'number') {
        const valStr = String(overrideMins);
        const optExists = [...remSelect.options].some((o) => o.value === valStr);
        if (!optExists) {
          const opt = document.createElement('option');
          opt.value = valStr;
          opt.textContent = `${overrideMins} min before`;
          remSelect.appendChild(opt);
        }
        remSelect.value = valStr;
      } else {
        remSelect.value = '-1';
      }
    }

    $('submitEventBtn').textContent = 'Save Changes';
    setDrawerMode('event');
    addDrawer.classList.remove('hidden');
    $('eventTitle').focus();
  }

  // --- Event Wiring ---
  bannerClose.onclick = () => banner.classList.add('hidden');

  searchToggleBtn.onclick = () => {
    searchOpen = !searchOpen;
    if (!searchOpen) searchQuery = '';
    searchInput.value = searchQuery;
    renderAll();
    if (searchOpen) searchInput.focus();
  };
  searchInput.oninput = (e) => {
    searchQuery = e.target.value;
    renderAll();
  };
  searchClearBtn.onclick = () => {
    searchQuery = '';
    searchInput.value = '';
    searchOpen = false;
    renderAll();
  };

  syncBtn.onclick = async () => {
    syncBtn.classList.add('spinning');
    try {
      const res = await api.syncNow();
      syncBtn.classList.toggle('spinning', Boolean(res?.state?.syncing));
      if (!res.ok) {
        showBanner(res.error || 'Sync failed.', 'error');
      } else if (appState?.settings?.demoMode) {
        showBanner('Demo data refreshed.', 'success', 2200);
      }
    } catch {
      syncBtn.classList.remove('spinning');
    }
  };

  pinBtn.onclick = async () => {
    if (!appState) return;
    await api.updateSettings({ alwaysOnTop: !appState.settings.alwaysOnTop });
  };

  compactBtn.onclick = async () => {
    if (!appState) return;
    await api.setCompactMode(!appState.settings.compactMode);
  };

  hideBtn.onclick = () => api.windowControl('hide');

  addBtn.onclick = () => {
    const defaultType = activeTab === 'calendar' ? 'event' : 'task';
    openQuickAdd({ defaultDate: selectedCalendarDate, type: defaultType });
  };

  $('closeAddDrawer').onclick = () => {
    editingEvent = null;
    editingTask = null;
    addDrawer.classList.add('hidden');
  };
  addDrawer.onclick = (e) => {
    if (e.target === addDrawer) {
      editingEvent = null;
      editingTask = null;
      addDrawer.classList.add('hidden');
    }
  };

  settingsBtn.onclick = () => {
    renderSettingsContents();
    settingsDrawer.classList.remove('hidden');
  };
  $('closeSettingsDrawer').onclick = () => settingsDrawer.classList.add('hidden');
  settingsDrawer.onclick = (e) => {
    if (e.target === settingsDrawer) settingsDrawer.classList.add('hidden');
  };

  // Setup & Wizard
  $('openWizardBtn').onclick = () => {
    wizardVisible = true;
    renderAll();
  };
  $('backFromWizardBtn').onclick = () => {
    wizardVisible = false;
    renderAll();
  };
  $('tryDemoBtn').onclick = async () => {
    await api.setDemoMode(true);
    showBanner('Demo Mode enabled! Try adding, editing, or checking off tasks.', 'success', 3500);
  };
  $('demoConnectBtn').onclick = async () => {
    wizardVisible = true;
    await api.setDemoMode(false);
  };
  $('reauthBtn').onclick = async () => {
    showBanner('Opening browser to reconnect Google…', 'info', 0);
    const res = await api.startSignIn();
    if (res.ok) showBanner('Reconnected to Google!', 'success');
    else showBanner(res.error || 'Could not sign in.', 'error');
  };

  // Drag & drop credentials.json
  async function handleCredsFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const res = await api.saveCredentials({ jsonText: text });
      if (!res.ok) {
        showBanner(res.error, 'error', 6000);
        return;
      }
      showBanner('credentials.json loaded! Now click Sign in with Google.', 'success');
    } catch (err) {
      showBanner(`Could not read file: ${err.message}`, 'error');
    }
  }

  dropzone.onclick = () => credsFileInput.click();
  credsFileInput.onchange = () => handleCredsFile(credsFileInput.files?.[0]);
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    handleCredsFile(e.dataTransfer?.files?.[0]);
  });

  $('toggleManualCredsBtn').onclick = () => {
    $('manualCredsBox').classList.toggle('hidden');
  };
  $('saveManualCredsBtn').onclick = async () => {
    const clientId = $('manualClientId').value.trim();
    const clientSecret = $('manualClientSecret').value.trim();
    if (!clientId) {
      showBanner('Please enter your OAuth Client ID.', 'error');
      return;
    }
    const res = await api.saveCredentials({ clientId, clientSecret });
    if (!res.ok) showBanner(res.error, 'error');
    else showBanner('Credentials saved! Now click Sign in with Google.', 'success');
  };

  googleSignInBtn.onclick = async () => {
    googleSignInBtn.disabled = true;
    cancelSignInBtn.classList.remove('hidden');
    showBanner('Complete sign-in in your browser…', 'info', 0);
    const res = await api.startSignIn();
    cancelSignInBtn.classList.add('hidden');
    if (res.ok) {
      showBanner('Connected to Google Calendar & Tasks!', 'success');
    } else {
      googleSignInBtn.disabled = !appState?.authStatus?.hasClientCredentials;
      showBanner(res.error || 'Sign-in did not complete.', 'error', 6000);
    }
  };
  cancelSignInBtn.onclick = () => api.cancelSignIn();

  // Tabs
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.onclick = () => {
      activeTab = btn.dataset.tab;
      renderAll();
    };
  });

  // Task list dropdown & inline quick add
  $('taskListSelect').onchange = async (e) => {
    await api.updateSettings({ selectedTaskListId: e.target.value });
  };
  $('inlineTaskForm').onsubmit = async (e) => {
    e.preventDefault();
    const title = $('inlineTaskInput').value.trim();
    if (!title) return;
    $('inlineTaskInput').value = '';
    const rawListId = appState?.settings?.selectedTaskListId;
    const targetListId = (!rawListId || rawListId === '__all__') ? '@default' : rawListId;
    const res = await api.createTask({
      title,
      taskListId: targetListId,
      dueDate: localDateKey(new Date()),
    });
    if (!res.ok) showBanner(res.error || 'Could not add task.', 'error');
  };
  $('completedToggle').onclick = () => {
    completedOpen = !completedOpen;
    renderAll();
  };

  // Quick-Add segmented control
  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.onclick = () => setDrawerMode(btn.dataset.addType);
  });

  $('eventAllDay').onchange = (e) => {
    $('eventTimeRow').classList.toggle('hidden', e.target.checked);
  };

  $('addTaskForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('submitTaskBtn');
    btn.disabled = true;
    const payload = {
      title: $('taskTitle').value.trim(),
      dueDate: $('taskDueDate').value || null,
      reminderTime: $('taskReminderTime').value || null,
      taskListId: $('taskFormListSelect').value || '@default',
      notes: $('taskNotes').value.trim(),
    };

    const res = editingTask
      ? await api.updateTask({ ...payload, taskId: editingTask.taskId, previousTaskListId: editingTask.previousTaskListId })
      : await api.createTask(payload);

    btn.disabled = false;
    if (!res.ok) {
      showBanner(res.error || 'Could not save task.', 'error');
      return;
    }
    const wasEdit = Boolean(editingTask);
    editingTask = null;
    $('addTaskForm').reset();
    addDrawer.classList.add('hidden');
    showBanner(wasEdit ? 'Task updated!' : 'Task added!', 'success', 2400);
  };

  $('addEventForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('submitEventBtn');
    btn.disabled = true;
    const payload = {
      title: $('eventTitle').value.trim(),
      date: $('eventDate').value,
      isAllDay: $('eventAllDay').checked,
      startTime: $('eventStartTime').value,
      endTime: $('eventEndTime').value,
      calendarId: $('eventCalendarSelect').value || 'primary',
      reminderMinutes: Number($('eventReminderSelect').value),
      description: $('eventDescription').value.trim(),
    };

    const res = editingEvent
      ? await api.updateEvent({
          ...payload,
          eventId: editingEvent.eventId,
          previousCalendarId: editingEvent.calendarId,
        })
      : await api.createEvent(payload);

    btn.disabled = false;
    if (!res.ok) {
      showBanner(res.error || 'Could not save event.', 'error');
      return;
    }
    const wasEdit = Boolean(editingEvent);
    editingEvent = null;
    $('addEventForm').reset();
    $('eventTimeRow').classList.remove('hidden');
    addDrawer.classList.add('hidden');
    showBanner(wasEdit ? 'Event updated!' : 'Event added to Calendar!', 'success', 2400);
  };

  // Settings controls
  $('settingTheme').onchange = (e) => {
    document.documentElement.setAttribute('data-theme', e.target.value);
    api.updateSettings({ theme: e.target.value });
  };
  $('opacityRange').oninput = (e) => {
    const pct = Number(e.target.value);
    $('opacityValueLabel').textContent = `${pct}%`;
    document.documentElement.style.setProperty('--glass-opacity', String(pct / 100));
  };
  $('opacityRange').onchange = (e) => {
    api.updateSettings({ opacity: Number(e.target.value) / 100 });
  };
  $('settingAlwaysOnTop').onchange = (e) => api.updateSettings({ alwaysOnTop: e.target.checked });
  $('settingLockPosition').onchange = (e) => api.updateSettings({ lockPosition: e.target.checked });
  $('settingSyncInterval').onchange = (e) => api.updateSettings({ syncIntervalMinutes: Number(e.target.value) });
  $('settingNotifications').onchange = (e) => api.updateSettings({ notificationsEnabled: e.target.checked });
  $('settingNotifyAtStart').onchange = (e) => api.updateSettings({ notifyAtEventStart: e.target.checked });
  $('settingDefaultTaskTime').onchange = (e) => api.updateSettings({ defaultTaskReminderTime: e.target.value });
  $('settingLaunchStartup').onchange = (e) => api.updateSettings({ launchAtStartup: e.target.checked });
  $('testNotificationBtn').onclick = () => api.testNotification();
  $('createShortcutBtn').onclick = async () => {
    const res = await api.createDesktopShortcut();
    if (res.ok) showBanner('Desktop shortcut created!', 'success', 3500);
    else showBanner(res.error || 'Could not create shortcut.', 'error', 5000);
  };
  $('quitWidgetBtn').onclick = () => api.windowControl('quit');

  $('calendarChecks').onchange = (e) => {
    const target = e.target;
    if (!target.matches('[data-cal-toggle]')) return;
    const boxes = [...$('calendarChecks').querySelectorAll('[data-cal-toggle]')];
    const selected = boxes.filter((b) => b.checked).map((b) => b.dataset.calToggle);
    if (selected.length === 0) {
      target.checked = true;
      showBanner('Keep at least one calendar selected.', 'info', 2500);
      return;
    }
    api.updateSettings({ selectedCalendarIds: selected });
  };

  // Delegated click handler (links, calendar dates, edit/toggle/delete tasks & events)
  document.addEventListener('click', async (e) => {
    const urlBtn = e.target.closest('[data-open-url]');
    if (urlBtn) {
      api.openExternal(urlBtn.getAttribute('data-open-url'));
      return;
    }

    const calDayBtn = e.target.closest('[data-select-date]');
    if (calDayBtn) {
      const clickedDate = calDayBtn.getAttribute('data-select-date');
      selectedCalendarDate = selectedCalendarDate === clickedDate ? null : clickedDate;
      renderAll();
      return;
    }

    const editTaskBtn = e.target.closest('[data-edit-task]');
    if (editTaskBtn) {
      const taskId = editTaskBtn.getAttribute('data-edit-task');
      const found = (appState?.data?.tasks || []).find((t) => t.id === taskId);
      if (found) openEditTask(found);
      return;
    }

    const editEvtBtn = e.target.closest('[data-edit-event]');
    if (editEvtBtn) {
      const eventId = editEvtBtn.getAttribute('data-edit-event');
      const found = (appState?.data?.events || []).find((ev) => ev.id === eventId);
      if (found) openEditEvent(found);
      return;
    }

    const toggleBtn = e.target.closest('[data-toggle-task]');
    if (toggleBtn) {
      const taskId = toggleBtn.getAttribute('data-toggle-task');
      const taskListId = toggleBtn.getAttribute('data-task-list');
      const completed = toggleBtn.getAttribute('data-next-completed') === '1';
      const res = await api.toggleTask({ taskListId, taskId, completed });
      if (!res.ok) showBanner(res.error || 'Could not update task.', 'error');
      return;
    }

    const delTaskBtn = e.target.closest('[data-delete-task]');
    if (delTaskBtn) {
      const taskId = delTaskBtn.getAttribute('data-delete-task');
      const taskListId = delTaskBtn.getAttribute('data-task-list');
      const res = await api.deleteTask({ taskListId, taskId });
      if (!res.ok) showBanner(res.error || 'Could not delete task.', 'error');
      return;
    }

    const delEvtBtn = e.target.closest('[data-delete-event]');
    if (delEvtBtn) {
      const eventId = delEvtBtn.getAttribute('data-delete-event');
      const calendarId = delEvtBtn.getAttribute('data-cal-id');
      const res = await api.deleteEvent({ calendarId, eventId });
      if (!res.ok) showBanner(res.error || 'Could not delete event.', 'error');
    }
  });

  // Live IPC listeners
  api.onStateUpdated((nextState) => {
    appState = nextState;
    renderAll();
  });

  // Prevent accidental file-drop navigation outside credentials dropzone
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  // Close drawers or search on Escape
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!addDrawer.classList.contains('hidden')) {
      editingEvent = null;
      editingTask = null;
      addDrawer.classList.add('hidden');
    } else if (!settingsDrawer.classList.contains('hidden')) {
      settingsDrawer.classList.add('hidden');
    } else if (searchOpen) {
      searchQuery = '';
      searchInput.value = '';
      searchOpen = false;
      renderAll();
    }
  });

  api.onReminderFired((payload) => {
    if (payload.type === 'test') {
      showBanner(`Test alert: ${payload.title} — ${payload.body}`, 'success', 5500);
      return;
    }
    const actions = [
      {
        label: 'Snooze 5m',
        onClick: async () => {
          await api.snoozeReminder({ ...payload, minutes: 5 });
          showBanner('Snoozed for 5 minutes.', 'success', 2400);
        },
      },
      {
        label: 'Snooze 15m',
        onClick: async () => {
          await api.snoozeReminder({ ...payload, minutes: 15 });
          showBanner('Snoozed for 15 minutes.', 'success', 2400);
        },
      },
    ];
    if (payload.type === 'task' && payload.itemId) {
      actions.push({
        label: 'Done ✓',
        variant: 'done',
        onClick: async () => {
          await api.toggleTask({
            taskListId: payload.taskListId || '@default',
            taskId: payload.itemId,
            completed: true,
          });
          showBanner('Task completed!', 'success', 2400);
        },
      });
    }
    showBanner(`Reminder: ${payload.title} — ${payload.body}`, 'info', 0, actions);
  });

  // Boot
  (async () => {
    updateClock();
    setInterval(updateClock, 15_000);
    appState = await api.getState();
    renderAll();
  })();
})();
