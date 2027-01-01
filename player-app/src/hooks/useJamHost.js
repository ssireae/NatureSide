import { useState, useEffect, useRef, useCallback } from 'react';
import { createSyncSocket } from '../utils/syncSocket';
import { isElectron, resolveElectronServerUrl } from '../utils/platform';
import { ListenTogetherManager } from '../lt/ListenTogetherManager';

function toJamTrackPayload(song) {
  if (!song) return null;
  const videoId = song.videoId || song.id;
  if (!videoId) return null;
  return {
    videoId,
    title: song.title || 'Unknown',
    channel: song.artist || song.channel || 'Unknown Artist',
    duration: song.duration || null,
    thumbnail:
      song.thumbnailLarge ||
      song.albumArtLarge ||
      song.thumbnail ||
      song.albumArt ||
      `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
  };
}

function fromJamTrack(t) {
  if (!t || !t.videoId) return null;
  return {
    type: 'song',
    id: t.videoId,
    videoId: t.videoId,
    title: t.title || 'Unknown',
    artist: t.channel || t.artist || 'YouTube Music',
    duration: t.duration || 0,
    thumbnail: t.thumbnail || `https://img.youtube.com/vi/${t.videoId}/mqdefault.jpg`,
    thumbnailLarge: t.thumbnail || `https://img.youtube.com/vi/${t.videoId}/hqdefault.jpg`,
    source: 'jam',
  };
}

/**
 * Unified Electron Host + Metrolist-Style Listen Together Client Bridge.
 * Drives the SAME single `useAudio` player so Home, Search, Library, Fullscreen,
 * Lyrics, Queue, LAN companions, and remote WebSocket Relay rooms stay synchronized.
 */
export function useJamHost({
  currentSong,
  isPlaying,
  isLoadingStream = false,
  duration,
  volume = 1,
  getCurrentTime,
  onRemoteTrack,
  onRemotePlayPause,
  onRemoteSeek,
  onRemoteQueue,
  onRemoteVolume,
  onRemotePlayNext,
  onRemoteAddToQueue,
  onRemotePlaylistsUpdated,
} = {}) {
  const socketRef = useRef(null);
  const ltRef = useRef(null);

  const [connected, setConnected] = useState(false);
  const [lanGuests, setLanGuests] = useState(0);
  const [togetherLive, setTogetherLiveState] = useState(true);
  const togetherLiveRef = useRef(true);
  const setTogetherLive = useCallback((v) => {
    const next = typeof v === 'function' ? v(togetherLiveRef.current) : Boolean(v);
    togetherLiveRef.current = next;
    setTogetherLiveState(next);
  }, []);

  const [jamState, setJamState] = useState({
    generation: 0,
    videoId: null,
    title: 'Nothing playing yet',
    artist: '',
    thumbnail: '',
    isPlaying: false,
    currentTime: 0,
    duration: 0,
  });
  const [jamQueue, setJamQueue] = useState([]);
  const [notifications, setNotifications] = useState([
    { id: 'init', text: 'Listen Together ready — host via relay or share Same Wi-Fi link.', kind: 'info', time: new Date() },
  ]);

  const [ltConfig, setLtConfig] = useState({
    enabled: true,
    username: 'Listener',
    activeServerUrl: '',
    customServers: [],
    autoApprove: false,
    allowGuestControls: true,
    syncHostVolume: false,
    accessCode: '',
  });
  const ltConfigRef = useRef(ltConfig);
  useEffect(() => { ltConfigRef.current = ltConfig; }, [ltConfig]);

  const [ltState, setLtState] = useState({
    connectionState: 'disconnected',
    connectionError: '',
    serverUrl: '',
    userId: null,
    username: '',
    isHost: false,
    canControl: false,
    roomState: null,
    pendingRequest: null,
    pendingJoins: [],
    suggestions: [],
    rttMs: 0,
    clockOffsetMs: 0,
    capabilities: [],
  });
  const ltStateRef = useRef(ltState);
  useEffect(() => { ltStateRef.current = ltState; }, [ltState]);

  const [barrierStatus, setBarrierStatus] = useState('idle'); // 'idle' | 'buffering' | 'synced'
  const barrierRevisionRef = useRef(null);
  const barrierReadyTimerRef = useRef(null);
  const suppressHostSyncUntilRef = useRef(0);

  const jamRef = useRef(jamState);
  const queueRef = useRef([]);
  const currentSongRef = useRef(currentSong);
  const isPlayingRef = useRef(isPlaying);
  const isLoadingStreamRef = useRef(isLoadingStream);
  const durationRef = useRef(duration);
  const volumeRef = useRef(volume);
  const getCurrentTimeRef = useRef(getCurrentTime);
  const pendingTokensRef = useRef(new Set());
  const lastLocalPlaySyncRef = useRef({ desired: null, at: 0 });
  const lastSyncTrackAtRef = useRef(0);

  const callbacksRef = useRef({
    onRemoteTrack,
    onRemotePlayPause,
    onRemoteSeek,
    onRemoteQueue,
    onRemoteVolume,
    onRemotePlayNext,
    onRemoteAddToQueue,
    onRemotePlaylistsUpdated,
  });
  useEffect(() => {
    callbacksRef.current = {
      onRemoteTrack,
      onRemotePlayPause,
      onRemoteSeek,
      onRemoteQueue,
      onRemoteVolume,
      onRemotePlayNext,
      onRemoteAddToQueue,
      onRemotePlaylistsUpdated,
    };
  }, [onRemoteTrack, onRemotePlayPause, onRemoteSeek, onRemoteQueue, onRemoteVolume, onRemotePlayNext, onRemoteAddToQueue, onRemotePlaylistsUpdated]);

  const issueClientToken = useCallback(() => {
    const token = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    pendingTokensRef.current.add(token);
    if (pendingTokensRef.current.size > 36) {
      const oldest = pendingTokensRef.current.values().next().value;
      pendingTokensRef.current.delete(oldest);
    }
    return token;
  }, []);

  useEffect(() => { currentSongRef.current = currentSong; }, [currentSong]);
  useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);
  useEffect(() => { isLoadingStreamRef.current = Boolean(isLoadingStream); }, [isLoadingStream]);
  useEffect(() => { durationRef.current = duration; }, [duration]);
  useEffect(() => { volumeRef.current = volume; }, [volume]);
  useEffect(() => { getCurrentTimeRef.current = getCurrentTime; }, [getCurrentTime]);

  const addLog = useCallback((text, kind = 'info') => {
    setNotifications((prev) => [
      { id: `${Date.now()}-${Math.random()}`, text, kind, time: new Date() },
      ...prev,
    ].slice(0, 60));
  }, []);

  const clearBarrierWatch = useCallback(() => {
    if (barrierReadyTimerRef.current) {
      clearTimeout(barrierReadyTimerRef.current);
      barrierReadyTimerRef.current = null;
    }
    barrierRevisionRef.current = null;
  }, []);

  const scheduleBufferReadyCheck = useCallback((revision, delayMs = 150) => {
    clearBarrierWatch();
    barrierRevisionRef.current = revision;
    let attempts = 0;
    const poll = () => {
      attempts += 1;
      if (barrierRevisionRef.current !== revision) return;
      if (!isLoadingStreamRef.current || attempts >= 16) {
        barrierRevisionRef.current = null;
        ltRef.current?.signalBufferReady(revision);
        return;
      }
      barrierReadyTimerRef.current = setTimeout(poll, 250);
    };
    barrierReadyTimerRef.current = setTimeout(poll, delayMs);
  }, [clearBarrierWatch]);

  // Load persisted Together config once
  useEffect(() => {
    if (!isElectron || !window.api?.getTogetherConfig) return;
    window.api.getTogetherConfig()
      .then((cfg) => {
        if (cfg && typeof cfg === 'object') {
          setLtConfig((prev) => ({ ...prev, ...cfg }));
        }
      })
      .catch(() => {});
  }, []);

  const saveTogetherConfig = useCallback(async (patch = {}) => {
    if (isElectron && window.api?.saveTogetherConfig) {
      const res = await window.api.saveTogetherConfig(patch);
      if (res?.config) {
        setLtConfig(res.config);
        return res.config;
      }
    }
    const next = { ...ltConfigRef.current, ...patch };
    setLtConfig(next);
    return next;
  }, []);

  // Initialize ListenTogetherManager lazily (zero idle connections until Create/Join)
  useEffect(() => {
    if (!isElectron) return;
    const lt = new ListenTogetherManager({
      onStateChange: (snap) => {
        setLtState(snap);
      },
      onLog: (text, kind) => addLog(text, kind),
      onRoomEntered: (roomState, isHostNow) => {
        setTogetherLive(true);
        if (Array.isArray(roomState?.playlists) && roomState.playlists.length > 0) {
          callbacksRef.current.onRemotePlaylistsUpdated?.({
            action: 'sync_snapshot',
            playlists: roomState.playlists,
          });
        }
        if (isHostNow) {
          if (currentSongRef.current) {
            const upcoming = queueRef.current;
            lt.publishTrack(currentSongRef.current, upcoming, {
              positionSec: getCurrentTimeRef.current?.() || 0,
              useBarrier: false,
            });
          }
          return;
        }
        if (roomState?.currentTrack?.videoId) {
          const track = fromJamTrack(roomState.currentTrack);
          const upcoming = (roomState.queue || []).map(fromJamTrack).filter(Boolean);
          const startSec = lt.projectedPositionSec(roomState);
          suppressHostSyncUntilRef.current = Date.now() + 2500;
          callbacksRef.current.onRemoteTrack?.(track, [track, ...upcoming], Boolean(roomState.isPlaying), startSec);
        } else if (Array.isArray(roomState?.queue) && roomState.queue.length > 0) {
          const upcoming = roomState.queue.map(fromJamTrack).filter(Boolean);
          callbacksRef.current.onRemoteQueue?.(upcoming);
        }
        if (ltConfigRef.current.syncHostVolume && typeof roomState?.volume === 'number') {
          callbacksRef.current.onRemoteVolume?.(roomState.volume);
        }
      },
      onTrackChanged: ({ track, queue, revision, barrier, isPlaying: shouldPlay, positionSec, actorUserId, actorName, clientToken }) => {
        if (clientToken && pendingTokensRef.current.has(clientToken)) {
          pendingTokensRef.current.delete(clientToken);
          if (barrier) {
            setBarrierStatus('buffering');
            callbacksRef.current.onRemotePlayPause?.(false);
            scheduleBufferReadyCheck(revision, 180);
          }
          return;
        }
        const remoteSong = fromJamTrack(track);
        const upcoming = (queue || []).map(fromJamTrack).filter(Boolean);
        queueRef.current = queue || [];
        setJamQueue(queue || []);
        if (remoteSong) {
          if (actorUserId && actorUserId !== lt.userId && actorName) {
            addLog(`${actorName} switched to "${remoteSong.title}"`, 'track');
          }
          suppressHostSyncUntilRef.current = Date.now() + 2500;
          if (barrier) setBarrierStatus('buffering');
          callbacksRef.current.onRemoteTrack?.(remoteSong, [remoteSong, ...upcoming], !barrier && shouldPlay, positionSec);
          if (barrier) {
            scheduleBufferReadyCheck(revision, 220);
          }
        }
      },
      onBarrierComplete: (_rev, startPosSec = 0) => {
        clearBarrierWatch();
        setBarrierStatus('synced');
        suppressHostSyncUntilRef.current = Date.now() + 1400;
        if (lt.roomState?.isPlaying === false) {
          callbacksRef.current.onRemotePlayPause?.(false);
        } else {
          const cur = getCurrentTimeRef.current?.() || 0;
          if (Math.abs(cur - (startPosSec || 0)) > 0.35) {
            callbacksRef.current.onRemoteSeek?.(startPosSec || 0);
          }
          callbacksRef.current.onRemotePlayPause?.(true);
        }
        setTimeout(() => setBarrierStatus((prev) => (prev === 'synced' ? 'idle' : prev)), 2500);
      },
      onPlaybackSync: ({ action, isPlaying: shouldPlay, positionSec, queue, volume: hostVol, actorUserId, actorName, clientToken }) => {
        if (clientToken && pendingTokensRef.current.has(clientToken)) {
          pendingTokensRef.current.delete(clientToken);
          return;
        }
        suppressHostSyncUntilRef.current = Date.now() + 1400;
        if (action === 'pause') {
          clearBarrierWatch();
          setBarrierStatus('idle');
        }
        if (action === 'sync_queue' && Array.isArray(queue)) {
          queueRef.current = queue;
          setJamQueue(queue);
          callbacksRef.current.onRemoteQueue?.(queue.map(fromJamTrack).filter(Boolean));
          return;
        }
        if (action === 'sync_volume') {
          if ((ltConfigRef.current.syncHostVolume || lt.isHost) && typeof hostVol === 'number') {
            callbacksRef.current.onRemoteVolume?.(hostVol);
          }
          return;
        }
        if (action === 'seek') {
          callbacksRef.current.onRemoteSeek?.(positionSec || 0);
          return;
        }
        if (action === 'play' || action === 'pause') {
          if (actorUserId && actorUserId !== lt.userId && actorName) {
            addLog(`${actorName} ${action === 'pause' ? 'paused' : 'resumed'} playback`, 'info');
          }
          callbacksRef.current.onRemotePlayPause?.(Boolean(shouldPlay));
          const cur = getCurrentTimeRef.current?.() || 0;
          if (Math.abs(cur - (positionSec || 0)) > 2.2) {
            callbacksRef.current.onRemoteSeek?.(positionSec || 0);
          }
        }
      },
      onPlaylistsUpdated: (payload) => {
        if (payload?.clientToken && pendingTokensRef.current.has(payload.clientToken)) {
          pendingTokensRef.current.delete(payload.clientToken);
          return;
        }
        callbacksRef.current.onRemotePlaylistsUpdated?.(payload);
      },
      onHostTransferred: (nowHost, wasHost, roomState) => {
        clearBarrierWatch();
        setBarrierStatus('idle');
        if (nowHost && !wasHost && currentSongRef.current) {
          const curSec = getCurrentTimeRef.current?.() || 0;
          lt.publishTrack(currentSongRef.current, queueRef.current, { positionSec: curSec, useBarrier: false });
          if (!isPlayingRef.current) lt.publishPlayPause(false, curSec);
        } else if (!nowHost && roomState?.currentTrack?.videoId) {
          const track = fromJamTrack(roomState.currentTrack);
          const upcoming = (roomState.queue || []).map(fromJamTrack).filter(Boolean);
          callbacksRef.current.onRemoteTrack?.(track, [track, ...upcoming], Boolean(roomState.isPlaying), lt.projectedPositionSec(roomState));
        }
      },
      onRoomExited: () => {
        clearBarrierWatch();
        setBarrierStatus('idle');
      },
    });

    ltRef.current = lt;
    return () => {
      clearBarrierWatch();
      lt.dispose();
      ltRef.current = null;
    };
  }, [addLog, setTogetherLive, clearBarrierWatch, scheduleBufferReadyCheck]);

  // Local LAN Socket.IO Host Bridge (for Same Wi-Fi phone/browser companions)
  useEffect(() => {
    if (!isElectron) return;

    let active = true;
    let dispose = null;
    let timer = null;

    (async () => {
      const serverUrl = await resolveElectronServerUrl();
      if (!active) return;

      const conn = createSyncSocket(serverUrl, {
        reconnection: true,
        reconnectionAttempts: 20,
        reconnectionDelay: 1500,
      });
      const socket = conn.socket;
      dispose = conn.dispose;
      socketRef.current = socket;

      socket.on('connect', () => {
        setConnected(true);
      });

      socket.on('disconnect', () => {
        setConnected(false);
      });

      socket.on('jam_clients_count', ({ remoteGuests: guests = 0 } = {}) => {
        setLanGuests(guests);
        if (guests > 0 && !togetherLiveRef.current) {
          setTogetherLive(true);
        }
      });

      socket.on('jam_song_changed', (s) => {
        if (!s) return;
        jamRef.current = s;
        setJamState(s);

        if (s.clientToken && pendingTokensRef.current.has(s.clientToken)) {
          pendingTokensRef.current.delete(s.clientToken);
          return;
        }
        if (ltRef.current?.roomState && !ltRef.current.isHost) return;

        if (s.videoId) {
          if (!togetherLiveRef.current) setTogetherLive(true);
          addLog(`Together playing: ${s.title}`, 'track');
          const track = fromJamTrack(s);
          const upcoming = queueRef.current.map(fromJamTrack).filter(Boolean);
          callbacksRef.current.onRemoteTrack?.(track, [track, ...upcoming], Boolean(s.isPlaying), s.currentTime || 0);
          if (ltRef.current?.isHost && ltRef.current.roomState) {
            ltRef.current.publishTrack(track, upcoming, { positionSec: s.currentTime || 0, useBarrier: false });
          }
        }
      });

      socket.on('jam_state', (s) => {
        if (!s) return;
        const prevPlaying = jamRef.current.isPlaying;
        jamRef.current = s;
        setJamState(s);
        if (!togetherLiveRef.current) return;
        if (ltRef.current?.roomState && !ltRef.current.isHost) return;
        const recentLocal = Date.now() - lastLocalPlaySyncRef.current.at < 800 &&
          lastLocalPlaySyncRef.current.desired === Boolean(s.isPlaying);
        if (recentLocal) return;
        if (s.videoId && s.videoId === (currentSongRef.current?.videoId || currentSongRef.current?.id)) {
          if (prevPlaying !== s.isPlaying || Boolean(isPlayingRef.current) !== Boolean(s.isPlaying)) {
            callbacksRef.current.onRemotePlayPause?.(Boolean(s.isPlaying));
            if (ltRef.current?.isHost) ltRef.current.publishPlayPause(Boolean(s.isPlaying), getCurrentTimeRef.current?.() || 0);
          }
        }
      });

      socket.on('jam_seeked', ({ videoId, generation, currentTime }) => {
        if (!togetherLiveRef.current) return;
        if (ltRef.current?.roomState && !ltRef.current.isHost) return;
        if (videoId !== jamRef.current.videoId || generation !== jamRef.current.generation) return;
        callbacksRef.current.onRemoteSeek?.(currentTime);
        if (ltRef.current?.isHost) ltRef.current.publishSeek(currentTime);
      });

      socket.on('jam_queue_updated', (nextQueue = []) => {
        const prevQ = queueRef.current;
        queueRef.current = nextQueue;
        setJamQueue(nextQueue);
        if (nextQueue.length > prevQ.length) {
          const added = nextQueue.filter((n) => !prevQ.some((p) => p.videoId === n.videoId));
          if (added[0]) addLog(`Added to queue: ${added[0].title}`, 'queue');
        }
        if (togetherLiveRef.current && !(ltRef.current?.roomState && !ltRef.current.isHost)) {
          callbacksRef.current.onRemoteQueue?.(nextQueue.map(fromJamTrack).filter(Boolean));
          if (ltRef.current?.isHost) ltRef.current.publishQueue(nextQueue);
        }
      });

      timer = setInterval(() => {
        if (!togetherLiveRef.current || !socket.connected || !jamRef.current.videoId) return;
        if (ltRef.current?.roomState && !ltRef.current.isHost) return;
        const activeId = currentSongRef.current?.videoId || currentSongRef.current?.id;
        if (!activeId || activeId !== jamRef.current.videoId) return;
        const recentlyStarted = Date.now() - lastSyncTrackAtRef.current < 4500;
        if (!isPlayingRef.current && (isLoadingStreamRef.current || recentlyStarted)) return;
        socket.emit('jam_host_progress', {
          videoId: jamRef.current.videoId,
          generation: jamRef.current.generation,
          currentTime: getCurrentTimeRef.current?.() || 0,
          duration: durationRef.current || 0,
          isPlaying: Boolean(isPlayingRef.current),
        });
      }, 1500);
    })();

    return () => {
      active = false;
      if (timer) clearInterval(timer);
      dispose?.();
      socketRef.current = null;
    };
  }, [addLog, setTogetherLive]);

  const isRelayRoom = Boolean(ltState.roomState);
  const isRelayGuest = Boolean(ltState.roomState && !ltState.isHost);
  const isRelayHost = Boolean(ltState.roomState && ltState.isHost);
  const canControlRoom = !isRelayRoom || Boolean(ltState.isHost || ltState.roomState?.settings?.allowGuestControls);
  const ltGuestCount = ltState.roomState ? Math.max(0, (ltState.roomState.users?.length || 1) - 1) : 0;
  const remoteGuests = lanGuests + ltGuestCount;

  const willBarrierOnTrackChange = useCallback(() => {
    const users = ltRef.current?.roomState?.users || [];
    const activeCount = users.filter((u) => u.connected !== false).length;
    return Boolean(ltRef.current?.roomState && activeCount > 1);
  }, []);

  const shouldSuppressAutoSync = useCallback(() => Date.now() < suppressHostSyncUntilRef.current, []);

  const notifyGuestControlLocked = useCallback(() => {
    addLog('Room is in Host-Only Control mode — ask Host or suggest a song.', 'info');
  }, [addLog]);

  const syncHostTrack = useCallback((song, upcomingList = []) => {
    if (!isElectron || !togetherLiveRef.current) return;
    if (ltRef.current?.roomState && !ltRef.current.canControl) return;

    const payload = toJamTrackPayload(song);
    if (!payload) return;
    suppressHostSyncUntilRef.current = 0;
    const clientToken = issueClientToken();
    lastSyncTrackAtRef.current = Date.now();
    const queuePayloads = (upcomingList || [])
      .map(toJamTrackPayload)
      .filter((q) => q && q.videoId !== payload.videoId);
    queueRef.current = queuePayloads;
    setJamQueue(queuePayloads);
    jamRef.current = {
      ...jamRef.current,
      videoId: payload.videoId,
      title: payload.title,
      artist: payload.channel,
      currentTime: 0,
      isPlaying: true,
    };
    if (socketRef.current?.connected && (!ltRef.current?.roomState || ltRef.current.isHost)) {
      socketRef.current.emit('jam_host_sync_track', {
        track: payload,
        queue: queuePayloads,
        currentTime: 0,
        isPlaying: true,
        clientToken,
      });
    }
    if (ltRef.current?.canControl) {
      const activeUsers = (ltRef.current.roomState?.users || []).filter((u) => u.connected !== false).length;
      ltRef.current.publishTrack(payload, queuePayloads, {
        positionSec: 0,
        useBarrier: activeUsers > 1,
        clientToken,
      });
    }
  }, [issueClientToken]);

  const syncHostPlayPause = useCallback((desired) => {
    if (!isElectron || !togetherLiveRef.current) return;
    if (ltRef.current?.roomState && !ltRef.current.canControl) return;
    suppressHostSyncUntilRef.current = 0;
    if (!desired) {
      clearBarrierWatch();
      setBarrierStatus('idle');
    }
    lastLocalPlaySyncRef.current = { desired: Boolean(desired), at: Date.now() };
    const clientToken = issueClientToken();
    if (socketRef.current?.connected && jamRef.current.videoId && (!ltRef.current?.roomState || ltRef.current.isHost)) {
      socketRef.current.emit('jam_set_playing', Boolean(desired), jamRef.current.generation);
    }
    if (ltRef.current?.canControl) {
      ltRef.current.publishPlayPause(Boolean(desired), getCurrentTimeRef.current?.() || 0, clientToken);
    }
  }, [clearBarrierWatch, issueClientToken]);

  const syncHostSeek = useCallback((seconds) => {
    if (!isElectron || !togetherLiveRef.current) return;
    if (ltRef.current?.roomState && !ltRef.current.canControl) return;
    const clientToken = issueClientToken();
    if (socketRef.current?.connected && jamRef.current.videoId && (!ltRef.current?.roomState || ltRef.current.isHost)) {
      socketRef.current.emit('jam_seek', Number(seconds) || 0);
    }
    if (ltRef.current?.canControl) {
      ltRef.current.publishSeek(Number(seconds) || 0, clientToken);
    }
  }, [issueClientToken]);

  const syncHostVolume = useCallback((nextVolume) => {
    if (!isElectron || !ltRef.current?.isHost) return;
    const clientToken = issueClientToken();
    ltRef.current.publishVolume(nextVolume, clientToken);
  }, [issueClientToken]);

  const syncHostQueue = useCallback((upcomingList = []) => {
    if (!isElectron || !togetherLiveRef.current) return;
    if (ltRef.current?.roomState && !ltRef.current.canControl) return;
    const queuePayloads = upcomingList.map(toJamTrackPayload).filter(Boolean);
    queueRef.current = queuePayloads;
    setJamQueue(queuePayloads);
    const clientToken = issueClientToken();
    if (socketRef.current?.connected && (!ltRef.current?.roomState || ltRef.current.isHost)) {
      socketRef.current.emit('jam_host_update_queue', queuePayloads);
    }
    if (ltRef.current?.canControl) {
      ltRef.current.publishQueue(queuePayloads, clientToken);
    }
  }, [issueClientToken]);

  const addToTogetherQueue = useCallback((song) => {
    const payload = toJamTrackPayload(song);
    if (!payload) return;
    if (ltRef.current?.roomState && !ltRef.current.canControl) {
      ltRef.current.suggestTrack(payload);
      return;
    }
    setTogetherLive(true);
    const clientToken = issueClientToken();
    if (socketRef.current?.connected && (!ltRef.current?.roomState || ltRef.current.isHost)) {
      socketRef.current.emit('jam_add_to_queue', payload);
    } else if (!ltRef.current?.roomState) {
      if (!currentSongRef.current) {
        const trackObj = fromJamTrack(payload);
        callbacksRef.current.onRemoteTrack?.(trackObj, [trackObj], true, 0);
        return;
      }
      const next = [...queueRef.current, payload];
      queueRef.current = next;
      setJamQueue(next);
      callbacksRef.current.onRemoteQueue?.(next.map(fromJamTrack).filter(Boolean));
      addLog(`Queued: ${payload.title}`, 'queue');
      return;
    }
    if (ltRef.current?.canControl) {
      const next = [...queueRef.current, payload];
      queueRef.current = next;
      setJamQueue(next);
      ltRef.current.publishQueue(next, clientToken);
    }
  }, [setTogetherLive, issueClientToken, addLog]);

  const playInTogetherNow = useCallback((song) => {
    const payload = toJamTrackPayload(song);
    if (!payload) return;
    if (ltRef.current?.roomState && !ltRef.current.canControl) {
      ltRef.current.suggestTrack(payload);
      return;
    }
    setTogetherLive(true);
    if (ltRef.current?.roomState) {
      const trackObj = fromJamTrack(payload);
      const upcoming = queueRef.current.filter((q) => q.videoId !== payload.videoId);
      const useBarrier = willBarrierOnTrackChange();
      callbacksRef.current.onRemoteTrack?.(trackObj, [trackObj, ...upcoming.map(fromJamTrack).filter(Boolean)], !useBarrier, 0);
      syncHostTrack(trackObj, upcoming);
      return;
    }
    if (socketRef.current?.connected) {
      socketRef.current.emit('jam_play_now', payload);
      return;
    }
    const trackObj = fromJamTrack(payload);
    const upcoming = queueRef.current.filter((q) => q.videoId !== payload.videoId);
    const nextJam = {
      ...jamRef.current,
      videoId: payload.videoId,
      title: payload.title,
      artist: payload.channel,
      thumbnail: payload.thumbnail,
      isPlaying: true,
      currentTime: 0,
    };
    jamRef.current = nextJam;
    setJamState(nextJam);
    callbacksRef.current.onRemoteTrack?.(trackObj, [trackObj, ...upcoming.map(fromJamTrack).filter(Boolean)], true, 0);
    addLog(`Playing: ${payload.title}`, 'track');
  }, [setTogetherLive, syncHostTrack, willBarrierOnTrackChange, addLog]);

  const removeFromTogetherQueue = useCallback((videoId) => {
    if (ltRef.current?.roomState && !ltRef.current.canControl) return;
    const clientToken = issueClientToken();
    if (!ltRef.current?.roomState || ltRef.current.isHost) {
      socketRef.current?.emit('jam_remove_from_queue', videoId);
    }
    if (ltRef.current?.canControl || !socketRef.current?.connected) {
      const next = queueRef.current.filter((q) => q.videoId !== videoId);
      queueRef.current = next;
      setJamQueue(next);
      if (!ltRef.current?.roomState) {
        callbacksRef.current.onRemoteQueue?.(next.map(fromJamTrack).filter(Boolean));
      } else {
        ltRef.current.publishQueue(next, clientToken);
      }
    }
  }, [issueClientToken]);

  const ltSyncPlaylistUpsert = useCallback((playlist) => {
    if (!ltRef.current?.canControl || !playlist?.id) return;
    const token = issueClientToken();
    ltRef.current.publishPlaylistUpsert(playlist, token);
  }, [issueClientToken]);

  const ltSyncPlaylistDelete = useCallback((playlistId) => {
    if (!ltRef.current?.canControl || !playlistId) return;
    const token = issueClientToken();
    ltRef.current.publishPlaylistDelete(playlistId, token);
  }, [issueClientToken]);

  const ltSyncPlaylistRename = useCallback((playlistId, name, description) => {
    if (!ltRef.current?.canControl || !playlistId) return;
    const token = issueClientToken();
    ltRef.current.publishPlaylistRename(playlistId, name, description, token);
  }, [issueClientToken]);

  const ltSyncPlaylistAddSong = useCallback((playlistId, song, playlistName = '') => {
    if (!ltRef.current?.canControl || !playlistId) return;
    const token = issueClientToken();
    ltRef.current.publishPlaylistAddSong(playlistId, song, playlistName, token);
  }, [issueClientToken]);

  const ltSyncPlaylistRemoveSong = useCallback((playlistId, songId) => {
    if (!ltRef.current?.canControl || !playlistId || !songId) return;
    const token = issueClientToken();
    ltRef.current.publishPlaylistRemoveSong(playlistId, songId, token);
  }, [issueClientToken]);

  const ltSyncPlaylistReorder = useCallback((playlistId, orderedSongIds) => {
    if (!ltRef.current?.canControl || !playlistId) return;
    const token = issueClientToken();
    ltRef.current.publishPlaylistReorder(playlistId, orderedSongIds, token);
  }, [issueClientToken]);

  const skipTogether = useCallback(() => {
    if (ltRef.current?.roomState) return false; // Relay rooms advance directly via handleNext -> handlePlay
    if (!socketRef.current?.connected) return false;
    const activeId = currentSongRef.current?.videoId || currentSongRef.current?.id;
    if (!activeId || jamRef.current.videoId !== activeId) return false;
    if (queueRef.current.length === 0) return false;
    socketRef.current.emit('jam_skip', jamRef.current.generation);
    return true;
  }, []);

  const notifyTrackEnded = useCallback(() => {
    if (ltRef.current?.roomState && !ltRef.current.isHost) return true; // Relay Guest waits for Host track change
    if (!togetherLiveRef.current || !socketRef.current?.connected) return false;
    const activeId = currentSongRef.current?.videoId || currentSongRef.current?.id;
    if (!activeId || jamRef.current.videoId !== activeId) return false;
    if (queueRef.current.length === 0) return false;
    socketRef.current.emit('jam_host_ended', {
      videoId: jamRef.current.videoId,
      generation: jamRef.current.generation,
    });
    return true;
  }, []);

  const emitSearch = useCallback((query) => {
    return new Promise((resolve) => {
      if (isElectron && window.api?.ytm?.search && !socketRef.current?.connected) {
        window.api.ytm.search({ query, filter: 'songs' })
          .then((r) => resolve({ items: r?.items || [], error: '' }))
          .catch((e) => resolve({ items: [], error: e?.message || 'Search failed' }));
        return;
      }
      if (!socketRef.current?.connected) return resolve({ error: 'Not connected', items: [] });
      const sock = socketRef.current;
      const cleanup = () => {
        sock.off('search_results', onRes);
        sock.off('search_error', onErr);
      };
      const onRes = (items) => { cleanup(); resolve({ items: items || [], error: '' }); };
      const onErr = (err) => { cleanup(); resolve({ items: [], error: err || 'Search failed' }); };
      sock.on('search_results', onRes);
      sock.on('search_error', onErr);
      sock.emit('search_yt', query);
    });
  }, []);

  // Listen Together Relay actions
  const ltCreateRoom = useCallback(async ({ serverUrl, username, autoApprove, allowGuestControls }) => {
    const cleanUser = String(username || ltConfigRef.current.username || '').trim();
    const url = String(serverUrl || ltConfigRef.current.activeServerUrl || '').trim();
    const resolvedAuto = autoApprove !== undefined ? Boolean(autoApprove) : Boolean(ltConfigRef.current.autoApprove);
    const resolvedAllowControls = allowGuestControls !== undefined
      ? Boolean(allowGuestControls)
      : ltConfigRef.current.allowGuestControls !== false;
    await saveTogetherConfig({
      username: cleanUser,
      activeServerUrl: url,
      autoApprove: resolvedAuto,
      allowGuestControls: resolvedAllowControls,
    });
    return ltRef.current?.createRoom({
      serverUrl: url,
      username: cleanUser,
      autoApprove: resolvedAuto,
      allowGuestControls: resolvedAllowControls,
    });
  }, [saveTogetherConfig]);

  const ltJoinRoom = useCallback(async ({ serverUrl, roomCode, username }) => {
    const cleanUser = String(username || ltConfigRef.current.username || '').trim();
    const url = String(serverUrl || ltConfigRef.current.activeServerUrl || '').trim();
    await saveTogetherConfig({ username: cleanUser, activeServerUrl: url });
    return ltRef.current?.joinRoom({ serverUrl: url, roomCode, username: cleanUser });
  }, [saveTogetherConfig]);

  const ltCancelJoin = useCallback(() => ltRef.current?.cancelJoin(), []);
  const ltLeaveRoom = useCallback(() => ltRef.current?.leaveRoom(), []);
  const ltApproveJoin = useCallback((userId, approved, reason) => ltRef.current?.approveJoin(userId, approved, reason), []);
  const ltKickUser = useCallback((userId, reason) => ltRef.current?.kickUser(userId, reason), []);
  const ltTransferHost = useCallback((userId) => ltRef.current?.transferHost(userId), []);
  const ltUpdateRoomSettings = useCallback(async (patch) => {
    const cfgPatch = {};
    if (typeof patch?.autoApprove === 'boolean') cfgPatch.autoApprove = patch.autoApprove;
    if (typeof patch?.allowGuestControls === 'boolean') cfgPatch.allowGuestControls = patch.allowGuestControls;
    if (Object.keys(cfgPatch).length > 0) await saveTogetherConfig(cfgPatch);
    ltRef.current?.updateRoomSettings(patch);
  }, [saveTogetherConfig]);
  const ltSuggestTrack = useCallback((song) => ltRef.current?.suggestTrack(song), []);
  const ltRespondSuggestion = useCallback((suggestionId, action = 'queue') => {
    const sug = ltRef.current?.respondSuggestion(suggestionId, action);
    if (!sug?.track || action === 'dismiss') return;
    const trackObj = fromJamTrack(sug.track);
    if (!trackObj) return;
    if (action === 'play_now') {
      const useBarrier = willBarrierOnTrackChange();
      const token = issueClientToken();
      callbacksRef.current.onRemoteTrack?.(trackObj, [trackObj, ...queueRef.current.map(fromJamTrack).filter(Boolean)], !useBarrier, 0);
      ltRef.current?.publishTrack(trackObj, queueRef.current, { useBarrier, clientToken: token });
    } else {
      callbacksRef.current.onRemoteAddToQueue?.(trackObj, action === 'play_next');
    }
  }, [issueClientToken, willBarrierOnTrackChange]);

  const displayQueue = ltState.roomState ? (ltState.roomState.queue || []) : jamQueue;
  const roomPlaylists = ltState.roomState ? (ltState.roomState.playlists || []) : [];
  const displayState = ltState.roomState?.currentTrack
    ? {
        videoId: ltState.roomState.currentTrack.videoId,
        title: ltState.roomState.currentTrack.title,
        artist: ltState.roomState.currentTrack.artist,
        thumbnail: ltState.roomState.currentTrack.thumbnail,
        isPlaying: ltState.roomState.isPlaying,
      }
    : jamState;

  return {
    connected,
    remoteGuests,
    lanGuests,
    togetherLive,
    setTogetherLive,
    jamState: displayState,
    jamQueue: displayQueue,
    roomPlaylists,
    notifications,
    clearNotifications: () => setNotifications([]),
    isRelayRoom,
    isRelayGuest,
    isRelayHost,
    canControlRoom,
    willBarrierOnTrackChange,
    shouldSuppressAutoSync,
    notifyGuestControlLocked,
    ltConfig,
    ltState,
    barrierStatus,
    saveTogetherConfig,
    ltCreateRoom,
    ltJoinRoom,
    ltCancelJoin,
    ltLeaveRoom,
    ltApproveJoin,
    ltKickUser,
    ltTransferHost,
    ltUpdateRoomSettings,
    ltSuggestTrack,
    ltRespondSuggestion,
    ltSyncPlaylistUpsert,
    ltSyncPlaylistDelete,
    ltSyncPlaylistRename,
    ltSyncPlaylistAddSong,
    ltSyncPlaylistRemoveSong,
    ltSyncPlaylistReorder,
    syncHostTrack,
    syncHostPlayPause,
    syncHostSeek,
    syncHostVolume,
    syncHostQueue,
    addToTogetherQueue,
    playInTogetherNow,
    removeFromTogetherQueue,
    skipTogether,
    notifyTrackEnded,
    emitSearch,
  };
}
