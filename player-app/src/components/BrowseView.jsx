import ViewportBlock from './ViewportBlock';
import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Play, Pause, Shuffle, Download, Check, ListPlus, Compass, Sparkles,
  Loader2, Disc3, User, ListMusic, Dices, ChevronLeft, ChevronRight, ArrowLeft, Users,
  Radio, Search, Clock, ArrowUpLeft, X, Video, Mic2, HardDrive, FolderPlus,
} from 'lucide-react';
import { isElectron } from '../utils/platform';
import {
  loadSearchHistory,
  addSearchHistoryEntry,
  removeSearchHistoryEntry,
  clearAllSearchHistory,
  loadRecentSearchItems,
  recordRecentSearchItem,
  removeRecentSearchItem,
  clearAllRecentSearchItems,
  searchLocalLibrary,
} from '../utils/searchUtils';

const SEARCH_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'songs', label: 'Songs' },
  { id: 'videos', label: 'Videos' },
  { id: 'albums', label: 'Albums' },
  { id: 'artists', label: 'Artists' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'community_playlists', label: 'Community playlists' },
  { id: 'podcasts', label: 'Podcasts' },
];

const MAX_SEARCH_CACHE_ENTRIES = 8;
const searchResultsCache = new Map(); // `${query}::${filter}` -> { topResult, sections, items, continuation }

const FALLBACK_MOOD_COLORS = ['#7c5dfa', '#e06b8b', '#2fb889', '#e2983b', '#3896e8', '#c85ce6'];

const FEED_CACHE_TTL_MS = 5 * 60 * 1000;
const HOME_SNAPSHOT_KEY = 'metrolist.home_cache.v1';
const MAX_FEED_CACHE_ENTRIES = 3;
const MAX_DETAIL_CACHE_ENTRIES = 3;

const homeFeedCache = new Map(); // key -> { chips, sections, fetchedAt }
let exploreFeedCache = null; // { sections, fetchedAt }
let sessionDialSeed = Math.floor(Math.random() * 0x7fffffff);

function seededShuffle(items = [], seed = 1) {
  const copy = [...items];
  let state = (seed >>> 0) || 1;
  for (let i = copy.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
const detailPageCache = new Map(); // key -> { page, fetchedAt }

function putLruCache(map, key, val, maxSize) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > maxSize) {
    const oldestKey = map.keys().next().value;
    map.delete(oldestKey);
  }
}

function getHomeCacheKey(chip) {
  return chip?.browseId ? `${chip.browseId}:${chip.params || ''}` : '__default__';
}

function loadHomeSnapshot() {
  try {
    const raw = localStorage.getItem(HOME_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.sections) && parsed.sections.length > 0) {
      return {
        chips: Array.isArray(parsed.chips) ? parsed.chips : [],
        sections: parsed.sections,
        fetchedAt: 0, // force silent background refresh after instant paint
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function saveHomeSnapshot(chips, sections) {
  try {
    const trimmedSections = Array.isArray(sections)
      ? sections.slice(0, 6).map((sec) => ({
          ...sec,
          items: Array.isArray(sec.items) ? sec.items.slice(0, 16) : [],
        }))
      : [];
    localStorage.setItem(HOME_SNAPSHOT_KEY, JSON.stringify({
      chips: Array.isArray(chips) ? chips.slice(0, 12) : [],
      sections: trimmedSections,
      fetchedAt: Date.now(),
    }));
  } catch {
    // ignore quota errors
  }
}

function fmtDuration(sec) {
  if (!sec || isNaN(sec)) return '';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function getItemKey(item) {
  return item?.videoId || item?.browseId || item?.id || item?.title || '';
}

function HorizontalShelfScroller({ children, className = '' }) {
  const scrollerRef = useRef(null);

  const scrollByAmount = (dir) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(360, el.clientWidth * 0.72), behavior: 'smooth' });
  };

  return (
    <div className={`group/shelf relative ${className}`}>
      <button
        type="button"
        aria-label="Scroll left"
        onClick={() => scrollByAmount(-1)}
        className="hidden md:flex opacity-0 group-hover/shelf:opacity-100 m3-transition absolute left-2 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full items-center justify-center shadow-lg border cursor-pointer"
        style={{
          background: 'var(--md-surface-container-high)',
          borderColor: 'var(--md-outline-variant)',
          color: 'var(--md-on-surface)',
        }}
      >
        <ChevronLeft size={18} />
      </button>

      <div
        data-shelf-scroll=""
        ref={scrollerRef}
        className="flex gap-3.5 overflow-x-auto scrollbar-none scroll-smooth pb-1"
      >
        {children}
      </div>

      <button
        type="button"
        aria-label="Scroll right"
        onClick={() => scrollByAmount(1)}
        className="hidden md:flex opacity-0 group-hover/shelf:opacity-100 m3-transition absolute right-2 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full items-center justify-center shadow-lg border cursor-pointer"
        style={{
          background: 'var(--md-surface-container-high)',
          borderColor: 'var(--md-outline-variant)',
          color: 'var(--md-on-surface)',
        }}
      >
        <ChevronRight size={18} />
      </button>
    </div>
  );
}

export default function BrowseView({
  viewMode = 'home', // 'home' | 'explore' | 'search' | 'detail'
  searchQuery = '',
  searchNonce = 0,
  detailTarget = null, // { browseId, params, title }
  currentSong,
  isPlaying,
  librarySongs = [],
  allSongs = [],
  onPlayTrack,
  onPlayList,
  onAddToQueue,
  onAddToPlaylist,
  onAddToTogether,
  onEnqueueDownload,
  onOpenDetail,
  onSubmitSearch,
  onFillSearchQuery,
  onOpenSearchItem,
  onStartArtistRadio,
  onOpenArtist,
  onNavigateExplore,
  onBackFromDetail,
  downloadedIds,
  downloadQueueMap,
  showSpeedDialSurprise = true,
}) {
  const initialHome = useMemo(() => homeFeedCache.get('__default__') || loadHomeSnapshot(), []);
  const [dialSeed, setDialSeed] = useState(sessionDialSeed);
  const handleRerollDial = useCallback(() => {
    sessionDialSeed = Math.floor(Math.random() * 0x7fffffff) || 1;
    setDialSeed(sessionDialSeed);
  }, []);
  const [homeData, setHomeData] = useState(() => ({
    chips: initialHome?.chips || [],
    sections: initialHome?.sections || [],
  }));
  const [exploreState, setExploreState] = useState(() => {
    if (exploreFeedCache?.sections?.length) {
      return { loaded: true, sections: exploreFeedCache.sections, error: '' };
    }
    return { loaded: false, sections: [], error: '' };
  });
  const [activeChip, setActiveChip] = useState(null);
  const [loadingHome, setLoadingHome] = useState(() => Boolean(isElectron && window.api?.ytm && !initialHome?.sections?.length));

  const [searchFilterState, setSearchFilterState] = useState({ nonce: searchNonce, filter: 'all' });
  const filter = searchFilterState.nonce === searchNonce ? searchFilterState.filter : 'all';
  const setFilter = useCallback((nextFilter) => {
    setSearchFilterState({ nonce: searchNonce, filter: nextFilter });
  }, [searchNonce]);

  const [searchRetryNonce, setSearchRetryNonce] = useState(0);
  const [searchData, setSearchData] = useState({ topResult: null, sections: [], items: [], continuation: null });
  const [searching, setSearching] = useState(false);
  const [loadingMoreSearch, setLoadingMoreSearch] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState('');
  const [radioLoadingId, setRadioLoadingId] = useState('');
  const [recentSearchItems, setRecentSearchItems] = useState(loadRecentSearchItems);
  const [searchHistoryList, setSearchHistoryList] = useState(loadSearchHistory);

  const searchScrollRef = useRef(null);
  const loadMoreSentinelRef = useRef(null);
  const speedDialGridRef = useRef(null);
  const searchReqSeqRef = useRef(0);
  const hoverPrewarmTimerRef = useRef(null);
  const [dialCols, setDialCols] = useState(7);

  const scheduleHoverPrewarm = useCallback((videoId) => {
    if (!videoId || downloadedIds?.has(videoId) || !window.api?.ytm?.prewarmStreams) return;
    if (hoverPrewarmTimerRef.current) clearTimeout(hoverPrewarmTimerRef.current);
    hoverPrewarmTimerRef.current = setTimeout(() => {
      window.api.ytm.prewarmStreams([videoId]);
    }, 55);
  }, [downloadedIds]);

  const triggerImmediatePrewarm = useCallback((videoId) => {
    if (!videoId || downloadedIds?.has(videoId) || !window.api?.ytm?.prewarmStreams) return;
    if (hoverPrewarmTimerRef.current) {
      clearTimeout(hoverPrewarmTimerRef.current);
      hoverPrewarmTimerRef.current = null;
    }
    window.api.ytm.prewarmStreams([videoId]);
  }, [downloadedIds]);

  const prewarmTopSearchResults = useCallback((normalized) => {
    if (!window.api?.ytm?.prewarmStreams || !normalized) return;
    const candidates = [];
    const pushIfOnline = (item) => {
      const vid = item?.videoId || (item?.type === 'song' || item?.type === 'video' ? item.id : null);
      if (!vid || downloadedIds?.has(vid) || candidates.includes(vid)) return;
      candidates.push(vid);
    };
    pushIfOnline(normalized.topResult?.mainItem);
    (normalized.topResult?.relatedItems || []).slice(0, 2).forEach(pushIfOnline);
    const songsSec = (normalized.sections || []).find((s) => s.title === 'Songs');
    (songsSec?.items || []).slice(0, 2).forEach(pushIfOnline);
    (normalized.items || []).slice(0, 3).forEach(pushIfOnline);
    if (candidates.length > 0) {
      window.api.ytm.prewarmStreams(candidates.slice(0, 3));
    }
  }, [downloadedIds]);

  const trimmedSearchQ = viewMode === 'search' ? searchQuery.trim() : '';
  const localSearchMatches = useMemo(
    () => (trimmedSearchQ ? searchLocalLibrary(allSongs, trimmedSearchQ, 8) : []),
    [allSongs, trimmedSearchQ]
  );

  const [detailState, setDetailState] = useState({ key: '', page: null, error: '' });
  const [errorMsg, setErrorMsg] = useState('');
  const [rollingDice, setRollingDice] = useState(false);

  useEffect(() => {
    const onStorageSync = () => {
      setRecentSearchItems(loadRecentSearchItems());
      setSearchHistoryList(loadSearchHistory());
    };
    window.addEventListener('metrolist:search-storage', onStorageSync);
    return () => window.removeEventListener('metrolist:search-storage', onStorageSync);
  }, []);

  const detailKey = viewMode === 'detail' && detailTarget?.browseId
    ? `${detailTarget.browseId}:${detailTarget.params || ''}`
    : '';
  const cachedDetail = detailKey ? detailPageCache.get(detailKey) : null;
  const loadingDetail = Boolean(detailKey && detailState.key !== detailKey && !cachedDetail?.page);
  const detailPage = detailState.key === detailKey
    ? detailState.page
    : (cachedDetail?.page || null);
  const detailError = detailState.key === detailKey ? detailState.error : '';
  const loadingExplore = Boolean(viewMode === 'explore' && isElectron && window.api?.ytm && !exploreState.loaded && !exploreState.error);

  // Initial Home load + mood-chip switching (stale-while-revalidate for 0ms tab switches)
  const loadHome = useCallback(async (chip = null) => {
    if (!isElectron || !window.api?.ytm) return;
    const key = getHomeCacheKey(chip);
    const cached = homeFeedCache.get(key);
    setActiveChip(chip);
    setErrorMsg('');

    if (cached?.sections?.length) {
      setHomeData((prev) => ({
        chips: cached.chips?.length ? cached.chips : prev.chips,
        sections: cached.sections,
      }));
      setLoadingHome(false);
      if (Date.now() - cached.fetchedAt < FEED_CACHE_TTL_MS) {
        return;
      }
    } else {
      setLoadingHome(true);
    }

    try {
      const opts = chip ? { browseId: chip.browseId, params: chip.params } : {};
      const data = await window.api.ytm.getHome(opts);
      const nextSections = data.sections || [];
      setHomeData((prev) => {
        const nextChips = data.chips?.length ? data.chips : prev.chips;
        putLruCache(homeFeedCache, key, { chips: nextChips, sections: nextSections, fetchedAt: Date.now() }, MAX_FEED_CACHE_ENTRIES);
        if (!chip) saveHomeSnapshot(nextChips, nextSections);
        return { chips: nextChips, sections: nextSections };
      });
    } catch (e) {
      if (!cached?.sections?.length) {
        setErrorMsg(e.message || 'Could not load Home feed');
      }
    } finally {
      setLoadingHome(false);
    }
  }, []);

  useEffect(() => {
    if (!isElectron || !window.api?.ytm) return;
    const cachedDefault = homeFeedCache.get('__default__');
    if (cachedDefault && Date.now() - cachedDefault.fetchedAt < FEED_CACHE_TTL_MS) {
      return;
    }
    let active = true;
    window.api.ytm.getHome({}).then((data) => {
      if (!active) return;
      const nextChips = data.chips || [];
      const nextSections = data.sections || [];
      putLruCache(homeFeedCache, '__default__', { chips: nextChips, sections: nextSections, fetchedAt: Date.now() }, MAX_FEED_CACHE_ENTRIES);
      saveHomeSnapshot(nextChips, nextSections);
      setHomeData({ chips: nextChips, sections: nextSections });
      setLoadingHome(false);
    }).catch((e) => {
      if (!active) return;
      setHomeData((prev) => {
        if (!prev.sections.length) {
          setErrorMsg(e.message || 'Could not load Home feed');
        }
        return prev;
      });
      setLoadingHome(false);
    });
    return () => { active = false; };
  }, []);

  // Explore load when navigating to Explore (uses warm cache if available)
  useEffect(() => {
    if (viewMode !== 'explore' || !isElectron || !window.api?.ytm) return;
    if (exploreFeedCache && Date.now() - exploreFeedCache.fetchedAt < FEED_CACHE_TTL_MS && exploreState.loaded) {
      return;
    }
    let active = true;
    window.api.ytm.getExplore().then((data) => {
      if (!active) return;
      const nextSections = data.sections || [];
      exploreFeedCache = { sections: nextSections, fetchedAt: Date.now() };
      setExploreState({ loaded: true, sections: nextSections, error: '' });
    }).catch((e) => {
      if (!active) return;
      if (!exploreFeedCache?.sections?.length) {
        setExploreState({ loaded: true, sections: [], error: e.message || 'Could not load Explore feed' });
      }
    });
    return () => { active = false; };
  }, [viewMode, exploreState.loaded]);

  // Execute search ONLY on committed searchQuery/searchNonce/filter (uses LRU cache for instant Back/filter switches)
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (viewMode !== 'search' || !trimmed || !window.api?.ytm) {
      Promise.resolve().then(() => setSearching(false));
      return;
    }

    const cacheKey = `${trimmed.toLowerCase()}::${filter}`;
    const cached = searchResultsCache.get(cacheKey);
    if (cached) {
      Promise.resolve().then(() => {
        setSearchData(cached);
        setSearching(false);
        setErrorMsg('');
        setLoadMoreError('');
        prewarmTopSearchResults(cached);
      });
      return;
    }

    let active = true;
    const reqId = ++searchReqSeqRef.current;
    Promise.resolve()
      .then(() => {
        if (!active || searchReqSeqRef.current !== reqId) return null;
        setSearching(true);
        setErrorMsg('');
        setLoadMoreError('');
        setSearchData({ topResult: null, sections: [], items: [], continuation: null });
        return window.api.ytm.search({ query: trimmed, filter });
      })
      .then((res) => {
        if (!res || !active || searchReqSeqRef.current !== reqId) return;
        const normalized = {
          topResult: res?.topResult || null,
          sections: Array.isArray(res?.sections) ? res.sections : [],
          items: Array.isArray(res?.items) ? res.items : [],
          continuation: res?.continuation || null,
        };
        putLruCache(searchResultsCache, cacheKey, normalized, MAX_SEARCH_CACHE_ENTRIES);
        setSearchData(normalized);
        setSearching(false);
        prewarmTopSearchResults(normalized);
      })
      .catch((e) => {
        if (!active || searchReqSeqRef.current !== reqId) return;
        setErrorMsg(e.message || 'Search failed');
        setSearching(false);
      });
    return () => { active = false; };
  }, [viewMode, searchQuery, searchNonce, filter, searchRetryNonce, prewarmTopSearchResults]);

  const loadMoreSearch = useCallback(async () => {
    const trimmed = searchQuery.trim();
    if (viewMode !== 'search' || !trimmed || filter === 'all' || !searchData.continuation || loadingMoreSearch || !window.api?.ytm) {
      return;
    }
    const reqSeq = searchReqSeqRef.current;
    const cont = searchData.continuation;
    setLoadingMoreSearch(true);
    setLoadMoreError('');
    try {
      const nextRes = await window.api.ytm.search({
        query: trimmed,
        filter,
        continuation: cont,
      });
      if (searchReqSeqRef.current !== reqSeq) return;
      const incoming = Array.isArray(nextRes?.items) ? nextRes.items : [];
      setSearchData((prev) => {
        const seen = new Set(prev.items.map((x) => `${x.type}:${x.videoId || x.browseId || x.id}`));
        const appended = [...prev.items];
        for (const it of incoming) {
          const k = `${it.type}:${it.videoId || it.browseId || it.id}`;
          if (!seen.has(k)) {
            seen.add(k);
            appended.push(it);
          }
        }
        const merged = {
          ...prev,
          items: appended,
          continuation: nextRes?.continuation || null,
        };
        putLruCache(searchResultsCache, `${trimmed.toLowerCase()}::${filter}`, merged, MAX_SEARCH_CACHE_ENTRIES);
        return merged;
      });
    } catch (e) {
      if (searchReqSeqRef.current === reqSeq) {
        setLoadMoreError(e.message || 'Could not load more results');
      }
    } finally {
      if (searchReqSeqRef.current === reqSeq) {
        setLoadingMoreSearch(false);
      }
    }
  }, [viewMode, searchQuery, filter, searchData.continuation, loadingMoreSearch]);

  // Automatic infinite scroll pagination on filtered search results (matching SearchContent.kt)
  useEffect(() => {
    if (viewMode !== 'search' || filter === 'all' || !searchData.continuation || loadingMoreSearch || loadMoreError) {
      return;
    }
    const el = loadMoreSentinelRef.current;
    const rootEl = searchScrollRef.current;
    if (!el || !rootEl) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) loadMoreSearch();
      },
      { root: rootEl, rootMargin: '220px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [viewMode, filter, searchData.continuation, loadingMoreSearch, loadMoreError, loadMoreSearch]);

  // Load Album / Playlist / Artist detail page when detailTarget changes
  useEffect(() => {
    if (!detailKey || !detailTarget?.browseId || !isElectron || !window.api?.ytm) return;
    const cached = detailPageCache.get(detailKey);
    if (cached && Date.now() - cached.fetchedAt < FEED_CACHE_TTL_MS) {
      return;
    }
    let active = true;
    window.api.ytm
      .getBrowse({ browseId: detailTarget.browseId, params: detailTarget.params || null })
      .then((page) => {
        putLruCache(detailPageCache, detailKey, { page, fetchedAt: Date.now() }, MAX_DETAIL_CACHE_ENTRIES);
        if (!active) return;
        setDetailState({ key: detailKey, page, error: '' });
      })
      .catch((e) => {
        if (!active || cached?.page) return;
        setDetailState({ key: detailKey, page: null, error: e.message || 'Could not open item' });
      });
    return () => { active = false; };
  }, [detailKey, detailTarget?.browseId, detailTarget?.params]);

  const currentTrackId = currentSong?.videoId || currentSong?.id;

  // Build Speed Dial mixing rotated top favorites, library discoveries, and home picks cleanly per session/remix
  const speedDialItems = useMemo(() => {
    const seen = new Set();
    const out = [];
    const pushUnique = (item, asLocalSong = false) => {
      const key = getItemKey(item);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      out.push(asLocalSong ? {
        ...item,
        type: 'song',
        thumbnail: item.albumArt,
        thumbnailLarge: item.albumArt,
      } : item);
      return true;
    };

    const withArt = [...librarySongs]
      .filter((s) => s.albumArt)
      .sort((a, b) => (b.playTime || 0) - (a.playTime || 0));

    // Rotate among top 28 played songs + sample from the rest of the library instead of gluing top 6 forever
    const topFavoritesPool = seededShuffle(withArt.slice(0, 28), dialSeed);
    for (const s of topFavoritesPool.slice(0, 9)) {
      pushUnique(s, true);
    }

    const discoveryPool = seededShuffle(withArt.slice(28), dialSeed + 7);
    for (const s of discoveryPool.slice(0, 7)) {
      pushUnique(s, true);
    }

    const homeCandidates = [];
    for (const sec of homeData.sections) {
      for (const item of sec.items || []) {
        if (item.type === 'mood') continue;
        homeCandidates.push(item);
        if (homeCandidates.length >= 72) break;
      }
      if (homeCandidates.length >= 72) break;
    }

    for (const item of seededShuffle(homeCandidates, dialSeed + 13)) {
      pushUnique(item, false);
      if (out.length >= 38) break;
    }

    // Backfill from remaining library tracks if Home sections are still loading or small
    if (out.length < 38) {
      for (const s of seededShuffle(withArt, dialSeed + 19)) {
        pushUnique(s, true);
        if (out.length >= 38) break;
      }
    }

    return seededShuffle(out.slice(0, 38), dialSeed + 23);
  }, [librarySongs, homeData.sections, dialSeed]);

  // Pre-resolution runs on-demand when a track is played + next-track prefetch in useAudio (avoids startup CPU/RAM spikes)

  // Build Forgotten Favorites from user's library (sampled from less-played tracks so it rotates cleanly)
  const forgottenFavorites = useMemo(() => {
    const lowPlayed = [...allSongs]
      .filter((s) => !s.deleted && s.albumArt)
      .sort((a, b) => (a.playTime || 0) - (b.playTime || 0))
      .slice(0, 48);
    return seededShuffle(lowPlayed, dialSeed + 31).slice(0, 20);
  }, [allSongs, dialSeed]);

  const showSpeedDialSection = viewMode === 'home' && !activeChip && (speedDialItems.length > 0 || showSpeedDialSurprise);
  useEffect(() => {
    const el = speedDialGridRef.current;
    if (!showSpeedDialSection || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width || el.clientWidth;
      if (!width) return;
      const nextCols = width < 640
        ? Math.max(3, Math.floor((width + 10) / 130))
        : Math.max(6, Math.min(12, Math.floor((width + 10) / 146)));
      setDialCols((prev) => (prev === nextCols ? prev : nextCols));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [showSpeedDialSection]);

  // Dice Surprise handler matching SpeedDialGrid.kt
  const handleSurpriseMe = () => {
    if (rollingDice || (speedDialItems.length === 0 && librarySongs.length === 0)) return;
    setRollingDice(true);
    const dialSongs = speedDialItems.filter((i) => i.type === 'song' || i.fileUrl || i.videoId);
    const extraPool = seededShuffle(librarySongs, dialSeed + Math.floor(Math.random() * 9999)).slice(0, 24);
    const seen = new Set();
    const pool = [];
    for (const item of [...dialSongs, ...extraPool]) {
      const k = getItemKey(item);
      if (k && !seen.has(k)) {
        seen.add(k);
        pool.push(item);
      }
    }
    setTimeout(() => {
      setRollingDice(false);
      if (pool.length > 0) {
        const idx = Math.floor(Math.random() * pool.length);
        onPlayList(pool, idx);
      }
    }, 340);
  };

  const handleOpenItem = (item, fromSearch = false) => {
    if (!item) return;
    if (fromSearch) {
      if (onOpenSearchItem) {
        onOpenSearchItem(item);
        return;
      }
      recordRecentSearchItem(item);
      window.dispatchEvent(new Event('metrolist:search-storage'));
    }
    if (item.type === 'song' || item.type === 'video' || item.type === 'episode' || item.fileUrl || (item.videoId && !item.browseId)) {
      onPlayTrack(item);
      return;
    }
    if (item.browseId) {
      onOpenDetail?.({
        browseId: item.browseId,
        params: item.params || null,
        title: item.title || '',
      });
    }
  };

  const handlePlayCollectionQuick = async (item) => {
    if (!item?.browseId || !window.api?.ytm?.getBrowse) {
      handleOpenItem(item, true);
      return;
    }
    const id = item.browseId;
    setRadioLoadingId(id);
    try {
      const page = await window.api.ytm.getBrowse({ browseId: id, params: item.params || null });
      if (page?.tracks?.length) {
        recordRecentSearchItem(item);
        window.dispatchEvent(new Event('metrolist:search-storage'));
        onPlayList(page.tracks, 0);
      } else {
        handleOpenItem(item, true);
      }
    } catch {
      handleOpenItem(item, true);
    } finally {
      setRadioLoadingId('');
    }
  };

  const triggerArtistRadio = async (artistItem, mode) => {
    if (!artistItem || !onStartArtistRadio) return;
    const key = `${artistItem.browseId || artistItem.id}-${mode}`;
    setRadioLoadingId(key);
    try {
      await onStartArtistRadio(artistItem, mode);
    } finally {
      setRadioLoadingId('');
    }
  };

  const renderDownloadChip = (track, compact = false) => {
    const id = track.videoId || track.id;
    const isDl = downloadedIds?.has(id);
    const qItem = downloadQueueMap?.[id];
    const active = qItem && (qItem.status === 'queued' || qItem.status === 'downloading');

    if (isDl) {
      return (
        <span
          title="Saved offline"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold"
          style={{
            background: 'var(--md-secondary-container)',
            color: 'var(--md-on-secondary-container)',
          }}
        >
          <Check size={12} /> {!compact && 'Saved'}
        </span>
      );
    }
    if (active) {
      return (
        <span
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-mono tabular-nums"
          style={{
            background: 'var(--md-primary-container)',
            color: 'var(--md-on-primary-container)',
          }}
        >
          <Loader2 size={11} className="animate-spin" />
          {qItem.status === 'downloading' ? `${Math.round(qItem.progress || 0)}%` : 'Queued'}
        </span>
      );
    }
    return (
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onEnqueueDownload?.([track]); }}
        title="Download lossless audio"
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer m3-transition hover:brightness-110"
        style={{
          background: 'var(--md-surface-container-highest)',
          color: 'var(--md-on-surface)',
        }}
      >
        <Download size={12} /> {!compact && 'Save'}
      </button>
    );
  };

  const renderArtistAndAlbumSubtitle = (song, fromSearch = false) => {
    const artistsList = Array.isArray(song.artistsList) && song.artistsList.length > 0
      ? song.artistsList
      : (song.artist ? [{ name: song.artist, browseId: song.artistId || null }] : []);
    return (
      <div className="flex items-center gap-1 min-w-0 text-xs mt-0.5 truncate" style={{ color: 'var(--md-on-surface-variant)' }}>
        {song.explicit && (
          <span
            title="Explicit"
            className="shrink-0 inline-flex items-center justify-center w-3.5 h-3.5 rounded text-[9px] font-extrabold bg-white/15 mr-0.5"
            style={{ color: 'var(--md-on-surface)' }}
          >
            E
          </span>
        )}
        <span className="truncate">
          {artistsList.length > 0 ? (
            artistsList.map((a, aIdx) => (
              <span key={`${a.name}-${aIdx}`}>
                {aIdx > 0 && ', '}
                {fromSearch && onOpenArtist ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenArtist(a.name, a.browseId);
                    }}
                    className="hover:underline hover:text-[var(--md-primary)] cursor-pointer text-left"
                  >
                    {a.name}
                  </button>
                ) : (
                  a.name
                )}
              </span>
            ))
          ) : (
            song.subtitle || 'YouTube Music'
          )}
          {song.album && (
            <>
              {' • '}
              {fromSearch && song.albumId ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenDetail?.({ browseId: song.albumId, title: song.album });
                  }}
                  className="hover:underline hover:text-[var(--md-primary)] cursor-pointer"
                >
                  {song.album}
                </button>
              ) : (
                song.album
              )}
            </>
          )}
          {song.playCountText ? ` • ${song.playCountText}` : ''}
        </span>
      </div>
    );
  };

  const renderSongRow = (song, idx, list, showNumber = false, { fromSearch = false } = {}) => {
    const id = song.videoId || song.id;
    const active = currentTrackId && id === currentTrackId;
    const isVideo = song.type === 'video' || song.isVideo;
    const thumb = song.thumbnail || song.albumArt;
    const isOffline = Boolean(song.fileUrl || (id && downloadedIds?.has(id)));
    return (
      <div
        key={`${id}-${idx}`}
        onMouseEnter={fromSearch && id ? () => scheduleHoverPrewarm(id) : undefined}
        onMouseDown={fromSearch && id ? () => triggerImmediatePrewarm(id) : undefined}
        onClick={() => {
          if (fromSearch) {
            recordRecentSearchItem(song);
            window.dispatchEvent(new Event('metrolist:search-storage'));
          }
          onPlayList(list, idx);
        }}
        className={`group flex items-center gap-3 px-2.5 py-2 rounded-xl cursor-pointer m3-transition ${
          active ? '' : 'hover:bg-[var(--md-surface-container-high)]'
        }`}
        style={active ? { background: 'color-mix(in srgb, var(--md-primary-container) 55%, transparent)' } : undefined}
      >
        {showNumber ? (
          <div className="w-7 text-center text-xs font-mono shrink-0" style={{ color: active ? 'var(--md-primary)' : 'var(--md-on-surface-variant)' }}>
            {active && isPlaying ? <Pause size={13} className="inline" /> : idx + 1}
          </div>
        ) : null}

        <div
          className={`relative overflow-hidden shrink-0 ${isVideo ? 'w-[76px] h-11 rounded-lg' : 'w-12 h-12 rounded-lg'}`}
          style={{ background: 'var(--md-surface-container-highest)' }}
        >
          {thumb && <img src={thumb} alt={song.title} className="w-full h-full object-cover" loading="lazy" decoding="async" />}
          <div
            className={`absolute inset-0 bg-black/50 flex items-center justify-center transition-opacity ${
              active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            {active && isPlaying ? (
              <Pause size={16} fill="white" className="text-white" />
            ) : (
              <Play size={16} fill="white" className="text-white ml-0.5" />
            )}
          </div>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <p
              className="text-[13.5px] font-semibold truncate"
              style={{ color: active ? 'var(--md-primary)' : 'var(--md-on-surface)' }}
            >
              {song.title}
            </p>
            {isOffline && fromSearch && (
              <span className="shrink-0 text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300">
                Offline
              </span>
            )}
          </div>
          {renderArtistAndAlbumSubtitle(song, fromSearch)}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {song.duration > 0 && (
            <span className="text-[11px] font-mono hidden sm:inline mr-1 tabular-nums" style={{ color: 'var(--md-on-surface-variant)' }}>
              {fmtDuration(song.duration)}
            </span>
          )}
          <button
            type="button"
            title="Add to Queue"
            onClick={(e) => { e.stopPropagation(); onAddToQueue?.(song); }}
            className="w-8 h-8 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-white/10 m3-transition cursor-pointer"
            style={{ color: 'var(--md-on-surface-variant)' }}
          >
            <ListPlus size={15} />
          </button>
          {onAddToPlaylist && (
            <button
              type="button"
              title="Add to Playlist"
              onClick={(e) => { e.stopPropagation(); onAddToPlaylist(song); }}
              className="w-8 h-8 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-white/10 m3-transition cursor-pointer"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              <FolderPlus size={14} />
            </button>
          )}
          {onAddToTogether && (
            <button
              type="button"
              title="Queue in Together room"
              onClick={(e) => { e.stopPropagation(); onAddToTogether(song); }}
              className="w-8 h-8 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-white/10 m3-transition cursor-pointer"
              style={{ color: 'var(--md-primary)' }}
            >
              <Users size={14} />
            </button>
          )}
          {!song.fileUrl && (
            <div className="opacity-95 group-hover:opacity-100">
              {renderDownloadChip(song, !showNumber)}
            </div>
          )}
        </div>
      </div>
    );
  };

  // Metrolist SearchResultItem for Artist / Album / Playlist / Podcast rows
  const renderCollectionRow = (item, idx) => {
    const id = getItemKey(item);
    const isArtist = item.type === 'artist';
    const isPodcast = item.type === 'podcast';
    const isPlayableCollection = item.type === 'album' || item.type === 'playlist';
    const thumb = item.thumbnail || item.thumbnailLarge;
    const isBusy = radioLoadingId === `${id}-mix` || radioLoadingId === id;
    const typeLabel =
      item.subType ||
      (isArtist ? 'Artist' : isPodcast ? 'Podcast' : item.type === 'album' ? 'Album' : 'Playlist');
    const metaLine = item.subtitle || [
      typeLabel,
      item.artist,
      item.year,
      item.audienceText,
    ].filter(Boolean).join(' • ');

    return (
      <div
        key={`col-${item.type}-${id}-${idx}`}
        onClick={() => handleOpenItem(item, true)}
        className="group flex items-center gap-3.5 px-2.5 py-2 rounded-xl cursor-pointer m3-transition hover:bg-[var(--md-surface-container-high)]"
      >
        <div
          className={`relative w-13 h-13 shrink-0 overflow-hidden ${isArtist || isPodcast ? 'rounded-full' : 'rounded-xl'}`}
          style={{ background: 'var(--md-surface-container-highest)' }}
        >
          {thumb ? (
            <img src={thumb} alt={item.title} className="w-full h-full object-cover" loading="lazy" decoding="async" />
          ) : (
            <div className="w-full h-full flex items-center justify-center opacity-60">
              {isArtist ? <User size={22} /> : isPodcast ? <Mic2 size={22} /> : <ListMusic size={22} />}
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <p className="text-[14px] font-semibold truncate" style={{ color: 'var(--md-on-surface)' }}>
              {item.title}
            </p>
            {item.explicit && (
              <span className="shrink-0 inline-flex items-center justify-center w-3.5 h-3.5 rounded text-[9px] font-extrabold bg-white/15">
                E
              </span>
            )}
          </div>
          <p className="text-xs truncate mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
            {metaLine}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isArtist && onStartArtistRadio && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); triggerArtistRadio(item, 'mix'); }}
              title={`Start ${item.title} radio`}
              className="opacity-0 group-hover:opacity-100 inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer m3-transition hover:brightness-110"
              style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
            >
              {isBusy ? <Loader2 size={12} className="animate-spin" /> : <Radio size={12} />}
              Mix
            </button>
          )}
          {isPlayableCollection && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); handlePlayCollectionQuick(item); }}
              title={`Play ${item.title}`}
              className="opacity-0 group-hover:opacity-100 w-9 h-9 rounded-full flex items-center justify-center cursor-pointer m3-transition hover:brightness-110"
              style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
            >
              {isBusy ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} fill="currentColor" className="ml-0.5" />}
            </button>
          )}
          <ChevronRight size={16} className="opacity-45 group-hover:opacity-90" style={{ color: 'var(--md-on-surface-variant)' }} />
        </div>
      </div>
    );
  };

  // Metrolist 16:9 Video Shelf Card
  const renderVideoShelfCard = (item, idx, list) => {
    const id = getItemKey(item);
    const active = currentTrackId && id === currentTrackId;
    const thumb = item.thumbnailLarge || item.thumbnail;
    return (
      <div
        key={`vid-${id}-${idx}`}
        onClick={() => {
          recordRecentSearchItem(item);
          window.dispatchEvent(new Event('metrolist:search-storage'));
          onPlayList(list, idx);
        }}
        className="group w-[236px] shrink-0 cursor-pointer select-none"
      >
        <div
          className="relative w-[236px] aspect-video rounded-xl overflow-hidden mb-2 shadow-md"
          style={{ background: 'var(--md-surface-container-highest)' }}
        >
          {thumb ? (
            <img
              src={thumb}
              alt={item.title}
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
              loading="lazy"
              decoding="async"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center opacity-50">
              <Video size={28} />
            </div>
          )}
          <div
            className={`absolute inset-0 bg-black/40 flex items-center justify-center transition-opacity ${
              active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            <div
              className="w-10 h-10 rounded-full flex items-center justify-center shadow-lg"
              style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
            >
              {active && isPlaying ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" className="ml-0.5" />}
            </div>
          </div>
          {item.duration > 0 && (
            <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-mono tabular-nums">
              {fmtDuration(item.duration)}
            </span>
          )}
        </div>
        <p className="text-[13.5px] font-semibold line-clamp-1" style={{ color: active ? 'var(--md-primary)' : 'var(--md-on-surface)' }}>
          {item.title}
        </p>
        {renderArtistAndAlbumSubtitle(item, true)}
      </div>
    );
  };

  // Metrolist 1:1 Home Card (`YTGridItem` / Carousel item)
  const renderMediaCard = (item, idx) => {
    const isSong = item.type === 'song' || Boolean(item.fileUrl);
    const isArtist = item.type === 'artist';
    const key = getItemKey(item);
    const active = isSong && currentTrackId && key === currentTrackId;
    const thumb = item.thumbnail || item.albumArt || item.thumbnailLarge;

    return (
      <div
        key={`${key}-${idx}`}
        onClick={() => handleOpenItem(item)}
        className="group w-[168px] shrink-0 cursor-pointer select-none"
      >
        <div
          className={`relative w-[168px] h-[168px] mb-2.5 overflow-hidden shadow-md m3-transition ${
            isArtist ? 'rounded-full' : 'rounded-xl'
          }`}
          style={{ background: 'var(--md-surface-container-highest)' }}
        >
          {thumb ? (
            <img
              src={thumb}
              alt={item.title}
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
              loading="lazy"
              decoding="async"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center" style={{ color: 'var(--md-on-surface-variant)' }}>
              <Disc3 size={34} />
            </div>
          )}

          {isSong && (
            <button
              type="button"
              aria-label={`Play ${item.title}`}
              onClick={(e) => { e.stopPropagation(); onPlayTrack(item); }}
              className={`absolute bottom-2.5 right-2.5 w-10 h-10 rounded-full flex items-center justify-center shadow-lg cursor-pointer m3-transition ${
                active
                  ? 'opacity-100 scale-100'
                  : 'opacity-0 translate-y-1.5 group-hover:opacity-100 group-hover:translate-y-0'
              }`}
              style={{
                background: 'var(--md-primary-container)',
                color: 'var(--md-on-primary-container)',
              }}
            >
              {active && isPlaying ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" className="ml-0.5" />}
            </button>
          )}
        </div>

        <p
          className={`text-[13.5px] font-semibold truncate ${isArtist ? 'text-center' : ''}`}
          style={{ color: active ? 'var(--md-primary)' : 'var(--md-on-surface)' }}
        >
          {item.title}
        </p>
        <p
          className={`text-xs truncate mt-0.5 ${isArtist ? 'text-center' : ''}`}
          style={{ color: 'var(--md-on-surface-variant)' }}
        >
          {item.artist || item.subtitle || ''}
        </p>
      </div>
    );
  };

  // Metrolist Section Header (`SectionTitle` matching HomeContent.kt)
  const renderSectionHeader = (title, { section = null, songsForActions = null, onReroll = null } = {}) => {
    const canBrowse = Boolean(section?.browseId);
    return (
      <div className="flex items-center justify-between gap-3 mb-3">
        <button
          type="button"
          onClick={() => canBrowse && onOpenDetail?.({ browseId: section.browseId, params: section.params || null, title })}
          className={`flex items-center gap-1.5 text-left ${canBrowse ? 'cursor-pointer hover:opacity-80' : 'cursor-default'}`}
        >
          <h2 className="text-xl font-bold tracking-tight" style={{ color: 'var(--md-on-surface)' }}>
            {title}
          </h2>
          {canBrowse && <ChevronRight size={18} style={{ color: 'var(--md-on-surface-variant)' }} />}
        </button>

        {onReroll && (
          <button
            type="button"
            onClick={onReroll}
            title="Shuffle Speed dial mix"
            aria-label="Shuffle Speed dial"
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold cursor-pointer m3-transition hover:brightness-110 active:scale-95"
            style={{
              background: 'var(--md-surface-container-high)',
              color: 'var(--md-on-surface-variant)',
            }}
          >
            <Shuffle size={12} /> Remix
          </button>
        )}

        {songsForActions && songsForActions.length > 1 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onPlayList(songsForActions, 0)}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold cursor-pointer m3-transition hover:brightness-110"
              style={{
                background: 'var(--md-surface-container-high)',
                color: 'var(--md-on-surface)',
              }}
            >
              <Play size={12} fill="currentColor" /> Play all
            </button>
            <button
              type="button"
              onClick={() => onPlayList(songsForActions, Math.floor(Math.random() * songsForActions.length))}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold cursor-pointer m3-transition hover:brightness-110"
              style={{
                background: 'var(--md-secondary-container)',
                color: 'var(--md-on-secondary-container)',
              }}
            >
              <Shuffle size={12} /> Shuffle
            </button>
          </div>
        )}
      </div>
    );
  };

  // Metrolist 4-Row Multi-Column Quick Picks Grid (`HomeGridShelf` compactRows)
  const renderQuickPicksGrid = (items, title, section = null) => {
    const songs = items.filter((i) => i.type === 'song' || i.videoId || i.fileUrl);
    if (songs.length === 0) return null;

    const columns = [];
    for (let i = 0; i < songs.length; i += 4) {
      columns.push(songs.slice(i, i + 4));
    }

    return (
      <section key={title} className="space-y-2">
        {renderSectionHeader(title, { section, songsForActions: songs })}
        <HorizontalShelfScroller>
          {columns.map((col, colIdx) => (
            <div key={colIdx} className="min-w-[300px] sm:min-w-[320px] flex-1 max-w-[560px] shrink-0 flex flex-col gap-0.5">
              {col.map((song, rIdx) => renderSongRow(song, colIdx * 4 + rIdx, songs))}
            </div>
          ))}
        </HorizontalShelfScroller>
      </section>
    );
  };

  // Metrolist Moods & Genres 4-Row Colored Pill Cards (`HomeMoodsShelf`)
  const renderMoodsSection = (section, idx) => {
    const items = section.items || [];
    const cols = [];
    for (let i = 0; i < items.length; i += 4) {
      cols.push(items.slice(i, i + 4));
    }
    return (
      <section key={`${section.title}-${idx}`} className="space-y-2">
        {renderSectionHeader(section.title, { section })}
        <HorizontalShelfScroller>
          {cols.map((col, cIdx) => (
            <div key={cIdx} className="min-w-[200px] flex-1 max-w-[280px] shrink-0 flex flex-col gap-2">
              {col.map((mood, rIdx) => {
                const stripe = mood.color || FALLBACK_MOOD_COLORS[(cIdx * 4 + rIdx) % FALLBACK_MOOD_COLORS.length];
                return (
                  <button
                    key={getItemKey(mood) || rIdx}
                    type="button"
                    onClick={() => handleOpenItem(mood)}
                    className="relative h-[50px] rounded-xl pl-4 pr-3 flex items-center text-left overflow-hidden cursor-pointer m3-transition hover:brightness-110"
                    style={{
                      background: 'var(--md-surface-container-high)',
                      color: 'var(--md-on-surface)',
                    }}
                  >
                    <span
                      className="absolute left-0 top-0 bottom-0 w-1.5"
                      style={{ backgroundColor: stripe }}
                    />
                    <span className="text-[13px] font-semibold truncate">{mood.title}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </HorizontalShelfScroller>
      </section>
    );
  };

  const renderSection = (section, idx) => {
    if (!section.items?.length) return null;
    return (
      <ViewportBlock key={section.title + '-' + idx} estimate={300}>
        {() => renderSectionContent(section, idx)}
      </ViewportBlock>
    );
  };

  const renderSectionContent = (section, idx) => {
    const items = section.items || [];
    if (items.length === 0) return null;

    if (items.some((i) => i.type === 'mood')) {
      return renderMoodsSection(section, idx);
    }

    const mostlySongs = items.filter((i) => i.type === 'song').length >= Math.ceil(items.length * 0.6);
    if (mostlySongs && items.length >= 5) {
      return renderQuickPicksGrid(items, section.title, section);
    }

    return (
      <section key={`${section.title}-${idx}`} className="space-y-2">
        {renderSectionHeader(section.title, { section })}
        <HorizontalShelfScroller>
          {items.slice(0, 18).map((item, iIdx) => renderMediaCard(item, iIdx))}
        </HorizontalShelfScroller>
      </section>
    );
  };

  // ───────────────────────────────────────────────────────────────────────────
  // DETAIL PAGE (Album / Playlist / Artist / Mood Browse)
  // ───────────────────────────────────────────────────────────────────────────
  if (viewMode === 'detail') {
    const pageTitle = detailPage?.title || detailTarget?.title || 'Collection';
    const isArtist = detailPage?.browseId?.startsWith('UC');
    const detailSongs = detailPage?.tracks || [];

    return (
      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-7">
        <button
          type="button"
          onClick={onBackFromDetail}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer m3-transition hover:brightness-110"
          style={{
            background: 'var(--md-surface-container-high)',
            color: 'var(--md-on-surface)',
          }}
        >
          <ArrowLeft size={14} /> Back
        </button>

        {loadingDetail ? (
          <div className="flex items-center justify-center py-24">
            <Loader2 size={30} className="animate-spin" style={{ color: 'var(--md-primary)' }} />
          </div>
        ) : detailError ? (
          <div className="rounded-2xl p-6 text-sm" style={{ background: 'var(--md-surface-container-high)', color: '#fca5a5' }}>
            {detailError}
          </div>
        ) : detailPage ? (
          <>
            {/* Hero Header */}
            <div
              className="rounded-3xl p-6 flex flex-col sm:flex-row gap-6 items-start sm:items-end"
              style={{
                background: `linear-gradient(135deg, color-mix(in srgb, var(--md-primary-container) 34%, var(--md-surface-container-low)), var(--md-surface-container))`,
              }}
            >
              <div
                className={`w-44 h-44 sm:w-52 sm:h-52 overflow-hidden shadow-2xl shrink-0 ${isArtist ? 'rounded-full' : 'rounded-2xl'}`}
                style={{ background: 'var(--md-surface-container-highest)' }}
              >
                {detailPage.thumbnail && (
                  <img src={detailPage.thumbnail} alt={pageTitle} className="w-full h-full object-cover" />
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-2.5">
                <p className="text-[11px] font-bold uppercase tracking-widest" style={{ color: 'var(--md-primary)' }}>
                  {isArtist ? 'Artist' : detailPage.browseId?.startsWith('MPRE') ? 'Album' : 'Playlist'}
                </p>
                <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight leading-tight" style={{ color: 'var(--md-on-surface)' }}>
                  {pageTitle}
                </h1>
                {detailPage.subtitle && (
                  <p className="text-sm" style={{ color: 'var(--md-on-surface-variant)' }}>
                    {detailPage.subtitle}
                  </p>
                )}
                {detailPage.description && (
                  <p className="text-xs max-w-2xl line-clamp-2" style={{ color: 'var(--md-on-surface-variant)' }}>
                    {detailPage.description}
                  </p>
                )}

                {detailSongs.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2.5 pt-2">
                    <button
                      type="button"
                      onClick={() => onPlayList(detailSongs, 0)}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full font-bold text-xs cursor-pointer m3-transition hover:brightness-110 shadow-md"
                      style={{
                        background: 'var(--md-primary)',
                        color: 'var(--md-on-primary)',
                      }}
                    >
                      <Play size={14} fill="currentColor" /> Play
                    </button>
                    <button
                      type="button"
                      onClick={() => onPlayList(detailSongs, Math.floor(Math.random() * detailSongs.length))}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full font-semibold text-xs cursor-pointer m3-transition hover:brightness-110"
                      style={{
                        background: 'var(--md-secondary-container)',
                        color: 'var(--md-on-secondary-container)',
                      }}
                    >
                      <Shuffle size={14} /> Shuffle
                    </button>
                    <button
                      type="button"
                      onClick={() => onEnqueueDownload?.(detailSongs)}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full font-semibold text-xs cursor-pointer m3-transition hover:brightness-110"
                      style={{
                        background: 'var(--md-surface-container-highest)',
                        color: 'var(--md-on-surface)',
                      }}
                    >
                      <Download size={14} /> Download All ({detailSongs.length})
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Mount only nearby groups of tracks, preserving the complete playback list. */}
            {detailSongs.length > 0 && (
              <div className="space-y-0.5">
                {Array.from({ length: Math.ceil(detailSongs.length / 25) }, (_, chunkIdx) => {
                  const start = chunkIdx * 25;
                  const slice = detailSongs.slice(start, start + 25);
                  return (
                    <ViewportBlock key={start} estimate={slice.length * 66 - 2}>
                      {() => (
                        <div className="space-y-0.5">
                          {slice.map((s, offset) => renderSongRow(s, start + offset, detailSongs, true))}
                        </div>
                      )}
                    </ViewportBlock>
                  );
                })}
              </div>
            )}

            {/* Sub-carousels (Artist albums, singles, Mood playlists) */}
            {(detailPage.sections || [])
              .filter((sec) => detailSongs.length === 0 || sec.items.some((x) => x.type !== 'song'))
              .map((sec, idx) => renderSection(sec, idx))}
          </>
        ) : null}
      </div>
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // SEARCH RESULTS PAGE (1:1 Metrolist SearchContent.kt Structure)
  // ───────────────────────────────────────────────────────────────────────────
  if (viewMode === 'search') {
    const trimmedQ = trimmedSearchQ;
    const localMatches = localSearchMatches;

    // Idle state when opening Search from sidebar without an active query
    if (!trimmedQ) {
      return (
        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-8">
          <div className="max-w-5xl mx-auto space-y-8">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h1 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--md-on-surface)' }}>
                  Search
                </h1>
                <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
                  Type in the top search bar or press Ctrl+K to search songs, artists, albums, videos &amp; playlists.
                </p>
              </div>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new Event('metrolist:focus-search'))}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-semibold cursor-pointer m3-transition hover:brightness-110"
                style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
              >
                <Search size={14} /> Search music (Ctrl+K)
              </button>
            </div>

            {recentSearchItems.length > 0 && (
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-bold tracking-tight" style={{ color: 'var(--md-primary)' }}>
                    Recent from searches
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      clearAllRecentSearchItems();
                      setRecentSearchItems([]);
                      window.dispatchEvent(new Event('metrolist:search-storage'));
                    }}
                    className="text-xs font-semibold cursor-pointer hover:underline"
                    style={{ color: 'var(--md-on-surface-variant)' }}
                  >
                    Clear
                  </button>
                </div>
                <HorizontalShelfScroller>
                  {recentSearchItems.map((item, idx) => (
                    <div key={`recent-${item.type}-${getItemKey(item)}-${idx}`} className="relative group/rec">
                      {renderMediaCard(item, idx)}
                      <button
                        type="button"
                        aria-label={`Remove ${item.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          const next = removeRecentSearchItem(item);
                          setRecentSearchItems(next);
                          window.dispatchEvent(new Event('metrolist:search-storage'));
                        }}
                        className="absolute top-2 right-2 w-6 h-6 rounded-full bg-black/75 text-white opacity-0 group-hover/rec:opacity-100 flex items-center justify-center transition-opacity cursor-pointer"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                </HorizontalShelfScroller>
              </section>
            )}

            {searchHistoryList.length > 0 ? (
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-bold tracking-tight" style={{ color: 'var(--md-primary)' }}>
                    Recent searches
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      clearAllSearchHistory();
                      setSearchHistoryList([]);
                      window.dispatchEvent(new Event('metrolist:search-storage'));
                    }}
                    className="text-xs font-semibold cursor-pointer hover:underline"
                    style={{ color: 'var(--md-on-surface-variant)' }}
                  >
                    Clear all
                  </button>
                </div>
                <div className="space-y-1">
                  {searchHistoryList.map((entry) => (
                    <div
                      key={entry}
                      onClick={() => {
                        addSearchHistoryEntry(entry);
                        onSubmitSearch?.(entry);
                      }}
                      className="group flex items-center gap-3 px-3.5 py-2.5 rounded-2xl cursor-pointer m3-transition hover:bg-[var(--md-surface-container-high)]"
                      style={{ background: 'var(--md-surface-container-low)' }}
                    >
                      <Clock size={16} style={{ color: 'var(--md-on-surface-variant)' }} />
                      <span className="flex-1 text-sm font-medium truncate" style={{ color: 'var(--md-on-surface)' }}>
                        {entry}
                      </span>
                      <button
                        type="button"
                        title="Fill search bar"
                        onClick={(e) => {
                          e.stopPropagation();
                          onFillSearchQuery?.(entry);
                        }}
                        className="p-1.5 rounded-full hover:bg-white/10 opacity-70 hover:opacity-100 cursor-pointer"
                        style={{ color: 'var(--md-on-surface-variant)' }}
                      >
                        <ArrowUpLeft size={16} />
                      </button>
                      <button
                        type="button"
                        title="Remove"
                        onClick={(e) => {
                          e.stopPropagation();
                          const next = removeSearchHistoryEntry(entry);
                          setSearchHistoryList(next);
                          window.dispatchEvent(new Event('metrolist:search-storage'));
                        }}
                        className="p-1.5 rounded-full hover:bg-white/10 opacity-70 hover:opacity-100 cursor-pointer"
                        style={{ color: 'var(--md-on-surface-variant)' }}
                      >
                        <X size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            ) : recentSearchItems.length === 0 ? (
              <div className="py-20 text-center space-y-3">
                <div
                  className="w-16 h-16 mx-auto rounded-2xl flex items-center justify-center"
                  style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
                >
                  <Search size={28} />
                </div>
                <p className="text-base font-semibold" style={{ color: 'var(--md-on-surface)' }}>
                  Start typing to search YouTube Music
                </p>
                <p className="text-xs max-w-md mx-auto" style={{ color: 'var(--md-on-surface-variant)' }}>
                  Get instant suggestions, direct artist/song matches, 16:9 music videos, or paste any YouTube Music track/album/playlist URL.
                </p>
              </div>
            ) : null}
          </div>
        </div>
      );
    }

    const topResult = filter === 'all' ? searchData.topResult : null;
    const sections = filter === 'all' ? searchData.sections : [];
    const flatItems = filter !== 'all' ? searchData.items : [];
    const hasOnlineResults = filter === 'all'
      ? Boolean(topResult?.mainItem || sections.length > 0)
      : flatItems.length > 0;

    const filterForSectionTitle = (title) => {
      const t = String(title || '').toLowerCase();
      if (t === 'songs') return 'songs';
      if (t === 'videos') return 'videos';
      if (t === 'albums') return 'albums';
      if (t === 'artists') return 'artists';
      if (t === 'playlists') return 'playlists';
      if (t === 'podcasts') return 'podcasts';
      return null;
    };

    const renderTopResultHero = (tr) => {
      const main = tr?.mainItem;
      if (!main) return null;
      const related = Array.isArray(tr.relatedItems) ? tr.relatedItems.slice(0, 3) : [];
      const isArtist = main.type === 'artist';
      const isVideo = main.type === 'video' || main.isVideo;
      const isPlayable = main.type === 'song' || isVideo || main.type === 'episode';
      const thumb = main.thumbnailLarge || main.thumbnail;
      const artistId = main.browseId || main.id;
      const shuffleBusy = radioLoadingId === `${artistId}-shuffle`;
      const mixBusy = radioLoadingId === `${artistId}-mix`;
      const quickPlayBusy = radioLoadingId === main.browseId;

      return (
        <section className="space-y-2.5">
          <h2 className="text-lg font-bold tracking-tight" style={{ color: 'var(--md-primary)' }}>
            Top result
          </h2>

          <div
            className="rounded-2xl overflow-hidden border"
            style={{
              background: `linear-gradient(135deg, color-mix(in srgb, var(--md-primary-container) 26%, var(--md-surface-container-high)), var(--md-surface-container-low))`,
              borderColor: 'color-mix(in srgb, var(--md-outline-variant) 45%, transparent)',
            }}
          >
            {isArtist ? (
              <div className="flex flex-col lg:flex-row">
                {/* Left: Artist Spotlight */}
                <div
                  onClick={() => handleOpenItem(main, true)}
                  className="lg:w-[43%] p-5 flex flex-col justify-between gap-4 cursor-pointer hover:bg-white/[0.03] m3-transition"
                >
                  <div className="flex items-center gap-4">
                    <div
                      className="w-24 h-24 sm:w-28 sm:h-28 rounded-full overflow-hidden shrink-0 shadow-lg"
                      style={{ background: 'var(--md-surface-container-highest)' }}
                    >
                      {thumb ? (
                        <img src={thumb} alt={main.title} className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center opacity-55">
                          <User size={34} />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <span
                        className="inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full mb-1.5"
                        style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
                      >
                        Artist
                      </span>
                      <h3 className="text-2xl font-extrabold truncate" style={{ color: 'var(--md-on-surface)' }}>
                        {main.title}
                      </h3>
                      <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--md-on-surface-variant)' }}>
                        {main.audienceText || main.subtitle || 'Artist'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); triggerArtistRadio(main, 'shuffle'); }}
                      className="flex-1 h-10 rounded-full flex items-center justify-center gap-2 text-xs font-bold cursor-pointer m3-transition hover:brightness-110 shadow-sm"
                      style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                    >
                      {shuffleBusy ? <Loader2 size={14} className="animate-spin" /> : <Shuffle size={14} />}
                      Shuffle
                    </button>
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); triggerArtistRadio(main, 'mix'); }}
                      className="flex-1 h-10 rounded-full flex items-center justify-center gap-2 text-xs font-bold cursor-pointer m3-transition hover:brightness-110 border"
                      style={{
                        background: 'var(--md-surface-container-highest)',
                        color: 'var(--md-on-surface)',
                        borderColor: 'color-mix(in srgb, var(--md-outline-variant) 60%, transparent)',
                      }}
                    >
                      {mixBusy ? <Loader2 size={14} className="animate-spin" /> : <Radio size={14} />}
                      Mix
                    </button>
                  </div>
                </div>

                {/* Right: Top related tracks */}
                {related.length > 0 && (
                  <div className="flex-1 p-3 lg:border-l border-t lg:border-t-0 border-white/[0.08] flex flex-col justify-center gap-0.5">
                    {related.map((relItem, rIdx) => (
                      relItem.type === 'song' || relItem.type === 'video' || relItem.videoId
                        ? renderSongRow(relItem, rIdx, related.filter((x) => x.videoId), false, { fromSearch: true })
                        : renderCollectionRow(relItem, rIdx)
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="p-4 sm:p-5 space-y-3">
                <div
                  onClick={() => handleOpenItem(main, true)}
                  className="flex flex-col sm:flex-row sm:items-center gap-4 cursor-pointer"
                >
                  <div
                    className={`overflow-hidden shrink-0 shadow-xl ${
                      isVideo ? 'w-44 aspect-video rounded-xl' : 'w-24 h-24 sm:w-28 sm:h-28 rounded-2xl'
                    }`}
                    style={{ background: 'var(--md-surface-container-highest)' }}
                  >
                    {thumb ? (
                      <img src={thumb} alt={main.title} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center opacity-55">
                        <ListMusic size={30} />
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    <span
                      className="inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full"
                      style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
                    >
                      {main.subType || main.type}
                    </span>
                    <h3 className="text-xl sm:text-2xl font-extrabold leading-tight line-clamp-2" style={{ color: 'var(--md-on-surface)' }}>
                      {main.title}
                    </h3>
                    {isPlayable ? renderArtistAndAlbumSubtitle({
                      ...main,
                      playCountText: [main.duration > 0 ? fmtDuration(main.duration) : '', main.playCountText].filter(Boolean).join(' • '),
                    }, true) : (
                      <p className="text-xs truncate" style={{ color: 'var(--md-on-surface-variant)' }}>
                        {main.subtitle || main.artist || ''}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onMouseDown={isPlayable && (main.videoId || main.id) ? () => triggerImmediatePrewarm(main.videoId || main.id) : undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isPlayable) handleOpenItem(main, true);
                        else handlePlayCollectionQuick(main);
                      }}
                      className="h-10 px-5 rounded-full inline-flex items-center justify-center gap-2 text-xs font-bold cursor-pointer m3-transition hover:brightness-110 shadow-md"
                      style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                    >
                      {quickPlayBusy ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} fill="currentColor" />}
                      Play
                    </button>

                    {isPlayable && !main.fileUrl && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onAddToQueue?.(main);
                        }}
                        className="h-10 px-4 rounded-full inline-flex items-center justify-center gap-1.5 text-xs font-semibold cursor-pointer m3-transition hover:brightness-110 border"
                        style={{
                          background: 'var(--md-surface-container-highest)',
                          color: 'var(--md-on-surface)',
                          borderColor: 'color-mix(in srgb, var(--md-outline-variant) 55%, transparent)',
                        }}
                      >
                        <ListPlus size={14} /> Queue
                      </button>
                    )}

                    {isPlayable && !main.fileUrl && (
                      <div onClick={(e) => e.stopPropagation()}>
                        {renderDownloadChip(main, false)}
                      </div>
                    )}
                  </div>
                </div>

                {related.length > 0 && (
                  <div className="pt-2.5 border-t border-white/[0.08] space-y-0.5">
                    {related.map((relItem, rIdx) => (
                      relItem.type === 'song' || relItem.type === 'video' || relItem.videoId
                        ? renderSongRow(relItem, rIdx, related.filter((x) => x.videoId), false, { fromSearch: true })
                        : renderCollectionRow(relItem, rIdx)
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      );
    };

    return (
      <div ref={searchScrollRef} className="flex-1 overflow-y-auto px-6 py-5">
        <div className="max-w-5xl mx-auto space-y-6">
          {/* Header + Filter Chips */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1 className="text-2xl font-extrabold tracking-tight truncate" style={{ color: 'var(--md-on-surface)' }}>
                Results for &ldquo;{trimmedQ}&rdquo;
              </h1>
              {filter === 'songs' && flatItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => onEnqueueDownload?.(flatItems.slice(0, 10))}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer m3-transition hover:brightness-110"
                  style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
                >
                  <Download size={13} /> Download Top {Math.min(10, flatItems.length)}
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 overflow-x-auto scrollbar-none pb-1">
              {SEARCH_FILTERS.map((f) => {
                const active = filter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFilter(f.id)}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold shrink-0 cursor-pointer m3-transition border"
                    style={
                      active
                        ? {
                            background: 'var(--md-secondary-container)',
                            color: 'var(--md-on-secondary-container)',
                            borderColor: 'transparent',
                          }
                        : {
                            background: 'var(--md-surface-container-low)',
                            color: 'var(--md-on-surface)',
                            borderColor: 'var(--md-outline-variant)',
                          }
                    }
                  >
                    {active && <Check size={12} />}
                    {f.label}
                  </button>
                );
              })}
            </div>
          </div>

          {searching ? (
            <div className="space-y-6 animate-pulse">
              {filter === 'all' && (
                <div className="h-36 rounded-2xl" style={{ background: 'var(--md-surface-container-high)' }} />
              )}
              <div className="space-y-2.5">
                {[...Array(filter === 'all' ? 6 : 10)].map((_, i) => (
                  <div key={i} className="flex items-center gap-3 px-2 py-2">
                    <div className="w-12 h-12 rounded-lg shrink-0" style={{ background: 'var(--md-surface-container-high)' }} />
                    <div className="flex-1 space-y-2">
                      <div className="h-3.5 rounded-full w-2/5" style={{ background: 'var(--md-surface-container-high)' }} />
                      <div className="h-2.5 rounded-full w-1/4" style={{ background: 'var(--md-surface-container-high)' }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : errorMsg ? (
            <div className="space-y-5">
              <div
                className="rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 border"
                style={{
                  background: 'var(--md-surface-container-high)',
                  borderColor: 'color-mix(in srgb, var(--md-outline-variant) 60%, transparent)',
                }}
              >
                <div>
                  <p className="text-sm font-semibold text-red-300">Online search unavailable</p>
                  <p className="text-xs opacity-75">{errorMsg}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    searchResultsCache.delete(`${trimmedQ.toLowerCase()}::${filter}`);
                    setSearchRetryNonce((n) => n + 1);
                  }}
                  className="px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                  style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                >
                  Retry
                </button>
              </div>

              {localMatches.length > 0 && (
                <section className="space-y-2">
                  <h2 className="text-base font-bold flex items-center gap-2" style={{ color: 'var(--md-primary)' }}>
                    <HardDrive size={16} /> Offline matches in your library
                  </h2>
                  {localMatches.map((s, idx) => renderSongRow(s, idx, localMatches, false, { fromSearch: true }))}
                </section>
              )}
            </div>
          ) : !hasOnlineResults && localMatches.length === 0 ? (
            <div className="py-20 text-center space-y-3">
              <div
                className="w-16 h-16 mx-auto rounded-2xl flex items-center justify-center"
                style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
              >
                <Search size={28} />
              </div>
              <p className="text-base font-semibold" style={{ color: 'var(--md-on-surface)' }}>
                No results found for &ldquo;{trimmedQ}&rdquo;
              </p>
              <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
                Try another spelling or switch filter category.
              </p>
            </div>
          ) : filter === 'all' ? (
            <div className="space-y-7 pb-6">
              {topResult?.mainItem && renderTopResultHero(topResult)}

              {localMatches.length > 0 && (
                <section className="space-y-1.5">
                  <h2 className="text-sm font-bold flex items-center gap-1.5" style={{ color: 'var(--md-primary)' }}>
                    <HardDrive size={14} /> In your offline library
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-1">
                    {localMatches.slice(0, 4).map((s, idx) => renderSongRow(s, idx, localMatches, false, { fromSearch: true }))}
                  </div>
                </section>
              )}

              {sections.map((sec) => {
                const targetFilter = filterForSectionTitle(sec.title);
                const isVideoSection = sec.title === 'Videos' || sec.items.every((it) => it.type === 'video' || it.isVideo);
                const isSongsSection = sec.items.every((it) => it.type === 'song' || it.type === 'episode');
                return (
                  <section key={sec.title} className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-lg font-bold tracking-tight" style={{ color: 'var(--md-primary)' }}>
                        {sec.title}
                      </h2>
                      {targetFilter && (
                        <button
                          type="button"
                          onClick={() => setFilter(targetFilter)}
                          className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-semibold cursor-pointer m3-transition hover:brightness-110"
                          style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface-variant)' }}
                        >
                          See all <ChevronRight size={13} />
                        </button>
                      )}
                    </div>

                    {isVideoSection ? (
                      <HorizontalShelfScroller>
                        {sec.items.map((vid, vIdx) => renderVideoShelfCard(vid, vIdx, sec.items))}
                      </HorizontalShelfScroller>
                    ) : isSongsSection ? (
                      <div className="space-y-0.5">
                        {sec.items.map((s, sIdx) => renderSongRow(s, sIdx, sec.items, false, { fromSearch: true }))}
                      </div>
                    ) : (
                      <div className="space-y-0.5">
                        {sec.items.map((it, cIdx) => (
                          it.type === 'song' || it.type === 'video' || it.type === 'episode'
                            ? renderSongRow(it, cIdx, sec.items.filter((x) => x.videoId), false, { fromSearch: true })
                            : renderCollectionRow(it, cIdx)
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2 pb-8">
              <div className="space-y-0.5">
                {flatItems.map((item, idx) => (
                  item.type === 'song' || item.type === 'video' || item.type === 'episode' || item.videoId
                    ? renderSongRow(item, idx, flatItems.filter((x) => x.videoId), false, { fromSearch: true })
                    : renderCollectionRow(item, idx)
                ))}
              </div>

              {loadMoreError && (
                <div className="py-4 text-center space-y-2">
                  <p className="text-xs text-red-300">{loadMoreError}</p>
                  <button
                    type="button"
                    onClick={loadMoreSearch}
                    className="px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                    style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
                  >
                    Retry
                  </button>
                </div>
              )}

              {loadingMoreSearch && (
                <div className="py-6 flex items-center justify-center">
                  <Loader2 size={22} className="animate-spin" style={{ color: 'var(--md-primary)' }} />
                </div>
              )}

              {searchData.continuation && !loadMoreError && (
                <div ref={loadMoreSentinelRef} className="py-4 flex justify-center">
                  {!loadingMoreSearch && (
                    <button
                      type="button"
                      onClick={loadMoreSearch}
                      className="px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer m3-transition hover:brightness-110"
                      style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface-variant)' }}
                    >
                      Load more
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // EXPLORE PAGE
  // ───────────────────────────────────────────────────────────────────────────
  if (viewMode === 'explore') {
    return (
      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-8">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Compass size={24} style={{ color: 'var(--md-primary)' }} />
            <h1 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--md-on-surface)' }}>
              Explore
            </h1>
          </div>
        </div>

        {loadingExplore ? (
          <div className="flex items-center justify-center py-24">
            <Loader2 size={28} className="animate-spin" style={{ color: 'var(--md-primary)' }} />
          </div>
        ) : exploreState.error ? (
          <div className="rounded-2xl p-5 text-sm bg-red-500/10 text-red-300 border border-red-500/20">
            {exploreState.error}
          </div>
        ) : (
          <div className="space-y-8">
            {exploreState.sections.map((sec, idx) => renderSection(sec, idx))}
          </div>
        )}
      </div>
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // HOME SCREEN (Default Landing Page — Metrolist 1:1 Layout)
  // ───────────────────────────────────────────────────────────────────────────
  return (
    <div className="flex-1 overflow-y-auto px-6 py-5 space-y-8">
      {/* Filter Chips Bar (`ChipShelf` + Explore quick chip) */}
      <div className="flex items-center gap-2 overflow-x-auto scrollbar-none pb-1">
        <button
          type="button"
          onClick={() => loadHome(null)}
          className="px-4 py-1.5 rounded-xl text-xs font-semibold shrink-0 cursor-pointer m3-transition border"
          style={
            !activeChip
              ? {
                  background: 'var(--md-secondary-container)',
                  color: 'var(--md-on-secondary-container)',
                  borderColor: 'transparent',
                }
              : {
                  background: 'var(--md-surface-container-low)',
                  color: 'var(--md-on-surface)',
                  borderColor: 'var(--md-outline-variant)',
                }
          }
        >
          All
        </button>

        {homeData.chips.map((c) => {
          const active = activeChip?.label === c.label;
          return (
            <button
              key={c.label}
              type="button"
              onClick={() => loadHome(active ? null : c)}
              className="px-4 py-1.5 rounded-xl text-xs font-semibold shrink-0 cursor-pointer m3-transition border flex items-center gap-1.5"
              style={
                active
                  ? {
                      background: 'var(--md-secondary-container)',
                      color: 'var(--md-on-secondary-container)',
                      borderColor: 'transparent',
                    }
                  : {
                      background: 'var(--md-surface-container-low)',
                      color: 'var(--md-on-surface)',
                      borderColor: 'var(--md-outline-variant)',
                    }
              }
            >
              {active && <Check size={12} />}
              {c.label}
            </button>
          );
        })}

        <button
          type="button"
          onClick={onNavigateExplore}
          className="px-4 py-1.5 rounded-xl text-xs font-semibold shrink-0 cursor-pointer m3-transition border flex items-center gap-1.5"
          style={{
            background: 'var(--md-surface-container-low)',
            color: 'var(--md-primary)',
            borderColor: 'var(--md-outline-variant)',
          }}
        >
          <Sparkles size={12} /> Charts & Moods
        </button>
      </div>

      {/* Speed Dial (3-row Artwork Grid + Dice Surprise Tile filling full container width) */}
      {showSpeedDialSection && (
        <section className="space-y-3">
          {renderSectionHeader('Speed dial', { onReroll: handleRerollDial })}
          <div
            ref={speedDialGridRef}
            className="grid gap-2.5 pb-1"
            style={{ gridTemplateColumns: `repeat(${dialCols}, minmax(0, 1fr))` }}
          >
            {showSpeedDialSurprise && (
              <button
                type="button"
                onClick={handleSurpriseMe}
                className="relative w-full aspect-square rounded-xl p-3 flex flex-col justify-between text-left overflow-hidden cursor-pointer m3-transition hover:brightness-110 active:scale-95"
                style={{
                  background: `linear-gradient(135deg, var(--md-primary-container), var(--md-tertiary-container))`,
                  color: 'var(--md-on-primary-container)',
                }}
              >
                <Dices size={28} className={rollingDice ? 'animate-spin' : ''} />
                <span className="text-xs font-bold leading-tight">Surprise me</span>
              </button>
            )}

            {speedDialItems.slice(0, Math.max(0, dialCols * 3 - (showSpeedDialSurprise ? 1 : 0))).map((item, idx) => {
              const key = getItemKey(item);
              const thumb = item.thumbnail || item.albumArt || item.thumbnailLarge;
              const isArtist = item.type === 'artist';
              const active = currentTrackId && key === currentTrackId;

              return (
                <div
                  key={`${key}-${idx}`}
                  onClick={() => handleOpenItem(item)}
                  className={`group relative aspect-square overflow-hidden cursor-pointer select-none m3-transition ${
                    isArtist ? 'rounded-full' : 'rounded-xl'
                  }`}
                  style={{ background: 'var(--md-surface-container-highest)' }}
                >
                  {thumb && (
                    <img
                      src={thumb}
                      alt={item.title}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                      loading="lazy"
                      decoding="async"
                    />
                  )}
                  <div
                    className="absolute inset-0 flex flex-col justify-end p-2.5"
                    style={{
                      background: 'linear-gradient(to top, rgba(0,0,0,0.84) 0%, rgba(0,0,0,0.28) 52%, transparent 100%)',
                    }}
                  >
                    <p
                      className="text-[11.5px] font-bold leading-tight line-clamp-2 drop-shadow"
                      style={{ color: active ? 'var(--md-primary)' : '#ffffff' }}
                    >
                      {item.title}
                    </p>
                  </div>
                  {(item.type === 'song' || item.fileUrl) && (
                    <div
                      className={`absolute top-2 right-2 w-7 h-7 rounded-full flex items-center justify-center shadow transition-opacity ${
                        active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                      }`}
                      style={{
                        background: 'var(--md-primary)',
                        color: 'var(--md-on-primary)',
                      }}
                    >
                      {active && isPlaying ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" className="ml-0.5" />}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Offline Forgotten Favorites / Local Quick Picks */}
      {!activeChip && forgottenFavorites.length >= 4 && (
        renderQuickPicksGrid(forgottenFavorites, 'From your library')
      )}

      {/* Live InnerTube Home Feed Shelves */}
      {loadingHome ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="space-y-2">
                {[...Array(4)].map((__, r) => (
                  <div
                    key={r}
                    className="h-14 rounded-xl animate-pulse"
                    style={{ background: 'var(--md-surface-container-high)' }}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      ) : errorMsg && homeData.sections.length === 0 ? (
        <div
          className="rounded-2xl p-6 flex items-center justify-between gap-4 border"
          style={{
            background: 'var(--md-surface-container-high)',
            borderColor: 'var(--md-outline-variant)',
          }}
        >
          <div>
            <p className="text-sm font-semibold" style={{ color: 'var(--md-on-surface)' }}>
              YouTube Music feed unavailable offline
            </p>
            <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
              {errorMsg}
            </p>
          </div>
          <button
            type="button"
            onClick={() => loadHome(activeChip)}
            className="px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
            style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="space-y-8">
          {homeData.sections.map((sec, idx) => renderSection(sec, idx))}
        </div>
      )}
    </div>
  );
}
