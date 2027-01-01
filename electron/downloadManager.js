const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { downloadWithParallelRanges, extFromMime } = require('./audioCache');
const { withThumbSize } = require('./innertube');

const MAX_CONCURRENT_DOWNLOADS = 2;
const PROGRESS_EMIT_MIN_MS = 120;

function sanitizeFileName(name) {
  return (name || 'Unknown')
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '')
    .slice(0, 120) || 'track';
}

function formatSpeed(bytesPerSec) {
  if (!bytesPerSec || bytesPerSec <= 0) return '';
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${Math.round(bytesPerSec / 1024)} KB/s`;
}

function formatEta(remainingBytes, bytesPerSec) {
  if (!remainingBytes || !bytesPerSec || bytesPerSec <= 0) return '';
  const sec = Math.max(0, Math.round(remainingBytes / bytesPerSec));
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

function resolveFfmpegPath(getYtDlpPath) {
  const ytdlp = typeof getYtDlpPath === 'function' ? getYtDlpPath() : '';
  if (ytdlp && path.isAbsolute(ytdlp)) {
    const sibling = path.join(path.dirname(ytdlp), process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    if (fs.existsSync(sibling)) return sibling;
  }
  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const out = execFileSync(cmd, ['ffmpeg'], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    if (out) return out.split(/\r?\n/)[0].trim();
  } catch (_) {}
  return null;
}

function runFfmpeg(ffmpegBin, args, signal) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin, args, { windowsHide: true });
    let stderr = '';
    const onAbort = () => {
      try { proc.kill('SIGKILL'); } catch (_) {}
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    };
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', (err) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    proc.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-200)}`));
    });
  });
}

function createDownloadManager({
  db,
  musicDir,
  streamResolver,
  audioCache,
  innertube,
  getYtDlpPath,
  getCookiesPath,
  authOpts = {},
  onEvent = () => {},
  onLibraryChanged = () => {},
}) {
  let activeMusicDir = path.resolve(musicDir);
  const getMusicDir = () => activeMusicDir;
  const getTempDir = () => path.join(activeMusicDir, '.tmp');

  function ensureDirs() {
    if (!fs.existsSync(activeMusicDir)) fs.mkdirSync(activeMusicDir, { recursive: true });
    const tmp = getTempDir();
    if (!fs.existsSync(tmp)) fs.mkdirSync(tmp, { recursive: true });
    return tmp;
  }

  function setMusicDir(nextDir) {
    if (!nextDir) return activeMusicDir;
    activeMusicDir = path.resolve(nextDir);
    ensureDirs();
    return activeMusicDir;
  }

  const initialTempDir = ensureDirs();

  // Clean leftover temp files from prior crash
  try {
    for (const f of fs.readdirSync(initialTempDir)) {
      fs.unlinkSync(path.join(initialTempDir, f));
    }
  } catch (_) {}

  db.resetInterruptedDownloads();

  const ffmpegBin = resolveFfmpegPath(getYtDlpPath);
  const activeControllers = new Map();
  let pumpScheduled = false;
  let isSyncing = false;
  let rateLimitUntil = 0;

  function emitQueueSnapshot() {
    onEvent({ type: 'queue_updated', queue: db.getQueue() });
  }

  function reserveOutputBase(title, songId) {
    const clean = sanitizeFileName(title);
    const idTag = songId.slice(0, 11);
    const base = `${clean} [${idTag}]`;
    return base;
  }

  async function downloadThumbnail(url, destJpgPath, signal) {
    if (!url) return false;
    const sizedUrl = withThumbSize(url, 'w544-h544-l90-rj');
    try {
      const res = await fetch(sizedUrl, { signal });
      if (!res.ok) return false;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 512) return false;
      await fsp.writeFile(destJpgPath, buf);
      return true;
    } catch (_) {
      return false;
    }
  }

  function resolveCookiesPath() {
    if (typeof getCookiesPath === 'function') {
      const p = getCookiesPath();
      if (p && fs.existsSync(p)) return p;
    }
    const candidates = [
      authOpts?.userDataPath && path.join(authOpts.userDataPath, 'cookies.txt'),
      authOpts?.resourcesPath && path.join(authOpts.resourcesPath, 'cookies.txt'),
    ].filter(Boolean);
    return candidates.find((p) => fs.existsSync(p)) || null;
  }

  function downloadViaYtDlpDirect({ songId, baseTempPrefix, signal, onPercent }) {
    return new Promise((resolve, reject) => {
      const ytdlpBin = typeof getYtDlpPath === 'function' ? getYtDlpPath() : '';
      if (!ytdlpBin) return reject(new Error('yt-dlp not available'));

      const cookiesPath = resolveCookiesPath();
      const targetUrl = `https://music.youtube.com/watch?v=${songId}`;
      const outputTemplate = `${baseTempPrefix}.%(ext)s`;

      const runAttempt = (withCookies) => {
        if (signal?.aborted) {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          return reject(err);
        }

        const args = [
          '--no-update',
          '--no-playlist',
          '--js-runtimes',
          `node:${process.execPath}`,
          '-f',
          'bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio',
          '--newline',
          '--no-warnings',
        ];
        if (withCookies && cookiesPath) args.push('--cookies', cookiesPath);
        args.push('-o', outputTemplate, targetUrl);

        const proc = spawn(ytdlpBin, args, {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
          windowsHide: true,
        });
        let stderr = '';
        const onAbort = () => {
          try { proc.kill('SIGKILL'); } catch (_) {}
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });

        proc.stdout.on('data', (chunk) => {
          const text = chunk.toString();
          const m = text.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
          if (m && onPercent) onPercent(Number(m[1]));
        });
        proc.stderr.on('data', (d) => { stderr += d.toString(); });
        proc.on('error', (err) => {
          if (signal) signal.removeEventListener('abort', onAbort);
          if (withCookies) runAttempt(false);
          else reject(err);
        });
        proc.on('close', (code) => {
          if (signal) signal.removeEventListener('abort', onAbort);
          if (signal?.aborted) {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            return reject(err);
          }

          const dir = path.dirname(baseTempPrefix);
          const baseName = path.basename(baseTempPrefix);
          const files = fs.existsSync(dir)
            ? fs.readdirSync(dir).filter((f) => f.startsWith(`${baseName}.`) && !f.endsWith('.part') && !f.endsWith('.ytdl'))
            : [];
          if (code === 0 && files.length > 0) {
            const downloadedPath = path.join(dir, files[0]);
            const ext = path.extname(downloadedPath).toLowerCase();
            const mime =
              ext === '.m4a' || ext === '.mp4' ? 'audio/mp4' :
              ext === '.opus' || ext === '.ogg' ? 'audio/ogg' :
              'audio/webm';
            return resolve({ filePath: downloadedPath, mimeType: mime });
          }
          if (withCookies) return runAttempt(false);
          reject(new Error(stderr.slice(-240) || `yt-dlp direct download exited ${code}`));
        });
      };

      runAttempt(Boolean(cookiesPath));
    });
  }

  async function remuxLossless({ sourcePath, mimeType, thumbPath, song, destBase, signal }) {
    const sourceExt = extFromMime(mimeType);
    const isMp4 = sourceExt === '.m4a' || mimeType?.includes('mp4') || mimeType?.includes('aac');
    const targetExt = isMp4 ? '.m4a' : '.opus';
    const targetMime = isMp4 ? 'audio/mp4' : 'audio/ogg';
    const finalAudioName = `${destBase}${targetExt}`;
    const targetMusicDir = getMusicDir();
    const targetTempDir = ensureDirs();
    const finalAudioPath = path.join(targetMusicDir, finalAudioName);
    const remuxTempPath = path.join(targetTempDir, `${destBase}.${Date.now()}.remux${targetExt}`);

    const canEmbedArt = Boolean(isMp4 && thumbPath && fs.existsSync(thumbPath));

    if (ffmpegBin) {
      try {
        const args = ['-y', '-i', sourcePath];
        if (canEmbedArt) {
          args.push('-i', thumbPath, '-map', '0:a:0', '-map', '1:0', '-c:a', 'copy', '-c:v', 'mjpeg', '-disposition:v:0', 'attached_pic');
        } else {
          args.push('-vn', '-c:a', 'copy');
        }
        if (song.title) args.push('-metadata', `title=${song.title}`);
        if (song.artist) args.push('-metadata', `artist=${song.artist}`);
        if (song.album) args.push('-metadata', `album=${song.album}`);
        args.push('-f', isMp4 ? 'mp4' : 'ogg', remuxTempPath);

        await runFfmpeg(ffmpegBin, args, signal);
        const st = await fsp.stat(remuxTempPath);
        if (st.size >= 1024) {
          await fsp.rename(remuxTempPath, finalAudioPath);
          return { fileName: finalAudioName, filePath: finalAudioPath, mimeType: targetMime, fileSize: st.size };
        }
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        await fsp.unlink(remuxTempPath).catch(() => {});
      }
    }

    // Fallback: move original container directly (still zero re-encoding)
    const fallbackName = `${destBase}${sourceExt}`;
    const fallbackPath = path.join(getMusicDir(), fallbackName);
    await fsp.rename(sourcePath, fallbackPath);
    const st = await fsp.stat(fallbackPath);
    return {
      fileName: fallbackName,
      filePath: fallbackPath,
      mimeType: mimeType || (sourceExt === '.m4a' ? 'audio/mp4' : 'audio/webm'),
      fileSize: st.size,
    };
  }

  async function processQueueItem(item) {
    const songId = item.song_id;
    const controller = new AbortController();
    activeControllers.set(songId, controller);

    const startedAt = Date.now();
    let lastEmitAt = 0;
    let sourceTempPath = null;
    let thumbTempPath = null;

    try {
      const targetMusicDir = getMusicDir();
      const targetTempDir = ensureDirs();
      // Skip if already present and active on disk
      const existingTrack = db.getTrackById(songId);
      if (existingTrack && !existingTrack.deleted && existingTrack.file_name && fs.existsSync(path.join(targetMusicDir, existingTrack.file_name))) {
        db.updateQueueStatus(songId, { status: 'completed', progress: 100, downloadedBytes: existingTrack.file_size, totalBytes: existingTrack.file_size, attempts: item.attempts });
        emitQueueSnapshot();
        return;
      }

      if (Date.now() < rateLimitUntil) {
        const waitMs = rateLimitUntil - Date.now();
        await new Promise((r) => setTimeout(r, waitMs));
      }

      db.updateQueueStatus(songId, { status: 'downloading', progress: 0, downloadedBytes: 0, totalBytes: 0, error: null, attempts: item.attempts });
      emitQueueSnapshot();

      const destBase = reserveOutputBase(item.title, songId);
      sourceTempPath = path.join(targetTempDir, `${songId}.${Date.now()}.src`);
      let mimeType = '';
      let itag = null;
      let loudnessDb = null;

      // 1. Cache-to-Download zero-network shortcut
      const cached = audioCache ? audioCache.getCachedFile(songId) : null;
      if (cached && fs.existsSync(cached.filePath)) {
        await fsp.copyFile(cached.filePath, sourceTempPath);
        mimeType = cached.mime_type || 'audio/webm';
        itag = cached.itag;
        loudnessDb = cached.loudness_db;
        onEvent({
          type: 'progress',
          songId,
          song: item.title,
          percent: 75,
          speed: 'From Cache',
          eta: '0s',
        });
      } else {
        // 2. Resolve & parallel range download with retries across profiles
        let attempt = 0;
        let resolved = null;
        let dlResult = null;
        while (attempt < 3) {
          attempt++;
          if (controller.signal.aborted) throw new Error('Aborted');
          try {
            resolved = await streamResolver.resolve(songId, { refresh: attempt > 1 });
            mimeType = resolved.mimeType || '';
            itag = resolved.itag || null;
            loudnessDb = resolved.loudnessDb ?? null;

            const dlStart = Date.now();
            dlResult = await downloadWithParallelRanges({
              url: resolved.url,
              headers: resolved.headers,
              destPath: sourceTempPath,
              expectedLength: resolved.contentLength,
              signal: controller.signal,
              onProgress: (written, total) => {
                const now = Date.now();
                const pct = total ? Math.min(85, (written / total) * 85) : 15;
                if (now - lastEmitAt >= PROGRESS_EMIT_MIN_MS || written === total) {
                  lastEmitAt = now;
                  const elapsedSec = Math.max(0.2, (now - dlStart) / 1000);
                  const speedBps = written / elapsedSec;
                  db.updateQueueStatus(songId, {
                    status: 'downloading',
                    progress: pct,
                    downloadedBytes: written,
                    totalBytes: total || 0,
                    attempts: item.attempts,
                  });
                  onEvent({
                    type: 'progress',
                    songId,
                    song: item.title,
                    percent: Math.round(pct),
                    speed: formatSpeed(speedBps),
                    eta: total ? formatEta(total - written, speedBps) : '',
                  });
                }
              },
            });
            break;
          } catch (err) {
            if (err.name === 'AbortError' || controller.signal.aborted) throw err;
            if (err.status === 429) {
              rateLimitUntil = Date.now() + 15_000;
              throw new Error('Rate limited by YouTube (HTTP 429). Paused briefly — retry shortly.');
            }
            if (resolved && (err.status === 403 || err.status === 410)) {
              streamResolver.reportFailure(songId, resolved.profileId);
            }
            if (attempt >= 3) {
              // Resilient fallback: hand off to yt-dlp's native HTTP/HLS downloader (still lossless bestaudio, no re-encoding)
              const directPrefix = path.join(targetTempDir, `${songId}.${Date.now()}.ytdlp`);
              const direct = await downloadViaYtDlpDirect({
                songId,
                baseTempPrefix: directPrefix,
                signal: controller.signal,
                onPercent: (pctRaw) => {
                  const pct = Math.min(85, Math.round((pctRaw / 100) * 85));
                  db.updateQueueStatus(songId, {
                    status: 'downloading',
                    progress: pct,
                    downloadedBytes: 0,
                    totalBytes: 0,
                    attempts: item.attempts,
                  });
                  onEvent({
                    type: 'progress',
                    songId,
                    song: item.title,
                    percent: pct,
                    speed: 'yt-dlp fallback',
                    eta: '',
                  });
                },
              });
              sourceTempPath = direct.filePath;
              mimeType = direct.mimeType || mimeType;
              dlResult = { bytes: fs.statSync(sourceTempPath).size, mimeType };
              break;
            }
            await new Promise((r) => setTimeout(r, 800 * attempt));
          }
        }
        if (!dlResult) throw new Error('Download transfer produced no data');
      }

      // 3. Fetch artwork thumbnail to MyMusic/.jpg
      thumbTempPath = path.join(targetTempDir, `${songId}.${Date.now()}.jpg`);
      const thumbUrl = item.thumbnail_url || `https://i.ytimg.com/vi/${songId}/hqdefault.jpg`;
      const hasThumb = await downloadThumbnail(thumbUrl, thumbTempPath, controller.signal);

      // 4. Lossless remux (zero re-encoding!)
      const finalFile = await remuxLossless({
        sourcePath: sourceTempPath,
        mimeType,
        thumbPath: hasThumb ? thumbTempPath : null,
        song: item,
        destBase,
        signal: controller.signal,
      });
      sourceTempPath = null; // Moved or replaced

      // Keep sidecar .jpg matching the audio basename for instant grid rendering
      let localThumbFile = '';
      if (hasThumb && fs.existsSync(thumbTempPath)) {
        const audioBase = finalFile.fileName.slice(0, finalFile.fileName.length - path.extname(finalFile.fileName).length);
        const sidecarName = `${audioBase}.jpg`;
        await fsp.rename(thumbTempPath, path.join(targetMusicDir, sidecarName));
        thumbTempPath = null;
        localThumbFile = sidecarName;
      }

      // 5. Commit to SQLite tracks
      db.upsertTrack({
        id: songId,
        title: item.title,
        artist: item.artist,
        album: item.album || '',
        thumbnail_url: thumbUrl,
        local_thumb_file: localThumbFile,
        file_name: finalFile.fileName,
        mime_type: finalFile.mimeType,
        itag,
        file_size: finalFile.fileSize,
        duration: item.duration || 0,
        loudness_db: loudnessDb,
        source: item.source === 'recent' ? 'recent' : 'liked',
        added_at: Date.now(),
        deleted: 0,
      });

      db.updateQueueStatus(songId, {
        status: 'completed',
        progress: 100,
        downloadedBytes: finalFile.fileSize,
        totalBytes: finalFile.fileSize,
        error: null,
        attempts: item.attempts,
      });

      onEvent({ type: 'progress', songId, song: item.title, percent: 100, speed: '', eta: '' });
      onEvent({ type: 'status', message: `Downloaded: ${item.title}` });
      emitQueueSnapshot();
      onLibraryChanged();
    } catch (err) {
      if (err.name === 'AbortError' || controller.signal.aborted) {
        const current = db.getQueueItem(songId);
        if (current && current.status !== 'paused' && current.status !== 'cancelled') {
          db.updateQueueStatus(songId, { status: 'paused', progress: current.progress, downloadedBytes: current.downloaded_bytes, totalBytes: current.total_bytes, attempts: current.attempts });
        }
      } else {
        db.updateQueueStatus(songId, {
          status: 'failed',
          progress: 0,
          downloadedBytes: 0,
          totalBytes: 0,
          error: err.message || 'Download failed',
          attempts: (item.attempts || 0) + 1,
        });
        onEvent({ type: 'status', message: `Failed: ${item.title} — ${err.message}` });
      }
      emitQueueSnapshot();
    } finally {
      activeControllers.delete(songId);
      if (sourceTempPath && fs.existsSync(sourceTempPath)) await fsp.unlink(sourceTempPath).catch(() => {});
      if (thumbTempPath && fs.existsSync(thumbTempPath)) await fsp.unlink(thumbTempPath).catch(() => {});
      schedulePump();
    }
  }

  function schedulePump() {
    if (pumpScheduled) return;
    pumpScheduled = true;
    queueMicrotask(() => {
      pumpScheduled = false;
      pumpQueue();
    });
  }

  function pumpQueue() {
    if (activeControllers.size >= MAX_CONCURRENT_DOWNLOADS) return;
    const queue = db.getQueue();
    const runnable = queue.filter((q) => q.status === 'queued' && !activeControllers.has(q.song_id));
    const slots = MAX_CONCURRENT_DOWNLOADS - activeControllers.size;
    for (let i = 0; i < Math.min(slots, runnable.length); i++) {
      processQueueItem(runnable[i]);
    }
    const stillActive = activeControllers.size > 0 || queue.some((q) => q.status === 'queued' || q.status === 'downloading');
    if (!stillActive && !isSyncing && queue.some((q) => q.status === 'completed')) {
      // Notify UI that active batch drained
    }
  }

  function enqueueSongs(songs = []) {
    const known = db.getKnownTrackMap();
    let added = 0;
    for (const s of songs) {
      const id = s.id || s.videoId;
      if (!id) continue;
      const track = known.get(id);
      if (track && !track.deleted && track.file_name && fs.existsSync(path.join(getMusicDir(), track.file_name))) {
        continue;
      }
      const existingQ = db.getQueueItem(id);
      if (existingQ && (existingQ.status === 'queued' || existingQ.status === 'downloading')) {
        continue;
      }
      db.upsertQueueItem({
        song_id: id,
        title: s.title || 'Unknown Title',
        artist: s.artist || 'Unknown Artist',
        album: s.album || '',
        thumbnail_url: s.thumbnailLarge || s.thumbnail || '',
        duration: s.duration || 0,
        source: s.source || 'manual',
        status: 'queued',
        progress: 0,
      });
      added++;
    }
    emitQueueSnapshot();
    schedulePump();
    return { added, queue: db.getQueue() };
  }

  function pauseSong(songId) {
    const item = db.getQueueItem(songId);
    if (!item) return;
    db.updateQueueStatus(songId, {
      status: 'paused',
      progress: item.progress,
      downloadedBytes: item.downloaded_bytes,
      totalBytes: item.total_bytes,
      attempts: item.attempts,
    });
    const ctrl = activeControllers.get(songId);
    if (ctrl) ctrl.abort();
    emitQueueSnapshot();
  }

  function resumeSong(songId) {
    const item = db.getQueueItem(songId);
    if (!item) return;
    db.updateQueueStatus(songId, {
      status: 'queued',
      progress: item.progress,
      downloadedBytes: item.downloaded_bytes,
      totalBytes: item.total_bytes,
      error: null,
      attempts: item.attempts,
    });
    emitQueueSnapshot();
    schedulePump();
  }

  function retryFailed(songId = null) {
    for (const item of db.getQueue()) {
      if (item.status === 'failed' && (!songId || item.song_id === songId)) {
        db.updateQueueStatus(item.song_id, { status: 'queued', progress: 0, error: null, attempts: item.attempts });
      }
    }
    emitQueueSnapshot();
    schedulePump();
  }

  function cancelSong(songId) {
    const ctrl = activeControllers.get(songId);
    if (ctrl) ctrl.abort();
    db.deleteQueueItem(songId);
    emitQueueSnapshot();
  }

  function pauseAll() {
    for (const item of db.getQueue()) {
      if (item.status === 'queued' || item.status === 'downloading') {
        db.updateQueueStatus(item.song_id, {
          status: 'paused',
          progress: item.progress,
          downloadedBytes: item.downloaded_bytes,
          totalBytes: item.total_bytes,
          attempts: item.attempts,
        });
      }
    }
    for (const ctrl of activeControllers.values()) ctrl.abort();
    emitQueueSnapshot();
  }

  function resumeAll() {
    for (const item of db.getQueue()) {
      if (item.status === 'paused') {
        db.updateQueueStatus(item.song_id, {
          status: 'queued',
          progress: item.progress,
          downloadedBytes: item.downloaded_bytes,
          totalBytes: item.total_bytes,
          error: null,
          attempts: item.attempts,
        });
      }
    }
    emitQueueSnapshot();
    schedulePump();
  }

  function clearCompleted() {
    db.clearFinishedQueue();
    emitQueueSnapshot();
  }

  async function syncLikedAndHistory() {
    if (isSyncing) return { success: false, message: 'Sync already running' };
    isSyncing = true;
    onEvent({ type: 'status', message: 'Fetching liked & recently played songs via InnerTube...' });

    try {
      const { liked_songs = [], history_songs = [] } = await innertube.getLikedAndHistory(authOpts);
      const likedIds = new Set(liked_songs.map((s) => s.id));
      const historyIds = new Set(history_songs.map((s) => s.id));
      const known = db.getKnownTrackMap();

      // Update metadata/source for already-known active tracks
      for (const song of [...liked_songs, ...history_songs]) {
        const existing = known.get(song.id);
        if (!existing || existing.deleted) continue;
        if (likedIds.has(song.id) && existing.source === 'recent') {
          db.updateTrackSource(song.id, 'liked', existing.added_at);
        } else if (!likedIds.has(song.id) && historyIds.has(song.id) && existing.source === 'recent') {
          db.updateTrackSource(song.id, 'recent', Date.now());
        }
      }

      // Queue only tracks not already present (and not intentionally deleted)
      const combined = [];
      const seen = new Set();
      for (const s of [...liked_songs, ...history_songs]) {
        if (!seen.has(s.id)) {
          seen.add(s.id);
          combined.push(s);
        }
      }

      const targetMusicDir = getMusicDir();
      const toDownload = combined.filter((s) => {
        const existing = known.get(s.id);
        if (!existing) return true;
        if (existing.deleted) return false;
        return !existing.file_name || !fs.existsSync(path.join(targetMusicDir, existing.file_name));
      });

      onEvent({
        type: 'status',
        message: `Found ${liked_songs.length} liked & ${history_songs.length} recent tracks (${toDownload.length} new).`,
      });

      if (toDownload.length > 0) {
        enqueueSongs(toDownload);
      }

      // Expire recent tracks older than 7 days
      const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
      const expired = db.getExpiredRecentTracks(Date.now() - SEVEN_DAYS_MS);
      let cleaned = 0;
      for (const track of expired) {
        if (track.file_name) {
          await fsp.unlink(path.join(targetMusicDir, track.file_name)).catch(() => {});
        }
        if (track.local_thumb_file) {
          await fsp.unlink(path.join(targetMusicDir, track.local_thumb_file)).catch(() => {});
        }
        db.markTrackDeleted(track.id, true);
        cleaned++;
      }

      if (cleaned > 0) {
        onEvent({ type: 'status', message: `Cleaned up ${cleaned} expired recent track(s).` });
        onLibraryChanged();
      }

      onEvent({ type: 'done', message: toDownload.length > 0 ? `Queued ${toDownload.length} track(s) for download!` : 'Sync complete!' });
      return { success: true, queued: toDownload.length, cleaned };
    } catch (err) {
      onEvent({ type: 'error', message: err.message || 'Sync failed' });
      return { success: false, message: err.message };
    } finally {
      isSyncing = false;
    }
  }

  // Resume any queued items left from previous session
  if (db.getQueue().some((q) => q.status === 'queued')) {
    schedulePump();
  }

  function findLocalTrackSource({ songId, fileName } = {}) {
    const dir = getMusicDir();
    if (fileName) {
      const direct = path.join(dir, path.basename(fileName));
      if (fs.existsSync(direct)) return { filePath: direct, ext: path.extname(direct) || '.m4a' };
    }
    if (songId) {
      const track = db.getTrackById(songId);
      if (track && !track.deleted && track.file_name) {
        const p = path.join(dir, path.basename(track.file_name));
        if (fs.existsSync(p)) return { filePath: p, ext: path.extname(p) || '.m4a' };
      }
      const cached = audioCache ? audioCache.getCachedFile(songId) : null;
      if (cached && fs.existsSync(cached.filePath)) {
        return { filePath: cached.filePath, ext: extFromMime(cached.mime_type) || '.webm' };
      }
    }
    return null;
  }

  async function resolveExportCandidate({ songId, fileName } = {}) {
    const local = findLocalTrackSource({ songId, fileName });
    if (local) return { ...local, resolved: null };
    if (!songId || !streamResolver) return null;
    const resolved = await streamResolver.resolve(songId, { priority: 'high' });
    return {
      filePath: null,
      ext: extFromMime(resolved?.mimeType || '') || '.webm',
      resolved,
    };
  }

  async function exportTrackToPath({ songId, fileName, destPath, resolved: preResolved } = {}) {
    if (!destPath) throw new Error('Destination path required');
    await fsp.mkdir(path.dirname(destPath), { recursive: true });
    const local = findLocalTrackSource({ songId, fileName });
    if (local) {
      await fsp.copyFile(local.filePath, destPath);
      return { success: true, filePath: destPath, source: 'disk' };
    }
    const targetTempDir = ensureDirs();
    const tmpOut = path.join(targetTempDir, `export-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.part`);
    try {
      const resolved = preResolved?.url ? preResolved : await streamResolver.resolve(songId, { priority: 'high' });
      await downloadWithParallelRanges({
        url: resolved.url,
        headers: resolved.headers,
        destPath: tmpOut,
        expectedLength: resolved.contentLength,
      });
      try {
        await fsp.rename(tmpOut, destPath);
      } catch (_) {
        await fsp.copyFile(tmpOut, destPath);
        await fsp.unlink(tmpOut).catch(() => {});
      }
      return { success: true, filePath: destPath, source: 'stream' };
    } catch (err) {
      await fsp.unlink(tmpOut).catch(() => {});
      throw err;
    }
  }

  return {
    setMusicDir,
    getMusicDir,
    resolveExportCandidate,
    exportTrackToPath,
    enqueueSongs,
    pauseSong,
    resumeSong,
    retryFailed,
    cancelSong,
    pauseAll,
    resumeAll,
    clearCompleted,
    syncLikedAndHistory,
    getQueue: () => db.getQueue(),
  };
}

module.exports = {
  createDownloadManager,
  sanitizeFileName,
};
