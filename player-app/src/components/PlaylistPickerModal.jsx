import { useEffect, useState } from 'react';
import { X, FolderPlus, Check, Music, Plus } from 'lucide-react';

export default function PlaylistPickerModal({
  song,
  playlists = [],
  onClose,
  onToggleSong,
  onCreateAndAdd,
}) {
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!song) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [song, onClose]);

  if (!song) return null;

  const songId = String(song.videoId || song.id || '');
  const art = song.albumArt || song.thumbnail || '';

  const handleCreate = async (e) => {
    e.preventDefault();
    const clean = newName.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      await onCreateAndAdd?.(clean, song);
      setNewName('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Add to Playlist"
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      style={{ background: 'var(--md-scrim)', backdropFilter: 'blur(8px)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        className="w-full max-w-sm rounded-3xl border shadow-2xl p-5 space-y-4 relative"
        style={{
          background: 'var(--md-surface-container-high)',
          borderColor: 'var(--md-outline-variant)',
          color: 'var(--md-on-surface)',
        }}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close playlist picker"
          className="absolute top-4 right-4 w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/10 cursor-pointer"
          style={{ color: 'var(--md-on-surface-variant)' }}
        >
          <X size={16} />
        </button>

        <div className="flex items-center gap-3 pr-8">
          <div
            className="w-11 h-11 rounded-xl overflow-hidden shrink-0 flex items-center justify-center"
            style={{ background: 'var(--md-surface-container-highest)' }}
          >
            {art ? (
              <img src={art} alt={song.title} className="w-full h-full object-cover" />
            ) : (
              <Music size={18} style={{ color: 'var(--md-on-surface-variant)' }} />
            )}
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-bold truncate">Add to Playlist</h2>
            <p className="text-xs truncate" style={{ color: 'var(--md-on-surface-variant)' }}>
              {song.title} · {song.artist || 'Unknown Artist'}
            </p>
          </div>
        </div>

        <form onSubmit={handleCreate} className="flex items-center gap-2">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New playlist name..."
            maxLength={80}
            className="flex-1 h-9 px-3 rounded-xl text-xs outline-none border"
            style={{
              background: 'var(--md-surface-container-low)',
              borderColor: 'var(--md-outline-variant)',
              color: 'var(--md-on-surface)',
            }}
          />
          <button
            type="submit"
            disabled={!newName.trim() || busy}
            className="h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
            style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
          >
            <Plus size={13} /> Create
          </button>
        </form>

        <div className="max-h-60 overflow-y-auto space-y-1.5 pr-0.5">
          {playlists.length === 0 ? (
            <div
              className="py-6 text-center text-xs rounded-2xl"
              style={{ background: 'var(--md-surface-container-low)', color: 'var(--md-on-surface-variant)' }}
            >
              No custom playlists yet. Create one above.
            </div>
          ) : (
            playlists.map((pl) => {
              const inList = (pl.items || []).some((it) => String(it.videoId || it.id) === songId);
              return (
                <button
                  key={pl.id}
                  type="button"
                  onClick={() => onToggleSong?.(pl.id, song, !inList)}
                  className="w-full px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-3 text-left cursor-pointer m3-transition hover:brightness-110"
                  style={{
                    background: inList ? 'var(--md-primary-container)' : 'var(--md-surface-container)',
                    color: inList ? 'var(--md-on-primary-container)' : 'var(--md-on-surface)',
                  }}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FolderPlus size={15} className="shrink-0 opacity-85" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold truncate">{pl.name}</p>
                      <p className="text-[11px] opacity-75">
                        {pl.trackCount || 0} {(pl.trackCount || 0) === 1 ? 'track' : 'tracks'}
                      </p>
                    </div>
                  </div>
                  {inList && <Check size={15} className="shrink-0" />}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
