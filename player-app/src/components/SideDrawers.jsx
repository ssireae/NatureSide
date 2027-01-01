import QueueWindow from './QueueWindow';
import { X, Trash2, Radio, ListMusic, Play } from 'lucide-react';
import { lazy, Suspense } from 'react';
const LyricsPanel = lazy(() => import('./LyricsPanel'));

export function QueueDrawer({
  open,
  onClose,
  queue,
  currentIndex,
  autoRadio,
  onToggleAutoRadio,
  onSelectTrack,
  onRemoveTrack,
  onClearUpcoming,
}) {
  if (!open) return null;

  return (
    <aside
      className="w-80 xl:w-96 shrink-0 h-full rounded-2xl flex flex-col min-h-0 overflow-hidden"
      style={{ background: 'var(--md-surface-container-low)' }}
    >
      <div className="px-4 py-3.5 border-b border-white/[0.06] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ListMusic size={17} style={{ color: 'var(--md-primary)' }} />
          <h3 className="text-sm font-bold" style={{ color: 'var(--md-on-surface)' }}>Queue</h3>
          <span className="text-[11px] font-mono" style={{ color: 'var(--md-on-surface-variant)' }}>({queue.length})</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onClearUpcoming}
            className="text-[11px] px-2.5 py-1 rounded-full hover:bg-white/10 cursor-pointer"
            style={{ color: 'var(--md-on-surface-variant)' }}
          >
            Clear
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close queue"
            className="p-1.5 rounded-full hover:bg-white/10 cursor-pointer"
            style={{ color: 'var(--md-on-surface-variant)' }}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Auto-Radio toggle */}
      <div className="px-4 py-2.5 border-b border-white/[0.05] flex items-center justify-between" style={{ background: 'var(--md-surface-container)' }}>
        <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--md-on-surface)' }}>
          <Radio size={14} style={{ color: autoRadio ? 'var(--md-primary)' : 'var(--md-on-surface-variant)' }} />
          <span>Auto-Radio</span>
        </div>
        <button
          type="button"
          onClick={onToggleAutoRadio}
          className="w-9 h-5 rounded-full m3-transition relative cursor-pointer"
          style={{
            background: autoRadio ? 'var(--md-primary)' : 'var(--md-surface-container-highest)',
          }}
        >
          <span
            className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
              autoRadio ? 'translate-x-4' : 'translate-x-0'
            }`}
          />
        </button>
      </div>

      {queue.length === 0 ? (
        <p className="text-xs text-center py-10" style={{ color: 'var(--md-on-surface-variant)' }}>Queue is empty</p>
      ) : (
        <QueueWindow queue={queue} gap={2} className="flex-1 overflow-y-auto p-2">
          {(song, idx) => {
            const isCurrent = idx === currentIndex;
            const thumb = song.albumArt || song.thumbnail;
            return (
              <div
                key={`${song.id || song.videoId || idx}-${idx}`}
                onClick={() => onSelectTrack(song, idx)}
                className="group flex items-center gap-2.5 px-2.5 py-2 rounded-xl cursor-pointer m3-transition"
                style={{
                  background: isCurrent ? 'color-mix(in srgb, var(--md-primary-container) 55%, transparent)' : 'transparent',
                }}
              >
                <div className="relative w-10 h-10 rounded-lg overflow-hidden shrink-0" style={{ background: 'var(--md-surface-container-highest)' }}>
                  {thumb && <img src={thumb} alt={song.title} className="w-full h-full object-cover" loading="lazy" />}
                  {isCurrent && (
                    <div className="absolute inset-0 bg-black/45 flex items-center justify-center">
                      <Play size={13} fill="white" className="text-white" />
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p
                    className="text-xs font-semibold truncate"
                    style={{ color: isCurrent ? 'var(--md-primary)' : 'var(--md-on-surface)' }}
                  >
                    {song.title}
                  </p>
                  <p className="text-[11px] truncate" style={{ color: 'var(--md-on-surface-variant)' }}>{song.artist}</p>
                </div>
                {!isCurrent && (
                  <button
                    type="button"
                    aria-label="Remove from queue"
                    onClick={(e) => { e.stopPropagation(); onRemoveTrack(idx); }}
                    className="p-1.5 rounded-full hover:text-red-400 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                    style={{ color: 'var(--md-on-surface-variant)' }}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            );
          }}
        </QueueWindow>
      )}
    </aside>
  );
}

export function LyricsDrawer({
  open,
  onClose,
  currentSong,
  duration,
  isPlaying,
  playbackRate,
  subscribeTime,
  getCurrentTime,
  onSeek,
  prefs,
  onUpdatePrefs,
}) {
  if (!open) return null;

  return (
    <aside
      className="w-80 xl:w-[390px] shrink-0 h-full rounded-2xl flex flex-col min-h-0 overflow-hidden"
      style={{ background: 'var(--md-surface-container-low)', color: 'var(--md-on-surface)' }}
    >
      <Suspense fallback={null}>
        <LyricsPanel
          active={open}
          currentSong={currentSong}
          duration={duration}
          isPlaying={isPlaying}
          playbackRate={playbackRate}
          subscribeTime={subscribeTime}
          getCurrentTime={getCurrentTime}
          onSeek={onSeek}
          prefs={prefs}
          onUpdatePrefs={onUpdatePrefs}
          onClose={onClose}
        />
      </Suspense>
    </aside>
  );
}
