import { useEffect, useState } from 'react';
import {
  Download, Pause, Play, RotateCw, Trash2, CheckCircle2, AlertTriangle, HardDrive, FolderOpen, FolderDown,
} from 'lucide-react';
import { isElectron } from '../utils/platform';

function formatBytes(bytes = 0) {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export default function DownloadManagerView({
  queue,
  onPause,
  onResume,
  onRetry,
  onCancel,
  onPauseAll,
  onResumeAll,
  onClearCompleted,
}) {
  const [cacheStats, setCacheStats] = useState({ count: 0, totalBytes: 0 });
  const [downloadFolder, setDownloadFolder] = useState({ currentDir: '', isCustom: false });
  const [savingId, setSavingId] = useState(null);

  const loadCacheStats = async () => {
    if (!isElectron || !window.api?.cache?.getStats) return;
    try {
      const st = await window.api.cache.getStats();
      setCacheStats(st || { count: 0, totalBytes: 0 });
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (!isElectron || !window.api?.cache?.getStats) return;
    let active = true;
    window.api.cache.getStats().then((st) => {
      if (active) setCacheStats(st || { count: 0, totalBytes: 0 });
    }).catch(() => {});
    window.api.storage?.getDownloadFolder?.().then((res) => {
      if (active && res?.currentDir) {
        setDownloadFolder({ currentDir: res.currentDir, isCustom: Boolean(res.isCustom) });
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [queue.length]);

  const handleChooseDownloadFolder = async () => {
    if (!isElectron || !window.api?.storage?.chooseDownloadFolder) return;
    try {
      const res = await window.api.storage.chooseDownloadFolder();
      if (res?.currentDir) {
        setDownloadFolder({ currentDir: res.currentDir, isCustom: Boolean(res.isCustom) });
      }
    } catch { /* ignore */ }
  };

  const handleSaveCopyAs = async (item) => {
    if (!isElectron || !window.api?.storage?.saveTrackAs || savingId) return;
    setSavingId(item.song_id);
    try {
      await window.api.storage.saveTrackAs({
        songId: item.song_id,
        title: item.title,
        artist: item.artist,
      });
    } finally {
      setSavingId(null);
    }
  };

  const handleClearCache = async () => {
    if (!window.api?.cache?.clear) return;
    await window.api.cache.clear();
    loadCacheStats();
  };

  const activeCount = queue.filter((q) => q.status === 'queued' || q.status === 'downloading').length;
  const pausedCount = queue.filter((q) => q.status === 'paused').length;
  const failedCount = queue.filter((q) => q.status === 'failed').length;
  const completedCount = queue.filter((q) => q.status === 'completed').length;

  return (
    <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight" style={{ color: 'var(--md-on-surface)' }}>
            Downloads & Storage
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
            Parallel 1 MB range downloads · lossless M4A / Opus remux
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeCount > 0 && (
            <button
              type="button"
              onClick={onPauseAll}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold cursor-pointer m3-transition"
              style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface)' }}
            >
              <Pause size={13} /> Pause All
            </button>
          )}
          {pausedCount > 0 && (
            <button
              type="button"
              onClick={onResumeAll}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold cursor-pointer m3-transition"
              style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
            >
              <Play size={13} fill="currentColor" /> Resume All ({pausedCount})
            </button>
          )}
          {failedCount > 0 && (
            <button
              type="button"
              onClick={() => onRetry(null)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/30 hover:bg-amber-500/30 cursor-pointer"
            >
              <RotateCw size={13} /> Retry Failed ({failedCount})
            </button>
          )}
          {completedCount > 0 && (
            <button
              type="button"
              onClick={onClearCompleted}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold cursor-pointer m3-transition"
              style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface-variant)' }}
            >
              <Trash2 size={13} /> Clear Finished
            </button>
          )}
        </div>
      </div>

      {/* Download Folder Card */}
      {isElectron && downloadFolder.currentDir && (
        <div
          className="rounded-3xl p-4 flex flex-wrap items-center justify-between gap-4"
          style={{ background: 'var(--md-surface-container-low)' }}
        >
          <div className="flex items-center gap-3.5 min-w-0 flex-1">
            <div
              className="w-11 h-11 rounded-2xl flex items-center justify-center shrink-0"
              style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
            >
              <FolderOpen size={19} />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold" style={{ color: 'var(--md-on-surface)' }}>
                Save Folder {downloadFolder.isCustom ? '(Custom)' : '(Default)'}
              </p>
              <p className="text-xs font-mono truncate" style={{ color: 'var(--md-on-surface-variant)' }}>
                {downloadFolder.currentDir}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleChooseDownloadFolder}
              className="px-4 py-2 rounded-full text-xs font-semibold cursor-pointer m3-transition hover:brightness-110"
              style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
            >
              Change Folder
            </button>
            <button
              type="button"
              onClick={() => window.api?.storage?.openDownloadFolder?.()}
              className="px-3.5 py-2 rounded-full text-xs font-semibold cursor-pointer m3-transition"
              style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface)' }}
            >
              Open
            </button>
          </div>
        </div>
      )}

      {/* Audio Cache Card */}
      <div
        className="rounded-3xl p-4 flex flex-wrap items-center justify-between gap-4"
        style={{ background: 'var(--md-surface-container-low)' }}
      >
        <div className="flex items-center gap-3.5">
          <div
            className="w-11 h-11 rounded-2xl flex items-center justify-center"
            style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
          >
            <HardDrive size={19} />
          </div>
          <div>
            <p className="text-sm font-bold" style={{ color: 'var(--md-on-surface)' }}>Stream Playback Cache</p>
            <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
              {cacheStats.count || 0} cached track(s) · {formatBytes(cacheStats.totalBytes)} (reused automatically for zero-network downloads)
            </p>
          </div>
        </div>
        {cacheStats.count > 0 && (
          <button
            type="button"
            onClick={handleClearCache}
            className="px-4 py-2 rounded-full text-xs font-semibold hover:bg-red-500/20 hover:text-red-300 m3-transition cursor-pointer"
            style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface-variant)' }}
          >
            Clear Cache
          </button>
        )}
      </div>

      {queue.length === 0 ? (
        <div className="py-16 text-center text-sm" style={{ color: 'var(--md-on-surface-variant)' }}>
          <Download size={36} className="mx-auto mb-3 opacity-35" />
          Download queue is empty. Sync Liked Songs or save tracks from Home & Search.
        </div>
      ) : (
        <div className="space-y-2">
          {queue.map((item) => {
            const pct = Math.round(item.progress || 0);
            return (
              <div
                key={item.song_id}
                className="rounded-2xl p-3 flex items-center gap-3.5"
                style={{ background: 'var(--md-surface-container-low)' }}
              >
                <div className="w-12 h-12 rounded-xl overflow-hidden shrink-0" style={{ background: 'var(--md-surface-container-highest)' }}>
                  {item.thumbnail_url && (
                    <img src={item.thumbnail_url} alt={item.title} className="w-full h-full object-cover" loading="lazy" />
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold truncate" style={{ color: 'var(--md-on-surface)' }}>{item.title}</p>
                    <span className="text-xs font-mono shrink-0" style={{ color: 'var(--md-on-surface-variant)' }}>
                      {item.status === 'downloading' && `${pct}%`}
                      {item.status === 'queued' && 'Queued'}
                      {item.status === 'paused' && 'Paused'}
                      {item.status === 'completed' && 'Saved'}
                      {item.status === 'failed' && 'Failed'}
                    </span>
                  </div>
                  <p className="text-xs truncate" style={{ color: 'var(--md-on-surface-variant)' }}>{item.artist}</p>

                  {(item.status === 'downloading' || item.status === 'paused') && (
                    <div className="w-full h-1.5 rounded-full overflow-hidden mt-2" style={{ background: 'var(--md-surface-container-highest)' }}>
                      <div
                        className="h-full rounded-full transition-all duration-200"
                        style={{
                          width: `${pct}%`,
                          background: item.status === 'paused' ? '#f59e0b' : 'var(--md-primary)',
                        }}
                      />
                    </div>
                  )}

                  {item.status === 'failed' && item.error && (
                    <p className="text-[11px] text-red-400 mt-1 flex items-center gap-1 truncate">
                      <AlertTriangle size={12} /> {item.error}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {(item.status === 'downloading' || item.status === 'queued') && (
                    <button
                      type="button"
                      title="Pause"
                      onClick={() => onPause(item.song_id)}
                      className="p-2 rounded-full cursor-pointer m3-transition hover:brightness-110"
                      style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface)' }}
                    >
                      <Pause size={14} />
                    </button>
                  )}
                  {item.status === 'paused' && (
                    <button
                      type="button"
                      title="Resume"
                      onClick={() => onResume(item.song_id)}
                      className="p-2 rounded-full cursor-pointer m3-transition"
                      style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                    >
                      <Play size={14} fill="currentColor" />
                    </button>
                  )}
                  {item.status === 'failed' && (
                    <button
                      type="button"
                      title="Retry"
                      onClick={() => onRetry(item.song_id)}
                      className="p-2 rounded-full bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 cursor-pointer"
                    >
                      <RotateCw size={14} />
                    </button>
                  )}
                  {item.status === 'completed' ? (
                    <div className="flex items-center gap-1.5">
                      {isElectron && (
                        <button
                          type="button"
                          title="Save file to another folder"
                          disabled={savingId === item.song_id}
                          onClick={() => handleSaveCopyAs(item)}
                          className="p-2 rounded-full cursor-pointer m3-transition hover:brightness-110 disabled:opacity-50"
                          style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface)' }}
                        >
                          <FolderDown size={14} />
                        </button>
                      )}
                      <CheckCircle2 size={18} className="mx-1" style={{ color: 'var(--md-primary)' }} />
                    </div>
                  ) : (
                    <button
                      type="button"
                      title="Remove"
                      onClick={() => onCancel(item.song_id)}
                      className="p-2 rounded-full hover:bg-red-500/20 hover:text-red-300 cursor-pointer"
                      style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface-variant)' }}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
