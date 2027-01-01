import { useState, useEffect, useRef, useMemo } from 'react';
import {
  ChevronLeft, ChevronRight, Search, X, Minus, Square, Menu,
  ArrowDownCircle, User, RefreshCw, Palette, Moon, Sun, Sparkles, Clock, Check, Users, Cpu,
  ArrowUpLeft, Play, Loader2, ExternalLink, Disc3, Settings,
} from 'lucide-react';
import { isElectron } from '../utils/platform';
import {
  loadSearchHistory,
  addSearchHistoryEntry,
  removeSearchHistoryEntry,
  clearAllSearchHistory,
  loadRecentSearchItems,
  removeRecentSearchItem,
  parseYouTubeSearchLink,
  normalizeSearchText,
  searchLocalLibrary,
} from '../utils/searchUtils';

const suggestionsCache = new Map(); // normalized query -> { queries, recommended }
const MAX_SUGGESTION_CACHE = 30;

function putSuggestionCache(key, value) {
  if (suggestionsCache.has(key)) suggestionsCache.delete(key);
  suggestionsCache.set(key, value);
  while (suggestionsCache.size > MAX_SUGGESTION_CACHE) {
    suggestionsCache.delete(suggestionsCache.keys().next().value);
  }
}

function renderHighlightedMatch(text, query) {
  const cleanQ = String(query || '').trim();
  if (!cleanQ) return text;
  const idx = text.toLowerCase().indexOf(cleanQ.toLowerCase());
  if (idx < 0) return text;
  const before = text.slice(0, idx);
  const match = text.slice(idx, idx + cleanQ.length);
  const after = text.slice(idx + cleanQ.length);
  return (
    <>
      {before}
      <span className="font-bold" style={{ color: 'var(--md-on-surface)' }}>{match}</span>
      {after}
    </>
  );
}

function formatShortDur(sec) {
  if (!sec || Number.isNaN(sec)) return '';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function TitleBar({
  searchQuery,
  onSearchQueryChange,
  onSubmitSearch,
  onOpenSearchItem,
  onOpenSearchHub,
  librarySongs = [],
  downloadedIds,
  suppressEmptyDropdown = false,
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  onToggleRail,
  railExpanded,
  activeDownloadsCount = 0,
  queueList = [],
  onOpenDownloads,
  togetherLive = false,
  remoteGuests = 0,
  onToggleTogetherLive,
  onOpenTogether,
  hasAuth = true,
  onRefreshLogin,
  onLogoutYtm,
  onStartSync,
  isSyncing = false,
  prefs,
  onUpdatePrefs,
  onOpenSettings,
}) {
  const [focused, setFocused] = useState(false);
  const [suggestions, setSuggestions] = useState({ queries: [], recommended: [] });
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [history, setHistory] = useState(loadSearchHistory);
  const [recentItems, setRecentItems] = useState(loadRecentSearchItems);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(-1);
  const [runtimeConfig, setRuntimeConfig] = useState(null);

  useEffect(() => {
    if (!isElectron || !window.api?.runtime?.getConfig) return;
    window.api.runtime.getConfig().then(setRuntimeConfig).catch(() => {});
  }, []);

  const inputRef = useRef(null);
  const searchBoxRef = useRef(null);
  const menuBoxRef = useRef(null);
  const dropdownListRef = useRef(null);
  const suggestTimerRef = useRef(null);
  const suggestReqSeqRef = useRef(0);
  const latestQueryRef = useRef(searchQuery || '');

  useEffect(() => {
    latestQueryRef.current = searchQuery || '';
  }, [searchQuery]);

  // Sync history & recent items whenever search storage mutates from BrowseView or TitleBar
  useEffect(() => {
    const syncStorage = () => {
      setHistory(loadSearchHistory());
      setRecentItems(loadRecentSearchItems());
    };
    window.addEventListener('metrolist:search-storage', syncStorage);
    return () => window.removeEventListener('metrolist:search-storage', syncStorage);
  }, []);

  // Global Ctrl+K / Cmd+K shortcut + Sidebar Search focus event
  useEffect(() => {
    const focusSearchBar = () => {
      if (!inputRef.current) return;
      if (document.activeElement === inputRef.current && !latestQueryRef.current.trim()) {
        setFocused(false);
        inputRef.current.blur();
        return;
      }
      setFocused(true);
      setHistory(loadSearchHistory());
      setRecentItems(loadRecentSearchItems());
      inputRef.current.focus();
      inputRef.current.select();
    };
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        focusSearchBar();
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('metrolist:focus-search', focusSearchBar);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('metrolist:focus-search', focusSearchBar);
    };
  }, []);

  // Click outside to close popovers
  useEffect(() => {
    const onDown = (e) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target)) {
        setFocused(false);
      }
      if (menuBoxRef.current && !menuBoxRef.current.contains(e.target)) {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const fetchSuggestions = (val) => {
    if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);
    const trimmed = String(val || '').trim();
    const norm = trimmed.toLowerCase();
    if (!trimmed || trimmed.length < 2 || parseYouTubeSearchLink(trimmed) || !isElectron || !window.api?.ytm?.suggestions) {
      suggestReqSeqRef.current += 1;
      setLoadingSuggestions(false);
      if (!trimmed) setSuggestions({ queries: [], recommended: [] });
      return;
    }

    const cached = suggestionsCache.get(norm);
    if (cached) {
      setSuggestions(cached);
      setLoadingSuggestions(false);
      return;
    }

    const reqId = ++suggestReqSeqRef.current;
    setLoadingSuggestions(true);
    suggestTimerRef.current = setTimeout(async () => {
      try {
        const res = await window.api.ytm.suggestions(trimmed);
        if (suggestReqSeqRef.current !== reqId) {
          const activeTrim = latestQueryRef.current.trim().toLowerCase();
          if (!activeTrim.startsWith(norm) && !norm.startsWith(activeTrim)) return;
        }
        const normalized = Array.isArray(res)
          ? { queries: res, recommended: [] }
          : {
              queries: Array.isArray(res?.queries) ? res.queries : [],
              recommended: Array.isArray(res?.recommended) ? res.recommended : [],
            };
        putSuggestionCache(norm, normalized);
        if (latestQueryRef.current.trim().toLowerCase() === norm || latestQueryRef.current.trim().toLowerCase().startsWith(norm)) {
          setSuggestions(normalized);
        }
      } catch {
        if (suggestReqSeqRef.current === reqId) {
          setSuggestions({ queries: [], recommended: [] });
        }
      } finally {
        if (suggestReqSeqRef.current === reqId) {
          setLoadingSuggestions(false);
        }
      }
    }, 170);
  };

  const handleInputChange = (e) => {
    const val = e.target.value;
    onSearchQueryChange?.(val);
    setSelectedIdx(-1);
    setFocused(true);
    fetchSuggestions(val);
  };

  const insertSuggestionIntoInput = (text, e) => {
    e?.stopPropagation?.();
    e?.preventDefault?.();
    onSearchQueryChange?.(text);
    setSelectedIdx(-1);
    setFocused(true);
    fetchSuggestions(text);
    requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        const len = text.length;
        try { inputRef.current.setSelectionRange(len, len); } catch { /* ignore */ }
      }
    });
  };

  const commitSearch = (q) => {
    const text = String(q || '').trim();
    if (!text) {
      setFocused(false);
      inputRef.current?.blur();
      onOpenSearchHub?.();
      return;
    }
    const parsedLink = parseYouTubeSearchLink(text);
    if (!parsedLink) {
      const next = addSearchHistoryEntry(text);
      setHistory(next);
      window.dispatchEvent(new Event('metrolist:search-storage'));
    }
    setFocused(false);
    inputRef.current?.blur();
    onSubmitSearch?.(text);
  };

  const openDirectItem = (item) => {
    setFocused(false);
    inputRef.current?.blur();
    onOpenSearchItem?.(item);
  };

  const handleRemoveHistoryItem = (item, e) => {
    e?.stopPropagation?.();
    e?.preventDefault?.();
    const next = removeSearchHistoryEntry(item);
    setHistory(next);
    window.dispatchEvent(new Event('metrolist:search-storage'));
  };

  const handleClearHistory = (e) => {
    e?.stopPropagation?.();
    e?.preventDefault?.();
    clearAllSearchHistory();
    setHistory([]);
    window.dispatchEvent(new Event('metrolist:search-storage'));
  };

  const handleRemoveRecentItem = (item, e) => {
    e?.stopPropagation?.();
    e?.preventDefault?.();
    const next = removeRecentSearchItem(item);
    setRecentItems(next);
    window.dispatchEvent(new Event('metrolist:search-storage'));
  };

  const trimmedQuery = (searchQuery || '').trim();
  const parsedLink = useMemo(() => parseYouTubeSearchLink(trimmedQuery), [trimmedQuery]);

  const querySuggestions = useMemo(() => {
    if (!trimmedQuery || parsedLink) return [];
    const normQ = normalizeSearchText(trimmedQuery);
    const matchingHistory = history
      .filter((h) => {
        const nh = normalizeSearchText(h);
        return nh.includes(normQ) && nh !== normQ;
      })
      .slice(0, 3)
      .map((text) => ({ kind: 'history', text }));

    const remote = (suggestions.queries || [])
      .filter((s) => {
        const ns = normalizeSearchText(s);
        return ns && ns !== normQ && !matchingHistory.some((h) => normalizeSearchText(h.text) === ns);
      })
      .slice(0, 6)
      .map((text) => ({ kind: 'suggestion', text }));

    return [...matchingHistory, ...remote].slice(0, 7);
  }, [trimmedQuery, parsedLink, history, suggestions.queries]);

  const recommendedItems = useMemo(() => {
    if (!trimmedQuery || parsedLink) return [];
    const localHits = searchLocalLibrary(librarySongs, trimmedQuery, 3);
    const remoteHits = (suggestions.recommended || []).slice(0, 5);
    const out = [];
    const seen = new Set();
    for (const item of [...remoteHits, ...localHits]) {
      const id = `${item.type || 'song'}:${item.videoId || item.browseId || item.id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const isOffline = Boolean(item.isOfflineLibrary || (item.videoId && downloadedIds?.has(item.videoId)));
      out.push({ ...item, isOffline });
      if (out.length >= 6) break;
    }
    return out;
  }, [trimmedQuery, parsedLink, suggestions.recommended, librarySongs, downloadedIds]);

  const navRows = useMemo(() => {
    if (parsedLink) return [{ kind: 'link', link: parsedLink }];
    if (trimmedQuery) {
      return [
        ...querySuggestions.map((q) => ({ kind: q.kind, text: q.text })),
        ...recommendedItems.map((item) => ({ kind: 'item', item })),
      ];
    }
    return history.slice(0, 8).map((text) => ({ kind: 'history', text }));
  }, [parsedLink, trimmedQuery, querySuggestions, recommendedItems, history]);

  // Keep keyboard-selected row visible in dropdown scroll area
  useEffect(() => {
    if (selectedIdx < 0 || !dropdownListRef.current) return;
    const target = dropdownListRef.current.querySelector(`[data-search-nav-idx="${selectedIdx}"]`);
    target?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedIdx]);

  const showDropdown = focused && (
    Boolean(parsedLink) ||
    (trimmedQuery
      ? (querySuggestions.length > 0 || recommendedItems.length > 0 || loadingSuggestions)
      : (!suppressEmptyDropdown && (history.length > 0 || recentItems.length > 0)))
  );

  const activeDownloadingItem = queueList.find((q) => q.status === 'downloading');

  return (
    <header
      className="h-12 shrink-0 flex items-center justify-between px-3 gap-3 select-none relative z-40 ns-drag-region"
      style={{ background: 'var(--md-surface-container)' }}
    >
      {/* Left: Rail collapse toggle + Back / Forward history */}
      <div className="flex items-center gap-1.5 min-w-[160px]">
        <button
          type="button"
          onClick={onToggleRail}
          title={railExpanded ? 'Collapse navigation rail' : 'Expand navigation rail'}
          aria-label="Toggle navigation rail"
          className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/[0.08] m3-transition cursor-pointer"
          style={{ color: 'var(--md-on-surface-variant)' }}
        >
          <Menu size={18} />
        </button>

        <div className="flex items-center gap-0.5 ml-0.5">
          <button
            type="button"
            onClick={onGoBack}
            disabled={!canGoBack}
            title="Back"
            aria-label="Go back"
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/[0.08] disabled:opacity-30 disabled:pointer-events-none m3-transition cursor-pointer"
            style={{ color: 'var(--md-on-surface)' }}
          >
            <ChevronLeft size={18} />
          </button>
          <button
            type="button"
            onClick={onGoForward}
            disabled={!canGoForward}
            title="Forward"
            aria-label="Go forward"
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/[0.08] disabled:opacity-30 disabled:pointer-events-none m3-transition cursor-pointer"
            style={{ color: 'var(--md-on-surface)' }}
          >
            <ChevronRight size={18} />
          </button>
        </div>
      </div>

      {/* Center: M3ExpressiveSearchBar matching Metrolist TopBar.kt + FloatingSearchOverlay.kt */}
      <div className="flex-1 flex justify-center relative">
        <div
          ref={searchBoxRef}
          className={`relative w-full transition-all duration-300 ease-out ns-no-drag ${
            focused ? 'max-w-[560px]' : 'max-w-[440px]'
          }`}
        >
          <div
            className="h-9 rounded-full flex items-center px-3.5 gap-2.5 m3-transition border"
            style={{
              background: 'var(--md-surface-container-high)',
              borderColor: focused ? 'var(--md-primary)' : 'transparent',
            }}
          >
            {loadingSuggestions ? (
              <Loader2 size={16} className="shrink-0 animate-spin" style={{ color: 'var(--md-primary)' }} />
            ) : (
              <Search
                size={16}
                className="shrink-0 m3-transition"
                style={{ color: focused ? 'var(--md-primary)' : 'var(--md-on-surface-variant)' }}
              />
            )}
            <input
              ref={inputRef}
              type="text"
              value={searchQuery || ''}
              onFocus={() => {
                setFocused(true);
                setHistory(loadSearchHistory());
                setRecentItems(loadRecentSearchItems());
              }}
              onChange={handleInputChange}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' && navRows.length > 0) {
                  e.preventDefault();
                  setSelectedIdx((i) => Math.min(navRows.length - 1, i + 1));
                } else if (e.key === 'ArrowUp' && navRows.length > 0) {
                  e.preventDefault();
                  setSelectedIdx((i) => Math.max(-1, i - 1));
                } else if (e.key === 'ArrowRight' && selectedIdx >= 0) {
                  const row = navRows[selectedIdx];
                  if (row && (row.kind === 'history' || row.kind === 'suggestion')) {
                    e.preventDefault();
                    insertSuggestionIntoInput(row.text);
                  }
                } else if (e.key === 'Delete' && selectedIdx >= 0) {
                  const row = navRows[selectedIdx];
                  if (row?.kind === 'history') {
                    e.preventDefault();
                    handleRemoveHistoryItem(row.text);
                    setSelectedIdx((i) => Math.max(-1, i - 1));
                  }
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  const chosen = selectedIdx >= 0 ? navRows[selectedIdx] : null;
                  if (chosen?.kind === 'item') {
                    openDirectItem(chosen.item);
                  } else if (chosen?.kind === 'history' || chosen?.kind === 'suggestion') {
                    commitSearch(chosen.text);
                  } else {
                    commitSearch(searchQuery);
                  }
                } else if (e.key === 'Escape') {
                  setFocused(false);
                  setSelectedIdx(-1);
                  inputRef.current?.blur();
                }
              }}
              placeholder="Search songs, artists, albums, or paste link..."
              aria-label="Search music"
              className="flex-1 bg-transparent text-[13px] outline-none min-w-0"
              style={{ color: 'var(--md-on-surface)' }}
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  onSearchQueryChange?.('');
                  setSuggestions({ queries: [], recommended: [] });
                  setSelectedIdx(-1);
                  setFocused(true);
                  inputRef.current?.focus();
                }}
                className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-white/10 cursor-pointer shrink-0"
                style={{ color: 'var(--md-on-surface-variant)' }}
              >
                <X size={14} />
              </button>
            ) : (
              <span
                className="px-1.5 py-0.5 rounded-md text-[10px] font-medium shrink-0"
                style={{
                  background: 'var(--md-surface-container-highest)',
                  color: 'var(--md-on-surface-variant)',
                }}
              >
                Ctrl+K
              </span>
            )}
          </div>

          {/* Rich Search Suggestions, Recommended Hits & History Dropdown */}
          {showDropdown && (
            <div
              className="absolute left-0 right-0 top-11 rounded-2xl shadow-2xl border z-50 overflow-hidden"
              style={{
                background: 'var(--md-surface-container-high)',
                borderColor: 'var(--md-outline-variant)',
              }}
            >
              <div ref={dropdownListRef} className="max-h-[min(460px,68vh)] overflow-y-auto py-2">
                {parsedLink && (
                  <div className="px-2 py-1">
                    <div
                      data-search-nav-idx={0}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        commitSearch(trimmedQuery);
                      }}
                      className="flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer m3-transition"
                      style={{
                        background: selectedIdx === 0 ? 'var(--md-primary-container)' : 'var(--md-surface-container)',
                        color: selectedIdx === 0 ? 'var(--md-on-primary-container)' : 'var(--md-on-surface)',
                      }}
                    >
                      <ExternalLink size={16} style={{ color: 'var(--md-primary)' }} />
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-semibold truncate">{parsedLink.label}</p>
                        <p className="text-[11px] truncate opacity-75">{trimmedQuery}</p>
                      </div>
                      <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-white/10">
                        Enter
                      </span>
                    </div>
                  </div>
                )}

                {!trimmedQuery && recentItems.length > 0 && (
                  <div className="px-3.5 pt-1 pb-2 border-b border-white/[0.06] mb-1">
                    <p className="text-[11px] font-bold uppercase tracking-wider mb-2" style={{ color: 'var(--md-primary)' }}>
                      Recent from searches
                    </p>
                    <div className="flex gap-2.5 overflow-x-auto scrollbar-none pb-1">
                      {recentItems.slice(0, 8).map((item, rIdx) => {
                        const isArtist = item.type === 'artist';
                        const isVideo = item.type === 'video' || item.isVideo;
                        return (
                          <div
                            key={`${item.type}-${item.id}-${rIdx}`}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              openDirectItem(item);
                            }}
                            className="group relative w-[76px] shrink-0 cursor-pointer"
                          >
                            <div
                              className={`relative mx-auto overflow-hidden mb-1 ${
                                isArtist
                                  ? 'w-14 h-14 rounded-full'
                                  : isVideo
                                    ? 'w-[76px] h-11 rounded-lg mt-3'
                                    : 'w-14 h-14 rounded-xl'
                              }`}
                              style={{ background: 'var(--md-surface-container-highest)' }}
                            >
                              {item.thumbnail ? (
                                <img
                                  src={item.thumbnail}
                                  alt={item.title}
                                  referrerPolicy="no-referrer"
                                  decoding="async"
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center opacity-50">
                                  <Disc3 size={20} />
                                </div>
                              )}
                              <button
                                type="button"
                                aria-label={`Remove ${item.title}`}
                                onMouseDown={(e) => handleRemoveRecentItem(item, e)}
                                className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/70 text-white opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity cursor-pointer"
                              >
                                <X size={10} />
                              </button>
                            </div>
                            <p className={`text-[11px] font-medium truncate ${isArtist ? 'text-center' : ''}`} style={{ color: 'var(--md-on-surface)' }}>
                              {item.title}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {!trimmedQuery && history.length > 0 && (
                  <div className="px-2">
                    <div className="flex items-center justify-between px-2 py-1">
                      <span className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--md-on-surface-variant)' }}>
                        Recent searches
                      </span>
                      <button
                        type="button"
                        onMouseDown={handleClearHistory}
                        className="text-[11px] font-semibold hover:underline cursor-pointer"
                        style={{ color: 'var(--md-primary)' }}
                      >
                        Clear all
                      </button>
                    </div>
                    {history.slice(0, 8).map((entry, idx) => (
                      <div
                        key={`hist-${entry}`}
                        data-search-nav-idx={idx}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          commitSearch(entry);
                        }}
                        className="group flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[13px] cursor-pointer m3-transition hover:bg-white/[0.05]"
                        style={{
                          background: idx === selectedIdx ? 'var(--md-primary-container)' : undefined,
                          color: idx === selectedIdx ? 'var(--md-on-primary-container)' : 'var(--md-on-surface)',
                        }}
                      >
                        <Clock size={14} className="shrink-0 opacity-70" />
                        <span className="flex-1 truncate">{entry}</span>
                        <button
                          type="button"
                          title="Insert into search box"
                          aria-label={`Insert ${entry}`}
                          onMouseDown={(e) => insertSuggestionIntoInput(entry, e)}
                          className="p-1 rounded-full hover:bg-white/10 opacity-60 hover:opacity-100 cursor-pointer"
                        >
                          <ArrowUpLeft size={14} />
                        </button>
                        <button
                          type="button"
                          title="Remove from history"
                          aria-label="Remove search history item"
                          onMouseDown={(e) => handleRemoveHistoryItem(entry, e)}
                          className="p-1 rounded-full hover:bg-white/10 opacity-60 hover:opacity-100 cursor-pointer"
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {trimmedQuery && !parsedLink && querySuggestions.length > 0 && (
                  <div className="px-2">
                    {querySuggestions.map((entry, idx) => (
                      <div
                        key={`${entry.kind}-${entry.text}`}
                        data-search-nav-idx={idx}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          commitSearch(entry.text);
                        }}
                        className="group flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[13px] cursor-pointer m3-transition hover:bg-white/[0.05]"
                        style={{
                          background: idx === selectedIdx ? 'var(--md-primary-container)' : undefined,
                          color: idx === selectedIdx ? 'var(--md-on-primary-container)' : 'var(--md-on-surface-variant)',
                        }}
                      >
                        {entry.kind === 'history' ? (
                          <Clock size={14} className="shrink-0 opacity-75" />
                        ) : (
                          <Search size={14} className="shrink-0 opacity-75" />
                        )}
                        <span className="flex-1 truncate">
                          {renderHighlightedMatch(entry.text, trimmedQuery)}
                        </span>
                        <button
                          type="button"
                          title="Fill search box"
                          aria-label={`Fill ${entry.text}`}
                          onMouseDown={(e) => insertSuggestionIntoInput(entry.text, e)}
                          className="p-1 rounded-full hover:bg-white/10 opacity-60 hover:opacity-100 cursor-pointer"
                        >
                          <ArrowUpLeft size={14} />
                        </button>
                        {entry.kind === 'history' && (
                          <button
                            type="button"
                            aria-label="Remove search history item"
                            onMouseDown={(e) => handleRemoveHistoryItem(entry.text, e)}
                            className="p-1 rounded-full hover:bg-white/10 opacity-60 hover:opacity-100 cursor-pointer"
                          >
                            <X size={13} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {trimmedQuery && !parsedLink && recommendedItems.length > 0 && (
                  <div className="px-2 pt-1.5 mt-1 border-t border-white/[0.06]">
                    <p className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider" style={{ color: 'var(--md-primary)' }}>
                      Top matches
                    </p>
                    {recommendedItems.map((item, itemIdx) => {
                      const navIdx = querySuggestions.length + itemIdx;
                      const isActive = navIdx === selectedIdx;
                      const isArtist = item.type === 'artist';
                      const isVideo = item.type === 'video' || item.isVideo;
                      const isPlayable = item.type === 'song' || item.type === 'video' || item.type === 'episode';
                      const metaLine = [
                        item.isOffline ? 'In Library' : (item.type === 'artist' ? 'Artist' : item.type === 'album' ? 'Album' : item.type === 'playlist' ? 'Playlist' : isVideo ? 'Video' : 'Song'),
                        item.artist || item.audienceText || item.subtitle || '',
                        item.duration > 0 ? formatShortDur(item.duration) : '',
                      ].filter(Boolean).join(' · ');
                      return (
                        <div
                          key={`rec-${item.type}-${item.id}-${itemIdx}`}
                          data-search-nav-idx={navIdx}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            openDirectItem(item);
                          }}
                          className="group flex items-center gap-3 px-2.5 py-2 rounded-xl cursor-pointer m3-transition hover:bg-white/[0.05]"
                          style={{
                            background: isActive ? 'var(--md-primary-container)' : undefined,
                            color: isActive ? 'var(--md-on-primary-container)' : 'var(--md-on-surface)',
                          }}
                        >
                          <div
                            className={`relative shrink-0 overflow-hidden ${
                              isArtist
                                ? 'w-10 h-10 rounded-full'
                                : isVideo
                                  ? 'w-14 h-9 rounded-lg'
                                  : 'w-10 h-10 rounded-lg'
                            }`}
                            style={{ background: 'var(--md-surface-container-highest)' }}
                          >
                            {item.thumbnail ? (
                              <img
                                src={item.thumbnail}
                                alt={item.title}
                                referrerPolicy="no-referrer"
                                decoding="async"
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center opacity-50">
                                <Disc3 size={16} />
                              </div>
                            )}
                            {isPlayable && (
                              <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                                <Play size={14} fill="white" className="text-white ml-0.5" />
                              </div>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <p className="text-[13px] font-semibold truncate">{item.title}</p>
                              {item.explicit && (
                                <span className="shrink-0 px-1 py-0 text-[9px] font-bold rounded bg-white/15 text-white/80">
                                  E
                                </span>
                              )}
                              {item.isOffline && (
                                <span className="shrink-0 px-1.5 py-0.5 text-[9px] font-bold rounded-full bg-emerald-500/20 text-emerald-300">
                                  Offline
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] truncate opacity-75">{metaLine}</p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {trimmedQuery && !parsedLink && (
                  <div
                    onMouseDown={(e) => {
                      e.preventDefault();
                      commitSearch(trimmedQuery);
                    }}
                    className="mx-2 mt-1.5 px-3 py-2 rounded-xl flex items-center justify-between text-xs cursor-pointer hover:bg-white/[0.06] border-t border-white/[0.06]"
                    style={{ color: 'var(--md-primary)' }}
                  >
                    <span className="font-semibold truncate">
                      See all results for &ldquo;{trimmedQuery}&rdquo;
                    </span>
                    <span className="text-[10px] opacity-70 shrink-0 ml-2">
                      Enter ↵
                    </span>
                  </div>
                )}
              </div>

              <div
                className="px-3.5 py-1.5 text-[10px] flex items-center justify-between border-t border-white/[0.06]"
                style={{ background: 'var(--md-surface-container)', color: 'var(--md-on-surface-variant)' }}
              >
                <span>↑↓ Navigate · → Fill · Enter Open · Esc Close</span>
                {history.length > 0 && !trimmedQuery && <span>Del Remove item</span>}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Right: Expressive Together Pill + Download Pill + Account & Theme Menu + Window Controls */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => onToggleTogetherLive?.()}
          onDoubleClick={() => onOpenTogether?.()}
          title={
            togetherLive
              ? 'Together Broadcast ON — all playback syncs with guests (click to pause sharing)'
              : 'Together Broadcast OFF — click to share your playback live with guests'
          }
          className="h-8 px-3 rounded-full flex items-center gap-1.5 text-xs font-semibold cursor-pointer m3-transition"
          style={{
            background: togetherLive ? 'var(--md-secondary-container)' : 'var(--md-surface-container-high)',
            color: togetherLive ? 'var(--md-on-secondary-container)' : 'var(--md-on-surface-variant)',
          }}
        >
          <span className={`w-1.5 h-1.5 rounded-full ${togetherLive ? 'bg-emerald-400 animate-pulse' : 'bg-white/25'}`} />
          <Users size={13} />
          <span className="hidden xl:inline">
            {remoteGuests > 0 ? `Together · ${remoteGuests}` : togetherLive ? 'Together Live' : 'Together Off'}
          </span>
        </button>

        {activeDownloadsCount > 0 && (
          <button
            type="button"
            onClick={onOpenDownloads}
            title="View active downloads"
            className="h-8 px-3 rounded-full flex items-center gap-1.5 text-xs font-semibold cursor-pointer m3-transition"
            style={{
              background: 'var(--md-primary-container)',
              color: 'var(--md-on-primary-container)',
            }}
          >
            <ArrowDownCircle size={14} className="animate-pulse" />
            <span className="tabular-nums">
              {activeDownloadingItem
                ? `${Math.round(activeDownloadingItem.progress || 0)}% (${activeDownloadsCount})`
                : `${activeDownloadsCount} queued`}
            </span>
          </button>
        )}

        {/* Quick Settings Button */}
        {onOpenSettings && (
          <button
            type="button"
            onClick={() => onOpenSettings('appearance')}
            title="Settings (Ctrl+,)"
            aria-label="Open settings"
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/[0.08] cursor-pointer m3-transition"
            style={{ color: 'var(--md-on-surface-variant)' }}
          >
            <Settings size={17} />
          </button>
        )}

        {/* Account & Appearance Menu */}
        <div ref={menuBoxRef} className="relative">
          <button
            type="button"
            onClick={() => setAccountMenuOpen((v) => !v)}
            title="Account & Appearance"
            aria-label="Account and settings menu"
            className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer m3-transition"
            style={{
              background: accountMenuOpen ? 'var(--md-primary-container)' : 'transparent',
              color: accountMenuOpen ? 'var(--md-on-primary-container)' : 'var(--md-on-surface-variant)',
            }}
          >
            <User size={18} />
          </button>

          {accountMenuOpen && (
            <div
              className="absolute right-0 top-10 w-72 rounded-3xl p-3 shadow-2xl border z-50 space-y-2.5 ns-no-drag"
              style={{
                background: 'var(--md-surface-container-high)',
                borderColor: 'var(--md-outline-variant)',
                color: 'var(--md-on-surface)',
              }}
            >
              {/* YouTube Music Session Card */}
              <div
                className="rounded-2xl p-3 space-y-2"
                style={{ background: 'var(--md-surface-container)' }}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div
                      className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold"
                      style={{
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }}
                    >
                      YTM
                    </div>
                    <div>
                      <p className="text-xs font-bold leading-tight">YouTube Music</p>
                      <p className="text-[11px]" style={{ color: 'var(--md-on-surface-variant)' }}>
                        {hasAuth ? 'Logged in · External browser' : 'Guest mode · Optional login'}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`w-2 h-2 rounded-full ${hasAuth ? 'bg-emerald-400' : 'bg-amber-400'}`}
                  />
                </div>
                <div className="flex gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => { setAccountMenuOpen(false); onRefreshLogin?.(); }}
                    className="flex-1 py-1.5 px-2.5 rounded-xl text-[11px] font-semibold cursor-pointer m3-transition hover:brightness-110"
                    style={{
                      background: 'var(--md-surface-container-highest)',
                      color: 'var(--md-on-surface)',
                    }}
                  >
                    {hasAuth ? 'Switch' : 'Login'}
                  </button>
                  {hasAuth && onLogoutYtm && (
                    <button
                      type="button"
                      title="Log out and clear saved YouTube Music cookies"
                      onClick={() => { setAccountMenuOpen(false); onLogoutYtm(); }}
                      className="py-1.5 px-2.5 rounded-xl text-[11px] font-semibold cursor-pointer m3-transition hover:brightness-110"
                      style={{
                        background: 'rgba(239, 68, 68, 0.14)',
                        color: '#fca5a5',
                      }}
                    >
                      Log Out
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => { setAccountMenuOpen(false); onStartSync?.(); }}
                    disabled={isSyncing}
                    className="flex-1 py-1.5 px-2.5 rounded-xl text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer m3-transition disabled:opacity-50"
                    style={{
                      background: 'var(--md-primary)',
                      color: 'var(--md-on-primary)',
                    }}
                  >
                    <RefreshCw size={11} className={isSyncing ? 'animate-spin' : ''} />
                    {isSyncing ? 'Syncing' : 'Sync Liked'}
                  </button>
                </div>
              </div>

              {/* Material 3 Appearance Settings matching Metrolist AppearanceSettings */}
              <div
                className="rounded-2xl p-2 space-y-1"
                style={{ background: 'var(--md-surface-container)' }}
              >
                <p
                  className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--md-on-surface-variant)' }}
                >
                  Appearance
                </p>

                <button
                  type="button"
                  onClick={() => onUpdatePrefs?.({ themeMode: prefs.themeMode === 'dark' ? 'light' : 'dark' })}
                  className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs hover:bg-white/[0.06] cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    {prefs?.themeMode === 'light' ? <Sun size={14} /> : <Moon size={14} />}
                    Theme Mode
                  </span>
                  <span className="text-[11px] font-semibold capitalize" style={{ color: 'var(--md-primary)' }}>
                    {prefs?.themeMode || 'dark'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => onUpdatePrefs?.({ dynamicColors: !prefs?.dynamicColors })}
                  className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs hover:bg-white/[0.06] cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <Palette size={14} /> Dynamic Artwork Colors
                  </span>
                  <span className="text-[11px] font-semibold" style={{ color: 'var(--md-primary)' }}>
                    {prefs?.dynamicColors ? <Check size={14} /> : 'Off'}
                  </span>
                </button>

                {prefs?.themeMode !== 'light' && (
                  <button
                    type="button"
                    onClick={() => onUpdatePrefs?.({ pureBlack: !prefs?.pureBlack })}
                    className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs hover:bg-white/[0.06] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <Sparkles size={14} /> Pure Black AMOLED
                    </span>
                    <span className="text-[11px] font-semibold" style={{ color: 'var(--md-primary)' }}>
                      {prefs?.pureBlack ? <Check size={14} /> : 'Off'}
                    </span>
                  </button>
                )}

                <div className="px-2.5 pt-1.5 pb-1">
                  <p className="text-[11px] mb-1.5" style={{ color: 'var(--md-on-surface-variant)' }}>
                    Player Background
                  </p>
                  <div className="grid grid-cols-2 gap-1">
                    {[
                      { id: 'gradient', label: 'Gradient' },
                      { id: 'animated_gradient', label: 'Motion' },
                      { id: 'blurred_artwork', label: 'Blur Art' },
                      { id: 'solid', label: 'Solid' },
                    ].map((st) => {
                      const active = prefs?.playerBackgroundStyle === st.id;
                      return (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => onUpdatePrefs?.({ playerBackgroundStyle: st.id })}
                          className="py-1 px-2 rounded-lg text-[11px] font-medium cursor-pointer m3-transition"
                          style={{
                            background: active ? 'var(--md-primary-container)' : 'var(--md-surface-container-high)',
                            color: active ? 'var(--md-on-primary-container)' : 'var(--md-on-surface-variant)',
                          }}
                        >
                          {st.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {isElectron && window.api?.runtime?.setGraphicsMode && (
                  <div className="px-2.5 pt-2 pb-1 border-t border-white/[0.06] mt-1">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--md-on-surface-variant)' }}>
                        <Cpu size={12} /> Graphics Mode
                      </span>
                      <span className="text-[10px] opacity-65">Relaunches app</span>
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      {[
                        { id: 'software', label: 'Universal Low-RAM' },
                        { id: 'gpu', label: 'Hardware GPU' },
                      ].map((modeOpt) => {
                        const active = (runtimeConfig?.effectiveMode || 'software') === modeOpt.id;
                        return (
                          <button
                            key={modeOpt.id}
                            type="button"
                            onClick={() => {
                              if (active && !runtimeConfig?.envOverride) return;
                              window.api.runtime.setGraphicsMode(modeOpt.id, true);
                            }}
                            className="py-1 px-2 rounded-lg text-[11px] font-medium cursor-pointer m3-transition"
                            style={{
                              background: active ? 'var(--md-primary-container)' : 'var(--md-surface-container-high)',
                              color: active ? 'var(--md-on-primary-container)' : 'var(--md-on-surface-variant)',
                            }}
                          >
                            {modeOpt.label}
                          </button>
                        );
                      })}
                    </div>
                    {runtimeConfig?.autoFallbackFromGpu && (
                      <p className="text-[10px] text-amber-300 mt-1">Auto-switched to Universal CPU after GPU error.</p>
                    )}
                  </div>
                )}

                {onOpenSettings && (
                  <button
                    type="button"
                    onClick={() => { setAccountMenuOpen(false); onOpenSettings('appearance'); }}
                    className="w-full mt-1 flex items-center justify-between px-2.5 py-2 rounded-xl text-xs font-semibold hover:brightness-110 cursor-pointer m3-transition"
                    style={{
                      background: 'var(--md-primary-container)',
                      color: 'var(--md-on-primary-container)',
                    }}
                  >
                    <span className="flex items-center gap-2">
                      <Settings size={14} /> All Settings (Audio, Discord, Keys)
                    </span>
                    <ChevronRight size={13} />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Native Frameless Window Controls (Windows) */}
        <div className="flex items-center gap-0.5 ml-1 pl-1.5 border-l border-white/[0.08] ns-no-drag">
          <button
            type="button"
            onClick={() => window.api?.windowControl?.('minimize')}
            aria-label="Minimize window"
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"
            style={{ color: 'var(--md-on-surface-variant)' }}
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            onClick={() => window.api?.windowControl?.('maximize')}
            aria-label="Maximize or restore window"
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/[0.08] cursor-pointer"
            style={{ color: 'var(--md-on-surface-variant)' }}
          >
            <Square size={11} />
          </button>
          <button
            type="button"
            onClick={() => window.api?.windowControl?.('close')}
            aria-label="Close window"
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-red-600 hover:text-white cursor-pointer"
            style={{ color: 'var(--md-on-surface-variant)' }}
          >
            <X size={14} />
          </button>
        </div>
      </div>
    </header>
  );
}
