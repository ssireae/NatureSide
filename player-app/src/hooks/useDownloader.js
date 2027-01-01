import { useState, useEffect, useCallback, useMemo } from 'react';
import { isElectron } from '../utils/platform';

export function useDownloader(onLibraryRefresh) {
  const [queue, setQueue] = useState([]);
  const [syncState, setSyncState] = useState({
    isRunning: false,
    currentSong: '',
    percent: 0,
    speed: '',
    eta: '',
    statusMessage: '',
    log: [],
  });

  useEffect(() => {
    if (!isElectron) return;

    window.api.download?.getQueue?.().then((q) => {
      if (Array.isArray(q)) setQueue(q);
    }).catch(() => {});

    const unsubProgress = window.api.onDownloadProgress((event) => {
      if (event.type === 'queue_updated') {
        setQueue(event.queue || []);
      } else if (event.type === 'status') {
        setSyncState((prev) => ({
          ...prev,
          statusMessage: event.message,
          log: [...prev.log.slice(-50), event.message],
        }));
      } else if (event.type === 'progress') {
        setSyncState((prev) => ({
          ...prev,
          isRunning: true,
          currentSong: event.song || prev.currentSong,
          percent: event.percent ?? prev.percent,
          speed: event.speed ?? '',
          eta: event.eta ?? '',
        }));
      } else if (event.type === 'done') {
        setSyncState((prev) => ({
          ...prev,
          isRunning: false,
          percent: 0,
          currentSong: '',
          statusMessage: event.message || 'Sync complete!',
        }));
        if (onLibraryRefresh) onLibraryRefresh();
      } else if (event.type === 'error') {
        setSyncState((prev) => ({
          ...prev,
          isRunning: false,
          statusMessage: 'Error: ' + event.message,
        }));
      }
    });

    const unsubLib = window.api.onLibraryUpdated?.(() => {
      if (onLibraryRefresh) onLibraryRefresh();
    });

    return () => {
      unsubProgress?.();
      unsubLib?.();
    };
  }, [onLibraryRefresh]);

  const startSync = useCallback(async () => {
    setSyncState((prev) => ({
      ...prev,
      isRunning: true,
      percent: 0,
      currentSong: '',
      statusMessage: 'Syncing liked & recent tracks via InnerTube...',
      log: [],
    }));
    if (isElectron) {
      await window.api.startSync();
    } else {
      await new Promise((r) => setTimeout(r, 400));
      setSyncState((prev) => ({ ...prev, isRunning: false, statusMessage: 'Library Refreshed!' }));
      if (onLibraryRefresh) onLibraryRefresh();
    }
  }, [onLibraryRefresh]);

  const enqueue = useCallback(async (songs) => {
    if (!isElectron || !window.api?.download?.enqueue) return;
    const res = await window.api.download.enqueue(songs);
    if (res?.queue) setQueue(res.queue);
    return res;
  }, []);

  const pause = useCallback((songId) => window.api?.download?.pause(songId), []);
  const resume = useCallback((songId) => window.api?.download?.resume(songId), []);
  const retry = useCallback((songId) => window.api?.download?.retry(songId), []);
  const cancel = useCallback((songId) => window.api?.download?.cancel(songId), []);
  const pauseAll = useCallback(() => window.api?.download?.pauseAll(), []);
  const resumeAll = useCallback(() => window.api?.download?.resumeAll(), []);
  const clearCompleted = useCallback(() => window.api?.download?.clearCompleted(), []);

  const queueMap = useMemo(() => {
    const map = {};
    for (const item of queue) map[item.song_id] = item;
    return map;
  }, [queue]);

  const activeCount = useMemo(
    () => queue.filter((q) => q.status === 'queued' || q.status === 'downloading').length,
    [queue]
  );

  return {
    queue,
    queueMap,
    activeCount,
    syncState,
    startSync,
    enqueue,
    pause,
    resume,
    retry,
    cancel,
    pauseAll,
    resumeAll,
    clearCompleted,
  };
}
