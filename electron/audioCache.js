const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const http = require('http');
const https = require('https');

const RANGE_CHUNK_BYTES = 512 * 1024; // 512 KB chunks (keeps in-flight buffers tiny while beating CDN throttle)
const RANGE_CONCURRENCY = 2;
const DEFAULT_MAX_CACHE_BYTES = 1024 * 1024 * 1024; // 1 GB LRU cache
const MAX_CACHEABLE_TRACK_BYTES = 64 * 1024 * 1024;

const keepAliveHttp = new http.Agent({ keepAlive: true, maxSockets: 6, maxFreeSockets: 2 });
const keepAliveHttps = new https.Agent({ keepAlive: true, maxSockets: 6, maxFreeSockets: 2 });

function getPreferredIpFamily(targetUrl) {
  try {
    const ipParam = new URL(targetUrl).searchParams.get('ip');
    if (ipParam && /^\d{1,3}(\.\d{1,3}){3}$/.test(ipParam)) return 4;
  } catch (_) {}
  return undefined;
}

function requestNodeStream(targetUrl, headers = {}, { signal, redirectsLeft = 4, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      return reject(err);
    }

    const mod = targetUrl.startsWith('https') ? https : http;
    const agent = targetUrl.startsWith('https') ? keepAliveHttps : keepAliveHttp;
    const family = getPreferredIpFamily(targetUrl);

    let req = null;
    let settled = false;
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      if (req) {
        try { req.destroy(); } catch (_) {}
      }
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    req = mod.get(targetUrl, { headers, agent, ...(family ? { family } : {}) }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
        res.resume();
        cleanup();
        settled = true;
        return resolve(requestNodeStream(res.headers.location, headers, { signal, redirectsLeft: redirectsLeft - 1, timeoutMs }));
      }
      settled = true;
      cleanup();
      resolve(res);
    });

    req.setTimeout(timeoutMs, () => {
      if (!settled) {
        req.destroy(new Error('HTTP timeout'));
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
  });
}

function readStreamToBuffer(res, signal) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const onAbort = () => {
      try { res.destroy(); } catch (_) {}
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    };
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('end', () => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(Buffer.concat(chunks));
    });
    res.on('error', (err) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(err);
    });
  });
}

function parseContentRange(header) {
  if (!header) return null;
  const m = String(header).match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = Number(m[3]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(total) || start > end || end >= total) {
    return null;
  }
  return { start, end, total };
}

function extFromMime(mimeType) {
  const m = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (m === 'audio/mp4' || m === 'audio/x-m4a' || m === 'audio/aac') return '.m4a';
  if (m === 'audio/ogg' || m === 'audio/opus') return '.opus';
  if (m === 'audio/mpeg' || m === 'audio/mp3') return '.mp3';
  if (m === 'audio/flac') return '.flac';
  return '.webm';
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }
}

async function writeResponseToFile(res, destPath, maxBytes, onProgress, signal) {
  const cl = Number(res.headers['content-length'] || 0);
  const totalBytes = Number.isFinite(cl) && cl > 0 ? cl : null;
  if (totalBytes && totalBytes > maxBytes) {
    res.destroy();
    throw new Error('File exceeds maximum allowed size');
  }

  const handle = await fsp.open(destPath, 'w');
  let written = 0;
  let lastReported = 0;

  try {
    for await (const chunk of res) {
      throwIfAborted(signal);
      if (!chunk || chunk.length === 0) continue;
      if (written + chunk.length > maxBytes) {
        res.destroy();
        throw new Error('Download limit exceeded');
      }
      await handle.write(chunk, 0, chunk.length, written);
      written += chunk.length;
      if (onProgress && (written - lastReported >= 131072 || (totalBytes && written === totalBytes))) {
        lastReported = written;
        onProgress(written, totalBytes);
      }
    }
    await handle.sync().catch(() => {});
  } finally {
    await handle.close().catch(() => {});
  }

  if (written < 1024 || (totalBytes && written !== totalBytes)) {
    throw new Error(`Incomplete download (${written}/${totalBytes || '?'} bytes)`);
  }
  if (onProgress) onProgress(written, totalBytes || written);
  return { bytes: written, mimeType: res.headers['content-type'] || '' };
}

async function downloadSingleStream({ url, headers = {}, destPath, maxBytes = 512 * 1024 * 1024, onProgress, signal }) {
  throwIfAborted(signal);
  const res = await requestNodeStream(url, headers, { signal });
  if (res.statusCode < 200 || res.statusCode >= 300) {
    res.resume();
    const err = new Error(`HTTP ${res.statusCode}`);
    err.status = res.statusCode;
    throw err;
  }
  return writeResponseToFile(res, destPath, maxBytes, onProgress, signal);
}

async function downloadWithParallelRanges({
  url,
  headers = {},
  destPath,
  expectedLength = null,
  maxBytes = 512 * 1024 * 1024,
  chunkBytes = RANGE_CHUNK_BYTES,
  concurrency = RANGE_CONCURRENCY,
  onProgress,
  signal,
}) {
  throwIfAborted(signal);

  let totalBytes = Number.isFinite(expectedLength) && expectedLength > 0 && expectedLength <= maxBytes ? expectedLength : null;
  let mimeType = '';
  let prefetchedChunk0 = null;

  // Discover total byte length via full Chunk 0 request only when exact length isn't already known.
  // Never probe with `bytes=0-0`: YouTube CDN (`c=TVHTML5`) rejects 1-byte probes with HTTP 403.
  if (!totalBytes) {
    const chunk0Res = await requestNodeStream(url, { ...headers, Range: `bytes=0-${chunkBytes - 1}` }, { signal });
    const status = chunk0Res.statusCode;
    if (status === 403 || status === 410 || status === 429) {
      chunk0Res.resume();
      const err = new Error(`HTTP ${status}`);
      err.status = status;
      throw err;
    }
    if (status === 200) {
      return writeResponseToFile(chunk0Res, destPath, maxBytes, onProgress, signal);
    }
    if (status === 206) {
      const parsed = parseContentRange(chunk0Res.headers['content-range']);
      const chunk0Buf = await readStreamToBuffer(chunk0Res, signal);
      mimeType = chunk0Res.headers['content-type'] || '';
      if (parsed && parsed.start === 0 && parsed.total > 0 && parsed.total <= maxBytes) {
        totalBytes = parsed.total;
        prefetchedChunk0 = chunk0Buf;
      } else {
        if (parsed && parsed.total > maxBytes) {
          throw new Error('File exceeds maximum allowed size');
        }
        return downloadSingleStream({ url, headers, destPath, maxBytes, onProgress, signal });
      }
    } else {
      chunk0Res.resume();
      return downloadSingleStream({ url, headers, destPath, maxBytes, onProgress, signal });
    }
  }

  if (totalBytes <= chunkBytes && prefetchedChunk0 && prefetchedChunk0.length === totalBytes) {
    await fsp.writeFile(destPath, prefetchedChunk0);
    if (onProgress) onProgress(totalBytes, totalBytes);
    return { bytes: totalBytes, mimeType };
  }

  if (totalBytes <= chunkBytes) {
    return downloadSingleStream({ url, headers, destPath, maxBytes, onProgress, signal });
  }

  const numChunks = Math.ceil(totalBytes / chunkBytes);
  const handle = await fsp.open(destPath, 'w+');
  let completed = false;
  let writtenBytes = 0;
  let lastReported = 0;

  try {
    await handle.truncate(totalBytes);
    let nextIndex = 0;

    if (prefetchedChunk0) {
      await handle.write(prefetchedChunk0, 0, prefetchedChunk0.length, 0);
      writtenBytes += prefetchedChunk0.length;
      nextIndex = 1;
      if (onProgress) {
        lastReported = writtenBytes;
        onProgress(writtenBytes, totalBytes);
      }
    }

    const worker = async () => {
      while (true) {
        throwIfAborted(signal);
        const index = nextIndex++;
        if (index >= numChunks) return;

        const start = index * chunkBytes;
        const end = Math.min(start + chunkBytes - 1, totalBytes - 1);
        const expectedChunkSize = end - start + 1;

        let attempt = 0;
        while (true) {
          attempt++;
          try {
            const res = await requestNodeStream(url, { ...headers, Range: `bytes=${start}-${end}` }, { signal });
            if (res.statusCode !== 206) {
              res.resume();
              const err = new Error(`Chunk HTTP ${res.statusCode}`);
              err.status = res.statusCode;
              throw err;
            }
            const buf = await readStreamToBuffer(res, signal);
            if (buf.length !== expectedChunkSize) {
              throw new Error(`Chunk size mismatch: got ${buf.length}, expected ${expectedChunkSize}`);
            }
            await handle.write(buf, 0, buf.length, start);
            writtenBytes += buf.length;
            if (onProgress && (writtenBytes - lastReported >= 131072 || writtenBytes === totalBytes)) {
              lastReported = writtenBytes;
              onProgress(writtenBytes, totalBytes);
            }
            break;
          } catch (err) {
            if (err.name === 'AbortError' || err.status === 403 || err.status === 410 || err.status === 429 || attempt >= 3) {
              throw err;
            }
            await new Promise((r) => setTimeout(r, 350 * attempt));
          }
        }
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, numChunks) }, () => worker());
    await Promise.all(workers);
    await handle.sync().catch(() => {});
    completed = true;
    if (onProgress) onProgress(totalBytes, totalBytes);
    return { bytes: totalBytes, mimeType };
  } finally {
    await handle.close().catch(() => {});
    if (!completed) {
      await fsp.unlink(destPath).catch(() => {});
    }
  }
}

function createAudioCache({ cacheDir, db, streamResolver, maxBytes = DEFAULT_MAX_CACHE_BYTES }) {
  if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });

  try {
    for (const f of fs.readdirSync(cacheDir)) {
      if (f.endsWith('.tmp')) {
        fs.unlinkSync(path.join(cacheDir, f));
      }
    }
  } catch (_) {}

  const activeCaptures = new Map();
  const activePrefetchControllers = new Map();

  function preemptForPlay(activeVideoId) {
    for (const [id, controller] of activePrefetchControllers.entries()) {
      if (id !== activeVideoId) {
        try { controller.abort(); } catch (_) {}
        activePrefetchControllers.delete(id);
      }
    }
  }

  function evictIfNeeded(incomingBytes = 0) {
    if (maxBytes <= 0) return;
    const summary = db.getCacheSummary();
    let total = (summary?.totalBytes || 0) + incomingBytes;
    if (total <= maxBytes) return;

    const lruList = db.listCacheLru();
    for (const entry of lruList) {
      if (total <= maxBytes) break;
      const fp = path.join(cacheDir, entry.file_name);
      try {
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch (_) {}
      db.deleteCacheEntry(entry.song_id);
      total -= entry.file_size || 0;
    }
  }

  function getCachedFile(videoId) {
    if (!videoId) return null;
    const entry = db.getCacheEntry(videoId);
    if (!entry) return null;
    const fullPath = path.join(cacheDir, entry.file_name);
    if (!fs.existsSync(fullPath)) {
      db.deleteCacheEntry(videoId);
      return null;
    }
    try {
      const st = fs.statSync(fullPath);
      if (st.size < 1024) {
        fs.unlinkSync(fullPath);
        db.deleteCacheEntry(videoId);
        return null;
      }
      db.touchCacheEntry(videoId);
      return {
        ...entry,
        filePath: fullPath,
        fileSize: st.size,
      };
    } catch (_) {
      return null;
    }
  }

  async function captureTrack(videoId, { signal = null } = {}) {
    if (!videoId || maxBytes <= 0 || signal?.aborted) return null;
    const existing = getCachedFile(videoId);
    if (existing) return existing;
    if (activeCaptures.has(videoId)) return activeCaptures.get(videoId);

    const job = (async () => {
      let tempPath = null;
      try {
        let resolved = null;
        let dl = null;

        for (let attempt = 1; attempt <= 2; attempt++) {
          throwIfAborted(signal);
          resolved = await streamResolver.resolve(videoId, { refresh: attempt > 1 });
          throwIfAborted(signal);
          if (!resolved || !resolved.url) return null;
          if (resolved.contentLength && resolved.contentLength > MAX_CACHEABLE_TRACK_BYTES) return null;

          evictIfNeeded(resolved.contentLength || 8 * 1024 * 1024);

          const ext = extFromMime(resolved.mimeType);
          const fileName = `${videoId}${ext}`;
          const finalPath = path.join(cacheDir, fileName);
          tempPath = path.join(cacheDir, `.${videoId}.${Date.now()}.tmp`);

          try {
            dl = await downloadWithParallelRanges({
              url: resolved.url,
              headers: resolved.headers,
              destPath: tempPath,
              expectedLength: resolved.contentLength,
              maxBytes: MAX_CACHEABLE_TRACK_BYTES,
              signal,
            });
            await fsp.rename(tempPath, finalPath);
            tempPath = null;

            db.upsertCacheEntry({
              songId: videoId,
              fileName,
              mimeType: resolved.mimeType || dl.mimeType,
              itag: resolved.itag,
              fileSize: dl.bytes,
              loudnessDb: resolved.loudnessDb,
            });
            return getCachedFile(videoId);
          } catch (err) {
            if (tempPath) {
              await fsp.unlink(tempPath).catch(() => {});
              tempPath = null;
            }
            if ((err.status === 403 || err.status === 410 || err.status === 429) && attempt < 2) {
              streamResolver.reportFailure(videoId, resolved.profileId);
              await new Promise((r) => setTimeout(r, 350));
              continue;
            }
            throw err;
          }
        }
        return null;
      } catch (_) {
        return null;
      } finally {
        if (tempPath) await fsp.unlink(tempPath).catch(() => {});
        activeCaptures.delete(videoId);
      }
    })();

    activeCaptures.set(videoId, job);
    return job;
  }

  function prefetchTracks(videoIds = []) {
    const targets = videoIds.filter(Boolean).slice(0, 2);
    for (const id of targets) {
      const track = db.getTrackById(id);
      if (track && !track.deleted && track.file_name) continue;
      if (!getCachedFile(id) && !activeCaptures.has(id)) {
        const controller = new AbortController();
        activePrefetchControllers.set(id, controller);
        captureTrack(id, { signal: controller.signal })
          .catch(() => {})
          .finally(() => {
            if (activePrefetchControllers.get(id) === controller) {
              activePrefetchControllers.delete(id);
            }
          });
      }
    }
  }

  function getStats() {
    return db.getCacheSummary();
  }

  function clearAll() {
    try {
      for (const f of fs.readdirSync(cacheDir)) {
        try { fs.unlinkSync(path.join(cacheDir, f)); } catch (_) {}
      }
    } catch (_) {}
    db.clearCacheTable();
    return { success: true };
  }

  return {
    getCachedFile,
    captureTrack,
    prefetchTracks,
    preemptForPlay,
    getStats,
    clearAll,
    evictIfNeeded,
  };
}

module.exports = {
  createAudioCache,
  downloadWithParallelRanges,
  downloadSingleStream,
  parseContentRange,
  extFromMime,
  getPreferredIpFamily,
};
