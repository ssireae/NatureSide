import { useRef, useState, useEffect, useMemo } from 'react';
import {
  Play, Shuffle, LayoutGrid, List, Search, ListPlus, Trash2, Plus, ArrowUpDown, Users,
  FolderPlus, Pencil, ChevronUp, ChevronDown, X, Check, Share2,
} from 'lucide-react';
import SongCard from './SongCard';

function getColumnCount(width) {
  if (width >= 1280) return 5;
  if (width >= 1024) return 4;
  if (width >= 640) return 3;
  return 2;
}

export default function SongGrid({
  songs,
  loading,
  currentSong,
  isPlaying,
  searchQuery = '',
  setSearchQuery,
  onPlay,
  onAddToQueue,
  onAddToTogether,
  onDelete,
  onKeep,
  playlists = [],
  onCreatePlaylist,
  onRenamePlaylist,
  onDeletePlaylist,
  onOpenAddToPlaylist,
  onRemoveFromPlaylist,
  onReorderPlaylist,
  onSharePlaylist,
  isRecentView = false,
  webMode = false,
}) {
  const scrollRef = useRef(null);
  const gridContainerRef = useRef(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(720);
  const [containerWidth, setContainerWidth] = useState(1000);
  const [viewType, setViewType] = useState('grid'); // 'grid' | 'list'
  const [sortBy, setSortBy] = useState('default'); // 'default' | 'title' | 'artist' | 'most_played'
  const [filterChip, setFilterChip] = useState('all'); // 'all' | 'liked' | 'kept'
  const [selectedPlaylistId, setSelectedPlaylistId] = useState(null);
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [renamingPlaylist, setRenamingPlaylist] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');

  const selectedPlaylist = useMemo(
    () => (!isRecentView ? playlists.find((p) => p.id === selectedPlaylistId) || null : null),
    [isRecentView, playlists, selectedPlaylistId]
  );

  const filteredSongs = useMemo(() => {
    let base = selectedPlaylist ? (selectedPlaylist.items || []) : (songs || []);
    if (selectedPlaylist && searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      base = base.filter((s) =>
        (s.title || '').toLowerCase().includes(q) || (s.artist || '').toLowerCase().includes(q)
      );
    }
    if (!isRecentView && !selectedPlaylist) {
      if (filterChip === 'liked') base = base.filter((s) => s.source === 'liked');
      else if (filterChip === 'kept') base = base.filter((s) => s.source === 'kept' || s.source === 'local');
    }
    if (sortBy === 'title') return [...base].sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    if (sortBy === 'artist') return [...base].sort((a, b) => (a.artist || '').localeCompare(b.artist || ''));
    if (sortBy === 'most_played') return [...base].sort((a, b) => (b.playTime || 0) - (a.playTime || 0));
    return base;
  }, [songs, selectedPlaylist, searchQuery, isRecentView, filterChip, sortBy]);

  useEffect(() => {
    const scrollEl = scrollRef.current;
    const gridEl = gridContainerRef.current;
    if (!scrollEl && !gridEl) return;

    const updateSizes = () => {
      if (scrollEl) setViewportHeight(scrollEl.clientHeight || 720);
      if (gridEl) setContainerWidth(gridEl.clientWidth || 1000);
    };
    updateSizes();

    const ro = new ResizeObserver(updateSizes);
    if (scrollEl) ro.observe(scrollEl);
    if (gridEl) ro.observe(gridEl);
    return () => ro.disconnect();
  }, [loading, filteredSongs.length, viewType]);

  const cols = getColumnCount(containerWidth);
  const gap = 14;
  const cardWidth = Math.max(130, (containerWidth - gap * (cols - 1)) / cols);
  const rowHeight = Math.round(cardWidth + 78 + gap);
  const totalRows = Math.ceil(filteredSongs.length / cols);
  const totalHeight = Math.max(0, totalRows * rowHeight);

  const overscan = 2;
  const startRow = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const endRow = Math.min(totalRows - 1, Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan);

  const visibleSlice = useMemo(() => {
    if (!filteredSongs.length || endRow < startRow) return { items: [], offsetTop: 0 };
    const startIdx = startRow * cols;
    const endIdx = Math.min(filteredSongs.length, (endRow + 1) * cols);
    return {
      items: filteredSongs.slice(startIdx, endIdx).map((song, i) => ({ song, index: startIdx + i })),
      offsetTop: startRow * rowHeight,
    };
  }, [filteredSongs, startRow, endRow, cols, rowHeight]);

  const listRowHeight = 64; // 60px row + 4px gap
  const listTotalHeight = filteredSongs.length * listRowHeight;
  const listOverscan = 4;
  const listStartIdx = Math.max(0, Math.floor(scrollTop / listRowHeight) - listOverscan);
  const listEndIdx = Math.min(filteredSongs.length - 1, Math.ceil((scrollTop + viewportHeight) / listRowHeight) + listOverscan);

  const visibleListSlice = useMemo(() => {
    if (!filteredSongs.length || listEndIdx < listStartIdx) return { items: [], offsetTop: 0 };
    return {
      items: filteredSongs.slice(listStartIdx, listEndIdx + 1).map((song, i) => ({ song, index: listStartIdx + i })),
      offsetTop: listStartIdx * listRowHeight,
    };
  }, [filteredSongs, listStartIdx, listEndIdx]);

  if (loading) {
    return (
      <div className="flex-1 overflow-y-auto p-6">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
          {[...Array(10)].map((_, i) => (
            <div key={i} className="rounded-2xl p-3 animate-pulse" style={{ background: 'var(--md-surface-container-low)' }}>
              <div className="aspect-square rounded-xl mb-3" style={{ background: 'var(--md-surface-container-high)' }} />
              <div className="h-3.5 rounded-full mb-2 w-3/4" style={{ background: 'var(--md-surface-container-high)' }} />
              <div className="h-2.5 rounded-full w-1/2" style={{ background: 'var(--md-surface-container-high)' }} />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div ref={scrollRef} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)} className="flex-1 overflow-y-auto px-6 py-5">
      <div className={webMode ? 'max-w-7xl mx-auto' : ''}>
        {/* Header Bar matching LibraryScreen.kt */}
        <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              {selectedPlaylist && renamingPlaylist ? (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const clean = renameDraft.trim();
                    if (clean) await onRenamePlaylist?.(selectedPlaylist.id, clean);
                    setRenamingPlaylist(false);
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    maxLength={80}
                    autoFocus
                    className="h-9 px-3 rounded-xl text-lg font-bold outline-none border"
                    style={{
                      background: 'var(--md-surface-container-low)',
                      borderColor: 'var(--md-primary)',
                      color: 'var(--md-on-surface)',
                    }}
                  />
                  <button
                    type="submit"
                    aria-label="Save playlist name"
                    className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer"
                    style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                  >
                    <Check size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label="Cancel rename"
                    onClick={() => setRenamingPlaylist(false)}
                    className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer"
                    style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface-variant)' }}
                  >
                    <X size={14} />
                  </button>
                </form>
              ) : (
                <>
                  <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight" style={{ color: 'var(--md-on-surface)' }}>
                    {isRecentView ? 'History' : (selectedPlaylist ? selectedPlaylist.name : 'Library')}
                  </h1>
                  {selectedPlaylist && onRenamePlaylist && (
                    <button
                      type="button"
                      title="Rename playlist"
                      aria-label="Rename playlist"
                      onClick={() => { setRenameDraft(selectedPlaylist.name); setRenamingPlaylist(true); }}
                      className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer hover:brightness-110"
                      style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface-variant)' }}
                    >
                      <Pencil size={13} />
                    </button>
                  )}
                  {selectedPlaylist && onDeletePlaylist && (
                    <button
                      type="button"
                      title="Delete playlist"
                      aria-label="Delete playlist"
                      onClick={async () => {
                        if (window.confirm(`Delete playlist "${selectedPlaylist.name}"?`)) {
                          await onDeletePlaylist(selectedPlaylist.id);
                          setSelectedPlaylistId(null);
                        }
                      }}
                      className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer text-red-400 hover:bg-red-500/15"
                      style={{ background: 'var(--md-surface-container-high)' }}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </>
              )}
            </div>
            <p className="text-xs mt-0.5 tabular-nums" style={{ color: 'var(--md-on-surface-variant)' }}>
              {filteredSongs.length} {filteredSongs.length === 1 ? 'track' : 'tracks'}
              {isRecentView ? ' · 7-day playback cache' : (selectedPlaylist ? ' · custom local playlist' : ' · saved offline')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {filteredSongs.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => onPlay(filteredSongs[0], 0, filteredSongs)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold cursor-pointer m3-transition hover:brightness-110"
                  style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                >
                  <Play size={13} fill="currentColor" /> Play All
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const idx = Math.floor(Math.random() * filteredSongs.length);
                    onPlay(filteredSongs[idx], idx, filteredSongs);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold cursor-pointer m3-transition hover:brightness-110"
                  style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
                >
                  <Shuffle size={13} /> Shuffle
                </button>
              </>
            )}

            {selectedPlaylist && onSharePlaylist && (
              <button
                type="button"
                onClick={() => onSharePlaylist(selectedPlaylist)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold cursor-pointer m3-transition hover:brightness-110"
                style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
              >
                <Share2 size={13} /> Share to Room
              </button>
            )}

            <button
              type="button"
              onClick={() => setViewType((v) => (v === 'grid' ? 'list' : 'grid'))}
              title={viewType === 'grid' ? 'Switch to list view' : 'Switch to grid view'}
              aria-label="Toggle library view mode"
              className="w-9 h-9 rounded-full flex items-center justify-center cursor-pointer m3-transition"
              style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface)' }}
            >
              {viewType === 'grid' ? <List size={16} /> : <LayoutGrid size={16} />}
            </button>
          </div>
        </div>

        {/* Custom Local Playlists Strip */}
        {!isRecentView && onCreatePlaylist && (
          <div className="flex flex-wrap items-center gap-2 mb-4">
            <button
              type="button"
              onClick={() => { setSelectedPlaylistId(null); setRenamingPlaylist(false); }}
              className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer m3-transition border"
              style={
                !selectedPlaylist
                  ? { background: 'var(--md-primary)', color: 'var(--md-on-primary)', borderColor: 'transparent' }
                  : { background: 'var(--md-surface-container-low)', color: 'var(--md-on-surface)', borderColor: 'var(--md-outline-variant)' }
              }
            >
              All Saved ({(songs || []).length})
            </button>

            {playlists.map((pl) => {
              const active = selectedPlaylist?.id === pl.id;
              return (
                <button
                  key={pl.id}
                  type="button"
                  onClick={() => { setSelectedPlaylistId(pl.id); setRenamingPlaylist(false); }}
                  className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer m3-transition border inline-flex items-center gap-1.5"
                  style={
                    active
                      ? { background: 'var(--md-primary)', color: 'var(--md-on-primary)', borderColor: 'transparent' }
                      : { background: 'var(--md-surface-container-low)', color: 'var(--md-on-surface)', borderColor: 'var(--md-outline-variant)' }
                  }
                >
                  <FolderPlus size={12} />
                  <span>{pl.name}</span>
                  <span className="opacity-70 tabular-nums">({pl.trackCount || 0})</span>
                </button>
              );
            })}

            {!creatingPlaylist ? (
              <button
                type="button"
                onClick={() => setCreatingPlaylist(true)}
                className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer m3-transition inline-flex items-center gap-1.5 border border-dashed"
                style={{
                  borderColor: 'var(--md-outline-variant)',
                  color: 'var(--md-primary)',
                  background: 'transparent',
                }}
              >
                <Plus size={13} /> New Playlist
              </button>
            ) : (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const clean = newPlaylistName.trim();
                  if (!clean) return;
                  const created = await onCreatePlaylist(clean);
                  setNewPlaylistName('');
                  setCreatingPlaylist(false);
                  if (created?.id) setSelectedPlaylistId(created.id);
                }}
                className="inline-flex items-center gap-1.5"
              >
                <input
                  type="text"
                  value={newPlaylistName}
                  onChange={(e) => setNewPlaylistName(e.target.value)}
                  placeholder="Playlist name..."
                  maxLength={80}
                  autoFocus
                  className="h-8 px-3 rounded-full text-xs outline-none border"
                  style={{
                    background: 'var(--md-surface-container-low)',
                    borderColor: 'var(--md-primary)',
                    color: 'var(--md-on-surface)',
                  }}
                />
                <button
                  type="submit"
                  className="h-8 px-3 rounded-full text-xs font-semibold cursor-pointer"
                  style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                >
                  Create
                </button>
                <button
                  type="button"
                  onClick={() => { setCreatingPlaylist(false); setNewPlaylistName(''); }}
                  aria-label="Cancel create playlist"
                  className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer"
                  style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface-variant)' }}
                >
                  <X size={13} />
                </button>
              </form>
            )}
          </div>
        )}

        {/* Filter Chips + Local Search + Sort */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <div className="flex flex-wrap items-center gap-1.5">
            {!isRecentView && !selectedPlaylist &&
              [
                { id: 'all', label: 'All' },
                { id: 'liked', label: 'Liked' },
                { id: 'kept', label: 'Kept / Local' },
              ].map((c) => {
                const active = filterChip === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setFilterChip(c.id)}
                    className="px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer m3-transition border"
                    style={
                      active
                        ? { background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)', borderColor: 'transparent' }
                        : { background: 'var(--md-surface-container-low)', color: 'var(--md-on-surface-variant)', borderColor: 'var(--md-outline-variant)' }
                    }
                  >
                    {c.label}
                  </button>
                );
              })}

            <button
              type="button"
              onClick={() => {
                const order = ['default', 'title', 'artist', 'most_played'];
                setSortBy(order[(order.indexOf(sortBy) + 1) % order.length]);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer m3-transition"
              style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface)' }}
            >
              <ArrowUpDown size={12} />
              Sort: {sortBy === 'default' ? 'Added' : sortBy === 'most_played' ? 'Most Played' : sortBy}
            </button>
          </div>

          {setSearchQuery && (
            <div
              className="flex items-center gap-2 px-3 py-1.5 rounded-full w-full sm:w-56"
              style={{ background: 'var(--md-surface-container-high)' }}
            >
              <Search size={13} style={{ color: 'var(--md-on-surface-variant)' }} />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter offline tracks..."
                className="bg-transparent text-xs outline-none w-full"
                style={{ color: 'var(--md-on-surface)' }}
              />
            </div>
          )}
        </div>

        {filteredSongs.length === 0 ? (
          <div className="py-20 text-center">
            <h3 className="text-lg font-bold mb-1" style={{ color: 'var(--md-on-surface)' }}>
              {isRecentView ? 'No playback history yet' : 'No matching tracks'}
            </h3>
            <p className="text-xs max-w-sm mx-auto" style={{ color: 'var(--md-on-surface-variant)' }}>
              {isRecentView
                ? 'Tracks played online or synced from YouTube Music appear here.'
                : selectedPlaylist
                  ? 'Add any track from Home, Search, or Library using "Add to Playlist".'
                  : 'Sync your Liked Songs or save tracks from Home & Search.'}
            </p>
          </div>
        ) : viewType === 'list' ? (
          <div style={{ height: `${listTotalHeight}px`, position: 'relative' }}>
            <div
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
                transform: `translateY(${visibleListSlice.offsetTop}px)`,
              }}
              className="space-y-1"
            >
              {visibleListSlice.items.map(({ song, index }) => {
                const isCurrent = Boolean(
                  (currentSong?.id && song.id && currentSong.id === song.id) ||
                  (currentSong?.fileUrl && song.fileUrl && currentSong.fileUrl === song.fileUrl)
                );
                return (
                  <div
                    key={song.id || song.fileName || index}
                    onClick={() => onPlay(song, index, filteredSongs)}
                    className={`group h-[60px] flex items-center gap-3 px-3 py-2 rounded-xl cursor-pointer m3-transition ${
                      isCurrent ? '' : 'hover:bg-[var(--md-surface-container-high)]'
                    }`}
                    style={{
                      background: isCurrent ? 'color-mix(in srgb, var(--md-primary-container) 50%, transparent)' : undefined,
                    }}
                  >
                    <div className="w-11 h-11 rounded-lg overflow-hidden shrink-0" style={{ background: 'var(--md-surface-container-highest)' }}>
                      {song.albumArt && <img src={song.albumArt} alt={song.title} className="w-full h-full object-cover" loading="lazy" decoding="async" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold truncate" style={{ color: isCurrent ? 'var(--md-primary)' : 'var(--md-on-surface)' }}>
                        {song.title}
                      </p>
                      <p className="text-xs truncate" style={{ color: 'var(--md-on-surface-variant)' }}>
                        {song.artist || 'Unknown Artist'}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      {onAddToQueue && (
                        <button
                          type="button"
                          title="Add to Queue"
                          onClick={(e) => { e.stopPropagation(); onAddToQueue(song); }}
                          className="p-2 rounded-full hover:bg-white/10 cursor-pointer"
                          style={{ color: 'var(--md-on-surface-variant)' }}
                        >
                          <ListPlus size={15} />
                        </button>
                      )}
                      {onOpenAddToPlaylist && (
                        <button
                          type="button"
                          title="Add to Playlist"
                          onClick={(e) => { e.stopPropagation(); onOpenAddToPlaylist(song); }}
                          className="p-2 rounded-full hover:bg-white/10 cursor-pointer"
                          style={{ color: 'var(--md-on-surface-variant)' }}
                        >
                          <FolderPlus size={14} />
                        </button>
                      )}
                      {onAddToTogether && (
                        <button
                          type="button"
                          title="Add to Together"
                          onClick={(e) => { e.stopPropagation(); onAddToTogether(song); }}
                          className="p-2 rounded-full hover:bg-white/10 cursor-pointer"
                          style={{ color: 'var(--md-primary)' }}
                        >
                          <Users size={14} />
                        </button>
                      )}
                      {selectedPlaylist && onReorderPlaylist && sortBy === 'default' && !searchQuery.trim() && (
                        <>
                          <button
                            type="button"
                            title="Move up"
                            disabled={index === 0}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (index === 0) return;
                              const nextIds = filteredSongs.map((s) => s.videoId || s.id);
                              [nextIds[index - 1], nextIds[index]] = [nextIds[index], nextIds[index - 1]];
                              onReorderPlaylist(selectedPlaylist.id, nextIds);
                            }}
                            className="p-1.5 rounded-full hover:bg-white/10 cursor-pointer disabled:opacity-30"
                            style={{ color: 'var(--md-on-surface-variant)' }}
                          >
                            <ChevronUp size={14} />
                          </button>
                          <button
                            type="button"
                            title="Move down"
                            disabled={index >= filteredSongs.length - 1}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (index >= filteredSongs.length - 1) return;
                              const nextIds = filteredSongs.map((s) => s.videoId || s.id);
                              [nextIds[index], nextIds[index + 1]] = [nextIds[index + 1], nextIds[index]];
                              onReorderPlaylist(selectedPlaylist.id, nextIds);
                            }}
                            className="p-1.5 rounded-full hover:bg-white/10 cursor-pointer disabled:opacity-30"
                            style={{ color: 'var(--md-on-surface-variant)' }}
                          >
                            <ChevronDown size={14} />
                          </button>
                        </>
                      )}
                      {selectedPlaylist && onRemoveFromPlaylist ? (
                        <button
                          type="button"
                          title="Remove from playlist"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveFromPlaylist(selectedPlaylist.id, song);
                          }}
                          className="p-2 rounded-full text-amber-300 hover:bg-white/10 cursor-pointer"
                        >
                          <X size={14} />
                        </button>
                      ) : null}
                      {song.source === 'recent' && onKeep && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); onKeep(song); }}
                          className="p-2 rounded-full text-emerald-400 hover:bg-white/10 cursor-pointer"
                        >
                          <Plus size={15} />
                        </button>
                      )}
                      {!selectedPlaylist && onDelete && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (window.confirm(`Delete "${song.title}"?`)) onDelete(song);
                          }}
                          className="p-2 rounded-full text-red-400 hover:bg-red-500/15 cursor-pointer"
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div ref={gridContainerRef} style={{ height: `${totalHeight}px`, position: 'relative' }}>
            <div
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
                transform: `translateY(${visibleSlice.offsetTop}px)`,
                display: 'grid',
                gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                gap: `${gap}px`,
              }}
            >
              {visibleSlice.items.map(({ song, index }) => {
                const isCurrent = Boolean(
                  (currentSong?.id && song.id && currentSong.id === song.id) ||
                  (currentSong?.fileUrl && song.fileUrl && currentSong.fileUrl === song.fileUrl)
                );
                return (
                  <SongCard
                    key={song.id || song.fileName || index}
                    song={song}
                    isPlaying={isCurrent && isPlaying}
                    isCurrentTrack={isCurrent}
                    onPlay={() => onPlay(song, index, filteredSongs)}
                    onAddToQueue={onAddToQueue}
                    onAddToTogether={onAddToTogether}
                    onOpenAddToPlaylist={onOpenAddToPlaylist}
                    onRemoveFromPlaylist={selectedPlaylist && onRemoveFromPlaylist ? (s) => onRemoveFromPlaylist(selectedPlaylist.id, s) : undefined}
                    onDelete={!selectedPlaylist ? onDelete : undefined}
                    onKeep={onKeep}
                    webMode={webMode}
                  />
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
