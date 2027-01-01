const { CLIENTS, innertubeRequest, loadAuthContext } = require('./innertube');
const {
  cleanQueryTitle,
  cleanQueryArtist,
  hasDistinctWordTiming,
  limusicPayloadToResult,
  paxsenixContentToResult,
  getAppleMusicToken,
  setAppleTokenCacheDir,
  queryLimusic,
  queryPaxsenix,
} = require('./wordLyricsProviders');

const LRCLIB_BASE = 'https://lrclib.net/api';
const BETTERLYRICS_BASE = 'https://lyrics-api.boidu.dev/getLyrics';
const SIMPMUSIC_BASE = 'https://api-lyrics.simpmusic.org/v1';
const KUGOU_SEARCH = 'https://lyrics.kugou.com/search';
const KUGOU_DOWNLOAD = 'https://lyrics.kugou.com/download';

const ANDROID_MUSIC_LYRICS_CLIENT = {
  clientName: 'ANDROID_MUSIC',
  clientVersion: '8.25.52',
  clientId: '21',
  androidSdkVersion: 34,
  hl: 'en',
  gl: 'US',
  userAgent: 'com.google.android.apps.youtube.music/8.25.52 (Linux; U; Android 14) gzip',
};

function stripDecorators(title = '') {
  return String(title || '')
    .replace(/\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring|with|prod\.?|official\s*(?:music\s*)?video|music\s*video|official\s*audio|lyric\s*video|lyrics?|hd|4k|hq|audio|visualizer|remaster(?:ed)?[^)\]]*|explicit|bonus\s*track)\s*[^\)\]]*[\)\]]/gi, '')
    .replace(/\s+-\s+(?:official\s*(?:music\s*)?video|lyric\s*video|audio).*$/i, '')
    .replace(/\s+\b(?:feat\.?|ft\.?|featuring)\b\s+.*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function parseArtistAndAlbum(rawArtist = '', rawAlbum = '') {
  const raw = String(rawArtist || '').trim();
  let artist = raw;
  let album = String(rawAlbum || '').trim();
  if (/[•·|]/.test(raw)) {
    const parts = raw.split(/\s*[•·|]\s*/).map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) {
      artist = parts[0];
      if (!album && parts.length >= 2 && !/^\d{4}$/.test(parts[1]) && parts[1] !== artist) {
        album = parts[1];
      }
    }
  }
  artist = artist
    .replace(/\s*[\(\[]\s*(?:topic|vevo|official)\s*[\)\]]/gi, '')
    .replace(/\s*-\s*Topic$/i, '')
    .trim();
  return { artist, album };
}

function normalizeForMatch(str = '') {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f\u0400-\u04ff\u0900-\u097f\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/g, '');
}

function decodeXmlEntities(text = '') {
  return String(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function parseTimestampSec(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (s.endsWith('ms')) {
    const v = parseFloat(s.slice(0, -2));
    return Number.isFinite(v) ? v / 1000 : null;
  }
  if (s.endsWith('s')) {
    const v = parseFloat(s.slice(0, -1));
    return Number.isFinite(v) ? v : null;
  }
  const colonParts = s.split(':');
  if (colonParts.length === 1) {
    const v = parseFloat(colonParts[0]);
    return Number.isFinite(v) ? v : null;
  }
  if (colonParts.length === 2) {
    const mins = parseFloat(colonParts[0]);
    const secs = parseFloat(colonParts[1]);
    return Number.isFinite(mins) && Number.isFinite(secs) ? mins * 60 + secs : null;
  }
  if (colonParts.length === 3) {
    const hrs = parseFloat(colonParts[0]);
    const mins = parseFloat(colonParts[1]);
    const secs = parseFloat(colonParts[2]);
    return Number.isFinite(hrs) && Number.isFinite(mins) && Number.isFinite(secs)
      ? hrs * 3600 + mins * 60 + secs
      : null;
  }
  return null;
}

function parseAttrs(attrStr = '') {
  const attrs = {};
  const attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = attrRe.exec(attrStr)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function parseSimpleXml(xml = '') {
  const root = { tag: '__root__', localTag: '__root__', attrs: {}, children: [] };
  const stack = [root];
  const tokenRe = /<(\/?)([a-zA-Z0-9_:-]+)([^>]*?)(\/?)\s*>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(xml)) !== null) {
    const top = stack[stack.length - 1];
    if (m[5] !== undefined) {
      top.children.push({ type: 'text', value: decodeXmlEntities(m[5]) });
      continue;
    }
    const isClose = m[1] === '/';
    const tag = m[2];
    const localTag = tag.includes(':') ? tag.split(':').pop() : tag;
    if (isClose) {
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].localTag === localTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const node = {
      type: 'el',
      tag,
      localTag,
      attrs: parseAttrs(m[3] || ''),
      children: [],
    };
    top.children.push(node);
    const selfClosing = m[4] === '/' || tag.startsWith('?') || tag.startsWith('!');
    if (!selfClosing) {
      stack.push(node);
    }
  }
  return root.children.find((c) => c.type === 'el' && c.localTag === 'tt') || null;
}

function findDescendants(node, localTag, out = []) {
  if (!node || !node.children) return out;
  for (const child of node.children) {
    if (child.type !== 'el') continue;
    if (child.localTag === localTag) out.push(child);
    findDescendants(child, localTag, out);
  }
  return out;
}

function getElementText(node) {
  if (!node) return '';
  if (node.type === 'text') return node.value;
  return (node.children || []).map(getElementText).join('');
}

function parseTtml(ttml = '') {
  if (!ttml || typeof ttml !== 'string' || !ttml.includes('<tt')) return null;
  const tt = parseSimpleXml(ttml);
  if (!tt) return null;

  const agents = {};
  for (const ag of findDescendants(tt, 'agent')) {
    const id = ag.attrs['xml:id'] || ag.attrs.id;
    const type = (ag.attrs.type || 'person').toLowerCase();
    if (id) agents[id] = type;
  }

  const songwriters = [];
  for (const sw of findDescendants(tt, 'songwriter')) {
    const name = getElementText(sw).trim();
    if (name && !songwriters.includes(name)) songwriters.push(name);
  }

  let globalOffsetSec = 0;
  for (const au of findDescendants(tt, 'audio')) {
    const lo = parseFloat(au.attrs.lyricOffset);
    if (Number.isFinite(lo)) globalOffsetSec = lo;
  }

  const body = findDescendants(tt, 'body')[0];
  if (!body) return null;

  const pNodes = findDescendants(body, 'p');
  const lines = [];
  let hasWordTiming = false;

  const collectWordsFromChildren = (children, offsetSec, inBg, outWords, rawPieces) => {
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.type === 'text') {
        const txt = child.value.replace(/[\r\n\t]+/g, ' ');
        if (!txt) continue;
        if (/^\s+$/.test(txt)) {
          if (outWords.length > 0) outWords[outWords.length - 1].hasTrailingSpace = true;
          rawPieces.push(' ');
          continue;
        }
        rawPieces.push(txt);
        continue;
      }
      if (child.type !== 'el') continue;

      const role = (child.attrs['ttm:role'] || child.attrs.role || '').toLowerCase();
      if (role === 'x-translation' || role === 'x-roman') continue;

      const nextIsBg = inBg || role === 'x-bg';
      const begin = parseTimestampSec(child.attrs.begin);
      const end = parseTimestampSec(child.attrs.end);
      const dur = parseTimestampSec(child.attrs.dur);
      const wordText = getElementText(child).replace(/[\r\n\t]+/g, ' ');

      if (child.localTag === 'span' && begin != null && (end != null || dur != null) && !nextIsBg) {
        const cleanWord = wordText.trim();
        if (!cleanWord) continue;
        const startSec = Math.max(0, begin + offsetSec);
        const endSec = Math.max(startSec + 0.04, (end != null ? end : begin + dur) + offsetSec);
        const hasLeadingSpace = /^\s/.test(wordText);
        if (hasLeadingSpace && outWords.length > 0) {
          outWords[outWords.length - 1].hasTrailingSpace = true;
        }
        const nextSibling = children[i + 1];
        const trailingWsInSpan = /\s$/.test(wordText);
        const trailingWsSibling = nextSibling?.type === 'text' && /^\s/.test(nextSibling.value);
        outWords.push({
          text: cleanWord,
          startSec,
          endSec,
          hasTrailingSpace: trailingWsInSpan || trailingWsSibling,
          isBackground: false,
        });
        hasWordTiming = true;
        rawPieces.push(wordText);
      } else if (child.localTag === 'span' && nextIsBg) {
        // Recurse into backing-vocal span to extract timed or plain bg text
        collectWordsFromChildren(child.children || [], offsetSec, true, outWords, rawPieces);
      } else if (child.children?.length) {
        collectWordsFromChildren(child.children, offsetSec, nextIsBg, outWords, rawPieces);
      }
    }
  };

  for (const p of pNodes) {
    const pBegin = parseTimestampSec(p.attrs.begin);
    const pEnd = parseTimestampSec(p.attrs.end);
    const pDur = parseTimestampSec(p.attrs.dur);
    const agent = p.attrs['ttm:agent'] || p.attrs.agent || null;
    if (agent && !agents[agent]) {
      agents[agent] = agent === 'v1000' ? 'group' : agent === 'v2000' ? 'other' : 'person';
    }

    const words = [];
    const bgRawPieces = [];
    const mainRawPieces = [];

    for (let i = 0; i < (p.children || []).length; i++) {
      const child = p.children[i];
      if (child.type === 'el' && ((child.attrs['ttm:role'] || '').toLowerCase() === 'x-bg')) {
        const bgWords = [];
        const bgParts = [];
        collectWordsFromChildren(child.children || [], globalOffsetSec, true, bgWords, bgParts);
        const bgStr = getElementText(child).replace(/\s+/g, ' ').trim();
        if (bgStr) bgRawPieces.push(bgStr);
      } else {
        collectWordsFromChildren([child], globalOffsetSec, false, words, mainRawPieces);
        // Preserve whitespace check across child boundaries
        if (
          child.type === 'el' &&
          words.length > 0 &&
          p.children[i + 1]?.type === 'text' &&
          /^\s/.test(p.children[i + 1].value)
        ) {
          words[words.length - 1].hasTrailingSpace = true;
        }
      }
    }

    // Reconstruct main text cleanly from timed words or raw text
    let mainText = '';
    if (words.length > 0) {
      mainText = words.map((w, idx) => w.text + (idx < words.length - 1 && w.hasTrailingSpace ? ' ' : '')).join('').trim();
    } else {
      mainText = mainRawPieces.join('').replace(/\s+/g, ' ').trim();
    }
    const backgroundText = bgRawPieces.join(' ').replace(/^\((.*)\)$/, '$1').trim();
    if (!mainText && !backgroundText) continue;

    if (pBegin != null) {
      const startSec = Math.max(0, pBegin + globalOffsetSec);
      const endSec = pEnd != null
        ? Math.max(startSec + 0.1, pEnd + globalOffsetSec)
        : pDur != null
          ? Math.max(startSec + 0.1, pBegin + pDur + globalOffsetSec)
          : words.length > 0
            ? words[words.length - 1].endSec
            : null;
      lines.push({
        timeSec: startSec,
        endSec,
        text: mainText || `(${backgroundText})`,
        words: words.length > 0 ? words : null,
        agent,
        isBackground: false,
        backgroundText: backgroundText || null,
      });
    } else {
      lines.push({
        timeSec: -1,
        endSec: null,
        text: mainText,
        words: null,
        agent,
        isBackground: false,
        backgroundText: backgroundText || null,
      });
    }
  }

  const timedLines = lines.filter((l) => l.timeSec >= 0).sort((a, b) => a.timeSec - b.timeSec);
  if (timedLines.length > 0) {
    for (let i = 0; i < timedLines.length; i++) {
      if (timedLines[i].endSec == null) {
        timedLines[i].endSec = timedLines[i + 1] ? timedLines[i + 1].timeSec : timedLines[i].timeSec + 4;
      }
    }
    const plain = timedLines.map((l) => l.text).join('\n');
    return {
      synced: timedLines,
      plain,
      wordSynced: hasWordTiming,
      agents,
      songwriters,
      syncedLrc: serializeLinesToLrc(timedLines),
    };
  }

  const plainLines = lines.map((l) => l.text).filter(Boolean);
  return {
    synced: [],
    plain: plainLines.join('\n'),
    wordSynced: false,
    agents,
    songwriters,
    syncedLrc: '',
  };
}

function formatLrcTime(sec) {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const whole = Math.floor(rem);
  const hundredths = Math.min(99, Math.round((rem - whole) * 100));
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

function serializeLinesToLrc(lines = []) {
  return lines
    .map((l) => {
      if (l.words && l.words.length > 0) {
        const inlineWords = l.words
          .map((w) => `<${formatLrcTime(w.startSec)}>${w.text}${w.hasTrailingSpace ? ' ' : ''}`)
          .join('');
        return `[${formatLrcTime(l.timeSec)}]${inlineWords.trimEnd()}`;
      }
      return `[${formatLrcTime(l.timeSec)}]${l.text}`;
    })
    .join('\n');
}

function parseEnhancedWords(textWithWordTags = '', lineStartSec = 0) {
  const wordTagRe = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g;
  if (!wordTagRe.test(textWithWordTags)) return null;
  wordTagRe.lastIndex = 0;

  const matches = [];
  let m;
  while ((m = wordTagRe.exec(textWithWordTags)) !== null) {
    const mins = Number(m[1]);
    const secs = Number(m[2]);
    const fracRaw = m[3] || '0';
    const frac = Number(fracRaw.padEnd(3, '0').slice(0, 3)) / 1000;
    matches.push({
      index: m.index,
      endIndex: wordTagRe.lastIndex,
      sec: mins * 60 + secs + frac,
    });
  }
  if (matches.length === 0) return null;

  const words = [];
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const next = matches[i + 1];
    const slice = textWithWordTags.slice(cur.endIndex, next ? next.index : textWithWordTags.length);
    const trimmed = slice.trim();
    if (!trimmed) continue;
    words.push({
      text: trimmed,
      startSec: Math.max(lineStartSec, cur.sec),
      endSec: next ? Math.max(cur.sec + 0.04, next.sec) : cur.sec + 0.45,
      hasTrailingSpace: /\s$/.test(slice),
      isBackground: false,
    });
  }
  if (words.length === 0) return null;
  return words;
}

function parseLrcLines(lrcText = '') {
  if (!lrcText) return [];
  const lines = [];
  const timeTagRegex = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  const offsetMatch = lrcText.match(/\[offset:([+-]?\d+)\]/i);
  const offsetSec = offsetMatch ? Number(offsetMatch[1]) / 1000 : 0;

  for (const raw of String(lrcText).split(/\r?\n/)) {
    if (/^\s*\[(?:ar|ti|al|au|by|length|offset|re|ve):/i.test(raw)) continue;
    const timestamps = [];
    let match;
    timeTagRegex.lastIndex = 0;
    while ((match = timeTagRegex.exec(raw)) !== null) {
      const mins = Number(match[1]);
      const secs = Number(match[2]);
      const fracRaw = match[3] || '0';
      const frac = Number(fracRaw.padEnd(3, '0').slice(0, 3)) / 1000;
      timestamps.push(Math.max(0, mins * 60 + secs + frac + offsetSec));
    }
    if (timestamps.length === 0) continue;

    const rawBody = raw.replace(timeTagRegex, '').trim();
    const enhancedWords = parseEnhancedWords(rawBody, timestamps[0]);
    const cleanText = rawBody.replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '').replace(/\s{2,}/g, ' ').trim();

    for (const timeSec of timestamps) {
      lines.push({
        timeSec,
        endSec: null,
        text: cleanText || '♪',
        words: enhancedWords && timestamps.length === 1 ? enhancedWords : null,
        agent: null,
        isBackground: false,
        backgroundText: null,
      });
    }
  }

  lines.sort((a, b) => a.timeSec - b.timeSec);
  for (let i = 0; i < lines.length; i++) {
    const next = lines[i + 1];
    if (lines[i].words && lines[i].words.length > 0) {
      const lastW = lines[i].words[lines[i].words.length - 1];
      if (next && next.timeSec > lastW.startSec) {
        lastW.endSec = Math.min(lastW.startSec + 4, next.timeSec);
      }
      lines[i].endSec = Math.max(lines[i].timeSec + 0.1, lastW.endSec);
    } else {
      lines[i].endSec = next ? next.timeSec : lines[i].timeSec + 4;
    }
  }
  return lines;
}

function isDisqualifiedVariant(targetTitle = '', candidateTitle = '') {
  const mods = ['slowed', 'reverb', 'remix', 'nightcore', 'sped up', 'speed up', 'karaoke', 'instrumental', 'acoustic', 'lofi', 'lo-fi', '8d', 'mashup', 'cover'];
  const tl = targetTitle.toLowerCase();
  const cl = candidateTitle.toLowerCase();
  for (const m of mods) {
    if (cl.includes(m) && !tl.includes(m)) return true;
  }
  return false;
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function queryBetterLyrics({ title, artist, album, duration }) {
  const { artist: cleanArtist, album: parsedAlbum } = parseArtistAndAlbum(artist, album);
  const effectiveAlbum = parsedAlbum || album;
  const cleanTitle = stripDecorators(title);
  const baseTitle = cleanTitle.replace(/\s*[\(\[].*?[\)\]]/g, '').replace(/\s{2,}/g, ' ').trim();
  const attempts = [];
  const pushAttempt = (s, a, d, al) => {
    if (!s) return;
    if (!attempts.some((x) => x.s === s && x.a === a && x.d === d && x.al === al)) {
      attempts.push({ s, a, d, al });
    }
  };
  if (effectiveAlbum) pushAttempt(cleanTitle, cleanArtist, duration, effectiveAlbum);
  pushAttempt(cleanTitle, cleanArtist, duration, '');
  if (duration && duration > 0) pushAttempt(cleanTitle, cleanArtist, 0, '');
  if (cleanTitle !== title) pushAttempt(title, cleanArtist, duration, '');
  if (baseTitle && baseTitle !== cleanTitle) pushAttempt(baseTitle, cleanArtist, duration, '');

  for (const q of attempts) {
    const params = new URLSearchParams();
    params.set('s', q.s);
    if (q.a && q.a !== 'Unknown Artist') params.set('a', q.a);
    if (q.d && q.d > 0) params.set('d', String(Math.round(q.d)));
    if (q.al) params.set('al', q.al);
    try {
      const res = await fetchWithTimeout(`${BETTERLYRICS_BASE}?${params.toString()}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'NatureSide/2.0' },
      }, 6500);
      if (res.status === 404 || res.status === 422) continue;
      if (!res.ok) break;
      const data = await res.json();
      if (!data?.ttml) continue;
      const parsed = parseTtml(data.ttml);
      if (!parsed || (!parsed.synced.length && !parsed.plain)) continue;
      return {
        provider: 'BetterLyrics',
        sourceUrl: null,
        title: q.s,
        artist: q.a || '',
        durationSec: q.d || 0,
        rawFormat: 'ttml',
        rawPayload: data.ttml,
        synced: parsed.synced,
        syncedLrc: parsed.syncedLrc,
        plain: parsed.plain,
        wordSynced: parsed.wordSynced,
        agents: parsed.agents,
        songwriters: parsed.songwriters,
      };
    } catch (err) {
      if (err && err.name === 'AbortError') break;
    }
  }
  return null;
}

async function queryLrcLib({ title, artist, album, duration }) {
  const params = new URLSearchParams();
  params.set('track_name', title);
  if (artist && artist !== 'Unknown Artist') params.set('artist_name', artist);
  if (album) params.set('album_name', album);
  if (duration && duration > 0) params.set('duration', String(Math.round(duration)));

  try {
    const res = await fetchWithTimeout(`${LRCLIB_BASE}/search?${params.toString()}`, {
      headers: { 'User-Agent': 'NatureSide/2.0 (https://github.com)' },
    }, 6000);
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch (_) {
    return [];
  }
}

function rankLrcLibCandidates(candidates, title, artist, duration) {
  if (!candidates.length) return [];
  const normTitle = normalizeForMatch(stripDecorators(title));
  const normArtist = normalizeForMatch(artist);

  const valid = candidates.filter((c) => {
    if (!c || c.instrumental) return false;
    if (!c.syncedLyrics && !c.plainLyrics) return false;
    if (duration && duration > 0 && c.duration && Math.abs(c.duration - duration) > 12) return false;
    if (isDisqualifiedVariant(title, c.name || '')) return false;
    const ct = normalizeForMatch(stripDecorators(c.name || ''));
    return ct === normTitle || (normTitle.length >= 3 && (ct.includes(normTitle) || normTitle.includes(ct)));
  });

  valid.sort((a, b) => {
    const aWord = a.hasWordSync ? 1 : 0;
    const bWord = b.hasWordSync ? 1 : 0;
    if (aWord !== bWord) return bWord - aWord;
    const aSynced = a.syncedLyrics ? 1 : 0;
    const bSynced = b.syncedLyrics ? 1 : 0;
    if (aSynced !== bSynced) return bSynced - aSynced;
    const aArt = normArtist && normalizeForMatch(a.artistName || '').includes(normArtist) ? 1 : 0;
    const bArt = normArtist && normalizeForMatch(b.artistName || '').includes(normArtist) ? 1 : 0;
    if (aArt !== bArt) return bArt - aArt;
    const aDiff = duration && a.duration ? Math.abs(a.duration - duration) : 0;
    const bDiff = duration && b.duration ? Math.abs(b.duration - duration) : 0;
    return aDiff - bDiff;
  });

  return valid;
}

async function queryLrcLibFormatted({ title, artist, album, duration }) {
  const { artist: cleanArtist, album: parsedAlbum } = parseArtistAndAlbum(artist, album);
  const effectiveAlbum = parsedAlbum || album;
  const cleanTitle = stripDecorators(title);
  let candidates = await queryLrcLib({ title: cleanTitle, artist: cleanArtist, album: effectiveAlbum, duration });
  if (candidates.length === 0 && cleanTitle !== title) {
    candidates = await queryLrcLib({ title, artist: '', album: '', duration });
  }
  if (candidates.length === 0 && cleanArtist) {
    candidates = await queryLrcLib({ title: cleanTitle, artist: '', album: '', duration });
  }

  const ranked = rankLrcLibCandidates(candidates, title, cleanArtist, duration);
  return ranked.slice(0, 5).map((c) => {
    const syncedLrc = c.syncedLyrics || '';
    const synced = parseLrcLines(syncedLrc);
    const plain = c.plainLyrics || synced.map((l) => l.text).join('\n');
    const wordSynced = synced.some((l) => Array.isArray(l.words) && l.words.length > 0);
    return {
      provider: 'LrcLib',
      sourceUrl: c.id ? `https://lrclib.net/tracks/${c.id}` : null,
      title: c.name || title,
      artist: c.artistName || artist || '',
      album: c.albumName || '',
      durationSec: c.duration || 0,
      rawFormat: wordSynced ? 'elrc' : synced.length > 0 ? 'lrc' : 'plain',
      rawPayload: syncedLrc || plain,
      synced,
      syncedLrc,
      plain,
      wordSynced,
      agents: {},
      songwriters: [],
    };
  });
}

async function queryKuGou({ title, artist, duration }) {
  const cleanTitle = stripDecorators(title)
    .replace(/[（\(].*?[）\)]/g, '')
    .trim();
  const { artist: baseArtist } = parseArtistAndAlbum(artist, '');
  const cleanArtist = String(baseArtist || '')
    .replace(/\s*(?:,|&|\+|feat\.?|ft\.?)\s*/gi, '、')
    .replace(/[（\(].*?[）\)]/g, '')
    .trim();
  const keyword = cleanArtist && cleanArtist !== 'Unknown Artist' ? `${cleanTitle} - ${cleanArtist}` : cleanTitle;
  if (!keyword) return null;

  try {
    const params = new URLSearchParams({
      ver: '1',
      man: 'yes',
      client: 'pc',
      keyword,
    });
    if (duration && duration > 0) params.set('duration', String(Math.round(duration * 1000)));
    const searchRes = await fetchWithTimeout(`${KUGOU_SEARCH}?${params.toString()}`, {}, 4500);
    if (!searchRes.ok) return null;
    const searchJson = await searchRes.json();
    const candidates = Array.isArray(searchJson?.candidates) ? searchJson.candidates : [];
    if (candidates.length === 0) return null;

    let best = candidates[0];
    if (duration && duration > 0) {
      let bestDiff = Infinity;
      for (const c of candidates) {
        const dSec = c.duration > 10000 ? c.duration / 1000 : c.duration;
        const diff = Math.abs(dSec - duration);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = c;
        }
      }
      if (bestDiff > 10) return null;
    }

    const dlParams = new URLSearchParams({
      fmt: 'lrc',
      charset: 'utf8',
      client: 'pc',
      ver: '1',
      id: String(best.id),
      accesskey: String(best.accesskey),
    });
    const dlRes = await fetchWithTimeout(`${KUGOU_DOWNLOAD}?${dlParams.toString()}`, {}, 4500);
    if (!dlRes.ok) return null;
    const dlJson = await dlRes.json();
    if (!dlJson?.content) return null;
    const decoded = Buffer.from(dlJson.content, 'base64').toString('utf8');
    const creditLineRe = /^(?:作词|作曲|词|曲|编曲|制作人|词曲|填词|混音|录音|监制|Lyrics|Composer|Composed by|Written by|Arranger|Producer)\s*[:：]/i;
    const cleaned = decoded
      .split(/\r?\n/)
      .filter((line) => /\[\d{1,3}:\d{2}/.test(line))
      .filter((line) => !creditLineRe.test(line.replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, '').trim()))
      .join('\n')
      .trim();

    const synced = parseLrcLines(cleaned);
    if (!synced.length) return null;
    return {
      provider: 'KuGou',
      sourceUrl: null,
      title: best.song || cleanTitle,
      artist: best.singer || artist || '',
      durationSec: best.duration > 10000 ? Math.round(best.duration / 1000) : best.duration || 0,
      rawFormat: 'lrc',
      rawPayload: cleaned,
      synced,
      syncedLrc: cleaned,
      plain: synced.map((l) => l.text).join('\n'),
      wordSynced: false,
      agents: {},
      songwriters: [],
    };
  } catch (_) {
    return null;
  }
}

async function querySimpMusic({ videoId, duration }) {
  if (!videoId || videoId.length !== 11) return null;
  try {
    const res = await fetchWithTimeout(`${SIMPMUSIC_BASE}/${encodeURIComponent(videoId)}`, {
      headers: { 'User-Agent': 'SimpMusicLyrics/1.0', Accept: 'application/json' },
    }, 4500);
    if (!res.ok) return null;
    const json = await res.json();
    if (json?.type !== 'success' || !Array.isArray(json.data) || json.data.length === 0) return null;

    let items = json.data;
    if (duration && duration > 0) {
      const close = items.filter((d) => Math.abs((d.durationSeconds || 0) - duration) <= 10);
      if (close.length > 0) items = close;
    }
    const best = items[0];
    const raw = (best.richSyncLyrics || best.syncedLyrics || '')
      .split(/\r?\n/)
      .filter((l) => !/^(\[\d{1,2}:\d{2}(?:[.:]\d{2,3})?\])*\s*Synced by Noob\.exe\s*$/i.test(l.trim()))
      .join('\n')
      .trim();
    if (!raw) return null;
    const synced = parseLrcLines(raw);
    if (!synced.length) return null;
    const wordSynced = synced.some((l) => Array.isArray(l.words) && l.words.length > 0);
    return {
      provider: 'SimpMusic',
      sourceUrl: null,
      title: best.songTitle || '',
      artist: best.artistName || '',
      durationSec: best.durationSeconds || 0,
      rawFormat: wordSynced ? 'elrc' : 'lrc',
      rawPayload: raw,
      synced,
      syncedLrc: raw,
      plain: synced.map((l) => l.text).join('\n'),
      wordSynced,
      agents: {},
      songwriters: [],
    };
  } catch (_) {
    return null;
  }
}

function findObjectPropertyRecursive(obj, targetKey) {
  if (!obj || typeof obj !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(obj, targetKey) && obj[targetKey] != null) {
    return obj[targetKey];
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = findObjectPropertyRecursive(item, targetKey);
      if (found != null) return found;
    }
  } else {
    for (const val of Object.values(obj)) {
      const found = findObjectPropertyRecursive(val, targetKey);
      if (found != null) return found;
    }
  }
  return null;
}

async function queryYouTubeMusic({ videoId, userDataPath }) {
  if (!videoId || videoId.length !== 11) return null;
  try {
    const auth = loadAuthContext({ userDataPath });
    const nextData = await innertubeRequest(
      'next',
      { videoId },
      { client: CLIENTS.WEB_REMIX, useAuth: Boolean(auth?.hasAuth), auth, timeoutMs: 5000 }
    );
    const tabs = nextData?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs || [];
    let browseId = null;
    for (const t of tabs) {
      const bid = t?.tabRenderer?.endpoint?.browseEndpoint?.browseId;
      if (bid && (bid.startsWith('MPLYt') || t?.tabRenderer?.title === 'Lyrics')) {
        browseId = bid;
        break;
      }
    }
    if (!browseId) return null;

    const br = await innertubeRequest(
      'browse',
      { browseId },
      { client: ANDROID_MUSIC_LYRICS_CLIENT, useAuth: false, timeoutMs: 5500 }
    );

    const timedArray = findObjectPropertyRecursive(br, 'timedLyricsData');
    if (Array.isArray(timedArray) && timedArray.length > 0) {
      const timedLines = [];
      for (const el of timedArray) {
        const text = el?.lyricLine?.trim();
        if (!text) continue;
        const startMs = Number(el?.cueRange?.startTimeMilliseconds || 0);
        const endMs = Number(el?.cueRange?.endTimeMilliseconds || 0);
        timedLines.push({
          timeSec: startMs / 1000,
          endSec: endMs > startMs ? endMs / 1000 : null,
          text,
          words: null,
          agent: null,
          isBackground: false,
          backgroundText: null,
        });
      }
      if (timedLines.length > 0) {
        timedLines.sort((a, b) => a.timeSec - b.timeSec);
        for (let i = 0; i < timedLines.length; i++) {
          if (timedLines[i].endSec == null) {
            timedLines[i].endSec = timedLines[i + 1] ? timedLines[i + 1].timeSec : timedLines[i].timeSec + 4;
          }
        }
        const syncedLrc = serializeLinesToLrc(timedLines);
        return {
          provider: 'YouTube Music',
          sourceUrl: `https://music.youtube.com/watch?v=${videoId}`,
          title: '',
          artist: '',
          durationSec: 0,
          rawFormat: 'lrc',
          rawPayload: syncedLrc,
          synced: timedLines,
          syncedLrc,
          plain: timedLines.map((l) => l.text).join('\n'),
          wordSynced: false,
          agents: {},
          songwriters: [],
        };
      }
    }

    const descShelf = findObjectPropertyRecursive(br, 'musicDescriptionShelfRenderer');
    const runs = descShelf?.description?.runs;
    const plain = Array.isArray(runs) ? runs.map((r) => r.text || '').join('').trim() : '';
    if (!plain) return null;
    return {
      provider: 'YouTube Music',
      sourceUrl: `https://music.youtube.com/watch?v=${videoId}`,
      title: '',
      artist: '',
      durationSec: 0,
      rawFormat: 'plain',
      rawPayload: plain,
      synced: [],
      syncedLrc: '',
      plain,
      wordSynced: false,
      agents: {},
      songwriters: [],
    };
  } catch (_) {
    return null;
  }
}

async function queryYouTubeSubtitles({ videoId }) {
  if (!videoId || videoId.length !== 11) return null;
  try {
    const player = await innertubeRequest(
      'player',
      { videoId, contentCheckOk: true, racyCheckOk: true },
      { client: CLIENTS.ANDROID_VR, useAuth: false, timeoutMs: 5000 }
    );
    const tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    if (!Array.isArray(tracks) || tracks.length === 0) return null;

    const sorted = [...tracks].sort((a, b) => {
      const aAsr = a.kind === 'asr' || (a.vssId || '').startsWith('a.') ? 1 : 0;
      const bAsr = b.kind === 'asr' || (b.vssId || '').startsWith('a.') ? 1 : 0;
      return aAsr - bAsr;
    });

    for (const track of sorted.slice(0, 2)) {
      if (!track.baseUrl) continue;
      const jsonUrl = track.baseUrl.includes('fmt=')
        ? track.baseUrl.replace(/([?&])fmt=[^&]*/, '$1fmt=json3')
        : `${track.baseUrl}&fmt=json3`;
      const res = await fetchWithTimeout(jsonUrl, {}, 4500);
      if (!res.ok) continue;
      const data = await res.json();
      const events = Array.isArray(data?.events) ? data.events : [];
      const lines = [];
      let anyWordTiming = false;

      for (const ev of events) {
        if (ev.tStartMs == null || !Array.isArray(ev.segs)) continue;
        const startSec = Number(ev.tStartMs) / 1000;
        const durSec = Number(ev.dDurationMs || 0) / 1000;
        const rawSegments = ev.segs.filter((s) => s && typeof s.utf8 === 'string');
        const fullText = rawSegments.map((s) => s.utf8).join('').replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
        if (!fullText || /^\[.*\]$/.test(fullText)) continue;

        const hasOffsets = rawSegments.length > 1 && rawSegments.some((s) => s.tOffsetMs > 0);
        let words = null;
        if (hasOffsets) {
          words = [];
          for (let i = 0; i < rawSegments.length; i++) {
            const seg = rawSegments[i];
            const clean = seg.utf8.replace(/[\r\n]+/g, ' ').trim();
            if (!clean) continue;
            const wStart = startSec + Number(seg.tOffsetMs || 0) / 1000;
            const nextSeg = rawSegments[i + 1];
            const wEnd = nextSeg
              ? startSec + Number(nextSeg.tOffsetMs || 0) / 1000
              : Math.max(wStart + 0.3, startSec + durSec);
            words.push({
              text: clean,
              startSec: wStart,
              endSec: Math.max(wStart + 0.04, wEnd),
              hasTrailingSpace: /\s$/.test(seg.utf8) || true,
              isBackground: false,
            });
          }
          if (words.length > 0) anyWordTiming = true;
        }

        lines.push({
          timeSec: startSec,
          endSec: durSec > 0 ? startSec + durSec : null,
          text: fullText,
          words: words && words.length > 0 ? words : null,
          agent: null,
          isBackground: false,
          backgroundText: null,
        });
      }

      if (lines.length === 0) continue;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].endSec == null) {
          lines[i].endSec = lines[i + 1] ? lines[i + 1].timeSec : lines[i].timeSec + 3.5;
        }
      }
      const syncedLrc = serializeLinesToLrc(lines);
      const langLabel = track.name?.simpleText || track.languageCode || '';
      return {
        provider: langLabel ? `YouTube Captions (${langLabel})` : 'YouTube Captions',
        sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
        title: '',
        artist: '',
        durationSec: 0,
        rawFormat: anyWordTiming ? 'elrc' : 'lrc',
        rawPayload: syncedLrc,
        synced: lines,
        syncedLrc,
        plain: lines.map((l) => l.text).join('\n'),
        wordSynced: anyWordTiming,
        agents: {},
        songwriters: [],
      };
    }
  } catch (_) {
    return null;
  }
  return null;
}

function hydrateResultFromRaw({ rawPayload = '', rawFormat = 'lrc', syncedLrc = '', plainLyrics = '', source = null, sourceUrl = null, songwriters = [], offsetMs = 0 }) {
  const rawFmtStr = String(rawFormat || 'lrc');
  const wordUpgradeChecked = rawFmtStr.endsWith('-checked');
  const baseFormat = rawFmtStr.replace(/-checked$/, '');

  let parsedSynced = [];
  let plain = plainLyrics || '';
  let wordSynced = false;
  let agents = {};
  let parsedSongwriters = Array.isArray(songwriters) ? songwriters : [];

  if (baseFormat === 'limusic' && rawPayload) {
    try {
      const lim = limusicPayloadToResult(JSON.parse(rawPayload));
      if (lim) {
        parsedSynced = lim.synced;
        plain = lim.plain || plain;
        wordSynced = lim.wordSynced;
        agents = lim.agents || {};
        if (lim.songwriters?.length && !parsedSongwriters.length) parsedSongwriters = lim.songwriters;
      }
    } catch (_) {}
  } else if (baseFormat === 'paxsenix_content' && rawPayload) {
    try {
      const pax = paxsenixContentToResult(JSON.parse(rawPayload));
      if (pax) {
        parsedSynced = pax.synced;
        plain = pax.plain || plain;
        wordSynced = pax.wordSynced;
        agents = pax.agents || {};
      }
    } catch (_) {}
  } else if ((baseFormat === 'ttml' || rawPayload.trimStart().startsWith('<tt')) && rawPayload) {
    const ttmlParsed = parseTtml(rawPayload);
    if (ttmlParsed) {
      parsedSynced = ttmlParsed.synced;
      plain = ttmlParsed.plain || plain;
      wordSynced = Boolean(ttmlParsed.wordSynced) && hasDistinctWordTiming(parsedSynced);
      if (!wordSynced) {
        for (const l of parsedSynced) l.words = [];
      }
      agents = ttmlParsed.agents || {};
      if (ttmlParsed.songwriters?.length && !parsedSongwriters.length) {
        parsedSongwriters = ttmlParsed.songwriters;
      }
    }
  } else {
    const lrcSource = syncedLrc || (baseFormat !== 'plain' ? rawPayload : '');
    if (lrcSource) {
      parsedSynced = parseLrcLines(lrcSource);
      wordSynced = hasDistinctWordTiming(parsedSynced);
      if (!wordSynced) {
        for (const l of parsedSynced) l.words = [];
      }
      if (!plain && parsedSynced.length) {
        plain = parsedSynced.map((l) => l.text).join('\n');
      }
    }
  }

  const distinctSingers = new Set(Object.keys(agents).concat(parsedSynced.map((l) => l.agent).filter(Boolean)));
  const resolvedFmt = baseFormat === 'limusic' || baseFormat === 'paxsenix_content'
    ? baseFormat
    : (wordSynced ? (baseFormat === 'ttml' ? 'ttml' : 'elrc') : (parsedSynced.length ? (baseFormat === 'ttml' ? 'ttml' : 'lrc') : 'plain'));
  return {
    synced: parsedSynced,
    plain,
    wordSynced,
    wordUpgradeChecked,
    multiSinger: distinctSingers.size > 1,
    agents,
    songwriters: parsedSongwriters,
    source,
    sourceUrl,
    offsetMs: Number(offsetMs) || 0,
    rawFormat: resolvedFmt,
    rawPayload: rawPayload || syncedLrc || plain,
  };
}

function pickWordSyncedWinner(candidates = []) {
  const rank = { BetterLyrics: 3, Limusic: 2, Paxsenix: 1 };
  const wordMatches = candidates.filter((c) => c && c.wordSynced && Array.isArray(c.synced) && c.synced.length > 0);
  if (!wordMatches.length) return null;
  wordMatches.sort((a, b) => (rank[b.provider] || 0) - (rank[a.provider] || 0));
  return wordMatches[0];
}

function createLyricsService({ db, userDataPath = null }) {
  if (userDataPath) setAppleTokenCacheDir(userDataPath);

  async function getLyrics({ songId, videoId = null, title, artist, album = '', duration = 0, skipCache = false }) {
    const resolvedVideoId = videoId || (songId && songId.length === 11 && !songId.includes(' ') ? songId : null);
    const parsedMeta = parseArtistAndAlbum(artist, album);
    const cleanArtist = cleanQueryArtist(parsedMeta.artist || artist);
    const effectiveAlbum = parsedMeta.album;
    const cleanTitle = cleanQueryTitle(title) || title;
    let savedOffsetMs = 0;

    if (songId) {
      const cached = db.getLyrics(songId);
      savedOffsetMs = Number(cached?.offset_ms) || 0;
      const isLegacyUnenriched = cached && !cached.raw_payload && cached.source === 'LrcLib';
      const hasDirtyArtistCache = cached && cached.raw_format !== 'ttml' && /[•·|]/.test(cached.artist || '');
      if (!skipCache && !isLegacyUnenriched && !hasDirtyArtistCache && cached && (cached.synced_lrc || cached.plain_lyrics || cached.raw_payload)) {
        let writers = [];
        try {
          writers = cached.songwriters ? JSON.parse(cached.songwriters) : [];
        } catch (_) {}
        const hydrated = hydrateResultFromRaw({
          rawPayload: cached.raw_payload || '',
          rawFormat: cached.raw_format || 'lrc',
          syncedLrc: cached.synced_lrc || '',
          plainLyrics: cached.plain_lyrics || '',
          source: cached.source || 'LrcLib',
          songwriters: writers,
          offsetMs: savedOffsetMs,
        });

        // Upgrade stale line-only cached entries (e.g. LrcLib or BetterLyrics Line TTML) once against Limusic/BetterLyrics/Paxsenix
        if (!hydrated.wordSynced && !hydrated.wordUpgradeChecked && title) {
          const [limRes, betterRes, paxRes] = await Promise.allSettled([
            resolvedVideoId ? queryLimusic({ videoId: resolvedVideoId, title, artist: cleanArtist }) : Promise.resolve(null),
            queryBetterLyrics({ title: cleanTitle, artist: cleanArtist, album: effectiveAlbum, duration }),
            queryPaxsenix({ title, artist: cleanArtist, album: effectiveAlbum, duration, parseTtml, parseLrcLines }),
          ]);
          const upgradeCandidates = [
            limRes.status === 'fulfilled' ? limRes.value : null,
            betterRes.status === 'fulfilled' ? betterRes.value : null,
            paxRes.status === 'fulfilled' ? paxRes.value : null,
          ].filter(Boolean);

          const wordWinner = pickWordSyncedWinner(upgradeCandidates);
          if (wordWinner) {
            db.saveLyrics({
              songId,
              title,
              artist: cleanArtist || artist,
              syncedLrc: wordWinner.syncedLrc || '',
              plainLyrics: wordWinner.plain || '',
              source: wordWinner.provider,
              rawFormat: wordWinner.rawFormat,
              rawPayload: wordWinner.rawPayload || '',
              songwriters: wordWinner.songwriters || [],
            });
            return hydrateResultFromRaw({
              rawPayload: wordWinner.rawPayload,
              rawFormat: wordWinner.rawFormat,
              syncedLrc: wordWinner.syncedLrc,
              plainLyrics: wordWinner.plain,
              source: wordWinner.provider,
              sourceUrl: wordWinner.sourceUrl,
              songwriters: wordWinner.songwriters,
              offsetMs: savedOffsetMs,
            });
          }

          try {
            db.saveLyrics({
              songId,
              title: cached.title || title,
              artist: cleanArtist || cached.artist || artist,
              syncedLrc: cached.synced_lrc || '',
              plainLyrics: cached.plain_lyrics || '',
              source: cached.source || 'LrcLib',
              rawFormat: `${hydrated.rawFormat}-checked`,
              rawPayload: cached.raw_payload || '',
              songwriters: writers,
            });
          } catch (_) {}
        }

        return hydrated;
      }
    }

    if (!title) return { synced: [], plain: '', wordSynced: false, songwriters: [], agents: {}, source: null, offsetMs: savedOffsetMs };

    // Stage 1: Fast parallel race across all word-synced + synced providers
    const [limRes, betterRes, paxRes, lrcLibRes, ytmRes] = await Promise.allSettled([
      resolvedVideoId ? queryLimusic({ videoId: resolvedVideoId, title, artist: cleanArtist }) : Promise.resolve(null),
      queryBetterLyrics({ title: cleanTitle, artist: cleanArtist, album: effectiveAlbum, duration }),
      queryPaxsenix({ title, artist: cleanArtist, album: effectiveAlbum, duration, parseTtml, parseLrcLines }),
      queryLrcLibFormatted({ title: cleanTitle, artist: cleanArtist, album: effectiveAlbum, duration }),
      resolvedVideoId ? queryYouTubeMusic({ videoId: resolvedVideoId, userDataPath }) : Promise.resolve(null),
    ]);

    const candidates = [];
    if (limRes.status === 'fulfilled' && limRes.value) candidates.push(limRes.value);
    if (betterRes.status === 'fulfilled' && betterRes.value) candidates.push(betterRes.value);
    if (paxRes.status === 'fulfilled' && paxRes.value) candidates.push(paxRes.value);
    const topLrcLib = lrcLibRes.status === 'fulfilled' && Array.isArray(lrcLibRes.value) && lrcLibRes.value.length > 0
      ? lrcLibRes.value[0]
      : null;

    // If LrcLib discovered canonical multi-artist metadata (e.g. "Kendrick Lamar, SZA") and word-sync still missed, retry BetterLyrics & Paxsenix
    if (!pickWordSyncedWinner(candidates) && topLrcLib?.artist && normalizeForMatch(topLrcLib.artist) !== normalizeForMatch(cleanArtist)) {
      const [upBetter, upPax] = await Promise.allSettled([
        queryBetterLyrics({
          title: topLrcLib.title || cleanTitle,
          artist: topLrcLib.artist,
          album: topLrcLib.album || effectiveAlbum,
          duration: topLrcLib.durationSec || duration,
        }),
        queryPaxsenix({
          title: topLrcLib.title || cleanTitle,
          artist: topLrcLib.artist,
          album: topLrcLib.album || effectiveAlbum,
          duration: topLrcLib.durationSec || duration,
          parseTtml,
          parseLrcLines,
        }),
      ]);
      if (upBetter.status === 'fulfilled' && upBetter.value) candidates.push(upBetter.value);
      if (upPax.status === 'fulfilled' && upPax.value) candidates.push(upPax.value);
    }

    if (topLrcLib) candidates.push(topLrcLib);
    if (ytmRes.status === 'fulfilled' && ytmRes.value) candidates.push(ytmRes.value);

    let winner =
      pickWordSyncedWinner(candidates) ||
      candidates.find((c) => c.synced.length > 0) ||
      null;

    // Stage 2: Secondary providers if Stage 1 had no synced match
    if (!winner) {
      const [kuGouRes, simpRes, subsRes] = await Promise.allSettled([
        queryKuGou({ title: cleanTitle, artist: cleanArtist, duration }),
        resolvedVideoId ? querySimpMusic({ videoId: resolvedVideoId, duration }) : Promise.resolve(null),
        resolvedVideoId ? queryYouTubeSubtitles({ videoId: resolvedVideoId }) : Promise.resolve(null),
      ]);
      const secondary = [];
      if (simpRes.status === 'fulfilled' && simpRes.value) secondary.push(simpRes.value);
      if (kuGouRes.status === 'fulfilled' && kuGouRes.value) secondary.push(kuGouRes.value);
      if (subsRes.status === 'fulfilled' && subsRes.value) secondary.push(subsRes.value);

      winner =
        pickWordSyncedWinner(secondary) ||
        secondary.find((c) => c.synced.length > 0) ||
        candidates.find((c) => c.plain) ||
        secondary.find((c) => c.plain) ||
        null;
    }

    if (!winner) {
      return { synced: [], plain: '', wordSynced: false, songwriters: [], agents: {}, source: null, offsetMs: savedOffsetMs };
    }

    if (songId) {
      const persistedFmt = winner.wordSynced ? winner.rawFormat : `${winner.rawFormat}-checked`;
      db.saveLyrics({
        songId,
        title,
        artist: cleanArtist || artist,
        syncedLrc: winner.syncedLrc || '',
        plainLyrics: winner.plain || '',
        source: winner.provider,
        rawFormat: persistedFmt,
        rawPayload: winner.rawPayload || '',
        songwriters: winner.songwriters || [],
      });
    }

    return hydrateResultFromRaw({
      rawPayload: winner.rawPayload,
      rawFormat: winner.rawFormat,
      syncedLrc: winner.syncedLrc,
      plainLyrics: winner.plain,
      source: winner.provider,
      sourceUrl: winner.sourceUrl,
      songwriters: winner.songwriters,
      offsetMs: savedOffsetMs,
    });
  }

  async function searchAllProviders({ songId, videoId = null, title, artist = '', album = '', duration = 0 }) {
    if (!title) return [];
    const resolvedVideoId = videoId || (songId && songId.length === 11 && !songId.includes(' ') ? songId : null);
    const parsedMeta = parseArtistAndAlbum(artist, album);
    const cleanArtist = cleanQueryArtist(parsedMeta.artist || artist);
    const effectiveAlbum = parsedMeta.album;

    const [limRes, betterRes, paxRes, lrcLibRes, kuGouRes, ytmRes, simpRes, subsRes] = await Promise.allSettled([
      resolvedVideoId ? queryLimusic({ videoId: resolvedVideoId, title, artist: cleanArtist }) : Promise.resolve(null),
      queryBetterLyrics({ title, artist: cleanArtist, album: effectiveAlbum, duration }),
      queryPaxsenix({ title, artist: cleanArtist, album: effectiveAlbum, duration, parseTtml, parseLrcLines }),
      queryLrcLibFormatted({ title, artist: cleanArtist, album: effectiveAlbum, duration }),
      queryKuGou({ title, artist: cleanArtist, duration }),
      resolvedVideoId ? queryYouTubeMusic({ videoId: resolvedVideoId, userDataPath }) : Promise.resolve(null),
      resolvedVideoId ? querySimpMusic({ videoId: resolvedVideoId, duration }) : Promise.resolve(null),
      resolvedVideoId ? queryYouTubeSubtitles({ videoId: resolvedVideoId }) : Promise.resolve(null),
    ]);

    const rawResults = [];
    if (limRes.status === 'fulfilled' && limRes.value) rawResults.push(limRes.value);
    if (betterRes.status === 'fulfilled' && betterRes.value) rawResults.push(betterRes.value);
    if (paxRes.status === 'fulfilled' && paxRes.value) rawResults.push(paxRes.value);
    if (lrcLibRes.status === 'fulfilled' && Array.isArray(lrcLibRes.value)) rawResults.push(...lrcLibRes.value);
    if (kuGouRes.status === 'fulfilled' && kuGouRes.value) rawResults.push(kuGouRes.value);
    if (ytmRes.status === 'fulfilled' && ytmRes.value) rawResults.push(ytmRes.value);
    if (simpRes.status === 'fulfilled' && simpRes.value) rawResults.push(simpRes.value);
    if (subsRes.status === 'fulfilled' && subsRes.value) rawResults.push(subsRes.value);

    const ranked = rawResults
      .filter((r) => (r.synced && r.synced.length > 0) || (r.plain && r.plain.trim()))
      .map((r, idx) => ({
        id: `${r.provider}-${idx}`,
        provider: r.provider,
        sourceUrl: r.sourceUrl || null,
        title: r.title || title,
        artist: r.artist || artist,
        durationSec: r.durationSec || 0,
        timingType: r.wordSynced ? 'word' : r.synced.length > 0 ? 'line' : 'plain',
        lineCount: r.synced.length || r.plain.split(/\r?\n/).filter(Boolean).length,
        previewLines: (r.synced.length ? r.synced.slice(0, 5).map((l) => l.text) : r.plain.split(/\r?\n/).filter(Boolean).slice(0, 5)),
        rawFormat: r.rawFormat,
        rawPayload: r.rawPayload,
        syncedLrc: r.syncedLrc || '',
        plainLyrics: r.plain || '',
        songwriters: r.songwriters || [],
      }));

    const scoreWeight = { word: 3, line: 2, plain: 1 };
    ranked.sort((a, b) => scoreWeight[b.timingType] - scoreWeight[a.timingType]);
    return ranked;
  }

  function saveCustomLyrics({ songId, title = '', artist = '', rawPayload = '', syncedLrc = '', plainLyrics = '', rawFormat = '', source = 'Custom', songwriters = [] }) {
    const raw = (rawPayload || syncedLrc || plainLyrics || '').trim();
    const detectedFormat = rawFormat || (
      raw.trimStart().startsWith('<tt') ? 'ttml' :
      /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\].*<\d{1,3}:\d{2}/.test(raw) ? 'elrc' :
      /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/.test(raw) ? 'lrc' :
      'plain'
    );

    const hydrated = hydrateResultFromRaw({
      rawPayload: raw,
      rawFormat: detectedFormat,
      syncedLrc: detectedFormat === 'lrc' || detectedFormat === 'elrc' ? raw : '',
      plainLyrics: detectedFormat === 'plain' ? raw : '',
      source: source || 'User',
      songwriters,
    });

    const cached = songId ? db.getLyrics(songId) : null;
    const offsetMs = Number(cached?.offset_ms) || 0;

    if (songId) {
      db.saveLyrics({
        songId,
        title,
        artist,
        syncedLrc: detectedFormat === 'ttml' ? serializeLinesToLrc(hydrated.synced) : (detectedFormat === 'plain' ? '' : raw),
        plainLyrics: hydrated.plain,
        source: source || 'User',
        rawFormat: detectedFormat,
        rawPayload: raw,
        songwriters: hydrated.songwriters,
      });
    }

    return { ...hydrated, offsetMs };
  }

  function setOffset({ songId, offsetMs }) {
    return db.setLyricsOffset(songId, offsetMs);
  }

  const translationCache = new Map();
  async function translateLines({ texts = [], targetLang = 'en' } = {}) {
    const list = Array.isArray(texts) ? texts.map((t) => String(t || '')) : [];
    const tl = String(targetLang || 'en').trim().toLowerCase() || 'en';
    if (list.length === 0) return [];

    const cacheKey = `${tl}::${list.join('\n')}`;
    if (translationCache.has(cacheKey)) return translationCache.get(cacheKey);

    const out = new Array(list.length).fill('');
    const nonEmptyIndices = [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].trim()) nonEmptyIndices.push(i);
    }
    if (nonEmptyIndices.length === 0) return out;

    // Batch translate lines preserving exact indices via numbered delimiters
    const chunkSize = 32;
    for (let start = 0; start < nonEmptyIndices.length; start += chunkSize) {
      const sliceIdx = nonEmptyIndices.slice(start, start + chunkSize);
      const joined = sliceIdx.map((idx) => list[idx].replace(/\r?\n+/g, ' ')).join('\n');
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(joined)}`;
      const fetchFn = async (targetUrl, opts) => {
        try {
          const { net } = require('electron');
          if (net && typeof net.fetch === 'function') {
            return await net.fetch(targetUrl, opts);
          }
        } catch (_) {}
        return await fetchWithTimeout(targetUrl, opts, 6500);
      };
      try {
        const resp = await fetchFn(url, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' },
        });
        if (!resp.ok) {
          console.warn('[Lyrics] translate HTTP', resp.status);
          continue;
        }
        const data = await resp.json();
        const combined = Array.isArray(data?.[0]) ? data[0].map((seg) => seg?.[0] || '').join('') : '';
        const translatedLines = combined.split('\n');
        sliceIdx.forEach((origIdx, offset) => {
          const val = (translatedLines[offset] || '').trim();
          if (val && val.toLowerCase() !== list[origIdx].trim().toLowerCase()) {
            out[origIdx] = val;
          }
        });
      } catch (err) {
        console.warn('[Lyrics] translate failed:', err?.message || err);
      }
    }

    if (out.some(Boolean)) {
      if (translationCache.size >= 80) translationCache.delete(translationCache.keys().next().value);
      translationCache.set(cacheKey, out);
    }
    return out;
  }

  return {
    getLyrics,
    searchAllProviders,
    saveCustomLyrics,
    setOffset,
    translateLines,
    parseLrcLines,
    parseTtml,
  };
}

module.exports = {
  createLyricsService,
  parseLrcLines,
  parseTtml,
  stripDecorators,
};
