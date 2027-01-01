const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  scanMusic: () => ipcRenderer.invoke('scan-music'),
  startSync: () => ipcRenderer.invoke('start-sync'),
  onDownloadProgress: (callback) => {
    const handler = (_, event) => callback(event);
    ipcRenderer.on('download-progress', handler);
    return () => ipcRenderer.removeListener('download-progress', handler);
  },
  onLibraryUpdated: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('library-updated', handler);
    return () => ipcRenderer.removeListener('library-updated', handler);
  },

  deleteSong: (fileName) => ipcRenderer.invoke('delete-song', fileName),
  keepSong: (songId) => ipcRenderer.invoke('keep-song', songId),
  getLikedSongs: () => ipcRenderer.invoke('library:list-liked'),
  toggleLike: (params) => ipcRenderer.invoke('library:toggle-like', params),

  // Download Queue Manager
  download: {
    enqueue: (songs) => ipcRenderer.invoke('download:enqueue', songs),
    getQueue: () => ipcRenderer.invoke('download:get-queue'),
    pause: (songId) => ipcRenderer.invoke('download:pause', songId),
    resume: (songId) => ipcRenderer.invoke('download:resume', songId),
    retry: (songId) => ipcRenderer.invoke('download:retry', songId),
    cancel: (songId) => ipcRenderer.invoke('download:cancel', songId),
    pauseAll: () => ipcRenderer.invoke('download:pause-all'),
    resumeAll: () => ipcRenderer.invoke('download:resume-all'),
    clearCompleted: () => ipcRenderer.invoke('download:clear-completed'),
  },

  // Native InnerTube Browse / Search / Radio / Stream
  ytm: {
    getHome: (opts) => ipcRenderer.invoke('ytm:home', opts),
    getExplore: () => ipcRenderer.invoke('ytm:explore'),
    search: (opts) => ipcRenderer.invoke('ytm:search', opts),
    suggestions: (query) => ipcRenderer.invoke('ytm:suggestions', query),
    getBrowse: (opts) => ipcRenderer.invoke('ytm:browse', opts),
    getNext: (opts) => ipcRenderer.invoke('ytm:next', opts),
    resolveStream: (videoId) => ipcRenderer.invoke('ytm:resolve-stream', videoId),
    prefetch: (videoIds) => ipcRenderer.invoke('ytm:prefetch', videoIds),
    prewarmStreams: (videoIds) => ipcRenderer.invoke('ytm:prewarm-streams', videoIds),
    getAuthStatus: () => ipcRenderer.invoke('ytm:auth-status'),
    getExternalBrowserInfo: () => ipcRenderer.invoke('ytm:get-external-browser-info'),
    loginWithExternalBrowser: () => ipcRenderer.invoke('ytm:login-with-external-browser'),
    cancelExternalBrowserLogin: () => ipcRenderer.invoke('ytm:cancel-external-browser-login'),
    openExternalLogin: () => ipcRenderer.invoke('ytm:open-external-login'),
    createPairingSession: () => ipcRenderer.invoke('ytm:create-pairing-session'),
    clearPairingSession: () => ipcRenderer.invoke('ytm:clear-pairing-session'),
    importSession: (payload) => ipcRenderer.invoke('ytm:import-session', payload),
    pickAndImportCookiesFile: () => ipcRenderer.invoke('ytm:pick-and-import-cookies-file'),
    importFromFirefox: () => ipcRenderer.invoke('ytm:import-firefox'),
    logout: () => ipcRenderer.invoke('ytm:logout'),
    openExtensionFolder: () => ipcRenderer.invoke('ytm:open-extension-folder'),
    onAuthChanged: (callback) => {
      const handler = (_, payload) => callback(payload);
      ipcRenderer.on('ytm:auth-changed', handler);
      return () => ipcRenderer.removeListener('ytm:auth-changed', handler);
    },
    onOpenConnectModal: (callback) => {
      const handler = () => callback();
      ipcRenderer.on('ytm:open-connect-modal', handler);
      return () => ipcRenderer.removeListener('ytm:open-connect-modal', handler);
    },
  },

  // Lyrics & Audio Cache
  lyrics: {
    get: (params) => ipcRenderer.invoke('lyrics:get', params),
    searchProviders: (params) => ipcRenderer.invoke('lyrics:search-providers', params),
    saveCustom: (params) => ipcRenderer.invoke('lyrics:save-custom', params),
    setOffset: (params) => ipcRenderer.invoke('lyrics:set-offset', params),
    translate: (params) => ipcRenderer.invoke('lyrics:translate', params),
  },
  integrations: {
    getState: () => ipcRenderer.invoke('integrations:get-state'),
    saveConfig: (cfg) => ipcRenderer.invoke('integrations:save-config', cfg),
    testDiscord: () => ipcRenderer.invoke('integrations:discord-test'),
    loginDiscord: () => ipcRenderer.invoke('integrations:discord-login'),
    cancelLoginDiscord: () => ipcRenderer.invoke('integrations:discord-cancel-login'),
    logoutDiscord: () => ipcRenderer.invoke('integrations:discord-logout'),
    updatePresence: (payload) => ipcRenderer.invoke('integrations:update-presence', payload),
    clearPresence: () => ipcRenderer.invoke('integrations:clear-presence'),
    scrobbleNow: (track) => ipcRenderer.invoke('integrations:scrobble-now', track),
    scrobbleSubmit: (track) => ipcRenderer.invoke('integrations:scrobble-submit', track),
    setMinimizeToTray: (enabled) => ipcRenderer.invoke('tray:set-minimize-to-tray', enabled),
  },
  onTrayAction: (callback) => {
    const handler = (_, action) => callback(action);
    ipcRenderer.on('tray-action', handler);
    return () => ipcRenderer.removeListener('tray-action', handler);
  },
  openExternalUrl: (url) => ipcRenderer.send('open-external-url', String(url ?? '')),
  cache: {
    getStats: () => ipcRenderer.invoke('cache:stats'),
    clear: () => ipcRenderer.invoke('cache:clear'),
  },
  storage: {
    getDownloadFolder: () => ipcRenderer.invoke('storage:get-download-folder'),
    chooseDownloadFolder: () => ipcRenderer.invoke('storage:choose-download-folder'),
    resetDownloadFolder: () => ipcRenderer.invoke('storage:reset-download-folder'),
    openDownloadFolder: () => ipcRenderer.invoke('storage:open-download-folder'),
    saveTrackAs: (params) => ipcRenderer.invoke('storage:save-track-as', params),
  },
  playlists: {
    list: () => ipcRenderer.invoke('playlists:list'),
    create: (params) => ipcRenderer.invoke('playlists:create', params),
    rename: (params) => ipcRenderer.invoke('playlists:rename', params),
    delete: (id) => ipcRenderer.invoke('playlists:delete', id),
    addSong: (params) => ipcRenderer.invoke('playlists:add-song', params),
    removeSong: (params) => ipcRenderer.invoke('playlists:remove-song', params),
    reorder: (params) => ipcRenderer.invoke('playlists:reorder', params),
    upsertShared: (params) => ipcRenderer.invoke('playlists:upsert-shared', params),
  },
  miniPlayer: {
    toggle: () => ipcRenderer.invoke('mini-player:toggle'),
    getOpen: () => ipcRenderer.invoke('mini-player:get-open'),
    syncState: (state) => ipcRenderer.send('mini-player:sync-state', state),
    onOpenChanged: (callback) => {
      const handler = (_, payload) => callback(Boolean(payload?.open));
      ipcRenderer.on('mini-player:open-changed', handler);
      return () => ipcRenderer.removeListener('mini-player:open-changed', handler);
    },
    onAction: (callback) => {
      const handler = (_, payload) => callback(payload);
      ipcRenderer.on('mini-player:action', handler);
      return () => ipcRenderer.removeListener('mini-player:action', handler);
    },
    onWindowTransition: (callback) => {
      const handler = (_, payload) => callback(payload);
      ipcRenderer.on('mini-player:window-transition', handler);
      return () => ipcRenderer.removeListener('mini-player:window-transition', handler);
    },
  },

  // Listening Stats
  stats: {
    startTracking: (songId, title, artist, source, duration) =>
      ipcRenderer.invoke('stats:start-tracking', { songId, title, artist, source, duration }),
    pauseTracking: () => ipcRenderer.invoke('stats:pause-tracking'),
    resumeTracking: () => ipcRenderer.invoke('stats:resume-tracking'),
    stopTracking: (forceCountAsPlay) =>
      ipcRenderer.invoke('stats:stop-tracking', { forceCountAsPlay }),
    getOverview: () => ipcRenderer.invoke('stats:get-overview'),
  },

  refreshLogin: () => ipcRenderer.invoke('refresh-login'),
  runtime: {
    getConfig: () => ipcRenderer.invoke('runtime:get-config'),
    setGraphicsMode: (mode, relaunch = true) => ipcRenderer.invoke('runtime:set-graphics-mode', { mode, relaunch }),
  },
  windowControl: (action) => ipcRenderer.send('window-control', action),
  copyText: (text) => ipcRenderer.send('copy-to-clipboard', String(text ?? '')),
  community: {
    submitFeedback: (payload) => ipcRenderer.invoke('community:submit-feedback', payload),
  },
  logToServer: (msg) => ipcRenderer.send('log-to-server', msg),

  // Together (Local LAN Server & Direct P2P Config)
  getServerStatus: () => ipcRenderer.invoke('get-server-status'),
  toggleServer: () => ipcRenderer.invoke('toggle-server'),
  getTogetherConfig: () => ipcRenderer.invoke('together:get-config'),
  saveTogetherConfig: (patch) => ipcRenderer.invoke('together:save-config', patch),
  onPublicUrlUpdated: (callback) => {
    const handler = (_, url) => callback(url);
    ipcRenderer.on('public-url-updated', handler);
    return () => ipcRenderer.removeListener('public-url-updated', handler);
  },

  // Jam host notifications (Electron switches/plays via Socket.IO cleanly without BrowserView)
  onSwitchToJam: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('switch-to-jam', handler);
    return () => ipcRenderer.removeListener('switch-to-jam', handler);
  },
});
