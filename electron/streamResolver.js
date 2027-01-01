const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');
const { CLIENTS, innertubeRequest, loadAuthContext, hasVisitorData } = require('./innertube');

const STREAM_CACHE_TTL_MS = 20 * 60 * 1000;
const FAILED_PROFILE_TTL_MS = 120 * 1000;
const PLAYER_REFRESH_TTL_MS = 4 * 60 * 60 * 1000;
const PLAYER_IDLE_EVICT_MS = 90 * 1000;
const MAX_CACHE_SIZE = 24;
const HEAD_CHUNK_BYTES = 192 * 1024;
const MAX_HEAD_CACHE = 2;
const HEAD_CACHE_TTL_MS = 2 * 60 * 1000;

const CLIENT_ORDER = [
  { key: 'VISIONOS', client: CLIENTS.VISIONOS, useAuth: false, needsPlayer: false },
  { key: 'WEB_REMIX_AUTH', client: CLIENTS.WEB_REMIX, useAuth: true, needsPlayer: true },
  { key: 'WEB_REMIX_GUEST', client: CLIENTS.WEB_REMIX, useAuth: false, needsPlayer: true },
];

let evalShimConfigured = false;

const traceLog = (...args) => {
  if (process.env.NS_TRACE === '1') console.log('[SR_TRACE]', ...args);
};

function createStreamResolver({
  getYtDlpPath,
  getCookiesPath,
  authOpts = {},
  playerCacheDir = null,
  httpAgent = null,
  httpsAgent = null,
} = {}) {
  const sharedHttpAgent = httpAgent || new http.Agent({ keepAlive: true, maxSockets: 10, maxFreeSockets: 4 });
  const sharedHttpsAgent = httpsAgent || new https.Agent({ keepAlive: true, maxSockets: 10, maxFreeSockets: 4 });
  const streamCache = new Map();
  const headCache = new Map();
  const headInFlight = new Map();
  const inFlight = new Map();
  const failedProfiles = new Map();
  let bgPrewarmEpoch = 0;

  let playerState = { player: null, createdAt: 0 };
  let playerInitPromise = null;
  let playerDisabledUntil = 0;
  let playerEvictTimer = null;

  function schedulePlayerEvict() {
    if (playerEvictTimer) clearTimeout(playerEvictTimer);
    playerEvictTimer = setTimeout(() => {
      playerEvictTimer = null;
      playerState = { player: null, createdAt: 0 };
    }, PLAYER_IDLE_EVICT_MS);
    if (typeof playerEvictTimer.unref === 'function') {
      playerEvictTimer.unref();
    }
  }

  function clearPlayer() {
    if (playerEvictTimer) {
      clearTimeout(playerEvictTimer);
      playerEvictTimer = null;
    }
    playerState = { player: null, createdAt: 0 };
  }

  const resolvedPlayerCacheDir =
    playerCacheDir ||
    path.join(authOpts?.userDataPath || os.tmpdir(), 'yt-player-cache');

  async function getYoutubePlayer({ forceRefresh = false, maxWaitMs = 0 } = {}) {
    const now = Date.now();
    if (!forceRefresh && playerState.player && now - playerState.createdAt < PLAYER_REFRESH_TTL_MS) {
      schedulePlayerEvict();
      return playerState.player;
    }
    if (!forceRefresh && now < playerDisabledUntil) {
      return null;
    }
    if (!playerInitPromise) {
      playerInitPromise = (async () => {
        try {
          const { Player, Platform, UniversalCache } = await import('youtubei.js');
          if (!evalShimConfigured) {
            Platform.shim.eval = async (data, env) => {
              const properties = [];
              if (env.n) properties.push(`n: exportedVars.nFunction(${JSON.stringify(env.n)})`);
              if (env.sig) properties.push(`sig: exportedVars.sigFunction(${JSON.stringify(env.sig)})`);
              const code = `${data.output}\nreturn { ${properties.join(', ')} }`;
              return new Function(code)();
            };
            evalShimConfigured = true;
          }
          const cache = new UniversalCache(true, resolvedPlayerCacheDir);
          const player = await Player.create(cache);
          playerState = { player, createdAt: Date.now() };
          playerDisabledUntil = 0;
          schedulePlayerEvict();
          return player;
        } catch (err) {
          console.warn('[StreamResolver] Player decipher init warning:', err.message);
          playerDisabledUntil = Date.now() + 60_000;
          return null;
        } finally {
          playerInitPromise = null;
        }
      })();
    }

    if (maxWaitMs > 0) {
      let timer;
      try {
        return await Promise.race([
          playerInitPromise,
          new Promise((res) => { timer = setTimeout(() => res(null), maxWaitMs); }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    return playerInitPromise;
  }

  function prewarmPlayer() {
    return getYoutubePlayer().catch(() => null);
  }

  function isFresh(entry) {
    if (!entry || !entry.url) return false;
    const now = Date.now();
    if (entry.expiresAt && now > entry.expiresAt - 60_000) return false;
    return now - entry.resolvedAt < STREAM_CACHE_TTL_MS;
  }

  function isProfileCoolingDown(videoId, profileKey) {
    const key = `${videoId}:${profileKey}`;
    const until = failedProfiles.get(key);
    if (!until) return false;
    if (Date.now() > until) {
      failedProfiles.delete(key);
      return false;
    }
    return true;
  }

  function reportFailure(videoId, profileKey) {
    if (!videoId || !profileKey) return;
    failedProfiles.set(`${videoId}:${profileKey}`, Date.now() + FAILED_PROFILE_TTL_MS);
    streamCache.delete(videoId);
  }

  function putCache(videoId, entry) {
    if (streamCache.size >= MAX_CACHE_SIZE) {
      const oldest = streamCache.keys().next().value;
      streamCache.delete(oldest);
    }
    streamCache.set(videoId, entry);
  }

  async function pickBestAudioFormat(streamingData = {}, player = null) {
    const adaptive = Array.isArray(streamingData.adaptiveFormats) ? streamingData.adaptiveFormats : [];
    const audioCandidates = adaptive.filter(
      (f) => f && typeof f.mimeType === 'string' && f.mimeType.startsWith('audio/') && (f.url || f.signatureCipher || f.cipher)
    );
    if (audioCandidates.length === 0) return null;

    // Prefer Opus (itag 251/250/249) or AAC M4A (itag 140/139) with highest bitrate
    audioCandidates.sort((a, b) => {
      const aOpus = a.mimeType.includes('opus') ? 1 : 0;
      const bOpus = b.mimeType.includes('opus') ? 1 : 0;
      if (aOpus !== bOpus) return bOpus - aOpus;
      return (b.bitrate || 0) - (a.bitrate || 0);
    });

    const best = audioCandidates[0];
    let finalUrl = best.url || null;

    if (player && (best.signatureCipher || best.cipher || finalUrl)) {
      try {
        finalUrl = await player.decipher(best.url, best.signatureCipher, best.cipher);
      } catch (err) {
        if (!best.url) throw err;
      }
    }

    if (!finalUrl) return null;

    const expireMatch = finalUrl.match(/[?&]expire=(\d+)/);
    const clenMatch = finalUrl.match(/[?&]clen=(\d+)/);
    const expiresAt = expireMatch ? Number(expireMatch[1]) * 1000 : Date.now() + STREAM_CACHE_TTL_MS;
    const contentLength = best.contentLength ? Number(best.contentLength) : (clenMatch ? Number(clenMatch[1]) : null);

    return {
      url: finalUrl,
      itag: best.itag || null,
      mimeType: best.mimeType.split(';')[0].trim(),
      codecs: best.mimeType,
      bitrate: best.bitrate || 0,
      contentLength,
      approxDurationMs: best.approxDurationMs ? Number(best.approxDurationMs) : null,
      expiresAt,
    };
  }

  async function resolveViaInnerTubeClient(videoId, profile, { maxWaitMs = 0 } = {}) {
    const auth = profile.useAuth ? loadAuthContext(authOpts) : null;
    if (profile.useAuth && !auth?.hasAuth) {
      throw new Error('Auth not configured');
    }
    const player = profile.needsPlayer ? await getYoutubePlayer({ maxWaitMs }) : null;
    if (profile.needsPlayer && !player) {
      throw new Error('Player decipherer unavailable');
    }

    const body = {
      videoId,
      contentCheckOk: true,
      racyCheckOk: true,
    };
    if (player?.signature_timestamp) {
      body.playbackContext = {
        contentPlaybackContext: {
          signatureTimestamp: player.signature_timestamp,
        },
      };
    }

    const hadVisitorData = typeof hasVisitorData === 'function' ? hasVisitorData() : false;
    let data = await innertubeRequest(
      'player',
      body,
      { client: profile.client, useAuth: Boolean(profile.useAuth && auth?.hasAuth), auth, timeoutMs: 5500 }
    );

    let status = data?.playabilityStatus?.status;
    if (!profile.useAuth && !hadVisitorData && status && status !== 'OK' && data?.responseContext?.visitorData) {
      data = await innertubeRequest(
        'player',
        body,
        { client: profile.client, useAuth: false, auth: null, timeoutMs: 5500 }
      );
      status = data?.playabilityStatus?.status;
    }
    if (status && status !== 'OK') {
      throw new Error(`Playability ${status}: ${data?.playabilityStatus?.reason || ''}`);
    }

    const fmt = await pickBestAudioFormat(data?.streamingData, player);
    if (!fmt) {
      throw new Error('No direct or decipherable audio format');
    }

    const vd = data?.videoDetails || {};
    const audioConfig = data?.playerConfig?.audioConfig || {};

    return {
      videoId,
      ...fmt,
      title: vd.title || null,
      artist: vd.author || null,
      duration: vd.lengthSeconds ? Number(vd.lengthSeconds) : fmt.approxDurationMs ? Math.round(fmt.approxDurationMs / 1000) : null,
      loudnessDb: typeof audioConfig.loudnessDb === 'number' ? audioConfig.loudnessDb : null,
      headers: {
        'User-Agent': profile.client.userAgent,
      },
      clientName: profile.key,
      profileId: profile.key,
      resolvedAt: Date.now(),
    };
  }

  function resolveViaYtDlp(videoId) {
    return new Promise((resolve, reject) => {
      const ytdlpBin = typeof getYtDlpPath === 'function' ? getYtDlpPath() : 'yt-dlp';
      const cookiesPath = typeof getCookiesPath === 'function' ? getCookiesPath() : null;
      const targetUrl = `https://music.youtube.com/watch?v=${videoId}`;

      const buildArgs = (withCookies) => {
        const args = [
          '--no-update',
          '--no-playlist',
          '--js-runtimes',
          `node:${process.execPath}`,
          '-f',
          'bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio',
          '-j',
          '--no-warnings',
        ];
        if (withCookies && cookiesPath) {
          args.push('--cookies', cookiesPath);
        }
        args.push(targetUrl);
        return args;
      };

      const run = (withCookies) => {
        const proc = spawn(ytdlpBin, buildArgs(withCookies), {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
          windowsHide: true,
        });
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => {
          try { proc.kill('SIGKILL'); } catch (_) {}
        }, 25000);

        proc.stdout.on('data', (d) => { stdout += d.toString(); });
        proc.stderr.on('data', (d) => { stderr += d.toString(); });
        proc.on('error', (err) => {
          clearTimeout(timer);
          if (withCookies) run(false);
          else reject(err);
        });
        proc.on('close', (code) => {
          clearTimeout(timer);
          if (code !== 0 || !stdout.trim()) {
            if (withCookies) return run(false);
            return reject(new Error(stderr.slice(-200) || `yt-dlp exited with code ${code}`));
          }
          try {
            const info = JSON.parse(stdout.trim().split('\n').pop());
            if (!info.url) throw new Error('yt-dlp returned no stream url');
            const ext = (info.ext || '').toLowerCase();
            const mimeType =
              ext === 'webm' ? 'audio/webm' :
              ext === 'm4a' || ext === 'mp4' ? 'audio/mp4' :
              ext === 'opus' || ext === 'ogg' ? 'audio/ogg' :
              'audio/webm';
            const expireMatch = info.url.match(/[?&]expire=(\d+)/);
            const clenMatch = info.url.match(/[?&]clen=(\d+)/);
            const expiresAt = expireMatch ? Number(expireMatch[1]) * 1000 : Date.now() + STREAM_CACHE_TTL_MS;
            const exactLength = info.filesize || (clenMatch ? Number(clenMatch[1]) : null);
            resolve({
              videoId,
              url: info.url,
              itag: info.format_id ? Number(info.format_id) || null : null,
              mimeType,
              codecs: info.acodec || '',
              bitrate: info.abr ? Math.round(info.abr * 1000) : 0,
              contentLength: exactLength,
              duration: info.duration || null,
              title: info.title || null,
              artist: info.artist || info.uploader || null,
              loudnessDb: null,
              expiresAt,
              headers: info.http_headers || {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
              },
              clientName: 'YTDLP',
              profileId: 'YTDLP',
              resolvedAt: Date.now(),
            });
          } catch (err) {
            if (withCookies) run(false);
            else reject(err);
          }
        });
      };

      run(Boolean(cookiesPath));
    });
  }

  function preemptForPlay() {
    bgPrewarmEpoch += 1;
  }

  async function resolve(videoId, { refresh = false, priority = 'normal' } = {}) {
    if (!videoId) throw new Error('Missing videoId');
    if (priority === 'high') preemptForPlay();

    if (!refresh) {
      const cached = streamCache.get(videoId);
      if (isFresh(cached)) return cached;
      if (inFlight.has(videoId)) return inFlight.get(videoId);
    }

    const promise = (async () => {
      const tStart = Date.now();
      traceLog('resolve_start', videoId);
      for (const profile of CLIENT_ORDER) {
        if (isProfileCoolingDown(videoId, profile.key)) continue;
        const tProf = Date.now();
        try {
          const res = await resolveViaInnerTubeClient(videoId, profile, { maxWaitMs: 0 });
          traceLog('resolve_ok', videoId, profile.key, Date.now() - tProf, 'total=', Date.now() - tStart);
          putCache(videoId, res);
          return res;
        } catch (err) {
          traceLog('resolve_err', videoId, profile.key, Date.now() - tProf, err.message);
          if (err.message === 'Auth not configured') continue;
          if (/403|410|Playability/i.test(err.message)) {
            failedProfiles.set(`${videoId}:${profile.key}`, Date.now() + FAILED_PROFILE_TTL_MS);
          }
        }
      }

      const tYt = Date.now();
      const fallback = await resolveViaYtDlp(videoId);
      traceLog('resolve_ytdlp', videoId, Date.now() - tYt);
      putCache(videoId, fallback);
      return fallback;
    })();

    inFlight.set(videoId, promise);
    try {
      return await promise;
    } finally {
      if (inFlight.get(videoId) === promise) {
        inFlight.delete(videoId);
      }
    }
  }

  function putHeadChunk(videoId, chunkObj) {
    if (headCache.has(videoId)) headCache.delete(videoId);
    headCache.set(videoId, chunkObj);
    while (headCache.size > MAX_HEAD_CACHE) {
      const oldest = headCache.keys().next().value;
      headCache.delete(oldest);
    }
  }

  function getHeadChunk(videoId) {
    const entry = headCache.get(videoId);
    if (!entry) return null;
    if (Date.now() - entry.cachedAt > HEAD_CACHE_TTL_MS) {
      headCache.delete(videoId);
      return null;
    }
    return entry;
  }

  function fetchRangeViaKeepAlive(targetUrl, headers = {}, redirectsLeft = 3, timeoutMs = 3000) {
    return new Promise((resolveReq, rejectReq) => {
      const mod = targetUrl.startsWith('https') ? https : http;
      const agent = mod === https ? sharedHttpsAgent : sharedHttpAgent;
      let familyOpt = {};
      try {
        const ipParam = new URL(targetUrl).searchParams.get('ip');
        if (ipParam && /^\d{1,3}(\.\d{1,3}){3}$/.test(ipParam)) familyOpt = { family: 4 };
      } catch (_) {}

      const req = mod.get(targetUrl, { headers, agent, ...familyOpt }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          return resolveReq(fetchRangeViaKeepAlive(res.headers.location, headers, redirectsLeft - 1, timeoutMs));
        }
        if (res.statusCode !== 206) {
          res.resume();
          return resolveReq(null);
        }
        const chunks = [];
        let bytes = 0;
        res.on('data', (c) => {
          if (c?.length) {
            chunks.push(c);
            bytes += c.length;
          }
        });
        res.on('end', () => {
          if (bytes < 1024) return resolveReq(null);
          resolveReq({
            status: res.statusCode,
            contentRange: res.headers['content-range'] || '',
            contentType: res.headers['content-type'] || '',
            buf: Buffer.concat(chunks, bytes),
          });
        });
        res.on('error', rejectReq);
      });
      req.setTimeout(timeoutMs, () => {
        try { req.destroy(new Error('Head warm timeout')); } catch (_) {}
      });
      req.on('error', rejectReq);
    });
  }

  async function warmHeadChunk(videoId, resolved) {
    if (!videoId || !resolved?.url) return null;
    const cached = getHeadChunk(videoId);
    if (cached) return cached;
    if (headInFlight.has(videoId)) return headInFlight.get(videoId);

    const job = (async () => {
      try {
        const endByte = resolved.contentLength
          ? Math.min(HEAD_CHUNK_BYTES - 1, resolved.contentLength - 1)
          : HEAD_CHUNK_BYTES - 1;
        const result = await fetchRangeViaKeepAlive(resolved.url, {
          ...(resolved.headers || {}),
          Range: `bytes=0-${endByte}`,
        });
        if (!result) return null;
        const crMatch = String(result.contentRange).match(/^bytes\s+0-(\d+)\/(\d+)$/i);
        const totalSize = crMatch ? Number(crMatch[2]) : resolved.contentLength;
        if (!totalSize || totalSize <= 0) return null;
        const entry = {
          buf: result.buf,
          totalSize,
          mimeType: result.contentType || resolved.mimeType || 'audio/webm',
          cachedAt: Date.now(),
        };
        traceLog('head_cached', videoId, entry.buf.length, 'total=', totalSize);
        putHeadChunk(videoId, entry);
        return entry;
      } catch (_) {
        return null;
      } finally {
        if (headInFlight.get(videoId) === job) {
          headInFlight.delete(videoId);
        }
      }
    })();

    headInFlight.set(videoId, job);
    return job;
  }

  async function getOrAwaitHeadChunk(videoId, { maxWaitMs = 850, abortedFn = null } = {}) {
    const immediate = getHeadChunk(videoId);
    if (immediate) return immediate;
    const inflight = headInFlight.get(videoId);
    if (!inflight || (typeof abortedFn === 'function' && abortedFn())) return null;

    let timer = null;
    try {
      const winner = await Promise.race([
        inflight,
        new Promise((r) => {
          timer = setTimeout(() => r(null), maxWaitMs);
        }),
      ]);
      if (typeof abortedFn === 'function' && abortedFn()) return null;
      return winner || getHeadChunk(videoId);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Background URL + compact head prewarm (Player decipherer loads lazily ONLY on WEB_REMIX fallback)
  let activePrewarms = 0;
  async function prewarmStreams(videoIds = [], { isLocalFn, headCount = 1 } = {}) {
    const queue = (videoIds || []).filter((id) => {
      if (!id || (isFresh(streamCache.get(id)) && getHeadChunk(id)) || inFlight.has(id)) return false;
      if (typeof isLocalFn === 'function' && isLocalFn(id)) return false;
      return true;
    }).slice(0, 3);
    if (queue.length === 0 || activePrewarms >= 1) return;

    const myEpoch = bgPrewarmEpoch;
    activePrewarms++;
    try {
      // Prioritize primary target serially (resolve + head chunk over IPv4 keep-alive) before secondary rows
      let headLeft = Math.max(0, headCount);
      const firstId = queue.shift();
      if (firstId && myEpoch === bgPrewarmEpoch) {
        try {
          const r = isFresh(streamCache.get(firstId)) ? streamCache.get(firstId) : await resolve(firstId);
          if (headLeft > 0 && r?.url && myEpoch === bgPrewarmEpoch) {
            headLeft -= 1;
            await warmHeadChunk(firstId, r);
          }
        } catch (_) {}
      }

      if (queue.length > 0 && myEpoch === bgPrewarmEpoch) {
        await Promise.all(queue.map(async (vid) => {
          if (myEpoch !== bgPrewarmEpoch) return;
          try {
            const r = isFresh(streamCache.get(vid)) ? streamCache.get(vid) : await resolve(vid);
            if (headLeft > 0 && r?.url && myEpoch === bgPrewarmEpoch) {
              headLeft -= 1;
              await warmHeadChunk(vid, r);
            }
          } catch (_) {}
        }));
      }
    } finally {
      activePrewarms--;
    }
  }

  return {
    resolve,
    prewarmPlayer,
    prewarmStreams,
    preemptForPlay,
    reportFailure,
    clearPlayer,
    getHeadChunk,
    getOrAwaitHeadChunk,
    getCached(videoId) {
      const entry = streamCache.get(videoId);
      return isFresh(entry) ? entry : null;
    },
    clearCache() {
      bgPrewarmEpoch += 1;
      streamCache.clear();
      headCache.clear();
      headInFlight.clear();
      failedProfiles.clear();
      clearPlayer();
    },
  };
}

module.exports = {
  createStreamResolver,
};
