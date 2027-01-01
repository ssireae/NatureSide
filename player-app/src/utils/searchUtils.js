export const SEARCH_HISTORY_KEY = 'metrolist.search_history.v1';
export const RECENT_SEARCH_ITEMS_KEY = 'metrolist.recent_search_items.v1';

const MAX_HISTORY_ITEMS = 12;
const MAX_RECENT_ITEMS = 12;

export function loadSearchHistory() {
  try {
    const raw = localStorage.getItem(SEARCH_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch {
    return [];
  }
}

export function saveSearchHistory(list) {
  try {
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify((list || []).slice(0, MAX_HISTORY_ITEMS)));
  } catch {
    /* ignore storage errors */
  }
}

export function addSearchHistoryEntry(query) {
  const clean = String(query || '').trim();
  if (!clean) return loadSearchHistory();
  const prev = loadSearchHistory();
  const next = [clean, ...prev.filter((h) => h.toLowerCase() !== clean.toLowerCase())].slice(0, MAX_HISTORY_ITEMS);
  saveSearchHistory(next);
  return next;
}

export function removeSearchHistoryEntry(query) {
  const prev = loadSearchHistory();
  const next = prev.filter((h) => h !== query);
  saveSearchHistory(next);
  return next;
}

export function clearAllSearchHistory() {
  saveSearchHistory([]);
  return [];
}

export function loadRecentSearchItems() {
  try {
    const raw = localStorage.getItem(RECENT_SEARCH_ITEMS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => x && (x.videoId || x.browseId || x.id)) : [];
  } catch {
    return [];
  }
}

function getSearchItemIdentity(item) {
  if (!item) return '';
  return `${item.type || 'item'}:${item.videoId || item.browseId || item.id || item.title || ''}`;
}

export function recordRecentSearchItem(item) {
  if (!item || (!item.videoId && !item.browseId && !item.id)) return loadRecentSearchItems();
  const compact = {
    type: item.type || (item.videoId ? 'song' : 'playlist'),
    id: item.id || item.videoId || item.browseId,
    videoId: item.videoId || null,
    browseId: item.browseId || null,
    params: item.params || null,
    title: item.title || '',
    artist: item.artist || '',
    artistId: item.artistId || null,
    album: item.album || '',
    albumId: item.albumId || null,
    subtitle: item.subtitle || '',
    duration: item.duration || 0,
    explicit: Boolean(item.explicit),
    aspectRatio: item.aspectRatio || (item.isVideo ? 'video' : 'square'),
    isVideo: Boolean(item.isVideo),
    thumbnail: item.thumbnail || item.albumArt || '',
    thumbnailLarge: item.thumbnailLarge || item.albumArt || item.thumbnail || '',
  };
  const key = getSearchItemIdentity(compact);
  const prev = loadRecentSearchItems();
  const next = [compact, ...prev.filter((x) => getSearchItemIdentity(x) !== key)].slice(0, MAX_RECENT_ITEMS);
  try {
    localStorage.setItem(RECENT_SEARCH_ITEMS_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

export function removeRecentSearchItem(item) {
  const key = getSearchItemIdentity(item);
  const next = loadRecentSearchItems().filter((x) => getSearchItemIdentity(x) !== key);
  try {
    localStorage.setItem(RECENT_SEARCH_ITEMS_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

export function clearAllRecentSearchItems() {
  try {
    localStorage.setItem(RECENT_SEARCH_ITEMS_KEY, '[]');
  } catch {
    /* ignore */
  }
  return [];
}

/**
 * Parses direct YouTube / YouTube Music URLs pasted into Search, matching Metrolist DesktopSearchLink.kt.
 */
export function parseYouTubeSearchLink(raw) {
  const text = String(raw || '').trim();
  if (!text || !/^https?:\/\//i.test(text)) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'youtu.be') {
    const id = url.pathname.replace(/^\/+/, '').split('/')[0];
    if (id && /^[A-Za-z0-9_-]{6,20}$/.test(id)) {
      return { kind: 'video', videoId: id, label: 'Open YouTube track' };
    }
    return null;
  }
  if (!host.endsWith('youtube.com')) return null;

  const v = url.searchParams.get('v');
  const list = url.searchParams.get('list');
  const path = url.pathname || '';

  if (v && /^[A-Za-z0-9_-]{6,20}$/.test(v)) {
    return {
      kind: 'video',
      videoId: v,
      playlistId: list || null,
      label: 'Open YouTube track',
    };
  }

  const shortsMatch = path.match(/^\/(?:shorts|live)\/([A-Za-z0-9_-]{6,20})/);
  if (shortsMatch) {
    return { kind: 'video', videoId: shortsMatch[1], label: 'Open YouTube video' };
  }

  if (list) {
    const browseId = list.startsWith('VL') || list.startsWith('OL') || list.startsWith('MPRE')
      ? list
      : `VL${list}`;
    return { kind: 'browse', browseId, label: 'Open YouTube Music playlist' };
  }

  const browseMatch = path.match(/^\/browse\/([^/?#]+)/);
  if (browseMatch) {
    return {
      kind: 'browse',
      browseId: decodeURIComponent(browseMatch[1]),
      label: 'Open YouTube Music page',
    };
  }

  const channelMatch = path.match(/^\/channel\/(UC[A-Za-z0-9_-]+)/);
  if (channelMatch) {
    return { kind: 'browse', browseId: channelMatch[1], label: 'Open Artist page' };
  }

  return null;
}

export function normalizeSearchText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function searchLocalLibrary(songs = [], query = '', limit = 6) {
  const q = normalizeSearchText(query);
  if (!q || !Array.isArray(songs) || songs.length === 0) return [];
  const scored = [];
  for (const s of songs) {
    if (!s || s.deleted) continue;
    const title = normalizeSearchText(s.title);
    const artist = normalizeSearchText(s.artist);
    const album = normalizeSearchText(s.album);
    let score = 0;
    if (title === q) score = 100;
    else if (title.startsWith(q)) score = 80;
    else if (title.includes(q)) score = 60;
    else if (artist.startsWith(q)) score = 45;
    else if (artist.includes(q)) score = 30;
    else if (album.includes(q)) score = 15;
    if (score > 0) {
      scored.push({ score, playTime: s.playTime || 0, song: s });
    }
  }
  scored.sort((a, b) => b.score - a.score || b.playTime - a.playTime);
  return scored.slice(0, limit).map((x) => ({
    ...x.song,
    type: 'song',
    videoId: x.song.id,
    thumbnail: x.song.albumArt,
    thumbnailLarge: x.song.albumArt,
    isOfflineLibrary: true,
  }));
}
