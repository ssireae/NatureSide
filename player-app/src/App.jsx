import { useState, useEffect, useMemo, useCallback, useRef, lazy, Suspense, Component } from 'react';
import './index.css';
import TitleBar from './components/TitleBar';
import Sidebar from './components/Sidebar';
import PlayerBar from './components/PlayerBar';
import DownloadProgress from './components/DownloadProgress';
import BrowseView from './components/BrowseView';
import { QueueDrawer, LyricsDrawer } from './components/SideDrawers';
import { useAudio } from './hooks/useAudio';
import { useSongs } from './hooks/useSongs';
import { useDownloader } from './hooks/useDownloader';
import { useJamHost } from './hooks/useJamHost';
import { isElectron, getServerUrl } from './utils/platform';
import {
  recordRecentSearchItem,
  parseYouTubeSearchLink,
} from './utils/searchUtils';
import {
  DEFAULT_SEED_RGB,
  DEFAULT_PREFS,
  buildMaterial3Theme,
  extractSeedFromImage,
  applyCssTheme,
  loadMetrolistPrefs,
  saveMetrolistPrefs,
} from './utils/colorTheme';
import { COMMUNITY_CONFIG, loadFeedbackState, saveFeedbackState } from './config/community';
import { Wifi, Library, History, Search, Radio, ArrowUpRight } from 'lucide-react';

const SongGrid = lazy(() => import('./components/SongGrid'));
const DownloadManagerView = lazy(() => import('./components/DownloadManagerView'));
const TogetherView = lazy(() => import('./components/TogetherView'));
const StatsView = lazy(() => import('./components/StatsView'));
const NowPlayingOverlay = lazy(() => import('./components/NowPlayingOverlay'));
const SettingsOverlay = lazy(() => import('./components/SettingsOverlay'));
const PlaylistPickerModal = lazy(() => import('./components/PlaylistPickerModal'));
const ConnectYTMModal = lazy(() => import('./components/ConnectYTMModal'));
const SupportModal = lazy(() => import('./components/SupportModal'));
const FeedbackPromptModal = lazy(() => import('./components/FeedbackPromptModal'));
const ActiveLyricsCaption = lazy(() => import('./components/LyricsPanel').then(module => ({
  default: module.ActiveLyricsCaption,
})));

// Keep heavy Web-only modules lazy so Desktop Electron never bundles/mounts Three.js/framer-motion WebGL effects
const JamSessionView = lazy(() => import('./components/JamSessionView'));
const MobileConnect = lazy(() => import('./components/MobileConnect'));
const AmbientFluidCanvas = lazy(() => import('./components/AmbientFluidCanvas'));
const LusionCursor = lazy(() => import('./components/LusionCursor'));

class ViewErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidUpdate(prevProps) {
    if (prevProps.viewKey !== this.props.viewKey && this.state.error) {
      this.setState({ error: null });
    }
  }
  render() {
    if (this.state.error) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
          <p className="text-sm font-semibold" style={{ color: 'var(--md-on-surface)' }}>
            This view hit an unexpected error or needs a refresh.
          </p>
          <p className="text-xs max-w-md opacity-70" style={{ color: 'var(--md-on-surface-variant)' }}>
            {this.state.error?.message || 'Unknown view error'}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
            style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
          >
            Reload App
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const INITIAL_ROUTE = isElectron ? { view: 'home', detail: null } : { view: 'jam', detail: null };

export default function App() {
  const [prefs, setPrefs] = useState(loadMetrolistPrefs);
  const [seedRgb, setSeedRgb] = useState(DEFAULT_SEED_RGB);
  const [playlists, setPlaylists] = useState([]);
  const [likedSongs, setLikedSongs] = useState([]);
  const [playlistPickerSong, setPlaylistPickerSong] = useState(null);
  const [miniPlayerOpen, setMiniPlayerOpen] = useState(false);
  const [miniLyricText, setMiniLyricText] = useState('');
  const initMinimizeTrayRef = useRef(Boolean(prefs.minimizeToTray));
  const prevVolumeRef = useRef(1);
  const appShellRef = useRef(null);
  const appShellAnimRef = useRef(null);

  const {
    librarySongs,
    recentSongs,
    allSongs,
    loading,
    loadSongs,
    deleteSong,
    keepSong,
    searchQuery,
    setSearchQuery,
    incrementSongPlayTime,
  } = useSongs();

  const audio = useAudio(incrementSongPlayTime, prefs);
  const downloader = useDownloader(loadSongs);

  const localSongsById = useMemo(() => {
    const map = new Map();
    for (const s of allSongs) {
      if (s.id) map.set(s.id, s);
    }
    return map;
  }, [allSongs]);

  const downloadedIds = useMemo(() => new Set(localSongsById.keys()), [localSongsById]);

  const likedIds = useMemo(() => {
    const set = new Set();
    for (const s of librarySongs) {
      if (s.source === 'liked') {
        if (s.id) set.add(s.id);
        if (s.videoId) set.add(s.videoId);
      }
    }
    for (const s of likedSongs) {
      const k = s.videoId || s.id;
      if (k) set.add(k);
    }
    return set;
  }, [librarySongs, likedSongs]);

  const mergedLibrarySongs = useMemo(() => {
    const seen = new Set(librarySongs.map((s) => s.videoId || s.id).filter(Boolean));
    const extraLiked = likedSongs
      .filter((s) => {
        const k = s.videoId || s.id;
        return k && !seen.has(k);
      })
      .map((s) => ({ ...s, source: 'liked' }));
    return extraLiked.length ? [...extraLiked, ...librarySongs] : librarySongs;
  }, [librarySongs, likedSongs]);

  const hydrateLocalSong = useCallback((song) => {
    if (!song || song.fileUrl) return song;
    const local = localSongsById.get(song.videoId || song.id);
    if (!local?.fileUrl) return song;
    return {
      ...song,
      fileUrl: local.fileUrl,
      fileName: local.fileName || song.fileName,
      duration: song.duration || local.duration,
      albumArt: song.albumArt || song.thumbnailLarge || song.thumbnail || local.albumArt,
    };
  }, [localSongsById]);

  useEffect(() => {
    audio.setPlaybackHelpers({
      getFallbackTracks: () => (librarySongs.length ? librarySongs : allSongs),
      hydrateSong: hydrateLocalSong,
    });
  }, [audio, librarySongs, allSongs, hydrateLocalSong]);

  const remoteTrackIdRef = useRef(null);
  const handlePlayedTrackIdRef = useRef(null);
  const autoSyncedQueueIdRef = useRef(null);
  const refreshPlaylistsRef = useRef(null);

  const handleRemotePlaylistsUpdated = useCallback(async ({ action, playlistId, playlists: nextRoomPls } = {}) => {
    if (!isElectron || !window.api?.playlists) return;
    try {
      if (action === 'delete' && playlistId) {
        await window.api.playlists.delete(playlistId);
      } else if (Array.isArray(nextRoomPls)) {
        for (const pl of nextRoomPls) {
          if (pl?.id && window.api.playlists.upsertShared) {
            await window.api.playlists.upsertShared(pl);
          }
        }
      }
      await refreshPlaylistsRef.current?.();
    } catch { /* ignore */ }
  }, []);

  const handleRemoteTrack = useCallback((track, nextQueue, shouldPlay, startTime) => {
    const hydratedTrack = hydrateLocalSong(track);
    const hydratedQueue = (nextQueue || []).map(hydrateLocalSong);
    remoteTrackIdRef.current = hydratedTrack?.videoId || hydratedTrack?.id || null;
    audio.loadAndPlay(hydratedTrack, 0, hydratedQueue, {
      autoPlay: shouldPlay,
      startTime,
      skipAutoRadio: hydratedQueue.length > 1,
      skipLegacySync: true,
    });
  }, [audio, hydrateLocalSong]);

  const handleRemotePlayPause = useCallback((shouldPlay) => {
    if (shouldPlay) audio.resumePlayback();
    else audio.pausePlayback();
  }, [audio]);

  const handleRemoteSeek = useCallback((sec) => {
    audio.seek(sec);
  }, [audio]);

  const handleRemoteQueue = useCallback((upcoming) => {
    const cur = audio.currentSong;
    if (cur) audio.replaceQueue([cur, ...(upcoming || [])], 0);
  }, [audio]);

  const jamHostRef = useRef(null);
  const handleRemoteAddToQueue = useCallback((song, playNext = false) => {
    const hydrated = hydrateLocalSong(song);
    if (!audio.currentSong) {
      audio.loadAndPlay(hydrated, 0, [hydrated]);
      jamHostRef.current?.syncHostTrack(hydrated, []);
      return;
    }
    if (playNext && audio.playNextInQueue) {
      audio.playNextInQueue(hydrated);
    } else {
      audio.addToQueue(hydrated);
    }
    jamHostRef.current?.addToTogetherQueue(hydrated);
  }, [audio, hydrateLocalSong]);

  const jamHost = useJamHost({
    currentSong: audio.currentSong,
    isPlaying: audio.isPlaying,
    isLoadingStream: audio.isLoadingStream,
    duration: audio.duration,
    volume: audio.volume,
    getCurrentTime: audio.getCurrentTime,
    onRemoteTrack: handleRemoteTrack,
    onRemotePlayPause: handleRemotePlayPause,
    onRemoteSeek: handleRemoteSeek,
    onRemoteQueue: handleRemoteQueue,
    onRemoteVolume: audio.changeVolume,
    onRemoteAddToQueue: handleRemoteAddToQueue,
    onRemotePlaylistsUpdated: handleRemotePlaylistsUpdated,
  });
  useEffect(() => {
    jamHostRef.current = jamHost;
  }, [jamHost]);

  useEffect(() => {
    if (!isElectron) return;
    audio.setTrackEndedHandler(() => jamHost.notifyTrackEnded());
  }, [audio, jamHost]);

  // If Auto-Radio / PlayNext changed the Desktop track locally while Together is ON (Host), keep room synced
  useEffect(() => {
    if (!isElectron || !jamHost.togetherLive || jamHost.isRelayGuest || !audio.currentSong) return;
    if (jamHost.shouldSuppressAutoSync?.()) return;
    const activeId = audio.currentSong.videoId || audio.currentSong.id;
    if (!activeId) return;
    if (remoteTrackIdRef.current === activeId) {
      remoteTrackIdRef.current = null;
      return;
    }
    if (handlePlayedTrackIdRef.current === activeId) {
      handlePlayedTrackIdRef.current = null;
      return;
    }
    if (jamHost.jamState.videoId !== activeId) {
      autoSyncedQueueIdRef.current = null;
      const upcoming = audio.currentIndex >= 0 ? audio.queue.slice(audio.currentIndex + 1) : audio.queue.slice(1);
      jamHost.syncHostTrack(audio.currentSong, upcoming);
    } else if (
      jamHost.jamQueue.length === 0 &&
      audio.queue.length > 1 &&
      autoSyncedQueueIdRef.current !== activeId
    ) {
      autoSyncedQueueIdRef.current = activeId;
      const upcoming = audio.currentIndex >= 0 ? audio.queue.slice(audio.currentIndex + 1) : audio.queue.slice(1);
      if (upcoming.length > 0) jamHost.syncHostQueue(upcoming);
    }
  }, [audio.currentSong, audio.currentIndex, audio.queue, jamHost]);

  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== 'undefined' && (new URLSearchParams(window.location.search).get('mobile') === '1' || window.innerWidth < 768)
  );

  useEffect(() => {
    const onResize = () => {
      const mobileParam = new URLSearchParams(window.location.search).get('mobile') === '1';
      setIsNarrow(mobileParam || window.innerWidth < 768);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const isMobile = isNarrow;

  // Metrolist Material 3 navigation history stack
  const [navState, setNavState] = useState({ stack: [INITIAL_ROUTE], index: 0 });
  const activeRoute = navState.stack[navState.index] || INITIAL_ROUTE;
  const currentView = activeRoute.view;

  const navigateTo = useCallback((view, detail = null) => {
    setNavState((prev) => {
      const cur = prev.stack[prev.index];
      const sameDetail = JSON.stringify(cur?.detail || null) === JSON.stringify(detail);
      if (cur?.view === view && sameDetail) return prev;
      const sliced = prev.stack.slice(0, prev.index + 1);
      return { stack: [...sliced, { view, detail }], index: sliced.length };
    });
  }, []);

  const setCurrentView = useCallback((view) => {
    if (view === 'search') {
      navigateTo('search', { query: '', nonce: 0 });
      return;
    }
    navigateTo(view, null);
  }, [navigateTo]);
  const goBack = useCallback(() => setNavState((p) => (p.index > 0 ? { ...p, index: p.index - 1 } : p)), []);
  const goForward = useCallback(() => setNavState((p) => (p.index < p.stack.length - 1 ? { ...p, index: p.index + 1 } : p)), []);

  const [draftEdit, setDraftEdit] = useState({ routeKey: '', value: '' });
  const searchNonceRef = useRef(0);
  const routeKey = `${navState.index}:${activeRoute.view}:${activeRoute.detail?.nonce || 0}`;
  const routeSearchQuery = activeRoute.view === 'search' ? (activeRoute.detail?.query || '') : null;
  const searchDraft = draftEdit.routeKey === routeKey
    ? draftEdit.value
    : (routeSearchQuery !== null ? routeSearchQuery : draftEdit.value);
  const setSearchDraft = useCallback((val) => {
    setDraftEdit({ routeKey, value: typeof val === 'string' ? val : '' });
  }, [routeKey]);
  const [hasAuth, setHasAuth] = useState(true);
  const [jamSummary, setJamSummary] = useState({ videoId: null, title: '', isPlaying: false });
  const [showQueueDrawer, setShowQueueDrawer] = useState(false);
  const [showLyricsDrawer, setShowLyricsDrawer] = useState(false);
  const [fullscreenPhase, setFullscreenPhase] = useState('closed'); // 'closed' | 'open' | 'closing'
  const fullscreenExitTimerRef = useRef(null);
  const showFullscreen = fullscreenPhase === 'open';
  const mountFullscreen = fullscreenPhase !== 'closed';
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState('appearance');
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [connectRetrySync, setConnectRetrySync] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [usageHours, setUsageHours] = useState(() => loadFeedbackState().accumulatedSec / 3600);
  const [runtimeConfig, setRuntimeConfig] = useState(null);
  const [dismissedSyncBanner, setDismissedSyncBanner] = useState(false);

  // Track cumulative active usage & prompt once after 3.5 hours (3-4 hours) of use
  useEffect(() => {
    if (!isElectron) return;
    let active = true;
    const maybeTriggerPrompt = (state) => {
      if (!active || state.rated || state.dismissedForever) return;
      const threshold = COMMUNITY_CONFIG.ratingTriggerSeconds;
      if (state.accumulatedSec >= threshold && state.accumulatedSec >= (state.snoozeUntilSec || 0)) {
        setUsageHours(state.accumulatedSec / 3600);
        setFeedbackOpen(true);
      }
    };

    const syncBaselineTimer = setTimeout(() => {
      window.api?.stats?.getOverview?.().then((ov) => {
        if (!active || !ov) return;
        const cur = loadFeedbackState();
        const statsSec = Math.max(0, Number(ov.totalSeconds) || 0);
        const mergedSec = Math.max(cur.accumulatedSec, statsSec);
        if (mergedSec !== cur.accumulatedSec) {
          const updated = { ...cur, accumulatedSec: mergedSec };
          saveFeedbackState(updated);
          setUsageHours(mergedSec / 3600);
          maybeTriggerPrompt(updated);
        } else {
          maybeTriggerPrompt(cur);
        }
      }).catch(() => {});
    }, 6000);

    const tick = setInterval(() => {
      if (!active || document.visibilityState === 'hidden') return;
      const cur = loadFeedbackState();
      const nextSec = cur.accumulatedSec + 20;
      const updated = { ...cur, accumulatedSec: nextSec };
      saveFeedbackState(updated);
      setUsageHours(nextSec / 3600);
      maybeTriggerPrompt(updated);
    }, 20000);

    return () => {
      active = false;
      clearTimeout(syncBaselineTimer);
      clearInterval(tick);
    };
  }, []);

  const openFullscreen = useCallback(() => {
    if (fullscreenExitTimerRef.current) {
      clearTimeout(fullscreenExitTimerRef.current);
      fullscreenExitTimerRef.current = null;
    }
    setFullscreenPhase('open');
  }, []);

  const finishCloseFullscreen = useCallback(() => {
    if (fullscreenExitTimerRef.current) {
      clearTimeout(fullscreenExitTimerRef.current);
      fullscreenExitTimerRef.current = null;
    }
    setFullscreenPhase((prev) => (prev === 'closing' ? 'closed' : prev));
  }, []);

  const closeFullscreen = useCallback(() => {
    if (fullscreenPhase !== 'open') return;
    setFullscreenPhase('closing');
    if (fullscreenExitTimerRef.current) clearTimeout(fullscreenExitTimerRef.current);
    fullscreenExitTimerRef.current = setTimeout(() => {
      fullscreenExitTimerRef.current = null;
      setFullscreenPhase((cur) => (cur === 'closing' ? 'closed' : cur));
    }, 410);
  }, [fullscreenPhase]);

  useEffect(() => () => {
    if (fullscreenExitTimerRef.current) clearTimeout(fullscreenExitTimerRef.current);
  }, []);

  const openSettings = useCallback((tab = 'appearance') => {
    setSettingsTab(typeof tab === 'string' ? tab : 'appearance');
    setShowSettings(true);
  }, []);

  const [needsConnection, setNeedsConnection] = useState(() => {
    return !isElectron && isMobile && (getServerUrl() === 'http://localhost:3000' || getServerUrl() === '');
  });

  const updatePrefs = useCallback((patch) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveMetrolistPrefs(next);
      return next;
    });
  }, []);

  // Extract artwork seed RGB cleanly when active song changes
  const activeArt = audio.currentSong?.albumArt || audio.currentSong?.thumbnail || '';
  useEffect(() => {
    if (!activeArt || !prefs.dynamicColors) return;
    let cancelled = false;
    extractSeedFromImage(activeArt).then((rgb) => {
      if (!cancelled) setSeedRgb(rgb);
    });
    return () => { cancelled = true; };
  }, [activeArt, prefs.dynamicColors]);

  // Apply Material 3 tonal tokens reactively
  useEffect(() => {
    const effectiveSeed = prefs.dynamicColors ? seedRgb : DEFAULT_SEED_RGB;
    const theme = buildMaterial3Theme(effectiveSeed, {
      dark: prefs.themeMode !== 'light',
      pureBlack: prefs.pureBlack,
    });
    applyCssTheme(theme);
  }, [seedRgb, prefs.dynamicColors, prefs.themeMode, prefs.pureBlack]);

  const handleStartSync = useCallback(() => {
    setDismissedSyncBanner(false);
    downloader.startSync();
  }, [downloader]);

  useEffect(() => {
    if (!isElectron) return;
    window.api.ytm?.getAuthStatus?.().then((s) => setHasAuth(Boolean(s?.hasAuth))).catch(() => {});
    window.api.runtime?.getConfig?.().then(setRuntimeConfig).catch(() => {});
    if (initMinimizeTrayRef.current) {
      window.api.integrations?.setMinimizeToTray?.(true).catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!isElectron || !window.api?.onSwitchToJam) return;
    return window.api.onSwitchToJam(() => setCurrentView('jam'));
  }, [setCurrentView]);

  const refreshPlaylists = useCallback(async () => {
    if (!isElectron || !window.api?.playlists?.list) return;
    try {
      const list = await window.api.playlists.list();
      setPlaylists(Array.isArray(list) ? list : []);
    } catch { /* ignore */ }
  }, []);
  const refreshLikedSongs = useCallback(async () => {
    if (!isElectron || !window.api?.getLikedSongs) return;
    try {
      const list = await window.api.getLikedSongs();
      setLikedSongs(Array.isArray(list) ? list : []);
    } catch { /* ignore */ }
  }, []);
  useEffect(() => {
    refreshPlaylistsRef.current = refreshPlaylists;
  }, [refreshPlaylists]);

  useEffect(() => {
    if (!isElectron) return undefined;
    let active = true;
    window.api?.playlists?.list?.().then((list) => {
      if (active && Array.isArray(list)) setPlaylists(list);
    }).catch(() => {});
    window.api?.getLikedSongs?.().then((list) => {
      if (active && Array.isArray(list)) setLikedSongs(list);
    }).catch(() => {});
    window.api?.miniPlayer?.getOpen?.().then((res) => {
      if (active) setMiniPlayerOpen(Boolean(res?.open));
    }).catch(() => {});
    const offOpen = window.api?.miniPlayer?.onOpenChanged?.((isOpen) => setMiniPlayerOpen(Boolean(isOpen)));
    const offLib = window.api?.onLibraryUpdated?.(() => refreshLikedSongs());
    const offAuthChanged = window.api?.ytm?.onAuthChanged?.((info) => {
      setHasAuth(Boolean(info?.hasAuth));
    });
    const offOpenConnect = window.api?.ytm?.onOpenConnectModal?.(() => {
      setConnectModalOpen(true);
    });
    return () => {
      active = false;
      offOpen?.();
      offLib?.();
      offAuthChanged?.();
      offOpenConnect?.();
    };
  }, [refreshLikedSongs]);

  const handleCreatePlaylist = useCallback(async (name) => {
    if (!isElectron || !window.api?.playlists?.create) return null;
    const created = await window.api.playlists.create({ name });
    await refreshPlaylists();
    if (created?.id && jamHost.isRelayRoom && jamHost.canControlRoom) {
      jamHost.ltSyncPlaylistUpsert({ ...created, items: [] });
    }
    return created;
  }, [refreshPlaylists, jamHost]);

  const handleRenamePlaylist = useCallback(async (id, name) => {
    if (!isElectron || !window.api?.playlists?.rename) return;
    await window.api.playlists.rename({ id, name });
    await refreshPlaylists();
    if (id && jamHost.isRelayRoom && jamHost.canControlRoom) {
      jamHost.ltSyncPlaylistRename(id, name);
    }
  }, [refreshPlaylists, jamHost]);

  const handleDeletePlaylist = useCallback(async (id) => {
    if (!isElectron || !window.api?.playlists?.delete) return;
    await window.api.playlists.delete(id);
    await refreshPlaylists();
    if (id && jamHost.isRelayRoom && jamHost.canControlRoom) {
      jamHost.ltSyncPlaylistDelete(id);
    }
  }, [refreshPlaylists, jamHost]);

  const handleToggleSongInPlaylist = useCallback(async (playlistId, song, shouldAdd) => {
    if (!isElectron || !window.api?.playlists) return;
    const songId = song?.videoId || song?.id;
    if (!songId) return;
    if (shouldAdd) {
      await window.api.playlists.addSong({ playlistId, song });
    } else {
      await window.api.playlists.removeSong({ playlistId, songId });
    }
    await refreshPlaylists();
    if (playlistId && jamHost.isRelayRoom && jamHost.canControlRoom) {
      const targetName = playlists.find((p) => p.id === playlistId)?.name || '';
      if (shouldAdd) jamHost.ltSyncPlaylistAddSong(playlistId, song, targetName);
      else jamHost.ltSyncPlaylistRemoveSong(playlistId, songId);
    }
  }, [refreshPlaylists, jamHost, playlists]);

  const handleCreateAndAddSongToPlaylist = useCallback(async (name, song) => {
    const created = await handleCreatePlaylist(name);
    if (created?.id && song) {
      await window.api?.playlists?.addSong?.({ playlistId: created.id, song });
      await refreshPlaylists();
      if (jamHost.isRelayRoom && jamHost.canControlRoom) {
        jamHost.ltSyncPlaylistUpsert({ ...created, items: [song] });
      }
    }
  }, [handleCreatePlaylist, refreshPlaylists, jamHost]);

  const handleRemoveFromPlaylist = useCallback(async (playlistId, song) => {
    const songId = song?.videoId || song?.id;
    if (!playlistId || !songId || !window.api?.playlists?.removeSong) return;
    await window.api.playlists.removeSong({ playlistId, songId });
    await refreshPlaylists();
    if (jamHost.isRelayRoom && jamHost.canControlRoom) {
      jamHost.ltSyncPlaylistRemoveSong(playlistId, songId);
    }
  }, [refreshPlaylists, jamHost]);

  const handleReorderPlaylist = useCallback(async (playlistId, orderedSongIds) => {
    if (!playlistId || !Array.isArray(orderedSongIds) || !window.api?.playlists?.reorder) return;
    await window.api.playlists.reorder({ playlistId, orderedSongIds });
    await refreshPlaylists();
    if (jamHost.isRelayRoom && jamHost.canControlRoom) {
      jamHost.ltSyncPlaylistReorder(playlistId, orderedSongIds);
    }
  }, [refreshPlaylists, jamHost]);

  const handleToggleMiniPlayer = useCallback(async () => {
    if (!isElectron || !window.api?.miniPlayer?.toggle) return;
    try {
      const res = await window.api.miniPlayer.toggle();
      setMiniPlayerOpen(Boolean(res?.open));
    } catch { /* ignore */ }
  }, []);
  const handlePlay = useCallback((song, indexInList = 0, playlist = null) => {
    if (isElectron && jamHost.isRelayRoom && !jamHost.canControlRoom) {
      jamHost.addToTogetherQueue(song);
      jamHost.notifyGuestControlLocked();
      return;
    }
    const hydratedSong = hydrateLocalSong(song);
    const list = (playlist || [song]).map(hydrateLocalSong);
    const resolvedIdx = indexInList >= 0 ? indexInList : 0;
    remoteTrackIdRef.current = null;
    handlePlayedTrackIdRef.current = hydratedSong?.videoId || hydratedSong?.id || null;
    if (!isElectron && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('natureside:pause-web-jam'));
    }
    const useBarrier = isElectron && jamHost.togetherLive && jamHost.willBarrierOnTrackChange();
    audio.loadAndPlay(hydratedSong, resolvedIdx, list, { autoPlay: !useBarrier });
    if (isElectron && jamHost.togetherLive) {
      jamHost.syncHostTrack(hydratedSong, list.slice(resolvedIdx + 1));
    }
  }, [audio, jamHost, hydrateLocalSong]);

  const handlePlayOnlineTrack = useCallback((track) => {
    handlePlay(track, 0, [track]);
  }, [handlePlay]);

  const handlePlayOnlineList = useCallback((list, index) => {
    handlePlay(list[index], index, list);
  }, [handlePlay]);

  const handleVolumeChange = useCallback((v) => {
    audio.changeVolume(v);
    if (isElectron && jamHost.isRelayHost) {
      jamHost.syncHostVolume(v);
    }
  }, [audio, jamHost]);

  const handleTogglePlay = useCallback(() => {
    if (isElectron && jamHost.isRelayRoom && !jamHost.canControlRoom) {
      jamHost.notifyGuestControlLocked();
      return;
    }
    const nextDesired = audio.togglePlay();
    if (isElectron && jamHost.togetherLive) {
      jamHost.syncHostPlayPause(Boolean(nextDesired));
    }
  }, [audio, jamHost]);

  const handleSeek = useCallback((t) => {
    if (isElectron && jamHost.isRelayRoom && !jamHost.canControlRoom) {
      jamHost.notifyGuestControlLocked();
      return;
    }
    audio.seek(t);
    if (isElectron && jamHost.togetherLive) {
      jamHost.syncHostSeek(t);
    }
  }, [audio, jamHost]);

  const handleNext = useCallback(() => {
    if (isElectron && jamHost.isRelayRoom && !jamHost.canControlRoom) {
      jamHost.notifyGuestControlLocked();
      return;
    }
    if (isElectron && jamHost.isRelayRoom) {
      const list = audio.queue || [];
      if (audio.isLoop) {
        handlePlay(audio.currentSong, Math.max(0, audio.currentIndex), list);
        return;
      }
      if (list.length > 1) {
        const nextIdx = audio.isShuffle
          ? Math.floor(Math.random() * list.length)
          : audio.currentIndex + 1;
        if (nextIdx < list.length) {
          handlePlay(list[nextIdx], nextIdx, list);
          return;
        }
      }
      audio.playNext();
      return;
    }
    if (!audio.isLoop && !audio.isShuffle && isElectron && jamHost.togetherLive && jamHost.skipTogether()) return;
    audio.playNext();
  }, [audio, jamHost, handlePlay]);

  const handlePrev = useCallback(() => {
    if (isElectron && jamHost.isRelayRoom && !jamHost.canControlRoom) {
      jamHost.notifyGuestControlLocked();
      return;
    }
    const cur = audio.getCurrentTime ? audio.getCurrentTime() : 0;
    if (cur > 3) {
      handleSeek(0);
      return;
    }
    const list = audio.queue || [];
    if (isElectron && jamHost.isRelayRoom && list.length > 0) {
      const prevIdx = (audio.currentIndex - 1 + list.length) % list.length;
      handlePlay(list[prevIdx], prevIdx, list);
      return;
    }
    audio.playPrev();
  }, [audio, jamHost, handlePlay, handleSeek]);

  useEffect(() => {
    if (!isElectron) return;
    audio.setMediaActionHandlers({
      onPlay: () => {
        if (jamHost.isRelayRoom && !jamHost.canControlRoom) return;
        audio.resumePlayback();
        if (jamHost.togetherLive) jamHost.syncHostPlayPause(true);
      },
      onPause: () => {
        if (jamHost.isRelayRoom && !jamHost.canControlRoom) return;
        audio.pausePlayback();
        if (jamHost.togetherLive) jamHost.syncHostPlayPause(false);
      },
      onNext: handleNext,
      onPrev: handlePrev,
      onSeek: handleSeek,
    });
  }, [audio, jamHost, handleNext, handlePrev, handleSeek]);

  useEffect(() => {
    if (!isElectron || !window.api?.miniPlayer?.onWindowTransition) return undefined;
    return window.api.miniPlayer.onWindowTransition((payload = {}) => {
      const shellEl = appShellRef.current;
      if (!shellEl || typeof shellEl.animate !== 'function') return;

      if (appShellAnimRef.current) {
        try { appShellAnimRef.current.cancel(); } catch { /* ignore */ }
        appShellAnimRef.current = null;
      }

      const phase = payload.phase;
      if (phase === 'reset') {
        shellEl.style.transform = '';
        shellEl.style.opacity = '';
        shellEl.style.borderRadius = '';
        return;
      }

      const reduced = typeof window !== 'undefined'
        && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const mainB = payload.mainBounds || { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
      const miniB = payload.miniBounds || { x: window.innerWidth - 392, y: window.innerHeight - 134, width: 376, height: 112 };
      const dx = (miniB.x + miniB.width / 2) - (mainB.x + mainB.width / 2);
      const dy = (miniB.y + miniB.height / 2) - (mainB.y + mainB.height / 2);
      const scale = Math.max(0.24, Math.min(0.45, miniB.width / Math.max(320, mainB.width)));

      if (phase === 'shrink-to-mini') {
        const dur = reduced ? 1 : (Number(payload.duration) || 320);
        const anim = shellEl.animate(
          [
            { transform: 'translate3d(0px, 0px, 0px) scale(1)', borderRadius: '0px', opacity: 1 },
            { transform: `translate3d(${dx * 0.72}px, ${dy * 0.72}px, 0px) scale(0.46)`, borderRadius: '26px', opacity: 0.72, offset: 0.72 },
            { transform: `translate3d(${dx}px, ${dy}px, 0px) scale(${scale})`, borderRadius: '34px', opacity: 0 },
          ],
          { duration: dur, easing: 'cubic-bezier(0.32, 0.08, 0.24, 1)', fill: 'forwards' }
        );
        appShellAnimRef.current = anim;
      } else if (phase === 'expand-from-mini') {
        const dur = reduced ? 1 : (Number(payload.duration) || 380);
        const anim = shellEl.animate(
          [
            { transform: `translate3d(${dx * 0.72}px, ${dy * 0.72}px, 0px) scale(${scale})`, borderRadius: '34px', opacity: 0.35 },
            { transform: 'translate3d(0px, 0px, 0px) scale(1)', borderRadius: '0px', opacity: 1 },
          ],
          { duration: dur, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
        );
        appShellAnimRef.current = anim;
        anim.onfinish = () => {
          try { anim.cancel(); } catch { /* ignore */ }
          if (appShellAnimRef.current === anim) appShellAnimRef.current = null;
        };
      }
    });
  }, []);

  useEffect(() => {
    if (!isElectron || !window.api?.miniPlayer?.onAction) return undefined;
    return window.api.miniPlayer.onAction((data) => {
      const act = data?.action;
      if (act === 'toggle-play') handleTogglePlay();
      else if (act === 'next') handleNext();
      else if (act === 'prev') handlePrev();
      else if (act === 'seek' && Number.isFinite(Number(data?.time))) handleSeek(Number(data.time));
    });
  }, [handleTogglePlay, handleNext, handlePrev, handleSeek]);

  const miniSyncRef = useRef({ lastSentAt: 0 });
  const pushMiniPlayerState = useCallback((timeSecOverride = null) => {
    if (!isElectron || !miniPlayerOpen || !window.api?.miniPlayer?.syncState) return;
    const song = audio.currentSong;
    const accentColor = getComputedStyle(document.documentElement).getPropertyValue('--md-primary').trim() || '#a78bfa';
    const cur = timeSecOverride !== null ? timeSecOverride : (audio.getCurrentTime ? audio.getCurrentTime() : 0);
    window.api.miniPlayer.syncState({
      title: song?.title || '',
      artist: song?.artist || '',
      albumArt: song?.albumArt || song?.thumbnail || '',
      isPlaying: Boolean(audio.isPlaying),
      duration: Number(audio.duration) || 0,
      currentTime: Number(cur) || 0,
      lyricText: miniLyricText || '',
      isLight: prefs.themeMode === 'light',
      accentColor,
    });
  }, [miniPlayerOpen, audio, miniLyricText, prefs.themeMode]);

  useEffect(() => {
    if (!miniPlayerOpen) return undefined;
    pushMiniPlayerState();
    return audio.subscribeTime((t) => {
      const now = performance.now();
      if (now - miniSyncRef.current.lastSentAt >= 240) {
        miniSyncRef.current.lastSentAt = now;
        pushMiniPlayerState(t);
      }
    });
  }, [miniPlayerOpen, audio, pushMiniPlayerState]);

  const handleAddToQueue = useCallback((song) => {
    const hydrated = hydrateLocalSong(song);
    audio.addToQueue(hydrated);
    if (isElectron && jamHost.togetherLive) {
      jamHost.addToTogetherQueue(hydrated);
    }
  }, [audio, jamHost, hydrateLocalSong]);

  const handleAddToTogether = useCallback((song) => {
    if (!song) return;
    if (isElectron && jamHost.isRelayGuest) {
      jamHost.addToTogetherQueue(song);
      return;
    }
    if (!audio.currentSong) {
      handlePlay(song, 0, [song]);
      jamHost.setTogetherLive(true);
      jamHost.syncHostTrack(song, []);
      return;
    }
    audio.addToQueue(song);
    jamHost.addToTogetherQueue(song);
  }, [audio, jamHost, handlePlay]);

  const handleRemoveFromQueue = useCallback((idx) => {
    const removed = audio.queue[idx];
    audio.removeFromQueue(idx);
    if (isElectron && jamHost.togetherLive && removed) {
      const remId = removed.videoId || removed.id;
      if (remId) jamHost.removeFromTogetherQueue(remId);
    }
  }, [audio, jamHost]);

  const handleClearUpcoming = useCallback(() => {
    audio.clearUpcomingQueue();
    if (isElectron && jamHost.togetherLive) {
      jamHost.syncHostQueue([]);
    }
  }, [audio, jamHost]);

  const handleToggleTogetherLive = useCallback(() => {
    const next = !jamHost.togetherLive;
    jamHost.setTogetherLive(next);
    if (next && audio.currentSong) {
      const upcoming = audio.currentIndex >= 0 ? audio.queue.slice(audio.currentIndex + 1) : audio.queue.slice(1);
      // Wait next tick or sync immediately via direct socket call inside useJamHost
      setTimeout(() => jamHost.syncHostTrack(audio.currentSong, upcoming), 0);
    }
  }, [jamHost, audio.currentSong, audio.currentIndex, audio.queue]);

  // System tray menu media actions -> renderer playback controls
  useEffect(() => {
    if (!isElectron || !window.api?.onTrayAction) return;
    return window.api.onTrayAction((action) => {
      if (action === 'toggle') handleTogglePlay();
      else if (action === 'next') handleNext();
      else if (action === 'prev') handlePrev();
    });
  }, [handleTogglePlay, handleNext, handlePrev]);

  // Desktop keyboard shortcuts (synced cleanly with player state & overlays)
  useEffect(() => {
    const handleKeyDown = (e) => {
      const target = document.activeElement;
      const tag = target?.tagName;
      const isEditing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable;

      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        openSettings('appearance');
        return;
      }

      if (e.key === 'Escape') {
        if (showSettings) {
          setShowSettings(false);
          return;
        }
        if (isEditing || showSettings) return;
        if (showFullscreen) {
          closeFullscreen();
          return;
        }
        if (showLyricsDrawer) {
          setShowLyricsDrawer(false);
          return;
        }
        if (showQueueDrawer) {
          setShowQueueDrawer(false);
          return;
        }
        return;
      }

      if (isEditing || showSettings) return;

      if (e.code === 'Space') {
        e.preventDefault();
        if (tag === 'BUTTON') target.blur();
        handleTogglePlay();
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.code === 'ArrowLeft') {
        e.preventDefault();
        if (e.shiftKey) audio.playPrev();
        else {
          const step = Number(prefs.seekStepSec) || 10;
          handleSeek(Math.max(0, audio.getCurrentTime() - step));
        }
        return;
      }

      if (e.code === 'ArrowRight') {
        e.preventDefault();
        if (e.shiftKey) handleNext();
        else {
          const step = Number(prefs.seekStepSec) || 10;
          const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Infinity;
          handleSeek(Math.min(dur, audio.getCurrentTime() + step));
        }
        return;
      }

      if (e.code === 'ArrowUp') {
        e.preventDefault();
        audio.changeVolume(Math.min(1, Math.round((audio.volume + 0.05) * 100) / 100));
        return;
      }

      if (e.code === 'ArrowDown') {
        e.preventDefault();
        audio.changeVolume(Math.max(0, Math.round((audio.volume - 0.05) * 100) / 100));
        return;
      }

      const lower = e.key.toLowerCase();
      if (lower === 'm') {
        e.preventDefault();
        if (audio.volume > 0) {
          prevVolumeRef.current = audio.volume;
          audio.changeVolume(0);
        } else {
          audio.changeVolume(prevVolumeRef.current || 0.8);
        }
      } else if (lower === 'n') {
        e.preventDefault();
        handleNext();
      } else if (lower === 'p') {
        e.preventDefault();
        audio.playPrev();
      } else if (lower === 'l') {
        e.preventDefault();
        if (!showFullscreen) {
          setShowLyricsDrawer((v) => !v);
          setShowQueueDrawer(false);
        }
      } else if (lower === 'q') {
        e.preventDefault();
        if (!showFullscreen) {
          setShowQueueDrawer((v) => !v);
          setShowLyricsDrawer(false);
        }
      } else if (lower === 'f' && audio.currentSong) {
        e.preventDefault();
        if (showFullscreen) closeFullscreen();
        else openFullscreen();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    audio,
    handleTogglePlay,
    handleNext,
    handleSeek,
    openSettings,
    prefs.seekStepSec,
    showSettings,
    showFullscreen,
    openFullscreen,
    closeFullscreen,
    showLyricsDrawer,
    showQueueDrawer,
  ]);

  // Keep downloadedIds memoized cleanly above in localSongsById block

  const handleOpenDetail = useCallback((target) => {
    navigateTo('detail', target);
  }, [navigateTo]);

  const handleSubmitOnlineSearch = useCallback((queryText) => {
    const clean = String(queryText || '').trim();
    if (!clean) {
      navigateTo('search', { query: '', nonce: 0 });
      return;
    }
    const link = parseYouTubeSearchLink(clean);
    if (link?.kind === 'video') {
      setSearchDraft('');
      if (isElectron && window.api?.ytm?.getNext) {
        window.api.ytm.getNext({ videoId: link.videoId, playlistId: link.playlistId || null })
          .then((tracks) => {
            if (Array.isArray(tracks) && tracks.length > 0) {
              handlePlay(tracks[0], 0, tracks);
            } else {
              handlePlay({
                type: 'song',
                id: link.videoId,
                videoId: link.videoId,
                title: 'YouTube Track',
                artist: 'YouTube Music',
                thumbnail: `https://i.ytimg.com/vi/${link.videoId}/hqdefault.jpg`,
              }, 0);
            }
          })
          .catch(() => {
            handlePlay({
              type: 'song',
              id: link.videoId,
              videoId: link.videoId,
              title: 'YouTube Track',
              artist: 'YouTube Music',
              thumbnail: `https://i.ytimg.com/vi/${link.videoId}/hqdefault.jpg`,
            }, 0);
          });
      }
      return;
    }
    if (link?.kind === 'browse') {
      setSearchDraft('');
      handleOpenDetail({ browseId: link.browseId, params: null, title: '' });
      return;
    }
    searchNonceRef.current += 1;
    const nextNonce = searchNonceRef.current;
    const nextRouteKey = `${navState.index + 1}:search:${nextNonce}`;
    setDraftEdit({ routeKey: nextRouteKey, value: clean });
    navigateTo('search', { query: clean, nonce: nextNonce });
  }, [navState.index, navigateTo, handleOpenDetail, handlePlay, setSearchDraft]);

  const handleOpenSearchItem = useCallback((item) => {
    if (!item) return;
    recordRecentSearchItem(item);
    window.dispatchEvent(new Event('metrolist:search-storage'));
    if (item.type === 'song' || item.type === 'video' || item.type === 'episode' || item.fileUrl || (item.videoId && !item.browseId)) {
      handlePlayOnlineTrack(item);
      return;
    }
    if (item.browseId) {
      handleOpenDetail({
        browseId: item.browseId,
        params: item.params || null,
        title: item.title || '',
      });
    }
  }, [handlePlayOnlineTrack, handleOpenDetail]);

  const handleStartArtistRadio = useCallback(async (artistItem, mode = 'mix') => {
    if (!artistItem || !isElectron || !window.api?.ytm) return;
    const playlistId = mode === 'shuffle' ? artistItem.shufflePlaylistId : artistItem.mixPlaylistId;
    const params = mode === 'shuffle' ? artistItem.shuffleParams : artistItem.mixParams;
    if (playlistId && window.api.ytm.getNext) {
      const tracks = await window.api.ytm.getNext({ playlistId, params });
      if (Array.isArray(tracks) && tracks.length > 0) {
        handlePlayOnlineList(tracks, 0);
        return;
      }
    }
    if (artistItem.browseId && window.api.ytm.getBrowse) {
      const page = await window.api.ytm.getBrowse({ browseId: artistItem.browseId });
      const tracks = page?.tracks || [];
      if (tracks.length > 0) {
        const list = mode === 'shuffle' ? [...tracks].sort(() => Math.random() - 0.5) : tracks;
        handlePlayOnlineList(list, 0);
      }
    }
  }, [handlePlayOnlineList]);

  const handleArtistSearch = useCallback((artistName, artistId = null) => {
    if (!isElectron) return;
    if (artistId && String(artistId).startsWith('UC')) {
      handleOpenDetail({ browseId: artistId, params: null, title: artistName || '' });
      return;
    }
    if (artistName) handleSubmitOnlineSearch(artistName);
  }, [handleOpenDetail, handleSubmitOnlineSearch]);

  const currentId = audio.currentSong?.videoId || audio.currentSong?.id;
  const isCurrentDownloaded = Boolean(currentId && downloadedIds.has(currentId));
  const isCurrentLiked = Boolean(currentId && likedIds.has(currentId));
  const currentDlStatus = currentId ? downloader.queueMap[currentId]?.status : null;
  const isCurrentDownloading = currentDlStatus === 'queued' || currentDlStatus === 'downloading';

  const handleDownloadCurrent = useCallback(() => {
    if (!audio.currentSong || isCurrentDownloaded || isCurrentDownloading) return;
    downloader.enqueue([audio.currentSong]);
  }, [audio.currentSong, isCurrentDownloaded, isCurrentDownloading, downloader]);

  const handleToggleLike = useCallback(async (song) => {
    if (!isElectron || !song || !window.api?.toggleLike) return;
    const targetId = song.videoId || song.id;
    if (!targetId) return;
    const nextLiked = !likedIds.has(targetId);
    setLikedSongs((prev) => {
      if (nextLiked) {
        if (prev.some((x) => (x.videoId || x.id) === targetId)) return prev;
        return [{ ...song, id: targetId, videoId: targetId, source: 'liked' }, ...prev];
      }
      return prev.filter((x) => (x.videoId || x.id) !== targetId);
    });
    try {
      await window.api.toggleLike({ song, liked: nextLiked });
      await refreshLikedSongs();
      loadSongs();
    } catch { /* ignore */ }
  }, [likedIds, refreshLikedSongs, loadSongs]);

  const handleStartSongRadio = useCallback(async (song) => {
    if (!song || !isElectron || !window.api?.ytm?.getNext) return { count: 0 };
    const vid = song.videoId || (typeof song.id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(song.id) ? song.id : null);
    if (!vid) return { count: 0 };
    try {
      const tracks = await window.api.ytm.getNext({ videoId: vid, playlistId: song.playlistId });
      const filtered = (Array.isArray(tracks) ? tracks : [])
        .filter((t) => {
          const tid = t?.videoId || t?.id;
          return tid && tid !== vid;
        })
        .map(hydrateLocalSong);
      if (filtered.length > 0 && audio.currentSong) {
        audio.replaceQueue([audio.currentSong, ...filtered], 0);
        if (jamHost.togetherLive && jamHost.canControlRoom) {
          jamHost.syncHostQueue(filtered);
        }
        return { count: filtered.length };
      }
    } catch { /* ignore */ }
    return { count: 0 };
  }, [audio, jamHost, hydrateLocalSong]);

  // Ensure standalone web library playback never overlaps Live Jam in browser visitors
  useEffect(() => {
    if (!isElectron && currentView === 'jam') {
      audio.pausePlayback();
    }
  }, [currentView, audio]);

  if (needsConnection) {
    return (
      <div className="jam-web-shell relative h-[100dvh] w-full overflow-hidden">
        <Suspense fallback={null}>
          <AmbientFluidCanvas isPlaying={false} seed="connect" />
          <LusionCursor />
          <div className="relative z-10 h-full">
            <MobileConnect onConnected={() => setNeedsConnection(false)} />
          </div>
        </Suspense>
      </div>
    );
  }

  const fluidActive = !isElectron && (audio.isPlaying || jamSummary.isPlaying);
  const fluidSeed = !isElectron ? (audio.currentSong?.fileName || jamSummary.videoId || currentView) : '';
  const isBrowseView = isElectron && (currentView === 'home' || currentView === 'explore' || currentView === 'search' || currentView === 'detail');

  return (
      <div
        id="app-shell"
        ref={appShellRef}
        className={`flex flex-col h-[100dvh] overflow-hidden relative ${isElectron ? '' : 'jam-web-shell bg-[#040407]'}`}
        style={isElectron ? { background: 'var(--md-surface-container)', color: 'var(--md-on-surface)' } : undefined}
      >
        {!isElectron && (
          <Suspense fallback={null}>
            <AmbientFluidCanvas isPlaying={fluidActive} seed={fluidSeed} />
            <LusionCursor />
          </Suspense>
        )}

        {/* Electron Metrolist Desktop TopBar */}
        {isElectron && (
          <TitleBar
            searchQuery={searchDraft}
            onSearchQueryChange={setSearchDraft}
            onSubmitSearch={handleSubmitOnlineSearch}
            onOpenSearchItem={handleOpenSearchItem}
            onOpenSearchHub={() => setCurrentView('search')}
            librarySongs={allSongs}
            downloadedIds={downloadedIds}
            suppressEmptyDropdown={currentView === 'search' && !routeSearchQuery}
            canGoBack={navState.index > 0}
            canGoForward={navState.index < navState.stack.length - 1}
            onGoBack={goBack}
            onGoForward={goForward}
            railExpanded={prefs.railExpanded}
            onToggleRail={() => updatePrefs({ railExpanded: !prefs.railExpanded })}
            activeDownloadsCount={downloader.activeCount}
            queueList={downloader.queue}
            onOpenDownloads={() => setCurrentView('downloads')}
            togetherLive={jamHost.togetherLive}
            remoteGuests={jamHost.remoteGuests}
            onToggleTogetherLive={handleToggleTogetherLive}
            onOpenTogether={() => setCurrentView('jam')}
            hasAuth={hasAuth}
            onRefreshLogin={() => { setConnectRetrySync(false); setConnectModalOpen(true); }}
            onLogoutYtm={() => window.api?.ytm?.logout?.().then(() => setHasAuth(false))}
            onStartSync={handleStartSync}
            isSyncing={downloader.syncState.isRunning}
            prefs={prefs}
            onUpdatePrefs={updatePrefs}
            onOpenSettings={openSettings}
          />
        )}

        {/* Web Desktop Top Nav (Preserved for Browser/Mobile Guests) */}
        {!isElectron && !isMobile && (
          <header className="shrink-0 z-30 px-6 pt-3.5 pb-1">
            <div className="max-w-7xl mx-auto lusion-glass rounded-full px-4 py-2 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[#22c55e] via-emerald-400 to-cyan-400 flex items-center justify-center shrink-0">
                  <Radio size={15} className="text-slate-950" aria-hidden="true" />
                </div>
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-display text-sm font-bold tracking-[0.06em] uppercase text-slate-50 whitespace-nowrap">
                    NatureSide
                  </span>
                  <span className="text-[10px] font-mono uppercase tracking-widest px-2 py-0.5 rounded-full bg-white/[0.07] text-emerald-300 border border-white/10 shrink-0">
                    Web
                  </span>
                </div>
              </div>

              <nav aria-label="Primary web navigation" className="relative flex items-center gap-1 bg-black/35 p-1 rounded-full border border-white/[0.08]">
                {[
                  { id: 'jam', label: 'Live Jam', icon: Wifi },
                  { id: 'library', label: 'PC Library', icon: Library },
                  { id: 'recent', label: 'Recent', icon: History },
                ].map(({ id, label, icon: Icon }) => {
                  const active = currentView === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setCurrentView(id)}
                      className={`relative flex items-center gap-2 px-4 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                        active ? 'text-slate-950' : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {active && (
                        <span className="absolute inset-0 rounded-full bg-slate-50 z-0 transition-all duration-200" />
                      )}
                      <Icon size={14} className="relative z-10" aria-hidden="true" />
                      <span className="relative z-10">{label}</span>
                    </button>
                  );
                })}
              </nav>

              <div className="w-60 flex items-center justify-end gap-2">
                {currentView !== 'jam' ? (
                  <div className="relative flex items-center w-full">
                    <Search size={14} className="absolute left-3.5 text-slate-400 pointer-events-none" aria-hidden="true" />
                    <input
                      type="text"
                      aria-label="Filter library songs"
                      placeholder="Filter tracks..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="w-full bg-black/45 border border-white/12 rounded-full pl-9 pr-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-400/70 transition-all"
                    />
                  </div>
                ) : (
                  <div className="flex items-center gap-2 text-[11px] font-mono text-slate-400 pr-2">
                    <span className={`w-2 h-2 rounded-full ${jamSummary.isPlaying ? 'bg-emerald-400 animate-pulse' : 'bg-slate-600'}`} />
                    <span className="truncate max-w-[180px]">
                      {jamSummary.videoId ? (jamSummary.title || 'Live Room') : 'Studio Ready'}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {currentView !== 'jam' && jamSummary.videoId && (
              <div className="max-w-7xl mx-auto flex justify-center mt-2">
                <button
                  type="button"
                  onClick={() => setCurrentView('jam')}
                  className="lusion-glass-subtle hover:bg-white/[0.09] px-3.5 py-1 rounded-full flex items-center gap-2 text-[11px] text-slate-200 cursor-pointer"
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${jamSummary.isPlaying ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
                  <span className="text-slate-400 uppercase tracking-wider font-mono text-[10px]">
                    {jamSummary.isPlaying ? 'Live Jam' : 'Paused'}
                  </span>
                  <span className="font-semibold truncate max-w-[220px]">{jamSummary.title}</span>
                  <ArrowUpRight size={12} className="text-emerald-400" />
                </button>
              </div>
            )}
          </header>
        )}

        {/* Main Workspace */}
        <div
          className={`flex flex-1 min-h-0 overflow-hidden ${
            isElectron && !isMobile ? 'gap-2 pr-2 pb-1' : ''
          }`}
        >
          {isElectron && !isMobile && (
            <Sidebar
              expanded={prefs.railExpanded}
              onSyncClick={handleStartSync}
              isSyncing={downloader.syncState.isRunning}
              recentCount={recentSongs.length}
              activeDownloadsCount={downloader.activeCount}
              remoteGuests={jamHost.remoteGuests}
              togetherLive={jamHost.togetherLive}
              currentView={currentView}
              setCurrentView={setCurrentView}
              ltActive={Boolean(jamHost.ltState?.roomState)}
              onOpenSettings={openSettings}
              settingsOpen={showSettings}
              onOpenSupport={() => setSupportOpen(true)}
              onOpenFeedback={() => {
                setUsageHours(loadFeedbackState().accumulatedSec / 3600);
                setFeedbackOpen(true);
              }}
            />
          )}

          {/* Framed StandardContentSurface (RoundedCornerShape(16.dp)) */}
          <main
            className={`flex-1 flex flex-col overflow-hidden min-w-0 relative m3-transition ${
              isElectron && !isMobile ? 'rounded-2xl' : ''
            }`}
            style={isElectron ? { background: 'var(--md-surface)' } : undefined}
          >
            {!isElectron && (
              <div className={currentView === 'jam' ? 'flex-1 flex flex-col min-h-0 overflow-hidden' : 'hidden'}>
                <Suspense fallback={null}>
                  <JamSessionView onStateSummary={setJamSummary} />
                </Suspense>
              </div>
            )}

            {isElectron && jamHost.isRelayHost && (jamHost.ltState?.pendingJoins?.length > 0 || (currentView !== 'jam' && jamHost.ltState?.suggestions?.length > 0)) && (
              <div
                className="mx-4 mt-3 px-4 py-2.5 rounded-2xl border flex flex-wrap items-center justify-between gap-2 shrink-0"
                style={{ background: 'color-mix(in srgb, var(--md-primary-container) 45%, var(--md-surface-container-low))', borderColor: 'var(--md-primary)' }}
              >
                <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: 'var(--md-on-surface)' }}>
                  <Wifi size={14} style={{ color: 'var(--md-primary)' }} />
                  {jamHost.ltState.pendingJoins.length > 0 ? (
                    <span>
                      <strong>{jamHost.ltState.pendingJoins[0].username}</strong> wants to join Listen Together
                      {jamHost.ltState.pendingJoins.length > 1 ? ` (+${jamHost.ltState.pendingJoins.length - 1} more)` : ''}
                    </span>
                  ) : (
                    <span>
                      New song suggestion: <strong>{jamHost.ltState.suggestions[0]?.track?.title}</strong>
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  {jamHost.ltState.pendingJoins.length > 0 ? (
                    <>
                      <button
                        type="button"
                        onClick={() => jamHost.ltApproveJoin(jamHost.ltState.pendingJoins[0].userId, true)}
                        className="px-3 py-1 rounded-full text-xs font-bold cursor-pointer"
                        style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => jamHost.ltApproveJoin(jamHost.ltState.pendingJoins[0].userId, false)}
                        className="px-3 py-1 rounded-full text-xs font-semibold cursor-pointer bg-red-500/20 text-red-300"
                      >
                        Reject
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setCurrentView('jam')}
                      className="px-3 py-1 rounded-full text-xs font-bold cursor-pointer"
                      style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                    >
                      Open Together
                    </button>
                  )}
                </div>
              </div>
            )}

            {isElectron && !dismissedSyncBanner && currentView !== 'downloads' && (
              <DownloadProgress
                syncState={downloader.syncState}
                activeCount={downloader.activeCount}
                onRetrySync={handleStartSync}
                onOpenConnect={() => { setConnectRetrySync(true); setConnectModalOpen(true); }}
                onPauseAll={downloader.pauseAll}
                onOpenDownloads={() => setCurrentView('downloads')}
                onDismiss={() => setDismissedSyncBanner(true)}
              />
            )}

            {isBrowseView && (
              <BrowseView
                viewMode={currentView}
                searchQuery={activeRoute.view === 'search' ? (activeRoute.detail?.query || '') : ''}
                searchNonce={activeRoute.view === 'search' ? (activeRoute.detail?.nonce || 0) : 0}
                detailTarget={activeRoute.view === 'detail' ? activeRoute.detail : null}
                currentSong={audio.currentSong}
                isPlaying={audio.isPlaying}
                librarySongs={librarySongs}
                allSongs={allSongs}
                onPlayTrack={handlePlayOnlineTrack}
                onPlayList={handlePlayOnlineList}
                onAddToQueue={handleAddToQueue}
                onAddToPlaylist={(song) => setPlaylistPickerSong(song)}
                onAddToTogether={handleAddToTogether}
                onEnqueueDownload={downloader.enqueue}
                onOpenDetail={handleOpenDetail}
                onSubmitSearch={handleSubmitOnlineSearch}
                onFillSearchQuery={(q) => {
                  setSearchDraft(q);
                  window.dispatchEvent(new Event('metrolist:focus-search'));
                }}
                onOpenSearchItem={handleOpenSearchItem}
                onStartArtistRadio={handleStartArtistRadio}
                onOpenArtist={handleArtistSearch}
                onNavigateExplore={() => setCurrentView('explore')}
                onBackFromDetail={goBack}
                downloadedIds={downloadedIds}
                downloadQueueMap={downloader.queueMap}
                showSpeedDialSurprise={prefs.showSpeedDialSurprise}
              />
            )}

            <Suspense fallback={null}>
              {currentView === 'library' && (
                <SongGrid
                  songs={mergedLibrarySongs}
                  loading={loading}
                  currentSong={audio.currentSong}
                  isPlaying={audio.isPlaying}
                  searchQuery={searchQuery}
                  setSearchQuery={setSearchQuery}
                  onPlay={(song, idx, list) => handlePlay(song, idx, list || mergedLibrarySongs)}
                  onAddToQueue={isElectron ? handleAddToQueue : undefined}
                  onAddToTogether={isElectron ? handleAddToTogether : undefined}
                  onDelete={deleteSong}
                  playlists={isElectron ? playlists : []}
                  onCreatePlaylist={isElectron ? handleCreatePlaylist : undefined}
                  onRenamePlaylist={isElectron ? handleRenamePlaylist : undefined}
                  onDeletePlaylist={isElectron ? handleDeletePlaylist : undefined}
                  onOpenAddToPlaylist={isElectron ? (song) => setPlaylistPickerSong(song) : undefined}
                  onRemoveFromPlaylist={isElectron ? handleRemoveFromPlaylist : undefined}
                  onReorderPlaylist={isElectron ? handleReorderPlaylist : undefined}
                  onSharePlaylist={isElectron && jamHost.isRelayRoom && jamHost.canControlRoom ? (pl) => jamHost.ltSyncPlaylistUpsert(pl) : undefined}
                  webMode={!isElectron}
                />
              )}

              {currentView === 'recent' && (
                <SongGrid
                  songs={recentSongs}
                  loading={loading}
                  currentSong={audio.currentSong}
                  isPlaying={audio.isPlaying}
                  searchQuery={searchQuery}
                  setSearchQuery={setSearchQuery}
                  onPlay={(song, idx, list) => handlePlay(song, idx, list || recentSongs)}
                  onAddToQueue={isElectron ? handleAddToQueue : undefined}
                  onAddToTogether={isElectron ? handleAddToTogether : undefined}
                  onOpenAddToPlaylist={isElectron ? (song) => setPlaylistPickerSong(song) : undefined}
                  onDelete={deleteSong}
                  onKeep={keepSong}
                  isRecentView={true}
                  webMode={!isElectron}
                />
              )}

              <ViewErrorBoundary viewKey={currentView}>
                {isElectron && currentView === 'downloads' && (
                  <DownloadManagerView
                    queue={downloader.queue}
                    onPause={downloader.pause}
                    onResume={downloader.resume}
                    onRetry={downloader.retry}
                    onCancel={downloader.cancel}
                    onPauseAll={downloader.pauseAll}
                    onResumeAll={downloader.resumeAll}
                    onClearCompleted={downloader.clearCompleted}
                  />
                )}

                {isElectron && currentView === 'jam' && (
                  <TogetherView
                    jamHost={jamHost}
                    currentSong={audio.currentSong}
                    isPlaying={audio.isPlaying}
                    queue={audio.queue}
                    currentIndex={audio.currentIndex}
                    playlists={playlists}
                    onPlayPlaylist={(pl, idx = 0) => {
                      const items = Array.isArray(pl?.items) ? pl.items : [];
                      if (items[idx]) handlePlay(items[idx], idx, items);
                    }}
                    onCreatePlaylist={handleCreatePlaylist}
                    onDeletePlaylist={handleDeletePlaylist}
                    onSharePlaylist={(pl) => jamHost.ltSyncPlaylistUpsert(pl)}
                    onExpandPlayer={openFullscreen}
                    onOpenBrowse={() => setCurrentView('home')}
                  />
                )}

                {currentView === 'stats' && (
                  <StatsView
                    songs={allSongs}
                    onPlay={(song, idx, list) => handlePlay(song, idx, list)}
                    currentSong={audio.currentSong}
                  />
                )}
              </ViewErrorBoundary>
            </Suspense>

            {isElectron && !isMobile && audio.currentSong && ((prefs.lyricsShowMiniCaption && !showLyricsDrawer && !showFullscreen) || miniPlayerOpen) && (
              <Suspense fallback={null}>
                <ActiveLyricsCaption
                  visible={true}
                  showVisual={Boolean(prefs.lyricsShowMiniCaption && !showLyricsDrawer && !showFullscreen)}
                  currentSong={audio.currentSong}
                  duration={audio.duration}
                  isPlaying={audio.isPlaying}
                  playbackRate={audio.playbackRate}
                  animationStyle={prefs.lyricsAnimationStyle || 'apple'}
                  isLightTheme={prefs.themeMode === 'light'}
                  subscribeTime={audio.subscribeTime}
                  getCurrentTime={audio.getCurrentTime}
                  onOpenLyrics={() => { setShowLyricsDrawer(true); setShowQueueDrawer(false); }}
                  onActiveLyricChange={miniPlayerOpen ? setMiniLyricText : undefined}
                />
              </Suspense>
            )}
          </main>

          {/* Docked Queue & Lyrics Side Sheets */}
          {isElectron && !isMobile && (
            <>
              <LyricsDrawer
                open={showLyricsDrawer}
                onClose={() => setShowLyricsDrawer(false)}
                currentSong={audio.currentSong}
                duration={audio.duration}
                isPlaying={audio.isPlaying}
                playbackRate={audio.playbackRate}
                subscribeTime={audio.subscribeTime}
                getCurrentTime={audio.getCurrentTime}
                onSeek={handleSeek}
                prefs={prefs}
                onUpdatePrefs={updatePrefs}
              />
              <QueueDrawer
                open={showQueueDrawer}
                onClose={() => setShowQueueDrawer(false)}
                queue={audio.queue}
                currentIndex={audio.currentIndex}
                autoRadio={audio.autoRadio}
                onToggleAutoRadio={() => audio.setAutoRadio((v) => !v)}
                onSelectTrack={(song, idx) => handlePlay(song, idx, audio.queue)}
                onRemoveTrack={handleRemoveFromQueue}
                onClearUpcoming={handleClearUpcoming}
              />
            </>
          )}
        </div>

        {/* Bottom Player */}
        <div className={!isElectron && currentView === 'jam' ? 'hidden' : 'w-full shrink-0 relative z-20'}>
          <PlayerBar
            isPlaying={audio.isPlaying}
            isLoadingStream={audio.isLoadingStream}
            currentSong={audio.currentSong}
            duration={audio.duration}
            volume={audio.volume}
            playbackRate={audio.playbackRate}
            isShuffle={audio.isShuffle}
            isLoop={audio.isLoop}
            sleepEndAt={audio.sleepEndAt}
            sleepRemainingSec={audio.sleepRemainingSec}
            subscribeTime={audio.subscribeTime}
            onTogglePlay={handleTogglePlay}
            onNext={handleNext}
            onPrev={handlePrev}
            onSeek={handleSeek}
            onVolumeChange={handleVolumeChange}
            onSpeedChange={audio.changeSpeed}
            onStartSleepTimer={audio.startSleepTimer}
            onSetSleepEndOfTrack={audio.setSleepEndOfTrack}
            onCancelSleepTimer={audio.cancelSleepTimer}
            onToggleShuffle={() => audio.setIsShuffle((v) => !v)}
            onToggleLoop={() => audio.setIsLoop((v) => !v)}
            onToggleQueue={() => { setShowQueueDrawer((v) => !v); setShowLyricsDrawer(false); }}
            onToggleLyrics={() => { setShowLyricsDrawer((v) => !v); setShowQueueDrawer(false); }}
            onExpand={openFullscreen}
            onArtistClick={handleArtistSearch}
            onDownloadCurrent={handleDownloadCurrent}
            isCurrentDownloaded={isCurrentDownloaded}
            isCurrentDownloading={isCurrentDownloading}
            showQueue={showQueueDrawer}
            showLyrics={showLyricsDrawer}
            miniPlayerOpen={miniPlayerOpen}
            onToggleMiniPlayer={isElectron ? handleToggleMiniPlayer : undefined}
            onAddCurrentToPlaylist={isElectron ? (song) => setPlaylistPickerSong(song) : undefined}
            webMode={!isElectron}
            isLightTheme={prefs.themeMode === 'light'}
          />
        </div>

        {/* Fullscreen Metrolist Player */}
        {mountFullscreen && (
          <Suspense fallback={null}>
            <NowPlayingOverlay
              open={showFullscreen}
              closing={fullscreenPhase === 'closing'}
              onClose={closeFullscreen}
              onExited={finishCloseFullscreen}
              currentSong={audio.currentSong}
              queue={audio.queue}
              currentIndex={audio.currentIndex}
              isPlaying={audio.isPlaying}
              isLoadingStream={audio.isLoadingStream}
              duration={audio.duration}
              volume={audio.volume}
              playbackRate={audio.playbackRate}
              isShuffle={audio.isShuffle}
              isLoop={audio.isLoop}
              backgroundStyle={prefs.playerBackgroundStyle}
              onChangeBackgroundStyle={(st) => updatePrefs({ playerBackgroundStyle: st })}
              sleepEndAt={audio.sleepEndAt}
              sleepRemainingSec={audio.sleepRemainingSec}
              onStartSleepTimer={audio.startSleepTimer}
              onCancelSleepTimer={audio.cancelSleepTimer}
              subscribeTime={audio.subscribeTime}
              getCurrentTime={audio.getCurrentTime}
              onTogglePlay={handleTogglePlay}
              onNext={handleNext}
              onPrev={handlePrev}
              onSeek={handleSeek}
              onVolumeChange={handleVolumeChange}
              onSpeedChange={audio.changeSpeed}
              onToggleShuffle={() => audio.setIsShuffle((v) => !v)}
              onToggleLoop={() => audio.setIsLoop((v) => !v)}
              onSelectQueueTrack={(song, idx) => handlePlay(song, idx, audio.queue)}
              onDownloadCurrent={handleDownloadCurrent}
              isCurrentDownloaded={isCurrentDownloaded}
              isCurrentDownloading={isCurrentDownloading}
              isLiked={isCurrentLiked}
              onToggleLike={isElectron ? handleToggleLike : undefined}
              onAddToPlaylist={isElectron ? (song) => setPlaylistPickerSong(song || audio.currentSong) : undefined}
              onStartSongRadio={isElectron ? handleStartSongRadio : undefined}
              onArtistClick={isElectron ? (artistName, artistId) => {
                closeFullscreen();
                handleArtistSearch(artistName, artistId);
              } : undefined}
              prefs={prefs}
              onUpdatePrefs={updatePrefs}
            />
          </Suspense>
        )}

        {/* Categorized Material 3 Settings Modal */}
        {isElectron && showSettings && (
          <Suspense fallback={null}>
            <SettingsOverlay
              open={showSettings}
              onClose={() => setShowSettings(false)}
              initialTab={settingsTab}
              prefs={prefs}
              onUpdatePrefs={updatePrefs}
              onResetPrefs={() => updatePrefs(DEFAULT_PREFS)}
              runtimeConfig={runtimeConfig}
              onSetGraphicsMode={(mode) => window.api?.runtime?.setGraphicsMode?.(mode, true)}
              hasAuth={hasAuth}
              onRefreshLogin={() => { setConnectRetrySync(false); setConnectModalOpen(true); }}
              onLogoutYtm={() => window.api?.ytm?.logout?.().then(() => setHasAuth(false))}
              onStartSync={handleStartSync}
              isSyncing={downloader.syncState.isRunning}
            />
          </Suspense>
        )}

        {isElectron && playlistPickerSong && (
          <Suspense fallback={null}>
            <PlaylistPickerModal
              song={playlistPickerSong}
              playlists={playlists}
              onClose={() => setPlaylistPickerSong(null)}
              onToggleSong={handleToggleSongInPlaylist}
              onCreateAndAdd={handleCreateAndAddSongToPlaylist}
            />
          </Suspense>
        )}

        {isElectron && connectModalOpen && (
          <Suspense fallback={null}>
            <ConnectYTMModal
              open={connectModalOpen}
              hasAuth={hasAuth}
              onClose={() => { setConnectModalOpen(false); setConnectRetrySync(false); }}
              onConnected={() => {
                setHasAuth(true);
                if (connectRetrySync) {
                  setConnectRetrySync(false);
                  handleStartSync();
                }
              }}
              onLoggedOut={() => setHasAuth(false)}
              onStartSync={handleStartSync}
            />
          </Suspense>
        )}

        {isElectron && supportOpen && (
          <Suspense fallback={null}>
            <SupportModal
              open={supportOpen}
              onClose={() => setSupportOpen(false)}
              onOpenFeedback={() => {
                setUsageHours(loadFeedbackState().accumulatedSec / 3600);
                setFeedbackOpen(true);
              }}
            />
          </Suspense>
        )}

        {isElectron && feedbackOpen && (
          <Suspense fallback={null}>
            <FeedbackPromptModal
              open={feedbackOpen}
              usageHours={usageHours}
              previousState={loadFeedbackState()}
              onClose={() => setFeedbackOpen(false)}
              onSnooze={() => {
                const cur = loadFeedbackState();
                saveFeedbackState({ ...cur, snoozeUntilSec: cur.accumulatedSec + COMMUNITY_CONFIG.snoozeSeconds });
                setFeedbackOpen(false);
              }}
              onDismissForever={() => {
                const cur = loadFeedbackState();
                saveFeedbackState({ ...cur, dismissedForever: true });
                setFeedbackOpen(false);
              }}
              onSubmitRating={(ratingVal, noteText, delivery = {}) => {
                const cur = loadFeedbackState();
                saveFeedbackState({
                  ...cur,
                  rated: true,
                  rating: ratingVal,
                  note: noteText,
                  submittedRemote: Boolean(delivery.submittedRemote),
                  lastDeliveryStatus: delivery.status || cur.lastDeliveryStatus || 'local-only',
                });
              }}
              onOpenSupport={() => setSupportOpen(true)}
            />
          </Suspense>
        )}

        {/* Mobile Bottom Nav */}
        {isMobile && (
          <nav
            aria-label="Mobile navigation"
            className={`flex items-center justify-around pt-1.5 pb-[max(0.6rem,env(safe-area-inset-bottom))] shrink-0 z-40 ${
              isElectron ? 'bg-[#111]/95 border-t border-white/10' : 'lusion-glass border-x-0 border-b-0 rounded-t-2xl'
            }`}
          >
            <button
              type="button"
              onClick={() => setCurrentView('jam')}
              className={`relative flex flex-col items-center gap-1 px-5 py-1.5 rounded-xl transition-colors cursor-pointer ${currentView === 'jam' ? 'text-emerald-400' : 'text-slate-400'}`}
            >
              <Wifi size={20} />
              <span className="text-[11px] font-semibold">Jam</span>
            </button>
            <button
              type="button"
              onClick={() => setCurrentView('library')}
              className={`flex flex-col items-center gap-1 px-5 py-1.5 rounded-xl transition-colors cursor-pointer ${currentView === 'library' ? 'text-white' : 'text-slate-400'}`}
            >
              <Library size={20} />
              <span className="text-[11px] font-semibold">Library</span>
            </button>
            <button
              type="button"
              onClick={() => setCurrentView('recent')}
              className={`flex flex-col items-center gap-1 px-5 py-1.5 rounded-xl transition-colors cursor-pointer ${currentView === 'recent' ? 'text-emerald-400' : 'text-slate-400'}`}
            >
              <History size={20} />
              <span className="text-[11px] font-semibold">Recent</span>
            </button>
          </nav>
        )}
      </div>
  );
}
