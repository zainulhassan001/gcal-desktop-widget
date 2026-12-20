const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('widgetAPI', {
  getState: () => ipcRenderer.invoke('state:get'),
  syncNow: () => ipcRenderer.invoke('sync:now'),

  saveCredentials: (input) => ipcRenderer.invoke('auth:saveCredentials', input),
  clearCredentials: () => ipcRenderer.invoke('auth:clearCredentials'),
  startSignIn: () => ipcRenderer.invoke('auth:startSignIn'),
  cancelSignIn: () => ipcRenderer.invoke('auth:cancelSignIn'),
  signOut: () => ipcRenderer.invoke('auth:signOut'),

  setDemoMode: (enabled) => ipcRenderer.invoke('demo:setMode', enabled),
  updateSettings: (partial) => ipcRenderer.invoke('settings:update', partial),

  createEvent: (payload) => ipcRenderer.invoke('events:create', payload),
  updateEvent: (payload) => ipcRenderer.invoke('events:update', payload),
  deleteEvent: (payload) => ipcRenderer.invoke('events:delete', payload),

  createTask: (payload) => ipcRenderer.invoke('tasks:create', payload),
  updateTask: (payload) => ipcRenderer.invoke('tasks:update', payload),
  toggleTask: (payload) => ipcRenderer.invoke('tasks:toggle', payload),
  deleteTask: (payload) => ipcRenderer.invoke('tasks:delete', payload),

  testNotification: () => ipcRenderer.invoke('notifications:test'),
  snoozeReminder: (payload) => ipcRenderer.invoke('reminders:snooze', payload),
  setCompactMode: (compact) => ipcRenderer.invoke('window:setCompact', compact),
  createDesktopShortcut: () => ipcRenderer.invoke('system:createDesktopShortcut'),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  windowControl: (action) => ipcRenderer.invoke('window:control', action),

  onStateUpdated: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('state:updated', handler);
    return () => ipcRenderer.removeListener('state:updated', handler);
  },
  onReminderFired: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('reminder:fired', handler);
    return () => ipcRenderer.removeListener('reminder:fired', handler);
  },
});
