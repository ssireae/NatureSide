/**
 * sync-ipc.js — CLI/IPC entry wrapper using the upgraded InnerTube + parallel range downloader.
 */
const path = require('path');

const isPackaged = process.env.IS_PACKAGED === 'true';
const userDataPath = process.env.USER_DATA_PATH || path.join(__dirname);
const resourcesPath = process.env.RESOURCES_PATH || __dirname;
const MUSIC_DIR = isPackaged ? path.join(userDataPath, 'MyMusic') : path.join(__dirname, 'MyMusic');
const CACHE_DIR = path.join(userDataPath, 'AudioCache');

if (!process.env.NATURESIDE_DB_PATH) {
  process.env.NATURESIDE_DB_PATH = isPackaged
    ? path.join(userDataPath, 'listening_stats.db')
    : path.join(__dirname, 'listening_stats.db');
}

const database = require('./electron/database');
const innertube = require('./electron/innertube');
const { createStreamResolver } = require('./electron/streamResolver');
const { createAudioCache } = require('./electron/audioCache');
const { createDownloadManager } = require('./electron/downloadManager');

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

async function run() {
  database.migrateLegacyLibrary({
    dbFile: isPackaged ? path.join(userDataPath, 'database.json') : path.join(__dirname, 'database.json'),
    metadataFile: isPackaged ? path.join(userDataPath, 'library_metadata.json') : path.join(__dirname, 'library_metadata.json'),
    musicDir: MUSIC_DIR,
  });

  const authOpts = { userDataPath, resourcesPath };
  const getYtDlpPath = () => {
    if (process.env.YTDLP_PATH) return process.env.YTDLP_PATH;
    const bundled = path.join(__dirname, 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
    return require('fs').existsSync(bundled) ? bundled : 'yt-dlp';
  };
  const getCookiesPath = () => {
    const p1 = path.join(userDataPath, 'cookies.txt');
    if (require('fs').existsSync(p1)) return p1;
    const p2 = path.join(__dirname, 'cookies.txt');
    return require('fs').existsSync(p2) ? p2 : null;
  };
  const streamResolver = createStreamResolver({
    getYtDlpPath,
    getCookiesPath,
    authOpts,
  });
  const audioCache = createAudioCache({ cacheDir: CACHE_DIR, db: database, streamResolver });
  const dm = createDownloadManager({
    db: database,
    musicDir: MUSIC_DIR,
    streamResolver,
    audioCache,
    innertube,
    getYtDlpPath,
    getCookiesPath,
    authOpts,
    onEvent: (evt) => {
      if (evt.type !== 'queue_updated') emit(evt);
    },
  });

  const res = await dm.syncLikedAndHistory();
  if (!res.success) {
    process.exit(1);
  }

  // Wait until concurrent downloads finish before exiting CLI process
  while (dm.getQueue().some((q) => q.status === 'queued' || q.status === 'downloading')) {
    await new Promise((r) => setTimeout(r, 300));
  }
  emit({ type: 'done', message: 'Sync complete!' });
}

run().catch((err) => {
  emit({ type: 'error', message: err.message });
  process.exit(1);
});
