import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import { isElectron, getServerUrl } from '../utils/platform';
import { getLocalSongs } from '../utils/mobileSync';

export function useSongs() {
  const [songs, setSongs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const pendingPlayDeltasRef = useRef(new Map());
  const lastPlayFlushRef = useRef(0);

  const fetchSongsData = useCallback(async () => {
    if (isElectron) {
      return await window.api.scanMusic();
    }
    if (Capacitor.isNativePlatform()) {
      return await getLocalSongs();
    }
    const code = new URLSearchParams(window.location.search).get('code') || localStorage.getItem('jam_code') || '';
    const headers = code ? { 'x-access-code': code } : {};
    const query = code ? `?code=${encodeURIComponent(code)}` : '';
    const res = await fetch(`${getServerUrl()}/api/songs${query}`, { headers });
    if (res.ok) {
      const remoteSongs = await res.json();
      return Array.isArray(remoteSongs) ? remoteSongs : [];
    }
    return [];
  }, []);

  const loadSongs = useCallback(async () => {
    setLoading(true);
    try {
      const next = await fetchSongsData();
      setSongs(next);
    } catch (err) {
      console.error('Failed to load songs:', err);
    } finally {
      setLoading(false);
    }
  }, [fetchSongsData]);

  useEffect(() => {
    let active = true;
    fetchSongsData()
      .then((next) => {
        if (active) setSongs(next);
      })
      .catch((err) => console.error('Failed to load songs:', err))
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [fetchSongsData]);

  const { librarySongs, recentSongs } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? songs.filter((s) =>
          (s.title || '').toLowerCase().includes(q) ||
          (s.artist || '').toLowerCase().includes(q)
        )
      : songs;
    return {
      librarySongs: filtered.filter((s) => s.source !== 'recent'),
      recentSongs: filtered.filter((s) => s.source === 'recent'),
    };
  }, [songs, searchQuery]);

  const deleteSong = async (song) => {
    try {
      const result = await window.api.deleteSong(song.fileName);
      if (result.success) {
        loadSongs(); // refresh list
      } else {
        alert('Delete failed: ' + result.error);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const keepSong = async (song) => {
    try {
      const result = await window.api.keepSong(song.id);
      if (result.success) {
        loadSongs(); // refresh list
      } else {
        alert('Keep failed: ' + result.error);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const flushPlayDeltas = useCallback(() => {
    const map = pendingPlayDeltasRef.current;
    if (map.size === 0) return;
    const snapshot = new Map(map);
    map.clear();
    lastPlayFlushRef.current = Date.now();
    setSongs((prevSongs) =>
      prevSongs.map((s) => {
        const delta = snapshot.get(s.id);
        return delta ? { ...s, playTime: (s.playTime || 0) + delta } : s;
      })
    );
  }, []);

  useEffect(() => () => flushPlayDeltas(), [flushPlayDeltas]);

  const incrementSongPlayTime = useCallback((songId, seconds) => {
    if (!songId || !Number.isFinite(seconds) || seconds <= 0) return;
    const now = Date.now();
    if (!lastPlayFlushRef.current) lastPlayFlushRef.current = now;
    const map = pendingPlayDeltasRef.current;
    map.set(songId, (map.get(songId) || 0) + seconds);
    // Batch UI state updates to ~10s intervals instead of cloning the full library 4x/sec on timeupdate
    if (now - lastPlayFlushRef.current >= 10000) {
      flushPlayDeltas();
    }
  }, [flushPlayDeltas]);

  return { 
    songs: librarySongs, // default fallback to librarySongs
    librarySongs,
    recentSongs,
    allSongs: songs, 
    loading, 
    loadSongs, 
    deleteSong, 
    keepSong,
    searchQuery, 
    setSearchQuery,
    incrementSongPlayTime
  };
}
