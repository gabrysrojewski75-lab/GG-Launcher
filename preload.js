const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  minimizeWindow: () => ipcRenderer.send('window-minimize'),
  maximizeWindow: () => ipcRenderer.send('window-maximize'),
  closeWindow: () => ipcRenderer.send('window-close'),

  selectDirectory: () => ipcRenderer.invoke('select-directory'),
  launchGame: (options) => ipcRenderer.invoke('launch-game', options),
  getPremiumUuid: (username) => ipcRenderer.invoke('get-premium-uuid', username),
  saveCustomSkin: (options) => ipcRenderer.invoke('save-custom-skin', options),
  downloadMods: (options) => ipcRenderer.invoke('download-mods', options),
  installLoader: (options) => ipcRenderer.invoke('install-loader', options),
  geminiChat: (options) => ipcRenderer.invoke('gemini-chat', options),
  installAiMod: (options) => ipcRenderer.invoke('install-ai-mod', options),
  fetchImageBase64: (url) => ipcRenderer.invoke('fetch-image-base64', url),
  uploadSkinOnline: (base64) => ipcRenderer.invoke('upload-skin-online', base64),
  isDeveloper: () => ipcRenderer.invoke('is-developer'),
  getDevConfig: () => ipcRenderer.invoke('get-dev-config'),
  saveDevToken: (token) => ipcRenderer.invoke('save-dev-token', token),
  testGitHubToken: (token) => ipcRenderer.invoke('test-github-token', token),
  releaseUpdate: () => ipcRenderer.invoke('release-update'),

  exportModpack: (options) => ipcRenderer.invoke('export-modpack', options),
  importModpack: (options) => ipcRenderer.invoke('import-modpack', options),
  restoreMcOptions: (options) => ipcRenderer.invoke('restore-mc-options', options),
  installFpsMods: (options) => ipcRenderer.invoke('install-fps-mods', options),
  setGameRunningState: (options) => ipcRenderer.invoke('set-game-running-state', options),
  getServerStatus: (ip) => ipcRenderer.invoke('get-server-status', ip),
  setDiscordPresence: (options) => ipcRenderer.invoke('set-discord-presence', options),
  getDiscordStatus: () => ipcRenderer.invoke('get-discord-status'),
  analyzeCrash: (options) => ipcRenderer.invoke('analyze-crash', options),
  clearCache: (options) => ipcRenderer.invoke('clear-cache', options),
  checkUpdatesManual: () => ipcRenderer.invoke('check-updates-manual'),
  installUpdateNow: (options) => ipcRenderer.invoke('install-update-now', options),
  onUpdateProgress: (callback) => ipcRenderer.on('update-download-progress', (event, pct) => callback(pct)),
  
  onReleaseStatus: (callback) => ipcRenderer.on('release-status', (event, value) => callback(value)),
  onLaunchStatus: (callback) => ipcRenderer.on('launch-status', (event, value) => callback(value)),
  onLaunchProgress: (callback) => {
    ipcRenderer.on('launch-progress', (event, value) => callback(value));
  },
  onLaunchLogs: (callback) => ipcRenderer.on('launch-logs', (event, value) => callback(value)),
  onLaunchError: (callback) => ipcRenderer.on('launch-error', (event, value) => callback(value)),
  onLaunchFinished: (callback) => ipcRenderer.on('launch-finished', (event, value) => callback(value)),
  
  removeListeners: () => {
    ipcRenderer.removeAllListeners('launch-status');
    ipcRenderer.removeAllListeners('launch-progress');
    ipcRenderer.removeAllListeners('launch-logs');
    ipcRenderer.removeAllListeners('launch-error');
    ipcRenderer.removeAllListeners('launch-finished');
  }
});
