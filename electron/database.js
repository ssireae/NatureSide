const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

let electronApp = null;
try {
  const electron = require('electron');
  if (electron && electron.app) electronApp = electron.app;
} catch (_) {}

const AUDIO_EXTENSIONS = new Set(['.mp3', '.m4a', '.opus', '.ogg', '.webm', '.flac', '.aac']);
const THUMB_EXTENSIONS = ['.jpg', '.jpeg', '.webp', '.png'];

function resolveDefaultDbPath() {
  if (process.env.NATURESIDE_DB_PATH) return process.env.NATURESIDE_DB_PATH;
  if (electronApp) return path.join(electronApp.getPath('userData'), 'listening_stats.db');
  return path.join(__dirname, '..', 'listening_stats.db');
}

function createDatabase(dbPath = resolveDefaultDbPath()) {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('cache_size = -1500');
  db.pragma('mmap_size = 0');
  db.pragma('wal_autocheckpoint = 100');
  db.pragma('temp_store = MEMORY');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS songs (
      id TEXT PRIMARY KEY,
      title TEXT,
      artist TEXT,
      source TEXT
    );

    CREATE TABLE IF NOT EXISTS listening_stats (
      song_id TEXT PRIMARY KEY,
      play_count INTEGER DEFAULT 0,
      total_seconds REAL DEFAULT 0,
      last_played_at INTEGER,
      FOREIGN KEY (song_id) REFERENCES songs(id)
    );
    CREATE INDEX IF NOT EXISTS idx_listening_stats_seconds ON listening_stats(total_seconds DESC);
    CREATE INDEX IF NOT EXISTS idx_songs_artist ON songs(artist);

    CREATE TABLE IF NOT EXISTS tracks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      artist TEXT DEFAULT '',
      album TEXT DEFAULT '',
      thumbnail_url TEXT DEFAULT '',
      local_thumb_file TEXT DEFAULT '',
      file_name TEXT NOT NULL,
      mime_type TEXT DEFAULT '',
      itag INTEGER,
      file_size INTEGER DEFAULT 0,
      duration REAL DEFAULT 0,
      loudness_db REAL,
      source TEXT DEFAULT 'liked',
      added_at INTEGER NOT NULL,
      deleted INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_tracks_deleted_source ON tracks(deleted, source);
    CREATE INDEX IF NOT EXISTS idx_tracks_file_name ON tracks(file_name);

    CREATE TABLE IF NOT EXISTS download_queue (
      song_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      artist TEXT DEFAULT '',
      album TEXT DEFAULT '',
      thumbnail_url TEXT DEFAULT '',
      duration REAL DEFAULT 0,
      source TEXT DEFAULT 'manual',
      status TEXT NOT NULL,
      progress REAL DEFAULT 0,
      downloaded_bytes INTEGER DEFAULT 0,
      total_bytes INTEGER DEFAULT 0,
      error TEXT,
      attempts INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_download_queue_status ON download_queue(status, created_at);

    CREATE TABLE IF NOT EXISTS audio_cache (
      song_id TEXT PRIMARY KEY,
      file_name TEXT NOT NULL,
      mime_type TEXT DEFAULT '',
      itag INTEGER,
      file_size INTEGER DEFAULT 0,
      loudness_db REAL,
      cached_at INTEGER NOT NULL,
      last_accessed_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audio_cache_lru ON audio_cache(last_accessed_at);

    CREATE TABLE IF NOT EXISTS lyrics_cache (
      song_id TEXT PRIMARY KEY,
      title TEXT,
      artist TEXT,
      synced_lrc TEXT,
      plain_lyrics TEXT,
      source TEXT,
      fetched_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS playlists (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS playlist_items (
      playlist_id TEXT NOT NULL,
      song_id TEXT NOT NULL,
      title TEXT NOT NULL,
      artist TEXT DEFAULT '',
      album TEXT DEFAULT '',
      thumbnail_url TEXT DEFAULT '',
      duration REAL DEFAULT 0,
      position INTEGER NOT NULL,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (playlist_id, song_id),
      FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_playlist_items_order ON playlist_items(playlist_id, position, added_at);

    CREATE TABLE IF NOT EXISTS liked_songs (
      song_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      artist TEXT DEFAULT '',
      album TEXT DEFAULT '',
      thumbnail_url TEXT DEFAULT '',
      duration REAL DEFAULT 0,
      liked_at INTEGER NOT NULL
    );
  `);

  const lyricsCols = db.prepare(`PRAGMA table_info(lyrics_cache)`).all().map((c) => c.name);
  if (!lyricsCols.includes('raw_format')) db.exec(`ALTER TABLE lyrics_cache ADD COLUMN raw_format TEXT DEFAULT 'lrc'`);
  if (!lyricsCols.includes('raw_payload')) db.exec(`ALTER TABLE lyrics_cache ADD COLUMN raw_payload TEXT DEFAULT ''`);
  if (!lyricsCols.includes('offset_ms')) db.exec(`ALTER TABLE lyrics_cache ADD COLUMN offset_ms INTEGER DEFAULT 0`);
  if (!lyricsCols.includes('songwriters')) db.exec(`ALTER TABLE lyrics_cache ADD COLUMN songwriters TEXT DEFAULT ''`);

  const stmtUpsertSong = db.prepare(`
    INSERT INTO songs (id, title, artist, source)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      artist = excluded.artist,
      source = excluded.source
  `);

  const stmtGetStats = db.prepare(`SELECT * FROM listening_stats WHERE song_id = ?`);
  const stmtInsertStats = db.prepare(`
    INSERT INTO listening_stats (song_id, play_count, total_seconds, last_played_at)
    VALUES (?, ?, ?, ?)
  `);
  const stmtUpdateStats = db.prepare(`
    UPDATE listening_stats
    SET play_count = play_count + ?,
        total_seconds = total_seconds + ?,
        last_played_at = ?
    WHERE song_id = ?
  `);
  const stmtGetTopSongs = db.prepare(`
    SELECT s.id, s.title, s.artist, s.source, ls.play_count, ls.total_seconds, ls.last_played_at,
           COALESCE(t.local_thumb_file, '') AS local_thumb_file,
           COALESCE(t.thumbnail_url, '') AS thumbnail_url,
           COALESCE(t.file_name, '') AS file_name
    FROM listening_stats ls
    JOIN songs s ON ls.song_id = s.id
    LEFT JOIN tracks t ON ls.song_id = t.id AND t.deleted = 0
    WHERE ls.total_seconds > 0
    ORDER BY ls.total_seconds DESC
    LIMIT ?
  `);
  const stmtStatsAggregates = db.prepare(`
    SELECT
      SUM(total_seconds) as totalSeconds,
      SUM(play_count) as totalPlays,
      COUNT(DISTINCT song_id) as uniquePlayed
    FROM listening_stats
    WHERE total_seconds > 0
  `);
  const stmtTopArtists = db.prepare(`
    SELECT s.artist as name, SUM(ls.total_seconds) as time
    FROM listening_stats ls
    JOIN songs s ON ls.song_id = s.id
    WHERE ls.total_seconds > 0 AND s.artist IS NOT NULL AND s.artist != ''
    GROUP BY s.artist
    ORDER BY time DESC
    LIMIT 5
  `);
  const stmtGetAllSongsWithStats = db.prepare(`
    SELECT s.id, s.title, s.artist, s.source, ls.play_count, ls.total_seconds
    FROM songs s
    LEFT JOIN listening_stats ls ON s.id = ls.song_id
  `);

  const stmtGetMeta = db.prepare(`SELECT value FROM app_meta WHERE key = ?`);
  const stmtSetMeta = db.prepare(`
    INSERT INTO app_meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);

  const stmtUpsertTrack = db.prepare(`
    INSERT INTO tracks (
      id, title, artist, album, thumbnail_url, local_thumb_file, file_name,
      mime_type, itag, file_size, duration, loudness_db, source, added_at, deleted
    ) VALUES (
      @id, @title, @artist, @album, @thumbnail_url, @local_thumb_file, @file_name,
      @mime_type, @itag, @file_size, @duration, @loudness_db, @source, @added_at, @deleted
    )
    ON CONFLICT(id) DO UPDATE SET
      title = COALESCE(NULLIF(excluded.title, ''), tracks.title),
      artist = COALESCE(NULLIF(excluded.artist, ''), tracks.artist),
      album = COALESCE(NULLIF(excluded.album, ''), tracks.album),
      thumbnail_url = COALESCE(NULLIF(excluded.thumbnail_url, ''), tracks.thumbnail_url),
      local_thumb_file = COALESCE(NULLIF(excluded.local_thumb_file, ''), tracks.local_thumb_file),
      file_name = CASE WHEN excluded.file_name != '' THEN excluded.file_name ELSE tracks.file_name END,
      mime_type = COALESCE(NULLIF(excluded.mime_type, ''), tracks.mime_type),
      itag = COALESCE(excluded.itag, tracks.itag),
      file_size = CASE WHEN excluded.file_size > 0 THEN excluded.file_size ELSE tracks.file_size END,
      duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE tracks.duration END,
      loudness_db = COALESCE(excluded.loudness_db, tracks.loudness_db),
      source = excluded.source,
      added_at = CASE WHEN excluded.added_at > 0 THEN excluded.added_at ELSE tracks.added_at END,
      deleted = excluded.deleted
  `);

  const stmtListActiveTracks = db.prepare(`
    SELECT t.*, COALESCE(ls.play_count, 0) AS play_count, COALESCE(ls.total_seconds, 0) AS total_seconds
    FROM tracks t
    LEFT JOIN listening_stats ls ON t.id = ls.song_id
    WHERE t.deleted = 0 AND t.file_name != ''
    ORDER BY t.title COLLATE NOCASE ASC
  `);
  const stmtGetTrackById = db.prepare(`SELECT * FROM tracks WHERE id = ?`);
  const stmtGetTrackByFileName = db.prepare(`SELECT * FROM tracks WHERE file_name = ? LIMIT 1`);
  const stmtGetKnownTrackIds = db.prepare(`SELECT id, source, deleted, file_name, added_at FROM tracks`);
  const stmtMarkTrackDeletedById = db.prepare(`UPDATE tracks SET deleted = 1, file_name = '', local_thumb_file = '' WHERE id = ?`);
  const stmtHardDeleteTrackById = db.prepare(`DELETE FROM tracks WHERE id = ?`);
  const stmtUpdateTrackSource = db.prepare(`UPDATE tracks SET source = ?, added_at = ? WHERE id = ?`);
  const stmtGetExpiredRecent = db.prepare(`SELECT * FROM tracks WHERE deleted = 0 AND source = 'recent' AND added_at < ?`);

  const stmtUpsertQueueItem = db.prepare(`
    INSERT INTO download_queue (
      song_id, title, artist, album, thumbnail_url, duration, source,
      status, progress, downloaded_bytes, total_bytes, error, attempts, created_at, updated_at
    ) VALUES (
      @song_id, @title, @artist, @album, @thumbnail_url, @duration, @source,
      @status, @progress, @downloaded_bytes, @total_bytes, @error, @attempts, @created_at, @updated_at
    )
    ON CONFLICT(song_id) DO UPDATE SET
      title = excluded.title,
      artist = excluded.artist,
      album = excluded.album,
      thumbnail_url = excluded.thumbnail_url,
      duration = excluded.duration,
      source = excluded.source,
      status = excluded.status,
      progress = excluded.progress,
      downloaded_bytes = excluded.downloaded_bytes,
      total_bytes = excluded.total_bytes,
      error = excluded.error,
      attempts = excluded.attempts,
      updated_at = excluded.updated_at
  `);
  const stmtGetQueue = db.prepare(`SELECT * FROM download_queue ORDER BY created_at ASC`);
  const stmtGetQueueItem = db.prepare(`SELECT * FROM download_queue WHERE song_id = ?`);
  const stmtUpdateQueueStatus = db.prepare(`
    UPDATE download_queue
    SET status = ?, progress = ?, downloaded_bytes = ?, total_bytes = ?, error = ?, attempts = ?, updated_at = ?
    WHERE song_id = ?
  `);
  const stmtResetRunningDownloads = db.prepare(`
    UPDATE download_queue SET status = 'queued', error = NULL, updated_at = ? WHERE status = 'downloading'
  `);
  const stmtDeleteQueueItem = db.prepare(`DELETE FROM download_queue WHERE song_id = ?`);
  const stmtClearCompletedQueue = db.prepare(`DELETE FROM download_queue WHERE status IN ('completed', 'cancelled')`);

  const stmtUpsertCache = db.prepare(`
    INSERT INTO audio_cache (song_id, file_name, mime_type, itag, file_size, loudness_db, cached_at, last_accessed_at)
    VALUES (@song_id, @file_name, @mime_type, @itag, @file_size, @loudness_db, @cached_at, @last_accessed_at)
    ON CONFLICT(song_id) DO UPDATE SET
      file_name = excluded.file_name,
      mime_type = excluded.mime_type,
      itag = excluded.itag,
      file_size = excluded.file_size,
      loudness_db = COALESCE(excluded.loudness_db, audio_cache.loudness_db),
      last_accessed_at = excluded.last_accessed_at
  `);
  const stmtGetCacheEntry = db.prepare(`SELECT * FROM audio_cache WHERE song_id = ?`);
  const stmtTouchCache = db.prepare(`UPDATE audio_cache SET last_accessed_at = ? WHERE song_id = ?`);
  const stmtDeleteCache = db.prepare(`DELETE FROM audio_cache WHERE song_id = ?`);
  const stmtListCacheLru = db.prepare(`SELECT * FROM audio_cache ORDER BY last_accessed_at ASC`);
  const stmtCacheSummary = db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(file_size), 0) AS totalBytes FROM audio_cache`);
  const stmtClearCacheTable = db.prepare(`DELETE FROM audio_cache`);

  const stmtGetLyrics = db.prepare(`SELECT * FROM lyrics_cache WHERE song_id = ?`);
  const stmtUpsertLyrics = db.prepare(`
    INSERT INTO lyrics_cache (song_id, title, artist, synced_lrc, plain_lyrics, source, raw_format, raw_payload, songwriters, offset_ms, fetched_at)
    VALUES (@song_id, @title, @artist, @synced_lrc, @plain_lyrics, @source, @raw_format, @raw_payload, @songwriters, COALESCE(@offset_ms, 0), @fetched_at)
    ON CONFLICT(song_id) DO UPDATE SET
      title = excluded.title,
      artist = excluded.artist,
      synced_lrc = excluded.synced_lrc,
      plain_lyrics = excluded.plain_lyrics,
      source = excluded.source,
      raw_format = excluded.raw_format,
      raw_payload = excluded.raw_payload,
      songwriters = excluded.songwriters,
      offset_ms = COALESCE(@offset_ms, lyrics_cache.offset_ms),
      fetched_at = excluded.fetched_at
  `);
  const stmtSetLyricsOffset = db.prepare(`
    INSERT INTO lyrics_cache (song_id, title, artist, synced_lrc, plain_lyrics, source, raw_format, raw_payload, songwriters, offset_ms, fetched_at)
    VALUES (@song_id, '', '', '', '', '', 'lrc', '', '', @offset_ms, @fetched_at)
    ON CONFLICT(song_id) DO UPDATE SET
      offset_ms = excluded.offset_ms
  `);

  function upsertSong(id, title, artist, source) {
    try {
      stmtUpsertSong.run(id, title || 'Unknown Title', artist || 'Unknown Artist', source || 'local');
    } catch (err) {
      console.error('[DB] Failed to upsert song:', err);
    }
  }

  function recordPlay(songId, seconds, countAsPlay) {
    const incrementPlay = countAsPlay ? 1 : 0;
    const now = Date.now();
    const txn = db.transaction(() => {
      const existing = stmtGetStats.get(songId);
      if (existing) {
        stmtUpdateStats.run(incrementPlay, seconds, now, songId);
      } else {
        stmtInsertStats.run(songId, incrementPlay, seconds, now);
      }
    });
    try {
      txn();
    } catch (err) {
      console.error('[DB] Failed to record play:', err);
    }
  }

  function getSongStats(songId) {
    try {
      return stmtGetStats.get(songId) || null;
    } catch (err) {
      console.error('[DB] Failed to get song stats:', err);
      return null;
    }
  }

  function getTopStats(limit = 10) {
    try {
      const topSongs = stmtGetTopSongs.all(limit);
      const aggregates = stmtStatsAggregates.get();
      const topArtistsList = stmtTopArtists.all();

      return {
        totalSeconds: aggregates?.totalSeconds || 0,
        totalPlays: aggregates?.totalPlays || 0,
        uniquePlayed: aggregates?.uniquePlayed || 0,
        topSongs,
        topArtists: topArtistsList,
      };
    } catch (err) {
      console.error('[DB] Failed to get top stats:', err);
      return { totalSeconds: 0, totalPlays: 0, uniquePlayed: 0, topSongs: [], topArtists: [] };
    }
  }

  function getAllSongsStatsMap() {
    try {
      const list = stmtGetAllSongsWithStats.all();
      const map = {};
      list.forEach((item) => {
        map[item.id] = {
          playCount: item.play_count || 0,
          playTime: item.total_seconds || 0,
        };
      });
      return map;
    } catch (err) {
      console.error('[DB] Failed to get all songs stats map:', err);
      return {};
    }
  }

  function normalizeTitleStr(str) {
    return (str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function findMetaMatchForFile(fileName, metadataValues) {
    const ext = path.extname(fileName);
    const titleWithoutExt = fileName.slice(0, fileName.length - ext.length).toLowerCase();
    const normTitle = normalizeTitleStr(titleWithoutExt);

    // Match explicit [VIDEO_ID] suffix if present (new downloads embed [id] cleanly when colliding)
    const idBracketMatch = fileName.match(/\[([a-zA-Z0-9_-]{11})\]\.[^.]+$/);
    if (idBracketMatch) {
      const exactById = metadataValues.find((e) => e && e.id === idBracketMatch[1]);
      if (exactById) return exactById;
    }

    if (!normTitle) return null;
    const ignoreList = new Set([
      'official', 'video', 'music', 'lyrics', 'lyric', 'audio', 'full', 'song',
      'remix', 'cover', 'live', 'hq', 'hd', '4k', '1080p', 'feat', 'ft', 'with',
      'version', 'slowed', 'reverb', 'sped', 'up', 'nightcore', 'mashup', 'original',
      'karaoke', 'instrumental', 'theme', 'ost', 'soundtrack', 'the', 'you', 'and',
      'are', 'for', 'your', 'that', 'this', 'from', 'out', 'not', 'but', 'what',
    ]);
    const getTokens = (str) =>
      str
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !ignoreList.has(t));

    let bestMatch = null;
    let bestScore = 0;

    for (const entry of metadataValues) {
      if (!entry || !entry.title) continue;
      const entryTitle = entry.title.toLowerCase();
      const entrySanitized = entry.title.replace(/[\\\/:*?"<>|]/g, '_').toLowerCase();
      if (titleWithoutExt === entryTitle || titleWithoutExt === entrySanitized) return entry;

      if (titleWithoutExt.includes(entryTitle)) {
        const score = 80 + (entryTitle.length / titleWithoutExt.length) * 10;
        if (score > bestScore) { bestScore = score; bestMatch = entry; }
      } else if (entryTitle.includes(titleWithoutExt)) {
        const score = 70 + (titleWithoutExt.length / entryTitle.length) * 10;
        if (score > bestScore) { bestScore = score; bestMatch = entry; }
      }

      const normEntry = normalizeTitleStr(entry.title);
      if (normEntry) {
        if (normTitle.includes(normEntry)) {
          const score = 50 + (normEntry.length / normTitle.length) * 10;
          if (score > bestScore) { bestScore = score; bestMatch = entry; }
        } else if (normEntry.includes(normTitle)) {
          const score = 40 + (normTitle.length / normEntry.length) * 10;
          if (score > bestScore) { bestScore = score; bestMatch = entry; }
        }
      }

      const entryTokens = getTokens(entry.title);
      const fileTokens = getTokens(titleWithoutExt);
      if (entryTokens.length > 0 && fileTokens.length > 0) {
        const intersection = entryTokens.filter((t) => fileTokens.includes(t));
        const overlapRatio = intersection.length / entryTokens.length;
        if (overlapRatio >= 0.6) {
          const score = 20 + overlapRatio * 20;
          if (score > bestScore) { bestScore = score; bestMatch = entry; }
        }
      }
    }
    return bestMatch;
  }

  function findThumbOnDisk(musicDir, audioFileName, fileSet) {
    const base = audioFileName.slice(0, audioFileName.length - path.extname(audioFileName).length);
    for (const ext of THUMB_EXTENSIONS) {
      const candidate = `${base}${ext}`;
      if (fileSet ? fileSet.has(candidate) : fs.existsSync(path.join(musicDir, candidate))) {
        return candidate;
      }
    }
    return '';
  }

  function inferMimeType(fileName) {
    const ext = path.extname(fileName).toLowerCase();
    switch (ext) {
      case '.mp3': return 'audio/mpeg';
      case '.m4a': return 'audio/mp4';
      case '.opus':
      case '.ogg': return 'audio/ogg';
      case '.webm': return 'audio/webm';
      case '.flac': return 'audio/flac';
      case '.aac': return 'audio/aac';
      default: return 'audio/mpeg';
    }
  }

  function migrateLegacyLibrary({ dbFile, metadataFile, musicDir }) {
    const alreadyMigrated = stmtGetMeta.get('legacy_migrated_v1');
    if (alreadyMigrated?.value === '1') {
      return reconcileTracksWithDisk(musicDir);
    }

    let legacyIds = [];
    if (dbFile && fs.existsSync(dbFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
        if (Array.isArray(parsed)) legacyIds = parsed;
      } catch (e) {
        console.warn('[DB] Failed to parse legacy database.json:', e.message);
      }
    }

    let legacyMeta = {};
    if (metadataFile && fs.existsSync(metadataFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(metadataFile, 'utf8'));
        if (parsed && typeof parsed === 'object') legacyMeta = parsed;
      } catch (e) {
        console.warn('[DB] Failed to parse legacy library_metadata.json:', e.message);
      }
    }

    const metaValues = Object.values(legacyMeta);
    const allFiles = fs.existsSync(musicDir) ? fs.readdirSync(musicDir) : [];
    const fileSet = new Set(allFiles);
    const audioFiles = allFiles.filter((f) => AUDIO_EXTENSIONS.has(path.extname(f).toLowerCase()));

    const matchedIds = new Set();
    // Sort so primary formats (.mp3, .m4a, .opus) claim metadata IDs before .webm duplicates
    const sortedAudioFiles = [...audioFiles].sort((a, b) => {
      const aWebm = a.toLowerCase().endsWith('.webm') ? 1 : 0;
      const bWebm = b.toLowerCase().endsWith('.webm') ? 1 : 0;
      if (aWebm !== bWebm) return aWebm - bWebm;
      return a.localeCompare(b);
    });

    const txn = db.transaction(() => {
      for (const fileName of sortedAudioFiles) {
        const fullPath = path.join(musicDir, fileName);
        let fileSize = 0;
        let mtimeMs = Date.now();
        try {
          const st = fs.statSync(fullPath);
          fileSize = st.size;
          mtimeMs = st.mtimeMs;
        } catch (_) {}

        const matched = findMetaMatchForFile(fileName, metaValues);
        const claimedMatchedId = matched?.id && !matchedIds.has(matched.id) ? matched.id : null;
        const id = claimedMatchedId || `local-${fileName}`;
        matchedIds.add(id);

        const baseTitle = fileName.slice(0, fileName.length - path.extname(fileName).length);
        const thumbFile = findThumbOnDisk(musicDir, fileName, fileSet);

        stmtUpsertTrack.run({
          id,
          title: claimedMatchedId ? (matched.title || baseTitle) : baseTitle,
          artist: claimedMatchedId ? (matched.artist || 'Unknown Artist') : (matched?.artist || 'Unknown Artist'),
          album: matched?.album || '',
          thumbnail_url: matched?.thumbnail || '',
          local_thumb_file: thumbFile,
          file_name: fileName,
          mime_type: inferMimeType(fileName),
          itag: null,
          file_size: fileSize,
          duration: matched?.duration || 0,
          loudness_db: null,
          source: matched?.source || 'liked',
          added_at: matched?.addedAt || Math.round(mtimeMs),
          deleted: 0,
        });
      }

      // Preserve deleted IDs from legacy database.json so future sync won't re-download deleted tracks
      for (const id of legacyIds) {
        if (!id || matchedIds.has(id) || stmtGetTrackById.get(id)) continue;
        const meta = legacyMeta[id];
        stmtUpsertTrack.run({
          id,
          title: meta?.title || id,
          artist: meta?.artist || '',
          album: meta?.album || '',
          thumbnail_url: meta?.thumbnail || '',
          local_thumb_file: '',
          file_name: '',
          mime_type: '',
          itag: null,
          file_size: 0,
          duration: 0,
          loudness_db: null,
          source: meta?.source || 'liked',
          added_at: meta?.addedAt || Date.now(),
          deleted: 1,
        });
      }

      stmtSetMeta.run('legacy_migrated_v1', '1');
    });

    txn();
    return { migratedFiles: audioFiles.length };
  }

  function reconcileTracksWithDisk(musicDir) {
    if (!musicDir || !fs.existsSync(musicDir)) return { added: 0, removed: 0 };
    const allFiles = fs.readdirSync(musicDir);
    const fileSet = new Set(allFiles);
    const audioFiles = allFiles.filter((f) => AUDIO_EXTENSIONS.has(path.extname(f).toLowerCase()));
    const audioFileSet = new Set(audioFiles);

    const existing = listActiveTracks();
    const trackedFiles = new Set(existing.map((t) => t.file_name));

    let added = 0;
    let removed = 0;
    const txn = db.transaction(() => {
      // Remove/mark deleted tracks whose files disappeared on disk
      for (const track of existing) {
        if (!audioFileSet.has(track.file_name)) {
          stmtMarkTrackDeletedById.run(track.id);
          removed++;
        } else if (!track.local_thumb_file || !fileSet.has(track.local_thumb_file)) {
          const thumb = findThumbOnDisk(musicDir, track.file_name, fileSet);
          if (thumb !== (track.local_thumb_file || '')) {
            stmtUpsertTrack.run({ ...track, local_thumb_file: thumb });
          }
        }
      }

      // Register manually dropped files in MyMusic/
      for (const fileName of audioFiles) {
        if (trackedFiles.has(fileName)) continue;
        const fullPath = path.join(musicDir, fileName);
        let fileSize = 0;
        let mtimeMs = Date.now();
        try {
          const st = fs.statSync(fullPath);
          fileSize = st.size;
          mtimeMs = st.mtimeMs;
        } catch (_) {}
        const bracketMatch = fileName.match(/\[([a-zA-Z0-9_-]{11})\]\.[^.]+$/);
        const existingById = bracketMatch ? stmtGetTrackById.get(bracketMatch[1]) : null;
        const id = existingById?.id || bracketMatch?.[1] || `local-${fileName}`;
        const baseTitle = fileName.slice(0, fileName.length - path.extname(fileName).length).replace(/\s*\[[a-zA-Z0-9_-]{11}\]$/, '');
        stmtUpsertTrack.run({
          id,
          title: existingById?.title || baseTitle,
          artist: existingById?.artist || 'Unknown Artist',
          album: existingById?.album || '',
          thumbnail_url: existingById?.thumbnail_url || '',
          local_thumb_file: findThumbOnDisk(musicDir, fileName, fileSet),
          file_name: fileName,
          mime_type: inferMimeType(fileName),
          itag: null,
          file_size: fileSize,
          duration: existingById?.duration || 0,
          loudness_db: null,
          source: existingById?.source || 'liked',
          added_at: Math.round(mtimeMs),
          deleted: 0,
        });
        added++;
      }
    });

    txn();
    return { added, removed };
  }

  function upsertTrack(track) {
    stmtUpsertTrack.run({
      id: track.id,
      title: track.title || 'Unknown Title',
      artist: track.artist || 'Unknown Artist',
      album: track.album || '',
      thumbnail_url: track.thumbnail_url ?? track.thumbnail ?? '',
      local_thumb_file: track.local_thumb_file || '',
      file_name: track.file_name ?? track.fileName ?? '',
      mime_type: track.mime_type ?? track.mimeType ?? '',
      itag: track.itag ?? null,
      file_size: track.file_size ?? track.fileSize ?? 0,
      duration: track.duration || 0,
      loudness_db: track.loudness_db ?? track.loudnessDb ?? null,
      source: track.source || 'liked',
      added_at: track.added_at ?? track.addedAt ?? Date.now(),
      deleted: track.deleted ? 1 : 0,
    });
  }

  function listActiveTracks() {
    return stmtListActiveTracks.all();
  }

  function getTrackById(id) {
    return stmtGetTrackById.get(id) || null;
  }

  function getTrackByFileName(fileName) {
    return stmtGetTrackByFileName.get(fileName) || null;
  }

  function getKnownTrackMap() {
    const map = new Map();
    for (const row of stmtGetKnownTrackIds.all()) {
      map.set(row.id, row);
    }
    return map;
  }

  function markTrackDeleted(id, hard = false) {
    if (hard) stmtHardDeleteTrackById.run(id);
    else stmtMarkTrackDeletedById.run(id);
  }

  function updateTrackSource(id, source, addedAt = Date.now()) {
    stmtUpdateTrackSource.run(source, addedAt, id);
  }

  function getExpiredRecentTracks(cutoffTimestampMs) {
    return stmtGetExpiredRecent.all(cutoffTimestampMs);
  }

  function upsertQueueItem(item) {
    const now = Date.now();
    stmtUpsertQueueItem.run({
      song_id: item.song_id ?? item.id,
      title: item.title || 'Unknown Title',
      artist: item.artist || 'Unknown Artist',
      album: item.album || '',
      thumbnail_url: item.thumbnail_url ?? item.thumbnail ?? '',
      duration: item.duration || 0,
      source: item.source || 'manual',
      status: item.status || 'queued',
      progress: item.progress || 0,
      downloaded_bytes: item.downloaded_bytes || 0,
      total_bytes: item.total_bytes || 0,
      error: item.error || null,
      attempts: item.attempts || 0,
      created_at: item.created_at || now,
      updated_at: now,
    });
  }

  function getQueue() {
    return stmtGetQueue.all();
  }

  function getQueueItem(songId) {
    return stmtGetQueueItem.get(songId) || null;
  }

  function updateQueueStatus(songId, { status, progress = 0, downloadedBytes = 0, totalBytes = 0, error = null, attempts = 0 }) {
    stmtUpdateQueueStatus.run(status, progress, downloadedBytes, totalBytes, error, attempts, Date.now(), songId);
  }

  function resetInterruptedDownloads() {
    stmtResetRunningDownloads.run(Date.now());
  }

  function deleteQueueItem(songId) {
    stmtDeleteQueueItem.run(songId);
  }

  function clearFinishedQueue() {
    stmtClearCompletedQueue.run();
  }

  function upsertCacheEntry(entry) {
    const now = Date.now();
    stmtUpsertCache.run({
      song_id: entry.song_id ?? entry.songId,
      file_name: entry.file_name ?? entry.fileName,
      mime_type: entry.mime_type ?? entry.mimeType ?? '',
      itag: entry.itag ?? null,
      file_size: entry.file_size ?? entry.fileSize ?? 0,
      loudness_db: entry.loudness_db ?? entry.loudnessDb ?? null,
      cached_at: entry.cached_at || now,
      last_accessed_at: entry.last_accessed_at || now,
    });
  }

  function getCacheEntry(songId) {
    return stmtGetCacheEntry.get(songId) || null;
  }

  function touchCacheEntry(songId) {
    stmtTouchCache.run(Date.now(), songId);
  }

  function deleteCacheEntry(songId) {
    stmtDeleteCache.run(songId);
  }

  function listCacheLru() {
    return stmtListCacheLru.all();
  }

  function getCacheSummary() {
    return stmtCacheSummary.get();
  }

  function clearCacheTable() {
    stmtClearCacheTable.run();
  }

  function getLyrics(songId) {
    return stmtGetLyrics.get(songId) || null;
  }

  function saveLyrics({
    songId,
    title,
    artist,
    syncedLrc,
    plainLyrics,
    source,
    rawFormat = 'lrc',
    rawPayload = '',
    songwriters = '',
    offsetMs = null,
  }) {
    stmtUpsertLyrics.run({
      song_id: songId,
      title: title || '',
      artist: artist || '',
      synced_lrc: syncedLrc || '',
      plain_lyrics: plainLyrics || '',
      source: source || 'LrcLib',
      raw_format: rawFormat || 'lrc',
      raw_payload: rawPayload || '',
      songwriters: Array.isArray(songwriters) ? JSON.stringify(songwriters) : (songwriters || ''),
      offset_ms: typeof offsetMs === 'number' && Number.isFinite(offsetMs) ? Math.round(offsetMs) : null,
      fetched_at: Date.now(),
    });
  }

  function setLyricsOffset(songId, offsetMs) {
    if (!songId) return 0;
    const clamped = Math.max(-30000, Math.min(30000, Math.round(Number(offsetMs) || 0)));
    stmtSetLyricsOffset.run({
      song_id: songId,
      offset_ms: clamped,
      fetched_at: Date.now(),
    });
    return clamped;
  }

  const stmtListPlaylists = db.prepare(`SELECT * FROM playlists ORDER BY updated_at DESC, created_at DESC`);
  const stmtGetPlaylistById = db.prepare(`SELECT * FROM playlists WHERE id = ?`);
  const stmtInsertPlaylist = db.prepare(`
    INSERT INTO playlists (id, name, description, created_at, updated_at)
    VALUES (@id, @name, @description, @created_at, @updated_at)
  `);
  const stmtRenamePlaylist = db.prepare(`
    UPDATE playlists SET name = ?, description = ?, updated_at = ? WHERE id = ?
  `);
  const stmtTouchPlaylist = db.prepare(`UPDATE playlists SET updated_at = ? WHERE id = ?`);
  const stmtDeletePlaylist = db.prepare(`DELETE FROM playlists WHERE id = ?`);
  const stmtListAllPlaylistItems = db.prepare(`
    SELECT pi.*, t.file_name, t.local_thumb_file, t.mime_type, t.loudness_db, t.deleted AS track_deleted
    FROM playlist_items pi
    LEFT JOIN tracks t ON t.id = pi.song_id
    ORDER BY pi.position ASC, pi.added_at ASC
  `);
  const stmtMaxPlaylistPos = db.prepare(`
    SELECT COALESCE(MAX(position), -1) AS max_pos FROM playlist_items WHERE playlist_id = ?
  `);
  const stmtUpsertPlaylistItem = db.prepare(`
    INSERT INTO playlist_items (playlist_id, song_id, title, artist, album, thumbnail_url, duration, position, added_at)
    VALUES (@playlist_id, @song_id, @title, @artist, @album, @thumbnail_url, @duration, @position, @added_at)
    ON CONFLICT(playlist_id, song_id) DO UPDATE SET
      title = COALESCE(NULLIF(excluded.title, ''), playlist_items.title),
      artist = COALESCE(NULLIF(excluded.artist, ''), playlist_items.artist),
      album = COALESCE(NULLIF(excluded.album, ''), playlist_items.album),
      thumbnail_url = COALESCE(NULLIF(excluded.thumbnail_url, ''), playlist_items.thumbnail_url),
      duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE playlist_items.duration END
  `);
  const stmtRemovePlaylistItem = db.prepare(`DELETE FROM playlist_items WHERE playlist_id = ? AND song_id = ?`);
  const stmtUpdatePlaylistItemPos = db.prepare(`UPDATE playlist_items SET position = ? WHERE playlist_id = ? AND song_id = ?`);

  function listPlaylists() {
    const playlists = stmtListPlaylists.all();
    const allItems = stmtListAllPlaylistItems.all();
    const byPl = new Map();
    for (const row of allItems) {
      if (!byPl.has(row.playlist_id)) byPl.set(row.playlist_id, []);
      byPl.get(row.playlist_id).push(row);
    }
    return playlists.map((pl) => {
      const items = byPl.get(pl.id) || [];
      return {
        id: pl.id,
        name: pl.name,
        description: pl.description || '',
        createdAt: pl.created_at,
        updatedAt: pl.updated_at,
        trackCount: items.length,
        items,
      };
    });
  }

  function createPlaylist({ name, description = '' } = {}) {
    const cleanName = String(name || '').trim().slice(0, 80);
    if (!cleanName) throw new Error('Playlist name is required');
    const now = Date.now();
    const id = `pl_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    stmtInsertPlaylist.run({
      id,
      name: cleanName,
      description: String(description || '').trim().slice(0, 240),
      created_at: now,
      updated_at: now,
    });
    return stmtGetPlaylistById.get(id);
  }

  function renamePlaylist({ id, name, description } = {}) {
    const existing = id ? stmtGetPlaylistById.get(String(id)) : null;
    if (!existing) throw new Error('Playlist not found');
    const nextName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : existing.name;
    const nextDesc = typeof description === 'string' ? description.trim().slice(0, 240) : (existing.description || '');
    stmtRenamePlaylist.run(nextName, nextDesc, Date.now(), existing.id);
    return stmtGetPlaylistById.get(existing.id);
  }

  function deletePlaylist(id) {
    if (!id) return false;
    const info = stmtDeletePlaylist.run(String(id));
    return info.changes > 0;
  }

  function addSongToPlaylist({ playlistId, song } = {}) {
    const pl = playlistId ? stmtGetPlaylistById.get(String(playlistId)) : null;
    if (!pl || !song) throw new Error('Invalid playlist or song');
    const songId = String(song.videoId || song.id || '');
    if (!songId) throw new Error('Missing song ID');
    const now = Date.now();
    const { max_pos } = stmtMaxPlaylistPos.get(pl.id) || { max_pos: -1 };
    stmtUpsertPlaylistItem.run({
      playlist_id: pl.id,
      song_id: songId,
      title: String(song.title || 'Unknown Title'),
      artist: String(song.artist || 'Unknown Artist'),
      album: String(song.album || ''),
      thumbnail_url: String(song.thumbnailLarge || song.thumbnail || song.albumArtLarge || song.albumArt || ''),
      duration: Number(song.duration) || 0,
      position: Number(max_pos) + 1,
      added_at: now,
    });
    stmtTouchPlaylist.run(now, pl.id);
    return true;
  }

  function removeSongFromPlaylist({ playlistId, songId } = {}) {
    if (!playlistId || !songId) return false;
    const info = stmtRemovePlaylistItem.run(String(playlistId), String(songId));
    if (info.changes > 0) stmtTouchPlaylist.run(Date.now(), String(playlistId));
    return info.changes > 0;
  }

  const reorderPlaylistTx = db.transaction((playlistId, orderedIds) => {
    orderedIds.forEach((sid, idx) => {
      stmtUpdatePlaylistItemPos.run(idx, String(playlistId), String(sid));
    });
    stmtTouchPlaylist.run(Date.now(), String(playlistId));
  });

  function reorderPlaylistTracks({ playlistId, orderedSongIds } = {}) {
    if (!playlistId || !Array.isArray(orderedSongIds)) return false;
    reorderPlaylistTx(playlistId, orderedSongIds);
    return true;
  }

  const stmtClearPlaylistItemsByPlaylist = db.prepare(`DELETE FROM playlist_items WHERE playlist_id = ?`);
  const stmtUpsertPlaylistRow = db.prepare(`
    INSERT INTO playlists (id, name, description, created_at, updated_at)
    VALUES (@id, @name, @description, @created_at, @updated_at)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      updated_at = excluded.updated_at
  `);

  const upsertPlaylistTx = db.transaction((pl) => {
    const id = String(pl.id || '').trim().slice(0, 96);
    if (!id) return null;
    const name = String(pl.name || 'Shared Playlist').trim().slice(0, 80) || 'Shared Playlist';
    const description = String(pl.description || '').trim().slice(0, 240);
    const now = Number.isFinite(Number(pl.updatedAt)) ? Number(pl.updatedAt) : Date.now();
    const existing = stmtGetPlaylistById.get(id);
    stmtUpsertPlaylistRow.run({
      id,
      name,
      description,
      created_at: existing?.created_at || now,
      updated_at: now,
    });
    stmtClearPlaylistItemsByPlaylist.run(id);
    const items = Array.isArray(pl.items) ? pl.items : [];
    items.forEach((song, idx) => {
      const songId = String(song?.videoId || song?.id || '').trim();
      if (!songId) return;
      stmtUpsertPlaylistItem.run({
        playlist_id: id,
        song_id: songId,
        title: String(song.title || 'Unknown Title'),
        artist: String(song.artist || song.channel || 'Unknown Artist'),
        album: String(song.album || ''),
        thumbnail_url: String(song.thumbnailLarge || song.thumbnail || song.albumArtLarge || song.albumArt || ''),
        duration: Number(song.duration) || 0,
        position: idx,
        added_at: now + idx,
      });
    });
    return stmtGetPlaylistById.get(id);
  });

  function upsertPlaylist(playlist = {}) {
    return upsertPlaylistTx(playlist);
  }

  const stmtListLikedSongs = db.prepare(`SELECT * FROM liked_songs ORDER BY liked_at DESC`);
  const stmtUpsertLikedSong = db.prepare(`
    INSERT INTO liked_songs (song_id, title, artist, album, thumbnail_url, duration, liked_at)
    VALUES (@song_id, @title, @artist, @album, @thumbnail_url, @duration, @liked_at)
    ON CONFLICT(song_id) DO UPDATE SET
      title = COALESCE(NULLIF(excluded.title, ''), liked_songs.title),
      artist = COALESCE(NULLIF(excluded.artist, ''), liked_songs.artist),
      album = COALESCE(NULLIF(excluded.album, ''), liked_songs.album),
      thumbnail_url = COALESCE(NULLIF(excluded.thumbnail_url, ''), liked_songs.thumbnail_url),
      duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE liked_songs.duration END,
      liked_at = excluded.liked_at
  `);
  const stmtDeleteLikedSong = db.prepare(`DELETE FROM liked_songs WHERE song_id = ?`);

  function listLikedSongs() {
    return stmtListLikedSongs.all();
  }

  function setSongLiked({ song, liked } = {}) {
    const songId = String(song?.videoId || song?.id || '').trim();
    if (!songId) return false;
    const now = Date.now();
    const txn = db.transaction(() => {
      if (liked) {
        stmtUpsertLikedSong.run({
          song_id: songId,
          title: String(song.title || 'Unknown Title'),
          artist: String(song.artist || song.channel || 'Unknown Artist'),
          album: String(song.album || ''),
          thumbnail_url: String(song.thumbnailLarge || song.thumbnail || song.albumArtLarge || song.albumArt || ''),
          duration: Number(song.duration) || 0,
          liked_at: now,
        });
        stmtUpsertSong.run(songId, String(song.title || 'Unknown Title'), String(song.artist || 'Unknown Artist'), 'liked');
        const track = stmtGetTrackById.get(songId);
        if (track && !track.deleted) {
          stmtUpdateTrackSource.run('liked', track.added_at || now, songId);
        }
      } else {
        stmtDeleteLikedSong.run(songId);
        const track = stmtGetTrackById.get(songId);
        if (track && !track.deleted && track.source === 'liked') {
          stmtUpdateTrackSource.run('kept', track.added_at || now, songId);
        }
      }
    });
    txn();
    return Boolean(liked);
  }

  function close() {
    db.close();
  }

  return {
    db,
    listPlaylists,
    createPlaylist,
    renamePlaylist,
    deletePlaylist,
    addSongToPlaylist,
    removeSongFromPlaylist,
    reorderPlaylistTracks,
    upsertPlaylist,
    listLikedSongs,
    setSongLiked,
    upsertSong,
    recordPlay,
    getSongStats,
    getTopStats,
    getAllSongsStatsMap,
    migrateLegacyLibrary,
    reconcileTracksWithDisk,
    upsertTrack,
    listActiveTracks,
    getTrackById,
    getTrackByFileName,
    getKnownTrackMap,
    markTrackDeleted,
    updateTrackSource,
    getExpiredRecentTracks,
    upsertQueueItem,
    getQueue,
    getQueueItem,
    updateQueueStatus,
    resetInterruptedDownloads,
    deleteQueueItem,
    clearFinishedQueue,
    upsertCacheEntry,
    getCacheEntry,
    touchCacheEntry,
    deleteCacheEntry,
    listCacheLru,
    getCacheSummary,
    clearCacheTable,
    getLyrics,
    saveLyrics,
    setLyricsOffset,
    close,
  };
}

const defaultInstance = createDatabase();

module.exports = {
  ...defaultInstance,
  createDatabase,
  AUDIO_EXTENSIONS,
};
