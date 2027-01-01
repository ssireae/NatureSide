import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { createSyncSocket } from '../utils/syncSocket';
import {
  Wifi, WifiOff, Search, Plus, SkipForward, SkipBack, Play, Pause,
  Music2, ListMusic, X, Check, Loader, Link as LinkIcon, Copy, Radio,
  Disc3, Volume2, VolumeX, Headphones, Sparkles, AlertTriangle, Minus,
  Clock, SlidersHorizontal, Trash2
} from 'lucide-react';
import { isElectron, getServerUrl } from '../utils/platform';
import { motion } from 'framer-motion';

const listContainerVariants = {
  hidden: { opacity: 0 },
  show: {
    opacity: 1,
    transition: { staggerChildren: 0.03 }
  }
};

const listItemVariants = {
  hidden: { opacity: 0, y: 10 },
  show: { opacity: 1, y: 0, transition: { duration: 0.2 } }
};

const QUICK_MOODS = [
  'Arijit Singh Hits',
  'Lo-fi Chill Beats',
  'Late Night Drive',
  'Bollywood Acoustic',
  'English Pop 2026',
];

const fmt = (s) => {
  if (!s || isNaN(s)) return '0:00';
  const total = Math.max(0, Math.floor(s));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
};

function ActivityBadge({ kind }) {
  const map = {
    connect: { Icon: Wifi, cls: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/25' },
    disconnect: { Icon: WifiOff, cls: 'bg-red-500/15 text-red-400 border-red-500/25' },
    track: { Icon: Music2, cls: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/25' },
    play: { Icon: Play, cls: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/25' },
    pause: { Icon: Pause, cls: 'bg-amber-500/15 text-amber-300 border-amber-500/25' },
    queue: { Icon: Plus, cls: 'bg-sky-500/15 text-sky-300 border-sky-500/25' },
    remove: { Icon: Minus, cls: 'bg-slate-500/15 text-slate-300 border-slate-500/25' },
    info: { Icon: Radio, cls: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/25' },
  };
  const { Icon, cls } = map[kind] || map.info;
  return (
    <div className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 ${cls}`}>
      <Icon size={14} aria-hidden="true" />
    </div>
  );
}

export default function JamSessionView({ onStateSummary } = {}) {
  const [isConnected, setIsConnected] = useState(false);
  const [jamState, setJamState] = useState({
    videoId: null,
    title: 'Nothing playing',
    artist: '',
    isPlaying: false,
    currentTime: 0,
    duration: 0,
  });
  const [queue, setQueue] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [activeTab, setActiveTab] = useState('search');
  const [isServerRunning, setIsServerRunning] = useState(false);
  const [serverStatus, setServerStatus] = useState({ isRunning: false, url: null });
  const [hostCode, setHostCode] = useState('1234');
  const [copied, setCopied] = useState(false);
  const [addedIds, setAddedIds] = useState({});
  const [isSeeking, setIsSeeking] = useState(false);
  const [seekValue, setSeekValue] = useState(0);

  // For browser visitors: track whether audio entry prompt was dismissed & whether audio is synced locally
  const [hasJoined, setHasJoined] = useState(isElectron);
  const [isAudioUnlocked, setIsAudioUnlocked] = useState(isElectron);
  const [isLocalMuted, setIsLocalMuted] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [isAuthError, setIsAuthError] = useState(false);
  const [authErrorMsg, setAuthErrorMsg] = useState('');
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);

  const [accessCode, setAccessCode] = useState(
    () => new URLSearchParams(window.location.search).get('code') || localStorage.getItem('jam_code') || ''
  );
  const [codeInput, setCodeInput] = useState('');

  const [notifications, setNotifications] = useState([
    { id: 'init', text: 'Welcome to the live Jam Session', kind: 'info', time: new Date() }
  ]);

  const addNotification = useCallback((text, kind = 'info') => {
    setNotifications(prev => [
      { id: `${Date.now()}-${Math.random()}`, text, kind, time: new Date() },
      ...prev
    ].slice(0, 50));
  }, []);

  const socketRef = useRef(null);
  const audioRef = useRef(null);
  const searchInputRef = useRef(null);
  const jamStateRef = useRef(jamState);
  const isSeekingRef = useRef(false);
  const lastVideoIdRef = useRef(null);
  const loadedKeyRef = useRef('');
  const loadedSrcRef = useRef('');
  const isLoadingAudioRef = useRef(false);

  const isAudioUnlockedRef = useRef(isElectron);
  const isLocalMutedRef = useRef(false);
  const autoplayBlockedRef = useRef(false);
  const playInFlightRef = useRef(false);
  const retryStateRef = useRef({ key: null, count: 0, timer: null });
  const lastDriftSeekAtRef = useRef(0);
  const artCardRef = useRef(null);

  const handleArtMove = useCallback((e) => {
    const el = artCardRef.current;
    if (!el) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const rect = el.getBoundingClientRect();
    const x = (e.clientX - rect.left) / Math.max(rect.width, 1) - 0.5;
    const y = (e.clientY - rect.top) / Math.max(rect.height, 1) - 0.5;
    el.style.transform = `perspective(900px) rotateX(${(-y * 9).toFixed(2)}deg) rotateY(${(x * 11).toFixed(2)}deg) scale3d(1.02,1.02,1.02)`;
  }, []);

  const handleArtLeave = useCallback(() => {
    if (artCardRef.current) {
      artCardRef.current.style.transform = 'perspective(900px) rotateX(0deg) rotateY(0deg) scale3d(1,1,1)';
    }
  }, []);

  const canSeekTo = (el, targetSec) => {
    if (!el || !isFinite(targetSec) || targetSec < 0) return false;
    if (!isFinite(el.duration) || el.duration <= 0 || targetSec > el.duration) return false;
    if (!el.seekable || el.seekable.length === 0) return false;
    for (let i = 0; i < el.seekable.length; i++) {
      if (targetSec >= el.seekable.start(i) && targetSec <= el.seekable.end(i)) {
        return true;
      }
    }
    return false;
  };

  useEffect(() => { jamStateRef.current = jamState; }, [jamState]);
  useEffect(() => {
    if (typeof onStateSummary === 'function') {
      onStateSummary({
        videoId: jamState.videoId,
        title: jamState.title,
        isPlaying: jamState.isPlaying,
      });
    }
  }, [onStateSummary, jamState.videoId, jamState.title, jamState.isPlaying]);
  useEffect(() => { isSeekingRef.current = isSeeking; }, [isSeeking]);
  useEffect(() => { isAudioUnlockedRef.current = isAudioUnlocked; }, [isAudioUnlocked]);
  useEffect(() => { isLocalMutedRef.current = isLocalMuted; }, [isLocalMuted]);

  const requestPlayback = useCallback(desired => {
    const socket = socketRef.current;
    const state = jamStateRef.current;
    if (!socket?.connected) return;
    if (state.generation != null) socket.emit('jam_set_playing', desired, state.generation);
    else if (state.isPlaying !== desired) socket.emit('jam_toggle_play');
  }, []);
  const requestNext = useCallback(() => {
    const socket = socketRef.current;
    if (socket?.connected) socket.emit('jam_skip', jamStateRef.current.generation);
  }, []);

  // Keyboard "/" shortcut on desktop Chrome to focus search
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault();
        setActiveTab('search');
        setTimeout(() => searchInputRef.current?.focus(), 40);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Local LAN Server status (Electron host only)
  const toggleServer = async () => {
    if (!isElectron || !window.api?.toggleServer) return;
    await window.api.toggleServer();
    const status = await window.api.getServerStatus();
    setServerStatus(status);
    setIsServerRunning(status.isRunning);
  };

  useEffect(() => {
    if (!isElectron) return;
    window.api?.getServerStatus?.().then(s => {
      setServerStatus(s);
      setIsServerRunning(s.isRunning);
    });
    window.api?.getTogetherConfig?.().then(cfg => {
      if (cfg && typeof cfg.accessCode === 'string') {
        setHostCode(cfg.accessCode);
      }
    });
    if (window.api?.onPublicUrlUpdated) {
      const unsub = window.api.onPublicUrlUpdated((url) => {
        setServerStatus(prev => ({ ...prev, url }));
      });
      return unsub;
    }
  }, []);

  const buildProxyStreamUrl = useCallback((videoId, generation = 0) => {
    const params = new URLSearchParams({ v: String(videoId) });
    if (generation != null) params.set('g', String(generation));
    if (accessCode) params.set('code', accessCode);
    return `${getServerUrl()}/api/stream-audio?${params.toString()}`;
  }, [accessCode]);

  const safePlayEl = useCallback((el, fromUserGesture = false) => {
    if (!el || isElectron || !isAudioUnlockedRef.current || isLocalMutedRef.current) return;
    if (fromUserGesture) {
      autoplayBlockedRef.current = false;
      setAutoplayBlocked(false);
    } else if (autoplayBlockedRef.current || playInFlightRef.current) {
      return;
    }
    el.muted = false;
    el.volume = 1;
    const playPromise = el.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playInFlightRef.current = true;
      playPromise.then(() => {
        playInFlightRef.current = false;
        autoplayBlockedRef.current = false;
        setAutoplayBlocked(false);
      }).catch((err) => {
        playInFlightRef.current = false;
        if (err?.name === 'NotAllowedError') {
          autoplayBlockedRef.current = true;
          setAutoplayBlocked(true);
          setIsLoadingAudio(false);
          isLoadingAudioRef.current = false;
        }
      });
    }
  }, []);

  // Single authoritative host-proxied <audio> loader (eliminates external CDN 403s & preserves gesture unlock)
  const loadAudioForVideo = useCallback((videoId, startTime = 0, shouldPlay = true, opts = {}) => {
    if (isElectron || !audioRef.current || !videoId) return;

    const el = audioRef.current;
    const generation = opts.generation ?? jamStateRef.current.generation ?? 0;
    const forceReload = Boolean(opts.forceReload);
    const streamKey = `${videoId}:${generation}`;
    const proxyUrl = buildProxyStreamUrl(videoId, generation);

    const isNewTrack = lastVideoIdRef.current !== videoId || loadedKeyRef.current !== streamKey;
    lastVideoIdRef.current = videoId;

    if (isNewTrack || forceReload || !loadedSrcRef.current || el.error) {
      if (retryStateRef.current.timer) {
        clearTimeout(retryStateRef.current.timer);
        retryStateRef.current.timer = null;
      }
      if (!forceReload) {
        retryStateRef.current = { key: streamKey, count: 0, timer: null };
      }
      lastDriftSeekAtRef.current = 0;
      if (!el.paused) {
        el.playbackRate = 1;
        el.pause();
      }
      loadedKeyRef.current = streamKey;
      loadedSrcRef.current = proxyUrl;
      el._targetStartTime = startTime;
      el.src = proxyUrl;
      el.load();

      if (shouldPlay && isAudioUnlockedRef.current && !isLocalMutedRef.current) {
        setIsLoadingAudio(true);
        isLoadingAudioRef.current = true;
      } else {
        setIsLoadingAudio(false);
        isLoadingAudioRef.current = false;
      }
    } else if (!el.seeking && Math.abs((el.currentTime || 0) - startTime) > 2.5 && canSeekTo(el, startTime)) {
      lastDriftSeekAtRef.current = Date.now();
      el.currentTime = startTime;
    }

    el.muted = isLocalMutedRef.current;
    el.playbackRate = 1;

    if (shouldPlay && isAudioUnlockedRef.current && !isLocalMutedRef.current) {
      if (el.paused) safePlayEl(el, Boolean(opts.fromUserGesture));
    } else {
      if (!el.paused) el.pause();
      setIsLoadingAudio(false);
      isLoadingAudioRef.current = false;
    }
  }, [buildProxyStreamUrl, safePlayEl]);

  // Background visibility, standalone-library mutual exclusion, & unmount cleanup
  useEffect(() => {
    if (isElectron) return undefined;
    const handleVisibility = () => {
      const el = audioRef.current;
      if (!el || !isAudioUnlockedRef.current || isLocalMutedRef.current) return;
      if (!document.hidden && jamStateRef.current.isPlaying && el.paused && !isLoadingAudioRef.current) {
        safePlayEl(el);
      }
    };
    const handleExternalPause = () => {
      setIsLocalMuted(true);
      isLocalMutedRef.current = true;
      setAutoplayBlocked(false);
      setIsLoadingAudio(false);
      isLoadingAudioRef.current = false;
      if (audioRef.current) {
        audioRef.current.muted = true;
        if (!audioRef.current.paused) audioRef.current.pause();
      }
    };

    const elAtMount = audioRef.current;
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('natureside:pause-web-jam', handleExternalPause);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('natureside:pause-web-jam', handleExternalPause);
      if (retryStateRef.current.timer) {
        clearTimeout(retryStateRef.current.timer);
        retryStateRef.current.timer = null;
      }
      if (elAtMount) {
        try {
          elAtMount.pause();
          elAtMount.removeAttribute('src');
          elAtMount.load();
        } catch { /* ignore */ }
      }
      loadedSrcRef.current = '';
      loadedKeyRef.current = '';
    };
  }, [safePlayEl]);

  // Socket.io connection
  useEffect(() => {
    const { socket, dispose } = createSyncSocket(getServerUrl(), {
      query: { code: accessCode },
      reconnection: true,
      reconnectionAttempts: 20,
      reconnectionDelay: 1500,
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      setIsConnected(true);
      setIsAuthError(false);
      setAuthErrorMsg('');
      retryStateRef.current.count = 0;
      if (accessCode) localStorage.setItem('jam_code', accessCode);
      addNotification('Connected to live Jam host', 'connect');
    });

    socket.on('disconnect', (reason) => {
      setIsConnected(false);
      if (reason === 'io server disconnect') {
        setIsAuthError(true);
        setAuthErrorMsg(accessCode ? 'Incorrect access code. Please check with your host.' : 'Host requires an access code to join.');
      }
      addNotification('Disconnected from Jam host', 'disconnect');
    });

    socket.on('connect_error', (err) => {
      setIsConnected(false);
      if (err.message.toLowerCase().includes('auth') || err.message.toLowerCase().includes('code')) {
        setIsAuthError(true);
        setAuthErrorMsg('Access code required to connect.');
      }
    });

    socket.on('jam_song_changed', (s) => {
      s = { ...s, lastUpdated: Date.now() };
      jamStateRef.current = s;
      setJamState(s);
      setSeekValue(s.currentTime || 0);
      if (s.videoId && s.videoId !== lastVideoIdRef.current) {
        addNotification(`Now playing: ${s.title}`, 'track');
      }
      if (!isElectron && s.videoId) {
        if (isAudioUnlockedRef.current && !isLocalMutedRef.current) {
          loadAudioForVideo(s.videoId, s.currentTime || 0, Boolean(s.isPlaying), { generation: s.generation });
        }
      }
    });

    socket.on('jam_state', (s) => {
      if (s.videoId !== jamStateRef.current.videoId || s.generation !== jamStateRef.current.generation) return;
      const prevPlaying = jamStateRef.current.isPlaying;
      s = { ...s, lastUpdated: Date.now() };
      jamStateRef.current = s;
      setJamState(s);
      if (!isSeekingRef.current) setSeekValue(s.currentTime);
      if (prevPlaying !== s.isPlaying) {
        addNotification(s.isPlaying ? 'Playback resumed' : 'Playback paused', s.isPlaying ? 'play' : 'pause');
      }
      const el = audioRef.current;
      if (!isElectron && isAudioUnlockedRef.current && !isLocalMutedRef.current && el) {
        if (s.isPlaying && (!loadedSrcRef.current || el.error)) {
          loadAudioForVideo(s.videoId, s.currentTime || 0, true, { generation: s.generation, forceReload: Boolean(el.error) });
          return;
        }
        if (s.isPlaying && el.paused && !el.ended && el.readyState >= 2) {
          safePlayEl(el);
        } else if (!s.isPlaying) {
          el.playbackRate = 1;
          if (!el.paused) el.pause();
          setIsLoadingAudio(false);
          isLoadingAudioRef.current = false;
        }
        // Gentle playback-rate micro-sync (1.2s..8.0s) instead of choppy seeks; hard-seek only on major host jumps (>8s)
        if (s.isPlaying && !isLoadingAudioRef.current && !el.seeking && el.readyState >= 2) {
          const now = Date.now();
          const signedDrift = s.currentTime - el.currentTime; // > 0 means browser is behind host
          const absDrift = Math.abs(signedDrift);
          if (absDrift > 8.0 && now - lastDriftSeekAtRef.current > 12000 && canSeekTo(el, s.currentTime)) {
            lastDriftSeekAtRef.current = now;
            el.playbackRate = 1;
            el.currentTime = s.currentTime;
          } else if (absDrift >= 1.2 && absDrift <= 8.0) {
            const targetRate = signedDrift > 0 ? 1.04 : 0.96;
            if (Math.abs(el.playbackRate - targetRate) > 0.005) el.playbackRate = targetRate;
          } else if (absDrift < 0.8 && el.playbackRate !== 1) {
            el.playbackRate = 1;
          }
        }
      }
    });

    socket.on('jam_seeked', ({ videoId, generation, currentTime }) => {
      if (isElectron || !isAudioUnlockedRef.current || isLocalMutedRef.current) return;
      if (videoId !== jamStateRef.current.videoId || generation !== jamStateRef.current.generation) return;
      const el = audioRef.current;
      if (el && loadedSrcRef.current && !el.seeking && canSeekTo(el, currentTime)) {
        lastDriftSeekAtRef.current = Date.now();
        el.playbackRate = 1;
        el.currentTime = currentTime;
        setSeekValue(currentTime);
      }
    });

    socket.on('jam_queue_updated', (newQueue) => {
      setQueue((prevQueue) => {
        if (newQueue.length > prevQueue.length) {
          const added = newQueue.filter(n => !prevQueue.some(p => p.videoId === n.videoId));
          added.forEach(item => addNotification(`Added to queue: ${item.title}`, 'queue'));
        } else if (newQueue.length < prevQueue.length) {
          const removed = prevQueue.filter(p => !newQueue.some(n => n.videoId === p.videoId));
          removed.forEach(item => addNotification(`Removed from queue: ${item.title}`, 'remove'));
        }
        return newQueue;
      });
    });

    socket.on('search_results', (r) => { setSearchResults(r); setIsSearching(false); setSearchError(''); });
    socket.on('search_error', (m) => { setSearchError(m); setIsSearching(false); });

    return dispose;
  }, [accessCode, loadAudioForVideo, safePlayEl, addNotification]);

  // MediaSession API (OS / Lock Screen controls)
  useEffect(() => {
    if (!('mediaSession' in navigator) || !jamState.videoId) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: jamState.title,
      artist: jamState.artist || 'NatureSide Jam',
      artwork: [
        { src: `https://img.youtube.com/vi/${jamState.videoId}/maxresdefault.jpg`, sizes: '1280x720', type: 'image/jpeg' },
        { src: `https://img.youtube.com/vi/${jamState.videoId}/mqdefault.jpg`, sizes: '320x180', type: 'image/jpeg' },
      ],
    });
    navigator.mediaSession.setActionHandler('play', () => requestPlayback(true));
    navigator.mediaSession.setActionHandler('pause', () => requestPlayback(false));
    navigator.mediaSession.setActionHandler('previoustrack', () => socketRef.current?.emit('jam_previous'));
    navigator.mediaSession.setActionHandler('nexttrack', requestNext);
    navigator.mediaSession.setActionHandler('seekto', (d) => {
      if (d.seekTime != null) socketRef.current?.emit('jam_seek', d.seekTime);
    });
    return () => {
      ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto'].forEach(a => {
        try { navigator.mediaSession.setActionHandler(a, null); } catch (err) { void err; }
      });
    };
  }, [jamState.videoId, jamState.title, jamState.artist, requestPlayback, requestNext]);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.playbackState = jamState.isPlaying ? 'playing' : 'paused';
  }, [jamState.isPlaying]);

  // Unlock browser audio synchronously within user click so mobile Safari/Chrome retains gesture token
  const unlockAudio = () => {
    setHasJoined(true);
    setIsAudioUnlocked(true);
    setIsLocalMuted(false);
    setAutoplayBlocked(false);
    autoplayBlockedRef.current = false;
    isAudioUnlockedRef.current = true;
    isLocalMutedRef.current = false;

    const el = audioRef.current;
    if (!el) return;
    try {
      el.muted = false;
      el.volume = 1;
      const s = jamStateRef.current;
      if (s?.videoId) {
        const elapsed = s.isPlaying && s.lastUpdated ? Math.max(0, Date.now() - s.lastUpdated) / 1000 : 0;
        const target = Math.min((s.currentTime || 0) + elapsed, s.duration || Infinity);
        loadAudioForVideo(s.videoId, target, Boolean(s.isPlaying), { generation: s.generation, fromUserGesture: true });
        return;
      }
      if (!loadedSrcRef.current) {
        el.src = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAAA';
        el.play().catch(() => {});
      }
    } catch (e) {
      console.error('[WebJam] Audio unlock error:', e);
    }
  };

  const joinRemoteOnly = () => {
    setHasJoined(true);
    setIsAudioUnlocked(false);
    setIsLocalMuted(true);
    isAudioUnlockedRef.current = false;
    isLocalMutedRef.current = true;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.muted = true;
    }
  };

  const toggleLocalAudioMode = () => {
    if (isLocalMuted || !isAudioUnlocked) {
      unlockAudio();
    } else {
      setIsLocalMuted(true);
      isLocalMutedRef.current = true;
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.muted = true;
      }
    }
  };

  const handleSubmitAccessCode = (e) => {
    e.preventDefault();
    const trimmed = codeInput.trim();
    if (!trimmed) return;
    localStorage.setItem('jam_code', trimmed);
    const url = new URL(window.location.href);
    url.searchParams.set('code', trimmed);
    window.history.replaceState({}, '', url.toString());
    setIsAuthError(false);
    setAuthErrorMsg('');
    setAccessCode(trimmed);
  };

  // Playback & search actions
  const triggerSearch = (queryStr) => {
    const q = (queryStr ?? searchQuery).trim();
    if (!q || !socketRef.current) return;
    setSearchQuery(q);
    setIsSearching(true);
    setSearchResults([]);
    setSearchError('');
    socketRef.current.emit('search_yt', q);
  };

  const doSearch = (e) => {
    e?.preventDefault();
    triggerSearch(searchQuery);
  };

  const addToQueue = (video) => {
    socketRef.current?.emit('jam_add_to_queue', video);
    setAddedIds(p => ({ ...p, [video.videoId]: true }));
    setTimeout(() => {
      setAddedIds(p => {
        const n = { ...p };
        delete n[video.videoId];
        return n;
      });
    }, 1800);
  };

  const togglePlay = () => requestPlayback(!jamStateRef.current.isPlaying);
  const skipNext = requestNext;
  const skipPrev = () => socketRef.current?.emit('jam_previous');
  const playNow = (video) => socketRef.current?.emit('jam_play_now', video);

  const onSeekStart = () => setIsSeeking(true);
  const onSeekChange = (e) => setSeekValue(Number(e.target.value));
  const onSeekEnd = (e) => {
    const t = Number(e.target.value);
    setIsSeeking(false);
    socketRef.current?.emit('jam_seek', t);
    if (!isElectron && audioRef.current && audioRef.current.src) {
      audioRef.current.currentTime = t;
    }
  };

  const thumb = jamState.videoId ? `https://img.youtube.com/vi/${jamState.videoId}/mqdefault.jpg` : null;
  const heroThumb = jamState.videoId ? `https://img.youtube.com/vi/${jamState.videoId}/hqdefault.jpg` : null;
  const displayedTime = isSeeking ? seekValue : jamState.currentTime;
  const progress = jamState.duration > 0 ? Math.min(100, Math.max(0, (displayedTime / jamState.duration) * 100)) : 0;

  const totalQueueDuration = useMemo(
    () => queue.reduce((acc, item) => acc + (Number(item.duration) || 0), 0),
    [queue]
  );

  const shareUrl = serverStatus.url
    ? `${serverStatus.url}/?code=${encodeURIComponent(hostCode || '')}`
    : '';

  // Reusable playback controls + seek bar block (rendered in desktop stage AND mobile dock)
  const renderControlsBlock = (compact = false) => (
    <div className="w-full">
      {/* Seek Timeline (Apple Fluid Expanding Track) */}
      <div className={compact ? 'mb-3' : 'mb-5'}>
        <div className="relative w-full py-2.5 group cursor-pointer flex items-center">
          <div className="w-full h-1.5 group-hover:h-2 group-active:h-2 bg-white/12 rounded-full relative overflow-visible transition-[height] duration-200">
            <div
              className="absolute top-0 left-0 h-full bg-gradient-to-r from-[#22c55e] via-emerald-400 to-cyan-400 rounded-full shadow-[0_0_16px_rgba(34,197,94,0.55)] transition-[width] duration-150"
              style={{ width: `${progress}%` }}
            />
            <div
              className="absolute top-1/2 -translate-y-1/2 w-3.5 h-3.5 bg-white rounded-full shadow-[0_2px_10px_rgba(0,0,0,0.65)] border border-emerald-300/70 transition-transform duration-150 scale-75 group-hover:scale-110 group-focus-within:scale-110"
              style={{ left: `calc(${progress}% - 7px)` }}
            />
          </div>
          <input
            type="range"
            aria-label="Seek track position"
            min={0}
            max={jamState.duration || 100}
            step={1}
            value={displayedTime}
            onMouseDown={onSeekStart}
            onTouchStart={onSeekStart}
            onChange={onSeekChange}
            onMouseUp={onSeekEnd}
            onTouchEnd={onSeekEnd}
            style={{ height: '100%' }}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
          />
        </div>
        <div className="flex justify-between text-[11px] text-slate-400 mt-0.5 font-mono tabular-nums">
          <span>{fmt(displayedTime)}</span>
          <span>{fmt(jamState.duration)}</span>
        </div>
      </div>

      {/* Buttons */}
      <div className="flex items-center justify-between gap-3">
        {compact ? (
          <div className="flex-1 min-w-0 flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl overflow-hidden bg-slate-900 shrink-0 border border-white/10 shadow-md flex items-center justify-center">
              {thumb ? (
                <img src={thumb} alt="" className="w-full h-full object-cover" />
              ) : (
                <Music2 size={16} className="text-slate-500" aria-hidden="true" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-slate-50 text-xs font-semibold truncate leading-tight">
                {jamState.videoId ? jamState.title : 'Nothing loaded'}
              </p>
              <p className="text-slate-400 text-[11px] truncate mt-0.5">
                {jamState.videoId ? (jamState.artist || 'Live Jam') : 'Queue songs to begin'}
              </p>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <SlidersHorizontal size={14} className="text-emerald-400" aria-hidden="true" />
            <span>{jamState.isPlaying ? 'Live Host Sync' : 'Host Paused'}</span>
          </div>
        )}

        <div className="flex items-center gap-3 shrink-0">
          <motion.button
            type="button"
            whileHover={{ scale: 1.08 }}
            whileTap={{ scale: 0.92 }}
            onClick={skipPrev}
            aria-label="Restart current track"
            className="w-10 h-10 rounded-full flex items-center justify-center text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            title="Restart track"
          >
            <SkipBack size={18} fill="currentColor" aria-hidden="true" />
          </motion.button>

          <motion.button
            type="button"
            whileHover={{ scale: 1.06 }}
            whileTap={{ scale: 0.94 }}
            onClick={togglePlay}
            aria-label={jamState.isPlaying ? 'Pause playback' : 'Play playback'}
            className="w-12 h-12 bg-[#22c55e] hover:bg-emerald-400 text-slate-950 rounded-full flex items-center justify-center transition-colors shadow-[0_8px_24px_rgba(34,197,94,0.35)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            title={jamState.isPlaying ? 'Pause' : 'Play'}
          >
            {isLoadingAudio ? (
              <Loader size={20} className="animate-spin text-slate-950" aria-hidden="true" />
            ) : jamState.isPlaying ? (
              <Pause size={20} fill="currentColor" aria-hidden="true" />
            ) : (
              <Play size={20} fill="currentColor" className="ml-0.5" aria-hidden="true" />
            )}
          </motion.button>

          <motion.button
            type="button"
            whileHover={{ scale: 1.08 }}
            whileTap={{ scale: 0.92 }}
            onClick={skipNext}
            aria-label="Skip to next track"
            className="w-10 h-10 rounded-full flex items-center justify-center text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            title="Skip track"
          >
            <SkipForward size={18} fill="currentColor" aria-hidden="true" />
          </motion.button>
        </div>
      </div>
    </div>
  );

  return (
    <div className={`jam-web-shell flex flex-col flex-1 min-h-0 h-full text-slate-50 overflow-hidden relative select-none ${isElectron ? 'bg-[#09090b]' : 'bg-transparent'}`}>
      {/* Dynamic blurred album artwork atmospheric layer over live WebGL Fluid */}
      {heroThumb && (
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none z-0 overflow-hidden"
        >
          <img
            src={heroThumb}
            alt=""
            className="w-full h-full object-cover opacity-[0.16] blur-3xl scale-125 transition-opacity duration-700"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-black/45 via-black/55 to-[#040407]/85" />
        </div>
      )}

      {/* Native <audio> for live browser playback */}
      {!isElectron && (
        <audio
          ref={audioRef}
          preload="auto"
          playsInline
          style={{ display: 'none' }}
          onError={() => {
            setIsLoadingAudio(false);
            isLoadingAudioRef.current = false;
            const el = audioRef.current;
            const s = jamStateRef.current;
            const vid = lastVideoIdRef.current;
            const key = `${vid}:${s.generation ?? 0}`;
            if (!vid || !el?.error || !loadedSrcRef.current || isLocalMutedRef.current) return;
            if (el.currentSrc && el.currentSrc.startsWith('data:')) return;

            if (retryStateRef.current.key !== key) {
              retryStateRef.current = { key, count: 0, timer: null };
            }
            if (retryStateRef.current.timer || retryStateRef.current.count >= 4) {
              console.warn('[WebJam] Stream retry limit reached for', vid);
              return;
            }
            const attempt = ++retryStateRef.current.count;
            const delayMs = [400, 1200, 2500, 4500][attempt - 1] || 2500;
            retryStateRef.current.timer = setTimeout(() => {
              retryStateRef.current.timer = null;
              if (lastVideoIdRef.current !== vid || isLocalMutedRef.current) return;
              const cur = jamStateRef.current;
              const elapsed = cur.isPlaying && cur.lastUpdated ? Math.max(0, Date.now() - cur.lastUpdated) / 1000 : 0;
              const target = Math.min((cur.currentTime || 0) + elapsed, cur.duration || Infinity);
              loadAudioForVideo(vid, target, Boolean(cur.isPlaying), { generation: cur.generation, forceReload: true });
            }, delayMs);
          }}
          onLoadedMetadata={() => {
            const el = audioRef.current;
            if (el) {
              if (el.currentSrc && el.currentSrc.startsWith('data:')) return;
              const s = jamStateRef.current;
              const elapsed = s.isPlaying && s.lastUpdated ? Math.max(0, Date.now() - s.lastUpdated) / 1000 : 0;
              const liveTarget = s.isPlaying && s.lastUpdated
                ? Math.min((s.currentTime || 0) + elapsed, s.duration || Infinity)
                : (el._targetStartTime ?? s.currentTime ?? 0);
              el._targetStartTime = undefined;
              if (liveTarget > 1.5 && Math.abs(el.currentTime - liveTarget) > 1.5 && canSeekTo(el, liveTarget)) {
                lastDriftSeekAtRef.current = Date.now();
                el.currentTime = liveTarget;
              }
            }
          }}
          onLoadedData={() => {
            const el = audioRef.current;
            if (!el || el.currentSrc?.startsWith('data:')) return;
            setIsLoadingAudio(false);
            isLoadingAudioRef.current = false;
            if (jamStateRef.current.isPlaying && el.paused && !el.ended && isAudioUnlockedRef.current && !isLocalMutedRef.current) {
              safePlayEl(el);
            }
          }}
          onCanPlay={() => {
            const el = audioRef.current;
            if (!el || el.currentSrc?.startsWith('data:')) return;
            setIsLoadingAudio(false);
            isLoadingAudioRef.current = false;
            if (retryStateRef.current.key === loadedKeyRef.current) {
              retryStateRef.current.count = 0;
            }
            if (jamStateRef.current.isPlaying && el.paused && !el.ended && isAudioUnlockedRef.current && !isLocalMutedRef.current) {
              safePlayEl(el);
            }
          }}
          onWaiting={() => {
            const el = audioRef.current;
            if (el && !el.currentSrc?.startsWith('data:') && !el.paused && loadedSrcRef.current) {
              setIsLoadingAudio(true);
              isLoadingAudioRef.current = true;
            }
          }}
          onPlaying={() => {
            const el = audioRef.current;
            if (!el || el.currentSrc?.startsWith('data:')) return;
            setIsLoadingAudio(false);
            isLoadingAudioRef.current = false;
            setAutoplayBlocked(false);
            if (retryStateRef.current.key === loadedKeyRef.current) {
              retryStateRef.current.count = 0;
            }
          }}
          onPause={() => {
            if (audioRef.current?.currentSrc?.startsWith('data:')) return;
            setIsLoadingAudio(false);
            isLoadingAudioRef.current = false;
          }}
          onEnded={() => {
            if (audioRef.current?.currentSrc?.startsWith('data:')) return;
            setIsLoadingAudio(false);
            isLoadingAudioRef.current = false;
          }}
        />
      )}

      {/* Access Code Modal (Browser) */}
      {isAuthError && !isElectron && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="access-code-heading"
          className="absolute inset-0 z-50 bg-black/75 backdrop-blur-2xl flex flex-col items-center justify-center p-6 text-center"
        >
          <div className="w-full max-w-sm lusion-glass rounded-[30px] p-7">
            <div className="w-14 h-14 bg-indigo-500/15 text-indigo-300 rounded-2xl flex items-center justify-center mx-auto mb-5 border border-indigo-500/25">
              <Wifi size={26} aria-hidden="true" />
            </div>
            <h2 id="access-code-heading" className="font-display text-2xl text-slate-50 mb-2">
              Enter Room Code
            </h2>
            <p className="text-slate-400 text-sm mb-6 leading-relaxed">
              {authErrorMsg || 'Enter the Access Code shown on the host PC to join this live session.'}
            </p>
            <form onSubmit={handleSubmitAccessCode} className="space-y-4">
              <div className="text-left">
                <label htmlFor="jam-access-code" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Session Access Code
                </label>
                <input
                  id="jam-access-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value)}
                  placeholder="e.g. 1234"
                  className="w-full bg-[#09090b] border border-white/15 rounded-2xl px-4 py-3.5 text-slate-50 text-center font-mono text-lg tracking-widest outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/30"
                />
              </div>
              <button
                type="submit"
                className="w-full bg-[#22c55e] hover:bg-emerald-400 text-slate-950 font-bold py-3.5 rounded-2xl active:scale-[0.98] transition-all shadow-[0_8px_24px_rgba(34,197,94,0.3)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                Join Session
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Sleek Entry / Audio Join Overlay (Browser) */}
      {!hasJoined && !isElectron && !isAuthError && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="join-jam-heading"
          className="absolute inset-0 z-40 bg-black/65 backdrop-blur-2xl flex flex-col items-center justify-center p-6 text-center"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ type: 'spring', stiffness: 320, damping: 26 }}
            className="w-full max-w-sm lusion-glass rounded-[30px] p-7"
          >
            {heroThumb ? (
              <div className="w-28 h-20 rounded-2xl overflow-hidden mx-auto mb-5 border border-white/20 shadow-[0_18px_40px_rgba(0,0,0,0.6)] relative">
                <img src={heroThumb} alt="" className="w-full h-full object-cover" />
                <div className="absolute inset-0 bg-black/20 flex items-center justify-center">
                  <div className="w-9 h-9 rounded-full bg-[#22c55e] text-slate-950 flex items-center justify-center shadow-lg">
                    <Play size={16} fill="currentColor" className="ml-0.5" aria-hidden="true" />
                  </div>
                </div>
              </div>
            ) : (
              <div className="w-20 h-20 bg-[#22c55e]/15 border border-[#22c55e]/30 rounded-full flex items-center justify-center mx-auto mb-5 shadow-[0_0_40px_rgba(34,197,94,0.25)]">
                <Headphones size={32} className="text-[#22c55e]" aria-hidden="true" />
              </div>
            )}

            <p className="text-[10px] font-mono uppercase tracking-[0.22em] text-emerald-400 mb-1">
              Spatial Sync Room
            </p>
            <h2 id="join-jam-heading" className="font-display text-2xl sm:text-3xl font-bold text-slate-50 mb-1.5 tracking-tight">
              Join NatureSide Jam
            </h2>
            <p className="text-slate-300 text-xs font-medium truncate px-2">
              {jamState.videoId ? `Now Playing: ${jamState.title}` : 'Live synchronized listening room'}
            </p>
            <p className="text-slate-400 text-xs mt-2 mb-6 leading-relaxed">
              Listen in real time on this browser or control the host queue silently.
            </p>

            <div className="space-y-3">
              <button
                type="button"
                onClick={unlockAudio}
                className="w-full py-3.5 px-5 bg-[#22c55e] hover:bg-emerald-400 text-slate-950 font-bold text-sm rounded-2xl transition-all active:scale-[0.98] shadow-[0_8px_24px_rgba(34,197,94,0.35)] flex items-center justify-center gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <Volume2 size={18} aria-hidden="true" />
                <span>Join &amp; Listen Live</span>
              </button>

              <button
                type="button"
                onClick={joinRemoteOnly}
                className="w-full py-3 px-5 bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-slate-200 font-semibold text-xs rounded-2xl transition-all active:scale-[0.98] flex items-center justify-center gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                <VolumeX size={15} aria-hidden="true" />
                <span>Remote Control Only (Mute Here)</span>
              </button>
            </div>
          </motion.div>
        </div>
      )}

      {/* Main Content Container */}
      <div className="flex-1 min-h-0 flex flex-col w-full max-w-7xl mx-auto px-4 sm:px-6 pt-3 sm:pt-4 pb-2 z-10 relative overflow-hidden">
        {/* Top Session Status Bar */}
        <div className="shrink-0 flex items-center justify-between gap-2 mb-3 sm:mb-4">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-gradient-to-br from-[#22c55e] to-emerald-700 flex items-center justify-center shadow-[0_6px_20px_rgba(34,197,94,0.25)] shrink-0">
              <Radio size={16} className="text-slate-950" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="font-display text-base sm:text-lg text-slate-50 tracking-wide whitespace-nowrap">Jam Session</h1>
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-semibold border shrink-0 ${
                    isConnected
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-red-500/15 text-red-300 border-red-500/30'
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${isConnected ? 'bg-emerald-400 animate-pulse' : 'bg-red-400'}`} />
                  {isConnected ? 'Synced' : 'Offline'}
                </span>
              </div>
              <p className="text-slate-400 text-[11px] sm:text-xs truncate">
                {queue.length > 0 ? `${queue.length} queued next` : 'Live queue sync'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {isElectron ? (
              <button
                type="button"
                onClick={toggleServer}
                className={`flex items-center gap-2 px-4 py-2 rounded-full text-xs font-bold border transition-all active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                  isServerRunning
                    ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300 shadow-[0_0_20px_rgba(34,197,94,0.18)]'
                    : 'bg-slate-50 text-slate-950 border-transparent hover:bg-white'
                }`}
              >
                <span className={`w-2 h-2 rounded-full ${isServerRunning ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
                {isServerRunning ? 'LIVE' : 'Go Live'}
              </button>
            ) : (
              <>
                {autoplayBlocked && isAudioUnlocked && !isLocalMuted && (
                  <button
                    type="button"
                    onClick={unlockAudio}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold bg-amber-500 text-slate-950 animate-pulse cursor-pointer shadow-lg"
                  >
                    <Volume2 size={14} aria-hidden="true" />
                    <span>Tap to Resume Audio</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={toggleLocalAudioMode}
                  aria-label={isLocalMuted || !isAudioUnlocked ? 'Enable live audio on this device' : 'Mute audio on this device'}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                    isLocalMuted || !isAudioUnlocked
                      ? 'bg-white/[0.06] border-white/10 text-slate-300 hover:bg-white/10'
                      : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20'
                  }`}
                >
                  {isLocalMuted || !isAudioUnlocked ? (
                    <>
                      <VolumeX size={14} aria-hidden="true" />
                      <span className="hidden sm:inline">Remote Mode</span>
                    </>
                  ) : (
                    <>
                      <Volume2 size={14} aria-hidden="true" />
                      <span className="hidden sm:inline">Audio Live</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    localStorage.removeItem('pc_server_url');
                    localStorage.removeItem('jam_code');
                    window.location.reload();
                  }}
                  className="px-2.5 sm:px-3 py-1.5 rounded-full text-[11px] sm:text-xs font-semibold bg-white/[0.06] hover:bg-white/12 border border-white/10 text-slate-300 hover:text-white transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                >
                  <span className="hidden sm:inline">Change </span>Host
                </button>
              </>
            )}
          </div>
        </div>

        {/* Host Live Link Banner (Electron only) */}
        {isElectron && isServerRunning && (
          <div className="shrink-0 mb-4 rounded-2xl bg-[#12121a]/90 border border-emerald-500/25 px-4 py-3 backdrop-blur-xl">
            {serverStatus.url ? (
              <div className="flex flex-col sm:flex-row items-center gap-3 justify-between">
                <div className="flex-1 flex items-center gap-2.5 min-w-0 w-full">
                  <LinkIcon size={14} className="text-emerald-400 shrink-0" aria-hidden="true" />
                  <code className="text-emerald-300 text-xs font-mono flex-1 truncate">{shareUrl}</code>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(shareUrl);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    }}
                    aria-label="Copy Jam invite link"
                    className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                  >
                    {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <div className="shrink-0 bg-white p-1 rounded-xl border border-emerald-500/25 shadow">
                  <img
                    src={`https://api.qrserver.com/v1/create-qr-code/?size=120x120&data=${encodeURIComponent(shareUrl)}`}
                    alt="QR code to join Jam Session"
                    className="w-12 h-12 object-contain"
                  />
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-emerald-300">
                <Loader size={14} className="animate-spin shrink-0" aria-hidden="true" />
                <span className="text-xs font-medium">Creating public Jam link...</span>
              </div>
            )}
          </div>
        )}

        {/* Responsive 2-Column Bento Stage on Desktop / Vertical Flow on Mobile */}
        <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-12 lg:gap-6 overflow-hidden">
          {/* LEFT STAGE: Now Playing Hero + Desktop Controls */}
          <div className="shrink-0 lg:col-span-5 lg:flex lg:flex-col lg:justify-between mb-3 lg:mb-0">
            <div className="lusion-glass rounded-[28px] p-3.5 sm:p-5 lg:p-6 lg:flex-1 lg:flex lg:flex-col lg:justify-between">
              {jamState.videoId ? (
                <div className="flex lg:flex-col items-center lg:items-stretch lg:my-auto gap-3.5 sm:gap-4 lg:gap-6">
                  {/* Artwork + Lusion Spatial Tilt Stage */}
                  <div
                    onMouseMove={handleArtMove}
                    onMouseLeave={handleArtLeave}
                    className="relative w-16 h-16 sm:w-20 sm:h-20 lg:w-full lg:h-auto lg:aspect-video lg:max-w-[380px] lg:mx-auto shrink-0 flex items-center justify-center"
                  >
                    {/* Luminous Apple Music backlight under artwork */}
                    {thumb && (
                      <div
                        aria-hidden="true"
                        className="hidden lg:block absolute -inset-3 rounded-3xl opacity-45 blur-2xl pointer-events-none transition-opacity duration-500"
                        style={{ backgroundImage: `url(${thumb})`, backgroundSize: 'cover', backgroundPosition: 'center' }}
                      />
                    )}
                    <div
                      ref={artCardRef}
                      style={{ transition: 'transform 0.35s cubic-bezier(0.22, 1, 0.36, 1)' }}
                      className="w-full h-full rounded-2xl lg:rounded-3xl overflow-hidden bg-slate-900 border border-white/20 shadow-[0_28px_56px_rgba(0,0,0,0.7)] relative z-10 will-change-transform"
                    >
                      {thumb ? (
                        <img
                          src={thumb}
                          alt={jamState.title}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center bg-slate-900">
                          <Music2 size={32} className="text-slate-600" aria-hidden="true" />
                        </div>
                      )}
                      {/* Subtle spinning disc badge in corner */}
                      <div
                        className="absolute bottom-2 right-2 sm:bottom-2.5 sm:right-2.5 w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-black/75 backdrop-blur-md border border-white/20 flex items-center justify-center shadow-lg"
                        style={{
                          animation: jamState.isPlaying ? 'spin 6s linear infinite' : 'none',
                        }}
                      >
                        <Disc3 size={15} className="text-emerald-400" aria-hidden="true" />
                      </div>
                    </div>
                  </div>

                  {/* Track Title & Equalizer */}
                  <div className="flex-1 min-w-0 flex flex-col justify-center lg:text-center">
                    <div className="flex items-center lg:justify-center gap-2 mb-1.5">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 text-[10px] font-bold uppercase tracking-widest">
                        {jamState.isPlaying ? 'Now Playing' : 'Paused'}
                      </span>
                      {jamState.isPlaying && (
                        <div className="flex items-end gap-[2.5px] h-3" aria-hidden="true">
                          {[0.15, 0.45, 0.75, 0.3].map((delay, index) => (
                            <motion.div
                              key={index}
                              animate={{ height: ['4px', '12px', '4px'] }}
                              transition={{ repeat: Infinity, duration: 0.75, delay }}
                              className="w-[2.5px] bg-[#22c55e] rounded-t-full"
                            />
                          ))}
                        </div>
                      )}
                    </div>
                    <h2 className="font-display text-slate-50 text-base sm:text-lg lg:text-2xl font-bold truncate leading-tight tracking-tight">
                      {jamState.title}
                    </h2>
                    <p className="text-slate-400 text-xs sm:text-sm font-medium truncate mt-0.5">
                      {jamState.artist || 'YouTube Music'}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex lg:flex-col items-center lg:justify-center gap-4 py-2 lg:py-12 lg:text-center">
                  <div className="w-16 h-16 lg:w-24 lg:h-24 bg-indigo-950/60 border border-indigo-500/25 rounded-2xl lg:rounded-3xl flex items-center justify-center shrink-0 shadow-inner">
                    <Sparkles size={26} className="text-indigo-300" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-slate-50 text-base lg:text-lg font-bold">Ready for the first track</h2>
                    <p className="text-slate-400 text-xs sm:text-sm mt-1 leading-relaxed max-w-xs mx-auto">
                      Pick a song to play or add it to the shared queue across every connected device.
                    </p>
                  </div>
                </div>
              )}

              {/* Desktop Inline Controls (hidden on mobile where dock appears below) */}
              <div className="hidden lg:block mt-6 pt-5 border-t border-white/10">
                {renderControlsBlock(false)}
              </div>
            </div>
          </div>

          {/* RIGHT HUB: Tabs + Search / Queue / Activity */}
          <div className="flex-1 min-h-0 lg:col-span-7 flex flex-col lusion-glass rounded-[28px] overflow-hidden">
            {/* Segmented Tab Strip */}
            <div role="tablist" aria-label="Jam views" className="shrink-0 flex items-center gap-1.5 p-2.5 sm:p-3 border-b border-white/[0.08] bg-black/25">
              {[
                { id: 'search', Icon: Search, label: 'Search' },
                { id: 'queue', Icon: ListMusic, label: queue.length > 0 ? `Queue (${queue.length})` : 'Queue' },
                { id: 'notifications', Icon: Radio, label: 'Activity' },
              ].map(({ id, Icon, label }) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(id)}
                    className={`relative flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3 sm:px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                      active ? 'text-slate-950' : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    {active && (
                      <motion.div
                        layoutId="jamTabPill"
                        className="absolute inset-0 bg-slate-50 rounded-full z-0 shadow"
                        transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                      />
                    )}
                    <span className="relative z-10 flex items-center gap-1.5 whitespace-nowrap">
                      <Icon size={14} aria-hidden="true" />
                      <span>{label}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Scrollable Tab Body */}
            <div className="flex-1 min-h-0 overflow-y-auto p-3.5 sm:p-4 scrollbar-none">
              {/* SEARCH TAB */}
              {activeTab === 'search' && (
                <div className="flex flex-col min-h-full">
                  <form onSubmit={doSearch} className="mb-3.5 sticky top-0 z-10">
                    <label htmlFor="jam-search-input" className="sr-only">Search YouTube songs or artists</label>
                    <div className="relative flex items-center gap-2">
                      <div className="relative flex-1 flex items-center">
                        <Search size={16} className="absolute left-3.5 text-slate-400 pointer-events-none" aria-hidden="true" />
                        <input
                          ref={searchInputRef}
                          id="jam-search-input"
                          type="text"
                          placeholder="Search songs or artists..."
                          value={searchQuery}
                          onChange={e => setSearchQuery(e.target.value)}
                          className="w-full bg-black/45 border border-white/12 rounded-2xl pl-10 pr-10 py-3 text-slate-100 text-sm outline-none focus:border-emerald-400/75 focus:ring-2 focus:ring-emerald-400/20 placeholder-slate-500 transition-all"
                          autoComplete="off"
                        />
                        {!searchQuery && (
                          <kbd
                            aria-hidden="true"
                            className="hidden sm:inline-flex items-center justify-center px-2 py-0.5 rounded-md bg-white/[0.07] border border-white/10 text-[10px] font-mono text-slate-400 absolute right-3 pointer-events-none"
                          >
                            /
                          </kbd>
                        )}
                        {searchQuery && (
                          <button
                            type="button"
                            aria-label="Clear search"
                            onClick={() => { setSearchQuery(''); setSearchResults([]); setSearchError(''); }}
                            className="absolute right-3 text-slate-400 hover:text-white p-1 rounded-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                          >
                            <X size={15} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                      <button
                        type="submit"
                        className="px-4 py-3 rounded-2xl bg-[#22c55e] hover:bg-emerald-400 text-slate-950 font-bold text-xs sm:text-sm shrink-0 transition-all active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                      >
                        Search
                      </button>
                    </div>
                  </form>

                  {/* Skeleton loading */}
                  {isSearching && (
                    <div className="flex flex-col gap-2.5" aria-busy="true">
                      {[...Array(5)].map((_, i) => (
                        <div key={i} className="flex items-center gap-3 p-2.5 animate-pulse bg-white/[0.03] border border-white/[0.05] rounded-2xl">
                          <div className="w-16 h-12 bg-slate-800 rounded-xl shrink-0" />
                          <div className="flex-1 space-y-2">
                            <div className="h-3.5 bg-slate-800 rounded-full w-3/4" />
                            <div className="h-2.5 bg-slate-800/70 rounded-full w-1/2" />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Error */}
                  {!isSearching && searchError && (
                    <div className="flex flex-col items-center py-12 text-center">
                      <div className="w-12 h-12 rounded-2xl bg-red-500/15 border border-red-500/25 flex items-center justify-center text-red-400 mb-3">
                        <AlertTriangle size={20} aria-hidden="true" />
                      </div>
                      <p className="text-red-300 text-sm font-semibold">{searchError}</p>
                      <button
                        type="button"
                        onClick={doSearch}
                        className="mt-4 px-5 py-2 bg-white/10 hover:bg-white/15 border border-white/10 text-slate-100 text-xs font-semibold rounded-full transition-colors cursor-pointer"
                      >
                        Retry Search
                      </button>
                    </div>
                  )}

                  {/* Results */}
                  {!isSearching && searchResults.length > 0 && (
                    <motion.div
                      variants={listContainerVariants}
                      initial="hidden"
                      animate="show"
                      className="flex flex-col gap-2"
                    >
                      {searchResults.map((res, i) => {
                        const added = addedIds[res.videoId];
                        return (
                          <motion.div
                            key={res.videoId || i}
                            variants={listItemVariants}
                            className="flex items-center gap-3 p-2.5 rounded-2xl lusion-glass-subtle hover:bg-white/[0.09] hover:border-white/20 apple-spring group"
                          >
                            <button
                              type="button"
                              onClick={() => playNow(res)}
                              aria-label={`Play ${res.title} now`}
                              className="relative w-16 h-12 rounded-xl overflow-hidden bg-slate-900 shrink-0 border border-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                            >
                              <img
                                src={res.thumbnail}
                                alt=""
                                className="w-full h-full object-cover"
                                onError={e => { e.target.style.display = 'none'; }}
                              />
                              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                <Play size={16} fill="white" className="text-white ml-0.5" aria-hidden="true" />
                              </div>
                              {res.duration && (
                                <span className="absolute bottom-1 right-1 bg-black/80 text-[9px] font-mono text-slate-100 px-1 py-0.5 rounded">
                                  {fmt(res.duration)}
                                </span>
                              )}
                            </button>

                            <div className="flex-1 min-w-0">
                              <p className="text-slate-100 text-sm font-semibold truncate leading-snug">
                                {res.title}
                              </p>
                              <p className="text-slate-400 text-xs truncate mt-0.5">
                                {res.channel}
                              </p>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => playNow(res)}
                                title="Play immediately"
                                aria-label={`Play ${res.title} immediately`}
                                className="w-9 h-9 rounded-full bg-white/[0.07] hover:bg-white/[0.15] text-slate-200 flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                              >
                                <Play size={14} fill="currentColor" className="ml-0.5" aria-hidden="true" />
                              </button>
                              <motion.button
                                type="button"
                                whileTap={{ scale: 0.92 }}
                                onClick={() => addToQueue(res)}
                                title={added ? 'Added to queue' : 'Add to queue'}
                                aria-label={added ? `Added ${res.title} to queue` : `Add ${res.title} to queue`}
                                className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                                  added
                                    ? 'bg-[#22c55e] text-slate-950'
                                    : 'bg-emerald-500/15 text-emerald-300 hover:bg-[#22c55e] hover:text-slate-950 border border-emerald-500/25'
                                }`}
                              >
                                {added ? <Check size={15} className="stroke-[2.5px]" aria-hidden="true" /> : <Plus size={16} className="stroke-[2.5px]" aria-hidden="true" />}
                              </motion.button>
                            </div>
                          </motion.div>
                        );
                      })}
                    </motion.div>
                  )}

                  {/* Empty State + Quick Mood Chips */}
                  {!isSearching && !searchError && searchResults.length === 0 && (
                    <div className="flex flex-col items-center justify-center py-2 sm:py-10 text-center my-auto">
                      <div className="w-10 h-10 sm:w-14 sm:h-14 bg-white/[0.04] border border-white/10 rounded-2xl flex items-center justify-center mb-2.5 sm:mb-4 text-emerald-400">
                        <Search size={18} aria-hidden="true" />
                      </div>
                      <p className="text-slate-100 font-bold text-sm sm:text-base">Queue up a track</p>
                      <p className="text-slate-400 text-xs mt-1 max-w-xs leading-relaxed">
                        Search any YouTube song or tap a quick vibe below to start jamming.
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2 mt-3 sm:mt-4 max-w-md pb-1">
                        {QUICK_MOODS.map((mood) => (
                          <button
                            key={mood}
                            type="button"
                            onClick={() => triggerSearch(mood)}
                            className="px-2.5 sm:px-3 py-1.5 rounded-full text-[11px] sm:text-xs font-medium bg-white/[0.05] hover:bg-emerald-500/15 border border-white/10 hover:border-emerald-500/30 text-slate-300 hover:text-emerald-300 whitespace-nowrap transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                          >
                            {mood}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* QUEUE TAB */}
              {activeTab === 'queue' && (
                <div className="h-full">
                  {queue.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-16 text-center">
                      <div className="w-14 h-14 bg-white/[0.04] border border-white/10 rounded-2xl flex items-center justify-center mb-4 text-slate-400">
                        <ListMusic size={22} aria-hidden="true" />
                      </div>
                      <p className="text-slate-100 font-bold text-base">Shared queue is empty</p>
                      <p className="text-slate-400 text-xs mt-1">Add tracks from Search to line them up next.</p>
                      <button
                        type="button"
                        onClick={() => setActiveTab('search')}
                        className="mt-5 px-5 py-2.5 bg-slate-50 hover:bg-white text-slate-950 text-xs font-bold rounded-full active:scale-95 transition-all cursor-pointer"
                      >
                        Find Songs
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-col">
                      <div className="flex items-center justify-between mb-3 px-1">
                        <p className="text-slate-400 text-[11px] font-semibold uppercase tracking-wider">
                          Up Next · {queue.length} {queue.length === 1 ? 'track' : 'tracks'}
                        </p>
                        {totalQueueDuration > 0 && (
                          <span className="inline-flex items-center gap-1 text-slate-400 text-[11px] font-mono">
                            <Clock size={12} aria-hidden="true" />
                            {fmt(totalQueueDuration)} total
                          </span>
                        )}
                      </div>
                      <motion.div
                        variants={listContainerVariants}
                        initial="hidden"
                        animate="show"
                        className="flex flex-col gap-2"
                      >
                        {queue.map((s, i) => (
                          <motion.div
                            key={`${s.videoId || 'q'}-${i}`}
                            variants={listItemVariants}
                            className="flex items-center gap-3 p-2.5 rounded-2xl lusion-glass-subtle hover:bg-white/[0.09] hover:border-white/20 apple-spring group"
                          >
                            <span className="text-slate-500 text-xs font-mono w-5 text-center shrink-0 font-bold">
                              {i + 1}
                            </span>
                            <div className="w-11 h-11 rounded-xl overflow-hidden bg-slate-900 shrink-0 border border-white/10">
                              <img
                                src={`https://img.youtube.com/vi/${s.videoId}/mqdefault.jpg`}
                                alt=""
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-slate-100 text-sm font-semibold truncate leading-tight">{s.title}</p>
                              <p className="text-slate-400 text-xs truncate mt-0.5">{s.channel}</p>
                            </div>
                            {s.duration && (
                              <span className="text-slate-400 text-xs font-mono shrink-0">{fmt(s.duration)}</span>
                            )}
                            <button
                              type="button"
                              onClick={() => playNow(s)}
                              aria-label={`Play ${s.title} now`}
                              className="w-8 h-8 rounded-full bg-white/[0.06] hover:bg-[#22c55e] text-slate-300 hover:text-slate-950 flex items-center justify-center shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                            >
                              <Play size={13} fill="currentColor" className="ml-0.5" aria-hidden="true" />
                            </button>
                          </motion.div>
                        ))}
                      </motion.div>
                    </div>
                  )}
                </div>
              )}

              {/* ACTIVITY LOG TAB */}
              {activeTab === 'notifications' && (
                <div className="h-full">
                  {notifications.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-16 text-center">
                      <div className="w-14 h-14 bg-white/[0.04] border border-white/10 rounded-2xl flex items-center justify-center mb-4 text-slate-400">
                        <Radio size={22} aria-hidden="true" />
                      </div>
                      <p className="text-slate-100 font-bold text-base">No activity yet</p>
                      <p className="text-slate-400 text-xs mt-1">Session events will show up here in real time.</p>
                    </div>
                  ) : (
                    <div className="flex flex-col">
                      <div className="flex items-center justify-between mb-3 px-1">
                        <p className="text-slate-400 text-[11px] font-semibold uppercase tracking-wider">
                          Session Activity ({notifications.length})
                        </p>
                        <button
                          type="button"
                          onClick={() => setNotifications([])}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-400 hover:text-red-300 transition-colors cursor-pointer"
                        >
                          <Trash2 size={12} aria-hidden="true" />
                          Clear
                        </button>
                      </div>
                      <motion.div
                        variants={listContainerVariants}
                        initial="hidden"
                        animate="show"
                        className="flex flex-col gap-2"
                      >
                        {notifications.map((n) => (
                          <motion.div
                            key={n.id}
                            variants={listItemVariants}
                            className="flex items-center gap-3 p-3 rounded-2xl bg-white/[0.03] border border-white/[0.06]"
                          >
                            <ActivityBadge kind={n.kind} />
                            <div className="flex-1 min-w-0">
                              <p className="text-slate-100 text-xs sm:text-sm font-medium leading-snug">{n.text}</p>
                              <p className="text-slate-500 text-[11px] mt-0.5 font-mono tabular-nums">
                                {n.time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                              </p>
                            </div>
                          </motion.div>
                        ))}
                      </motion.div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* MOBILE / TABLET FLOATING CONTROL DOCK (Flows cleanly inside flex layout — never overlaps bottom nav!) */}
      <div className="lg:hidden shrink-0 px-3 sm:px-6 pb-3 pt-1.5 z-20">
        <div className="lusion-glass rounded-[24px] px-4 py-3 max-w-2xl mx-auto">
          {renderControlsBlock(true)}
        </div>
      </div>
    </div>
  );
}
