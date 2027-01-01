import { useState, useRef, useEffect, useCallback } from 'react';
import { Capacitor } from '@capacitor/core';
import { createSyncSocket } from '../utils/syncSocket';
import { isElectron, getServerUrl, getCachedElectronServerUrl, resolveElectronServerUrl } from '../utils/platform';
import { EQ_FREQUENCIES, EQ_PRESETS, computeNormalizationGain } from '../utils/colorTheme';

let MusicControls = null;
if (Capacitor.isNativePlatform()) {
  import('capacitor-music-controls-plugin').then((m) => {
    MusicControls = m.MusicControls;
  });
}

function buildMediaArtwork(song, serverBase) {
  if (!song) return [];
  const rawUrls = [
    song.albumArtLarge,
    song.thumbnailLarge,
    song.albumArt,
    song.thumbnail,
  ].filter(Boolean);

  const seen = new Set();
  const artwork = [];
  const pushArt = (src, sizes) => {
    if (!src || seen.has(src)) return;
    seen.add(src);
    artwork.push({ src, ...(sizes ? { sizes } : {}) });
  };

  for (const raw of rawUrls) {
    if (raw.startsWith('media://thumb/') && serverBase) {
      const filePart = raw.slice('media://thumb/'.length);
      pushArt(`${serverBase}/thumb/${filePart}`, '512x512');
    } else if (/^https?:\/\//i.test(raw) || raw.startsWith('data:')) {
      pushArt(raw, '512x512');
    }
  }

  const vid = song.videoId || song.id;
  if (typeof vid === 'string' && /^[A-Za-z0-9_-]{11}$/.test(vid)) {
    pushArt(`https://i.ytimg.com/vi/${vid}/hqdefault.jpg`, '480x360');
    pushArt(`https://i.ytimg.com/vi/${vid}/mqdefault.jpg`, '320x180');
  }

  return artwork;
}

function buildDiscordArtworkUrl(song) {
  if (!song) return null;
  const raw = song.albumArtLarge || song.thumbnailLarge || song.albumArt || song.thumbnail || '';
  if (/^https?:\/\//i.test(raw)) return raw;
  const vid = song.videoId || song.id;
  if (typeof vid === 'string' && /^[A-Za-z0-9_-]{11}$/.test(vid)) {
    return `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
  }
  return null;
}

export function useAudio(onPlayTimeIncrement, dspPrefs = {}, { enableLegacySync = false } = {}) {
  const {
    audioNormalization = true,
    loudnessLevel = 'balanced',
    eqPreset = 'off',
    eqBands = [0, 0, 0, 0, 0],
    crossfadeSec = 0,
    seekStepSec = 10,
    audioOutputDeviceId = '',
  } = dspPrefs || {};

  const audioRef = useRef(null);
  const dspRef = useRef(null); // { ctx, filters, normGain, fadeGain }
  const currentLoudnessDbRef = useRef(null);
  const dspPrefsRef = useRef({ audioNormalization, loudnessLevel, eqPreset, eqBands, crossfadeSec, seekStepSec });

  const getAudio = useCallback(() => {
    if (!audioRef.current) {
      audioRef.current = new Audio();
      audioRef.current.crossOrigin = 'anonymous';
      audioRef.current.preload = 'auto';
    }
    return audioRef.current;
  }, []);

  const ensureAudioGraph = useCallback(() => {
    if (dspRef.current) {
      if (dspRef.current.ctx?.state === 'suspended') {
        dspRef.current.ctx.resume().catch(() => {});
      }
      return dspRef.current;
    }
    const audio = getAudio();
    const AudioCtx = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    if (!AudioCtx) return null;
    try {
      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(audio);
      const filters = EQ_FREQUENCIES.map((freq, idx) => {
        const bq = ctx.createBiquadFilter();
        bq.type = idx === 0 ? 'lowshelf' : idx === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
        bq.frequency.value = freq;
        bq.Q.value = 1.0;
        bq.gain.value = 0;
        return bq;
      });
      const normGain = ctx.createGain();
      const fadeGain = ctx.createGain();

      let node = source;
      for (const f of filters) {
        node.connect(f);
        node = f;
      }
      node.connect(normGain);
      normGain.connect(fadeGain);
      fadeGain.connect(ctx.destination);

      dspRef.current = { ctx, source, filters, normGain, fadeGain };
      return dspRef.current;
    } catch {
      return null;
    }
  }, [getAudio]);

  const applyDspSettings = useCallback(() => {
    const prefs = dspPrefsRef.current;
    const eqEnabled = prefs.eqPreset && prefs.eqPreset !== 'off';
    const wantGraph = Boolean(prefs.audioNormalization || eqEnabled || prefs.crossfadeSec > 0);
    const graph = dspRef.current || (wantGraph && audioRef.current?.src ? ensureAudioGraph() : null);
    if (!graph) return;

    const now = graph.ctx.currentTime;
    const activeBands = !eqEnabled
      ? [0, 0, 0, 0, 0]
      : prefs.eqPreset === 'custom'
        ? (prefs.eqBands || [0, 0, 0, 0, 0])
        : (EQ_PRESETS[prefs.eqPreset]?.bands || [0, 0, 0, 0, 0]);

    graph.filters.forEach((f, idx) => {
      const g = Math.max(-12, Math.min(12, Number(activeBands[idx]) || 0));
      f.gain.setTargetAtTime(g, now, 0.03);
    });

    const norm = computeNormalizationGain(
      currentLoudnessDbRef.current,
      prefs.audioNormalization,
      prefs.loudnessLevel
    );
    graph.normGain.gain.setTargetAtTime(norm, now, 0.05);
  }, [ensureAudioGraph]);

  useEffect(() => {
    dspPrefsRef.current = { audioNormalization, loudnessLevel, eqPreset, eqBands, crossfadeSec, seekStepSec };
    applyDspSettings();
  }, [audioNormalization, loudnessLevel, eqPreset, eqBands, crossfadeSec, seekStepSec, applyDspSettings]);

  // Apply chosen Audio Output device (setSinkId) cleanly
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || typeof audio.setSinkId !== 'function') return;
    audio.setSinkId(audioOutputDeviceId || '').catch(() => {});
  }, [audioOutputDeviceId]);

  const socketRef = useRef(null);
  const isLocalActionRef = useRef(false);
  const lastEventTimeRef = useRef(0);
  const lastEventStateRef = useRef(null);
  const isWaitingForRemotePlayingRef = useRef(false);
  const waitingTimeoutRef = useRef(null);

  // Isolated high-frequency playback clock so timeupdate never re-renders the whole app/library
  const currentTimeRef = useRef(0);
  const timeListenersRef = useRef(new Set());

  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingStream, setIsLoadingStream] = useState(false);
  const [currentSong, setCurrentSong] = useState(null);
  const [queue, setQueue] = useState([]);
  const [currentIndex, setCurrentIndex] = useState(-1);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isShuffle, setIsShuffle] = useState(false);
  const [isLoop, setIsLoop] = useState(false);
  const [autoRadio, setAutoRadio] = useState(true);
  const [sleepEndAt, setSleepEndAt] = useState(null); // timestamp ms | 'end_of_track' | null
  const [sleepRemainingSec, setSleepRemainingSec] = useState(0);
  const [electronServerBase, setElectronServerBase] = useState(() => getCachedElectronServerUrl() || '');

  const sleepEndAtRef = useRef(null);
  const queueRef = useRef([]);
  const currentIndexRef = useRef(-1);
  const currentSongRef = useRef(null);
  const volumeRef = useRef(1);
  const isShuffleRef = useRef(false);
  const isLoopRef = useRef(false);
  const autoRadioRef = useRef(true);
  const loadSeqRef = useRef(0);
  const desiredPlayingRef = useRef(false);
  const isResolvingStreamRef = useRef(false);
  const postStartCleanupRef = useRef(null);
  const localAccumulatorRef = useRef(0);
  const localLastTickRef = useRef(0);

  const playNextRef = useRef(null);
  const playPrevRef = useRef(null);
  const onTrackEndedRef = useRef(null);
  const mediaHandlersRef = useRef(null);
  const playbackHelpersRef = useRef({ getFallbackTracks: null, hydrateSong: null });
  const scrobbleStateRef = useRef({ key: '', playedSec: 0, submitted: false, nowSent: false });

  const setTrackEndedHandler = useCallback((fn) => {
    onTrackEndedRef.current = fn;
  }, []);

  const setMediaActionHandlers = useCallback((handlers) => {
    mediaHandlersRef.current = handlers;
  }, []);

  const setPlaybackHelpers = useCallback((helpers) => {
    playbackHelpersRef.current = helpers || { getFallbackTracks: null, hydrateSong: null };
  }, []);

  useEffect(() => {
    if (!isElectron) return;
    let active = true;
    resolveElectronServerUrl().then((url) => {
      if (active && url) setElectronServerBase(url);
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  const syncMediaPositionState = useCallback(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    const audio = audioRef.current;
    if (!audio) return;
    const rawDur = Number(audio.duration);
    if (!Number.isFinite(rawDur) || rawDur <= 0) return;
    const rawPos = Number(audio.currentTime);
    const pos = Number.isFinite(rawPos) ? Math.max(0, Math.min(rawDur, rawPos)) : 0;
    const rate = Number.isFinite(audio.playbackRate) && audio.playbackRate > 0 ? audio.playbackRate : 1;
    try {
      navigator.mediaSession.setPositionState({ duration: rawDur, playbackRate: rate, position: pos });
    } catch { /* ignore unsupported edge state */ }
  }, []);

  useEffect(() => { currentSongRef.current = currentSong; }, [currentSong]);
  useEffect(() => { queueRef.current = queue; }, [queue]);
  useEffect(() => { currentIndexRef.current = currentIndex; }, [currentIndex]);
  useEffect(() => { volumeRef.current = volume; }, [volume]);
  useEffect(() => { isShuffleRef.current = isShuffle; }, [isShuffle]);
  useEffect(() => { isLoopRef.current = isLoop; }, [isLoop]);
  useEffect(() => { autoRadioRef.current = autoRadio; }, [autoRadio]);
  useEffect(() => { sleepEndAtRef.current = sleepEndAt; }, [sleepEndAt]);

  // Countdown tick for Sleep Timer
  useEffect(() => {
    if (typeof sleepEndAt !== 'number') return;
    const id = setInterval(() => {
      const remMs = sleepEndAt - Date.now();
      if (remMs <= 0) {
        clearInterval(id);
        setSleepEndAt(null);
        setSleepRemainingSec(0);
        isLocalActionRef.current = true;
        getAudio().pause();
      } else {
        setSleepRemainingSec(Math.ceil(remMs / 1000));
      }
    }, 1000);
    return () => clearInterval(id);
  }, [sleepEndAt, getAudio]);

  const notifyTime = useCallback((t) => {
    currentTimeRef.current = t;
    for (const cb of timeListenersRef.current) {
      cb(t);
    }
  }, []);

  const subscribeTime = useCallback((cb) => {
    timeListenersRef.current.add(cb);
    cb(currentTimeRef.current);
    return () => timeListenersRef.current.delete(cb);
  }, []);

  const getCurrentTime = useCallback(() => {
    const a = audioRef.current;
    return a && Number.isFinite(a.currentTime) ? a.currentTime : currentTimeRef.current;
  }, []);

  const setWaitingForRemotePlaying = useCallback(() => {
    isWaitingForRemotePlayingRef.current = true;
    if (waitingTimeoutRef.current) clearTimeout(waitingTimeoutRef.current);
    waitingTimeoutRef.current = setTimeout(() => {
      isWaitingForRemotePlayingRef.current = false;
    }, 2000);
  }, []);

  const resolveSongUrl = useCallback((songUrl) => {
    if (!songUrl) return songUrl;
    if (songUrl.startsWith('http')) {
      try {
        const urlObj = new URL(songUrl);
        const currentHost = window.location.hostname || 'localhost';
        if (urlObj.hostname !== currentHost) {
          urlObj.hostname = currentHost;
          return urlObj.toString();
        }
      } catch { /* ignore */ }
    }
    return songUrl;
  }, []);

  // ── Legacy Sync Socket Setup (Disabled by default; JamHost/JamSessionView handle sync) ──
  useEffect(() => {
    if (!enableLegacySync) return undefined;
    let active = true;
    let dispose;
    let boundSocket;

    (async () => {
      const serverUrl = isElectron ? await resolveElectronServerUrl() : getServerUrl();
      if (!active) return;

      const params = new URLSearchParams(window.location.search);
      const code = params.get('code') || '';
      const connection = createSyncSocket(serverUrl, { query: { code } });
      boundSocket = connection.socket;
      socketRef.current = boundSocket;
      dispose = connection.dispose;

      const audio = getAudio();
      boundSocket.on('sync_state', (state) => {
        if (!state.songUrl) return;
        lastEventTimeRef.current = performance.now();
        lastEventStateRef.current = state;

        const resolvedUrl = resolveSongUrl(state.songUrl);
        if (audio.src !== resolvedUrl) {
          audio.src = resolvedUrl;
          setCurrentSong(state.songDetails);
        }
        audio.currentTime = Math.max(0, state.currentTime);
        notifyTime(audio.currentTime);
        if (state.isPlaying) {
          setWaitingForRemotePlaying();
          audio.play().catch(() => {});
        } else {
          isWaitingForRemotePlayingRef.current = false;
          audio.pause();
        }
      });

      boundSocket.on('play', (state) => {
        lastEventTimeRef.current = performance.now();
        lastEventStateRef.current = state;
        const resolvedUrl = resolveSongUrl(state.songUrl);
        if (resolvedUrl && audio.src !== resolvedUrl) {
          audio.src = resolvedUrl;
          setCurrentSong(state.songDetails);
        }
        audio.currentTime = Math.max(0, state.currentTime);
        setWaitingForRemotePlaying();
        audio.play().catch(() => {});
      });

      boundSocket.on('pause', (state) => {
        lastEventStateRef.current = state;
        isWaitingForRemotePlayingRef.current = false;
        audio.currentTime = state.currentTime;
        notifyTime(state.currentTime);
        audio.pause();
      });

      boundSocket.on('seek', (state) => {
        lastEventTimeRef.current = performance.now();
        lastEventStateRef.current = state;
        if (state.isPlaying) setWaitingForRemotePlaying();
        else isWaitingForRemotePlayingRef.current = false;
        audio.currentTime = state.currentTime;
        notifyTime(state.currentTime);
      });
    })();

    return () => {
      active = false;
      dispose?.();
      if (socketRef.current === boundSocket) {
        socketRef.current = null;
      }
    };
  }, [enableLegacySync, getAudio, resolveSongUrl, setWaitingForRemotePlaying, notifyTime]);

  const reportLocalPlayTime = useCallback(async (songId, fileName, seconds) => {
    if (seconds <= 0.1) return;
    try {
      const serverUrl = getServerUrl();
      const code = new URLSearchParams(window.location.search).get('code') || '';
      await fetch(`${serverUrl}/api/songs/playtime?code=${code}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ songId, fileName, seconds }),
      });
    } catch { /* ignore */ }
  }, []);

  const flushLocalPlayTime = useCallback((keepAccumulating = false) => {
    const activeSong = currentSongRef.current;
    if (localAccumulatorRef.current <= 0.1 || !activeSong) {
      localLastTickRef.current = keepAccumulating ? performance.now() : 0;
      return;
    }
    const elapsed = localAccumulatorRef.current;
    localAccumulatorRef.current = 0;
    localLastTickRef.current = keepAccumulating ? performance.now() : 0;
    reportLocalPlayTime(activeSong.id, activeSong.fileName, elapsed);
  }, [reportLocalPlayTime]);

  const statsStartTracking = useCallback((song) => {
    if (!song) return;
    if (isElectron && window.api?.stats) {
      window.api.stats.startTracking(song.id, song.title, song.artist, song.source || 'local', song.duration || 0);
    } else {
      localLastTickRef.current = performance.now();
      localAccumulatorRef.current = 0;
    }
  }, []);

  const statsPauseTracking = useCallback(() => {
    if (isElectron && window.api?.stats) {
      window.api.stats.pauseTracking();
    } else {
      if (localLastTickRef.current > 0) {
        const delta = (performance.now() - localLastTickRef.current) / 1000;
        if (delta > 0 && delta < 7200) localAccumulatorRef.current += delta;
      }
      localLastTickRef.current = 0;
    }
  }, []);

  const statsStopTracking = useCallback((forceCountAsPlay = false) => {
    if (isElectron && window.api?.stats) {
      window.api.stats.stopTracking(forceCountAsPlay);
    } else {
      flushLocalPlayTime();
    }
  }, [flushLocalPlayTime]);

  useEffect(() => {
    const handleBeforeUnload = () => statsStopTracking(false);
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [statsStopTracking]);

  // ── Audio element events ───────────────────────────────────────────────────
  useEffect(() => {
    const audio = getAudio();
    const onTimeUpdate = () => {
      notifyTime(audio.currentTime || 0);

      if (!audio.paused && currentSongRef.current) {
        const now = performance.now();
        if (localLastTickRef.current > 0) {
          const delta = (now - localLastTickRef.current) / 1000;
          if (delta > 0 && delta < 2) {
            if (!isElectron) localAccumulatorRef.current += delta;
            if (onPlayTimeIncrement) onPlayTimeIncrement(currentSongRef.current.id, delta);

            // ListenBrainz threshold scrobble check (>= 50% of track or >= 4 min)
            const sState = scrobbleStateRef.current;
            const curKey = currentSongRef.current.videoId || currentSongRef.current.id || '';
            if (isElectron && curKey && sState.key === curKey && !sState.submitted) {
              sState.playedSec += delta;
              const dur = Number(audio.duration) || Number(currentSongRef.current.duration) || 180;
              const threshold = Math.min(240, Math.max(30, dur * 0.5));
              if (sState.playedSec >= threshold) {
                sState.submitted = true;
                window.api?.integrations?.scrobbleSubmit?.({
                  videoId: currentSongRef.current.videoId || currentSongRef.current.id,
                  title: currentSongRef.current.title,
                  artist: currentSongRef.current.artist,
                  album: currentSongRef.current.album,
                  duration: dur,
                }).catch(() => {});
              }
            }
          }
        }
        localLastTickRef.current = now;
        if (!isElectron && localAccumulatorRef.current >= 10) {
          flushLocalPlayTime(true);
        }
      }
    };

    const onDurationChange = () => {
      setDuration(isFinite(audio.duration) ? audio.duration : 0);
      syncMediaPositionState();
    };

    const onPlaying = () => {
      setIsLoadingStream(false);
      syncMediaPositionState();
      if (dspPrefsRef.current.audioNormalization || (dspPrefsRef.current.eqPreset && dspPrefsRef.current.eqPreset !== 'off')) {
        ensureAudioGraph();
        applyDspSettings();
      }
      if (isElectron && currentSongRef.current) {
        const s = currentSongRef.current;
        window.api?.integrations?.updatePresence?.({
          videoId: s.videoId || s.id,
          title: s.title,
          artist: s.artist || s.channel,
          album: s.album,
          artworkUrl: buildDiscordArtworkUrl(s),
          duration: Number.isFinite(audio.duration) ? audio.duration : (s.duration || 0),
          position: audio.currentTime || 0,
          isPlaying: true,
        }).catch(() => {});
      }
      if (isWaitingForRemotePlayingRef.current && lastEventStateRef.current) {
        isWaitingForRemotePlayingRef.current = false;
        if (waitingTimeoutRef.current) clearTimeout(waitingTimeoutRef.current);
        const state = lastEventStateRef.current;
        if (state.isPlaying) {
          const bufferingDuration = (performance.now() - lastEventTimeRef.current) / 1000;
          const expectedTime = state.currentTime + bufferingDuration;
          if (Math.abs(audio.currentTime - expectedTime) > 0.05) {
            audio.currentTime = Math.min(audio.duration || Infinity, Math.max(0, expectedTime));
          }
        }
      }
    };

    const onPlay = () => {
      setIsPlaying(true);
      statsStartTracking(currentSongRef.current);
      if (isElectron) localLastTickRef.current = performance.now();
      if (isLocalActionRef.current) {
        isLocalActionRef.current = false;
        socketRef.current?.emit('play', { currentTime: audio.currentTime, songUrl: audio.src });
      }
    };

    const onPause = () => {
      setIsPlaying(false);
      statsPauseTracking();
      syncMediaPositionState();
      if (isElectron && currentSongRef.current) {
        const s = currentSongRef.current;
        window.api?.integrations?.updatePresence?.({
          videoId: s.videoId || s.id,
          title: s.title,
          artist: s.artist || s.channel,
          album: s.album,
          artworkUrl: buildDiscordArtworkUrl(s),
          duration: Number.isFinite(audio.duration) ? audio.duration : (s.duration || 0),
          position: audio.currentTime || 0,
          isPlaying: false,
        }).catch(() => {});
      }
      if (isLocalActionRef.current) {
        isLocalActionRef.current = false;
        socketRef.current?.emit('pause', { currentTime: audio.currentTime });
      }
    };

    const onEnded = () => {
      statsStopTracking(true);
      if (sleepEndAtRef.current === 'end_of_track') {
        setSleepEndAt(null);
        setSleepRemainingSec(0);
        setIsPlaying(false);
        return;
      }
      if (isLoopRef.current) {
        isLocalActionRef.current = true;
        audio.currentTime = 0;
        audio.play().catch(console.error);
        return;
      }
      if (onTrackEndedRef.current && onTrackEndedRef.current() === true) {
        return;
      }
      playNextRef.current?.();
    };

    const onWaiting = () => setIsLoadingStream(true);
    const onCanPlay = () => setIsLoadingStream(false);
    const onLoadedData = () => setIsLoadingStream(false);
    const onSeeked = () => {
      syncMediaPositionState();
      if (isElectron && currentSongRef.current) {
        const s = currentSongRef.current;
        window.api?.integrations?.updatePresence?.({
          videoId: s.videoId || s.id,
          title: s.title,
          artist: s.artist || s.channel,
          album: s.album,
          artworkUrl: buildDiscordArtworkUrl(s),
          duration: Number.isFinite(audio.duration) ? audio.duration : (s.duration || 0),
          position: audio.currentTime || 0,
          isPlaying: !audio.paused,
        }).catch(() => {});
      }
    };
    const onRateChange = () => syncMediaPositionState();
    const onError = () => {
      isResolvingStreamRef.current = false;
      desiredPlayingRef.current = false;
      setIsLoadingStream(false);
      setIsPlaying(false);
      console.error('[Audio] Playback error:', audio.error?.code, audio.error?.message || '', audio.src);
    };

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('durationchange', onDurationChange);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('waiting', onWaiting);
    audio.addEventListener('canplay', onCanPlay);
    audio.addEventListener('loadeddata', onLoadedData);
    audio.addEventListener('seeked', onSeeked);
    audio.addEventListener('ratechange', onRateChange);
    audio.addEventListener('error', onError);

    return () => {
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('durationchange', onDurationChange);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('waiting', onWaiting);
      audio.removeEventListener('canplay', onCanPlay);
      audio.removeEventListener('loadeddata', onLoadedData);
      audio.removeEventListener('seeked', onSeeked);
      audio.removeEventListener('ratechange', onRateChange);
      audio.removeEventListener('error', onError);
      statsStopTracking(false);
      if (waitingTimeoutRef.current) clearTimeout(waitingTimeoutRef.current);
      try {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      } catch { /* ignore */ }
    };
  }, [getAudio, notifyTime, onPlayTimeIncrement, statsStartTracking, statsPauseTracking, statsStopTracking, flushLocalPlayTime, syncMediaPositionState, ensureAudioGraph, applyDspSettings]);

  // Prefetch next 2 online tracks in queue whenever index/queue shifts
  const triggerPrefetch = useCallback((list, idx) => {
    if (!isElectron || !window.api?.ytm?.prefetch || !list?.length) return;
    const ids = [];
    for (let offset = 1; offset <= 2; offset++) {
      const item = list[idx + offset];
      if (item && !item.fileUrl && (item.videoId || item.id)) {
        ids.push(item.videoId || item.id);
      }
    }
    if (ids.length > 0) window.api.ytm.prefetch(ids);
  }, []);

  const loadAndPlay = useCallback(async (song, index = 0, playlist = null, opts = {}) => {
    if (!song) return;
    const {
      autoPlay = true,
      startTime = 0,
      skipAutoRadio = false,
      skipLegacySync = false,
    } = opts;

    const seq = ++loadSeqRef.current;
    desiredPlayingRef.current = Boolean(autoPlay);
    isResolvingStreamRef.current = Boolean(!song.fileUrl && isElectron && window.api?.ytm?.resolveStream);
    postStartCleanupRef.current?.();
    postStartCleanupRef.current = null;
    statsStopTracking(false);

    const activePlaylist = playlist || (queueRef.current.length ? queueRef.current : [song]);
    setQueue(activePlaylist);
    queueRef.current = activePlaylist;

    const resolvedIndex = index >= 0 ? index : Math.max(0, activePlaylist.findIndex((s) => (s.id || s.videoId) === (song.id || song.videoId)));
    setCurrentIndex(resolvedIndex);
    currentIndexRef.current = resolvedIndex;
    setCurrentSong(song);
    currentSongRef.current = song;
    currentLoudnessDbRef.current = Number.isFinite(Number(song.loudnessDb)) ? Number(song.loudnessDb) : null;
    notifyTime(startTime || 0);
    setDuration(song.duration || 0);

    const scrobbleKey = song.videoId || song.id || '';
    scrobbleStateRef.current = { key: scrobbleKey, playedSec: 0, submitted: false, nowSent: true };
    if (isElectron && song.title) {
      window.api?.integrations?.scrobbleNow?.({
        videoId: scrobbleKey,
        title: song.title,
        artist: song.artist || song.channel,
        album: song.album,
        duration: song.duration || 0,
      }).catch(() => {});
    }

    let playUrl = song.fileUrl;
    if (playUrl) {
      isResolvingStreamRef.current = false;
      setIsLoadingStream(false);
    } else if (isElectron && window.api?.ytm?.resolveStream) {
      setIsLoadingStream(true);
      try {
        const videoId = song.videoId || song.id;
        const localBase = getCachedElectronServerUrl() || (await resolveElectronServerUrl().catch(() => null));
        if (loadSeqRef.current !== seq) return;
        if (localBase) {
          playUrl = `${localBase}/api/stream-audio?v=${encodeURIComponent(videoId)}`;
        } else {
          const resolved = await window.api.ytm.resolveStream(videoId);
          if (loadSeqRef.current !== seq) return;
          playUrl = resolved.streamUrl;
          if (resolved.duration && !song.duration) setDuration(resolved.duration);
        }
      } catch (err) {
        if (loadSeqRef.current !== seq) return;
        isResolvingStreamRef.current = false;
        setIsLoadingStream(false);
        console.error('[Audio] Failed to resolve stream:', err);
        return;
      }
    }

    if (!playUrl || loadSeqRef.current !== seq) {
      if (loadSeqRef.current === seq) isResolvingStreamRef.current = false;
      return;
    }
    isResolvingStreamRef.current = false;

    const audio = getAudio();
    if (!audio.paused) {
      try {
        audio.pause();
      } catch { /* ignore */ }
    }
    audio.muted = false;
    audio.preload = 'auto';
    audio.src = playUrl;
    audio.volume = volumeRef.current;
    audio.playbackRate = playbackRate;
    if (audioOutputDeviceId && typeof audio.setSinkId === 'function') {
      audio.setSinkId(audioOutputDeviceId).catch(() => {});
    }

    if (dspPrefsRef.current.audioNormalization || (dspPrefsRef.current.eqPreset && dspPrefsRef.current.eqPreset !== 'off') || dspPrefsRef.current.crossfadeSec > 0) {
      const graph = ensureAudioGraph();
      applyDspSettings();
      if (graph && dspPrefsRef.current.crossfadeSec > 0) {
        const now = graph.ctx.currentTime;
        const fadeSec = Math.min(3, Math.max(0.5, Number(dspPrefsRef.current.crossfadeSec)));
        graph.fadeGain.gain.cancelScheduledValues(now);
        graph.fadeGain.gain.setValueAtTime(0.12, now);
        graph.fadeGain.gain.linearRampToValueAtTime(1.0, now + fadeSec);
      } else if (graph) {
        graph.fadeGain.gain.setTargetAtTime(1.0, graph.ctx.currentTime, 0.02);
      }
    }

    if (startTime > 0.5) {
      const seekTarget = startTime;
      const onMeta = () => {
        if (isFinite(audio.duration) && seekTarget < audio.duration) {
          audio.currentTime = seekTarget;
          notifyTime(seekTarget);
        }
        audio.removeEventListener('loadedmetadata', onMeta);
      };
      audio.addEventListener('loadedmetadata', onMeta);
    }

    statsStartTracking(song);
    if (isElectron) localLastTickRef.current = performance.now();

    if (song.fileUrl && enableLegacySync && !skipLegacySync) {
      isLocalActionRef.current = true;
      socketRef.current?.emit('change_song', { songUrl: song.fileUrl, songDetails: song });
    }

    // Defer next-track downloads & auto-radio expansion until active track begins playing cleanly
    let postStartFired = false;
    let postStartTimer = null;
    const runPostStartTasks = () => {
      if (postStartFired || loadSeqRef.current !== seq) return;
      postStartFired = true;
      if (postStartTimer) { clearTimeout(postStartTimer); postStartTimer = null; }
      audio.removeEventListener('playing', runPostStartTasks);

      triggerPrefetch(activePlaylist, resolvedIndex);

      if (isElectron && song.loudnessDb == null && !song.fileUrl && window.api?.ytm?.resolveStream) {
        const videoId = song.videoId || song.id;
        window.api.ytm.resolveStream(videoId).then((meta) => {
          if (loadSeqRef.current !== seq) return;
          if (Number.isFinite(Number(meta?.loudnessDb))) {
            currentLoudnessDbRef.current = Number(meta.loudnessDb);
            applyDspSettings();
          }
          if (meta?.duration && !song.duration) setDuration(meta.duration);
        }).catch(() => {});
      }

      const ytRadioId = song.videoId || (typeof song.id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(song.id) ? song.id : null);
      if (isElectron && !skipAutoRadio && autoRadioRef.current && activePlaylist.length <= 1) {
        const seedFallbackQueue = () => {
          if (loadSeqRef.current !== seq || queueRef.current.length > 1) return;
          const activeId = song.videoId || song.id;
          const fallbackPool = (playbackHelpersRef.current?.getFallbackTracks?.() || [])
            .filter((s) => (s?.videoId || s?.id) && (s.videoId || s.id) !== activeId);
          if (fallbackPool.length > 0) {
            const updated = [song, ...fallbackPool.slice(0, 25)];
            setQueue(updated);
            queueRef.current = updated;
            triggerPrefetch(updated, 0);
          }
        };
        if (ytRadioId && window.api?.ytm?.getNext) {
          window.api.ytm.getNext({ videoId: ytRadioId, playlistId: song.playlistId }).then((nextTracks) => {
            if (loadSeqRef.current !== seq || queueRef.current.length > 1) return;
            const hydrate = playbackHelpersRef.current?.hydrateSong;
            const filteredRaw = Array.isArray(nextTracks)
              ? nextTracks.filter((t) => {
                  const id = t?.videoId || t?.id;
                  return id && id !== ytRadioId;
                })
              : [];
            const filtered = hydrate ? filteredRaw.map(hydrate) : filteredRaw;
            if (filtered.length > 0) {
              const updated = [song, ...filtered];
              setQueue(updated);
              queueRef.current = updated;
              triggerPrefetch(updated, 0);
            } else {
              seedFallbackQueue();
            }
          }).catch(() => {
            seedFallbackQueue();
          });
        } else {
          seedFallbackQueue();
        }
      }
    };

    if (desiredPlayingRef.current) {
      audio.addEventListener('playing', runPostStartTasks, { once: true });
      postStartTimer = setTimeout(runPostStartTasks, 8000);
      postStartCleanupRef.current = () => {
        if (postStartTimer) { clearTimeout(postStartTimer); postStartTimer = null; }
        audio.removeEventListener('playing', runPostStartTasks);
      };
      audio.play().catch((err) => {
        if (err?.name !== 'AbortError') console.error(err);
        runPostStartTasks();
      });
    } else {
      audio.pause();
      setIsPlaying(false);
      if (!autoPlay && audio.readyState < 2 && playUrl) {
        setIsLoadingStream(true);
        const markReady = () => {
          if (loadSeqRef.current !== seq) return;
          setIsLoadingStream(false);
          runPostStartTasks();
        };
        const readyTimer = setTimeout(markReady, 1800);
        const onReadyEvt = () => {
          clearTimeout(readyTimer);
          markReady();
        };
        audio.addEventListener('loadeddata', onReadyEvt, { once: true });
        audio.addEventListener('canplay', onReadyEvt, { once: true });
        audio.addEventListener('error', onReadyEvt, { once: true });
        postStartCleanupRef.current = () => {
          clearTimeout(readyTimer);
          audio.removeEventListener('loadeddata', onReadyEvt);
          audio.removeEventListener('canplay', onReadyEvt);
          audio.removeEventListener('error', onReadyEvt);
        };
      } else {
        setIsLoadingStream(false);
        runPostStartTasks();
      }
    }
  }, [enableLegacySync, getAudio, playbackRate, audioOutputDeviceId, notifyTime, statsStartTracking, statsStopTracking, triggerPrefetch, ensureAudioGraph, applyDspSettings]);

  const resumePlayback = useCallback(() => {
    desiredPlayingRef.current = true;
    const audio = getAudio();
    audio.muted = false;
    if (!isResolvingStreamRef.current && audio.paused && audio.src) {
      audio.play().catch(console.error);
    }
  }, [getAudio]);

  const replaceQueue = useCallback((nextQueue, nextIndex = null) => {
    setQueue(nextQueue);
    queueRef.current = nextQueue;
    if (typeof nextIndex === 'number') {
      setCurrentIndex(nextIndex);
      currentIndexRef.current = nextIndex;
    }
    triggerPrefetch(nextQueue, typeof nextIndex === 'number' ? nextIndex : currentIndexRef.current);
  }, [triggerPrefetch]);

  const togglePlay = useCallback(() => {
    if (!currentSongRef.current) return false;
    isLocalActionRef.current = true;
    const audio = getAudio();
    audio.muted = false;
    const currentlyIntendedPlaying = isResolvingStreamRef.current
      ? desiredPlayingRef.current
      : !audio.paused;
    const nextDesired = !currentlyIntendedPlaying;
    desiredPlayingRef.current = nextDesired;
    if (!isResolvingStreamRef.current) {
      if (nextDesired) audio.play().catch(console.error);
      else audio.pause();
    }
    return nextDesired;
  }, [getAudio]);

  const pausePlayback = useCallback(() => {
    desiredPlayingRef.current = false;
    const audio = getAudio();
    if (!audio.paused) {
      audio.pause();
    }
  }, [getAudio]);

  const playNext = useCallback(async () => {
    const list = queueRef.current;
    if (!list.length) return;
    const audio = getAudio();
    if (isLoopRef.current) {
      isLocalActionRef.current = true;
      audio.currentTime = 0;
      audio.play().catch(console.error);
      return;
    }

    if (isShuffleRef.current && list.length > 1) {
      let nextIdx;
      do { nextIdx = Math.floor(Math.random() * list.length); }
      while (nextIdx === currentIndexRef.current);
      loadAndPlay(list[nextIdx], nextIdx, list);
      return;
    }

    const nextIdx = currentIndexRef.current + 1;
    if (nextIdx < list.length) {
      loadAndPlay(list[nextIdx], nextIdx, list);
      return;
    }

    // Reached end of queue (or 1-track queue): fetch radio continuation regardless of local download cache
    const last = currentSongRef.current;
    const ytId = last?.videoId || (typeof last?.id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(last.id) ? last.id : null);
    if (isElectron && autoRadioRef.current && ytId && window.api?.ytm?.getNext) {
      try {
        const radio = await window.api.ytm.getNext({ videoId: ytId, playlistId: last?.playlistId });
        const qKey = (t) => t?.videoId || t?.id || '';
        const seen = new Set(list.map(qKey).filter(Boolean));
        const freshRaw = (radio || []).filter((r) => {
          const id = qKey(r);
          return id && !seen.has(id);
        });
        const hydrate = playbackHelpersRef.current?.hydrateSong;
        const fresh = hydrate ? freshRaw.map(hydrate) : freshRaw;
        if (fresh.length > 0) {
          const expanded = [...list, ...fresh];
          loadAndPlay(expanded[list.length], list.length, expanded);
          return;
        }
      } catch { /* ignore */ }
    }

    // Offline / unavailable radio fallback for single-track queue so Next never replays the same song when Repeat is OFF
    const lastId = last?.videoId || last?.id;
    const fallbackPool = (playbackHelpersRef.current?.getFallbackTracks?.() || [])
      .filter((s) => (s?.videoId || s?.id) && (s.videoId || s.id) !== lastId);
    if (fallbackPool.length > 0) {
      const nextTrack = fallbackPool[0];
      const expanded = [...list, ...fallbackPool.slice(0, 25)];
      loadAndPlay(nextTrack, list.length, expanded);
      return;
    }

    if (list.length > 1) {
      loadAndPlay(list[0], 0, list);
    }
  }, [getAudio, loadAndPlay]);

  const playPrev = useCallback(() => {
    const list = queueRef.current;
    if (!list.length) return;
    const audio = getAudio();
    if (audio.currentTime > 3) {
      isLocalActionRef.current = true;
      audio.currentTime = 0;
      notifyTime(0);
      socketRef.current?.emit('seek', { currentTime: 0 });
      return;
    }
    const prevIdx = (currentIndexRef.current - 1 + list.length) % list.length;
    loadAndPlay(list[prevIdx], prevIdx, list);
  }, [getAudio, loadAndPlay, notifyTime]);

  useEffect(() => {
    playNextRef.current = playNext;
    playPrevRef.current = playPrev;
  }, [playNext, playPrev]);

  const seek = useCallback((time) => {
    isLocalActionRef.current = true;
    const audio = getAudio();
    audio.currentTime = time;
    notifyTime(time);
    syncMediaPositionState();
    socketRef.current?.emit('seek', { currentTime: time });
  }, [getAudio, notifyTime, syncMediaPositionState]);

  const changeVolume = useCallback((val) => {
    const audio = getAudio();
    audio.volume = val;
    setVolume(val);
  }, [getAudio]);

  const changeSpeed = useCallback((rate) => {
    const audio = getAudio();
    audio.playbackRate = rate;
    setPlaybackRate(rate);
    syncMediaPositionState();
  }, [getAudio, syncMediaPositionState]);

  const startSleepTimer = useCallback((minutes) => {
    const ms = Math.max(1, Number(minutes)) * 60 * 1000;
    const target = Date.now() + ms;
    setSleepEndAt(target);
    setSleepRemainingSec(Math.ceil(ms / 1000));
  }, []);

  const setSleepEndOfTrack = useCallback(() => {
    setSleepEndAt('end_of_track');
    setSleepRemainingSec(0);
  }, []);

  const cancelSleepTimer = useCallback(() => {
    setSleepEndAt(null);
    setSleepRemainingSec(0);
  }, []);

  // Queue management actions
  const addToQueue = useCallback((song) => {
    if (!song) return;
    if (!currentSongRef.current) {
      loadAndPlay(song, 0, [song]);
      return;
    }
    setQueue((prev) => {
      const next = [...prev, song];
      queueRef.current = next;
      triggerPrefetch(next, currentIndexRef.current);
      return next;
    });
  }, [loadAndPlay, triggerPrefetch]);

  const playNextInQueue = useCallback((song) => {
    if (!song) return;
    if (!currentSongRef.current) {
      loadAndPlay(song, 0, [song]);
      return;
    }
    setQueue((prev) => {
      const insertAt = Math.min(prev.length, Math.max(0, currentIndexRef.current + 1));
      const next = [...prev.slice(0, insertAt), song, ...prev.slice(insertAt)];
      queueRef.current = next;
      triggerPrefetch(next, currentIndexRef.current);
      return next;
    });
  }, [loadAndPlay, triggerPrefetch]);

  const removeFromQueue = useCallback((idx) => {
    setQueue((prev) => {
      if (idx < 0 || idx >= prev.length || idx === currentIndexRef.current) return prev;
      const next = prev.filter((_, i) => i !== idx);
      queueRef.current = next;
      if (idx < currentIndexRef.current) {
        const nextIdx = currentIndexRef.current - 1;
        setCurrentIndex(nextIdx);
        currentIndexRef.current = nextIdx;
      }
      return next;
    });
  }, []);

  const clearUpcomingQueue = useCallback(() => {
    const cur = currentSongRef.current;
    if (!cur) return;
    setQueue([cur]);
    queueRef.current = [cur];
    setCurrentIndex(0);
    currentIndexRef.current = 0;
  }, []);

  // OS MediaSession / Windows SMTC / Dynamic Island metadata & transport controls
  const trackKey = currentSong?.videoId || currentSong?.id || '';
  const trackTitle = currentSong?.title || '';
  const trackArtist = currentSong?.artist || currentSong?.channel || '';
  const trackAlbum = currentSong?.album || '';
  const trackThumb = currentSong?.albumArtLarge || currentSong?.thumbnailLarge || currentSong?.albumArt || currentSong?.thumbnail || '';

  useEffect(() => {
    if (Capacitor.isNativePlatform()) return;
    if (isElectron) {
      document.title = trackTitle
        ? (trackArtist ? `${trackTitle} · ${trackArtist}` : trackTitle)
        : 'NatureSide';
    }
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    if (!currentSong) {
      if (isElectron) {
        navigator.mediaSession.metadata = null;
        navigator.mediaSession.playbackState = 'none';
      }
      return;
    }

    const baseUrl = electronServerBase || getCachedElectronServerUrl() || '';
    const artwork = buildMediaArtwork(currentSong, baseUrl);
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: trackTitle || 'Unknown Title',
        artist: trackArtist || 'Unknown Artist',
        album: trackAlbum || '',
        artwork,
      });
    } catch { /* ignore */ }

    const bind = (action, handler) => {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* unsupported action */ }
    };
    bind('play', () => {
      if (mediaHandlersRef.current?.onPlay) mediaHandlersRef.current.onPlay();
      else resumePlayback();
    });
    bind('pause', () => {
      if (mediaHandlersRef.current?.onPause) mediaHandlersRef.current.onPause();
      else pausePlayback();
    });
    bind('stop', () => {
      if (mediaHandlersRef.current?.onPause) mediaHandlersRef.current.onPause();
      else pausePlayback();
    });
    bind('previoustrack', () => {
      if (mediaHandlersRef.current?.onPrev) mediaHandlersRef.current.onPrev();
      else playPrevRef.current?.();
    });
    bind('nexttrack', () => {
      if (mediaHandlersRef.current?.onNext) mediaHandlersRef.current.onNext();
      else playNextRef.current?.();
    });
    bind('seekto', (details) => {
      if (!Number.isFinite(details?.seekTime)) return;
      if (mediaHandlersRef.current?.onSeek) mediaHandlersRef.current.onSeek(details.seekTime);
      else seek(details.seekTime);
    });
    bind('seekbackward', (details) => {
      const a = getAudio();
      const step = details?.seekOffset || dspPrefsRef.current.seekStepSec || 10;
      const target = Math.max(0, (a.currentTime || 0) - step);
      if (mediaHandlersRef.current?.onSeek) mediaHandlersRef.current.onSeek(target);
      else seek(target);
    });
    bind('seekforward', (details) => {
      const a = getAudio();
      const step = details?.seekOffset || dspPrefsRef.current.seekStepSec || 10;
      const dur = Number.isFinite(a.duration) ? a.duration : Infinity;
      const target = Math.min(dur, (a.currentTime || 0) + step);
      if (mediaHandlersRef.current?.onSeek) mediaHandlersRef.current.onSeek(target);
      else seek(target);
    });

    return () => {
      ['play', 'pause', 'stop', 'previoustrack', 'nexttrack', 'seekto', 'seekbackward', 'seekforward'].forEach((action) => {
        try { navigator.mediaSession.setActionHandler(action, null); } catch { /* ignore */ }
      });
    };
  }, [currentSong, trackKey, trackTitle, trackArtist, trackAlbum, trackThumb, electronServerBase, getAudio, resumePlayback, pausePlayback, seek]);

  useEffect(() => {
    if (Capacitor.isNativePlatform()) return;
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    if (!currentSong && !isElectron) return;
    navigator.mediaSession.playbackState = !currentSong ? 'none' : isPlaying ? 'playing' : 'paused';
    if (currentSong) syncMediaPositionState();
  }, [currentSong, isPlaying, syncMediaPositionState]);

  // Native Music Controls (Android)
  useEffect(() => {
    if (!Capacitor.isNativePlatform() || !currentSong) return;
    const audio = getAudio();
    const interval = setInterval(() => {
      if (!MusicControls) return;
      clearInterval(interval);
      MusicControls.create({
        track: currentSong.title,
        artist: currentSong.artist || 'Offline',
        cover: currentSong.albumArt || '',
        isPlaying,
        dismissable: false,
        hasPrev: true,
        hasNext: true,
        hasClose: false,
      });
      MusicControls.subscribe((action) => {
        const message = JSON.parse(action).message;
        if (message === 'music-controls-next') playNextRef.current?.();
        else if (message === 'music-controls-previous') playPrevRef.current?.();
        else if (message === 'music-controls-pause') audio.pause();
        else if (message === 'music-controls-play') audio.play().catch(() => {});
      });
      MusicControls.listen();
    }, 200);
    return () => clearInterval(interval);
  }, [getAudio, currentSong, isPlaying]);

  return {
    isPlaying,
    isLoadingStream,
    currentSong,
    queue,
    currentIndex,
    duration,
    volume,
    playbackRate,
    isShuffle,
    isLoop,
    autoRadio,
    analyser: null,
    setIsShuffle,
    setIsLoop,
    setAutoRadio,
    subscribeTime,
    getCurrentTime,
    loadAndPlay,
    togglePlay,
    resumePlayback,
    pausePlayback,
    playNext,
    playPrev,
    seek,
    changeVolume,
    changeSpeed,
    addToQueue,
    playNextInQueue,
    removeFromQueue,
    clearUpcomingQueue,
    replaceQueue,
    setTrackEndedHandler,
    setMediaActionHandlers,
    setPlaybackHelpers,
    sleepEndAt,
    sleepRemainingSec,
    startSleepTimer,
    setSleepEndOfTrack,
    cancelSleepTimer,
  };
}
