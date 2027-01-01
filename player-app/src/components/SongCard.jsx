import { Play, Pause, Trash2, MoreVertical, ListPlus, Plus, Users, FolderPlus, X } from 'lucide-react';
import { memo, useState, useEffect, useRef } from 'react';

function formatPlayTime(seconds) {
  if (!seconds || seconds < 1) return '';
  const secs = Math.round(seconds);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

const SongCard = memo(function SongCard({
  song,
  isPlaying,
  isCurrentTrack,
  onPlay,
  onAddToQueue,
  onAddToTogether,
  onOpenAddToPlaylist,
  onRemoveFromPlaylist,
  onDelete,
  onKeep,
  webMode = false,
}) {
  const [showMenu, setShowMenu] = useState(false);
  const cardRef = useRef(null);
  const menuRef = useRef(null);

  useEffect(() => {
    if (!showMenu) return;
    function handleClickOutside(e) {
      if (menuRef.current && !menuRef.current.contains(e.target) &&
          cardRef.current && !cardRef.current.contains(e.target)) {
        setShowMenu(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showMenu]);

  const handleDelete = (e) => {
    e.stopPropagation();
    setShowMenu(false);
    if (window.confirm(`Delete "${song.title}"?`)) {
      onDelete?.(song);
    }
  };

  const active = isCurrentTrack ?? isPlaying;

  return (
    <div
      ref={cardRef}
      onClick={onPlay}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setShowMenu((v) => !v); }}
      className={`group relative p-3 cursor-pointer m3-transition ${
        webMode
          ? 'rounded-2xl border border-white/[0.08] backdrop-blur-md'
          : `rounded-2xl ${active ? '' : 'hover:bg-[var(--md-surface-container-high)]'}`
      }`}
      style={{
        background: active
          ? 'color-mix(in srgb, var(--md-primary-container) 45%, var(--md-surface-container-high))'
          : (!webMode ? undefined : 'var(--md-surface-container-low)'),
      }}
    >
      <div
        className="relative mb-2.5 aspect-square rounded-xl overflow-hidden"
        style={{ background: 'var(--md-surface-container-highest)' }}
      >
        {song.albumArt ? (
          <img
            src={song.albumArt}
            alt={song.title}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
            loading="lazy"
            decoding="async"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center" style={{ color: 'var(--md-on-surface-variant)' }}>
            <svg width="34" height="34" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
            </svg>
          </div>
        )}

        <button
          type="button"
          aria-label={isPlaying ? `Pause ${song.title}` : `Play ${song.title}`}
          className={`absolute bottom-2 right-2 w-10 h-10 flex items-center justify-center shadow-lg cursor-pointer m3-transition hover:brightness-110 active:scale-95 ${
            isPlaying ? 'rounded-2xl' : 'rounded-full'
          } ${active ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0'}`}
          style={{
            background: 'var(--md-primary-container)',
            color: 'var(--md-on-primary-container)',
          }}
          onClick={(e) => { e.stopPropagation(); onPlay(); }}
        >
          {isPlaying ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" className="ml-0.5" />}
        </button>

        {onAddToQueue && (
          <button
            type="button"
            title="Add to Queue"
            aria-label={`Add ${song.title} to queue`}
            className="absolute bottom-2 left-2 w-8 h-8 rounded-full bg-black/80 flex items-center justify-center text-white opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 m3-transition hover:bg-black/95 cursor-pointer"
            onClick={(e) => { e.stopPropagation(); onAddToQueue(song); }}
          >
            <ListPlus size={14} />
          </button>
        )}

        {song.source === 'recent' && onKeep && (
          <button
            type="button"
            title="Keep permanently in library"
            aria-label={`Keep ${song.title} permanently`}
            className="absolute top-2 left-2 w-8 h-8 rounded-full bg-emerald-600/90 flex items-center justify-center text-white opacity-0 group-hover:opacity-100 transition-opacity hover:bg-emerald-500 cursor-pointer"
            onClick={(e) => { e.stopPropagation(); onKeep(song); }}
          >
            <Plus size={15} />
          </button>
        )}
      </div>

      <div className="flex items-start justify-between gap-1">
        <div className="min-w-0 flex-1">
          <p
            className="text-[13.5px] font-semibold truncate"
            style={{ color: active ? 'var(--md-primary)' : 'var(--md-on-surface)' }}
          >
            {song.title}
          </p>
          <p className="text-xs truncate mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
            {song.artist || 'Unknown Artist'}
          </p>
        </div>

        {(onDelete || onAddToQueue || onOpenAddToPlaylist || onRemoveFromPlaylist) && (
          <button
            type="button"
            aria-label="More options"
            onClick={(e) => { e.stopPropagation(); setShowMenu((v) => !v); }}
            className="p-1 rounded-full hover:bg-white/10 transition-colors cursor-pointer opacity-65 group-hover:opacity-100"
            style={{ color: 'var(--md-on-surface-variant)' }}
          >
            <MoreVertical size={15} />
          </button>
        )}
      </div>

      {song.playTime > 0 && (
        <div className="mt-1 flex items-center justify-between text-[10px] font-medium" style={{ color: 'var(--md-on-surface-variant)' }}>
          <span>{formatPlayTime(song.playTime)} played</span>
          {song.source === 'recent' && <span className="text-amber-400/90">History</span>}
        </div>
      )}

      {showMenu && (
        <div
          ref={menuRef}
          onClick={(e) => e.stopPropagation()}
          className="absolute right-2 bottom-10 z-40 w-44 rounded-2xl border shadow-2xl py-1.5 text-xs"
          style={{
            background: 'var(--md-surface-container-high)',
            borderColor: 'var(--md-outline-variant)',
            color: 'var(--md-on-surface)',
          }}
        >
          {onAddToQueue && (
            <button
              type="button"
              onClick={() => { setShowMenu(false); onAddToQueue(song); }}
              className="w-full flex items-center gap-2.5 px-3.5 py-2 text-left hover:bg-white/10 cursor-pointer"
            >
              <ListPlus size={14} /> Add to Queue
            </button>
          )}
          {onOpenAddToPlaylist && (
            <button
              type="button"
              onClick={() => { setShowMenu(false); onOpenAddToPlaylist(song); }}
              className="w-full flex items-center gap-2.5 px-3.5 py-2 text-left hover:bg-white/10 cursor-pointer"
            >
              <FolderPlus size={14} /> Add to Playlist
            </button>
          )}
          {onRemoveFromPlaylist && (
            <button
              type="button"
              onClick={() => { setShowMenu(false); onRemoveFromPlaylist(song); }}
              className="w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-amber-300 hover:bg-white/10 cursor-pointer"
            >
              <X size={14} /> Remove from Playlist
            </button>
          )}
          {onAddToTogether && (
            <button
              type="button"
              onClick={() => { setShowMenu(false); onAddToTogether(song); }}
              className="w-full flex items-center gap-2.5 px-3.5 py-2 text-left hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--md-primary)' }}
            >
              <Users size={14} /> Add to Together
            </button>
          )}
          {song.source === 'recent' && onKeep && (
            <button
              type="button"
              onClick={() => { setShowMenu(false); onKeep(song); }}
              className="w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-emerald-400 hover:bg-white/10 cursor-pointer"
            >
              <Plus size={14} /> Keep Permanently
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              onClick={handleDelete}
              className="w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-red-400 hover:bg-red-500/15 cursor-pointer"
            >
              <Trash2 size={14} /> Delete
            </button>
          )}
        </div>
      )}
    </div>
  );
});

export default SongCard;
