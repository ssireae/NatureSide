const { app, BrowserWindow, ipcMain, shell, clipboard, protocol, net, Menu, Tray, nativeImage, dialog, screen, session } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

// Ensure double-clicking the launcher focuses the existing window cleanly instead of fighting over cache/port 3000
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

const express = require('express');
const { Server } = require('socket.io');

function getBinPath(name) {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const binInResources = path.join(process.resourcesPath, 'bin', name + ext);
  if (app.isPackaged && fs.existsSync(binInResources)) return binInResources;
  const binInProject = path.join(__dirname, '..', 'bin', name + ext);
  if (fs.existsSync(binInProject)) return binInProject;
  return name;
}

// ── Reversible Universal / Low-RAM Chromium Config (Must run before app ready) ─
const {
  applyStartupChromiumFlags,
  resolveEffectiveGraphicsMode,
  resolveMusicDir,
  writeRuntimeConfig,
} = require('./runtimeConfig');
const startupRuntimeState = applyStartupChromiumFlags(app, app.getPath('userData'));

// Register custom streamable media:// scheme before app ready so <audio> & <img> work with HTTP Range & zero base64 bloat
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
      corsEnabled: true,
    },
  },
]);

// ── Diagnostics: Global File Logger (opt-in via NATURESIDE_DEBUG=1) ──────────
const ENABLE_DEBUG_LOG_FILE = process.env.NATURESIDE_DEBUG === '1';
const LOG_FILE = path.join(app.getPath('userData'), 'natureside-debug.log');
function logToFile(msg, level = 'INFO') {
  if (!ENABLE_DEBUG_LOG_FILE) return;
  const timestamp = new Date().toISOString();
  const formatted = `[${timestamp}] [${level}] ${msg}\n`;
  try {
    fs.appendFileSync(LOG_FILE, formatted, 'utf8');
  } catch (_) {}
}
const originalLog = console.log;
const originalError = console.error;
console.log = (...args) => {
  logToFile(args.join(' '), 'INFO');
  originalLog.apply(console, args);
};
console.error = (...args) => {
  logToFile(args.join(' '), 'ERROR');
  originalError.apply(console, args);
};
logToFile('================ APP LAUNCHED ================', 'SYSTEM');

process.on('uncaughtException', (err) => {
  console.error('[Main Process Uncaught Exception]', err.message, err.stack);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error('[Main Process Unhandled Rejection] at:', promise, 'reason:', reason);
});

const USER_DATA = app.getPath('userData');
const DEFAULT_MUSIC_DIR = app.isPackaged ? path.join(USER_DATA, 'MyMusic') : path.join(__dirname, '..', 'MyMusic');
let MUSIC_DIR = resolveMusicDir(USER_DATA, DEFAULT_MUSIC_DIR);
const CACHE_DIR = path.join(USER_DATA, 'AudioCache');
const THUMB_CACHE_DIR = path.join(USER_DATA, 'ThumbCache');
try {
  if (!fs.existsSync(MUSIC_DIR)) fs.mkdirSync(MUSIC_DIR, { recursive: true });
} catch (_) {
  MUSIC_DIR = DEFAULT_MUSIC_DIR;
  if (!fs.existsSync(MUSIC_DIR)) fs.mkdirSync(MUSIC_DIR, { recursive: true });
}

const isDev = process.env.NODE_ENV === 'development';

const database = require('./database');
const listeningTracker = require('./listeningTracker');
const innertube = require('./innertube');
const { createStreamResolver } = require('./streamResolver');
const { createAudioCache } = require('./audioCache');
const { createLyricsService } = require('./lyrics');
const { createDownloadManager, sanitizeFileName } = require('./downloadManager');
const {
  validateAndSaveYTMusicSession,
  importFromFirefoxProfile,
  clearYTMusicSession,
  createPairingManager,
  createExternalBrowserAuth,
} = require('./ytmusic-view');
const ytmPairing = createPairingManager();
const ytmExternalAuth = createExternalBrowserAuth({
  userDataPath: USER_DATA,
  verifyFn: (auth) => innertube.verifyAuthSession(auth),
  computeSapisidHashFn: innertube.computeSapisidHash,
  onFocusApp: () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  },
});
const { createDiscordRpcManager } = require('./discordRpc');
const { createScrobbler } = require('./scrobbler');
const { createListenTogetherRelay } = require('./listenTogetherRelay');

const authOpts = {
  userDataPath: USER_DATA,
  resourcesPath: process.resourcesPath,
};

function getActiveCookiesPath() {
  const userCookies = path.join(USER_DATA, 'cookies.txt');
  if (fs.existsSync(userCookies)) return userCookies;
  const fallbackCookies = app.isPackaged
    ? path.join(process.resourcesPath, 'cookies.txt')
    : path.join(__dirname, '..', 'cookies.txt');
  return fs.existsSync(fallbackCookies) ? fallbackCookies : null;
}

const keepAliveHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 6, maxFreeSockets: 2 });
const keepAliveHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 6, maxFreeSockets: 2 });

const streamResolver = createStreamResolver({
  getYtDlpPath: () => getBinPath('yt-dlp'),
  getCookiesPath: getActiveCookiesPath,
  playerCacheDir: path.join(USER_DATA, 'YtPlayerCache'),
  authOpts,
  httpAgent: keepAliveHttpAgent,
  httpsAgent: keepAliveHttpsAgent,
});

const audioCache = createAudioCache({
  cacheDir: CACHE_DIR,
  db: database,
  streamResolver,
});

const lyricsService = createLyricsService({ db: database, userDataPath: USER_DATA });
const discordRpc = createDiscordRpcManager({ userDataPath: USER_DATA });
const scrobbler = createScrobbler({ getConfig: () => discordRpc.getConfig() });

let mainWindow = null;
let miniWindow = null;
let lastMiniState = null;
let lastMiniPos = null;
let miniFadeTimer = null;
let miniPhaseTimer = null;
let mobileServerInstance = null;
let serverReadyPromise = null;
let ioInstance = null;
let ltRelayInstance = null;
let appTray = null;
let trayNowPlaying = 'NatureSide';
let trayIsPlaying = false;

function refreshTrayMenu() {
  if (!appTray) return;
  try {
    appTray.setToolTip(trayNowPlaying || 'NatureSide');
    const menu = Menu.buildFromTemplate([
      { label: String(trayNowPlaying || 'NatureSide').slice(0, 64), enabled: false },
      { type: 'separator' },
      { label: trayIsPlaying ? 'Pause' : 'Play', click: () => sendToMain('tray-action', 'toggle') },
      { label: 'Next Track', click: () => sendToMain('tray-action', 'next') },
      { label: 'Previous Track', click: () => sendToMain('tray-action', 'prev') },
      { type: 'separator' },
      { label: 'Show NatureSide', click: () => (miniWindow && !miniWindow.isDestroyed() ? expandFromMiniPlayer() : focusWindow(mainWindow)) },
      {
        label: 'Quit NatureSide',
        click: () => {
          app.isQuitting = true;
          app.quit();
        },
      },
    ]);
    appTray.setContextMenu(menu);
  } catch (_) {}
}

function ensureAppTray() {
  if (appTray || process.env.NS_DISABLE_TRAY === '1') return;
  try {
    const iconCandidates = [
      path.join(__dirname, '..', 'icon.png'),
      path.join(process.resourcesPath || '', 'icon.png'),
    ];
    const iconPath = iconCandidates.find((p) => p && fs.existsSync(p));
    if (!iconPath) return;
    let img = nativeImage.createFromPath(iconPath);
    if (img.isEmpty()) return;
    if (process.platform === 'win32') img = img.resize({ width: 16, height: 16 });
    appTray = new Tray(img);
    appTray.on('click', () => (miniWindow && !miniWindow.isDestroyed() ? expandFromMiniPlayer() : focusWindow(mainWindow)));
    appTray.on('double-click', () => (miniWindow && !miniWindow.isDestroyed() ? expandFromMiniPlayer() : focusWindow(mainWindow)));
    refreshTrayMenu();
  } catch (_) {}
}

function sendToMain(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

const downloadManager = createDownloadManager({
  db: database,
  musicDir: MUSIC_DIR,
  streamResolver,
  audioCache,
  innertube,
  getYtDlpPath: () => getBinPath('yt-dlp'),
  getCookiesPath: getActiveCookiesPath,
  authOpts,
  onEvent: (evt) => sendToMain('download-progress', evt),
  onLibraryChanged: () => sendToMain('library-updated'),
});

// ── Together (Metrolist-Style WebSocket Relay & LAN Server Configuration) ─────
let SERVER_PORT = 3000;
const TOGETHER_CONFIG_FILE = path.join(USER_DATA, 'together-config.json');
const LEGACY_TUNNEL_CONFIG_FILE = path.join(USER_DATA, 'tunnel-config.json');

function getDefaultTogetherConfig() {
  return {
    enabled: true,
    username: (os.userInfo?.()?.username || 'Listener').slice(0, 32),
    activeServerUrl: '',
    customServers: [],
    autoApprove: false,
    allowGuestControls: true,
    syncHostVolume: false,
    accessCode: '',
  };
}

function saveTogetherConfigToDisk(config) {
  fs.writeFileSync(TOGETHER_CONFIG_FILE, JSON.stringify(config, null, 2));
}

function sanitizeCustomServers(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const url = String(item.url || '').trim().slice(0, 400);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({
      url,
      name: String(item.name || 'Custom Relay').trim().slice(0, 64) || 'Custom Relay',
      maintainer: String(item.maintainer || '').trim().slice(0, 64),
    });
    if (out.length >= 25) break;
  }
  return out;
}

function loadTogetherConfig() {
  const defaults = getDefaultTogetherConfig();
  if (fs.existsSync(TOGETHER_CONFIG_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(TOGETHER_CONFIG_FILE, 'utf8'));
      return {
        ...defaults,
        enabled: parsed?.enabled !== false,
        username: String(parsed?.username ?? defaults.username).trim().slice(0, 32) || defaults.username,
        activeServerUrl: String(parsed?.activeServerUrl ?? '').trim().slice(0, 400),
        customServers: sanitizeCustomServers(parsed?.customServers),
        autoApprove: Boolean(parsed?.autoApprove),
        syncHostVolume: Boolean(parsed?.syncHostVolume),
        accessCode: String(parsed?.accessCode ?? '').trim().slice(0, 32),
      };
    } catch (e) {
      console.error('[Config] Failed to parse together-config.json:', e.message);
    }
  }
  if (fs.existsSync(LEGACY_TUNNEL_CONFIG_FILE)) {
    try {
      const legacy = JSON.parse(fs.readFileSync(LEGACY_TUNNEL_CONFIG_FILE, 'utf8'));
      if (legacy && typeof legacy.accessCode === 'string') {
        defaults.accessCode = legacy.accessCode.trim();
      }
      fs.unlinkSync(LEGACY_TUNNEL_CONFIG_FILE);
    } catch (_) {}
  }
  try {
    saveTogetherConfigToDisk(defaults);
  } catch (_) {}
  return defaults;
}

let togetherConfig = loadTogetherConfig();
function getAccessCode() { return togetherConfig ? (togetherConfig.accessCode || '') : ''; }

function getLocalIp() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

function getActiveShareUrl() {
  if (mobileServerInstance) return `http://${getLocalIp()}:${SERVER_PORT}`;
  return null;
}

function getServerStatusPayload() {
  const ip = getLocalIp();
  const lanUrl = mobileServerInstance ? `http://${ip}:${SERVER_PORT}` : null;
  const relayWsUrl = mobileServerInstance ? `ws://${ip}:${SERVER_PORT}/ws` : null;
  return {
    isRunning: !!mobileServerInstance,
    url: lanUrl,
    lanUrl,
    relayWsUrl,
    localRelayWsUrl: `ws://127.0.0.1:${SERVER_PORT}/ws`,
    localUrl: `http://127.0.0.1:${SERVER_PORT}`,
    ip,
    port: SERVER_PORT,
  };
}

// ── Playback & Jam State ─────────────────────────────────────────────────────
let playbackState = {
  isPlaying: false,
  currentTime: 0,
  lastUpdated: Date.now(),
  songUrl: null,
  songDetails: null,
};

let jamState = {
  generation: 0,
  videoId: null,
  title: 'Nothing playing yet',
  artist: '',
  thumbnail: '',
  isPlaying: false,
  currentTime: 0,
  duration: 0,
  lastUpdated: Date.now(),
};
let jamQueue = [];

function emitJamSongChanged(io, state) {
  if (!state.videoId) {
    io.emit('jam_song_changed', state);
    return;
  }
  const cleanState = { ...state, streamUrl: null };
  io.emit('jam_song_changed', cleanState);

  const localTrack = database.getTrackById(state.videoId);
  const hasLocal = Boolean(localTrack && !localTrack.deleted && localTrack.file_name && fs.existsSync(path.join(MUSIC_DIR, localTrack.file_name)));
  if (!hasLocal && !streamResolver.getCached(state.videoId)?.url) {
    // Pre-warm resolver + head chunk on Host PC so guests streaming via /api/stream-audio start instantly
    streamResolver.resolve(state.videoId, { priority: 'high' }).catch(() => {});
  }

  // Defer background prefetch until active track has safely begun playback (Desktop triggers on 'playing')
  if (jamQueue.length > 0) {
    const expectedGen = state.generation;
    const ids = jamQueue.slice(0, 2).map((q) => q.videoId);
    const t = setTimeout(() => {
      if (jamState.generation === expectedGen) {
        audioCache.prefetchTracks(ids);
      }
    }, 6500);
    if (typeof t.unref === 'function') t.unref();
  }
}

function startJamTrack(io, video, switchUi = false) {
  if (!video || !video.videoId) return;
  jamState.generation += 1;
  Object.assign(jamState, {
    videoId: video.videoId,
    title: video.title || 'Unknown',
    artist: video.channel || video.artist || '',
    thumbnail: video.thumbnail || `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`,
    currentTime: 0,
    duration: video.duration || 0,
    lastUpdated: Date.now(),
    isPlaying: true,
    clientToken: null,
  });
  emitJamSongChanged(io, jamState);
  if (switchUi) sendToMain('switch-to-jam');
}

function advanceJamQueue(io) {
  if (!jamQueue.length) {
    jamState.isPlaying = false;
    jamState.lastUpdated = Date.now();
    io.emit('jam_state', jamState);
    return;
  }
  const next = jamQueue.shift();
  io.emit('jam_queue_updated', jamQueue);
  startJamTrack(io, next, false);
}

// ── Library Access Helpers ───────────────────────────────────────────────────
let lastReconcileAt = 0;

function getLibrarySongs(forceReconcile = false) {
  const now = Date.now();
  if (forceReconcile || now - lastReconcileAt > 30_000) {
    lastReconcileAt = now;
    database.reconcileTracksWithDisk(MUSIC_DIR);
  }
  const rows = database.listActiveTracks();
  return rows.map((row) => {
    const thumbFile = row.local_thumb_file || '';
    const thumbSmall = thumbFile
      ? `media://thumb/${encodeURIComponent(thumbFile)}?s=200`
      : (row.thumbnail_url ? innertube.withThumbSize(row.thumbnail_url, 'w200-h200-l90-rj') : null);
    const thumbLarge = thumbFile
      ? `media://thumb/${encodeURIComponent(thumbFile)}?s=480`
      : (row.thumbnail_url ? innertube.withThumbSize(row.thumbnail_url, 'w400-h400-l90-rj') : null);

    return {
      id: row.id,
      title: row.title,
      artist: row.artist || 'Unknown Artist',
      album: row.album || '',
      albumArt: thumbSmall,
      albumArtLarge: thumbLarge,
      localThumbFile: thumbFile,
      source: row.source || 'liked',
      addedAt: row.added_at,
      duration: row.duration || 0,
      loudnessDb: row.loudness_db,
      playCount: row.play_count || 0,
      playTime: row.total_seconds || 0,
      fileUrl: `media://music/${encodeURIComponent(row.file_name)}`,
      fileName: row.file_name,
      mimeType: row.mime_type || 'audio/mpeg',
    };
  });
}

function serveLocalFileWithRanges(req, res, filePath, contentTypeFallback = 'audio/mpeg') {
  if (!fs.existsSync(filePath)) return res.sendStatus(404);
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const ext = path.extname(filePath).toLowerCase();
  const mime =
    ext === '.m4a' ? 'audio/mp4' :
    ext === '.opus' || ext === '.ogg' ? 'audio/ogg' :
    ext === '.webm' ? 'audio/webm' :
    ext === '.flac' ? 'audio/flac' :
    contentTypeFallback;

  res.setHeader('Content-Type', mime);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-cache');

  const range = req.headers.range;
  if (range) {
    const match = range.match(/bytes=(\d+)-(\d*)/);
    if (match) {
      const start = Number(match[1]);
      const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
      if (start >= total || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`);
        return res.end();
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', end - start + 1);
      return fs.createReadStream(filePath, { start, end }).pipe(res);
    }
  }

  res.status(200);
  res.setHeader('Content-Length', total);
  return fs.createReadStream(filePath).pipe(res);
}

// ── Mobile / Streaming Server (Express + Socket.IO) ──────────────────────────
function startMobileServer() {
  if (mobileServerInstance) return;

  const serverApp = express();
  const server = http.createServer(serverApp);
  const io = new Server(server, {
    destroyUpgrade: false,
    cors: { origin: '*', methods: ['GET', 'POST'] },
  });
  ioInstance = io;
  const ltRelay = createListenTogetherRelay({ wsPath: '/ws' });
  ltRelayInstance = ltRelay;
  server.on('upgrade', (req, socket, head) => {
    const reqPath = String(req.url || '').split('?')[0];
    if (reqPath.startsWith('/socket.io')) return;
    if (!ltRelay.handleUpgrade(req, socket, head)) {
      socket.destroy();
    }
  });

  function isMobileBrowser(req) {
    const ua = (req.headers['user-agent'] || '').toLowerCase();
    return /android|iphone|ipad|ipod|blackberry|iemobile|opera mini|mobile|phone|tablet/i.test(ua);
  }

  serverApp.use(express.json({ limit: '1mb' }));
  serverApp.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Range, x-access-code');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges, Content-Type');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (req.method === 'OPTIONS') return res.sendStatus(204);

    const isLocal = req.hostname === 'localhost' || req.hostname === '127.0.0.1';
    const code = req.query.code || req.headers['x-access-code'];
    const currentCode = getAccessCode();

    if (!isLocal && currentCode && code !== currentCode) {
      if (req.path.startsWith('/api/') || req.path.startsWith('/music/') || req.path.startsWith('/thumb/')) {
        return res.status(403).json({ error: 'Invalid Access Code.' });
      }
    }

    if (req.path === '/' && isMobileBrowser(req) && req.query.mobile === undefined && req.query.room === undefined) {
      const codeParam = code ? `&code=${encodeURIComponent(String(code))}` : '';
      return res.redirect(`/?mobile=1${codeParam}`);
    }
    next();
  });

  const distReactPath = path.join(__dirname, '..', 'dist-react');
  serverApp.use(express.static(distReactPath));

  serverApp.get('/music/:fileName', (req, res) => {
    const safeName = path.basename(req.params.fileName || '');
    return serveLocalFileWithRanges(req, res, path.join(MUSIC_DIR, safeName));
  });

  serverApp.get('/thumb/:fileName', (req, res) => {
    const safeName = path.basename(req.params.fileName || '');
    const target = path.join(MUSIC_DIR, safeName);
    if (!fs.existsSync(target)) return res.sendStatus(404);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.sendFile(target);
  });

  const localIp = getLocalIp();

  const emitGuestCount = () => {
    let remoteGuests = 0;
    for (const [, s] of io.sockets.sockets) {
      const addr = s.handshake.address || '';
      const isLoc = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
      if (!isLoc) remoteGuests += 1;
    }
    io.emit('jam_clients_count', { remoteGuests, total: io.sockets.sockets.size });
  };

  io.on('connection', (socket) => {
    const token = socket.handshake.query.code;
    const activeCode = getAccessCode();
    const isLocalSocket = socket.handshake.address === '127.0.0.1' || socket.handshake.address === '::1' || socket.handshake.address === '::ffff:127.0.0.1';
    if (!isLocalSocket && activeCode && token !== activeCode) {
      socket.disconnect();
      return;
    }

    socket.emit('jam_song_changed', { ...jamState, streamUrl: null });
    socket.emit('jam_queue_updated', jamQueue);
    emitGuestCount();

    socket.on('disconnect', () => {
      emitGuestCount();
    });

    const fixUrl = (url, details) => {
      if (url && (url.startsWith('file://') || url.startsWith('media://'))) {
        let fileName = details?.fileName;
        if (!fileName) {
          try {
            fileName = path.basename(decodeURIComponent(url.replace(/^(file|media):\/\/[^/]*\/?/, '')));
          } catch (_) {
            fileName = 'unknown.mp3';
          }
        }
        const dynCode = getAccessCode();
        const hostToUse = `${localIp}:${SERVER_PORT}`;
        const codeParam = dynCode ? `?code=${encodeURIComponent(dynCode)}` : '';
        return `http://${hostToUse}/music/${encodeURIComponent(fileName)}${codeParam}`;
      }
      return url;
    };

    socket.on('ping_time', (t0, callback) => {
      if (typeof callback === 'function') callback(t0, Date.now());
    });

    socket.on('play', (data) => {
      playbackState.isPlaying = true;
      playbackState.currentTime = data.currentTime;
      playbackState.lastUpdated = Date.now();
      if (data.songUrl) playbackState.songUrl = fixUrl(data.songUrl, data.songDetails);
      socket.broadcast.emit('play', playbackState);
    });

    socket.on('pause', (data) => {
      playbackState.isPlaying = false;
      playbackState.currentTime = data.currentTime;
      playbackState.lastUpdated = Date.now();
      socket.broadcast.emit('pause', playbackState);
    });

    socket.on('seek', (data) => {
      playbackState.currentTime = data.currentTime;
      playbackState.lastUpdated = Date.now();
      socket.broadcast.emit('seek', playbackState);
    });

    socket.on('change_song', (data) => {
      playbackState.songUrl = fixUrl(data.songUrl, data.songDetails);
      playbackState.songDetails = data.songDetails;
      playbackState.isPlaying = true;
      playbackState.currentTime = 0;
      playbackState.lastUpdated = Date.now();
      socket.broadcast.emit('sync_state', playbackState);
    });

    // Native InnerTube search for Jam guests (no Chromium needed!)
    socket.on('search_yt', async (query) => {
      try {
        const res = await innertube.search({ query, filter: 'songs', authOpts });
        const results = (res.items || [])
          .filter((it) => it.videoId)
          .slice(0, 12)
          .map((it) => ({
            title: it.title,
            channel: it.artist,
            videoId: it.videoId,
            duration: it.duration || null,
            thumbnail: it.thumbnail || `https://img.youtube.com/vi/${it.videoId}/mqdefault.jpg`,
          }));
        if (results.length === 0) socket.emit('search_error', 'No results found. Try different keywords.');
        else socket.emit('search_results', results);
      } catch (e) {
        socket.emit('search_error', 'Search failed. Check your internet connection.');
      }
    });

    const validTrack = (video) =>
      video &&
      typeof video.videoId === 'string' &&
      video.videoId.trim().length >= 2 &&
      video.videoId.length <= 255 &&
      !/[\\/:*?"<>|\r\n\t\0]|\.\./.test(video.videoId) &&
      typeof video.title === 'string';

    socket.on('jam_add_to_queue', (video) => {
      if (!validTrack(video)) return;
      if (!jamState.videoId) return startJamTrack(io, video, false);
      jamQueue.push(video);
      io.emit('jam_queue_updated', jamQueue);
      if (jamQueue.length <= 2) {
        audioCache.prefetchTracks(jamQueue.slice(0, 2).map((q) => q.videoId));
      }
    });

    socket.on('jam_remove_from_queue', (videoId) => {
      const idx = jamQueue.findIndex((q) => q.videoId === videoId);
      if (idx !== -1) {
        jamQueue.splice(idx, 1);
        io.emit('jam_queue_updated', jamQueue);
      }
    });

    socket.on('jam_play_now', (video) => {
      if (validTrack(video)) startJamTrack(io, video, false);
    });

    // Unified Host Playback Sync (Home / Search / Library / PlayerBar -> Guests)
    socket.on('jam_host_sync_track', ({ track, queue: nextQueue, currentTime = 0, isPlaying = true, clientToken = null } = {}) => {
      if (!isLocalSocket || !validTrack(track)) return;
      jamState.generation += 1;
      Object.assign(jamState, {
        videoId: track.videoId,
        title: track.title || 'Unknown',
        artist: track.channel || track.artist || '',
        thumbnail: track.thumbnail || `https://i.ytimg.com/vi/${track.videoId}/hqdefault.jpg`,
        currentTime: Number.isFinite(currentTime) ? currentTime : 0,
        duration: Number.isFinite(track.duration) ? track.duration : 0,
        lastUpdated: Date.now(),
        isPlaying: Boolean(isPlaying),
        clientToken,
      });
      if (Array.isArray(nextQueue)) {
        jamQueue = nextQueue.filter(validTrack).slice(0, 100);
        socket.broadcast.emit('jam_queue_updated', jamQueue);
      }
      emitJamSongChanged(io, jamState);
    });

    socket.on('jam_host_update_queue', (nextQueue) => {
      if (!isLocalSocket || !Array.isArray(nextQueue)) return;
      jamQueue = nextQueue.filter(validTrack).slice(0, 100);
      socket.broadcast.emit('jam_queue_updated', jamQueue);
    });

    socket.on('jam_skip', (generation) => {
      if (generation != null && generation !== jamState.generation) return;
      advanceJamQueue(io);
    });

    socket.on('jam_previous', () => {
      jamState.currentTime = 0;
      jamState.lastUpdated = Date.now();
      io.emit('jam_seeked', { videoId: jamState.videoId, generation: jamState.generation, currentTime: 0 });
    });

    socket.on('jam_seek', (seconds) => {
      if (Number.isFinite(seconds) && seconds >= 0 && seconds <= (jamState.duration || 86400)) {
        jamState.currentTime = seconds;
        jamState.lastUpdated = Date.now();
        io.emit('jam_seeked', { videoId: jamState.videoId, generation: jamState.generation, currentTime: seconds });
      }
    });

    socket.on('jam_set_playing', (desired, generation) => {
      if (typeof desired !== 'boolean' || (generation != null && generation !== jamState.generation)) return;
      jamState.isPlaying = desired;
      jamState.lastUpdated = Date.now();
      io.emit('jam_state', jamState);
    });

    socket.on('jam_toggle_play', () => {
      jamState.isPlaying = !jamState.isPlaying;
      jamState.lastUpdated = Date.now();
      io.emit('jam_state', jamState);
    });

    // Authoritative PC Electron host reports playback clock + ended events
    socket.on('jam_host_progress', ({ videoId, generation, currentTime, duration, isPlaying }) => {
      if (!isLocalSocket) return;
      if (videoId !== jamState.videoId || generation !== jamState.generation) return;
      jamState.currentTime = currentTime || 0;
      if (duration > 0) jamState.duration = duration;
      if (typeof isPlaying === 'boolean') jamState.isPlaying = isPlaying;
      jamState.lastUpdated = Date.now();
      socket.broadcast.emit('jam_state', jamState);
    });

    socket.on('jam_host_ended', ({ videoId, generation }) => {
      if (!isLocalSocket) return;
      if (videoId !== jamState.videoId || generation !== jamState.generation) return;
      advanceJamQueue(io);
    });
  });

  serverApp.get('/api/songs', (req, res) => {
    try {
      const songs = getLibrarySongs();
      const dynCode = getAccessCode();
      const hostToUse = `${localIp}:${SERVER_PORT}`;
      const codeParam = dynCode ? `?code=${encodeURIComponent(dynCode)}` : '';

      const transformedSongs = songs.map((s) => ({
        ...s,
        fileUrl: `http://${hostToUse}/music/${encodeURIComponent(s.fileName)}${codeParam}`,
        albumArt: s.localThumbFile
          ? `http://${hostToUse}/thumb/${encodeURIComponent(s.localThumbFile)}${codeParam}`
          : s.albumArt,
      }));
      res.json(transformedSongs);
    } catch (e) {
      res.status(500).send(e.message);
    }
  });

  serverApp.post('/api/songs/playtime', (req, res) => {
    try {
      const { songId, seconds } = req.body || {};
      if (songId && Number.isFinite(seconds) && seconds > 0) {
        database.recordPlay(songId, seconds, false);
      }
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  serverApp.get('/api/network', (req, res) => {
    const ip = getLocalIp();
    res.json({
      ip,
      port: SERVER_PORT,
      url: `http://${ip}:${SERVER_PORT}`,
      isPublic: false,
    });
  });

  serverApp.get('/api/stats', (req, res) => {
    try {
      const songs = getLibrarySongs();
      const activeDl = downloadManager.getQueue().some((q) => q.status === 'downloading' || q.status === 'queued');
      res.json({ totalSongs: songs.length, status: activeDl ? 'running' : 'idle' });
    } catch (_) {
      res.json({ totalSongs: 0, status: 'idle' });
    }
  });

  serverApp.get('/api/time', (_, res) => {
    res.json({ serverTime: Date.now() });
  });

  // Stream Audio Endpoint: Downloaded file -> Complete LRU Cache -> Direct InnerTube CDN Proxy (+ background cache capture)
  serverApp.get('/api/stream-audio', async (req, res) => {
    const videoId = req.query.v;
    if (!videoId) return res.status(400).send('Missing video ID');

    // 1. Downloaded track on disk
    const track = database.getTrackById(videoId);
    if (track && !track.deleted && track.file_name) {
      const downloadedPath = path.join(MUSIC_DIR, track.file_name);
      if (fs.existsSync(downloadedPath)) {
        return serveLocalFileWithRanges(req, res, downloadedPath, track.mime_type || 'audio/mp4');
      }
    }

    // 2. Complete cached track on disk
    const cachedFile = audioCache.getCachedFile(videoId);
    if (cachedFile) {
      return serveLocalFileWithRanges(req, res, cachedFile.filePath, cachedFile.mime_type || 'audio/webm');
    }

    const scheduleDeferredCapture = (id) => {
      if (!id) return;
      if (!streamResolver._captureTimers) streamResolver._captureTimers = new Map();
      const prev = streamResolver._captureTimers.get(id);
      if (prev) clearTimeout(prev);
      const timer = setTimeout(() => {
        streamResolver._captureTimers?.delete(id);
        audioCache.captureTrack(id).catch(() => {});
      }, 3500);
      if (typeof timer.unref === 'function') timer.unref();
      streamResolver._captureTimers.set(id, timer);
    };

    let aborted = false;
    let activeUpstream = null;
    res.on('close', () => {
      if (!res.writableEnded) {
        aborted = true;
        if (activeUpstream) {
          try { activeUpstream.destroy(); } catch (_) {}
        }
      }
    });

    // Yield background prewarm/prefetch sockets immediately so active playback has full priority
    streamResolver.preemptForPlay?.(videoId);
    audioCache.preemptForPlay?.(videoId);
    if (streamResolver._captureTimers) {
      for (const [cid, t] of streamResolver._captureTimers.entries()) {
        if (cid !== videoId) {
          clearTimeout(t);
          streamResolver._captureTimers.delete(cid);
        }
      }
    }

    // 2.5. Instant RAM 256KB head chunk hit (or share an already-in-flight warm fetch) for prewarmed tracks
    const head = await (streamResolver.getOrAwaitHeadChunk
      ? streamResolver.getOrAwaitHeadChunk(videoId, { maxWaitMs: 850, abortedFn: () => aborted })
      : Promise.resolve(streamResolver.getHeadChunk?.(videoId)));
    if (aborted || res.headersSent) return;
    if (head && req.headers.range) {
      const m = String(req.headers.range).match(/^bytes=(\d+)-(\d*)$/);
      if (m) {
        const start = Number(m[1]);
        const reqEnd = m[2] ? Number(m[2]) : null;
        if (start < head.buf.length && (reqEnd === null || start <= reqEnd)) {
          const end = reqEnd !== null ? Math.min(reqEnd, head.buf.length - 1) : head.buf.length - 1;
          res.status(206);
          res.setHeader('Content-Type', head.mimeType || 'audio/webm');
          res.setHeader('Content-Range', `bytes ${start}-${end}/${head.totalSize}`);
          res.setHeader('Content-Length', String(end - start + 1));
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Cache-Control', 'no-cache');
          res.end(head.buf.subarray(start, end + 1));
          scheduleDeferredCapture(videoId);
          return;
        }
      }
    }

    // 3. Resolve CDN URL and proxy with HTTP 206 Range support
    try {
      const resolved = await streamResolver.resolve(videoId, { priority: 'high' });
      if (aborted || res.headersSent) return;
      if (!resolved?.url) return res.sendStatus(502);

      const proxyPipe = (currentResolved, targetStreamUrl, redirectsLeft = 3, retriesLeft = 3) => {
        if (aborted || res.headersSent) return;
        const mod = targetStreamUrl.startsWith('https') ? https : http;
        const agent = mod === https ? keepAliveHttpsAgent : keepAliveHttpAgent;
        let connectTimeout = null;
        let headerReceived = false;

        let familyOpt = {};
        try {
          const ipParam = new URL(targetStreamUrl).searchParams.get('ip');
          if (ipParam && /^\d{1,3}(\.\d{1,3}){3}$/.test(ipParam)) familyOpt = { family: 4 };
        } catch (_) {}

        const headersForTarget = { ...(currentResolved.headers || {}) };
        const isWebRemixProfile = currentResolved.clientName === 'WEB_REMIX_GUEST' || currentResolved.clientName === 'WEB_REMIX_AUTH';
        if (req.headers.range) {
          const openMatch = isWebRemixProfile && currentResolved.contentLength
            ? String(req.headers.range).match(/^bytes=(\d+)-$/)
            : null;
          if (openMatch) {
            const rStart = Number(openMatch[1]);
            const rEnd = Math.min(rStart + 524287, currentResolved.contentLength - 1);
            headersForTarget.Range = `bytes=${rStart}-${rEnd}`;
          } else {
            headersForTarget.Range = req.headers.range;
          }
        } else if (isWebRemixProfile && currentResolved.contentLength) {
          headersForTarget.Range = `bytes=0-${Math.min(524287, currentResolved.contentLength - 1)}`;
        }

        activeUpstream = mod.get(targetStreamUrl, { headers: headersForTarget, agent, ...familyOpt }, async (upRes) => {
          headerReceived = true;
          if (connectTimeout) { clearTimeout(connectTimeout); connectTimeout = null; }
          if (activeUpstream?.setTimeout) activeUpstream.setTimeout(0);

          if (upRes.statusCode >= 300 && upRes.statusCode < 400 && upRes.headers.location && redirectsLeft > 0) {
            upRes.resume();
            return proxyPipe(currentResolved, upRes.headers.location, redirectsLeft - 1, retriesLeft);
          }
          if ((upRes.statusCode === 403 || upRes.statusCode === 410) && retriesLeft > 0) {
            upRes.resume();
            streamResolver.reportFailure(videoId, currentResolved.profileId);
            try {
              const refreshed = await streamResolver.resolve(videoId, { refresh: true });
              if (!aborted && !res.headersSent && refreshed?.url) {
                return proxyPipe(refreshed, refreshed.url, 3, retriesLeft - 1);
              }
            } catch (_) {}
            if (!aborted && !res.headersSent) res.sendStatus(upRes.statusCode);
            return;
          }
          if (upRes.statusCode >= 400) {
            upRes.resume();
            streamResolver.reportFailure(videoId, currentResolved.profileId);
            if (!res.headersSent) res.sendStatus(upRes.statusCode);
            return;
          }
          res.status(upRes.statusCode || 200);
          ['content-type', 'content-length', 'content-range', 'accept-ranges'].forEach((h) => {
            if (upRes.headers[h]) res.setHeader(h, upRes.headers[h]);
          });
          if (!upRes.headers['accept-ranges']) res.setHeader('Accept-Ranges', 'bytes');
          if (!upRes.headers['content-type']) res.setHeader('Content-Type', currentResolved.mimeType || 'audio/webm');
          res.setHeader('Cache-Control', 'no-cache');
          // Defer full-track disk caching until after <audio> gets its initial playback stream smoothly
          scheduleDeferredCapture(videoId);
          upRes.on('error', () => { if (!aborted) res.destroy(); });
          upRes.pipe(res);
        });

        connectTimeout = setTimeout(() => {
          if (!headerReceived && activeUpstream) {
            try { activeUpstream.destroy(new Error('Upstream connect timeout')); } catch (_) {}
          }
        }, 12000);

        activeUpstream.on('error', () => {
          if (connectTimeout) { clearTimeout(connectTimeout); connectTimeout = null; }
          if (!aborted && !res.headersSent) res.sendStatus(502);
        });
      };

      return proxyPipe(resolved, resolved.url);
    } catch (err) {
      if (!aborted && !res.headersSent) res.status(502).send(err.message);
    }
  });

  serverApp.get('/api/art-proxy', async (req, res) => {
    try {
      const parsed = new URL(String(req.query.u || ''));
      const allowedHost = /(^|\.)(ytimg\.com|googleusercontent\.com|ggpht\.com|youtube\.com)$/i.test(parsed.hostname);
      if (parsed.protocol !== 'https:' || !allowedHost) {
        return res.sendStatus(403);
      }
      const up = await fetch(parsed.toString(), { redirect: 'follow' });
      if (!up.ok) return res.sendStatus(up.status);
      const ct = up.headers.get('content-type') || 'image/jpeg';
      if (!ct.startsWith('image/')) return res.sendStatus(415);
      const buf = Buffer.from(await up.arrayBuffer());
      res.setHeader('Content-Type', ct);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.send(buf);
    } catch (_) {
      return res.sendStatus(502);
    }
  });

  serverApp.get('/api/extract', async (req, res) => {
    const targetUrl = req.query.url || '';
    const match = targetUrl.match(/[?&]v=([^&#]+)/) || targetUrl.match(/youtu\.be\/([^&#]+)/);
    const videoId = match ? match[1] : req.query.v;
    if (!videoId) return res.status(400).json({ error: 'Missing video ID' });

    try {
      const resolved = await streamResolver.resolve(videoId);
      res.json({ title: resolved.title || 'ytmusic', url: resolved.url });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  const isLoopbackAuthReq = (req) => {
    const ip = String(req.socket?.remoteAddress || '');
    const host = String(req.hostname || '').toLowerCase();
    return (
      (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') &&
      (host === '127.0.0.1' || host === 'localhost')
    );
  };

  serverApp.get('/api/auth/pairing-info', (req, res) => {
    if (!isLoopbackAuthReq(req)) {
      return res.status(403).json({ error: 'Localhost only.' });
    }
    return res.json({
      app: 'NatureSide',
      ready: true,
      pairingActive: ytmPairing.hasActiveSession(),
    });
  });

  serverApp.post('/api/auth/pair', async (req, res) => {
    if (!isLoopbackAuthReq(req)) {
      return res.status(403).json({ error: 'Localhost only.' });
    }
    try {
      const codeCheck = ytmPairing.verifyAndConsume(req.body?.code);
      if (!codeCheck.ok) {
        return res.status(403).json({ success: false, error: codeCheck.error });
      }
      const result = await validateAndSaveYTMusicSession({
        userDataPath: USER_DATA,
        cookies: Array.isArray(req.body?.cookies) ? req.body.cookies : null,
        rawInput: typeof req.body?.rawInput === 'string' ? req.body.rawInput : '',
        authUser: req.body?.authUser ?? '0',
        verifyFn: (auth) => innertube.verifyAuthSession(auth),
        computeSapisidHashFn: innertube.computeSapisidHash,
      });
      if (!result.success) {
        return res.status(400).json(result);
      }
      sendToMain('ytm:auth-changed', {
        hasAuth: true,
        accountName: result.accountName,
        channelHandle: result.channelHandle,
        source: 'extension',
      });
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
      return res.json({
        success: true,
        accountName: result.accountName,
        channelHandle: result.channelHandle,
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err?.message || 'Pairing failed.' });
    }
  });

  serverApp.use((req, res, next) => {
    if (!req.path.startsWith('/api') && !req.path.startsWith('/music') && !req.path.startsWith('/thumb') && !req.path.startsWith('/socket.io')) {
      res.sendFile(path.join(distReactPath, 'index.html'));
    } else {
      next();
    }
  });

  let retriedEphemeral = false;
  let resolveReady;
  serverReadyPromise = new Promise((r) => { resolveReady = r; });
  const onListening = () => {
    const addr = server.address();
    if (addr && typeof addr.port === 'number') {
      SERVER_PORT = addr.port;
    }
    resolveReady?.();
    console.log(`Server running at http://${getLocalIp()}:${SERVER_PORT}`);
  };

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && !retriedEphemeral) {
      retriedEphemeral = true;
      console.warn(`[Mobile Server] Port ${SERVER_PORT} is busy; falling back to an available OS port.`);
      server.listen(0, '0.0.0.0', onListening);
      return;
    }
    console.error('[Mobile Server Error]', err);
  });

  server.listen(SERVER_PORT, '0.0.0.0', onListening);

  mobileServerInstance = server;
}

function stopMobileServer() {
  if (ltRelayInstance) {
    ltRelayInstance.dispose();
    ltRelayInstance = null;
  }
  if (mobileServerInstance) {
    mobileServerInstance.close();
    mobileServerInstance = null;
  }
}

// ── Windows: Main & Mini-Player ──────────────────────────────────────────────
const MINI_WIDTH = 376;
const MINI_HEIGHT = 112;

function getDefaultMiniBounds() {
  let x = 24;
  let y = 24;
  try {
    const wa = screen.getPrimaryDisplay()?.workArea;
    if (wa) {
      if (
        lastMiniPos &&
        Number.isFinite(lastMiniPos.x) &&
        Number.isFinite(lastMiniPos.y)
      ) {
        return { width: MINI_WIDTH, height: MINI_HEIGHT, x: lastMiniPos.x, y: lastMiniPos.y };
      }
      x = wa.x + wa.width - MINI_WIDTH - 16;
      y = wa.y + wa.height - MINI_HEIGHT - 22;
    }
  } catch (_) {}
  return { width: MINI_WIDTH, height: MINI_HEIGHT, x, y };
}

function clearMiniTimers() {
  if (miniFadeTimer) {
    clearInterval(miniFadeTimer);
    miniFadeTimer = null;
  }
  if (miniPhaseTimer) {
    clearTimeout(miniPhaseTimer);
    miniPhaseTimer = null;
  }
}

function rampMainOpacity(from, to, durationMs, onDone) {
  if (miniFadeTimer) {
    clearInterval(miniFadeTimer);
    miniFadeTimer = null;
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    onDone?.();
    return;
  }
  if (durationMs <= 16) {
    try { mainWindow.setOpacity(to); } catch (_) {}
    onDone?.();
    return;
  }
  const start = Date.now();
  try { mainWindow.setOpacity(from); } catch (_) {}
  miniFadeTimer = setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      clearInterval(miniFadeTimer);
      miniFadeTimer = null;
      onDone?.();
      return;
    }
    const elapsed = Date.now() - start;
    const t = Math.min(1, elapsed / durationMs);
    const val = from + (to - from) * t;
    try { mainWindow.setOpacity(Math.max(0, Math.min(1, val))); } catch (_) {}
    if (t >= 1) {
      clearInterval(miniFadeTimer);
      miniFadeTimer = null;
      onDone?.();
    }
  }, 16);
}

function closeMiniPlayerWindow() {
  clearMiniTimers();
  if (miniWindow && !miniWindow.isDestroyed()) {
    miniWindow.close();
  }
  miniWindow = null;
}

function createMiniPlayerWindow({ animateFromBounds = null } = {}) {
  const miniBounds = getDefaultMiniBounds();
  if (miniWindow && !miniWindow.isDestroyed()) {
    miniWindow.focus();
    return miniWindow;
  }

  miniWindow = new BrowserWindow({
    width: miniBounds.width,
    height: miniBounds.height,
    x: miniBounds.x,
    y: miniBounds.y,
    frame: false,
    transparent: true,
    hasShadow: false,
    alwaysOnTop: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'miniPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      enableWebSQL: false,
    },
  });
  try { miniWindow.setAlwaysOnTop(true, 'floating'); } catch (_) {}
  try { miniWindow.setVisibleOnAllWorkspaces?.(true); } catch (_) {}
  miniWindow.loadFile(path.join(__dirname, 'miniplayer.html'));
  miniWindow.on('moved', () => {
    if (miniWindow && !miniWindow.isDestroyed()) {
      const b = miniWindow.getBounds();
      lastMiniPos = { x: b.x, y: b.y };
    }
  });
  miniWindow.once('ready-to-show', () => {
    if (miniWindow && !miniWindow.isDestroyed()) {
      if (typeof miniWindow.showInactive === 'function') miniWindow.showInactive();
      else miniWindow.show();
      if (lastMiniState) miniWindow.webContents.send('mini-player:state', lastMiniState);
      if (animateFromBounds) {
        const b = miniWindow.getBounds();
        const mainCx = animateFromBounds.x + animateFromBounds.width / 2;
        const mainCy = animateFromBounds.y + animateFromBounds.height / 2;
        const miniCx = b.x + b.width / 2;
        const miniCy = b.y + b.height / 2;
        miniWindow.webContents.send('mini-player:animate', {
          phase: 'enter-from-main',
          dx: Math.round((mainCx - miniCx) * 0.08),
          dy: Math.round((mainCy - miniCy) * 0.08),
        });
      }
    }
  });
  miniWindow.on('closed', () => {
    miniWindow = null;
    sendToMain('mini-player:open-changed', { open: false });
  });
  sendToMain('mini-player:open-changed', { open: true });
  return miniWindow;
}

function shrinkToMiniPlayer() {
  clearMiniTimers();
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMiniPlayerWindow();
    return;
  }
  const mainBounds = mainWindow.getBounds();
  const miniBounds = (miniWindow && !miniWindow.isDestroyed()) ? miniWindow.getBounds() : getDefaultMiniBounds();

  sendToMain('mini-player:window-transition', {
    phase: 'shrink-to-mini',
    mainBounds,
    miniBounds,
    duration: 320,
  });

  createMiniPlayerWindow({ animateFromBounds: mainBounds });

  miniPhaseTimer = setTimeout(() => {
    miniPhaseTimer = null;
    rampMainOpacity(1, 0, 210, () => {
      if (mainWindow && !mainWindow.isDestroyed() && miniWindow && !miniWindow.isDestroyed()) {
        mainWindow.hide();
        try { mainWindow.setOpacity(1); } catch (_) {}
        sendToMain('mini-player:window-transition', { phase: 'reset' });
      }
    });
  }, 80);
}

function expandFromMiniPlayer() {
  clearMiniTimers();
  const hasMini = Boolean(miniWindow && !miniWindow.isDestroyed());
  const miniBounds = hasMini ? miniWindow.getBounds() : getDefaultMiniBounds();
  if (hasMini) lastMiniPos = { x: miniBounds.x, y: miniBounds.y };
  sendToMain('mini-player:open-changed', { open: false });

  if (mainWindow && !mainWindow.isDestroyed()) {
    const mainBounds = mainWindow.getBounds();
    if (hasMini) {
      const mainCx = mainBounds.x + mainBounds.width / 2;
      const mainCy = mainBounds.y + mainBounds.height / 2;
      const miniCx = miniBounds.x + miniBounds.width / 2;
      const miniCy = miniBounds.y + miniBounds.height / 2;
      miniWindow.webContents.send('mini-player:animate', {
        phase: 'expand-to-main',
        dx: Math.round((mainCx - miniCx) * 0.08),
        dy: Math.round((mainCy - miniCy) * 0.08),
      });
    }

    try { mainWindow.setOpacity(0); } catch (_) {}
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    focusWindow(mainWindow);
    sendToMain('mini-player:window-transition', {
      phase: 'expand-from-mini',
      mainBounds,
      miniBounds,
      duration: 380,
    });
    rampMainOpacity(0, 1, 150);
  }

  if (hasMini) {
    miniPhaseTimer = setTimeout(() => {
      miniPhaseTimer = null;
      if (miniWindow && !miniWindow.isDestroyed()) {
        miniWindow.close();
      }
      miniWindow = null;
    }, 180);
  }
}

function focusWindow(win) {
  if (!win || win.isDestroyed()) return;
  try { win.setOpacity(1); } catch (_) {}
  if (win.isMinimized()) win.restore();
  win.show();
  win.setAlwaysOnTop(true);
  win.focus();
  win.setAlwaysOnTop(false);
  try { app.focus({ steal: true }); } catch (_) {}
}

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed() && miniWindow && !miniWindow.isDestroyed()) {
    expandFromMiniPlayer();
    return;
  }
  focusWindow(mainWindow);
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 880,
    minHeight: 620,
    frame: false,
    backgroundColor: '#0a0a0f',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      enableWebSQL: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.webContents.setBackgroundThrottling(false);

  // Enable native Copy / Cut / Paste context menu whenever text is selected or an input is focused
  mainWindow.webContents.on('context-menu', (_, params) => {
    const hasSelection = Boolean(params.selectionText && params.selectionText.trim().length > 0);
    if (!hasSelection && !params.isEditable) return;
    const template = [];
    if (params.isEditable) {
      template.push({ role: 'cut', enabled: params.editFlags.canCut });
    }
    if (hasSelection || params.isEditable) {
      template.push({ role: 'copy', enabled: params.editFlags.canCopy || hasSelection });
    }
    if (params.isEditable) {
      template.push({ role: 'paste', enabled: params.editFlags.canPaste });
    }
    if (params.isEditable || hasSelection) {
      template.push({ type: 'separator' }, { role: 'selectAll' });
    }
    Menu.buildFromTemplate(template).popup({ window: mainWindow });
  });

  const loadMainRenderer = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (isDev) {
      mainWindow.loadURL('http://localhost:5173');
    } else {
      mainWindow.loadFile(path.join(__dirname, '..', 'dist-react', 'index.html'));
    }
  };
  loadMainRenderer();

  let lastRecoveryAt = 0;
  let unresponsiveTimer = null;
  mainWindow.webContents.on('render-process-gone', (_, details) => {
    console.error('[Renderer Gone]', details?.reason, details?.exitCode);
    if (details?.reason === 'clean-exit') return;
    const now = Date.now();
    if (now - lastRecoveryAt > 5000 && mainWindow && !mainWindow.isDestroyed()) {
      lastRecoveryAt = now;
      setTimeout(loadMainRenderer, 250);
    }
  });
  mainWindow.webContents.on('did-fail-load', (_, errCode, _desc, _url, isMainFrame) => {
    if (isMainFrame && errCode !== -3) {
      const now = Date.now();
      if (now - lastRecoveryAt > 5000) {
        lastRecoveryAt = now;
        setTimeout(loadMainRenderer, 400);
      }
    }
  });
  mainWindow.on('unresponsive', () => {
    console.error('[Window Unresponsive] Scheduling recovery check');
    if (unresponsiveTimer) clearTimeout(unresponsiveTimer);
    unresponsiveTimer = setTimeout(() => {
      unresponsiveTimer = null;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.reloadIgnoringCache();
      }
    }, 10000);
  });
  mainWindow.on('responsive', () => {
    if (unresponsiveTimer) { clearTimeout(unresponsiveTimer); unresponsiveTimer = null; }
  });

  mainWindow.on('close', (e) => {
    if (unresponsiveTimer) { clearTimeout(unresponsiveTimer); unresponsiveTimer = null; }
    const minimizeToTray = Boolean(discordRpc.getConfig()?.minimizeToTray);
    if (minimizeToTray && !app.isQuitting) {
      e.preventDefault();
      ensureAppTray();
      mainWindow.hide();
      mainWindow.webContents?.session?.clearCache?.().catch(() => {});
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    closeMiniPlayerWindow();
  });
  mainWindow.center();
  focusWindow(mainWindow);
  ensureAppTray();
  if (discordRpc.getConfig()?.discordEnabled) {
    discordRpc.reconnect().catch(() => {});
  }
}

// ── External Links & Together Room Config IPC ────────────────────────────────
ipcMain.on('open-external-url', (_, rawUrl) => {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      shell.openExternal(parsed.toString());
    }
  } catch (_) {}
});
ipcMain.on('copy-to-clipboard', (_, text) => clipboard.writeText(text));

ipcMain.handle('together:get-config', () => togetherConfig);
ipcMain.handle('together:save-config', (_, patch = {}) => {
  const prev = togetherConfig || getDefaultTogetherConfig();
  const next = {
    ...prev,
    enabled: patch?.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled !== false,
    username: String(patch?.username ?? prev.username ?? 'Listener').trim().slice(0, 32) || 'Listener',
    activeServerUrl: String(patch?.activeServerUrl ?? prev.activeServerUrl ?? '').trim().slice(0, 400),
    customServers: patch?.customServers !== undefined
      ? sanitizeCustomServers(patch.customServers)
      : sanitizeCustomServers(prev.customServers),
    autoApprove: patch?.autoApprove !== undefined ? Boolean(patch.autoApprove) : Boolean(prev.autoApprove),
    allowGuestControls: patch?.allowGuestControls !== undefined ? Boolean(patch.allowGuestControls) : prev.allowGuestControls !== false,
    syncHostVolume: patch?.syncHostVolume !== undefined ? Boolean(patch.syncHostVolume) : Boolean(prev.syncHostVolume),
    accessCode: String(patch?.accessCode ?? prev.accessCode ?? '').trim().slice(0, 32),
  };
  togetherConfig = next;
  saveTogetherConfigToDisk(next);
  sendToMain('public-url-updated', getActiveShareUrl());
  return { success: true, config: next };
});

ipcMain.on('window-control', (_, action) => {
  if (!mainWindow) return;
  if (action === 'minimize') mainWindow.minimize();
  if (action === 'maximize') {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  }
  if (action === 'close') mainWindow.close();
});
ipcMain.on('log-to-server', (_, msg) => console.log('[Frontend]', msg));

// ── Library & Sync IPC ───────────────────────────────────────────────────────
ipcMain.handle('scan-music', async () => getLibrarySongs());

ipcMain.handle('start-sync', async () => downloadManager.syncLikedAndHistory());

ipcMain.handle('delete-song', async (_, fileName) => {
  try {
    const track = database.getTrackByFileName(fileName);
    const audioPath = path.join(MUSIC_DIR, path.basename(fileName));
    if (fs.existsSync(audioPath)) fs.unlinkSync(audioPath);

    if (track?.local_thumb_file) {
      const thumbPath = path.join(MUSIC_DIR, path.basename(track.local_thumb_file));
      if (fs.existsSync(thumbPath)) fs.unlinkSync(thumbPath);
    } else {
      const base = fileName.slice(0, fileName.length - path.extname(fileName).length);
      for (const ext of ['.jpg', '.jpeg', '.webp', '.png']) {
        const p = path.join(MUSIC_DIR, `${base}${ext}`);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
    }

    if (track) {
      database.markTrackDeleted(track.id, false);
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('keep-song', async (_, songId) => {
  try {
    const track = database.getTrackById(songId);
    if (!track) return { success: false, error: 'Song not found' };
    database.updateTrackSource(songId, 'kept', Date.now());
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('library:list-liked', () => {
  const rows = database.listLikedSongs();
  return rows.map((row) => {
    const rawThumb = row.thumbnail_url || `https://i.ytimg.com/vi/${row.song_id}/hqdefault.jpg`;
    return {
      id: row.song_id,
      videoId: row.song_id,
      title: row.title || 'Unknown Title',
      artist: row.artist || 'Unknown Artist',
      album: row.album || '',
      duration: row.duration || 0,
      source: 'liked',
      likedAt: row.liked_at,
      albumArt: innertube.withThumbSize(rawThumb, 'w200-h200-l90-rj'),
      albumArtLarge: innertube.withThumbSize(rawThumb, 'w400-h400-l90-rj'),
      thumbnail: innertube.withThumbSize(rawThumb, 'w200-h200-l90-rj'),
      thumbnailLarge: innertube.withThumbSize(rawThumb, 'w400-h400-l90-rj'),
    };
  });
});

ipcMain.handle('library:toggle-like', async (_, params = {}) => {
  try {
    const song = params?.song;
    const liked = Boolean(params?.liked);
    if (!song) return { success: false, error: 'Missing song' };
    database.setSongLiked({ song, liked });
    sendToMain('library-updated');
    const vid = String(song.videoId || song.id || '').trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(vid)) {
      innertube.setSongLikeStatus(vid, liked, authOpts).catch(() => {});
    }
    return { success: true, liked };
  } catch (err) {
    return { success: false, error: err?.message || 'Failed to update like status' };
  }
});

// ── Download Queue IPC ───────────────────────────────────────────────────────
ipcMain.handle('download:enqueue', (_, songs) => {
  const list = Array.isArray(songs) ? songs : [songs];
  return downloadManager.enqueueSongs(list);
});
ipcMain.handle('download:get-queue', () => downloadManager.getQueue());
ipcMain.handle('download:pause', (_, songId) => { downloadManager.pauseSong(songId); return { ok: true }; });
ipcMain.handle('download:resume', (_, songId) => { downloadManager.resumeSong(songId); return { ok: true }; });
ipcMain.handle('download:retry', (_, songId) => { downloadManager.retryFailed(songId); return { ok: true }; });
ipcMain.handle('download:cancel', (_, songId) => { downloadManager.cancelSong(songId); return { ok: true }; });
ipcMain.handle('download:pause-all', () => { downloadManager.pauseAll(); return { ok: true }; });
ipcMain.handle('download:resume-all', () => { downloadManager.resumeAll(); return { ok: true }; });
ipcMain.handle('download:clear-completed', () => { downloadManager.clearCompleted(); return { ok: true }; });

function getFolderStatePayload() {
  return {
    currentDir: MUSIC_DIR,
    defaultDir: DEFAULT_MUSIC_DIR,
    isCustom: path.resolve(MUSIC_DIR) !== path.resolve(DEFAULT_MUSIC_DIR),
  };
}

function applyActiveMusicDir(nextDir) {
  const resolvedDir = path.resolve(nextDir);
  if (!fs.existsSync(resolvedDir)) fs.mkdirSync(resolvedDir, { recursive: true });
  MUSIC_DIR = downloadManager.setMusicDir(resolvedDir);
  lastReconcileAt = 0;
  try {
    getLibrarySongs(true);
    sendToMain('library-updated');
  } catch (_) {}
  return getFolderStatePayload();
}

ipcMain.handle('storage:get-download-folder', () => getFolderStatePayload());

ipcMain.handle('storage:choose-download-folder', async () => {
  try {
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const res = await dialog.showOpenDialog(win, {
      title: 'Choose Download Folder',
      defaultPath: MUSIC_DIR,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths?.[0]) {
      return { canceled: true, ...getFolderStatePayload() };
    }
    const chosen = path.resolve(res.filePaths[0]);
    if (!fs.existsSync(chosen)) fs.mkdirSync(chosen, { recursive: true });
    fs.accessSync(chosen, fs.constants.W_OK);
    const state = applyActiveMusicDir(chosen);
    writeRuntimeConfig(USER_DATA, { customMusicDir: state.isCustom ? state.currentDir : null });
    return { canceled: false, ...state };
  } catch (err) {
    return { canceled: false, error: err?.message || 'Folder is not writable', ...getFolderStatePayload() };
  }
});

ipcMain.handle('storage:reset-download-folder', async () => {
  try {
    writeRuntimeConfig(USER_DATA, { customMusicDir: null });
    return { canceled: false, ...applyActiveMusicDir(DEFAULT_MUSIC_DIR) };
  } catch (err) {
    return { canceled: false, error: err?.message || 'Failed to reset folder', ...getFolderStatePayload() };
  }
});

ipcMain.handle('storage:open-download-folder', async () => {
  try {
    if (!fs.existsSync(MUSIC_DIR)) fs.mkdirSync(MUSIC_DIR, { recursive: true });
    const errText = await shell.openPath(MUSIC_DIR);
    return { ok: !errText, error: errText || null, ...getFolderStatePayload() };
  } catch (err) {
    return { ok: false, error: err?.message || 'Could not open folder' };
  }
});

ipcMain.handle('storage:save-track-as', async (_, params = {}) => {
  try {
    const songId = params?.songId ? String(params.songId) : '';
    const fileName = params?.fileName ? String(params.fileName) : '';
    const title = params?.title ? String(params.title) : 'Track';
    const artist = params?.artist ? String(params.artist) : '';
    if (!songId && !fileName) {
      return { success: false, error: 'Missing song identifier' };
    }

    const candidate = await downloadManager.resolveExportCandidate({ songId, fileName });
    if (!candidate) {
      return { success: false, error: 'Unable to locate or resolve audio stream' };
    }

    const ext = candidate.ext || '.m4a';
    const extNoDot = ext.replace(/^\./, '') || 'm4a';
    const displayName = artist && !title.toLowerCase().includes(artist.toLowerCase())
      ? `${title} - ${artist}`
      : title;
    const defaultName = `${sanitizeFileName(displayName)}${ext}`;

    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const dlg = await dialog.showSaveDialog(win, {
      title: 'Save Audio File As',
      defaultPath: path.join(MUSIC_DIR, defaultName),
      filters: [
        { name: `${extNoDot.toUpperCase()} Audio`, extensions: [extNoDot] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (dlg.canceled || !dlg.filePath) {
      return { canceled: true };
    }

    const saved = await downloadManager.exportTrackToPath({
      songId,
      fileName,
      destPath: dlg.filePath,
      resolved: candidate.resolved,
    });
    return saved;
  } catch (err) {
    return { success: false, error: err?.message || 'Failed to save audio file' };
  }
});

ipcMain.handle('playlists:list', () => {
  const pls = database.listPlaylists();
  return pls.map((pl) => {
    const items = (pl.items || []).map((row) => {
      const hasLocalFile = Boolean(row.file_name && !row.track_deleted && fs.existsSync(path.join(MUSIC_DIR, row.file_name)));
      const thumbFile = hasLocalFile ? (row.local_thumb_file || '') : '';
      const rawThumb = row.thumbnail_url || `https://i.ytimg.com/vi/${row.song_id}/hqdefault.jpg`;
      const albumArt = thumbFile
        ? `media://thumb/${encodeURIComponent(thumbFile)}?s=200`
        : innertube.withThumbSize(rawThumb, 'w200-h200-l90-rj');
      const albumArtLarge = thumbFile
        ? `media://thumb/${encodeURIComponent(thumbFile)}?s=480`
        : innertube.withThumbSize(rawThumb, 'w400-h400-l90-rj');
      return {
        id: row.song_id,
        videoId: row.song_id,
        title: row.title,
        artist: row.artist || 'Unknown Artist',
        album: row.album || '',
        duration: row.duration || 0,
        loudnessDb: row.loudness_db ?? null,
        albumArt,
        albumArtLarge,
        thumbnail: albumArt,
        thumbnailLarge: albumArtLarge,
        fileName: hasLocalFile ? row.file_name : '',
        fileUrl: hasLocalFile ? `media://music/${encodeURIComponent(row.file_name)}` : null,
      };
    });
    return {
      ...pl,
      coverArt: items[0]?.albumArt || null,
      items,
    };
  });
});
ipcMain.handle('playlists:create', (_, params) => database.createPlaylist(params || {}));
ipcMain.handle('playlists:rename', (_, params) => database.renamePlaylist(params || {}));
ipcMain.handle('playlists:delete', (_, id) => database.deletePlaylist(id));
ipcMain.handle('playlists:add-song', (_, params) => database.addSongToPlaylist(params || {}));
ipcMain.handle('playlists:remove-song', (_, params) => database.removeSongFromPlaylist(params || {}));
ipcMain.handle('playlists:reorder', (_, params) => database.reorderPlaylistTracks(params || {}));
ipcMain.handle('playlists:upsert-shared', (_, params) => database.upsertPlaylist(params || {}));

ipcMain.handle('mini-player:toggle', () => {
  if (miniWindow && !miniWindow.isDestroyed()) {
    expandFromMiniPlayer();
    return { open: false };
  }
  shrinkToMiniPlayer();
  return { open: true };
});
ipcMain.handle('mini-player:get-open', () => ({
  open: Boolean(miniWindow && !miniWindow.isDestroyed()),
  mainVisible: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()),
}));
ipcMain.on('mini-player:sync-state', (_, state) => {
  lastMiniState = state || null;
  if (miniWindow && !miniWindow.isDestroyed()) {
    miniWindow.webContents.send('mini-player:state', lastMiniState);
  }
});
ipcMain.on('mini-player:ready', () => {
  if (miniWindow && !miniWindow.isDestroyed() && lastMiniState) {
    miniWindow.webContents.send('mini-player:state', lastMiniState);
  }
});
ipcMain.on('mini-player:action', (_, data = {}) => {
  const action = data?.action;
  if (action === 'close' || action === 'focus-main') {
    if (mainWindow && !mainWindow.isDestroyed() && (!mainWindow.isVisible() || action === 'focus-main')) {
      expandFromMiniPlayer();
      return;
    }
    if (miniWindow && !miniWindow.isDestroyed()) {
      miniWindow.webContents.send('mini-player:animate', { phase: 'shrink-close' });
      miniPhaseTimer = setTimeout(() => {
        miniPhaseTimer = null;
        closeMiniPlayerWindow();
      }, 170);
    }
    return;
  }
  sendToMain('mini-player:action', data);
});

// ── Native InnerTube IPC ─────────────────────────────────────────────────────
ipcMain.handle('ytm:home', (_, opts) => innertube.getHome({ ...(opts || {}), authOpts }));
ipcMain.handle('ytm:explore', () => innertube.getExplore({ authOpts }));
ipcMain.handle('ytm:search', (_, opts) => innertube.search({ ...(opts || {}), authOpts }));
ipcMain.handle('ytm:suggestions', (_, query) => innertube.getSearchSuggestions(query, authOpts));
ipcMain.handle('ytm:browse', (_, opts) => innertube.getBrowse({ ...(opts || {}), authOpts }));
ipcMain.handle('ytm:next', (_, opts) => innertube.getNext({ ...(opts || {}), authOpts }));
ipcMain.handle('ytm:auth-status', () => ({ hasAuth: innertube.loadAuthContext(authOpts).hasAuth }));
ipcMain.handle('ytm:resolve-stream', async (_, videoId) => {
  const track = database.getTrackById(videoId);
  if (track && !track.deleted && track.file_name && fs.existsSync(path.join(MUSIC_DIR, track.file_name))) {
    return {
      videoId,
      streamUrl: `media://music/${encodeURIComponent(track.file_name)}`,
      loudnessDb: track.loudness_db,
      cached: true,
    };
  }
  const cached = audioCache.getCachedFile(videoId);
  if (cached) {
    return {
      videoId,
      streamUrl: `http://127.0.0.1:${SERVER_PORT}/api/stream-audio?v=${encodeURIComponent(videoId)}`,
      loudnessDb: cached.loudness_db,
      cached: true,
    };
  }
  const resolved = await streamResolver.resolve(videoId, { priority: 'high' });
  return {
    videoId,
    streamUrl: `http://127.0.0.1:${SERVER_PORT}/api/stream-audio?v=${encodeURIComponent(videoId)}`,
    loudnessDb: resolved.loudnessDb,
    duration: resolved.duration,
    cached: false,
  };
});
ipcMain.handle('ytm:prefetch', (_, videoIds) => {
  audioCache.prefetchTracks(Array.isArray(videoIds) ? videoIds : []);
  return { ok: true };
});
ipcMain.handle('ytm:prewarm-streams', (_, videoIds) => {
  streamResolver.prewarmStreams(Array.isArray(videoIds) ? videoIds : [], {
    isLocalFn: (id) => {
      const t = database.getTrackById(id);
      return Boolean(t && !t.deleted && t.file_name);
    },
  }).catch(() => {});
  return { ok: true };
});

// ── Lyrics & Cache IPC ───────────────────────────────────────────────────────
ipcMain.handle('lyrics:get', (_, params) => lyricsService.getLyrics(params || {}));
ipcMain.handle('lyrics:search-providers', (_, params) => lyricsService.searchAllProviders(params || {}));
ipcMain.handle('lyrics:save-custom', (_, params) => lyricsService.saveCustomLyrics(params || {}));
ipcMain.handle('lyrics:set-offset', (_, params) => lyricsService.setOffset(params || {}));
ipcMain.handle('lyrics:translate', (_, params) => lyricsService.translateLines(params || {}));
ipcMain.handle('cache:stats', () => audioCache.getStats());
ipcMain.handle('cache:clear', () => audioCache.clearAll());

// ── Integrations (Discord RPC, ListenBrainz Scrobbler, System Tray) ─────────
ipcMain.handle('integrations:get-state', () => discordRpc.getPublicState());
ipcMain.handle('integrations:save-config', (_, cfg) => discordRpc.saveConfig(cfg || {}));
ipcMain.handle('integrations:discord-test', () => discordRpc.reconnect());
ipcMain.handle('integrations:discord-login', () => {
  return discordRpc.loginWithExternalBrowser(
    (url) => shell.openExternal(url),
    () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    }
  );
});
ipcMain.handle('integrations:discord-cancel-login', () => {
  discordRpc.cancelLogin();
  return { ok: true };
});
ipcMain.handle('integrations:discord-logout', () => {
  discordRpc.cancelLogin();
  const state = discordRpc.saveConfig({
    discordToken: '',
    discordRefreshToken: '',
    discordTokenExpiresAt: 0,
  });
  return { success: true, state };
});
ipcMain.handle('integrations:update-presence', (_, payload) => {
  const title = payload?.title || '';
  const artist = payload?.artist || '';
  trayNowPlaying = title ? (artist ? `${title} — ${artist}` : title) : 'NatureSide';
  trayIsPlaying = Boolean(payload?.isPlaying);
  refreshTrayMenu();
  discordRpc.updatePresence(payload);
  return { ok: true };
});
ipcMain.handle('integrations:clear-presence', () => {
  trayNowPlaying = 'NatureSide';
  trayIsPlaying = false;
  refreshTrayMenu();
  discordRpc.clearPresence();
  return { ok: true };
});
ipcMain.handle('integrations:scrobble-now', (_, track) => scrobbler.nowPlaying(track || {}));
ipcMain.handle('integrations:scrobble-submit', (_, track) => scrobbler.submitScrobble(track || {}));
ipcMain.handle('tray:set-minimize-to-tray', (_, enabled) => {
  discordRpc.saveConfig({ minimizeToTray: Boolean(enabled) });
  return { ok: true };
});

// ── Community Feedback (Google Forms POST with strict URL & field allowlist) ─
ipcMain.handle('community:submit-feedback', async (_, payload = {}) => {
  try {
    const parsedUrl = new URL(String(payload?.actionUrl || '').trim());
    if (
      parsedUrl.protocol !== 'https:' ||
      parsedUrl.hostname !== 'docs.google.com' ||
      !parsedUrl.pathname.startsWith('/forms/') ||
      !parsedUrl.pathname.endsWith('/formResponse')
    ) {
      return { ok: false, error: 'Invalid Google Form endpoint URL' };
    }

    const params = new URLSearchParams();
    const rawFields = payload?.fields && typeof payload.fields === 'object' ? payload.fields : {};
    let fieldCount = 0;
    for (const [key, val] of Object.entries(rawFields)) {
      if (!/^entry\.\d+$/.test(key)) continue;
      if (fieldCount >= 6) break;
      const cleanVal = String(val ?? '').trim().slice(0, 2000);
      if (cleanVal) {
        params.set(key, cleanVal);
        fieldCount += 1;
      }
    }

    const appInfoEntry = String(payload?.appInfoEntry || '').trim();
    if (/^entry\.\d+$/.test(appInfoEntry) && !params.has(appInfoEntry) && fieldCount < 6) {
      params.set(appInfoEntry, `NatureSide v${app.getVersion()} (${process.platform})`);
      fieldCount += 1;
    }

    if (fieldCount === 0) {
      return { ok: false, error: 'No valid feedback fields provided' };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8500);
    try {
      const res = await net.fetch(parsedUrl.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: params.toString(),
        credentials: 'omit',
        signal: controller.signal,
      });
      let finalHost = parsedUrl.hostname;
      try {
        finalHost = new URL(res.url || parsedUrl.toString()).hostname;
      } catch (_) {}
      if (finalHost === 'accounts.google.com') {
        return {
          ok: false,
          status: 401,
          error: 'Form requires Google sign-in (disable "Limit to 1 response")',
        };
      }
      if (!res.ok) {
        return { ok: false, status: res.status, error: `Form returned HTTP ${res.status}` };
      }
      return { ok: true, status: res.status };
    } finally {
      clearTimeout(timeoutId);
    }
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return {
      ok: false,
      error: isTimeout ? 'Request timed out' : (err?.message || 'Failed to submit feedback'),
    };
  }
});

// ── Stats IPC ────────────────────────────────────────────────────────────────
ipcMain.handle('stats:start-tracking', (_, { songId, title, artist, source, duration }) => {
  listeningTracker.startTracking(songId, title, artist, source, duration);
  return { success: true };
});
ipcMain.handle('stats:pause-tracking', () => { listeningTracker.pauseTracking(); return { success: true }; });
ipcMain.handle('stats:resume-tracking', () => { listeningTracker.resumeTracking(); return { success: true }; });
ipcMain.handle('stats:stop-tracking', (_, { forceCountAsPlay }) => { listeningTracker.stopTracking(forceCountAsPlay); return { success: true }; });
ipcMain.handle('stats:get-overview', () => {
  const overview = database.getTopStats(10);
  if (Array.isArray(overview?.topSongs)) {
    overview.topSongs = overview.topSongs.map((s) => ({
      ...s,
      albumArt: s.local_thumb_file
        ? `media://thumb/${encodeURIComponent(s.local_thumb_file)}?s=200`
        : (s.thumbnail_url ? innertube.withThumbSize(s.thumbnail_url, 'w200-h200-l90-rj') : null),
      fileUrl: s.file_name ? `media://music/${encodeURIComponent(s.file_name)}` : null,
    }));
  }
  return overview;
});

// ── External Browser YouTube Music Auth (No embedded password window) ───────
ipcMain.handle('ytm:get-external-browser-info', () => ytmExternalAuth.getBrowserInfo());

ipcMain.handle('ytm:login-with-external-browser', async () => {
  try {
    const res = await ytmExternalAuth.start();
    if (res?.success) {
      ytmPairing.clearSession();
      sendToMain('ytm:auth-changed', {
        hasAuth: true,
        accountName: res.accountName,
        channelHandle: res.channelHandle,
        source: 'browser',
      });
    }
    return res;
  } catch (err) {
    return { success: false, error: err?.message || 'External browser login failed.' };
  }
});

ipcMain.handle('ytm:cancel-external-browser-login', () => {
  ytmExternalAuth.cancel();
  return { ok: true };
});

ipcMain.handle('ytm:open-external-login', () => {
  shell.openExternal('https://music.youtube.com');
  return { ok: true };
});

ipcMain.handle('ytm:create-pairing-session', async () => {
  if (!mobileServerInstance) startMobileServer();
  if (serverReadyPromise) {
    await Promise.race([serverReadyPromise, new Promise((r) => setTimeout(r, 1500))]);
  }
  const ses = ytmPairing.createSession();
  return { ...ses, port: SERVER_PORT };
});

ipcMain.handle('ytm:clear-pairing-session', () => {
  ytmPairing.clearSession();
  return { ok: true };
});

ipcMain.handle('ytm:import-session', async (_, { rawInput = '', authUser = null } = {}) => {
  try {
    const res = await validateAndSaveYTMusicSession({
      userDataPath: USER_DATA,
      rawInput,
      authUser,
      verifyFn: (auth) => innertube.verifyAuthSession(auth),
      computeSapisidHashFn: innertube.computeSapisidHash,
    });
    if (res.success) {
      ytmPairing.clearSession();
      sendToMain('ytm:auth-changed', {
        hasAuth: true,
        accountName: res.accountName,
        channelHandle: res.channelHandle,
        source: 'manual',
      });
    }
    return res;
  } catch (err) {
    return { success: false, error: err?.message || 'Failed to import YouTube Music session.' };
  }
});

ipcMain.handle('ytm:pick-and-import-cookies-file', async () => {
  try {
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Select cookies.txt or cookie export file',
      properties: ['openFile'],
      filters: [
        { name: 'Cookies Files', extensions: ['txt', 'json'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (picked.canceled || !picked.filePaths?.[0]) {
      return { canceled: true, success: false };
    }
    const content = fs.readFileSync(picked.filePaths[0], 'utf8');
    const res = await validateAndSaveYTMusicSession({
      userDataPath: USER_DATA,
      rawInput: content,
      verifyFn: (auth) => innertube.verifyAuthSession(auth),
      computeSapisidHashFn: innertube.computeSapisidHash,
    });
    if (res.success) {
      ytmPairing.clearSession();
      sendToMain('ytm:auth-changed', {
        hasAuth: true,
        accountName: res.accountName,
        channelHandle: res.channelHandle,
        source: 'file',
      });
    }
    return res;
  } catch (err) {
    return { success: false, error: err?.message || 'Failed to read cookie file.' };
  }
});

ipcMain.handle('ytm:import-firefox', async () => {
  try {
    const Database = require('better-sqlite3');
    const res = await importFromFirefoxProfile({
      userDataPath: USER_DATA,
      DatabaseCtor: Database,
      verifyFn: (auth) => innertube.verifyAuthSession(auth),
      computeSapisidHashFn: innertube.computeSapisidHash,
    });
    if (res.success) {
      ytmPairing.clearSession();
      sendToMain('ytm:auth-changed', {
        hasAuth: true,
        accountName: res.accountName,
        channelHandle: res.channelHandle,
        source: 'firefox',
      });
    }
    return res;
  } catch (err) {
    return { success: false, error: err?.message || 'Firefox import failed.' };
  }
});

ipcMain.handle('ytm:logout', async () => {
  ytmExternalAuth.cancel();
  ytmPairing.clearSession();
  const res = await clearYTMusicSession({
    userDataPath: USER_DATA,
    projectRoot: path.join(__dirname, '..'),
    isPackaged: app.isPackaged,
    clearEmbeddedPartitionFn: async () => {
      const s = session.fromPartition('persist:ytmusic');
      await s.clearStorageData();
    },
  });
  sendToMain('ytm:auth-changed', { hasAuth: false });
  return res;
});

ipcMain.handle('ytm:open-extension-folder', async () => {
  const extDir = app.isPackaged
    ? path.join(process.resourcesPath, 'companion-extension')
    : path.join(__dirname, '..', 'companion-extension');
  if (fs.existsSync(extDir)) {
    await shell.openPath(extDir);
  }
  return { ok: fs.existsSync(extDir), path: extDir };
});

// Legacy refresh-login IPC delegates cleanly to the external-browser Connect modal (never embeds a password window)
ipcMain.handle('refresh-login', async () => {
  sendToMain('ytm:open-connect-modal');
  return { success: false, delegatedToModal: true };
});

let gpuCrashCount = 0;
app.on('child-process-gone', (_, details) => {
  if (details?.type === 'GPU' && details?.reason !== 'clean-exit') {
    gpuCrashCount += 1;
    console.error('[GPU] Process exited unexpectedly:', details.reason, 'count=', gpuCrashCount);
    if (startupRuntimeState.effectiveMode === 'gpu' && gpuCrashCount >= 2) {
      writeRuntimeConfig(USER_DATA, { graphicsMode: 'software', autoFallbackFromGpu: true });
    }
  }
});

// ── Runtime / Performance Mode IPC (Instant 1-click toggle + universal fallback) ─
ipcMain.handle('runtime:get-config', () => resolveEffectiveGraphicsMode(USER_DATA));
ipcMain.handle('runtime:set-graphics-mode', (_, { mode, relaunch = true } = {}) => {
  const nextMode = mode === 'gpu' ? 'gpu' : 'software';
  const saved = writeRuntimeConfig(USER_DATA, { graphicsMode: nextMode, autoFallbackFromGpu: false });
  if (relaunch) {
    setTimeout(() => {
      app.relaunch();
      app.exit(0);
    }, 120);
  }
  return { ...resolveEffectiveGraphicsMode(USER_DATA), saved };
});

// ── Local LAN Server IPC ─────────────────────────────────────────────────────
ipcMain.handle('get-server-status', async () => {
  if (serverReadyPromise) {
    await Promise.race([serverReadyPromise, new Promise((r) => setTimeout(r, 1500))]);
  }
  return getServerStatusPayload();
});

ipcMain.handle('toggle-server', () => {
  if (mobileServerInstance) {
    stopMobileServer();
    return { isRunning: false, ...getServerStatusPayload() };
  }
  startMobileServer();
  return { isRunning: true, ...getServerStatusPayload() };
});

// ── App Lifecycle ─────────────────────────────────────────────────────────────
app.on('child-process-gone', (_, details) => {
  console.error('[Child Process Gone]', details?.type, details?.reason);
});
function getScaledThumbPath(srcPath, safeName, targetSize, srcMtimeMs) {
  try {
    if (!fs.existsSync(THUMB_CACHE_DIR)) fs.mkdirSync(THUMB_CACHE_DIR, { recursive: true });
    const key = crypto.createHash('md5').update(safeName).digest('hex').slice(0, 12);
    const cachePath = path.join(THUMB_CACHE_DIR, `${key}_s${targetSize}.jpg`);
    if (fs.existsSync(cachePath)) {
      const cStat = fs.statSync(cachePath);
      if (cStat.mtimeMs >= srcMtimeMs && cStat.size > 128) return cachePath;
    }
    const img = nativeImage.createFromPath(srcPath);
    if (img.isEmpty()) return srcPath;
    const sz = img.getSize();
    const minDim = Math.min(sz.width || 0, sz.height || 0);
    if (minDim <= targetSize) return srcPath;
    const resizeOpts = (sz.width >= sz.height)
      ? { height: targetSize, quality: 'good' }
      : { width: targetSize, quality: 'good' };
    const jpegBuf = img.resize(resizeOpts).toJPEG(82);
    if (jpegBuf && jpegBuf.length > 128) {
      fs.writeFileSync(cachePath, jpegBuf);
      return cachePath;
    }
  } catch (_) {}
  return srcPath;
}

app.setName('NatureSide');
app.setAppUserModelId(app.isPackaged ? 'com.natureside.app' : 'NatureSide');
app.whenReady().then(() => {
  // Custom media:// protocol handler for zero-base64 local audio & downscaled thumbnails with full 206 Range seeking
  protocol.handle('media', (request) => {
    try {
      const urlObj = new URL(request.url);
      const host = urlObj.hostname;
      const rel = decodeURIComponent(urlObj.pathname.replace(/^\/+/, ''));
      const baseDir = host === 'cache' ? CACHE_DIR : MUSIC_DIR;
      const safeName = path.basename(rel);
      const fullPath = path.join(baseDir, safeName);
      if (!fs.existsSync(fullPath)) return new Response('Not found', { status: 404 });

      const origStat = fs.statSync(fullPath);
      let servePath = fullPath;
      if (host === 'thumb') {
        const reqSize = Number(urlObj.searchParams.get('s'));
        if (Number.isFinite(reqSize) && reqSize >= 64 && reqSize <= 640) {
          servePath = getScaledThumbPath(fullPath, safeName, Math.round(reqSize), origStat.mtimeMs);
        }
      }

      const stat = servePath === fullPath ? origStat : fs.statSync(servePath);
      const total = stat.size;
      const ext = path.extname(servePath).toLowerCase();
      const mime =
        ext === '.m4a' ? 'audio/mp4' :
        ext === '.opus' || ext === '.ogg' ? 'audio/ogg' :
        ext === '.webm' ? 'audio/webm' :
        ext === '.mp3' ? 'audio/mpeg' :
        ext === '.flac' ? 'audio/flac' :
        ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' :
        ext === '.png' ? 'image/png' :
        ext === '.webp' ? 'image/webp' :
        'application/octet-stream';

      const rangeHeader = request.headers.get('range');
      if (rangeHeader) {
        const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
        if (match) {
          const start = Number(match[1]);
          const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
          if (start >= total || start > end) {
            return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
          }
          const nodeStream = fs.createReadStream(servePath, { start, end });
          nodeStream.on('error', () => {});
          const webStream = require('stream').Readable.toWeb(nodeStream);
          return new Response(webStream, {
            status: 206,
            headers: {
              'Content-Type': mime,
              'Content-Range': `bytes ${start}-${end}/${total}`,
              'Content-Length': String(end - start + 1),
              'Accept-Ranges': 'bytes',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
              'Cache-Control': host === 'thumb' ? 'public, max-age=86400' : 'no-cache',
            },
          });
        }
      }

      const nodeStream = fs.createReadStream(servePath);
      nodeStream.on('error', () => {});
      const webStream = require('stream').Readable.toWeb(nodeStream);
      return new Response(webStream, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Content-Length': String(total),
          'Accept-Ranges': 'bytes',
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
          'Cache-Control': host === 'thumb' ? 'public, max-age=86400' : 'no-cache',
        },
      });
    } catch (e) {
      return new Response('Bad request', { status: 400 });
    }
  });

  // Migrate legacy database.json + library_metadata.json non-destructively into SQLite
  try {
    database.migrateLegacyLibrary({
      dbFile: app.isPackaged ? path.join(USER_DATA, 'database.json') : path.join(__dirname, '..', 'database.json'),
      metadataFile: app.isPackaged ? path.join(USER_DATA, 'library_metadata.json') : path.join(__dirname, '..', 'library_metadata.json'),
      musicDir: MUSIC_DIR,
    });
  } catch (e) {
    console.error('[DB] Legacy migration failed:', e.message);
  }

  // Note: streamResolver initializes youtubei.js Player lazily on first online stream resolution to keep idle RAM low.

  // Start local LAN / audio streaming server cleanly without startup wizards.
  startMobileServer();
  createWindow();

  app.on('activate', () => {
    if (!mainWindow) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  app.isQuitting = true;
  closeMiniPlayerWindow();
  try { ytmExternalAuth.cancel(); } catch (_) {}
  try { listeningTracker.stopTracking(false); } catch (_) {}
  try { discordRpc.clearPresence(); } catch (_) {}
  try { discordRpc.disconnect(); } catch (_) {}
  try { if (appTray) { appTray.destroy(); appTray = null; } } catch (_) {}
  try { stopMobileServer(); } catch (_) {}
  try { streamResolver.clearCache(); } catch (_) {}
});
