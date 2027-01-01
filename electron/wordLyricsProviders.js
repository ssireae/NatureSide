const fs = require('fs');
const path = require('path');

const LIMUSIC_BASE = 'https://lyrics.limusic.app/v1/lyrics';
const PAXSENIX_LYRICS_URL = 'https://lyrics.paxsenix.org/apple-music/lyrics';
const APPLE_MUSIC_CATALOG_BASE = 'https://amp-api.music.apple.com/v1/catalog/us/search';
const APPLE_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:95.0) Gecko/20100101 Firefox/95.0';
const APPLE_TOKEN_TTL_MS = 6 * 24 * 60 * 60 * 1000;

let cachedAppleToken = null;
let cachedAppleTokenExpiresAt = 0;
let appleTokenPromise = null;
let appleTokenCacheDir = null;

function setAppleTokenCacheDir(dirPath) {
  appleTokenCacheDir = dirPath || null;
}

function getAppleTokenCachePath() {
  return appleTokenCacheDir ? path.join(appleTokenCacheDir, 'apple_token.json') : null;
}

function decodeJwtExpiryMs(jwt) {
  try {
    const parts = String(jwt || '').split('.');
    if (parts.length < 2) return 0;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
    if (Number.isFinite(json?.exp)) return json.exp * 1000;
  } catch (_) {}
  return 0;
}

function readDiskAppleToken() {
  const file = getAppleTokenCachePath();
  if (!file) return null;
  try {
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed?.token || typeof parsed.token !== 'string') return null;
    const now = Date.now();
    const exp = Number(parsed.expiresAt) || 0;
    if (exp > now + 60_000) {
      cachedAppleToken = parsed.token;
      cachedAppleTokenExpiresAt = exp;
      return cachedAppleToken;
    }
  } catch (_) {}
  return null;
}

function writeDiskAppleToken(token, expiresAt) {
  const file = getAppleTokenCachePath();
  if (!file || !token) return;
  try {
    fs.writeFileSync(file, JSON.stringify({ token, expiresAt, savedAt: Date.now() }), 'utf8');
  } catch (_) {}
}

function clearAppleTokenCache() {
  cachedAppleToken = null;
  cachedAppleTokenExpiresAt = 0;
  const file = getAppleTokenCachePath();
  if (file) {
    try { fs.unlinkSync(file); } catch (_) {}
  }
}

function extractJwtWithoutSlice(jsText) {
  if (!jsText) return null;
  let pos = 0;
  while ((pos = jsText.indexOf('eyJ', pos)) !== -1) {
    // Only scan a bounded window to avoid full-string RegExp allocations/SlicedString retention
    const windowStr = jsText.slice(pos, pos + 600);
    const m = windowStr.match(/^eyJ[A-Za-z0-9\-_=]{10,}\.[A-Za-z0-9\-_=]{10,}\.[A-Za-z0-9\-_=]{10,}/);
    if (m) {
      // Materialize an independent short Buffer->String copy so V8 frees the 6MB+ parent JS bundle
      return Buffer.from(m[0], 'utf8').toString('utf8');
    }
    pos += 3;
  }
  return null;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function cleanQueryTitle(raw = '') {
  return String(raw || '')
    .replace(/\s*\((?:official|video|audio|lyrics?|visualizer|hd|hq|4k|remaster(?:ed)?|explicit|clean)[^)]*\)/gi, '')
    .replace(/\s*\[(?:official|video|audio|lyrics?|visualizer|hd|hq|4k|remaster(?:ed)?|explicit|clean)[^\]]*\]/gi, '')
    .replace(/\s*【.*?】/g, '')
    .replace(/\s*\((?:feat|ft)\.?\s+[^)]*\)/gi, '')
    .replace(/\s*\[(?:feat|ft)\.?\s+[^\]]*\]/gi, '')
    .replace(/\s+(?:feat|ft)\.?\s+.*$/gi, '')
    .replace(/\s*[-–|]\s*(?:official\s*(?:music\s*)?video|official\s*audio|lyrics?|lyric\s*video).*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanQueryArtist(raw = '') {
  return String(raw || '')
    .split(/\s*[•·|]\s*/)[0]
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeMatchText(str = '') {
  return String(str || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenSimilarity(a = '', b = '') {
  const na = normalizeMatchText(a);
  const nb = normalizeMatchText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const setA = new Set(na.split(' '));
  const setB = new Set(nb.split(' '));
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  return inter / Math.max(setA.size, setB.size, 1);
}

function splitArtistTokens(raw = '') {
  return String(raw || '')
    .split(/,|&|\+|\/|\bx\b|\band\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b/i)
    .map((s) => normalizeMatchText(s))
    .filter(Boolean);
}

function formatLrcLineTime(sec) {
  const safe = Math.max(0, Number(sec) || 0);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  const cs = Math.floor((safe % 1) * 100);
  return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}]`;
}

function serializeSyncedLrc(lines = []) {
  return lines
    .filter((l) => l && (l.text || '').trim())
    .map((l) => `${formatLrcLineTime(l.timeSec)}${l.text}`)
    .join('\n');
}

function hasDistinctWordTiming(lines = []) {
  let multiWordLines = 0;
  for (const line of lines) {
    const words = line?.words;
    if (!Array.isArray(words) || words.length === 0) continue;
    if (words.length >= 2) {
      const firstStart = words[0].startSec;
      if (words.some((w, idx) => idx > 0 && Math.abs(w.startSec - firstStart) > 0.015)) {
        multiWordLines++;
      }
    }
  }
  return multiWordLines >= 1;
}

function splitWordTrailingSpace(raw = '', startSec, endSec, isBackground = false) {
  const str = String(raw || '');
  if (!str.trim()) return null;
  const hasTrailingSpace = /\s$/.test(str);
  const text = str.trimEnd();
  const safeStart = Math.max(0, Number(startSec) || 0);
  const safeEnd = Math.max(safeStart + 0.03, Number(endSec) || safeStart + 0.35);
  return {
    text,
    startSec: safeStart,
    endSec: safeEnd,
    hasTrailingSpace,
    isBackground: Boolean(isBackground),
  };
}

function limusicPayloadToResult(data, fallbackTitle = '', fallbackArtist = '') {
  if (!data || data.instrumental || !Array.isArray(data.lines) || data.lines.length === 0) {
    return null;
  }

  const synced = [];
  const plainLines = [];
  const agents = {};
  if (data.singers && typeof data.singers === 'object') {
    for (const [id, name] of Object.entries(data.singers)) {
      if (id) agents[id] = { type: id === 'v1000' ? 'group' : 'person', name: name || id };
    }
  }

  for (const line of data.lines) {
    const rawWords = Array.isArray(line.words) ? line.words : [];
    const leadWords = [];
    const bgWords = [];

    for (const w of rawWords) {
      const startSec = Number(w.start_ms ?? (w.startSec != null ? w.startSec * 1000 : 0)) / 1000;
      const endSec = Number(w.end_ms ?? (w.endSec != null ? w.endSec * 1000 : startSec * 1000 + 350)) / 1000;
      const parsed = splitWordTrailingSpace(w.text, startSec, endSec, w.bg);
      if (!parsed) continue;
      if (w.bg) bgWords.push(parsed);
      else leadWords.push(parsed);
    }

    const startSec = line.time_ms != null
      ? Number(line.time_ms) / 1000
      : (leadWords[0]?.startSec ?? bgWords[0]?.startSec ?? null);
    const endSec = line.end_time_ms != null
      ? Number(line.end_time_ms) / 1000
      : (leadWords.length ? leadWords[leadWords.length - 1].endSec : bgWords.length ? bgWords[bgWords.length - 1].endSec : null);

    const text = String(line.text || '').trim() || leadWords.map((w) => w.text + (w.hasTrailingSpace ? ' ' : '')).join('').trim();
    const bgText = bgWords.map((w) => w.text + (w.hasTrailingSpace ? ' ' : '')).join('').trim() || null;

    if (!text && !bgText) continue;
    if (text) plainLines.push(text);

    if (startSec != null && Number.isFinite(startSec)) {
      const words = leadWords.length > 0 ? leadWords : bgWords;
      if (words.length > 0) words[words.length - 1].hasTrailingSpace = false;
      synced.push({
        timeSec: Math.max(0, startSec),
        endSec: endSec != null && endSec > startSec ? endSec : null,
        text: text || bgText,
        words: hasDistinctWordTiming([{ words }]) ? words : (words.length >= 2 ? words : []),
        agent: line.agent || 'v1',
        isBackground: leadWords.length === 0 && bgWords.length > 0,
        backgroundText: leadWords.length > 0 ? bgText : null,
        backgroundWords: leadWords.length > 0 && bgWords.length > 0 ? bgWords : [],
      });
    }
  }

  if (synced.length === 0 && plainLines.length === 0) return null;

  const wordSynced = hasDistinctWordTiming(synced);
  if (!wordSynced) {
    for (const l of synced) l.words = [];
  }

  return {
    provider: 'Limusic',
    sourceUrl: data.video_id ? `${LIMUSIC_BASE}/${data.video_id}` : null,
    title: fallbackTitle,
    artist: fallbackArtist,
    durationSec: 0,
    wordSynced,
    synced,
    syncedLrc: serializeSyncedLrc(synced),
    plain: plainLines.join('\n'),
    agents,
    songwriters: Array.isArray(data.authors) ? data.authors.filter(Boolean) : [],
    rawFormat: 'limusic',
    rawPayload: JSON.stringify(data),
  };
}

async function queryLimusic({ videoId, title = '', artist = '' }) {
  if (!videoId || !/^[A-Za-z0-9_-]{11}$/.test(String(videoId))) return null;
  try {
    const res = await fetchWithTimeout(`${LIMUSIC_BASE}/${videoId}`, {
      headers: {
        'User-Agent': 'Metrolist (https://github.com/MetrolistGroup/Metrolist)',
        Accept: 'application/json',
      },
    }, 4500);
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || data.video_id !== videoId) return null;
    return limusicPayloadToResult(data, title, artist);
  } catch (_) {
    return null;
  }
}

async function getAppleMusicToken(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedAppleToken && (!cachedAppleTokenExpiresAt || cachedAppleTokenExpiresAt > now + 60_000)) {
    return cachedAppleToken;
  }
  if (!forceRefresh) {
    const diskToken = readDiskAppleToken();
    if (diskToken) return diskToken;
  }
  if (!forceRefresh && appleTokenPromise) return appleTokenPromise;

  appleTokenPromise = (async () => {
    try {
      const htmlRes = await fetchWithTimeout('https://beta.music.apple.com', {
        headers: { 'User-Agent': APPLE_USER_AGENT },
      }, 6000);
      if (!htmlRes.ok) return null;
      const html = await htmlRes.text();
      const idxMatch = html.match(/\/assets\/index~[^/"']+\.js/);
      if (!idxMatch) return null;
      const idxPath = Buffer.from(idxMatch[0], 'utf8').toString('utf8');

      const jsRes = await fetchWithTimeout(`https://beta.music.apple.com${idxPath}`, {
        headers: { 'User-Agent': APPLE_USER_AGENT },
      }, 15000);
      if (!jsRes.ok) return null;
      let js = await jsRes.text();
      const extracted = extractJwtWithoutSlice(js);
      js = null;
      if (!extracted) return null;
      const jwtExp = decodeJwtExpiryMs(extracted);
      const expiresAt = jwtExp > Date.now() + 60_000 ? jwtExp : Date.now() + APPLE_TOKEN_TTL_MS;
      cachedAppleToken = extracted;
      cachedAppleTokenExpiresAt = expiresAt;
      writeDiskAppleToken(extracted, expiresAt);
      return cachedAppleToken;
    } catch (_) {
      return null;
    } finally {
      appleTokenPromise = null;
    }
  })();

  return appleTokenPromise;
}

async function searchAppleMusicCatalog(query, token) {
  if (!query || !token) return [];
  const url = new URL(APPLE_MUSIC_CATALOG_BASE);
  url.searchParams.set('term', query);
  url.searchParams.set('types', 'songs');
  url.searchParams.set('limit', '12');
  url.searchParams.set('l', 'en-US');
  url.searchParams.set('platform', 'web');
  url.searchParams.set('format[resources]', 'map');
  url.searchParams.set('include[songs]', 'artists');

  const res = await fetchWithTimeout(url.toString(), {
    headers: {
      Authorization: `Bearer ${token}`,
      Origin: 'https://music.apple.com',
      Referer: 'https://music.apple.com/',
      'User-Agent': APPLE_USER_AGENT,
      Accept: 'application/json',
      'x-apple-renewal': 'true',
    },
  }, 4500);

  if (res.status === 401) {
    clearAppleTokenCache();
    return null; // signal unauthorized retry
  }
  if (!res.ok) return [];
  const body = await res.json();
  const data = body?.results?.songs?.data || [];
  const songsMap = body?.resources?.songs || {};
  return data
    .map((item) => {
      const attr = songsMap[item.id]?.attributes;
      if (!attr) return null;
      return {
        id: item.id,
        trackName: attr.name || '',
        artistName: attr.artistName || '',
        albumName: attr.albumName || '',
        durationMs: attr.durationInMillis || 0,
      };
    })
    .filter(Boolean);
}

function scoreAppleCandidates(candidates, title, artist, durationSec, album = '') {
  const targetTitle = normalizeMatchText(cleanQueryTitle(title));
  const targetArtists = splitArtistTokens(artist);
  const targetAlbum = normalizeMatchText(album);
  const targetDurMs = (Number(durationSec) || 0) * 1000;
  const targetRemix = /\bremix\b/i.test(title);
  const targetLive = /\blive\b/i.test(title);
  const targetAcoustic = /\bacoustic\b/i.test(title);

  return candidates
    .map((cand) => {
      let score = 0;
      if (targetDurMs > 0 && cand.durationMs > 0) {
        const diff = Math.abs(cand.durationMs - targetDurMs);
        if (diff <= 2000) score += 30;
        else if (diff <= 5000) score += 20;
        else if (diff <= 10000) score += 5;
        else score -= 35;
      }

      const candTitle = normalizeMatchText(cleanQueryTitle(cand.trackName));
      const tSim = tokenSimilarity(targetTitle, candTitle);
      if (candTitle === targetTitle) score += 90;
      else if (candTitle.includes(targetTitle) || targetTitle.includes(candTitle)) score += 60 + tSim * 20;
      else score += tSim * 70;

      if (/\bremix\b/i.test(cand.trackName) && !targetRemix) score -= 50;
      if (/\blive\b/i.test(cand.trackName) && !targetLive) score -= 45;
      if (/\bacoustic\b/i.test(cand.trackName) && !targetAcoustic) score -= 45;
      if (/\bkaraoke\b|\btribute\b|\bmixed\b/i.test(cand.trackName)) score -= 70;

      const candArtists = splitArtistTokens(cand.artistName);
      let artistHit = 0;
      if (targetArtists.length && candArtists.length) {
        for (const ta of targetArtists) {
          if (candArtists.some((ca) => ca === ta || ca.includes(ta) || ta.includes(ca))) {
            artistHit++;
          }
        }
        const ratio = artistHit / targetArtists.length;
        score += ratio * 60;
        if (artistHit === 0) score -= 50;
      }

      if (targetAlbum && cand.albumName && tokenSimilarity(targetAlbum, cand.albumName) >= 0.8) {
        score += 15;
      }
      return { cand, score };
    })
    .filter((x) => x.score >= 45)
    .sort((a, b) => b.score - a.score);
}

function paxsenixContentToResult(data, fallbackTitle = '', fallbackArtist = '', fallbackDurationSec = 0) {
  if (!data || !Array.isArray(data.content) || data.content.length === 0) return null;
  const synced = [];
  const plainLines = [];

  for (const line of data.content) {
    const startSec = Math.max(0, Number(line.timestamp) || 0) / 1000;
    const rawEnd = line.endtime > line.timestamp ? line.endtime : (line.duration > 0 ? line.timestamp + line.duration : line.timestamp);
    const endSec = rawEnd > line.timestamp ? rawEnd / 1000 : null;

    const leadWords = (Array.isArray(line.text) ? line.text : [])
      .map((w) => {
        const ws = Number(w.timestamp) / 1000;
        const we = Number(w.endtime || (w.timestamp + (w.duration || 350))) / 1000;
        return splitWordTrailingSpace(w.text, ws, we, Boolean(line.background));
      })
      .filter(Boolean);

    const bgWords = (Array.isArray(line.backgroundText) ? line.backgroundText : [])
      .map((w) => {
        const ws = Number(w.timestamp) / 1000;
        const we = Number(w.endtime || (w.timestamp + (w.duration || 350))) / 1000;
        return splitWordTrailingSpace(w.text, ws, we, true);
      })
      .filter(Boolean);

    if (leadWords.length) leadWords[leadWords.length - 1].hasTrailingSpace = false;
    if (bgWords.length) bgWords[bgWords.length - 1].hasTrailingSpace = false;

    const text = leadWords.map((w) => w.text + (w.hasTrailingSpace ? ' ' : '')).join('').trim();
    const backgroundText = bgWords.map((w) => w.text + (w.hasTrailingSpace ? ' ' : '')).join('').trim() || null;
    if (!text && !backgroundText) continue;
    if (text) plainLines.push(text);

    synced.push({
      timeSec: startSec,
      endSec,
      text: text || backgroundText,
      words: leadWords,
      agent: line.oppositeTurn ? 'v2' : 'v1',
      isBackground: Boolean(line.background),
      backgroundText,
      backgroundWords: bgWords,
    });
  }

  if (!synced.length) return null;
  const wordSynced = hasDistinctWordTiming(synced) && !/^line$/i.test(String(data.type || ''));
  if (!wordSynced) {
    for (const l of synced) l.words = [];
  }

  return {
    provider: 'Paxsenix',
    sourceUrl: PAXSENIX_LYRICS_URL,
    title: fallbackTitle,
    artist: fallbackArtist,
    durationSec: fallbackDurationSec,
    wordSynced,
    synced,
    syncedLrc: serializeSyncedLrc(synced),
    plain: plainLines.join('\n'),
    agents: { v1: { type: 'person' }, v2: { type: 'person' } },
    songwriters: [],
    rawFormat: 'paxsenix_content',
    rawPayload: JSON.stringify(data),
  };
}

function normalizePaxsenixElrc(elrcText = '') {
  // Handle Paxsenix packed word markers <word:startSec:endSec> by converting into standard ELRC <mm:ss.xx>
  return String(elrcText || '')
    .split(/\r?\n/)
    .map((line) => {
      const m = line.match(/^\[(\d{1,2}:\d{2}[.:]\d{2,3})\](?:v\d+:\s*)?(.*)$/);
      if (!m) return line;
      const body = m[2].replace(/<([^:|<>]+):([0-9.]+):([0-9.]+)>/g, (_, word, startStr) => {
        const sec = parseFloat(startStr) || 0;
        const mm = Math.floor(sec / 60);
        const ss = Math.floor(sec % 60);
        const xx = Math.floor((sec % 1) * 100);
        return `<${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(xx).padStart(2, '0')}>${word}`;
      });
      return `[${m[1]}]${body}`;
    })
    .join('\n');
}

async function queryPaxsenix({ title, artist, album = '', duration = 0, parseTtml, parseLrcLines }) {
  const cleanTitle = cleanQueryTitle(title);
  const cleanArtist = cleanQueryArtist(artist);
  if (!cleanTitle) return null;

  let token = await getAppleMusicToken(false);
  if (!token) return null;

  const queries = [];
  if (cleanArtist) queries.push(`${cleanTitle} ${cleanArtist}`.trim());
  if (!queries.includes(cleanTitle)) queries.push(cleanTitle);

  const byId = new Map();
  for (const q of queries) {
    let raw = await searchAppleMusicCatalog(q, token);
    if (raw === null) {
      token = await getAppleMusicToken(true);
      if (!token) return null;
      raw = await searchAppleMusicCatalog(q, token);
    }
    if (!Array.isArray(raw) || raw.length === 0) continue;
    const scored = scoreAppleCandidates(raw, title, cleanArtist, duration, album);
    for (const item of scored) {
      const prev = byId.get(item.cand.id);
      if (!prev || item.score > prev.score) byId.set(item.cand.id, item);
    }
    if (scored.length > 0 && scored[0].score >= 120) break;
  }

  const topMatches = Array.from(byId.values()).sort((a, b) => b.score - a.score).slice(0, 2);
  let bestFallback = null;

  for (const { cand } of topMatches) {
    try {
      const res = await fetchWithTimeout(`${PAXSENIX_LYRICS_URL}?id=${encodeURIComponent(cand.id)}`, {
        headers: { 'User-Agent': 'Metrolist', Accept: 'application/json' },
      }, 4500);
      if (!res.ok) continue;
      const data = await res.json();
      if (!data) continue;

      if (data.ttmlContent && typeof parseTtml === 'function') {
        const parsed = parseTtml(data.ttmlContent);
        if (parsed && parsed.synced.length > 0) {
          const wordSynced = Boolean(parsed.wordSynced) && hasDistinctWordTiming(parsed.synced);
          const candidate = {
            provider: 'Paxsenix',
            sourceUrl: `${PAXSENIX_LYRICS_URL}?id=${cand.id}`,
            title: cand.trackName || title,
            artist: cand.artistName || cleanArtist,
            durationSec: Math.round((cand.durationMs || 0) / 1000) || duration,
            wordSynced,
            synced: parsed.synced,
            syncedLrc: serializeSyncedLrc(parsed.synced),
            plain: parsed.plain,
            agents: parsed.agents || {},
            songwriters: parsed.songwriters || [],
            rawFormat: 'ttml',
            rawPayload: data.ttmlContent,
          };
          if (wordSynced) return candidate;
          if (!bestFallback) bestFallback = candidate;
        }
      }

      if (Array.isArray(data.content) && data.content.length > 0) {
        const candidate = paxsenixContentToResult(
          data,
          cand.trackName || title,
          cand.artistName || cleanArtist,
          Math.round((cand.durationMs || 0) / 1000) || duration
        );
        if (candidate) {
          if (candidate.wordSynced) return candidate;
          if (!bestFallback) bestFallback = candidate;
        }
      }

      const elrcRaw = data.elrcMultiPerson || data.elrc || '';
      if (elrcRaw && typeof parseLrcLines === 'function') {
        const normalizedElrc = normalizePaxsenixElrc(elrcRaw);
        const synced = parseLrcLines(normalizedElrc);
        if (synced.length > 0) {
          const wordSynced = hasDistinctWordTiming(synced);
          const candidate = {
            provider: 'Paxsenix',
            sourceUrl: `${PAXSENIX_LYRICS_URL}?id=${cand.id}`,
            title: cand.trackName || title,
            artist: cand.artistName || cleanArtist,
            durationSec: Math.round((cand.durationMs || 0) / 1000) || duration,
            wordSynced,
            synced,
            syncedLrc: normalizedElrc,
            plain: data.plain || synced.map((l) => l.text).join('\n'),
            agents: {},
            songwriters: [],
            rawFormat: wordSynced ? 'elrc' : 'lrc',
            rawPayload: normalizedElrc,
          };
          if (wordSynced) return candidate;
          if (!bestFallback) bestFallback = candidate;
        }
      }
    } catch (_) {}
  }

  return bestFallback;
}

module.exports = {
  cleanQueryTitle,
  cleanQueryArtist,
  hasDistinctWordTiming,
  limusicPayloadToResult,
  paxsenixContentToResult,
  getAppleMusicToken,
  setAppleTokenCacheDir,
  queryLimusic,
  queryPaxsenix,
};
